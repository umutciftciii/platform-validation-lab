/**
 * EMAIL-SETUP E2 (DP-373, ADR-032 D21): the IMAP / SMTP mailbox adapter. It implements the same
 * MailProviderAdapter as Gmail and Microsoft Graph, so the synchronisation worker, the store
 * (matching, linking, the Inbox, review), sending, the outbox and reconciliation are the
 * provider-independent ones; only this file speaks IMAP and SMTP.
 *
 * Connections: every one through net-guard (public address, pinned; mail ports only), TLS from the
 * first byte (993 / 465) or STARTTLS required (143 / 587 / 25: never continued without TLS),
 * certificate verified for the host name (Node's trust store; never `rejectUnauthorized: false`),
 * TLS ≥ 1.2, deadlines on connect, greeting and inactivity, one IMAP connection per page (logout
 * at the end), no IDLE, no compression; the mailbox is opened read-only (EXAMINE) and bodies are
 * read with BODY.PEEK, so the sync never changes a flag in the owner's mailbox.
 *
 * Synchronisation (`changes`): the Inbox and the Sent folder (special-use \Sent, else a usual
 * name). The cursor (JSON, on the mailbox) keeps per folder its UIDVALIDITY, the highest UID
 * stored and whether the first scan (messages since DP_EMAIL_INITIAL_DAYS) is still running:
 *   - first scan: UID SEARCH (last+1):* SINCE <date>, oldest first, a page at a time;
 *   - afterwards: only UIDs above the highest stored (new mail; IMAP messages never change their
 *     content, and flags are not stored), skipped at once when UIDNEXT says nothing came;
 *   - UIDVALIDITY changed (the server renumbered the folder): that folder is scanned again from
 *     the first-scan date. Nothing is stored twice, because a message's id does not depend on its
 *     UID: `imap:m:<sha256 of its Message-ID>`, or (no Message-ID) `imap:h:<sha256 of its header
 *     section>`; the store also matches the Message-ID within the site.
 *   - conversations: the thread is the first Message-ID of References (else In-Reply-To, else its
 *     own), so replies in either direction join the same CRM conversation.
 * A message is fetched whole up to 2 MiB (larger ones: their first 2 MiB; text and the
 * attachments' names / types / sizes from the structure); no attachment content is stored.
 *
 * Sending (`send`): the CRM's MIME message (mime.ts) over SMTP with the mailbox's address as the
 * envelope sender. Accepted (250 to DATA) is SENT. A failure before DATA (connect, login, sender,
 * recipients) sent nothing (`connection_failed`, `send_deferred`, `message_rejected`, …); a
 * connection lost after the message was handed over is `outcome_unknown` — never sent again
 * automatically (the owner decides, warned that it may have left; the sync marks it SENT when its
 * copy turns up). Then the copy (sentCopy `append`): the Sent folder is searched for the
 * Message-ID first and the message appended only when no copy is there (no duplicate in the
 * owner's mailbox when the service saved one itself); a failed append keeps the send SENT and is
 * audited (`sent_copy_failed`).
 *
 * `test` (the settings form): IMAP login (and the folder list) and SMTP login (EHLO, STARTTLS,
 * AUTH; no e-mail is sent), each as ok / a reason code.
 */
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { ImapFlow, type FetchMessageObject, type MessageStructureObject } from "imapflow";
import { createTransport } from "nodemailer";
import PostalMime, { type Address } from "postal-mime";
import type { CrmMailboxProvider } from "@dream/contracts";
import { buildMime } from "../mime.js";
import {
  MailProviderError,
  type CallOptions,
  type ChangePage,
  type GrantedAccess,
  type MailErrorCode,
  type MailProviderAdapter,
  type OutgoingMail,
  type ProviderMessage,
  type SentMail,
  type TokenSet,
} from "../providers/types.js";
import { fromTokenSet, IMAP_TOKEN_MARKER, type ImapCredentials } from "./credentials.js";
import { imapErrorCode, smtpErrorCode } from "./errors.js";
import { LIVE_MAIL_NET, type MailNet } from "./net-guard.js";

export const CONNECT_TIMEOUT_MS = 15_000;
export const GREETING_TIMEOUT_MS = 10_000;
export const SOCKET_TIMEOUT_MS = 30_000;
/** Bytes of a message fetched (larger ones: the beginning, attachments from the structure). */
export const MAX_SOURCE_BYTES = 2 * 1024 * 1024;
/** UIDs taken from one SEARCH answer (a page never needs more). */
const SEARCH_CAP = 5_000;

