/**
 * Customer memberships from the browser (DP-039 / DP-040, ADR-037), through the admin's
 * same-origin proxy. The API decides every change (membership:manage on the membership's site, a
 * fresh MFA step-up, the status machine, optimistic concurrency); the database checks it again.
 */
import {
  ADMIN_MEMBERS_API,
  ErrorBodySchema,
  type AdminMemberDecisionRequest,
  type AdminMemberDetail,
  type AdminMemberDocumentOptionsResponse,
  type MemberDecision,
} from "@dream/contracts";
import type { Translate } from "./i18n/types";
import { browserT, codeMessage, type StaffCall } from "./staff-client";

type Method = "GET" | "POST" | "DELETE";

/** The API rules of a refused membership change that have their own message. */
const MEMBER_RULES = ["stale", "transition", "required"] as const;

/** The message of a refused call (rule first, then the code); exported for tests. */
export function memberErrorMessage(
  json: unknown,
  t: Translate,
): { message: string; stepUp: boolean } {
  const parsed = ErrorBodySchema.safeParse(json);
  if (!parsed.success) return { message: t("members.errors.failed"), stepUp: false };
  const { code, details } = parsed.data.error;
  const rule = details
    .map((d) => (typeof d === "object" && d && "rule" in d ? String(d.rule) : ""))
    .find((r): r is (typeof MEMBER_RULES)[number] =>
      (MEMBER_RULES as readonly string[]).includes(r),
    );
  const message = rule
    ? t(`members.errors.${rule}`)
    : code === "FORBIDDEN"
      ? t("members.errors.forbidden")
      : codeMessage(code, t("members.errors.failed"), t);
  return { message, stepUp: code === "AUTH_STEP_UP_REQUIRED" };
}

async function call<T>(method: Method, path: string, body?: unknown): Promise<StaffCall<T>> {
  const t = browserT();
  let res: Response;
  try {
    res = await fetch(`${ADMIN_MEMBERS_API}${path}`, {
      method,
      headers: {
        Accept: "application/json",
        ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
      },
      ...(method === "POST" ? { body: JSON.stringify(body ?? {}) } : {}),
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    return { ok: false, status: 0, message: t("members.errors.unreachable"), stepUp: false };
  }
  const json: unknown = res.status === 204 ? null : await res.json().catch(() => null);
  if (res.ok) return { ok: true, data: json as T };
  return { ok: false, status: res.status, ...memberErrorMessage(json, t) };
}

const enc = encodeURIComponent;

export const decideMember = (
  id: string,
  decision: MemberDecision,
  body: AdminMemberDecisionRequest,
) => call<AdminMemberDetail>("POST", `/${enc(id)}/${decision}`, body);

export const setMemberDocumentScope = (id: string, allMemberDocuments: boolean, version: number) =>
  call<AdminMemberDetail>("POST", `/${enc(id)}/document-scope`, { allMemberDocuments, version });

export const grantMemberDocument = (id: string, documentId: string) =>
  call<AdminMemberDetail>("POST", `/${enc(id)}/documents`, { documentId });

export const revokeMemberDocument = (id: string, accessId: string) =>
  call<AdminMemberDetail>("DELETE", `/${enc(id)}/documents/${enc(accessId)}`);

export const memberDocumentOptions = (id: string) =>
  call<AdminMemberDocumentOptionsResponse>("GET", `/${enc(id)}/document-options`);
