/**
 * CRM-6 (ADR-032 D15): the environment of the e-mail integration. Read once at start-up; errors
 * name the variable, never a value. The module switch itself is NOT here: it is the system
 * owner's (PlatformModuleState "email_tracking", OFF by default); this is the operator layer below.
 *
 * | Variable                          | Meaning                                                   |
 * | --------------------------------- | --------------------------------------------------------- |
 * | DP_EMAIL_TRANSPORT                | off (default) / fake / live: where provider calls go      |
 * | DP_EMAIL_ENC_KEYS                 | keyring of the OAuth tokens (secret-box format); required |
 * |                                   | unless off (or the key file below has a key); distinct    |
 * |                                   | from every IAM and AI key                                 |
 * | DP_EMAIL_KEYRING_DIR              | CRM-EMAIL-UX: optional directory of the protected key     |
 * |                                   | file the owner's panel writes (keyring-store.ts); its     |
 * |                                   | keys join DP_EMAIL_ENC_KEYS (same versions must agree)    |
 * | DP_EMAIL_GOOGLE_CLIENT_ID/_SECRET | the Google Cloud OAuth client (Gmail / Workspace)         |
 * | DP_EMAIL_MICROSOFT_CLIENT_ID/_SECRET | the Microsoft Entra app registration (Graph)           |
 * | DP_EMAIL_MICROSOFT_TENANT         | tenant id or "organizations" (default; work accounts)     |
 * | DP_EMAIL_SYNC_INTERVAL_SECONDS    | polling interval, 60–86400 (default 300); 0 = no worker   |
 * | DP_EMAIL_INITIAL_DAYS             | first sync reaches back this many days, 1–365 (30)        |
 * | DP_EMAIL_PAGE_SIZE                | messages per provider page and store call, 1–100 (50)     |
 * | DP_EMAIL_SEND_ALLOWLIST           | CRM R3: optional; addresses and `@domain` entries         |
 * |                                   | (comma separated). DP-391: allowed recipients of the TEST |
 * |                                   | send mode, together with the owner's list (send-policy)   |
 * | DP_EMAIL_REDIRECT_BASE_URL        | CRM R3: optional admin origin of the OAuth callback       |
 * |                                   | (default DP_ADMIN_BASE_URL). Google refuses *.localhost   |
 * |                                   | hosts, so localhost uses https://localhost:3114           |
 *
 * - `off`: nothing can connect or synchronise (overview says so); no other variable is needed.
 * - `fake`: the in-process fake provider (CI, fixtures): consent returns straight to the callback.
 * - `live`: the real providers; a provider without both client id and secret is "not configured"
 *   (it cannot be chosen; never a fake success).
 * The redirect URI is the admin origin (DP_ADMIN_BASE_URL) + /crm/email/callback; it must be
 * registered with both OAuth applications.
 *
 * CRM R3 (DP-353, ADR-032 D18): the API reads this with `loadEmailConfigSafe`: a wrong value no
 * longer stops the API (the rest of the platform keeps working). The integration is then unusable
 * and the e-mail page names the variable and the problem (never a value), so a misconfigured
 * deployment is told apart from one where the system owner merely keeps the module off.
 */
import { CRM_EMAIL_CALLBACK_PATH, type CrmMailboxProvider } from "@dream/contracts";
import { parseKeyring, type Keyring } from "../../iam/auth/secret-box.js";
import type { StoredKey } from "./keyring-store.js";

export type EmailTransport = "off" | "fake" | "live";

export interface OAuthClient {
  clientId: string;
  clientSecret: string;
}

/** A configuration problem: a reason code and the variable concerned (never its value). */
export interface EmailSetupProblem {
  code: "invalid" | "missing" | "reused" | "incomplete" | "malformed";
  variable: string;
}

/**
 * CRM-EMAIL-UX (ADR-032 D26): where the keyring comes from and whether it is usable — also while
 * the transport is off (the owner sets the keyring up and stores OAuth secrets before switching
 * the integration on). Never a key: versions only.
 */
export interface EmailKeyringInfo {
  state: "ready" | "missing" | "invalid" | "conflict" | "reused";
  /** Where the usable keys come from. */
  source: "environment" | "file" | "both" | "none";
  /** Versions DP_EMAIL_ENC_KEYS defines (empty when unset or invalid). */
  environmentVersions: number[];
  /** Versions of the key file (withdrawn ones included). */
  fileVersions: number[];
  /** Versions of the key file a rolled-back rotation withdrew (still decrypt). */
  withdrawnVersions: number[];
  /** The version new secrets are encrypted with (null: no keyring). */
  current: number | null;
}