const SENT_NAMES =
  /^(?:(?:inbox[./])?(?:sent|sent items|sent messages|sent mail|gesendet|gesendete elemente|gönderilmiş|gönderilmiş öğeler|gönderilenler|gönderilen|envoyés|éléments envoyés|enviados|inviata|posta inviata|verzonden|verzonden items))$/i;

interface FolderState {
  /** "inbox" or "sent". */
  r: "inbox" | "sent";
  /** Path on the server. */
  p: string;
  /** UIDVALIDITY (decimal string; null until opened once). */
  uv: string | null;
  /** Highest UID stored. */
  last: number;
  /** The first scan (since the date) is still running. */
  init: boolean;
}

interface Cursor {
  v: 1;
  /** The first-scan date (ISO). */
  since: string;
  f: FolderState[];
}

function parseCursor(raw: string | null): Cursor | null {
  if (raw === null) return null;
  try {
    const c = JSON.parse(raw) as Cursor;
    if (
      c?.v === 1 &&
      typeof c.since === "string" &&
      Array.isArray(c.f) &&
      c.f.every(
        (f) =>
          (f.r === "inbox" || f.r === "sent") &&
          typeof f.p === "string" &&
          Number.isSafeInteger(f.last) &&
          typeof f.init === "boolean",
      )
    ) {
      return c;
    }
  } catch {
    // fall through
  }
  throw new MailProviderError("cursor_expired");
}

const sha = (v: string | Buffer) => createHash("sha256").update(v).digest("hex");

/** `<id>` / `id` → id (lower case), or null. */
function bareId(raw: string | undefined | null): string | null {
  const v = (raw ?? "").trim().replace(/^<|>$/g, "").trim().toLowerCase();
  return v && v.length <= 998 && !/[\s<>]/.test(v) ? v : null;
}

/** The ids of a References / In-Reply-To header, in order. */
function idsOf(raw: string | undefined | null): string[] {
  return [...(raw ?? "").matchAll(/<([^<>\s]{1,998})>/g)]
    .map((m) => bareId(m[1]))
    .filter((x): x is string => x !== null);
}

/** The thread id (`t:<root Message-ID>`, or `h:<hash>` when that is too long for the column). */
export function threadIdOf(root: string): string {
  return root.length <= 390 ? `t:${root}` : `h:${sha(root)}`;
}

/** The message id within the mailbox: independent of the UID (UIDVALIDITY may change). */
export function messageIdOf(internetMessageId: string | null, headerSection: string): string {
  return internetMessageId ? `imap:m:${sha(internetMessageId)}` : `imap:h:${sha(headerSection)}`;
}

function mailboxes(list: Address[] | undefined): string[] {
  const out: string[] = [];
  for (const a of list ?? []) {
    if (a.group) for (const m of a.group) out.push(m.address);
    else if (a.address) out.push(a.address);
  }
  return out;
}

function attachmentsOfStructure(
  node: MessageStructureObject | undefined,
): { name: string; contentType: string; size: number }[] {
  const out: { name: string; contentType: string; size: number }[] = [];
  const walk = (n: MessageStructureObject | undefined, depth: number) => {
    if (!n || depth > 20 || out.length >= 100) return;
    if (n.childNodes?.length) {
      for (const c of n.childNodes) walk(c, depth + 1);
      return;
    }
    const name = n.dispositionParameters?.["filename"] ?? n.parameters?.["name"] ?? null;
    if (n.disposition === "attachment" || (name && n.disposition !== "inline")) {
      out.push({
        name: name ?? "attachment",
        contentType: n.type ?? "application/octet-stream",
        size: n.size ?? 0,
      });
    }
  };
  walk(node, 0);
  return out;
}

