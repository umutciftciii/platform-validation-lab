/**
 * CRM-6: a provider message → the element `email_sync_store` takes (migration crm_6): addresses
 * lower case and valid, every value cut to its column, the direction decided, a text body
 * always present (derived from HTML when the message has no text part), control characters
 * removed. Attachments: name, type and size only (no content is fetched or stored).
 */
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
  const text = cleanText(m.bodyText ?? (html ? htmlToText(html) : ""), LIMITS.bodyText);
  const mid = (m.internetMessageId ?? "").trim().replace(/^<|>$/g, "").toLowerCase();
  const sent = Number.isNaN(m.sentAt.getTime()) ? new Date() : m.sentAt;
  return {
    providerMessageId: id,
    providerThreadId: m.providerThreadId ? m.providerThreadId.slice(0, LIMITS.providerId) : null,
    internetMessageId:
      mid && mid.length <= LIMITS.internetMessageId && !/\s/.test(mid) ? mid : null,
    subject: single(m.subject ?? "", LIMITS.subject),
    fromAddress: from,
    fromName: m.from?.name ? single(m.from.name, LIMITS.name) || null : null,
    to: addresses(m.to),
    cc: addresses(m.cc),
    sentAt: sent.toISOString(),
    direction: outbound ? "OUTBOUND" : "INBOUND",
    bulk: m.bulk === true,
    bodyText: text,
    bodyHtml: html && html.trim() ? html : null,
    attachments: m.attachments.slice(0, LIMITS.attachments).map((a) => ({
      name: single(a.name, LIMITS.attachmentName) || "attachment",
      contentType:
        single(a.contentType, LIMITS.contentType).toLowerCase() || "application/octet-stream",
      size: Number.isSafeInteger(a.size) && a.size >= 0 ? a.size : 0,
    })),
  };
}
