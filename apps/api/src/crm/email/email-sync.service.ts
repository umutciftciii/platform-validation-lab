/**
 * CRM-6 (ADR-032 D15): the synchronisation worker. Infrastructure: it runs outside any request
 * (no staff context) and works only through the SECURITY DEFINER functions of migration crm_6
 * (email-sql.ts), each of which holds the `email_tracking` switch.
 *
 * Every API instance polls (every min(30 s, DP_EMAIL_SYNC_INTERVAL_SECONDS); 0 = no worker in
 * this process). One run:
 *   1. claims the mailbox that is due longest (lease 5 min; SKIP LOCKED, so two instances never
 *      sync one mailbox at once). Nothing while the module is off;
 *   2. decrypts its tokens (DP_EMAIL_ENC_KEYS, bound to the mailbox), refreshes them when they
 *      expire within a minute (stored again, still encrypted);
 *   3. asks the provider for the next page of messages (deadline 60 s), normalises them and stores
 *      the page with the new position in one transaction (the store decides what concerns the
 *      CRM, links and suggests; nothing is imported twice);
 *   4. continues with the next due mailbox (at most 20 pages per run).
 * Failures: a refused grant → REAUTH_REQUIRED (the owner connects again); a position the
 * provider forgot → started over; anything else → ERROR, retried with back-off. Reason codes only:
 * no token, address, subject or text ever reaches a log or an audit event.
 * DP-366: only a refused refresh token, an access token refused again after a refresh, or a
 * provider that says the consent lacks a permission needs a new consent. Rate limits (also as
 * 403), outages and other 403 answers are retried: in the call (reads, READ_RETRY), then by the
 * back-off, never shorter than Retry-After. The page is stored only when it is complete, so a
 * failed run resumes at the last stored position and nothing is stored twice.
 *
 * CRM R3: after each stored page, sends of that mailbox whose provider answer was lost are marked
 * SENT when the page brought their copy (same Message-ID).
 *
 * EMAIL-SETUP E3 (DP-369, ADR-032 D23): two streams per mailbox. A claim names the stream: the
 * current one (new mail; always first when due) or the history one (the chosen period behind the
 * current position, paced by the provider's quota). The first current run fixes the position and
 * hands over the history scan, so new mail never waits for it. Pages read only what the mailbox
 * does not hold (`known`), and Gmail's sent / bulk mail only in full when the store could keep it
 * (`probe`). A quota answer (quota.ts) is a wait, not a failure: what the page read is stored, the
 * mailbox waits the provider's Retry-After or a jittered exponential time, and its strikes go
 * down by one per good page (never reset by one page). A forgotten current position starts again
 * "now" and the gap since the last good run is scanned by the history stream.
 *
 * Switching the module off aborts the provider calls in flight (listener) and every later claim
 * and store refuses (the database), so nothing new is stored after the switch-off COMMIT.
 */
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from "@nestjs/common";
import { EMAIL_TRACKING_MODULE } from "@dream/contracts";
import { PrismaService } from "../../prisma/prisma.service.js";
import type { Db } from "../../iam/db.js";
import { PlatformModuleService } from "../../iam/platform-modules.js";
import { writeAudit } from "../../iam/staff/audit-writer.js";
import type { EmailConfig } from "./config.js";
import { openTokens, sealTokens } from "./tokens.js";
import {
  sqlOutboundReconcile,
  sqlSyncClaim,
  sqlSyncFail,
  sqlSyncKnown,
  sqlSyncProbe,
  sqlSyncStore,
  sqlSyncTokens,
  type ClaimedMailbox,
  type StoreResult,
  type StreamState,
} from "./email-sql.js";
import { toStoreMessage } from "./normalize.js";
import { EmailProviderClients } from "./provider-settings.js";
import { EMAIL_CONFIG, MAIL_ADAPTERS, type MailAdapters } from "./providers/registry.js";
import {
  MailProviderError,
  needsReauth,
  newMeter,
  type ChangePage,
  type ProbeItem,
  type SyncLookups,
  type UsageMeter,
} from "./providers/types.js";
import { paceSeconds, quotaKindOf, quotaWaitSeconds } from "./quota.js";
import { retrySecondsFor } from "./sync-retry.js";

