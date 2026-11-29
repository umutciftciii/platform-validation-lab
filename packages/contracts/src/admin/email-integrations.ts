/**
 * EMAIL-SETUP E1 (DP-368, ADR-032 D20): the platform's OAuth applications of the e-mail
 * integration, managed by the system owner under System administration → E-mail integrations.
 *
 * - One setting per provider (Google for Gmail / Google Workspace, Microsoft for Microsoft 365):
 *   the OAuth client id, the client secret (stored encrypted with DP_EMAIL_ENC_KEYS; never shown
 *   again after saving: only whether one is set and its last four characters) and, for Microsoft,
 *   the tenant.
 * - Precedence: a complete database setting wins over the deployment's environment
 *   (DP_EMAIL_GOOGLE_* / DP_EMAIL_MICROSOFT_*); removing it falls back to the environment, so a
 *   deployment configured through `.env` keeps working unchanged.
 * - Transport, keyring, redirect origin, sync interval and the send allow-list stay in the
 *   environment (infrastructure, not platform settings).
 * - Every route answers 404 to anyone but the system owner; saving and removing need the
 *   owner-only permission `email_integration:manage` with a fresh MFA step-up and are written to
 *   the protected audit stream. Staff connect their own mailbox on the CRM's e-mail page and never
 *   see any of this.
 */
import { z } from "zod";
import { CrmEmailSetupProblemSchema, CrmEmailTransportSchema } from "./crm-email.js";

const IsoDate = z.iso.datetime({ offset: true });

export const EMAIL_INTEGRATIONS_API = "/api/v1/admin/owner/email-integrations";
/** The admin page of the setting (System administration). */
export const EMAIL_INTEGRATIONS_PAGE = "/owner/email-integrations";

/** The owner-only permission (platform, sensitive). */
export const EMAIL_INTEGRATION_MANAGE = "email_integration:manage";

export const EMAIL_INTEGRATION_PROVIDERS = ["GMAIL", "MICROSOFT"] as const;
export const EmailIntegrationProviderSchema = z.enum(EMAIL_INTEGRATION_PROVIDERS);
export type EmailIntegrationProvider = z.infer<typeof EmailIntegrationProviderSchema>;

/** Where the client the deployment uses now comes from. */
export const EmailIntegrationSourceSchema = z.enum(["database", "environment", "none"]);
export type EmailIntegrationSource = z.infer<typeof EmailIntegrationSourceSchema>;

/**
 * Why a provider is not usable although set up (codes; the page words them):
 * - `secret_unreadable`: the stored secret does not decrypt with DP_EMAIL_ENC_KEYS (key rotated
 *   away): the provider is NOT configured (no silent fall back to the environment);
 * - `keyring_missing`: a database setting exists but this deployment has no keyring (transport
 *   off or misconfigured), so it cannot be read;
 * - `environment_invalid`: the environment's client for it is incomplete or malformed.
 */
export const EmailIntegrationProblemSchema = z.enum([
  "secret_unreadable",
  "keyring_missing",
  "environment_invalid",
]);
export type EmailIntegrationProblem = z.infer<typeof EmailIntegrationProblemSchema>;

export const EmailIntegrationProviderStateSchema = z.strictObject({
  provider: EmailIntegrationProviderSchema,
  /** The client the deployment uses now (database over environment). */
  source: EmailIntegrationSourceSchema,
  /** Usable for connecting mailboxes now (live transport) — never true while problems exist. */
  configured: z.boolean(),
  problems: z.array(EmailIntegrationProblemSchema),
  /** The database setting (null: none; the environment's client, if any, is used). */
  stored: z
    .strictObject({
      clientId: z.string(),
      /** "…" + the secret's last four characters; the secret itself is never returned. */
      secretHint: z.string(),
      tenant: z.string().nullable(),
      updatedAt: IsoDate,
      updatedBy: z.string().nullable(),
      version: z.number().int().nonnegative(),
    })
    .nullable(),
  /** The environment defines a complete client for it (its values are never shown). */
  environmentConfigured: z.boolean(),
});
export type EmailIntegrationProviderState = z.infer<typeof EmailIntegrationProviderStateSchema>;

