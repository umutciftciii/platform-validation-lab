/**
 * EMAIL-SETUP E2 (DP-373, ADR-032 D21): connecting an IMAP / SMTP mailbox (any mail service other
 * than Gmail and Microsoft 365) — the staff side of the settings form.
 *
 * - `discover`: the settings proposed for an address (imap/discovery.ts: known services,
 *   autoconfig, ISP database, DNS); a proposal only, nothing is stored.
 * - `test`: IMAP login and SMTP login with the settings (nothing stored, no e-mail sent); each
 *   answer ok or a reason code.
 * - `connect`: the same check, and only when both pass: the credentials sealed (secret-box,
 *   DP_EMAIL_ENC_KEYS, bound to site, provider, address and owner) and the mailbox connected,
 *   reconnected or updated (email_mailbox_connect_imap). The mailbox then synchronises and sends
 *   like a Gmail or Microsoft one (same worker, store, inbox, review, sending, outbox).
 *
 * Who: the staff member connecting their own mailbox (mailbox:connect on the site, so nothing while
 * the module is off; the database repeats the check). Someone else's address on the site is
 * `mailbox_taken`. Changing a mailbox's settings (`mailboxId`) is its owner's; without a new
 * password the stored one is kept — it is decrypted in the API for the check and never returned.
 *
 * Safety: hosts are DNS names checked by net-guard (no IP literal, no local names; in the live
 * transport every resolved address must be public), mail ports only, TLS or STARTTLS only,
 * certificates verified; at most 10 checks and 30 discoveries per staff member per 10 minutes (a
 * password guesser or a port scanner gets nowhere); every check ends within 30 s. Audit events and
 * logs carry codes, counts and the discovery source — never an address, host, user name or password.
 */
import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import {
  CRM_EMAIL_DEFAULT_HISTORY_DAYS,
  CrmImapDiscoverInputSchema,
  CrmImapSettingsInputSchema,
  type CrmImapConnectResponse,
  type CrmImapDiscoverResponse,
  type CrmImapTestResponse,
} from "@dream/contracts";
import { ApiError, parseBody } from "../../iam/http/api-error.js";
import type { RequestContext } from "../../iam/http/request-context.js";
import { StaffAccessService, type StaffAccess } from "../../iam/staff/access.js";
import { providerConfigured, type EmailConfig } from "./config.js";
import {
  sqlMailboxConnectImap,
  sqlMailboxCredentials,
  sqlMailboxHistoryWindow,
} from "./email-sql.js";
import { CrmEmailService, MAILBOX_CONNECT } from "./email.service.js";
import {
  fromTokenSet,
  MalformedCredentials,
  serverSettingsOf,
  toTokenSet,
  type ImapCredentials,
} from "./imap/credentials.js";
import { discover } from "./imap/discovery.js";
import { checkHostName } from "./imap/net-guard.js";
import { EMAIL_CONFIG, MAIL_ADAPTERS, type MailAdapters } from "./providers/registry.js";
import { MailProviderError } from "./providers/types.js";
import { openTokens, sealTokens } from "./tokens.js";

/** One check (both logins) ends within this. */
export const IMAP_CHECK_TIMEOUT_MS = 30_000;
const WINDOW_MS = 10 * 60_000;
export const IMAP_CHECKS_PER_WINDOW = 10;
export const IMAP_DISCOVERIES_PER_WINDOW = 30;

const conflict = (rule: string, path = "imap") => new ApiError("CONFLICT_STATE", [{ path, rule }]);

/** Per staff member and kind: the times of recent attempts (this API instance). */
class AttemptWindow {
  private readonly seen = new Map<string, number[]>();
  constructor(private readonly limit: number) {}
  take(key: string, now = Date.now()): boolean {
    const recent = (this.seen.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
    if (recent.length >= this.limit) {
      this.seen.set(key, recent);
      return false;
    }
    recent.push(now);
    this.seen.set(key, recent);
    if (this.seen.size > 10_000) {
      for (const [k, v] of this.seen) if (v.every((t) => now - t >= WINDOW_MS)) this.seen.delete(k);
    }
    return true;
  }
}

type SettingsInput = ReturnType<typeof CrmImapSettingsInputSchema.parse>;

@Injectable()
export class CrmEmailImapService {
  private readonly checks = new AttemptWindow(IMAP_CHECKS_PER_WINDOW);
  private readonly discoveries = new AttemptWindow(IMAP_DISCOVERIES_PER_WINDOW);

  constructor(
    @Inject(StaffAccessService) private readonly access: StaffAccessService,
    @Inject(EMAIL_CONFIG) private readonly config: EmailConfig,
    @Inject(MAIL_ADAPTERS) private readonly adapters: MailAdapters,
    @Inject(CrmEmailService) private readonly email: CrmEmailService,
  ) {}

