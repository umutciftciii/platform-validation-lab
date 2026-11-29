/**
 * A1 (DP-117, ADR-033): the signed-in staff member's own account actions from the browser, through
 * the admin's same-origin proxy. Every call is decided by the API (the session, a fresh step-up
 * for the password, the other devices and new recovery codes); `stepUp` tells the form to ask for
 * an authenticator code and try again.
 */
import type { RecoveryCodesResponse } from "@dream/contracts";
import { browserT, codeMessage, postJson, stepUp, type StaffCall } from "./staff-client";

const AUTH = "/api/v1/auth/staff";

export { stepUp };

export const signOutOtherDevices = () => postJson<undefined>(`${AUTH}/sessions/revoke-others`, {});

export const newRecoveryCodes = () =>
  postJson<RecoveryCodesResponse>(`${AUTH}/mfa/recovery-codes`, {});

/** Signs out one of the caller's own devices (the current one: this device). */
export async function signOutDevice(id: string): Promise<StaffCall<undefined>> {
  const t = browserT();
  let res: Response;
  try {
    res = await fetch(`${AUTH}/sessions/${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: { Accept: "application/json" },
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    return { ok: false, status: 0, message: t("staff.api.unreachable"), stepUp: false };
  }
  if (res.ok) return { ok: true, data: undefined };
  const json = (await res.json().catch(() => null)) as { error?: { code?: string } } | null;
  return {
    ok: false,
    status: res.status,
    message: codeMessage(json?.error?.code ?? null, t("account.errors.failed"), t),
    stepUp: false,
  };
}

/** The password policy rules of a refused change (AUTH_PASSWORD_POLICY details). */
export async function changePasswordDetailed(
  currentPassword: string,
  newPassword: string,
): Promise<
  | { ok: true }
  | {
      ok: false;
      stepUp: boolean;
      kind: "credentials" | "policy" | "other";
      rules: string[];
      message: string;
    }
> {
  const t = browserT();
  let res: Response;
  try {
    res = await fetch(`${AUTH}/password/change`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ currentPassword, newPassword }),
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    return {
      ok: false,
      stepUp: false,
      kind: "other",
      rules: [],
      message: t("staff.api.unreachable"),
    };
  }
  if (res.ok) return { ok: true };
  const json = (await res.json().catch(() => null)) as {
    error?: { code?: string; details?: unknown[] };
  } | null;
  const code = json?.error?.code ?? null;
  const rules = (json?.error?.details ?? []).filter((d): d is string => typeof d === "string");
  return {
    ok: false,
    stepUp: code === "AUTH_STEP_UP_REQUIRED",
    kind:
      code === "AUTH_INVALID_CREDENTIALS"
        ? "credentials"
        : code === "AUTH_PASSWORD_POLICY"
          ? "policy"
          : "other",
    rules,
    message: codeMessage(code, t("account.errors.failed"), t),
  };
}
