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
 * read with BODY.PEEK, so the sync never changes a flag in the owner's mailbox. DP-392 (ADR-032
 * D25): the one exception is `setRead` — a read state the owner changed in the CRM — which opens
 * the Inbox read-write and adds or removes \Seen on that copy (found by its Message-ID) only. The
 * read state comes back the other way as \Seen of new messages and of the newest
 * READ_WINDOW Inbox messages on every current run (applied only where it changed).
 *
 * Synchronisation (EMAIL-SETUP E3, ADR-032 D23): the Inbox and the Sent folder (special-use
 * \Sent, else a usual name), in two streams with their own cursors (JSON, on the mailbox):
 *   - current (new mail): per folder its UIDVALIDITY and the highest UID handled; only UIDs above
 *     it are read (skipped at once when UIDNEXT says nothing came). When the position is fixed it
 *     is UIDNEXT − 1 at that moment, and the history stream gets every UID up to it.
 *   - history (the chosen period, oldest first): per folder the UID range still to scan
 *     (`lo` < UID ≤ `top`), searched with SINCE <from>; the total is the number of messages that
 *     search found when the scan started (IMAP tells it reliably: the progress can be a percent).
 *   - UIDVALIDITY changed (the server renumbered the folder): the current stream reads the folder
 *     again from a day before its last run (SINCE), so new mail keeps coming; a history scan of
 *     that folder starts again over the new numbers. Nothing is stored twice, because a message's
 *     id does not depend on its UID: `imap:m:<sha256 of its Message-ID>`, or (no Message-ID)
 *     `imap:h:<sha256 of its header section>`; Message-IDs this mailbox already holds are skipped
 *     before their bodies are read (only the header is fetched).
 *   - a cursor from before E3 is carried over: folders whose first scan was still running keep
 *     their position for new mail (UIDNEXT − 1) and hand the rest of that scan to the history
 *     stream.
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
  type CurrentInput,
  type CurrentPage,
  type GrantedAccess,
  type HistoryInput,
  type HistoryPage,
  type SyncLookups,
  type MailErrorCode,
  type MailProviderAdapter,
  type OutgoingMail,
  type ProviderMessage,
  type ReadPush,
  type ReadPushOutcome,
  type ReadState,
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
/** DP-392: the newest Inbox messages whose \Seen flag every current run reports. */
export const READ_WINDOW = 200;

const SENT_NAMES =
  /^(?:(?:inbox[./])?(?:sent|sent items|sent messages|sent mail|gesendet|gesendete elemente|gönderilmiş|gönderilmiş öğeler|gönderilenler|gönderilen|envoyés|éléments envoyés|enviados|inviata|posta inviata|verzonden|verzonden items))$/i;

/** A cursor from before E3 (one stream): carried over by `current`. */
interface LegacyFolder {
  r: "inbox" | "sent";
  p: string;
  uv: string | null;
  last: number;
  init: boolean;
}
interface LegacyCursor {
  v: 1;
  since: string;
  f: LegacyFolder[];
}

/** EMAIL-SETUP E3: the current stream's folder state. */
interface CurrentFolder {
  /** "inbox" or "sent". */
  r: "inbox" | "sent";
  /** Path on the server. */
  p: string;
  /** UIDVALIDITY (decimal string). */
  uv: string;
  /** Highest UID handled. */
  last: number;
  /** After a UIDVALIDITY change: the folder is read again since this date (ISO). */
  cu?: string;
}
interface CurrentCursor {
  v: 2;
  f: CurrentFolder[];
  /** When the current stream last ran (ISO). */
  t: string;
}

/** EMAIL-SETUP E3: the history stream's folder state: UIDs `lo` < UID ≤ `top` still to scan. */
interface HistoryFolder {
  r: "inbox" | "sent";
  p: string;
  uv: string;
  lo: number;
  top: number;
}
interface HistoryCursor {
  v: 2;
  k: "uid";
  /** The period's start (ISO): SINCE. */
  since: string;
  f: HistoryFolder[];
}

const isRole = (r: unknown): r is "inbox" | "sent" => r === "inbox" || r === "sent";