  private tools() {
    const tools = this.adapters.imap;
    if (!tools || !this.config.keyring || !providerConfigured(this.config, "IMAP")) {
      throw conflict("provider_not_configured", "provider");
    }
    return tools;
  }

  private async allowed(access: StaffAccess, siteId: string): Promise<void> {
    await access.require(
      MAILBOX_CONNECT,
      { scope: "site", siteId },
      { type: "crm_mailbox", id: null },
    );
  }

  private async limited(access: StaffAccess, siteId: string, kind: "check" | "discovery") {
    const ok = (kind === "check" ? this.checks : this.discoveries).take(access.userId);
    if (ok) return;
    await access.audit(access.db({ siteIds: [siteId], includePlatform: false }), {
      action: "email.imap_rate_limited",
      resourceType: "crm_mailbox",
      resourceId: null,
      siteId,
      permission: MAILBOX_CONNECT,
      failure: { reason: "rate_limited" },
      metadata: { provider: "IMAP", kind },
    });
    throw new ApiError("RATE_LIMITED");
  }

  // --- discovery --------------------------------------------------------------------------------

  async discover(ctx: RequestContext, body: unknown): Promise<CrmImapDiscoverResponse> {
    const access = await this.access.begin(ctx);
    const input = parseBody(CrmImapDiscoverInputSchema, body);
    const siteId = input.siteId.toLowerCase();
    await this.allowed(access, siteId);
    const tools = this.tools();
    await this.limited(access, siteId, "discovery");
    const result = await discover(input.address, tools.discovery);
    await access.audit(access.db({ siteIds: [siteId], includePlatform: false }), {
      action: "email.imap_discovered",
      resourceType: "crm_mailbox",
      resourceId: null,
      siteId,
      permission: MAILBOX_CONNECT,
      metadata: { provider: "IMAP", source: result.source, hint: result.hint },
    });
    return result;
  }

  // --- the check --------------------------------------------------------------------------------

  /**
   * What is refused without any connection (and without counting as an attempt): a local or
   * internal server name, an IP literal (already refused by the input schema), no password for a
   * new mailbox.
   */
  private precheck(input: SettingsInput): void {
    for (const side of ["imap", "smtp"] as const) {
      try {
        checkHostName(input[side].host);
      } catch {
        throw conflict("server_not_allowed", side);
      }
    }
    if (input.password === undefined && !input.mailboxId) {
      throw new ApiError("VALIDATION_FAILED", [{ path: "password", rule: "required" }]);
    }
  }

  /** The credentials of the form: its password, or the stored one of the mailbox changed. */
  private async credentials(access: StaffAccess, input: SettingsInput): Promise<ImapCredentials> {
    const siteId = input.siteId.toLowerCase();
    let password = input.password ?? null;
    if (password === null) {
      if (!input.mailboxId)
        throw new ApiError("VALIDATION_FAILED", [{ path: "password", rule: "required" }]);
      const stored = await access.staffData((tx) =>
        sqlMailboxCredentials(tx, input.mailboxId!.toLowerCase()),
      );
      if (!stored || stored.siteId !== siteId || stored.address !== input.address) {
        await access.denied(
          MAILBOX_CONNECT,
          { type: "crm_mailbox", id: input.mailboxId.toLowerCase() },
          "not_found_or_other_site",
        );
        throw new ApiError("NOT_FOUND");
      }
      try {
        password = fromTokenSet(
          openTokens(
            this.config,
            {
              siteId,
              provider: "IMAP",
              address: stored.address,
              ownerUserId: access.userId,
            },
            stored.ciphertext,
          ),
        ).password;
      } catch (error) {
        if (error instanceof MalformedCredentials || (error as Error)?.name === "SecretBoxError") {
          throw new ApiError("VALIDATION_FAILED", [{ path: "password", rule: "required" }]);
        }
        throw error;
      }
    }
    return {
      v: 1,
      address: input.address,
      username: input.username,
      password,
      imap: input.imap,
      smtp: input.smtp,
      senderName: input.senderName?.trim() ? input.senderName.trim() : null,
      sentCopy: input.sentCopy,
      source: input.source ?? "manual",
    };
  }

  private async check(c: ImapCredentials): Promise<CrmImapTestResponse> {
    const tools = this.tools();
    const signal = AbortSignal.timeout(IMAP_CHECK_TIMEOUT_MS);
    try {
      const r = await tools.test(c, signal);
      return { ok: r.imap.ok && r.smtp.ok, imap: r.imap, smtp: r.smtp };
    } catch (error) {
      const code = error instanceof MailProviderError ? error.code : "bad_response";
      return { ok: false, imap: { ok: false, code }, smtp: { ok: false, code } };
    }
  }

