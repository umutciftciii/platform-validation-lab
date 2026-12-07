/**
 * CRM-EMAIL-UX (ADR-032 D26): CRM → E-mail → Settings → Encryption from the browser (same-origin
 * proxy). Set-up, rotation, resumption and roll-back may answer "step-up required" (`stepUp:
 * true`: the panel asks for an authenticator code and retries). The API's refusals map to
 * `crmEmail.keyring.rules.*`; everything else as the Owner Console's calls. A key typed by the
 * owner is sent once in the request body and kept in no storage of the browser.
 */
import {
  EMAIL_KEYRING_API,
  ErrorBodySchema,
  type EmailKeyringChangeResponse,
  type EmailKeyringKeyInput,
  type EmailKeyringVerifyResponse,
} from "@dream/contracts";
import { browserT, codeMessage, type StaffCall } from "./staff-client";

export const KEYRING_RULES = [
  "store_unavailable",
  "store_not_writable",
  "store_damaged",
  "already_configured",
  "orphaned_records",
  "not_configured",
  "invalid_key",
  "key_reused",
  "write_failed",
  "rewrite_failed",
  "nothing_to_roll_back",
] as const;
type Rule = (typeof KEYRING_RULES)[number];
const isRule = (r: string): r is Rule => (KEYRING_RULES as readonly string[]).includes(r);

async function post<T>(p: string, body: unknown): Promise<StaffCall<T>> {
  const t = browserT();
  let res: Response;
  try {
    res = await fetch(`${EMAIL_KEYRING_API}${p}`, {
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
  if (res.ok) return { ok: true, data: json as T };
  const parsed = ErrorBodySchema.safeParse(json);
  const code = parsed.success ? parsed.data.error.code : null;
  const rule = parsed.success
    ? parsed.data.error.details
        .map((d) => (typeof d === "object" && d && "rule" in d ? String(d.rule) : ""))
        .find((r) => isRule(r))
    : undefined;
  const message =
    rule && isRule(rule)
      ? t(`crmEmail.keyring.rules.${rule}`)
      : codeMessage(code, t("owner.api.failed"), t);
  return { ok: false, status: res.status, message, stepUp: code === "AUTH_STEP_UP_REQUIRED" };
}

export const verifyEmailKeyring = () => post<EmailKeyringVerifyResponse>("/verify", {});
export const setUpEmailKeyring = (body: EmailKeyringKeyInput) =>
  post<EmailKeyringChangeResponse>("/setup", body);
export const rotateEmailKeyring = (body: EmailKeyringKeyInput) =>
  post<EmailKeyringChangeResponse>("/rotate", body);
export const reencryptEmailKeyring = (reason: string) =>
  post<EmailKeyringChangeResponse>("/reencrypt", { reason });
export const rollBackEmailKeyring = (version: number, reason: string) =>
  post<EmailKeyringChangeResponse>("/rollback", { version, reason });