export const EmailIntegrationsResponseSchema = z.strictObject({
  transport: CrmEmailTransportSchema,
  /** The module switch (Owner Console); the set-up can be prepared while it is off. */
  moduleEnabled: z.boolean(),
  /** DP_EMAIL_ENC_KEYS is usable: secrets can be stored. */
  keyringReady: z.boolean(),
  /** The deployment's environment problems (variable names, never values). */
  setupProblems: z.array(CrmEmailSetupProblemSchema),
  /** To register with both OAuth applications. */
  redirectUri: z.string(),
  /** Google refuses *.localhost redirect URIs: the host concerned, else null. */
  redirectLocalhostHost: z.string().nullable(),
  providers: z.array(EmailIntegrationProviderStateSchema),
});
export type EmailIntegrationsResponse = z.infer<typeof EmailIntegrationsResponseSchema>;

const OAuthValue = z
  .string()
  .trim()
  .regex(/^[\x21-\x7e]{8,300}$/, "8–300 printable characters, no spaces");

/**
 * `POST …/email-integrations/:provider`: saves the provider's setting. Without `clientSecret`
 * the stored secret is kept (changing only the client id or tenant); the first save needs one.
 * `version`: the stored setting's version (optimistic lock), null when there is none yet.
 */
export const EmailIntegrationSaveInputSchema = z.strictObject({
  clientId: OAuthValue,
  clientSecret: OAuthValue.optional(),
  tenant: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9.-]{1,100}$/, "a tenant id or domain")
    .optional(),
  version: z.number().int().nonnegative().nullable(),
  reason: z.string().trim().min(3).max(300),
});
export type EmailIntegrationSaveInput = z.input<typeof EmailIntegrationSaveInputSchema>;

/** `POST …/email-integrations/:provider/remove`: back to the environment's client. */
export const EmailIntegrationRemoveInputSchema = z.strictObject({
  version: z.number().int().nonnegative(),
  reason: z.string().trim().min(3).max(300),
});
export type EmailIntegrationRemoveInput = z.input<typeof EmailIntegrationRemoveInputSchema>;

export const EMAIL_INTEGRATION_CHECKS = [
  "transport",
  "keyring",
  "client",
  "redirect",
  "provider",
] as const;
export const EmailIntegrationCheckSchema = z.strictObject({
  check: z.enum(EMAIL_INTEGRATION_CHECKS),
  outcome: z.enum(["pass", "warn", "fail", "skipped"]),
  /** A code the page words (`client_accepted`, `invalid_client`, `unreachable`, …). */
  code: z.string().regex(/^[a-z0-9_]{1,64}$/),
});
export type EmailIntegrationCheck = z.infer<typeof EmailIntegrationCheckSchema>;

/**
 * `POST …/email-integrations/:provider/diagnose`: checks the set-up without connecting a mailbox:
 * transport, keyring, client present and readable, redirect URI, and (live transport) whether the
 * provider's token endpoint accepts the client — with a deliberately invalid authorization code,
 * so nothing is granted or changed. A provider answer of `invalid_grant` means the client id and
 * secret are accepted; `invalid_client` means they are not.
 */
export const EmailIntegrationDiagnosisSchema = z.strictObject({
  provider: EmailIntegrationProviderSchema,
  checkedAt: IsoDate,
  ok: z.boolean(),
  checks: z.array(EmailIntegrationCheckSchema),
});
export type EmailIntegrationDiagnosis = z.infer<typeof EmailIntegrationDiagnosisSchema>;

export const EmailIntegrationChangeResponseSchema = z.strictObject({
  provider: EmailIntegrationProviderStateSchema,
});
export type EmailIntegrationChangeResponse = z.infer<typeof EmailIntegrationChangeResponseSchema>;
