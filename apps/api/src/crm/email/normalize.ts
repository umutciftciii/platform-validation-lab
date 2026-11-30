/**
 * CRM-6: a provider message → the element `email_sync_store` takes (migration crm_6): addresses
 * lower case and valid, every value cut to its column, the direction decided, a text body
 * always present (derived from HTML when the message has no text part), control characters
 * removed. Attachments: name, type and size only (no content is fetched or stored).
 */
import { createHash } from "node:crypto";
import { htmlToText } from "./html.js";
import type { ProviderMessage } from "./providers/types.js";

export const LIMITS = {
  providerId: 400,
  internetMessageId: 998,
  subject: 998,
  address: 320,
  name: 320,
  recipients: 500,
  bodyText: 200_000,
  bodyHtml: 1_000_000,
  attachments: 100,
  attachmentName: 255,
  contentType: 127,
} as const;

export interface StoreMessage {
  providerMessageId: string;
  providerThreadId: string | null;
  internetMessageId: string | null;
  subject: string;
  fromAddress: string;
  fromName: string | null;
  to: string[];
  cc: string[];
  sentAt: string;
  direction: "INBOUND" | "OUTBOUND";
  /** EMAIL-SETUP E1: provider-classified bulk mail (kept only when it concerns a record). */
  bulk: boolean;
  bodyText: string;
  bodyHtml: string | null;
  attachments: { name: string; contentType: string; size: number }[];
  /** DP-381: what makes two copies the same e-mail (contentKeyOf). */
  contentKey: string;
  /** DP-381: the key proves the content (no attachment, nothing embedded or cut). */
  contentShareable: boolean;
}

// Control and format characters except tab and line breaks; lone surrogates.
const CONTROL =
  // eslint-disable-next-line no-control-regex -- control characters are what is removed here
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

export const cleanText = (s: string, max: number): string =>
  s.replace(LONE_SURROGATE, "").replace(CONTROL, "").replace(/\r\n?/g, "\n").slice(0, max);

const single = (s: string, max: number) =>
  cleanText(s, max * 2)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

/**
 * White space only: canonical Unicode (NFC — never NFKC, which turns "m²" into "m2") and every
 * run of white space (spaces, tabs, line breaks, CRLF, non-breaking spaces) as one space. Case,
 * punctuation, digits and symbols are kept: "1.000" ≠ "1000", "yapıldı." ≠ "yapıldı mı?".
 */
const plain = (s: string) => s.normalize("NFC").replace(/\s+/gu, " ").trim();

/** Link and resource addresses of an HTML body (href / src / background), in document order. */
function addressesOf(html: string): string[] {
  const out: string[] = [];
  const re = /\b(?:href|src|background)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/giu;
  for (const m of html.matchAll(re)) {
    out.push(plain((m[1] ?? m[2] ?? m[3] ?? "").replace(/&amp;/gi, "&")));
  }
  return out;
}

/** Content the metadata cannot show: inline (cid:) or embedded (data:) parts, embedded objects. */
const EMBEDDED =
  /\b(?:href|src|background)\s*=\s*["']?\s*(?:cid|data):|<\s*(?:object|embed|iframe|frame|video|audio|picture|source|svg|math|form|applet)\b/iu;

export interface ContentIdentity {
  /** SHA-256 (hex) of the normalised content (contentKeyOf). */
  key: string;
  /**
   * Whether the key proves the content: no attachment and nothing embedded (their bytes are
   * never fetched, so name, type and size could not prove two files equal), nothing cut to the
   * stored limits. Only such messages are ever shared between mailboxes.
   */
  shareable: boolean;
}

/**
 * DP-381 (ADR-032 D22, amended by migration 67): the identity of an e-mail's content — SHA-256
 * (hex) of the sender, the To and Cc recipients (each sorted: every copy carries the same
 * headers), the subject, the text body, the visible text of the HTML body (the text body when
 * there is no HTML part), the HTML's link and resource addresses, and the attachments' names,
 * types and sizes. Only white space and Unicode composition are normalised (`plain`), so a
 * copy rendered by another provider matches when it says exactly the same, and anything that
 * changes the meaning (a digit, a punctuation mark, the case, a link, an attachment) gives
 * another key. Two copies with the same Message-ID are one e-mail only when both are
 * `shareable` with the same key and send times within 15 minutes (email_message_copy_of);
 * otherwise each is stored on its own.
 */
export function contentKeyOf(m: {
  fromAddress: string;
  to: readonly string[];
  cc: readonly string[];
  subject: string;
  bodyText: string;
  bodyHtml?: string | null;
  attachments?: readonly { name: string; contentType: string; size: number }[];
  /** The body or the HTML was cut to the stored limits (LIMITS). */
  truncated?: boolean;
}): ContentIdentity {
  const list = (xs: readonly string[]) =>
    [...new Set(xs.map((a) => a.trim().toLowerCase()))].sort();
  const html = m.bodyHtml ?? null;
  const text = plain(m.bodyText);
  const attachments = (m.attachments ?? [])
    .map((a) => [plain(a.name), a.contentType.trim().toLowerCase(), a.size] as const)
    .sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y)));
  const key = createHash("sha256")
    .update(
      JSON.stringify([
        "dp-381/2",
        m.fromAddress.trim().toLowerCase(),
        list(m.to),
        list(m.cc),
        plain(m.subject),
        text,
        html === null ? text : plain(htmlToText(html)),
        html === null ? [] : addressesOf(html),
        attachments,
      ]),
    )
    .digest("hex");
  const shareable =
    attachments.length === 0 && !(html !== null && EMBEDDED.test(html)) && m.truncated !== true;
  return { key, shareable };
}

