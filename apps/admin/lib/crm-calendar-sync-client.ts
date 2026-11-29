/**
 * CRM R2 (ADR-032 D17): the calendar integration from the browser, through the admin's same-origin
 * proxy. The API decides everything (module on, permissions, consent state, calendars, mappings);
 * refusals map to `crmCalendarSync.rules.*` (or a provider reason code). No token or code is kept
 * in the browser beyond the callback page.
 */
import {
  ADMIN_CRM_CALENDAR_SYNC_API,
  CRM_CALENDAR_RULES,
  ErrorBodySchema,
  type CrmCalendarCallbackResponse,
  type CrmCalendarConnectResponse,
  type CrmCalendarConnectionResponse,
  type CrmCalendarLinkAction,
  type CrmCalendarListResponse,
  type CrmCalendarMeetingLinksResponse,
  type CrmCalendarProvider,
  type CrmCalendarSettingsResponse,
} from "@dream/contracts";
import type { Translate } from "./i18n/types";
import { browserT, codeMessage } from "./staff-client";

type CalendarRule = (typeof CRM_CALENDAR_RULES)[number] | "permission_denied";
const RULES: readonly string[] = [...CRM_CALENDAR_RULES, "permission_denied"];
const isRule = (r: string): r is CalendarRule => RULES.includes(r);

/** Provider reason codes shown translated (`crmCalendarSync.errorCodes.*`). */
export const CALENDAR_ERROR_CODES = [
  "token_revoked",
  "invalid_grant",
  "permission_denied",
  "rate_limited",
  "provider_unavailable",
  "network_error",
  "timeout",
  "bad_response",
  "not_found",
  "not_configured",
  "owner_no_access",
  "token_unreadable",
  "bad_meeting",
  "sync_failed",
] as const;

export function calendarErrorText(code: string, t: Translate): string {
  return (CALENDAR_ERROR_CODES as readonly string[]).includes(code)
    ? t(`crmCalendarSync.errorCodes.${code as (typeof CALENDAR_ERROR_CODES)[number]}`)
    : t("crmCalendarSync.errorCodes.other", { code });
}

export type CalendarCall<T> =
  { ok: true; data: T } | { ok: false; status: number; message: string; rule: string | null };

/** The message of a refused call, from the error envelope. */
export function calendarErrorMessage(
  json: unknown,
  t: Translate,
  fallback: string,
): { message: string; rule: string | null } {
  const parsed = ErrorBodySchema.safeParse(json);
  if (!parsed.success) return { message: fallback, rule: null };
  const { code, details } = parsed.data.error;
  const detail = details.find(
    (d): d is { path: string; rule: string } =>
      typeof d === "object" && d !== null && "path" in d && "rule" in d,
  );
  const rule = detail ? String(detail.rule) : null;
  if (rule && isRule(rule)) return { message: t(`crmCalendarSync.rules.${rule}`), rule };
  if (rule && (CALENDAR_ERROR_CODES as readonly string[]).includes(rule)) {
    return { message: calendarErrorText(rule, t), rule };
  }
  return { message: codeMessage(code, fallback, t), rule };
}

async function call<T>(
  method: "GET" | "POST",
  url: string,
  body?: unknown,
): Promise<CalendarCall<T>> {
  const t = browserT();
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers:
        method === "POST"
          ? { "Content-Type": "application/json", Accept: "application/json" }
          : { Accept: "application/json" },
      ...(method === "POST" ? { body: JSON.stringify(body ?? {}) } : {}),
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    return { ok: false, status: 0, message: t("staff.api.unreachable"), rule: null };
  }
  const json: unknown = await res.json().catch(() => null);
  if (res.ok) return { ok: true, data: json as T };
  return {
    ok: false,
    status: res.status,
    ...calendarErrorMessage(json, t, t("crmCalendarSync.rules.other")),
  };
}

const enc = encodeURIComponent;
const API = ADMIN_CRM_CALENDAR_SYNC_API;

export const startCalendarConnect = (siteId: string, provider: CrmCalendarProvider) =>
  call<CrmCalendarConnectResponse>("POST", `${API}/connect`, { siteId, provider });

export const finishCalendarConnect = (body: { state: string; code?: string; error?: string }) =>
  call<CrmCalendarCallbackResponse>("POST", `${API}/callback`, body);

export const listCalendars = (connectionId: string) =>
  call<CrmCalendarListResponse>("GET", `${API}/connections/${enc(connectionId)}/calendars`);

export const saveCalendarSettings = (
  connectionId: string,
  body: { calendarId: string; inviteAttendees: boolean; version: number },
) =>
  call<CrmCalendarSettingsResponse>(
    "POST",
    `${API}/connections/${enc(connectionId)}/settings`,
    body,
  );

export const disconnectCalendar = (connectionId: string) =>
  call<CrmCalendarConnectionResponse>("POST", `${API}/connections/${enc(connectionId)}/disconnect`);

export const decideCalendarLink = (linkId: string, action: CrmCalendarLinkAction) =>
  call<CrmCalendarMeetingLinksResponse>("POST", `${API}/links/${enc(linkId)}/decision`, { action });
