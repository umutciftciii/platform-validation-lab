/**
 * EMAIL-SETUP E1 (DP-368, ADR-032 D20): System administration → E-mail integrations — the
 * platform's Google and Microsoft OAuth applications, managed by the system owner.
 *
 * - Every route goes through the Owner Console's gate (OwnerService): 404 (audited as
 *   `owner.access_denied`) for anyone but the designated system owner. Reading needs nothing more;
 *   saving and removing need `email_integration:manage` (owner-only, sensitive: a fresh MFA
 *   step-up) and a reason, and are written to the protected audit stream (`owner.*`).
 * - The secret is encrypted here with DP_EMAIL_ENC_KEYS (provider-bound additional data) before
 *   it reaches the database; it is never returned, logged or audited — the page gets "…" and its
 *   last four characters. Audit events name the provider, the outcome, the versions and which
 *   fields changed (never a value).
 * - Precedence and fall-back: provider-settings.ts. After a change this instance re-reads at once;
 *   other API instances within REFRESH_MS.
 * - Diagnosis: transport, keyring, client and redirect checks; with the live transport also the
 *   provider's token endpoint, asked to exchange a deliberately invalid authorization code (nothing
 *   is granted): `invalid_grant` = the client is accepted, `invalid_client` = it is not.
 */
import { randomBytes } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import {
  CRM_OAUTH_MAILBOX_PROVIDERS,
  EMAIL_INTEGRATION_MANAGE,
  EMAIL_TRACKING_MODULE,
  EmailIntegrationProviderSchema,
  EmailIntegrationRemoveInputSchema,
  EmailIntegrationSaveInputSchema,
  type CrmOAuthMailboxProvider,
  type EmailIntegrationChangeResponse,
  type EmailIntegrationCheck,
  type EmailIntegrationDiagnosis,
  type EmailIntegrationProviderState,
  type EmailIntegrationsResponse,
} from "@dream/contracts";
import { ApiError, parseBody } from "../../iam/http/api-error.js";
import type { RequestContext } from "../../iam/http/request-context.js";
import type { Db } from "../../iam/db.js";
import { OwnerService, type OwnerContext } from "../../iam/owner/owner.service.js";
import { PlatformModuleService } from "../../iam/platform-modules.js";
import { writeAudit } from "../../iam/staff/audit-writer.js";
import { providerConfigured, type EmailConfig } from "./config.js";
import {
  sqlProviderRemove,
  sqlProviderSave,
  sqlProviderSettings,
  type StoredSetting,
} from "./email-sql.js";
import { EmailProviderClients, sealClientSecret, secretHint } from "./provider-settings.js";
import { EMAIL_CONFIG, MAIL_ADAPTERS, type MailAdapters } from "./providers/registry.js";
import { MailProviderError } from "./providers/types.js";

const AREA = "email_integrations";
const DIAGNOSE_TIMEOUT_MS = 15_000;

const conflict = (rule: string, path = "provider") =>
  new ApiError("CONFLICT_STATE", [{ path, rule }]);

/** Google refuses redirect URIs on *.localhost hosts (CRM R4, item 7C). */
export function localhostRedirectHost(redirectUri: string): string | null {
  try {
    const host = new URL(redirectUri).hostname;
    return host.endsWith(".localhost") ? host : null;
  } catch {
    return null;
  }
}

@Injectable()
export class EmailIntegrationsService {
  constructor(
    @Inject(OwnerService) private readonly owner: OwnerService,
    @Inject(PlatformModuleService) private readonly modules: PlatformModuleService,
    @Inject(EmailProviderClients) private readonly clients: EmailProviderClients,
    @Inject(EMAIL_CONFIG) private readonly config: EmailConfig,
    @Inject(MAIL_ADAPTERS) private readonly adapters: MailAdapters,
  ) {}

  private provider(raw: string): CrmOAuthMailboxProvider {
    const parsed = EmailIntegrationProviderSchema.safeParse(raw.toUpperCase());
    if (!parsed.success) throw new ApiError("NOT_FOUND");
    return parsed.data;
  }

  private async states(owner: OwnerContext): Promise<EmailIntegrationProviderState[]> {
    await this.clients.ready(0);
    const stored = await this.owner.inOwnerContext(owner, (tx) => sqlProviderSettings(tx));
    const names = await this.owner.staffNames([...new Set(stored.map((s) => s.updatedById))]);
    return CRM_OAUTH_MAILBOX_PROVIDERS.map((p) => this.state(p, stored, names));
  }

