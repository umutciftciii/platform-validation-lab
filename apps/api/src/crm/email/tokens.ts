/**
 * CRM-6: a mailbox's OAuth tokens, encrypted at rest with DP_EMAIL_ENC_KEYS (AES-256-GCM,
 * secret-box) and bound to the mailbox (site, provider, address, owner) by the additional
 * authenticated data, so a ciphertext copied to another mailbox does not decrypt.
 */
import { decryptSecret, encryptSecret } from "../../iam/auth/secret-box.js";
import { mailboxTokenAad, type EmailConfig } from "./config.js";
import type { TokenSet } from "./providers/types.js";

export function sealTokens(
  config: EmailConfig,
  m: Parameters<typeof mailboxTokenAad>[0],
  t: TokenSet,
): string {
  if (!config.keyring) throw new Error("e-mail keyring missing");
  return encryptSecret(config.keyring, Buffer.from(JSON.stringify(t), "utf8"), mailboxTokenAad(m));
}

export function openTokens(
  config: EmailConfig,
  m: Parameters<typeof mailboxTokenAad>[0],
  stored: string,
): TokenSet {
  if (!config.keyring) throw new Error("e-mail keyring missing");
  const parsed = JSON.parse(
    decryptSecret(config.keyring, stored, mailboxTokenAad(m)).toString("utf8"),
  ) as TokenSet;
  if (typeof parsed?.accessToken !== "string" || typeof parsed.refreshToken !== "string") {
    throw new Error("malformed token set");
  }
  return parsed;
}
