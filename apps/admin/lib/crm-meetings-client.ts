/**
 * CRM R1 (DP-351, ADR-032 D16): meetings from the browser, through the admin's same-origin proxy.
 * The API decides every change (crm:manage on the site, the responsible staff member, overlaps,
 * a final meeting); refusals map to readable messages that name the field (`crmMeetings.errors`).
 */
import {
  ADMIN_CRM_MEETINGS_API,
  ErrorBodySchema,
  type CrmMeetingCancelInput,
  type CrmMeetingCompleteInput,
  type CrmMeetingConflictsResponse,
  type CrmMeetingCreateInput,
  type CrmMeetingResponse,
  type CrmMeetingUpdateInput,
} from "@dream/contracts";
import type { Translate } from "./i18n/types";
import { browserT, codeMessage } from "./staff-client";

/** Fields of the meeting form (errors point at them). */
export const MEETING_FIELDS = [
  "siteId",
  "title",
  "description",
  "startsAt",
  "endsAt",
  "location",
  "onlineUrl",
  "ownerUserId",
  "reminderMinutes",
  "companyId",
  "personIds",
  "notes",
  "reason",
] as const;
export type MeetingField = (typeof MEETING_FIELDS)[number];

const RULES = [
  "meeting_conflict",
  "meeting_final",
  "owner_not_eligible",
  "not_here",
  "stale",
  "db_guard",
] as const;
export type MeetingRule = (typeof RULES)[number];

export type MeetingCall<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      status: number;
      message: string;
      field: MeetingField | null;
      rule: MeetingRule | null;
    };

/** The message of a refused meeting request, from the error envelope. */
export function meetingErrorMessage(
  json: unknown,
  t: Translate,
): { message: string; field: MeetingField | null; rule: MeetingRule | null } {
  const parsed = ErrorBodySchema.safeParse(json);
  if (!parsed.success)
    return { message: t("crmMeetings.errors.saveFailed"), field: null, rule: null };
  const { code, details } = parsed.data.error;
  const detail = details.find(
    (d): d is { path: string; rule: string } =>
      typeof d === "object" && d !== null && "path" in d && "rule" in d,
  );
  const path = detail ? (String(detail.path).split(".")[0] ?? "") : "";
  const field = (MEETING_FIELDS as readonly string[]).includes(path)
    ? (path as MeetingField)
    : null;
  const rule =
    detail && (RULES as readonly string[]).includes(detail.rule)
      ? (detail.rule as MeetingRule)
      : null;
  if (rule) {
    if (rule === "not_here" && field === "companyId") {
      return { message: t("crmMeetings.errors.companyNotHere"), field, rule };
    }
    return { message: t(`crmMeetings.errors.${rule}`), field, rule };
  }
  if (code === "VALIDATION_FAILED" && field) {
    const key =
      field === "endsAt"
        ? "endsAt"
        : field === "companyId" && detail?.rule === "custom"
          ? "withWhom"
          : null;
    return {
      message: key
        ? t(`crmMeetings.errors.${key}`)
        : t("crmMeetings.errors.invalidField", { field: t(`crmMeetings.fields.${field}`) }),
      field,
      rule: null,
    };
  }
  return {
    message: codeMessage(code, t("crmMeetings.errors.saveFailed"), t),
    field: null,
    rule: null,
  };
}

async function call<T>(
  method: "GET" | "POST",
  url: string,
  body?: unknown,
): Promise<MeetingCall<T>> {
  const t = browserT();
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers:
        method === "POST"
          ? { "Content-Type": "application/json", Accept: "application/json" }
          : { Accept: "application/json" },
      ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    return { ok: false, status: 0, message: t("staff.api.unreachable"), field: null, rule: null };
  }
  const json: unknown = await res.json().catch(() => null);
  if (res.ok) return { ok: true, data: json as T };
  return { ok: false, status: res.status, ...meetingErrorMessage(json, t) };
}

const enc = encodeURIComponent;

export const createMeeting = (body: CrmMeetingCreateInput) =>
  call<CrmMeetingResponse>("POST", ADMIN_CRM_MEETINGS_API, body);

export const updateMeeting = (id: string, body: CrmMeetingUpdateInput) =>
  call<CrmMeetingResponse>("POST", `${ADMIN_CRM_MEETINGS_API}/${enc(id)}`, body);

export const completeMeeting = (id: string, body: CrmMeetingCompleteInput) =>
  call<CrmMeetingResponse>("POST", `${ADMIN_CRM_MEETINGS_API}/${enc(id)}/complete`, body);

export const cancelMeeting = (id: string, body: CrmMeetingCancelInput) =>
  call<CrmMeetingResponse>("POST", `${ADMIN_CRM_MEETINGS_API}/${enc(id)}/cancel`, body);

export const meetingConflicts = (q: {
  siteId: string;
  startsAt: string;
  endsAt: string;
  ownerUserId: string;
  personIds: readonly string[];
  exceptId?: string;
}) =>
  call<CrmMeetingConflictsResponse>(
    "GET",
    `${ADMIN_CRM_MEETINGS_API}/conflicts?${new URLSearchParams({
      siteId: q.siteId,
      startsAt: q.startsAt,
      endsAt: q.endsAt,
      ownerUserId: q.ownerUserId,
      ...(q.personIds.length ? { personIds: q.personIds.join(",") } : {}),
      ...(q.exceptId ? { exceptId: q.exceptId } : {}),
    }).toString()}`,
  );