export { RETRY_SECONDS, retrySecondsFor } from "./sync-retry.js";

export const LEASE_SECONDS = 300;
export const CALL_TIMEOUT_MS = 60_000;
export const MAX_PAGES_PER_RUN = 20;
export interface SyncRunSummary {
  pages: number;
  stored: number;
  failed: number;
  reauth: number;
  /** EMAIL-SETUP E3: stream pages run, quota waits, and what the provider calls cost. */
  currentPages: number;
  historyPages: number;
  quotaWaits: number;
  usage: UsageMeter;
}

/** EMAIL-SETUP E3: where a history scan handed over by a current run starts. */
export function historyFromOf(
  m: Pick<ClaimedMailbox, "historyWindowDays" | "historyGapSince" | "historyState">,
  initialDays: number,
  now = Date.now(),
): Date {
  const days = m.historyWindowDays ?? initialDays;
  const period = now - days * 86_400_000;
  // A forgotten position after a completed scan: only the gap since the last good current run.
  if (m.historyGapSince && m.historyState === "DONE") {
    return new Date(Math.max(period, m.historyGapSince.getTime()));
  }
  return new Date(period);
}

@Injectable()
export class EmailSyncService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger("EmailSync");
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<SyncRunSummary> | null = null;
  private readonly inFlight = new Set<AbortController>();
  private unsubscribe: (() => void) | null = null;

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PlatformModuleService) private readonly modules: PlatformModuleService,
    @Inject(EMAIL_CONFIG) private readonly config: EmailConfig,
    @Inject(MAIL_ADAPTERS) private readonly adapters: MailAdapters,
    @Inject(EmailProviderClients) private readonly clients: EmailProviderClients,
  ) {}

  onApplicationBootstrap(): void {
    this.unsubscribe = this.modules.onChange((change) => {
      if (change.moduleKey === EMAIL_TRACKING_MODULE && !change.enabled) this.abortAll();
    });
    if (this.config.transport === "off" || this.config.syncIntervalSeconds === 0) return;
    const every = Math.min(30, this.config.syncIntervalSeconds) * 1000;
    this.timer = setInterval(() => {
      void this.runOnce().catch((error: unknown) =>
        this.logger.error(`run failed: ${(error as Error).name ?? "Error"}`),
      );
    }, every);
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
  runOnce(): Promise<SyncRunSummary> {
    if (this.running) return this.running;
    this.running = this.run().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async run(): Promise<SyncRunSummary> {
    const summary: SyncRunSummary = {
      pages: 0,
      stored: 0,
      failed: 0,
      reauth: 0,
      currentPages: 0,
      historyPages: 0,
      quotaWaits: 0,
      usage: newMeter(),
    };
    if (this.config.transport === "off") return summary;
    // EMAIL-SETUP E1: the platform's OAuth clients as the system owner set them (or .env).
    await this.clients.ready();
    for (let page = 0; page < MAX_PAGES_PER_RUN; page++) {
      const claimed = await this.prisma.$transaction((tx) => sqlSyncClaim(tx, LEASE_SECONDS), {
        timeout: 10_000,
      });
      if (!claimed) break;
      const outcome = await this.syncPage(claimed, summary);
      if (outcome === "module_off") break;
    }
    return summary;
  }

  private lookups(m: ClaimedMailbox): SyncLookups {
    return {
      known: async (ids) => {
        const out = new Set<string>();
        for (let i = 0; i < ids.length; i += 1000) {
          const part = ids.slice(i, i + 1000);
          const found = await this.prisma.$transaction(
            (tx) => sqlSyncKnown(tx, { mailboxId: m.mailboxId, lease: m.lease, ids: part }),
            { timeout: 10_000 },
          );
          for (const id of found) out.add(id);
        }
        return out;
      },
      probe: async (items: ProbeItem[]) => {
        const out = new Set<string>();
        for (let i = 0; i < items.length; i += 500) {
          const part = items.slice(i, i + 500);
          const found = await this.prisma.$transaction(
            (tx) => sqlSyncProbe(tx, { mailboxId: m.mailboxId, lease: m.lease, items: part }),
            { timeout: 10_000 },
          );
          for (const id of found) out.add(id);
        }
        return out;
      },
    };
  }

  private async syncPage(
    m: ClaimedMailbox,
    summary: SyncRunSummary,
  ): Promise<"ok" | "failed" | "module_off"> {
    const adapter = this.adapters.get(m.provider);
    const ref = {
      siteId: m.siteId,
      provider: m.provider,
      address: m.address,
      ownerUserId: m.ownerUserId,
    };
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), CALL_TIMEOUT_MS);
    this.inFlight.add(controller);
    const meter = newMeter();
    const nextSeconds = this.config.syncIntervalSeconds || 300;
    const lookups = this.lookups(m);
    try {
      if (!adapter) throw new MailProviderError("not_configured");
      if (!m.ciphertext) throw new MailProviderError("token_revoked");
      let tokens = openTokens(this.config, ref, m.ciphertext);
      let refreshed = false;
      const refresh = async () => {
        tokens = await adapter.refresh(tokens.refreshToken, { signal: controller.signal });
        refreshed = true;
        const sealed = sealTokens(this.config, ref, tokens);
        await this.prisma.$transaction((tx) => sqlSyncTokens(tx, m.mailboxId, m.lease, sealed), {
          timeout: 10_000,
        });
      };
      if (tokens.expiresAt - Date.now() < 60_000) await refresh();
      const opts = { signal: controller.signal, meter };
      // DP-366: an access token refused (401) before it should expire: refreshed once and the
      // page asked again. Refused again → token_revoked (a new consent); a refresh token the
      // provider no longer accepts → invalid_grant (from the refresh itself).
      const withRefresh = async <T>(call: () => Promise<T>): Promise<T> => {
        try {
          return await call();
        } catch (error) {
          if (error instanceof MailProviderError && error.code === "token_revoked" && !refreshed) {
            await refresh();
            return call();
          }
          throw error;
        }
      };

      let messages: ChangePage["messages"];
      let state: StreamState;
      if (m.stream === "current") {
        const historyFrom = historyFromOf(m, this.config.initialDays);
        let page;
        try {
          page = await withRefresh(() =>
            adapter.current(
              tokens.accessToken,
              m.cursor,
              { pageSize: this.config.pageSize, historyFrom, lookups },
              opts,
            ),
          );
        } catch (error) {
          if (
            error instanceof MailProviderError &&
            error.code === "cursor_expired" &&
            m.cursor !== null
          ) {
            // The provider forgot the position: fix it again "now"; the history stream scans the
            // gap since the last good current run (nothing is imported twice).
            const r = await this.store(m, [], {
              cursor: null,
              more: true,
              nextSeconds,
              restart: true,
            });
            return r.outcome === "module_off" ? "module_off" : "ok";
          }
          throw error;
        }
        messages = page.messages;
        state = { cursor: page.cursor, more: page.more, nextSeconds };
        if (page.history) {
          state.historyCursor = page.history.cursor;
          state.historyFrom = page.history.from.toISOString();
          state.historyUntil = page.history.until.toISOString();
          state.total = page.history.total;
          state.paceSeconds = 0;
        }
      } else {
        let page;
        try {
          page = await withRefresh(() =>
            adapter.history(
              tokens.accessToken,
              m.historyCursor as string,
              { pageSize: this.config.pageSize, lookups },
              opts,
            ),
          );
        } catch (error) {
          if (error instanceof MailProviderError && error.code === "cursor_expired") {
            // The scan's position is no longer valid: the scan ends (new mail is not affected).
            await this.audit(m, "email.history_ended", "FAILURE", "cursor_expired", {
              stream: "history",
            });
            const r = await this.store(m, [], {
              cursor: m.historyCursor,
              more: false,
              nextSeconds,
              processed: 0,
            });
            return r.outcome === "module_off" ? "module_off" : "ok";
          }
          throw error;
        }
        messages = page.messages;
        state = {
          cursor: page.cursor,
          more: page.more,
          nextSeconds,
          processed: page.progress.processed,
          reachedAt: page.progress.reachedAt?.toISOString() ?? null,
          total: page.progress.total,
          paceSeconds: paceSeconds(m.provider, meter, m.quotaStrikes),
        };
      }
      if (controller.signal.aborted) throw new MailProviderError("timeout");
      return await this.finish(m, messages, state, summary, meter, null);
    } catch (error) {
      // EMAIL-SETUP E3: a quota answer — store what the page read, then wait.
      const kind = error instanceof MailProviderError ? quotaKindOf(error) : null;
      if (kind && error instanceof MailProviderError) {
        const wait = quotaWaitSeconds(kind, error.retryAfterSeconds, m.quotaStrikes);
        summary.quotaWaits++;
        const quota = {
          kind,
          waitSeconds: wait,
          httpStatus: error.status,
          providerReason: error.reason,
          retryAfterSeconds: error.retryAfterSeconds,
        };
        const partial = error.partial;
        if (partial && partial.messages.length > 0) {
          return await this.finish(
            m,
            partial.messages,
            {
              cursor: partial.cursor,
              more: true,
              nextSeconds,
              processed: partial.progress?.processed ?? 0,
              reachedAt: partial.progress?.reachedAt?.toISOString() ?? null,
              quotaWaitSeconds: wait,
              quotaReason: error.reason ?? kind,
            },
            summary,
            meter,
            quota,
          );
        }
        await this.prisma
          .$transaction(
            (tx) =>
              sqlSyncFail(tx, {
                mailboxId: m.mailboxId,
                lease: m.lease,
                stream: m.stream,
                code: "rate_limited",
                reauth: false,
                retrySeconds: wait,
                quota: true,
                reason: error.reason ?? kind,
              }),
            { timeout: 10_000 },
          )
          .catch((e: unknown) => this.logger.error(`quota record failed: ${(e as Error).name}`));
        this.add(summary.usage, meter);
        await this.audit(m, "email.sync_quota_wait", "FAILURE", "rate_limited", {
          stream: m.stream,
          stored: 0,
          ...quota,
          ...this.usageOf(meter),
        });
        return "failed";
      }
      const code =
        error instanceof MailProviderError
          ? error.code
          : (error as Error)?.name === "SecretBoxError"
            ? "token_unreadable"
            : "sync_failed";
      const reauth =
        error instanceof MailProviderError ? needsReauth(error.code) : code === "token_unreadable";
      const provider = error instanceof MailProviderError ? error : null;
      summary.failed++;
      if (reauth) summary.reauth++;
      this.add(summary.usage, meter);
      await this.prisma
        .$transaction(
          (tx) =>
            sqlSyncFail(tx, {
              mailboxId: m.mailboxId,
              lease: m.lease,
              stream: m.stream,
              code,
              reauth,
              retrySeconds: retrySecondsFor(code, provider?.retryAfterSeconds ?? null),
              quota: false,
              reason: provider?.reason ?? null,
            }),
          { timeout: 10_000 },
        )
        .catch((e: unknown) => this.logger.error(`fail record failed: ${(e as Error).name}`));
      // DP-366: the provider's own reason code and status for diagnosis (never its message).
      await this.audit(m, "email.sync_failed", "FAILURE", code, {
        stream: m.stream,
        reauth,
        httpStatus: provider?.status ?? null,
        providerReason: provider?.reason ?? null,
        retryAfterSeconds: provider?.retryAfterSeconds ?? null,
      });
      return "failed";
    } finally {
      clearTimeout(deadline);
      this.inFlight.delete(controller);
    }
  }

  /** Stores a page (complete, or cut by a quota answer), then reconciles and audits. */
  private async finish(
    m: ClaimedMailbox,
    raw: ChangePage["messages"],
    state: StreamState,
    summary: SyncRunSummary,
    meter: UsageMeter,
    quota: Record<string, unknown> | null,
  ): Promise<"ok" | "failed" | "module_off"> {
    // Oldest first within the page: a conversation's first message is stored (and linked)
    // before its replies (the THREAD rule); the sort is stable for equal times.
    const ordered = [...raw].sort((a, b) => a.sentAt.getTime() - b.sentAt.getTime());
    const messages = ordered.map((pm) => toStoreMessage(pm, m.address)).filter((x) => x !== null);
    const r = await this.store(m, messages, state);
    this.add(summary.usage, meter);
    summary.pages++;
    if (m.stream === "current") summary.currentPages++;
    else summary.historyPages++;
    summary.stored += r.stored ?? 0;
    if (r.outcome === "module_off") return "module_off";
    // CRM R3: sends whose answer was lost but whose copy this page brought are SENT now.
    const reconciled = await this.prisma
      .$transaction((tx) => sqlOutboundReconcile(tx, m.mailboxId), { timeout: 10_000 })
      .catch(() => 0);
    if (reconciled > 0) {
      await this.audit(m, "email.sends_reconciled", "SUCCESS", null, { reconciled });
    }
    if (quota) {
      await this.audit(m, "email.sync_quota_wait", "FAILURE", "rate_limited", {
        stream: m.stream,
        stored: r.stored ?? 0,
        ...quota,
        ...this.usageOf(meter),
      });
      return "failed";
    }
    if ((r.stored ?? 0) > 0) {
      await this.audit(m, "email.sync_stored", "SUCCESS", null, {
        stream: m.stream,
        received: r.received ?? 0,
        stored: r.stored ?? 0,
        duplicates: r.duplicates ?? 0,
        skipped: r.skipped ?? 0,
        linked: r.linked ?? 0,
        suggested: r.suggested ?? 0,
        unlinked: r.unlinked ?? 0,
        ...this.usageOf(meter),
      });
    }
    return "ok";
  }

  private add(total: UsageMeter, page: UsageMeter): void {
    total.requests += page.requests;
    total.units += page.units;
    total.fullReads += page.fullReads;
    total.metadataReads += page.metadataReads;
  }

  private usageOf(meter: UsageMeter) {
    return {
      requests: meter.requests,
      quotaUnits: meter.units,
      fullReads: meter.fullReads,
      metadataReads: meter.metadataReads,
    };
  }

  private store(
    m: ClaimedMailbox,
    messages: ReturnType<typeof toStoreMessage>[],
    state: StreamState,
  ): Promise<StoreResult> {
    return this.prisma.$transaction(
      (tx) =>
        sqlSyncStore(tx, {
          mailboxId: m.mailboxId,
          lease: m.lease,
          stream: m.stream,
          messages: messages.filter((x) => x !== null),
          state,
        }),
      { timeout: 30_000, maxWait: 10_000 },
    );
  }

  /** A system audit event: ids, counts and reason codes only. */
  private async audit(
    m: ClaimedMailbox,
    action: string,
    outcome: "SUCCESS" | "FAILURE",
    reason: string | null,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    await writeAudit(this.prisma as unknown as Db, {
      actorType: "SYSTEM",
      action,
      resourceType: "crm_mailbox",
      resourceId: m.mailboxId,
      scopeType: "SITE",
      siteId: m.siteId,
      outcome,
      reason,
      metadata: { provider: m.provider, ...metadata },
      requestId: null,
    }).catch((error: unknown) => this.logger.error(`audit failed: ${(error as Error).name}`));
  }
}