export interface EmailConfig {
  transport: EmailTransport;
  /**
   * The keyring (DP_EMAIL_ENC_KEYS + the key file). CRM-EMAIL-UX: loaded whenever it is valid,
   * also with the transport off; null when missing or unusable. Replaced in place when the owner
   * changes the key file (email-keyring.service.ts): read it at use, never keep a copy.
   */
  keyring: Keyring | null;
  keyringInfo: EmailKeyringInfo;
  google: OAuthClient | null;
  microsoft: (OAuthClient & { tenant: string }) | null;
  redirectUri: string;
  syncIntervalSeconds: number;
  initialDays: number;
  pageSize: number;
  /**
   * CRM R3: DP_EMAIL_SEND_ALLOWLIST (null when unset). DP-391: no longer decides alone — it is
   * part of the TEST send mode's allowed recipients (send-policy.service.ts); "unset" no longer
   * means "anyone": the platform's mode does (TEST by default).
   */
  sendAllowlist: string[] | null;
  /** Why the integration cannot be used although the transport is not off (empty: fine). */
  problems: EmailSetupProblem[];
}

export class EmailConfigError extends Error {
  override name = "EmailConfigError";
  constructor(
    message: string,
    readonly code: EmailSetupProblem["code"] = "invalid",
    readonly variable = "",
  ) {
    super(message);
  }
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
    throw new EmailConfigError(
      `${variable} must be an integer from ${min} to ${max}`,
      "invalid",
      variable,
    );
  }
  return n;
};