  private state(
    provider: CrmOAuthMailboxProvider,
    stored: readonly StoredSetting[],
    names: ReadonlyMap<string, string>,
  ): EmailIntegrationProviderState {
    const row = stored.find((s) => s.provider === provider && s.clientId !== null);
    const resolution = this.clients.state(provider);
    const usable =
      this.config.transport === "live" &&
      resolution.problems.length === 0 &&
      providerConfigured(this.config, provider);
    // Without a usable deployment (off / misconfigured) nothing is resolved: say what is stored.
    const source = row
      ? "database"
      : this.clients.environmentConfigured(provider)
        ? "environment"
        : "none";
    return {
      provider,
      source:
        this.config.transport === "off" || this.config.problems.length ? source : resolution.source,
      configured: usable,
      problems: row && !this.config.keyring ? ["keyring_missing"] : [...resolution.problems],
      stored: row
        ? {
            clientId: row.clientId ?? "",
            secretHint: row.secretHint ?? "",
            tenant: row.tenant,
            updatedAt: row.updatedAt.toISOString(),
            updatedBy: names.get(row.updatedById) ?? null,
            version: row.version,
          }
        : null,
      environmentConfigured: this.clients.environmentConfigured(provider),
    };
  }

  // --- reading --------------------------------------------------------------------------------

  async overview(ctx: RequestContext): Promise<EmailIntegrationsResponse> {
    const owner = await this.owner.ownerContext(ctx, AREA);
    const providers = await this.states(owner);
    return {
      transport: this.config.transport,
      moduleEnabled: await this.modules.isEnabled(EMAIL_TRACKING_MODULE),
      keyringReady: this.config.keyring !== null,
      setupProblems: this.config.problems.map((p) => ({ ...p })),
      redirectUri: this.config.redirectUri,
      redirectLocalhostHost: localhostRedirectHost(this.config.redirectUri),
      providers,
    };
  }

  // --- changing -------------------------------------------------------------------------------

  private async audit(
    tx: Db,
    ctx: RequestContext,
    owner: OwnerContext,
    action: string,
    outcome: "SUCCESS" | "FAILURE",
    reason: string | null,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    await writeAudit(tx, {
      actorType: "USER",
      actorUserId: owner.session.userId,
      action,
      resourceType: "email_integration",
      resourceId: String(metadata["provider"] ?? ""),
      scopeType: "PLATFORM",
      outcome,
      reason,
      metadata: { permission: EMAIL_INTEGRATION_MANAGE, ...metadata },
      requestId: ctx.requestId,
    });
  }

  async save(
    ctx: RequestContext,
    rawProvider: string,
    body: unknown,
  ): Promise<EmailIntegrationChangeResponse> {
    const owner = await this.owner.ownerContext(ctx, AREA);
    const provider = this.provider(rawProvider);
    await this.owner.requireOwnerPermission(ctx, owner, EMAIL_INTEGRATION_MANAGE);
    const input = parseBody(EmailIntegrationSaveInputSchema, body);
    if (input.tenant !== undefined && provider !== "MICROSOFT") {
      throw new ApiError("VALIDATION_FAILED", [{ path: "tenant", rule: "microsoft_only" }]);
    }
    if (input.clientSecret !== undefined && !this.config.keyring) {
      throw conflict("keyring_missing", "clientSecret");
    }
    const sealed =
      input.clientSecret !== undefined && this.config.keyring
        ? sealClientSecret(this.config.keyring, provider, input.clientSecret)
        : null;
    const result = await this.owner.inOwnerContext(owner, async (tx) => {
      const r = await sqlProviderSave(tx, {
        provider,
        clientId: input.clientId,
        ciphertext: sealed,
        hint: input.clientSecret !== undefined ? secretHint(input.clientSecret) : null,
        tenant: provider === "MICROSOFT" ? (input.tenant ?? null) : null,
        version: input.version,
      });
      await this.audit(
        tx,
        ctx,
        owner,
        "owner.email_provider_saved",
        r.outcome === "saved" ? "SUCCESS" : "FAILURE",
        r.outcome === "saved" ? null : r.outcome,
        {
          provider,
          previousVersion: input.version,
          version: r.version,
          secretChanged: sealed !== null,
          tenantSet: provider === "MICROSOFT" && input.tenant !== undefined,
          reasonGiven: input.reason,
        },
      );
      return r;
    });
    if (result.outcome === "stale") throw conflict("stale_version", "version");
    if (result.outcome === "secret_required") throw conflict("secret_required", "clientSecret");
    if (result.outcome !== "saved") throw new ApiError("NOT_FOUND");
    this.clients.invalidate();
    const [state] = (await this.states(owner)).filter((s) => s.provider === provider);
    if (!state) throw new ApiError("NOT_FOUND");
    return { provider: state };
  }

