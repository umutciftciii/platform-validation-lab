/**
 * CRM-6 (ADR-032 D15): the environment of the e-mail integration. Read once at start-up; errors
 * name the variable, never a value. The module switch itself is NOT here: it is the system
 * owner's (PlatformModuleState "email_tracking", OFF by default); this is the operator layer below.
 *
 * | Variable                          | Meaning                                                   |
 * | --------------------------------- | --------------------------------------------------------- |
 * | DP_EMAIL_TRANSPORT                | off (default) / fake / live: where provider calls go      |
 * | DP_EMAIL_ENC_KEYS                 | keyring of the OAuth tokens (secret-box format); required |
 * |                                   | unless off; distinct from every IAM and AI key            |
 * | DP_EMAIL_GOOGLE_CLIENT_ID/_SECRET | the Google Cloud OAuth client (Gmail / Workspace)         |
 * | DP_EMAIL_MICROSOFT_CLIENT_ID/_SECRET | the Microsoft Entra app registration (Graph)           |
 * | DP_EMAIL_MICROSOFT_TENANT         | tenant id or "organizations" (default; work accounts)     |
 * | DP_EMAIL_SYNC_INTERVAL_SECONDS    | polling interval, 60–86400 (default 300); 0 = no worker   |
 * | DP_EMAIL_INITIAL_DAYS             | first sync reaches back this many days, 1–365 (30)        |
 * | DP_EMAIL_PAGE_SIZE                | messages per provider page and store call, 1–100 (50)     |
 *
 * - `off`: nothing can connect or synchronise (overview says so); no other variable is needed.
 * - `fake`: the in-process fake provider (CI, fixtures): consent returns straight to the callback.
 * - `live`: the real providers; a provider without both client id and secret is "not configured"
 *   (it cannot be chosen; never a fake success).
 * The redirect URI is the admin origin (DP_ADMIN_BASE_URL) + /crm/email/callback; it must be
 * registered with both OAuth applications.
 */
import { CRM_EMAIL_CALLBACK_PATH, type CrmMailboxProvider } from "@dream/contracts";
import { parseKeyring, type Keyring } from "../../iam/auth/secret-box.js";

export type EmailTransport = "off" | "fake" | "live";

export interface OAuthClient {
  clientId: string;
  clientSecret: string;
}

export interface EmailConfig {
  transport: EmailTransport;
  /** Null when the transport is off. */
  keyring: Keyring | null;
  google: OAuthClient | null;
  microsoft: (OAuthClient & { tenant: string }) | null;
  redirectUri: string;
  syncIntervalSeconds: number;
  initialDays: number;
  pageSize: number;
}

export class EmailConfigError extends Error {
  override name = "EmailConfigError";
}

const intEnv = (
  env: NodeJS.ProcessEnv,
  variable: string,
  fallback: number,
  min: number,
  max: number,
  allowZero = false,
): number => {
  const raw = env[variable];
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw.trim());
  if (!Number.isInteger(n) || ((n < min || n > max) && !(allowZero && n === 0))) {
    throw new EmailConfigError(`${variable} must be an integer from ${min} to ${max}`);
  }
  return n;
};

function client(env: NodeJS.ProcessEnv, prefix: string): OAuthClient | null {
  const clientId = env[`${prefix}_CLIENT_ID`]?.trim() ?? "";
  const clientSecret = env[`${prefix}_CLIENT_SECRET`]?.trim() ?? "";
  if (!clientId && !clientSecret) return null;
  if (!clientId || !clientSecret) {
    throw new EmailConfigError(`${prefix}_CLIENT_ID and ${prefix}_CLIENT_SECRET are set together`);
  }
  if (!/^[\x21-\x7e]{8,300}$/.test(clientId) || !/^[\x21-\x7e]{8,300}$/.test(clientSecret)) {
    throw new EmailConfigError(`${prefix}_CLIENT_ID / _CLIENT_SECRET look malformed`);
  }
  return { clientId, clientSecret };
}