/** One fetched message → the provider-independent form (normalize.ts cuts and checks it). */
export async function toProviderMessage(
  fetched: {
    source: Buffer;
    size: number;
    internalDate: Date | null;
    structure?: MessageStructureObject;
  },
  role: "inbox" | "sent",
  truncated: boolean,
): Promise<ProviderMessage | null> {
  const end = fetched.source.indexOf("\r\n\r\n");
  const headerSection = (
    end >= 0 ? fetched.source.subarray(0, end) : fetched.source.subarray(0, 65_536)
  ).toString("latin1");
  let email;
  try {
    email = await PostalMime.parse(fetched.source, {
      attachmentEncoding: "arraybuffer",
      maxNestingDepth: 50,
      maxPartCount: 2_000,
      maxRfc822NestingDepth: 2,
    });
  } catch {
    return null;
  }
  const from = email.from && !email.from.group ? email.from : null;
  if (!from?.address) return null;
  const imid = bareId(email.messageId);
  const references = idsOf(email.references);
  const inReplyTo = idsOf(email.inReplyTo);
  const root = references[0] ?? inReplyTo[0] ?? imid;
  const date = email.date ? new Date(email.date) : null;
  const sentAt =
    date && !Number.isNaN(date.getTime()) ? date : (fetched.internalDate ?? new Date());
  const headers = new Map(email.headers.map((h) => [h.key, h.value]));
  const precedence = (headers.get("precedence") ?? "").toLowerCase();
  const bulk =
    role === "inbox" &&
    (headers.has("list-unsubscribe") ||
      headers.has("list-id") ||
      precedence === "bulk" ||
      precedence === "list" ||
      precedence === "junk");
  const attachments = truncated
    ? attachmentsOfStructure(fetched.structure)
    : email.attachments
        .filter((a) => a.disposition !== "inline" || !a.related)
        .map((a) => ({
          name: a.filename ?? "attachment",
          contentType: a.mimeType || "application/octet-stream",
          size: typeof a.content === "string" ? a.content.length : a.content.byteLength,
        }));
  return {
    providerMessageId: messageIdOf(imid, headerSection),
    providerThreadId: root ? threadIdOf(root) : null,
    internetMessageId: imid,
    subject: email.subject ?? "",
    from: { address: from.address, name: from.name || null },
    to: mailboxes(email.to),
    cc: mailboxes(email.cc),
    sentAt,
    sent: role === "sent" ? true : null,
    bulk,
    bodyText: email.text ?? null,
    bodyHtml: email.html ?? null,
    attachments,
    truncated,
  };
}

const tlsOptions = (net: MailNet, host: string) => ({
  servername: host,
  rejectUnauthorized: true,
  minVersion: "TLSv1.2" as const,
  ...(net.ca ? { ca: net.ca } : {}),
});

