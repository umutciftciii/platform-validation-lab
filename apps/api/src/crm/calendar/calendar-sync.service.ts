/**
 * CRM R2 (ADR-032 D17): the calendar synchronisation worker. Infrastructure: it runs outside any
 * request (no staff context) and works only through the SECURITY DEFINER functions of migration
 * crm_r2 (calendar-sql.ts), each of which holds the `calendar_sync` switch.
 *
 * Every API instance polls (every DP_CALENDAR_SYNC_INTERVAL_SECONDS; 0 = no worker in this
 * process). One run claims due mappings one after another (lease 2 min; SKIP LOCKED and one per
 * connection at a time, so two instances never write one event at once), at most 25 per run:
 *
 *   write  removal asked (meeting cancelled, another responsible staff member, another
 *          calendar) → the event is cancelled (attendees told only if they were invited) →
 *          CANCELLED / REMOVED;
 *          `keep_external` → the calendar's version is read and accepted → SYNCED;
 *          no event yet → created under the mapping's idempotent key → SYNCED;
 *          an event → updated with If-Match of the version last written (`apply_crm`: without) →
 *          SYNCED; changed in the calendar → CONFLICT (nothing overwritten); gone →
 *          EXTERNAL_DELETED (not created again unasked).
 *   check  a written event of a meeting that has not ended is read back: gone →
 *          EXTERNAL_DELETED; another version → EXTERNAL_CHANGED; else still SYNCED.
 *
 * Nothing is ever written from the calendar into the CRM, so no update can loop back. Failures:
 * a refused grant → the connection is REAUTH_REQUIRED (its mappings wait); anything else → ERROR
 * with back-off (a failed check only waits). The CRM meeting is never touched. Reason codes only:
 * no token, address, title or text reaches a log or an audit event.
 */
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from "@nestjs/common";
import { CALENDAR_SYNC_MODULE } from "@dream/contracts";
import { PrismaService } from "../../prisma/prisma.service.js";
import type { Db } from "../../iam/db.js";
import { PlatformModuleService } from "../../iam/platform-modules.js";
import { writeAudit } from "../../iam/staff/audit-writer.js";
import type { CalendarConfig } from "./config.js";
import { buildEventBody, eventKey, parseClaimedMeeting } from "./event.js";
import {
  sqlCalendarClaim,
  sqlCalendarDone,
  sqlCalendarFail,
  sqlCalendarSyncTokens,
  type ClaimedLink,
  type DoneResult,
} from "./calendar-sql.js";
import { openCalendarTokens, sealCalendarTokens } from "./tokens.js";
import { CALENDAR_ADAPTERS, CALENDAR_CONFIG, type CalendarAdapters } from "./providers/registry.js";
import {
  CalendarProviderError,
  calendarNeedsReauth,
  type CalendarProviderAdapter,
} from "./providers/types.js";

export const CALENDAR_LEASE_SECONDS = 120;
export const CALENDAR_CALL_TIMEOUT_MS = 30_000;
export const CALENDAR_MAX_PER_RUN = 25;
/** Base retry of a failed write (doubled per failure in a row by the database, ≤ 6 h). */
export const CALENDAR_RETRY_SECONDS: Record<string, number> = { rate_limited: 300 };
const DEFAULT_RETRY_SECONDS = 60;

export interface CalendarRunSummary {
  claimed: number;
  written: number;
  checked: number;
  conflicts: number;
  failed: number;
  reauth: number;
}

type Outcome = DoneResult["status"];

