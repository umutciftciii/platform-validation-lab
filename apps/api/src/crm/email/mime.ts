/**
 * CRM R3 (ADR-032 D18): the RFC 5322 / MIME text of a plain-text e-mail, for the Gmail API's
 * `raw` send. One text/plain UTF-8 part, base64 (any language, no line-length or 8-bit issue);
 * non-ASCII header text as RFC 2047 encoded words. No HTML, no attachments, no tracking.
 *
 * Header injection is impossible by construction: addresses are re-validated here (no spaces,
 * brackets, separators or line breaks), the subject has its line breaks removed and every header
 * line is checked once more before the message is joined.
 *
 * EMAIL-SETUP E2 (ADR-032 D21): the same builder writes the SMTP message of an IMAP mailbox
 * (and the copy saved in its Sent folder): the sender's display name (From), the References
 * chain of a conversation and — for the provider layer; the CRM's compose form still sends plain
 * text — an HTML alternative and attachments (multipart/alternative inside multipart/mixed, every
 * part base64, file names as RFC 2231 UTF-8 parameters). Without them the output is unchanged.
 */
import { randomBytes } from "node:crypto";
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
  return base64Of(Buffer.from(text.replace(/\r?\n/g, "\r\n"), "utf8"));
}

function base64Of(bytes: Buffer): string {
  return (bytes.toString("base64").match(/.{1,76}/g) ?? [""]).join("\r\n");
}

/** `"Name" <address>` (printable ASCII) or `=?UTF-8?B?…?= <address>`; the address alone without. */
function mailbox(addr: string, name: string | null | undefined): string {
  const a = address(addr);
  const n = oneLine(name ?? "").replace(/["\\<>]/g, "");
  if (!n) return a;
  return /^[\x20-\x7e]*$/.test(n) ? `"${n}" <${a}>` : `${encodeWords(n)} <${a}>`;
}

/** A MIME type `type/subtype` of safe characters, else application/octet-stream. */
function mimeType(t: string): string {
  const v = t.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/.test(v)
    ? v
    : "application/octet-stream";
}

/** RFC 2231 `filename*=UTF-8''…` (any language; no quoting or line-break issue). */
function filenameParam(name: string): string {
  const n = oneLine(name).slice(0, 200) || "attachment";
  const enc = encodeURIComponent(n).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `filename*=UTF-8''${enc}`;
}

/** A MIME boundary that cannot occur in base64 bodies (it contains "="). */
const boundary = (kind: string) => `=_dpcrm_${kind}_${randomBytes(12).toString("hex")}`;

/** The body (Content-Type headers and content) of the e-mail. */
function bodyOf(mail: OutgoingMail): { headers: [string, string][]; content: string } {
  const text: [string, string][] = [
    ["Content-Type", 'text/plain; charset="UTF-8"'],
    ["Content-Transfer-Encoding", "base64"],
  ];
  const html = mail.bodyHtml?.trim() ? mail.bodyHtml : null;
  const files = mail.attachments ?? [];
  if (!html && files.length === 0) return { headers: text, content: base64Lines(mail.bodyText) };
  const part = (headers: [string, string][], content: string) =>
    `${headers.map(([k, v]) => `${k}: ${v}`).join("\r\n")}\r\n\r\n${content}\r\n`;
  let main: { headers: [string, string][]; content: string } = {
    headers: text,
    content: base64Lines(mail.bodyText),
  };
  if (html) {
    const b = boundary("alt");
    main = {
      headers: [["Content-Type", `multipart/alternative; boundary="${b}"`]],
      content:
        `--${b}\r\n${part(text, base64Lines(mail.bodyText))}` +
        `--${b}\r\n${part(
          [
            ["Content-Type", 'text/html; charset="UTF-8"'],
            ["Content-Transfer-Encoding", "base64"],
          ],
          base64Lines(html),
        )}--${b}--`,
    };
  }
  if (files.length === 0) return main;
  const b = boundary("mixed");
  let content = `--${b}\r\n${part(main.headers, main.content)}`;
  for (const f of files) {
    content += `--${b}\r\n${part(
      [
        ["Content-Type", mimeType(f.contentType)],
        ["Content-Disposition", `attachment; ${filenameParam(f.name)}`],
        ["Content-Transfer-Encoding", "base64"],
      ],
      base64Of(f.content),
    )}`;
  }
  return {
    headers: [["Content-Type", `multipart/mixed; boundary="${b}"`]],
    content: `${content}--${b}--`,
  };
}

/** The whole message (CRLF line endings), ready for base64url. */
export function buildMime(mail: OutgoingMail, now: Date = new Date()): string {
  const to = mail.to.map(address);
  const cc = mail.cc.map(address);
  if (to.length === 0) throw new MimeError("no recipient");
  const headers: [string, string][] = [
    ["From", mailbox(mail.from, mail.fromName)],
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
    if (ref) {
      // EMAIL-SETUP E2: the conversation's earlier ids first (well-formed ones only, ≤ 20).
      const earlier: string[] = [];
      for (const id of mail.references ?? []) {
        try {
          const h = messageIdHeader(id);
          if (h !== ref && !earlier.includes(h)) earlier.push(h);
        } catch {
          // left out
        }
      }
      headers.push(
        ["In-Reply-To", ref],
        ["References", [...earlier.slice(-20), ref].join("\r\n ")],
      );
    }
  }
  const body = bodyOf(mail);
  headers.push(["MIME-Version", "1.0"], ...body.headers);
  const lines = headers.map(([k, v]) => `${k}: ${v}`);
  for (const line of lines) {
    // Only folded encoded words may continue a header; nothing else may start a new line.
    if (/\r(?!\n )|(?<!\r)\n|\r\n(?! )/.test(line)) throw new MimeError("header line break");
  }
  return `${lines.join("\r\n")}\r\n\r\n${body.content}\r\n`;
}

/** A fresh Message-ID on the mailbox's domain for the outbound row `id`. */
export function newMessageId(outboundId: string, mailboxAddress: string, random: string): string {
  const domain = mailboxAddress.slice(mailboxAddress.lastIndexOf("@") + 1).toLowerCase();
  return `dpcrm.${outboundId.replace(/-/g, "")}.${random}@${domain}`;
}
