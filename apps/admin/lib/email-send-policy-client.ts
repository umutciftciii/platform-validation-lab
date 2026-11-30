/**
 * DP-391 (ADR-032 D24): System administration → E-mail sending from the browser (same-origin
 * proxy). Changes may answer "step-up required" (`stepUp: true`: the page asks for an
 * authenticator code and retries). The API's refusals of this screen map to
 * `owner.emailSending.rules.*`; everything else as the Owner Console's calls.
 */
import {
  EMAIL_SEND_POLICY_API,
  ErrorBodySchema,
  type EmailSendAllowAddInput,
  type EmailSendAllowRemoveInput,
  type EmailSendModeInput,
  type EmailSendPolicyResponse,
} from "@dream/contracts";
import { browserT, codeMessage, type StaffCall } from "./staff-client";

const RULES = ["stale_version", "entry_exists", "list_full", "entry_not_saved"] as const;
type Rule = (typeof RULES)[number];
const isRule = (r: string): r is Rule => (RULES as readonly string[]).includes(r);

async function post(url: string, body: unknown): Promise<StaffCall<EmailSendPolicyResponse>> {
  const t = browserT();
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body ?? {}),
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    return { ok: false, status: 0, message: t("owner.api.unreachable"), stepUp: false };
  }
  const json: unknown = await res.json().catch(() => null);
  if (res.ok) return { ok: true, data: json as EmailSendPolicyResponse };
  const parsed = ErrorBodySchema.safeParse(json);
  const code = parsed.success ? parsed.data.error.code : null;
  const rule = parsed.success
    ? parsed.data.error.details
        .map((d) => (typeof d === "object" && d && "rule" in d ? String(d.rule) : ""))
        .find((r) => isRule(r))
    : undefined;
  const message =
    rule && isRule(rule)
      ? t(`owner.emailSending.rules.${rule}`)
      : code === "VALIDATION_FAILED"
        ? t("owner.emailSending.invalidEntry")
        : codeMessage(code, t("owner.api.failed"), t);
  return { ok: false, status: res.status, message, stepUp: code === "AUTH_STEP_UP_REQUIRED" };
}

export const setSendMode = (body: EmailSendModeInput) =>
  post(`${EMAIL_SEND_POLICY_API}/mode`, body);

export const addSendAllowEntry = (body: EmailSendAllowAddInput) =>
  post(`${EMAIL_SEND_POLICY_API}/entries`, body);

export const removeSendAllowEntry = (body: EmailSendAllowRemoveInput) =>
  post(`${EMAIL_SEND_POLICY_API}/entries/remove`, body);