@Injectable()
export class CalendarSyncService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger("CalendarSync");
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<CalendarRunSummary> | null = null;
  private readonly inFlight = new Set<AbortController>();
  private unsubscribe: (() => void) | null = null;

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PlatformModuleService) private readonly modules: PlatformModuleService,
    @Inject(CALENDAR_CONFIG) private readonly config: CalendarConfig,
    @Inject(CALENDAR_ADAPTERS) private readonly adapters: CalendarAdapters,
  ) {}

  onApplicationBootstrap(): void {
    this.unsubscribe = this.modules.onChange((change) => {
      if (change.moduleKey === CALENDAR_SYNC_MODULE && !change.enabled) this.abortAll();
    });
    if (this.config.transport === "off" || this.config.syncIntervalSeconds === 0) return;
    this.timer = setInterval(() => {
      void this.runOnce().catch((error: unknown) =>
        this.logger.error(`run failed: ${(error as Error).name ?? "Error"}`),
      );
    }, this.config.syncIntervalSeconds * 1000);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.unsubscribe?.();
    this.abortAll();
    await this.running?.catch(() => undefined);
  }

  private abortAll(): void {
    for (const c of this.inFlight) c.abort();
  }

  /** One run (tests and the timer); a second call while one runs waits for it. */
  runOnce(): Promise<CalendarRunSummary> {
    if (this.running) return this.running;
    this.running = this.run().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async run(): Promise<CalendarRunSummary> {
    const summary: CalendarRunSummary = {
      claimed: 0,
      written: 0,
      checked: 0,
      conflicts: 0,
      failed: 0,
      reauth: 0,
    };
    if (this.config.transport === "off") return summary;
    for (let i = 0; i < CALENDAR_MAX_PER_RUN; i++) {
      const claimed = await this.prisma.$transaction(
        (tx) => sqlCalendarClaim(tx, CALENDAR_LEASE_SECONDS, this.config.invitesAllowed),
        { timeout: 10_000 },
      );
      if (!claimed) break;
      summary.claimed++;
      await this.syncOne(claimed, summary);
    }
    return summary;
  }

  private async syncOne(l: ClaimedLink, summary: CalendarRunSummary): Promise<void> {
    const adapter = this.adapters.get(l.provider);
    const ref = {
      siteId: l.siteId,
      provider: l.provider,
      address: l.address,
      ownerUserId: l.ownerUserId,
    };
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), CALENDAR_CALL_TIMEOUT_MS);
    this.inFlight.add(controller);
    const opts = { signal: controller.signal };
    try {
      if (!adapter) throw new CalendarProviderError("not_configured");
      if (!l.ciphertext) throw new CalendarProviderError("token_revoked");
      let tokens = openCalendarTokens(this.config, ref, l.ciphertext);
      if (tokens.expiresAt - Date.now() < 60_000) {
        tokens = await adapter.refresh(tokens.refreshToken, opts);
        const sealed = sealCalendarTokens(this.config, ref, tokens);
        await this.prisma.$transaction(
          (tx) => sqlCalendarSyncTokens(tx, l.linkId, l.lease, sealed),
          { timeout: 10_000 },
        );
      }
      const result =
        l.kind === "check"
          ? await this.check(adapter, tokens.accessToken, l, opts)
          : await this.write(adapter, tokens.accessToken, l, opts);
      if (controller.signal.aborted) throw new CalendarProviderError("timeout");
      const ok = await this.prisma.$transaction(
        (tx) =>
          sqlCalendarDone(tx, l.linkId, l.lease, {
            ...result,
            checkSeconds: this.config.checkIntervalSeconds,
          }),
        { timeout: 10_000 },
      );
      if (l.kind === "check") summary.checked++;
      else summary.written++;
      if (result.status === "CONFLICT") summary.conflicts++;
      if (ok && (l.kind === "write" || result.status !== "SYNCED")) {
        await this.audit(l, `calendar.sync_${result.status.toLowerCase()}`, "SUCCESS", null, {
          kind: l.kind,
          decision: l.decision,
          removal: l.removal,
          ...(result.invitesSent !== undefined ? { invitesSent: result.invitesSent } : {}),
        });
      }
    } catch (error) {
      const code =
        error instanceof CalendarProviderError
          ? error.code
          : (error as Error)?.name === "SecretBoxError"
            ? "token_unreadable"
            : (error as Error)?.name === "ClaimedMeetingError"
              ? "bad_meeting"
              : "sync_failed";
      const reauth =
        error instanceof CalendarProviderError
          ? calendarNeedsReauth(error.code)
          : code === "token_unreadable";
      summary.failed++;
      if (reauth) summary.reauth++;
      await this.prisma
        .$transaction(
          (tx) =>
            sqlCalendarFail(tx, {
              linkId: l.linkId,
              lease: l.lease,
              code,
              reauth,
              retrySeconds: CALENDAR_RETRY_SECONDS[code] ?? DEFAULT_RETRY_SECONDS,
              check: l.kind === "check",
            }),
          { timeout: 10_000 },
        )
        .catch((e: unknown) => this.logger.error(`fail record failed: ${(e as Error).name}`));
      await this.audit(l, "calendar.sync_failed", "FAILURE", code, { kind: l.kind, reauth });
    } finally {
      clearTimeout(deadline);
      this.inFlight.delete(controller);
    }
  }

  /** Reads a written event back: deleted or changed in the calendar? */
  private async check(
    adapter: CalendarProviderAdapter,
    token: string,
    l: ClaimedLink,
    opts: { signal: AbortSignal },
  ): Promise<DoneResult> {
    const same: Outcome = l.status === "EXTERNAL_CHANGED" ? "EXTERNAL_CHANGED" : "SYNCED";
    if (!l.externalEventId) return { status: same };
    const ev = await adapter.getEvent(token, l.calendarId, l.externalEventId, opts);
    if (!ev) return { status: "EXTERNAL_DELETED" };
    if (l.externalEtag !== null && ev.etag !== l.externalEtag)
      return { status: "EXTERNAL_CHANGED" };
    return { status: same };
  }

  private async write(
    adapter: CalendarProviderAdapter,
    token: string,
    l: ClaimedLink,
    opts: { signal: AbortSignal },
  ): Promise<DoneResult> {
    const ended: Outcome = l.removal === "meeting_cancelled" ? "CANCELLED" : "REMOVED";
    if (l.removal) {
      if (l.externalEventId && l.status !== "EXTERNAL_DELETED") {
        await adapter.cancelEvent(
          token,
          l.calendarId,
          l.externalEventId,
          { notify: l.invitesSent },
          opts,
        );
      }
      return { status: ended };
    }
    const meeting = parseClaimedMeeting(l.meeting);
    if (l.decision === "keep_external") {
      if (!l.externalEventId) return { status: "EXTERNAL_DELETED" };
      const ev = await adapter.getEvent(token, l.calendarId, l.externalEventId, opts);
      if (!ev) return { status: "EXTERNAL_DELETED" };
      // The calendar's version stands; it counts as written for this meeting version.
      return { status: "SYNCED", etag: ev.etag, url: ev.url, syncedVersion: meeting.version };
    }
    const body = buildEventBody(meeting, {
      linkId: l.linkId,
      timeZone: this.config.timeZone,
      invite: l.invite,
    });
    const invite = l.invite && body.attendees.length > 0;
    const key = eventKey(l.linkId, l.generation);
    if (!l.externalEventId) {
      const ev = await adapter.createEvent(token, l.calendarId, { key, body, invite }, opts);
      return {
        status: "SYNCED",
        eventId: ev.id,
        etag: ev.etag,
        url: ev.url,
        syncedVersion: meeting.version,
        invitesSent: invite,
      };
    }
    try {
      const ev = await adapter.updateEvent(
        token,
        l.calendarId,
        l.externalEventId,
        { body, ifMatch: l.decision === "apply_crm" ? null : l.externalEtag, invite, key },
        opts,
      );
      return {
        status: "SYNCED",
        eventId: ev.id,
        etag: ev.etag,
        url: ev.url,
        syncedVersion: meeting.version,
        invitesSent: invite || l.invitesSent,
      };
    } catch (error) {
      if (error instanceof CalendarProviderError && error.code === "precondition_failed") {
        return { status: "CONFLICT" };
      }
      if (error instanceof CalendarProviderError && error.code === "not_found") {
        return { status: "EXTERNAL_DELETED" };
      }
      throw error;
    }
  }

  /** A system audit event: ids, states and reason codes only. */
  private async audit(
    l: ClaimedLink,
    action: string,
    outcome: "SUCCESS" | "FAILURE",
    reason: string | null,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    await writeAudit(this.prisma as unknown as Db, {
      actorType: "SYSTEM",
      action,
      resourceType: "crm_calendar_link",
      resourceId: l.linkId,
      scopeType: "SITE",
      siteId: l.siteId,
      outcome,
      reason,
      metadata: { provider: l.provider, connectionId: l.connectionId, ...metadata },
      requestId: null,
    }).catch((error: unknown) => this.logger.error(`audit failed: ${(error as Error).name}`));
  }
}