function client(env: NodeJS.ProcessEnv, prefix: string): OAuthClient | null {
  const clientId = env[`${prefix}_CLIENT_ID`]?.trim() ?? "";
  const clientSecret = env[`${prefix}_CLIENT_SECRET`]?.trim() ?? "";
  if (!clientId && !clientSecret) return null;
  if (!clientId || !clientSecret) {
    throw new EmailConfigError(
      `${prefix}_CLIENT_ID and ${prefix}_CLIENT_SECRET are set together`,
      "incomplete",
      clientId ? `${prefix}_CLIENT_SECRET` : `${prefix}_CLIENT_ID`,
    );
  }
  if (!/^[\x21-\x7e]{8,300}$/.test(clientId) || !/^[\x21-\x7e]{8,300}$/.test(clientSecret)) {
    throw new EmailConfigError(
      `${prefix}_CLIENT_ID / _CLIENT_SECRET look malformed`,
      "malformed",
      `${prefix}_CLIENT_ID`,
    );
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

/**
 * CRM-EMAIL-UX (ADR-032 D26): the effective keyring — DP_EMAIL_ENC_KEYS and the key file
 * together. A version both define must be the same key (else `conflict`); keys must be distinct
 * and differ from every IAM / AI key (`reused`). New secrets use the highest version that is not
 * withdrawn. Errors name the variable, never a value.
 */
export function buildEmailKeyring(
  env: NodeJS.ProcessEnv,
  fileKeys: readonly StoredKey[] = [],
): { keyring: Keyring | null; info: EmailKeyringInfo; error: EmailConfigError | null } {
  const raw = (env["DP_EMAIL_ENC_KEYS"] ?? "").trim();
  const info: EmailKeyringInfo = {
    state: "missing",
    source: "none",
    environmentVersions: [],
    fileVersions: fileKeys.map((k) => k.version),
    withdrawnVersions: fileKeys.filter((k) => k.withdrawnAt !== null).map((k) => k.version),
    current: null,
  };
  const fail = (state: EmailKeyringInfo["state"], error: EmailConfigError) => {
    info.state = state;
    return { keyring: null, info, error };
  };
  const keys = new Map<number, Buffer>();
  const active = new Set<number>();
  if (raw) {
    try {
      const envRing = parseKeyring(raw, "DP_EMAIL_ENC_KEYS");
      for (const [v, k] of envRing.keys) {
        keys.set(v, k);
        active.add(v);
      }
      info.environmentVersions = [...envRing.keys.keys()].sort((a, b) => a - b);
    } catch (error) {
      return fail(
        "invalid",
        new EmailConfigError((error as Error).message, "invalid", "DP_EMAIL_ENC_KEYS"),
      );
    }
  }
  for (const k of fileKeys) {
    const same = keys.get(k.version);
    if (same && !same.equals(k.key)) {
      return fail(
        "conflict",
        new EmailConfigError(
          "DP_EMAIL_ENC_KEYS and the key file define the same version with different keys",
          "invalid",
          "DP_EMAIL_ENC_KEYS",
        ),
      );
    }
    keys.set(k.version, k.key);
    if (k.withdrawnAt === null) active.add(k.version);
  }
  if (keys.size === 0) {
    return fail(
      "missing",
      new EmailConfigError("DP_EMAIL_ENC_KEYS is not set", "missing", "DP_EMAIL_ENC_KEYS"),
    );
  }
  const all = [...keys.entries()];
  for (let i = 0; i < all.length; i += 1) {
    for (let j = i + 1; j < all.length; j += 1) {
      if ((all[i] as [number, Buffer])[1].equals((all[j] as [number, Buffer])[1])) {
        return fail(
          "conflict",
          new EmailConfigError(
            "DP_EMAIL_ENC_KEYS: keys must be distinct",
            "invalid",
            "DP_EMAIL_ENC_KEYS",
          ),
        );
      }
    }
  }
  const others = otherKeys(env);
  for (const key of keys.values()) {
    if (others.some((k) => k.equals(key))) {
      return fail(
        "reused",
        new EmailConfigError(
          "DP_EMAIL_ENC_KEYS must differ from every IAM and AI key",
          "reused",
          "DP_EMAIL_ENC_KEYS",
        ),
      );
    }
  }
  const current = Math.max(...(active.size ? active : keys.keys()));
  const fromEnv = info.environmentVersions.length > 0;
  const fromFile = fileKeys.length > 0;
  info.state = "ready";
  info.source = fromEnv && fromFile ? "both" : fromEnv ? "environment" : "file";
  info.current = current;
  return { keyring: { current, keys }, info, error: null };
}

export function loadEmailConfig(
  env: NodeJS.ProcessEnv,
  adminBaseUrl: string,
  fileKeys: readonly StoredKey[] = [],
): EmailConfig {
  const raw = (env["DP_EMAIL_TRANSPORT"] ?? "off").trim() || "off";
  if (raw !== "off" && raw !== "fake" && raw !== "live") {
    throw new EmailConfigError(
      "DP_EMAIL_TRANSPORT must be off, fake or live",
      "invalid",
      "DP_EMAIL_TRANSPORT",
    );
  }
  const transport: EmailTransport = raw;
  const syncIntervalSeconds = intEnv(env, "DP_EMAIL_SYNC_INTERVAL_SECONDS", 300, 60, 86_400, true);
  const initialDays = intEnv(env, "DP_EMAIL_INITIAL_DAYS", 30, 1, 365);
  const pageSize = intEnv(env, "DP_EMAIL_PAGE_SIZE", 50, 1, 100);
  const redirectUri = `${redirectBase(env, adminBaseUrl)}${CRM_EMAIL_CALLBACK_PATH}`;
  const sendAllowlist = readAllowlist(env["DP_EMAIL_SEND_ALLOWLIST"]);
  const problems: EmailSetupProblem[] = [];
  const base = { redirectUri, syncIntervalSeconds, initialDays, pageSize, sendAllowlist, problems };
  const built = buildEmailKeyring(env, fileKeys);
  if (transport === "off") {
    // CRM-EMAIL-UX: the keyring is read (not required) while off, so the owner's panel can tell
    // "ready" from "missing" and OAuth secrets can be stored before the integration is switched on.
    return {
      transport,
      keyring: built.keyring,
      keyringInfo: built.info,
      google: null,
      microsoft: null,
      ...base,
    };
  }
  if (built.error || !built.keyring) {
    throw (
      built.error ??
      new EmailConfigError("DP_EMAIL_ENC_KEYS is not set", "missing", "DP_EMAIL_ENC_KEYS")
    );
  }
  const keyring = built.keyring;
  const keyringInfo = built.info;
  if (transport === "fake") {
    return { transport, keyring, keyringInfo, google: null, microsoft: null, ...base };
  }
  const google = client(env, "DP_EMAIL_GOOGLE");
  const ms = client(env, "DP_EMAIL_MICROSOFT");
  const tenant = (env["DP_EMAIL_MICROSOFT_TENANT"] ?? "").trim() || "organizations";
  if (!/^[A-Za-z0-9.-]{1,100}$/.test(tenant)) {
    throw new EmailConfigError(
      "DP_EMAIL_MICROSOFT_TENANT must be a tenant id or domain",
      "invalid",
      "DP_EMAIL_MICROSOFT_TENANT",
    );
  }
  return {
    transport,
    keyring,
    keyringInfo,
    google,
    microsoft: ms ? { ...ms, tenant } : null,
    ...base,
  };
}

/**
 * The origin the providers send the browser back to: DP_EMAIL_REDIRECT_BASE_URL (an origin, https,
 * or http only on localhost / 127.0.0.1) or the admin origin. The staff member must use the admin
 * console on that same origin (the session cookie is bound to it).
 */
function redirectBase(env: NodeJS.ProcessEnv, adminBaseUrl: string): string {
  const raw = (env["DP_EMAIL_REDIRECT_BASE_URL"] ?? "").trim();
  if (!raw) return adminBaseUrl.replace(/\/+$/, "");
  let u: URL | null = null;
  try {
    u = new URL(raw);
  } catch {
    u = null;
  }
  const local = u && (u.hostname === "localhost" || u.hostname === "127.0.0.1");
  if (
    !u ||
    raw.replace(/\/+$/, "") !== u.origin ||
    !(u.protocol === "https:" || (u.protocol === "http:" && local))
  ) {
    throw new EmailConfigError(
      "DP_EMAIL_REDIRECT_BASE_URL must be an https origin (http only on localhost)",
      "invalid",
      "DP_EMAIL_REDIRECT_BASE_URL",
    );
  }
  return u.origin;
}

const ALLOW_ENTRY = /^(?:[^@\s<>"(),;:]+@|@)[^@\s<>"(),;:]+\.[^@\s<>"(),;:]+$/;

/** DP_EMAIL_SEND_ALLOWLIST → lower-case addresses / `@domain`s, or null when unset. */
function readAllowlist(raw: string | undefined): string[] | null {
  const items = (raw ?? "")
    .split(/[\s,]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (items.length === 0) return null;
  if (items.length > 100 || items.some((i) => i.length > 254 || !ALLOW_ENTRY.test(i))) {
    throw new EmailConfigError(
      "DP_EMAIL_SEND_ALLOWLIST must list addresses or @domain entries",
      "invalid",
      "DP_EMAIL_SEND_ALLOWLIST",
    );
  }
  return [...new Set(items)];
}

/**
 * CRM R3: the configuration the API runs with. A wrong value does not stop the API: the
 * integration is unusable (no keyring, no provider, no worker) and `problems` names the variable,
 * shown on the e-mail page. Only the transport the operator asked for is kept, so the page says
 * "live (misconfigured)" rather than "off".
 */
export function loadEmailConfigSafe(
  env: NodeJS.ProcessEnv,
  adminBaseUrl: string,
  fileKeys: readonly StoredKey[] = [],
): EmailConfig {
  try {
    return loadEmailConfig(env, adminBaseUrl, fileKeys);
  } catch (error) {
    if (!(error instanceof EmailConfigError)) throw error;
    const raw = (env["DP_EMAIL_TRANSPORT"] ?? "off").trim();
    const transport: EmailTransport = raw === "fake" || raw === "live" ? raw : "off";
    return {
      transport,
      keyring: null,
      keyringInfo: buildEmailKeyring(env, fileKeys).info,
      google: null,
      microsoft: null,
      redirectUri: `${adminBaseUrl.replace(/\/+$/, "")}${CRM_EMAIL_CALLBACK_PATH}`,
      syncIntervalSeconds: 0,
      initialDays: 30,
      pageSize: 50,
      sendAllowlist: null,
      problems: [{ code: error.code, variable: error.variable || "DP_EMAIL_TRANSPORT" }],
    };
  }
}

/** The variables a live provider still needs (empty: configured, or not a live transport). */
export function providerMissing(config: EmailConfig, provider: CrmMailboxProvider): string[] {
  // EMAIL-SETUP E2: an IMAP mailbox needs no platform application.
  if (config.transport !== "live" || config.problems.length > 0 || provider === "IMAP") return [];
  const prefix = provider === "GMAIL" ? "DP_EMAIL_GOOGLE" : "DP_EMAIL_MICROSOFT";
  const ok = provider === "GMAIL" ? config.google !== null : config.microsoft !== null;
  return ok ? [] : [`${prefix}_CLIENT_ID`, `${prefix}_CLIENT_SECRET`];
}

/** Whether a provider can be chosen in this deployment (fake: both; live: its OAuth client). */
export function providerConfigured(config: EmailConfig, provider: CrmMailboxProvider): boolean {
  if (config.transport === "off" || config.problems.length > 0 || !config.keyring) return false;
  // EMAIL-SETUP E2: IMAP / SMTP uses the owner's own server and password (no OAuth application).
  if (config.transport === "fake" || provider === "IMAP") return true;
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