function parseCursor(raw: string | null): CurrentCursor | LegacyCursor | null {
  if (raw === null) return null;
  try {
    const c = JSON.parse(raw) as Record<string, unknown>;
    const f = c["f"];
    if (
      c["v"] === 1 &&
      typeof c["since"] === "string" &&
      Array.isArray(f) &&
      f.every(
        (x: LegacyFolder) =>
          isRole(x.r) &&
          typeof x.p === "string" &&
          Number.isSafeInteger(x.last) &&
          typeof x.init === "boolean",
      )
    ) {
      return c as unknown as LegacyCursor;
    }
    if (
      c["v"] === 2 &&
      typeof c["t"] === "string" &&
      Array.isArray(f) &&
      f.every(
        (x: CurrentFolder) =>
          isRole(x.r) &&
          typeof x.p === "string" &&
          typeof x.uv === "string" &&
          Number.isSafeInteger(x.last) &&
          (x.cu === undefined || typeof x.cu === "string"),
      )
    ) {
      return c as unknown as CurrentCursor;
    }
  } catch {
    // fall through
  }
  throw new MailProviderError("cursor_expired");
}

function parseHistory(raw: string): HistoryCursor {
  try {
    const c = JSON.parse(raw) as HistoryCursor;
    if (
      c?.v === 2 &&
      c.k === "uid" &&
      typeof c.since === "string" &&
      Array.isArray(c.f) &&
      c.f.every(
        (x) =>
          isRole(x.r) &&
          typeof x.p === "string" &&
          typeof x.uv === "string" &&
          Number.isSafeInteger(x.lo) &&
          Number.isSafeInteger(x.top),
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

/** The Message-ID header of a fetched header section (folded lines joined), as a bare id. */
function headerMessageId(headers: Buffer | undefined): string | null {
  const v = /^message-id:[ \t]*([^\r\n]*(?:\r?\n[ \t][^\r\n]*)*)/im.exec(
    headers?.toString("latin1") ?? "",
  );
  return bareId(v?.[1]?.replace(/\r?\n[ \t]+/g, " "));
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

  /** One IMAP connection for a sync page (one more try for a broken connection). */
  private async connect(accessToken: string, signal: AbortSignal): Promise<ImapFlow> {
    const c = this.creds(accessToken);
    try {
      return await openImap(c, this.net, signal);
    } catch (error) {
      const code = error instanceof MailProviderError ? error.code : "network_error";
      if (code !== "network_error" || signal.aborted) throw error;
      return openImap(c, this.net, signal);
    }
  }

  private async withClient<T>(
    accessToken: string,
    opts: CallOptions,
    work: (client: ImapFlow) => Promise<T>,
  ): Promise<T> {
    const client = await this.connect(accessToken, opts.signal);
    if (opts.meter) opts.meter.requests++;
    const abort = () => client.close();
    opts.signal.addEventListener("abort", abort, { once: true });
    try {
      return await work(client);
    } catch (error) {
      if (opts.signal.aborted) throw new MailProviderError("timeout");
      if (error instanceof MailProviderError) throw error;
      throw new MailProviderError(imapErrorCode(error));
    } finally {
      opts.signal.removeEventListener("abort", abort);
      await closeQuietly(client);
    }
  }

  /** Opens a folder read-only; null for a Sent folder that is gone (the Inbox always exists). */
  private async open(client: ImapFlow, r: "inbox" | "sent", path: string, signal: AbortSignal) {
    try {
      return await client.mailboxOpen(path, { readOnly: true });
    } catch (error) {
      if (signal.aborted) throw new MailProviderError("timeout");
      if (r === "sent") return null;
      throw new MailProviderError(imapErrorCode(error));
    }
  }

  async current(
    accessToken: string,
    rawCursor: string | null,
    input: CurrentInput,
    opts: CallOptions,
  ): Promise<CurrentPage> {
    const parsed = parseCursor(rawCursor);
    return this.withClient(accessToken, opts, async (client) => {
      const now = new Date();
      if (parsed === null || parsed.v === 1) {
        // Fix the position at UIDNEXT − 1 of each folder; the history stream gets the rest.
        const legacy = parsed;
        const list = legacy
          ? legacy.f.map((x) => ({ r: x.r, p: x.p, uv: x.uv, last: x.last, init: x.init }))
          : await folders(client).then((f) => [
              { r: "inbox" as const, p: f.inbox, uv: null, last: 0, init: true },
              ...(f.sent ? [{ r: "sent" as const, p: f.sent, uv: null, last: 0, init: true }] : []),
            ]);
        const since = legacy ? new Date(legacy.since) : input.historyFrom;
        const cur: CurrentFolder[] = [];
        const hist: HistoryFolder[] = [];
        let total = 0;
        for (const x of list) {
          const box = await this.open(client, x.r, x.p, opts.signal);
          if (!box) continue;
          const uv = box.uidValidity.toString();
          const top = Math.max(0, box.uidNext - 1);
          // A legacy folder already caught up keeps its position (no history to scan).
          const renumbered = x.uv !== null && x.uv !== uv;
          const scanned = renumbered ? 0 : x.last;
          cur.push({ r: x.r, p: x.p, uv, last: x.init || renumbered ? top : Math.max(x.last, 0) });
          if (x.init || renumbered) {
            const found = await client.search(
              { uid: `${scanned + 1}:${Math.max(top, scanned + 1)}`, since },
              { uid: true },
            );
            const n = (found || []).filter((u) => u > scanned && u <= top).length;
            total += n;
            if (n > 0) hist.push({ r: x.r, p: x.p, uv, lo: scanned, top });
          }
        }
        const cursor: CurrentCursor = { v: 2, f: cur, t: now.toISOString() };
        const scan: HistoryCursor = { v: 2, k: "uid", since: since.toISOString(), f: hist };
        return {
          messages: [],
          cursor: JSON.stringify(cursor),
          more: false,
          history: {
            cursor: hist.length ? JSON.stringify(scan) : null,
            from: since,
            until: now,
            total,
          },
        };
      }
      const cursor = parsed;
      const messages: ProviderMessage[] = [];
      const reads: ReadState[] = [];
      let more = false;
      const kept: CurrentFolder[] = [];
      for (const folder of cursor.f) {
        const room = input.pageSize - messages.length;
        const box = await this.open(client, folder.r, folder.p, opts.signal);
        if (!box) continue;
        const uv = box.uidValidity.toString();
        if (folder.uv !== uv) {
          // Renumbered: read the folder again from a day before the last run (new mail keeps
          // coming; what was stored is known by its Message-ID and not read again).
          folder.uv = uv;
          folder.last = 0;
          folder.cu = new Date(Date.parse(cursor.t) - 86_400_000).toISOString();
        }
        kept.push(folder);
        if (room <= 0) {
          more = true;
          continue;
        }
        if (!folder.cu && box.uidNext > 0 && box.uidNext <= folder.last + 1) continue;
        const found = await client.search(
          folder.cu
            ? { uid: `${folder.last + 1}:*`, since: new Date(folder.cu) }
            : { uid: `${folder.last + 1}:*` },
          { uid: true },
        );
        const uids = (found || [])
          .filter((u) => u > folder.last)
          .sort((a, b) => a - b)
          .slice(0, SEARCH_CAP);
        const take = uids.slice(0, room);
        if (take.length) {
          messages.push(...(await this.fetch(client, take, folder.r, input.lookups)));
          folder.last = take[take.length - 1]!;
        }
        if (uids.length > take.length) more = true;
        else if (folder.cu) {
          delete folder.cu;
          if (Number.isSafeInteger(box.uidNext) && box.uidNext > 0) {
            folder.last = Math.max(folder.last, box.uidNext - 1);
          }
        }
        if (folder.r === "inbox" && !folder.cu && folder.last > 0) {
          reads.push(...(await this.readStates(client, folder.last)));
        }
      }
      return {
        messages,
        cursor: JSON.stringify({ v: 2, f: kept, t: now.toISOString() } satisfies CurrentCursor),
        more,
        reads,
      };
    });
  }

  async history(
    accessToken: string,
    rawCursor: string,
    input: HistoryInput,
    opts: CallOptions,
  ): Promise<HistoryPage> {
    const cursor = parseHistory(rawCursor);
    return this.withClient(accessToken, opts, async (client) => {
      const since = new Date(cursor.since);
      const messages: ProviderMessage[] = [];
      let processed = 0;
      let reachedAt: Date | null = null;
      const left: HistoryFolder[] = [];
      for (const folder of cursor.f) {
        const room = input.pageSize - processed;
        if (room <= 0) {
          left.push(folder);
          continue;
        }
        const box = await this.open(client, folder.r, folder.p, opts.signal);
        if (!box) continue;
        const uv = box.uidValidity.toString();
        if (folder.uv !== uv) {
          // Renumbered: scan the folder's period again over the new numbers.
          folder.uv = uv;
          folder.lo = 0;
          folder.top = Math.max(0, box.uidNext - 1);
        }
        if (folder.top <= folder.lo) continue;
        const found = await client.search(
          { uid: `${folder.lo + 1}:${folder.top}`, since },
          { uid: true },
        );
        const uids = (found || [])
          .filter((u) => u > folder.lo && u <= folder.top)
          .sort((a, b) => a - b);
        const take = uids.slice(0, room);
        if (take.length) {
          // Oldest first (a conversation's first message before its replies).
          const got = await this.fetch(client, take, folder.r, input.lookups);
          for (const m of got) if (!reachedAt || m.sentAt > reachedAt) reachedAt = m.sentAt;
          messages.push(...got);
          processed += take.length;
          folder.lo = take[take.length - 1]!;
        }
        if (uids.length > take.length) left.push(folder);
      }
      const next: HistoryCursor = { ...cursor, f: left };
      return {
        messages,
        cursor: JSON.stringify(next),
        more: left.length > 0,
        progress: { processed, reachedAt, total: null },
      };
    });
  }

  /** DP-392: \Seen of the newest READ_WINDOW Inbox messages up to `last` (open folder). */
  private async readStates(client: ImapFlow, last: number): Promise<ReadState[]> {
    const from = Math.max(1, last - READ_WINDOW + 1);
    const rows = await client.fetchAll(
      `${from}:${last}`,
      { uid: true, flags: true, headers: ["message-id"] },
      { uid: true },
    );
    const out: ReadState[] = [];
    for (const r of rows) {
      const imid = headerMessageId(r.headers);
      if (!imid || !r.flags) continue;
      out.push({ providerMessageId: messageIdOf(imid, ""), seen: r.flags.has("\\Seen") });
    }
    return out;
  }

  /**
   * DP-392: sets \Seen on the owner's copies in the Inbox, each found by its Message-ID (the
   * search matches part of the header; only a copy whose own id is that copy's is changed). The
   * only place the platform changes the owner's IMAP mailbox apart from saving a sent copy.
   */
  async setRead(
    accessToken: string,
    items: ReadPush[],
    opts: CallOptions,
  ): Promise<ReadPushOutcome[]> {
    return this.withClient(accessToken, opts, async (client) => {
      const { inbox } = await folders(client);
      await client.mailboxOpen(inbox, { readOnly: false });
      const out: ReadPushOutcome[] = [];
      for (const item of items) {
        if (!item.internetMessageId || !item.providerMessageId.startsWith("imap:m:")) {
          out.push("unsupported");
          continue;
        }
        if (opts.meter) opts.meter.requests++;
        const found = await client.search(
          { header: { "message-id": item.internetMessageId } },
          { uid: true },
        );
        const uids = found || [];
        const heads = uids.length
          ? await client.fetchAll(
              uids.join(","),
              { uid: true, headers: ["message-id"] },
              { uid: true },
            )
          : [];
        const match = heads
          .filter((h) => {
            const imid = headerMessageId(h.headers);
            return imid !== null && messageIdOf(imid, "") === item.providerMessageId;
          })
          .map((h) => h.uid);
        if (!match.length) {
          out.push("gone");
          continue;
        }
        if (item.seen) await client.messageFlagsAdd(match.join(","), ["\\Seen"], { uid: true });
        else await client.messageFlagsRemove(match.join(","), ["\\Seen"], { uid: true });
        out.push("done");
      }
      return out;
    });
  }

  private async fetch(
    client: ImapFlow,
    allUids: number[],
    role: "inbox" | "sent",
    lookups: SyncLookups,
  ): Promise<ProviderMessage[]> {
    // EMAIL-SETUP E3: the Message-ID header first; messages this mailbox holds are not read.
    const heads = await client.fetchAll(
      allUids.join(","),
      { uid: true, size: true, headers: ["message-id"] },
      { uid: true },
    );
    const idOf = new Map<number, string>();
    for (const h of heads) {
      const imid = headerMessageId(h.headers);
      if (imid) idOf.set(h.uid, messageIdOf(imid, ""));
    }
    const known = idOf.size ? await lookups.known([...new Set(idOf.values())]) : new Set<string>();
    const uids = allUids.filter((u) => !known.has(idOf.get(u) ?? ""));
    if (!uids.length) return [];
    const wanted = new Set(uids);
    const sizes = heads.filter((m) => wanted.has(m.uid));
    const small = sizes.filter((m) => (m.size ?? 0) <= MAX_SOURCE_BYTES).map((m) => m.uid);
    const large = sizes.filter((m) => (m.size ?? 0) > MAX_SOURCE_BYTES).map((m) => m.uid);
    const rows: { m: FetchMessageObject; truncated: boolean }[] = [];
    if (small.length) {
      for (const m of await client.fetchAll(
        small.join(","),
        { uid: true, size: true, internalDate: true, source: true, flags: true },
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
          flags: true,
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
      // DP-392: the read state of a received copy (\Seen); BODY.PEEK left it as it was.
      if (pm && role === "inbox" && m.flags) pm.seen = m.flags.has("\\Seen");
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