/** The raw 32-byte keys of the IAM and AI keyrings and the HMAC key, to keep this one apart. */
function otherKeys(env: NodeJS.ProcessEnv): Buffer[] {
  const out: Buffer[] = [];
  for (const variable of ["IAM_MFA_ENC_KEYS", "DP_AI_ENC_KEYS"]) {
    try {
      out.push(...parseKeyring(env[variable], variable).keys.values());
    } catch {
      // Those modules report their own variables.
    }
  }
  const hmac = env["IAM_HMAC_KEY"]?.trim();
  if (hmac && /^[A-Za-z0-9_-]+$/.test(hmac)) out.push(Buffer.from(hmac, "base64url"));
  return out;
}

export function loadEmailConfig(env: NodeJS.ProcessEnv, adminBaseUrl: string): EmailConfig {
  const raw = (env["DP_EMAIL_TRANSPORT"] ?? "off").trim() || "off";
  if (raw !== "off" && raw !== "fake" && raw !== "live") {
    throw new EmailConfigError("DP_EMAIL_TRANSPORT must be off, fake or live");
  }
  const transport: EmailTransport = raw;
  const syncIntervalSeconds = intEnv(env, "DP_EMAIL_SYNC_INTERVAL_SECONDS", 300, 60, 86_400, true);
  const initialDays = intEnv(env, "DP_EMAIL_INITIAL_DAYS", 30, 1, 365);
  const pageSize = intEnv(env, "DP_EMAIL_PAGE_SIZE", 50, 1, 100);
  const redirectUri = `${adminBaseUrl.replace(/\/+$/, "")}${CRM_EMAIL_CALLBACK_PATH}`;
  const base = { redirectUri, syncIntervalSeconds, initialDays, pageSize };
  if (transport === "off") {
    return { transport, keyring: null, google: null, microsoft: null, ...base };
  }
  let keyring: Keyring;
  try {
    keyring = parseKeyring(env["DP_EMAIL_ENC_KEYS"], "DP_EMAIL_ENC_KEYS");
  } catch (error) {
    throw new EmailConfigError((error as Error).message);
  }
  const others = otherKeys(env);
  for (const key of keyring.keys.values()) {
    if (others.some((k) => k.equals(key))) {
      throw new EmailConfigError("DP_EMAIL_ENC_KEYS must differ from every IAM and AI key");
    }
  }
  if (transport === "fake") {
    return { transport, keyring, google: null, microsoft: null, ...base };
  }
  const google = client(env, "DP_EMAIL_GOOGLE");
  const ms = client(env, "DP_EMAIL_MICROSOFT");
  const tenant = (env["DP_EMAIL_MICROSOFT_TENANT"] ?? "").trim() || "organizations";
  if (!/^[A-Za-z0-9.-]{1,100}$/.test(tenant)) {
    throw new EmailConfigError("DP_EMAIL_MICROSOFT_TENANT must be a tenant id or domain");
  }
  return { transport, keyring, google, microsoft: ms ? { ...ms, tenant } : null, ...base };
}

/** Whether a provider can be chosen in this deployment (fake: both; live: its OAuth client). */
export function providerConfigured(config: EmailConfig, provider: CrmMailboxProvider): boolean {
  if (config.transport === "off") return false;
  if (config.transport === "fake") return true;
  return provider === "GMAIL" ? config.google !== null : config.microsoft !== null;
}

/** Binds an encrypted token set to its mailbox (site, provider, address, owner). */
export function mailboxTokenAad(m: {
  siteId: string;
  provider: CrmMailboxProvider;
  address: string;
  ownerUserId: string;
}): string {
  return `email-mailbox|${m.siteId}|${m.provider}|${m.address}|${m.ownerUserId}`;
}

/** Binds an encrypted PKCE verifier to its consent. */
export function oauthVerifierAad(stateId: string): string {
  return `email-oauth|${stateId}`;
}

/** Shared with the calendar integration (CRM R2), which reads its own variables the same way. */
export { client as oauthClientFromEnv, intEnv, otherKeys as platformSecretKeys };
