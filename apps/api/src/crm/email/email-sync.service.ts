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
  sqlSyncStore,
  sqlSyncTokens,
  type ClaimedMailbox,
  type StoreResult,
} from "./email-sql.js";
import { toStoreMessage } from "./normalize.js";
import { EmailProviderClients } from "./provider-settings.js";
import { EMAIL_CONFIG, MAIL_ADAPTERS, type MailAdapters } from "./providers/registry.js";
import { MailProviderError, needsReauth } from "./providers/types.js";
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
    const summary: SyncRunSummary = { pages: 0, stored: 0, failed: 0, reauth: 0 };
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
      const changes = () =>
        adapter.changes(
          tokens.accessToken,
          m.cursor,
          { sinceDays: this.config.initialDays, pageSize: this.config.pageSize },
          { signal: controller.signal },
        );
      let page;
      try {
        try {
          page = await changes();
        } catch (error) {
          // DP-366: an access token refused (401) before it should expire: refreshed once and
          // the page asked again. Refused again → token_revoked (a new consent); a refresh token
          // the provider no longer accepts → invalid_grant (from the refresh itself).
          if (error instanceof MailProviderError && error.code === "token_revoked" && !refreshed) {
            await refresh();
            page = await changes();
          } else {
            throw error;
          }
        }
      } catch (error) {
        if (
          error instanceof MailProviderError &&
          error.code === "cursor_expired" &&
          m.cursor !== null
        ) {
          // The provider forgot the position: start over (nothing is imported twice).
          const r = await this.store(m, null, [], true);
          return r.outcome === "module_off" ? "module_off" : "ok";
        }
        throw error;
      }
      if (controller.signal.aborted) throw new MailProviderError("timeout");
      const messages = page.messages
        .map((pm) => toStoreMessage(pm, m.address))
        .filter((x) => x !== null);
      const r = await this.store(m, page.cursor, messages, page.more);
      summary.pages++;
      summary.stored += r.stored ?? 0;
      if (r.outcome === "module_off") return "module_off";
      // CRM R3: sends whose answer was lost but whose copy this page brought are SENT now.
      const reconciled = await this.prisma
        .$transaction((tx) => sqlOutboundReconcile(tx, m.mailboxId), { timeout: 10_000 })
        .catch(() => 0);
      if (reconciled > 0) {
        await this.audit(m, "email.sends_reconciled", "SUCCESS", null, { reconciled });
      }
      if ((r.stored ?? 0) > 0) {
        await this.audit(m, "email.sync_stored", "SUCCESS", null, {
          received: r.received ?? 0,
          stored: r.stored ?? 0,
          duplicates: r.duplicates ?? 0,
          skipped: r.skipped ?? 0,
          linked: r.linked ?? 0,
          suggested: r.suggested ?? 0,
          unlinked: r.unlinked ?? 0,
        });
      }
      return "ok";
    } catch (error) {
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
      await this.prisma
        .$transaction(
          (tx) =>
            sqlSyncFail(tx, {
              mailboxId: m.mailboxId,
              lease: m.lease,
              code,
              reauth,
              retrySeconds: retrySecondsFor(code, provider?.retryAfterSeconds ?? null),
            }),
          { timeout: 10_000 },
        )
        .catch((e: unknown) => this.logger.error(`fail record failed: ${(e as Error).name}`));
      // DP-366: the provider's own reason code and status for diagnosis (never its message).
      await this.audit(m, "email.sync_failed", "FAILURE", code, {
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

  private store(
    m: ClaimedMailbox,
    cursor: string | null,
    messages: ReturnType<typeof toStoreMessage>[],
    more: boolean,
  ): Promise<StoreResult> {
    return this.prisma.$transaction(
      (tx) =>
        sqlSyncStore(tx, {
          mailboxId: m.mailboxId,
          lease: m.lease,
          cursor: cursor as string,
          messages: messages.filter((x) => x !== null),
          more,
          nextSeconds: this.config.syncIntervalSeconds || 300,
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
