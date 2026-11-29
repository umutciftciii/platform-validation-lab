/**
 * EMAIL-SETUP E1 (DP-368, ADR-032 D20): System administration → E-mail integrations from the
 * browser (same-origin proxy). Saving and removing may answer "step-up required" (`stepUp: true`,
 * the page asks for an authenticator code and retries). The API's refusals of this screen map to
 * `owner.emailIntegrations.rules.*`; everything else as the Owner Console's calls.
 */
import {
  EMAIL_INTEGRATIONS_API,
  ErrorBodySchema,
  type EmailIntegrationChangeResponse,
  type EmailIntegrationDiagnosis,
  type EmailIntegrationProvider,
  type EmailIntegrationRemoveInput,
  type EmailIntegrationSaveInput,
} from "@dream/contracts";
import { browserT, codeMessage, type StaffCall } from "./staff-client";

const RULES = [
  "stale_version",
  "secret_required",
  "keyring_missing",
  "nothing_stored",
  "microsoft_only",
] as const;
type Rule = (typeof RULES)[number];
const isRule = (r: string): r is Rule => (RULES as readonly string[]).includes(r);

async function post<T>(url: string, body: unknown): Promise<StaffCall<T>> {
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
      ? t(`owner.emailIntegrations.rules.${rule}`)
      : codeMessage(code, t("owner.api.failed"), t);
  return { ok: false, status: res.status, message, stepUp: code === "AUTH_STEP_UP_REQUIRED" };
}

const path = (p: EmailIntegrationProvider) => `${EMAIL_INTEGRATIONS_API}/${p.toLowerCase()}`;

export const saveEmailIntegration = (
  p: EmailIntegrationProvider,
  body: EmailIntegrationSaveInput,
) => post<EmailIntegrationChangeResponse>(path(p), body);

export const removeEmailIntegration = (
  p: EmailIntegrationProvider,
  body: EmailIntegrationRemoveInput,
) => post<EmailIntegrationChangeResponse>(`${path(p)}/remove`, body);

export const diagnoseEmailIntegration = (p: EmailIntegrationProvider) =>
  post<EmailIntegrationDiagnosis>(`${path(p)}/diagnose`, {});