const ADDRESS = /^[^@\s<>"(),;:]+@[^@\s<>"(),;:]+\.[^@\s<>"(),;:]+$/;

export function cleanAddress(raw: string | null | undefined): string | null {
  const a = (raw ?? "").trim().toLowerCase();
  return a.length <= LIMITS.address && ADDRESS.test(a) ? a : null;
}

function addresses(list: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of list) {
    const a = cleanAddress(raw);
    if (a && !out.includes(a)) out.push(a);
    if (out.length >= LIMITS.recipients) break;
  }
  return out;
}

/** Null when the message cannot be stored (no provider id or no valid sender). */
export function toStoreMessage(m: ProviderMessage, mailboxAddress: string): StoreMessage | null {
  const id = m.providerMessageId?.trim();
  if (!id || id.length > LIMITS.providerId) return null;
  const from = cleanAddress(m.from?.address);
  if (!from) return null;
  const outbound = m.sent ?? from === mailboxAddress;
  const html = m.bodyHtml ? cleanText(m.bodyHtml, LIMITS.bodyHtml) : null;
  const fullText = m.bodyText ?? (html ? htmlToText(html) : "");
  const text = cleanText(fullText, LIMITS.bodyText);
  const truncated =
    fullText.length > LIMITS.bodyText || (m.bodyHtml ?? "").length > LIMITS.bodyHtml;
  const mid = (m.internetMessageId ?? "").trim().replace(/^<|>$/g, "").toLowerCase();
  const sent = Number.isNaN(m.sentAt.getTime()) ? new Date() : m.sentAt;
  const subject = single(m.subject ?? "", LIMITS.subject);
  const to = addresses(m.to);
  const cc = addresses(m.cc);
  const attachments = m.attachments.slice(0, LIMITS.attachments).map((a) => ({
    name: single(a.name, LIMITS.attachmentName) || "attachment",
    contentType:
      single(a.contentType, LIMITS.contentType).toLowerCase() || "application/octet-stream",
    size: Number.isSafeInteger(a.size) && a.size >= 0 ? a.size : 0,
  }));
  const identity = contentKeyOf({
    fromAddress: from,
    to,
    cc,
    subject,
    bodyText: text,
    bodyHtml: html && html.trim() ? html : null,
    attachments,
    // More attachments than the stored list: cut as well.
    truncated: truncated || m.truncated === true || m.attachments.length > LIMITS.attachments,
  });
  return {
    providerMessageId: id,
    providerThreadId: m.providerThreadId ? m.providerThreadId.slice(0, LIMITS.providerId) : null,
    internetMessageId:
      mid && mid.length <= LIMITS.internetMessageId && !/\s/.test(mid) ? mid : null,
    subject,
    fromAddress: from,
    fromName: m.from?.name ? single(m.from.name, LIMITS.name) || null : null,
    to,
    cc,
    sentAt: sent.toISOString(),
    direction: outbound ? "OUTBOUND" : "INBOUND",
    bulk: m.bulk === true,
    bodyText: text,
    bodyHtml: html && html.trim() ? html : null,
    attachments,
    contentKey: identity.key,
    contentShareable: identity.shareable,
  };
}
