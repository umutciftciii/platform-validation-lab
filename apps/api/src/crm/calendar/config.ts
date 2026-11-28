/**
 * CRM R2 (ADR-032 D17): the environment of the calendar integration. Read once at start-up; errors
 * name the variable, never a value. The module switch itself is NOT here: it is the system
 * owner's (PlatformModuleState "calendar_sync", OFF by default); this is the operator layer below.
 *
 * | Variable                               | Meaning                                              |
 * | -------------------------------------- | ---------------------------------------------------- |
 * | DP_CALENDAR_TRANSPORT                  | off (default) / fake / live: where provider calls go |
 * | DP_CALENDAR_ENC_KEYS                   | keyring of the OAuth tokens (secret-box format);     |
 * |                                        | required unless off; distinct from every IAM, AI and |
 * |                                        | e-mail key                                           |
 * | DP_CALENDAR_GOOGLE_CLIENT_ID/_SECRET   | the Google Cloud OAuth client (Google Calendar API)  |
 * | DP_CALENDAR_MICROSOFT_CLIENT_ID/_SECRET| the Microsoft Entra app registration (Graph)         |
 * | DP_CALENDAR_MICROSOFT_TENANT           | tenant id or "organizations" (default)               |
 * | DP_CALENDAR_SYNC_INTERVAL_SECONDS      | worker polling, 10–3600 (default 60); 0 = no worker  |
 * | DP_CALENDAR_CHECK_INTERVAL_SECONDS     | read-back of written events, 300–604800 (21600)      |
 * | DP_CALENDAR_INVITES                    | off (default) / on: may attendees be invited at all  |
 * | DP_CALENDAR_TIME_ZONE                  | the events' display time zone (Europe/Amsterdam)     |
 *
 * - `off`: nothing can connect or synchronise (the overview says so); no other variable is needed.
 * - `fake`: the in-process fake provider (CI, fixtures): consent returns straight to the callback.
 * - `live`: the real providers; a provider without both client id and secret is "not configured"
 *   (it cannot be chosen; never a fake success).
 * - Invitations stay off unless DP_CALENDAR_INVITES=on AND the connection's owner switches them on:
 *   no test or fixture can mail a customer by accident.
 * The redirect URI is the admin origin (DP_ADMIN_BASE_URL) + /crm/calendar/callback; it must be
 * registered with both OAuth applications.
 */
import { CRM_CALENDAR_CALLBACK_PATH, type CrmCalendarProvider } from "@dream/contracts";
import { parseKeyring, type Keyring } from "../../iam/auth/secret-box.js";
import {
  intEnv,
  oauthClientFromEnv,
  platformSecretKeys,
  type OAuthClient,
} from "../email/config.js";

export type CalendarTransport = "off" | "fake" | "live";

export interface CalendarConfig {
  transport: CalendarTransport;
  /** Null when the transport is off. */
  keyring: Keyring | null;
  google: OAuthClient | null;
  microsoft: (OAuthClient & { tenant: string }) | null;
  redirectUri: string;
  syncIntervalSeconds: number;
  checkIntervalSeconds: number;
  invitesAllowed: boolean;
  timeZone: string;
}

export class CalendarConfigError extends Error {
  override name = "CalendarConfigError";
}

function wrap<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    throw new CalendarConfigError((error as Error).message);
  }
}

function validTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: zone });
    return /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+){0,2}$/.test(zone);
  } catch {
    return false;
  }
}

export function loadCalendarConfig(env: NodeJS.ProcessEnv, adminBaseUrl: string): CalendarConfig {
  const raw = (env["DP_CALENDAR_TRANSPORT"] ?? "off").trim() || "off";
  if (raw !== "off" && raw !== "fake" && raw !== "live") {
    throw new CalendarConfigError("DP_CALENDAR_TRANSPORT must be off, fake or live");
  }
  const transport: CalendarTransport = raw;
  const syncIntervalSeconds = wrap(() =>
    intEnv(env, "DP_CALENDAR_SYNC_INTERVAL_SECONDS", 60, 10, 3600, true),
  );
  const checkIntervalSeconds = wrap(() =>
    intEnv(env, "DP_CALENDAR_CHECK_INTERVAL_SECONDS", 21_600, 300, 604_800),
  );
  const invites = (env["DP_CALENDAR_INVITES"] ?? "off").trim() || "off";
  if (invites !== "off" && invites !== "on") {
    throw new CalendarConfigError("DP_CALENDAR_INVITES must be off or on");
  }
  const timeZone = (env["DP_CALENDAR_TIME_ZONE"] ?? "").trim() || "Europe/Amsterdam";
  if (!validTimeZone(timeZone)) {
    throw new CalendarConfigError("DP_CALENDAR_TIME_ZONE must be an IANA time zone");
  }
  const redirectUri = `${adminBaseUrl.replace(/\/+$/, "")}${CRM_CALENDAR_CALLBACK_PATH}`;
  const base = {
    redirectUri,
    syncIntervalSeconds,
    checkIntervalSeconds,
    invitesAllowed: invites === "on",
    timeZone,
  };
  if (transport === "off") {
    return { transport, keyring: null, google: null, microsoft: null, ...base };
  }
  const keyring = wrap(() => parseKeyring(env["DP_CALENDAR_ENC_KEYS"], "DP_CALENDAR_ENC_KEYS"));
  const others = platformSecretKeys(env);
  try {
    others.push(...parseKeyring(env["DP_EMAIL_ENC_KEYS"], "DP_EMAIL_ENC_KEYS").keys.values());
  } catch {
    // The e-mail integration reports its own variable.
  }
  for (const key of keyring.keys.values()) {
    if (others.some((k) => k.equals(key))) {
      throw new CalendarConfigError(
        "DP_CALENDAR_ENC_KEYS must differ from every IAM, AI and e-mail key",
      );
    }
  }
  if (transport === "fake") {
    return { transport, keyring, google: null, microsoft: null, ...base };
  }
  const google = wrap(() => oauthClientFromEnv(env, "DP_CALENDAR_GOOGLE"));
  const ms = wrap(() => oauthClientFromEnv(env, "DP_CALENDAR_MICROSOFT"));
  const tenant = (env["DP_CALENDAR_MICROSOFT_TENANT"] ?? "").trim() || "organizations";
  if (!/^[A-Za-z0-9.-]{1,100}$/.test(tenant)) {
    throw new CalendarConfigError("DP_CALENDAR_MICROSOFT_TENANT must be a tenant id or domain");
  }
  return { transport, keyring, google, microsoft: ms ? { ...ms, tenant } : null, ...base };
}

/** Whether a provider can be chosen in this deployment (fake: both; live: its OAuth client). */
export function calendarProviderConfigured(
  config: CalendarConfig,
  provider: CrmCalendarProvider,
): boolean {
  if (config.transport === "off") return false;
  if (config.transport === "fake") return true;
  return provider === "GOOGLE" ? config.google !== null : config.microsoft !== null;
}

/** Binds an encrypted token set to its connection (site, provider, address, owner). */
export function connectionTokenAad(c: {
  siteId: string;
  provider: CrmCalendarProvider;
  address: string;
  ownerUserId: string;
}): string {
  return `calendar-connection|${c.siteId}|${c.provider}|${c.address}|${c.ownerUserId}`;
}

/** Binds an encrypted PKCE verifier to its consent. */
export function calendarVerifierAad(stateId: string): string {
  return `calendar-oauth|${stateId}`;
}