  async remove(
    ctx: RequestContext,
    rawProvider: string,
    body: unknown,
  ): Promise<EmailIntegrationChangeResponse> {
    const owner = await this.owner.ownerContext(ctx, AREA);
    const provider = this.provider(rawProvider);
    await this.owner.requireOwnerPermission(ctx, owner, EMAIL_INTEGRATION_MANAGE);
    const input = parseBody(EmailIntegrationRemoveInputSchema, body);
    const result = await this.owner.inOwnerContext(owner, async (tx) => {
      const r = await sqlProviderRemove(tx, provider, input.version);
      await this.audit(
        tx,
        ctx,
        owner,
        "owner.email_provider_removed",
        r.outcome === "removed" ? "SUCCESS" : "FAILURE",
        r.outcome === "removed" ? null : r.outcome,
        {
          provider,
          previousVersion: input.version,
          version: r.version,
          fallsBackToEnvironment: this.clients.environmentConfigured(provider),
          reasonGiven: input.reason,
        },
      );
      return r;
    });
    if (result.outcome === "stale") throw conflict("stale_version", "version");
    if (result.outcome === "none") throw conflict("nothing_stored");
    if (result.outcome !== "removed") throw new ApiError("NOT_FOUND");
    this.clients.invalidate();
    const [state] = (await this.states(owner)).filter((s) => s.provider === provider);
    if (!state) throw new ApiError("NOT_FOUND");
    return { provider: state };
  }

  // --- diagnosis ------------------------------------------------------------------------------

  async diagnose(ctx: RequestContext, rawProvider: string): Promise<EmailIntegrationDiagnosis> {
    const owner = await this.owner.ownerContext(ctx, AREA);
    const provider = this.provider(rawProvider);
    await this.clients.ready(0);
    const checks: EmailIntegrationCheck[] = [];
    const t = this.config.transport;
    checks.push(
      t === "live"
        ? { check: "transport", outcome: "pass", code: "live" }
        : t === "fake"
          ? { check: "transport", outcome: "warn", code: "fake" }
          : { check: "transport", outcome: "fail", code: "off" },
    );
    checks.push(
      this.config.problems.length
        ? { check: "keyring", outcome: "fail", code: "setup_problem" }
        : this.config.keyring
          ? { check: "keyring", outcome: "pass", code: "ready" }
          : { check: "keyring", outcome: "fail", code: "missing" },
    );
    const resolution = this.clients.state(provider);
    const hasClient = provider === "GMAIL" ? this.config.google : this.config.microsoft;
    checks.push(
      resolution.problems.length
        ? { check: "client", outcome: "fail", code: resolution.problems[0] as string }
        : t !== "live"
          ? { check: "client", outcome: "skipped", code: "not_live" }
          : hasClient
            ? {
                check: "client",
                outcome: "pass",
                code: resolution.source === "database" ? "database" : "environment",
              }
            : { check: "client", outcome: "fail", code: "not_configured" },
    );
    const localhost = localhostRedirectHost(this.config.redirectUri);
    const https = this.config.redirectUri.startsWith("https://");
    checks.push(
      provider === "GMAIL" && localhost
        ? { check: "redirect", outcome: "fail", code: "google_localhost" }
        : https
          ? { check: "redirect", outcome: "pass", code: "https" }
          : { check: "redirect", outcome: "warn", code: "not_https" },
    );
    const adapter = this.adapters.get(provider);
    let providerCheck: EmailIntegrationCheck = {
      check: "provider",
      outcome: "skipped",
      code: t === "live" ? "no_client" : "not_live",
    };
    if (t === "live" && adapter && hasClient && resolution.problems.length === 0) {
      try {
        await adapter.exchangeCode(
          {
            code: `dp-diagnosis-${randomBytes(12).toString("base64url")}`,
            codeVerifier: randomBytes(48).toString("base64url"),
            redirectUri: this.config.redirectUri,
          },
          { signal: AbortSignal.timeout(DIAGNOSE_TIMEOUT_MS) },
        );
        // A provider that accepts an invented code: not what it should do.
        providerCheck = { check: "provider", outcome: "warn", code: "unexpected_answer" };
      } catch (error) {
        const code = error instanceof MailProviderError ? error.code : "network_error";
        const reason = error instanceof MailProviderError ? (error.reason ?? "") : "";
        providerCheck =
          reason === "redirect_uri_mismatch"
            ? { check: "provider", outcome: "fail", code: "redirect_uri_mismatch" }
            : code === "invalid_grant"
              ? { check: "provider", outcome: "pass", code: "client_accepted" }
              : code === "not_configured"
                ? { check: "provider", outcome: "fail", code: "invalid_client" }
                : code === "rate_limited"
                  ? { check: "provider", outcome: "warn", code: "rate_limited" }
                  : { check: "provider", outcome: "fail", code: "unreachable" };
      }
    }
    checks.push(providerCheck);
    const ok = checks.every((c) => c.outcome === "pass");
    await this.owner.inOwnerContext(owner, (tx) =>
      this.audit(tx, ctx, owner, "owner.email_provider_diagnosed", "SUCCESS", null, {
        provider,
        ok,
        checks: checks.map((c) => `${c.check}:${c.outcome}:${c.code}`),
      }),
    );
    return { provider, checkedAt: new Date().toISOString(), ok, checks };
  }
}
