/**
 * CRM R2: a calendar connection's OAuth tokens, encrypted at rest with DP_CALENDAR_ENC_KEYS
 * (AES-256-GCM, secret-box) and bound to the connection (site, provider, address, owner) by the
 * additional authenticated data, so a ciphertext copied to another connection does not decrypt.
 */
import { decryptSecret, encryptSecret } from "../../iam/auth/secret-box.js";
import { connectionTokenAad, type CalendarConfig } from "./config.js";
import type { TokenSet } from "./providers/types.js";

export type ConnectionRef = Parameters<typeof connectionTokenAad>[0];

export function sealCalendarTokens(config: CalendarConfig, c: ConnectionRef, t: TokenSet): string {
  if (!config.keyring) throw new Error("calendar keyring missing");
  return encryptSecret(
    config.keyring,
    Buffer.from(JSON.stringify(t), "utf8"),
    connectionTokenAad(c),
  );
}

export function openCalendarTokens(
  config: CalendarConfig,
  c: ConnectionRef,
  stored: string,
): TokenSet {
  if (!config.keyring) throw new Error("calendar keyring missing");
  const parsed = JSON.parse(
    decryptSecret(config.keyring, stored, connectionTokenAad(c)).toString("utf8"),
  ) as TokenSet;
  if (typeof parsed?.accessToken !== "string" || typeof parsed.refreshToken !== "string") {
    throw new Error("malformed token set");
  }
  return parsed;
}