/** A connected, logged-in IMAP client (the caller logs out). */
export async function openImap(
  c: Pick<ImapCredentials, "imap" | "username" | "password">,
  net: MailNet,
  signal: AbortSignal,
): Promise<ImapFlow> {
  const address = await net.resolve(c.imap.host, signal);
  const client = new ImapFlow({
    host: address,
    servername: c.imap.host,
    port: net.portOf?.("imap", c.imap.port) ?? c.imap.port,
    secure: c.imap.security === "tls",
    doSTARTTLS: c.imap.security === "starttls" ? true : undefined,
    tls: tlsOptions(net, c.imap.host),
    auth: { user: c.username, pass: c.password },
    logger: false,
    emitLogs: false,
    disableAutoIdle: true,
    disableCompression: true,
    connectionTimeout: net.timeouts?.connect ?? CONNECT_TIMEOUT_MS,
    greetingTimeout: net.timeouts?.greeting ?? GREETING_TIMEOUT_MS,
    socketTimeout: net.timeouts?.socket ?? SOCKET_TIMEOUT_MS,
    maxLiteralSize: MAX_SOURCE_BYTES + 65_536,
    clientInfo: { name: "Dream Petroleum CRM" },
  });
  // A late socket error must never become an unhandled 'error' event (it ends the process).
  client.on("error", () => undefined);
  const abort = () => client.close();
  signal.addEventListener("abort", abort, { once: true });
  try {
    if (signal.aborted) throw new MailProviderError("timeout");
    await client.connect();
    return client;
  } catch (error) {
    client.close();
    if (signal.aborted) throw new MailProviderError("timeout");
    throw new MailProviderError(imapErrorCode(error));
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

async function closeQuietly(client: ImapFlow): Promise<void> {
  try {
    await Promise.race([client.logout(), new Promise((r) => setTimeout(r, 2_000))]);
  } catch {
    // ignore
  }
  client.close();
}

/** The Inbox and Sent folder paths. */
async function folders(client: ImapFlow): Promise<{ inbox: string; sent: string | null }> {
  const list = await client.list();
  const inbox = list.find((m) => m.specialUse === "\\Inbox" || m.path.toUpperCase() === "INBOX");
  const bySpecial = list.find((m) => m.specialUse === "\\Sent");
  const byName = list.find((m) => SENT_NAMES.test(m.path) || SENT_NAMES.test(m.name ?? ""));
  return { inbox: inbox?.path ?? "INBOX", sent: (bySpecial ?? byName)?.path ?? null };
}

function smtpTransport(c: ImapCredentials, address: string, net: MailNet) {
  const domain = c.address.slice(c.address.lastIndexOf("@") + 1);
  return createTransport({
    host: address,
    port: net.portOf?.("smtp", c.smtp.port) ?? c.smtp.port,
    secure: c.smtp.security === "tls",
    requireTLS: c.smtp.security === "starttls",
    ignoreTLS: false,
    opportunisticTLS: false,
    tls: tlsOptions(net, c.smtp.host),
    auth: { user: c.username, pass: c.password },
    name: domain,
    connectionTimeout: net.timeouts?.connect ?? CONNECT_TIMEOUT_MS,
    greetingTimeout: net.timeouts?.greeting ?? GREETING_TIMEOUT_MS,
    socketTimeout: net.timeouts?.socket ?? SOCKET_TIMEOUT_MS,
    logger: false,
    debug: false,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
}

export interface ImapCheck {
  ok: boolean;
  code: MailErrorCode | null;
}

export class ImapAdapter implements MailProviderAdapter {
  readonly provider: CrmMailboxProvider = "IMAP";

  constructor(private readonly net: MailNet = LIVE_MAIL_NET) {}

  // --- not an OAuth provider ---------------------------------------------------------------------

  authorizeUrl(): string {
    throw new MailProviderError("not_configured");
  }
  async exchangeCode(): Promise<TokenSet & GrantedAccess> {
    throw new MailProviderError("not_configured");
  }
  /** Never asked for (the set does not expire, IMAP never answers token_revoked). */
  async refresh(): Promise<TokenSet> {
    throw new MailProviderError("auth_failed");
  }
  async revoke(): Promise<boolean> {
    return false;
  }
  async account(accessToken: string): Promise<string> {
    return this.creds(accessToken).address;
  }

  private creds(accessToken: string): ImapCredentials {
    try {
      return fromTokenSet({ accessToken, refreshToken: IMAP_TOKEN_MARKER, expiresAt: 0 });
    } catch {
      throw new MailProviderError("auth_failed");
    }
  }

  // --- the settings form ------------------------------------------------------------------------

  /** IMAP login and SMTP login with these settings; nothing is stored or sent. */
  async test(
    c: ImapCredentials,
    signal: AbortSignal,
  ): Promise<{ imap: ImapCheck; smtp: ImapCheck }> {
    const [imap, smtp] = await Promise.all([this.testImap(c, signal), this.testSmtp(c, signal)]);
    return { imap, smtp };
  }

  private async testImap(c: ImapCredentials, signal: AbortSignal): Promise<ImapCheck> {
    try {
      const client = await openImap(c, this.net, signal);
      try {
        await folders(client);
      } finally {
        await closeQuietly(client);
      }
      return { ok: true, code: null };
    } catch (error) {
      return {
        ok: false,
        code: error instanceof MailProviderError ? error.code : imapErrorCode(error),
      };
    }
  }

  private async testSmtp(c: ImapCredentials, signal: AbortSignal): Promise<ImapCheck> {
    let transport: ReturnType<typeof createTransport> | null = null;
    const abort = () => transport?.close();
    signal.addEventListener("abort", abort, { once: true });
    try {
      const address = await this.net.resolve(c.smtp.host, signal);
      transport = smtpTransport(c, address, this.net);
      await transport.verify();
      return { ok: true, code: null };
    } catch (error) {
      if (signal.aborted) return { ok: false, code: "timeout" };
      return { ok: false, code: smtpErrorCode(error, "test") };
    } finally {
      signal.removeEventListener("abort", abort);
      transport?.close();
    }
  }

  // --- synchronisation --------------------------------------------------------------------------

  async changes(
    accessToken: string,
    rawCursor: string | null,
    input: { sinceDays: number; pageSize: number },
    opts: CallOptions,
  ): Promise<ChangePage> {
    const c = this.creds(accessToken);
    let cursor = parseCursor(rawCursor);
    let client: ImapFlow;
    try {
      client = await openImap(c, this.net, opts.signal);
    } catch (error) {
      // One more try for a broken connection (not for a refusal or a certificate).
      const code = error instanceof MailProviderError ? error.code : "network_error";
      if (code !== "network_error" || opts.signal.aborted) throw error;
      client = await openImap(c, this.net, opts.signal);
    }
    const abort = () => client.close();
    opts.signal.addEventListener("abort", abort, { once: true });
    try {
      if (!cursor) {
        const f = await folders(client);
        const since = new Date(Date.now() - input.sinceDays * 86_400_000);
        cursor = {
          v: 1,
          since: since.toISOString(),
          f: [
            { r: "inbox", p: f.inbox, uv: null, last: 0, init: true },
            ...(f.sent ? [{ r: "sent" as const, p: f.sent, uv: null, last: 0, init: true }] : []),
          ],
        };
      }
      const messages: ProviderMessage[] = [];
      let more = false;
      const kept: FolderState[] = [];
      for (const folder of cursor.f) {
        const room = input.pageSize - messages.length;
        let box;
        try {
          box = await client.mailboxOpen(folder.p, { readOnly: true });
        } catch (error) {
          if (opts.signal.aborted) throw new MailProviderError("timeout");
          // A folder that is gone (renamed, deleted) is dropped; the Inbox always exists.
          if (folder.r === "sent") continue;
          throw new MailProviderError(imapErrorCode(error));
        }
        const uv = box.uidValidity.toString();
        if (folder.uv !== null && folder.uv !== uv) {
          // The server renumbered the folder: scan it again (ids do not depend on UIDs).
          folder.last = 0;
          folder.init = true;
        }
        folder.uv = uv;
        kept.push(folder);
        if (room <= 0) {
          more = true;
          continue;
        }
        // Nothing new since the last run (UIDNEXT unchanged): no search at all.
        if (!folder.init && box.uidNext > 0 && box.uidNext <= folder.last + 1) continue;
        const found = await client.search(
          folder.init
            ? { uid: `${folder.last + 1}:*`, since: new Date(cursor.since) }
            : { uid: `${folder.last + 1}:*` },
          { uid: true },
        );
        const uids = (found || [])
          .filter((u) => u > folder.last)
          .sort((a, b) => a - b)
          .slice(0, SEARCH_CAP);
        const take = uids.slice(0, room);
        if (take.length) {
          messages.push(...(await this.fetch(client, take, folder.r)));
          folder.last = take[take.length - 1]!;
        }
        if (uids.length > take.length) more = true;
        else if (folder.init) {
          // First scan done: every UID below UIDNEXT (at the open) was either found since the
          // date or is older mail, so later runs start above it (never the whole folder).
          folder.init = false;
          if (Number.isSafeInteger(box.uidNext) && box.uidNext > 0) {
            folder.last = Math.max(folder.last, box.uidNext - 1);
          }
        }
      }
      cursor.f = kept;
      return { messages, cursor: JSON.stringify(cursor), more };
    } catch (error) {
      if (opts.signal.aborted) throw new MailProviderError("timeout");
      if (error instanceof MailProviderError) throw error;
      throw new MailProviderError(imapErrorCode(error));
    } finally {
      opts.signal.removeEventListener("abort", abort);
      await closeQuietly(client);
    }
  }

  private async fetch(
    client: ImapFlow,
    uids: number[],
    role: "inbox" | "sent",
  ): Promise<ProviderMessage[]> {
    const sizes = await client.fetchAll(uids.join(","), { uid: true, size: true }, { uid: true });
    const small = sizes.filter((m) => (m.size ?? 0) <= MAX_SOURCE_BYTES).map((m) => m.uid);
    const large = sizes.filter((m) => (m.size ?? 0) > MAX_SOURCE_BYTES).map((m) => m.uid);
    const rows: { m: FetchMessageObject; truncated: boolean }[] = [];
    if (small.length) {
      for (const m of await client.fetchAll(
        small.join(","),
        { uid: true, size: true, internalDate: true, source: true },
        { uid: true },
      )) {
        rows.push({ m, truncated: false });
      }
    }
    if (large.length) {
      for (const m of await client.fetchAll(
        large.join(","),
        {
          uid: true,
          size: true,
          internalDate: true,
          bodyStructure: true,
          source: { start: 0, maxLength: MAX_SOURCE_BYTES },
        },
        { uid: true },
      )) {
        rows.push({ m, truncated: true });
      }
    }
    rows.sort((a, b) => a.m.uid - b.m.uid);
    const out: ProviderMessage[] = [];
    for (const { m, truncated } of rows) {
      if (!m.source) continue;
      const pm = await toProviderMessage(
        {
          source: m.source,
          size: m.size ?? m.source.length,
          internalDate: m.internalDate ? new Date(m.internalDate) : null,
          structure: m.bodyStructure,
        },
        role,
        truncated,
      );
      if (pm) out.push(pm);
    }
    return out;
  }

  // --- sending ----------------------------------------------------------------------------------

  async send(
    accessToken: string,
    mail: OutgoingMail,
    opts: CallOptions & { prepared?: (internetMessageId: string) => Promise<void> },
  ): Promise<SentMail> {
    const c = this.creds(accessToken);
    const messageId = mail.messageId.toLowerCase();
    // The conversation before the e-mail answered: its root, when the thread id carries it.
    const root =
      mail.reply?.providerThreadId?.startsWith("t:") === true
        ? mail.reply.providerThreadId.slice(2)
        : null;
    const references = root && root !== bareId(mail.reply?.internetMessageId) ? [root] : [];
    const raw = buildMime({
      ...mail,
      from: c.address,
      fromName: mail.fromName ?? c.senderName,
      references,
    });
    // Known before the send: a lost answer is reconciled by the sync through this Message-ID.
    if (opts.prepared) await opts.prepared(messageId);
    const recipients = [...new Set([...mail.to, ...mail.cc].map((a) => a.toLowerCase()))];
    let transport: ReturnType<typeof createTransport> | null = null;
    const abort = () => transport?.close();
    opts.signal.addEventListener("abort", abort, { once: true });
    const warnings: string[] = [];
    // nodemailer reads the message only once the server accepted DATA: when this stream has
    // ended, the whole message was handed over (a broken connection then: it may have left).
    let handedOver = false;
    const message = Readable.from([Buffer.from(raw, "utf8")]);
    message.on("end", () => {
      handedOver = true;
    });
    try {
      let address: string;
      try {
        address = await this.net.resolve(c.smtp.host, opts.signal);
      } catch (error) {
        const code = error instanceof MailProviderError ? error.code : "network_error";
        // Nothing was handed over: never "may have left".
        throw new MailProviderError(
          code === "timeout" || code === "network_error" ? "connection_failed" : code,
        );
      }
      transport = smtpTransport(c, address, this.net);
      const info = (await transport.sendMail({
        envelope: { from: c.address, to: recipients },
        raw: message,
      })) as { accepted?: unknown[]; rejected?: unknown[] };
      const accepted = info.accepted?.length ?? 0;
      if (accepted === 0) throw new MailProviderError("message_rejected", 550);
      if ((info.rejected?.length ?? 0) > 0) warnings.push("recipients_partly_refused");
    } catch (error) {
      if (error instanceof MailProviderError) throw error;
      if (opts.signal.aborted) {
        throw new MailProviderError(handedOver ? "outcome_unknown" : "connection_failed");
      }
      const e = error as { responseCode?: unknown };
      throw new MailProviderError(
        smtpErrorCode(error, handedOver ? "after_data" : "before_data"),
        typeof e.responseCode === "number" ? e.responseCode : null,
      );
    } finally {
      opts.signal.removeEventListener("abort", abort);
      transport?.close();
    }
    if (c.sentCopy === "append") {
      const saved = await this.saveSentCopy(c, raw, messageId, opts.signal);
      if (!saved) warnings.push("sent_copy_failed");
    }
    const threadRoot = root ?? bareId(mail.reply?.internetMessageId) ?? messageId;
    return {
      providerMessageId: messageIdOf(messageId, ""),
      providerThreadId: mail.reply?.providerThreadId ?? threadIdOf(threadRoot),
      internetMessageId: messageId,
      ...(warnings.length ? { warnings } : {}),
    };
  }

  /** Appends the sent message to the Sent folder unless a copy with its Message-ID is there. */
  private async saveSentCopy(
    c: ImapCredentials,
    raw: string,
    messageId: string,
    signal: AbortSignal,
  ): Promise<boolean> {
    if (signal.aborted) return false;
    let client: ImapFlow | null = null;
    try {
      client = await openImap(c, this.net, signal);
      const { sent } = await folders(client);
      if (!sent) return false;
      await client.mailboxOpen(sent, { readOnly: true });
      const present = await client.search(
        { header: { "message-id": `<${messageId}>` } },
        { uid: true },
      );
      if (present && present.length > 0) return true;
      const appended = await client.append(sent, Buffer.from(raw, "utf8"), ["\\Seen"], new Date());
      return appended !== false;
    } catch {
      return false;
    } finally {
      if (client) await closeQuietly(client);
    }
  }
}
