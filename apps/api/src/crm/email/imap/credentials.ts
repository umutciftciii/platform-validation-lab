/**
 * EMAIL-SETUP E2 (DP-373, ADR-032 D21): an IMAP / SMTP mailbox's credentials and settings.
 *
 * They travel through the provider-independent paths (sync worker, send) as a TokenSet so those
 * paths stay one: `accessToken` carries the JSON below, `refreshToken` is a marker and the set
 * never expires (no refresh is ever asked for; a refused password is `auth_failed`, which needs the
 * owner — never a retry with the same password). The whole set is sealed with DP_EMAIL_ENC_KEYS
 * (secret-box, additional data bound to site, provider, address and owner: tokens.ts), so the
 * password is encrypted at rest exactly like an OAuth token and dp_app can never read it.
 *
 * The non-secret part (`ImapServerSettings`) is also stored readable on the mailbox
 * ("serverSettings") so its owner sees and edits the servers without the password being opened.
 */
import {
  CrmImapEndpointSchema,
  CrmSentCopySchema,
  CrmSmtpEndpointSchema,
  EmailSchema,
  type CrmImapDiscoverySource,
  type CrmMailEndpoint,
  type CrmSentCopy,
} from "@dream/contracts";
import type { TokenSet } from "../providers/types.js";

export const IMAP_TOKEN_MARKER = "imap-credentials-v1";

export interface ImapServerSettings {
  imap: CrmMailEndpoint;
  smtp: CrmMailEndpoint;
  username: string;
  senderName: string | null;
  sentCopy: CrmSentCopy;
  /** How the settings were found when the mailbox was connected (audit, support). */
  source: CrmImapDiscoverySource | "manual";
}

export interface ImapCredentials extends ImapServerSettings {
  v: 1;
  address: string;
  password: string;
}

const SOURCES = new Set(["known", "autoconfig", "ispdb", "dns_srv", "mx", "none", "manual"]);

/** The credentials as stored, or null when the value is not exactly that shape. */
function parseCredentials(raw: unknown): ImapCredentials | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const keys = Object.keys(r).sort().join(",");
  if (keys !== "address,imap,password,senderName,sentCopy,smtp,source,username,v") return null;
  const address = EmailSchema.safeParse(r["address"]);
  const imap = CrmImapEndpointSchema.safeParse(r["imap"]);
  const smtp = CrmSmtpEndpointSchema.safeParse(r["smtp"]);
  const sentCopy = CrmSentCopySchema.safeParse(r["sentCopy"]);
  const str = (v: unknown, max: number) =>
    typeof v === "string" && v.length >= 1 && v.length <= max;
  if (
    r["v"] !== 1 ||
    !address.success ||
    !imap.success ||
    !smtp.success ||
    !sentCopy.success ||
    !str(r["username"], 320) ||
    !str(r["password"], 1024) ||
    !(
      r["senderName"] === null ||
      (typeof r["senderName"] === "string" && r["senderName"].length <= 120)
    ) ||
    !(typeof r["source"] === "string" && SOURCES.has(r["source"]))
  ) {
    return null;
  }
  return {
    v: 1,
    address: address.data,
    username: r["username"] as string,
    password: r["password"] as string,
    imap: imap.data,
    smtp: smtp.data,
    senderName: r["senderName"] as string | null,
    sentCopy: sentCopy.data,
    source: r["source"] as ImapServerSettings["source"],
  };
}

export function toTokenSet(c: ImapCredentials): TokenSet {
  return {
    accessToken: JSON.stringify(
      parseCredentials({ ...c }) ??
        (() => {
          throw new MalformedCredentials();
        })(),
    ),
    refreshToken: IMAP_TOKEN_MARKER,
    expiresAt: Number.MAX_SAFE_INTEGER,
  };
}

/** The credentials of an opened token set; throws `MalformedCredentials` when it is not one. */
export function fromTokenSet(t: TokenSet): ImapCredentials {
  if (t.refreshToken !== IMAP_TOKEN_MARKER) throw new MalformedCredentials();
  let raw: unknown;
  try {
    raw = JSON.parse(t.accessToken);
  } catch {
    throw new MalformedCredentials();
  }
  const parsed = parseCredentials(raw);
  if (!parsed) throw new MalformedCredentials();
  return parsed;
}

export class MalformedCredentials extends Error {
  override name = "MalformedCredentials";
  constructor() {
    super("malformed IMAP credentials");
  }
}

/** The readable settings stored on the mailbox (never the password). */
export function serverSettingsOf(c: ImapServerSettings): ImapServerSettings {
  return {
    imap: { ...c.imap },
    smtp: { ...c.smtp },
    username: c.username,
    senderName: c.senderName,
    sentCopy: c.sentCopy,
    source: c.source,
  };
}
