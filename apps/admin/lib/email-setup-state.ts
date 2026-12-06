/**
 * CRM-EMAIL-UX (ADR-032 D26): the four words of the e-mail set-up — Ready / Missing / Faulty /
 * Not connected — and their pill tones. A plain module (no "use client"), so the Settings page
 * (a server component) and the encryption panel (a client component) share it.
 */
import type { EmailKeyringStatus } from "@dream/contracts";
import type { PillTone } from "../components/ui";

export type SetupState = "ready" | "missing" | "error" | "notConnected";

export const SETUP_TONE: Record<SetupState, PillTone> = {
  ready: "success",
  missing: "amber",
  error: "danger",
  notConnected: "neutral",
};

/** The keyring's set-up state: records under an unknown key version make a ready keyring faulty. */
export function keyringSetupState(status: EmailKeyringStatus): SetupState {
  if (status.state === "ready") return status.records.unknownVersion > 0 ? "error" : "ready";
  if (status.state === "missing") return "missing";
  return "error";
}
