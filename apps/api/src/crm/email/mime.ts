/**
 * CRM R3 (ADR-032 D18): the RFC 5322 / MIME text of a plain-text e-mail, for the Gmail API's
 * `raw` send. One text/plain UTF-8 part, base64 (any language, no line-length or 8-bit issue);
 * non-ASCII header text as RFC 2047 encoded words. No HTML, no attachments, no tracking.
 *
 * Header injection is impossible by construction: addresses are re-validated here (no spaces,
 * brackets, separators or line breaks), the subject has its line breaks removed and every header
 * line is checked once more before the message is joined.
 */
import type { OutgoingMail } from "./providers/types.js";

const ADDRESS = /^[^@\s<>"(),;:\\]+@[^@\s<>"(),;:\\]+\.[^@\s<>"(),;:\\]+$/;
const MESSAGE_ID = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+$/;

export class MimeError extends Error {
  override name = "MimeError";
}

function address(a: string): string {
  const v = a.trim().toLowerCase();
  if (v.length > 320 || !ADDRESS.test(v)) throw new MimeError("invalid address");
  return v;
}

/** A Message-ID / In-Reply-To value in angle brackets (the platform's or the provider's). */
function messageIdHeader(id: string): string {
  const v = id.trim().replace(/^<|>$/g, "");
  if (v.length > 900 || !MESSAGE_ID.test(v)) throw new MimeError("invalid message id");
  return `<${v}>`;
}

/** RFC 2047 "B" encoded words (≤ 75 characters each) for text that is not printable ASCII. */
export function encodeWords(text: string): string {
  if (/^[\x20-\x7e]*$/.test(text)) return text;
  const words: string[] = [];
  let chunk = "";
  for (const ch of text) {
    // 45 bytes of UTF-8 → 60 base64 characters + 12 of "=?UTF-8?B?" and "?=" = 72.
    if (Buffer.byteLength(chunk + ch, "utf8") > 45) {
      words.push(chunk);
      chunk = "";
    }
    chunk += ch;
  }
  if (chunk) words.push(chunk);
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w, "utf8").toString("base64")}?=`).join("\r\n ");
}

/** The subject as one line (line breaks and control characters become spaces). */
// eslint-disable-next-line no-control-regex -- control characters are what is removed here
export const oneLine = (s: string): string => s.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();

/** "Re: …" unless the subject already starts with a reply prefix. */
export function replySubject(subject: string): string {
  const s = oneLine(subject);
  return /^(re|aw|sv|antw|ynt|ce)\s*:/i.test(s) ? s : `Re: ${s}`.trim();
}

function base64Lines(text: string): string {
  const b64 = Buffer.from(text.replace(/\r?\n/g, "\r\n"), "utf8").toString("base64");
  return (b64.match(/.{1,76}/g) ?? [""]).join("\r\n");
}

/** The whole message (CRLF line endings), ready for base64url. */
export function buildMime(mail: OutgoingMail, now: Date = new Date()): string {
  const to = mail.to.map(address);
  const cc = mail.cc.map(address);
  if (to.length === 0) throw new MimeError("no recipient");
  const headers: [string, string][] = [
    ["From", address(mail.from)],
    ["To", to.join(", ")],
    ...(cc.length ? ([["Cc", cc.join(", ")]] as [string, string][]) : []),
    ["Subject", encodeWords(oneLine(mail.subject))],
    ["Date", now.toUTCString().replace("GMT", "+0000")],
    ["Message-ID", messageIdHeader(mail.messageId)],
  ];
  if (mail.reply?.internetMessageId) {
    // A Message-ID of an unusual form is left out (Gmail still threads by threadId).
    let ref: string | null = null;
    try {
      ref = messageIdHeader(mail.reply.internetMessageId);
    } catch {
      ref = null;
    }
    if (ref) headers.push(["In-Reply-To", ref], ["References", ref]);
  }
  headers.push(
    ["MIME-Version", "1.0"],
    ["Content-Type", 'text/plain; charset="UTF-8"'],
    ["Content-Transfer-Encoding", "base64"],
  );
  const lines = headers.map(([k, v]) => `${k}: ${v}`);
  for (const line of lines) {
    // Only folded encoded words may continue a header; nothing else may start a new line.
    if (/\r(?!\n )|(?<!\r)\n|\r\n(?! )/.test(line)) throw new MimeError("header line break");
  }
  return `${lines.join("\r\n")}\r\n\r\n${base64Lines(mail.bodyText)}\r\n`;
}

/** A fresh Message-ID on the mailbox's domain for the outbound row `id`. */
export function newMessageId(outboundId: string, mailboxAddress: string, random: string): string {
  const domain = mailboxAddress.slice(mailboxAddress.lastIndexOf("@") + 1).toLowerCase();
  return `dpcrm.${outboundId.replace(/-/g, "")}.${random}@${domain}`;
}