  private async auditCheck(
    access: StaffAccess,
    siteId: string,
    action: string,
    result: CrmImapTestResponse,
    extra: Record<string, unknown> = {},
  ) {
    await access.audit(access.db({ siteIds: [siteId], includePlatform: false }), {
      action,
      resourceType: "crm_mailbox",
      resourceId: (extra["mailboxId"] as string | undefined) ?? null,
      siteId,
      permission: MAILBOX_CONNECT,
      ...(result.ok
        ? {}
        : { failure: { reason: result.imap.code ?? result.smtp.code ?? "failed" } }),
      metadata: {
        provider: "IMAP",
        imapOk: result.imap.ok,
        imapCode: result.imap.code,
        smtpOk: result.smtp.ok,
        smtpCode: result.smtp.code,
        ...extra,
      },
    });
  }

  async test(ctx: RequestContext, body: unknown): Promise<CrmImapTestResponse> {
    const access = await this.access.begin(ctx);
    const input = parseBody(CrmImapSettingsInputSchema, body);
    const siteId = input.siteId.toLowerCase();
    await this.allowed(access, siteId);
    this.tools();
    this.precheck(input);
    await this.limited(access, siteId, "check");
    const c = await this.credentials(access, input);
    const result = await this.check(c);
    await this.auditCheck(access, siteId, "email.imap_tested", result, {
      storedPassword: input.password === undefined,
    });
    return result;
  }

  // --- connecting -------------------------------------------------------------------------------

  async connect(ctx: RequestContext, body: unknown): Promise<CrmImapConnectResponse> {
    const access = await this.access.begin(ctx);
    const input = parseBody(CrmImapSettingsInputSchema, body);
    const siteId = input.siteId.toLowerCase();
    await this.allowed(access, siteId);
    this.tools();
    this.precheck(input);
    await this.limited(access, siteId, "check");
    const c = await this.credentials(access, input);
    const result = await this.check(c);
    if (!result.ok) {
      await this.auditCheck(access, siteId, "email.mailbox_connect_failed", result);
      throw new ApiError("CONFLICT_STATE", [
        ...(result.imap.ok ? [] : [{ path: "imap", rule: result.imap.code ?? "failed" }]),
        ...(result.smtp.ok ? [] : [{ path: "smtp", rule: result.smtp.code ?? "failed" }]),
      ]);
    }
    const ref = {
      siteId,
      provider: "IMAP" as const,
      address: c.address,
      ownerUserId: access.userId,
    };
    const sealed = sealTokens(this.config, ref, toTokenSet(c));
    const outcome = await access.staffData(async (tx) => {
      const r = await sqlMailboxConnectImap(tx, {
        siteId,
        newId: randomUUID(),
        address: c.address,
        ciphertext: sealed,
        settings: { ...serverSettingsOf(c) },
        mailboxId: input.mailboxId?.toLowerCase() ?? null,
      });
      // EMAIL-SETUP E3: the history period, only before the mailbox's first run.
      const days =
        input.historyDays ?? (r.outcome === "connected" ? CRM_EMAIL_DEFAULT_HISTORY_DAYS : null);
      if (r.mailboxId && days !== null && r.outcome !== "taken") {
        await sqlMailboxHistoryWindow(tx, r.mailboxId, days);
      }
      return r;
    });
    if (outcome.outcome === "taken" || outcome.outcome === "refused" || !outcome.mailboxId) {
      const rule = outcome.outcome === "taken" ? "mailbox_taken" : "connect_refused";
      await access.audit(access.db({ siteIds: [siteId], includePlatform: false }), {
        action: "email.mailbox_connect_failed",
        resourceType: "crm_mailbox",
        resourceId: input.mailboxId?.toLowerCase() ?? null,
        siteId,
        permission: MAILBOX_CONNECT,
        failure: { reason: rule },
        metadata: { provider: "IMAP" },
      });
      throw conflict(rule, "mailbox");
    }
    await access.audit(access.db({ siteIds: [siteId], includePlatform: false }), {
      action: "email.mailbox_connected",
      resourceType: "crm_mailbox",
      resourceId: outcome.mailboxId,
      siteId,
      permission: MAILBOX_CONNECT,
      metadata: {
        provider: "IMAP",
        outcome: outcome.outcome,
        sendScope: true,
        passwordChanged: input.password !== undefined,
        imapSecurity: c.imap.security,
        smtpSecurity: c.smtp.security,
        sentCopy: c.sentCopy,
        source: c.source,
      },
    });
    const mailbox = await this.email.mailboxOf(access, outcome.mailboxId);
    if (!mailbox) throw new ApiError("NOT_FOUND");
    return { outcome: outcome.outcome, mailbox };
  }
}
