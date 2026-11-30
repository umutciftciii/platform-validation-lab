/**
 * CRM-6 (ADR-032 D15): Gmail / Google Workspace through the Gmail API. Consent at
 * accounts.google.com with PKCE, `access_type=offline` and `prompt=consent` (a refresh token every
 * time). Scopes: `gmail.readonly` (required: synchronisation) and, since CRM R3 (ADR-032 D18),
 * `gmail.send` (sending only; Google may let the user leave it out: the mailbox then reads but
 * does not send, and the owner approves again to send).
 *
 * Sending (CRM R3): `users.messages.send` with the RFC 5322 text (mime.ts) and, for a reply, the
 * answered message's thread id plus In-Reply-To / References; the accepted message's id and
 * thread id come back, its Message-ID is read afterwards (format=metadata, best effort).
 *
 * Sync (EMAIL-SETUP E3, ADR-032 D23) — two streams, each with its own opaque cursor (JSON):
 *   - current (new mail): the history API from the mailbox's history id (`messageAdded`); a
 *     missing cursor fixes the position at the profile's history id and hands over a history scan
 *     of the period until now. A history id Gmail no longer knows (404) is `cursor_expired`.
 *   - history (the chosen period, newest first): `messages.list` with `after:` / `before:` in two
 *     sets — received non-bulk mail (always kept by the store: read in full at once), then sent
 *     and bulk mail (`{in:sent category:promotions category:social}`: read as headers first, and
 *     in full only when the store could keep it, `SyncLookups.probe`).
 * Provider ids this mailbox already holds are never read again (`SyncLookups.known`); a quota
 * answer in the middle of a page keeps what was read (`MailProviderError.partial`) with the
 * page's own position. Quota units are counted per call (`CallOptions.meter`, quota.ts).
 * A single-stream cursor from before E3 (`phase: "initial"`) is carried over: the position is
 * its history id and its period is scanned again by the history stream (known ids are skipped).
 */
import {
  MailProviderError,
  type AuthorizeInput,
  type CallOptions,
  type CurrentInput,
  type CurrentPage,
  type FetchLike,
  type HistoryInput,
  type HistoryPage,
  type ProbeItem,
  type SyncLookups,
  type GrantedAccess,
  type MailProviderAdapter,
  type OutgoingMail,
  type ProviderMessage,
  type ReadPush,
  type ReadPushOutcome,
  type SentMail,
  type TokenSet,
} from "./types.js";
import { getJson, postForm, sendJson, sendRefusal, tokenSet } from "./http.js";
import { buildMime } from "../mime.js";
import { GMAIL_UNITS } from "../quota.js";
import type { OAuthClient } from "../config.js";

export const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
export const GMAIL_SEND_SCOPE = "https://www.googleapis.com/auth/gmail.send";
/**
 * DP-392 (ADR-032 D25): changing labels (UNREAD only). Asked for only when the owner turns read
 * synchronisation on (a restricted Google scope; never added to an existing consent silently).
 */
export const GMAIL_MODIFY_SCOPE = "https://www.googleapis.com/auth/gmail.modify";
const AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN = "https://oauth2.googleapis.com/token";
const REVOKE = "https://oauth2.googleapis.com/revoke";
const API = "https://gmail.googleapis.com/gmail/v1/users/me";
const SKIP_LABELS = new Set(["DRAFT", "SPAM", "TRASH", "CHAT"]);

interface Cursor {
  v: 1;
  phase: "initial" | "history";
  /** History id: before the first listing (initial) / to continue from (history). */
  h: string;
  /** Page token of the listing or history in progress. */
  p?: string;
}

function readCursor(raw: string | null): Cursor | null {
  if (raw === null) return null;
  try {
    const c = JSON.parse(raw) as Partial<Cursor>;
    if (
      c.v === 1 &&
      (c.phase === "initial" || c.phase === "history") &&
      typeof c.h === "string" &&
      /^\d{1,30}$/.test(c.h)
    ) {
      return {
        v: 1,
        phase: c.phase,
        h: c.h,
        ...(typeof c.p === "string" && c.p ? { p: c.p } : {}),
      };
    }
  } catch {
    // An unreadable position starts over.
  }
  throw new MailProviderError("cursor_expired");
}

/** EMAIL-SETUP E3: the history stream's position. */
interface ScanCursor {
  v: 2;
  k: "scan";
  /** The period: after `a`, before `b` (epoch seconds). */
  a: number;
  b: number;
  /** 0: received non-bulk mail; 1: sent and bulk mail. */
  s: 0 | 1;
  /** Page token of the listing in progress. */
  p?: string;
}

function readScanCursor(raw: string): ScanCursor {
  try {
    const c = JSON.parse(raw) as Partial<ScanCursor>;
    if (
      c.v === 2 &&
      c.k === "scan" &&
      Number.isSafeInteger(c.a) &&
      Number.isSafeInteger(c.b) &&
      (c.s === 0 || c.s === 1)
    ) {
      return {
        v: 2,
        k: "scan",
        a: c.a as number,
        b: c.b as number,
        s: c.s,
        ...(typeof c.p === "string" && c.p ? { p: c.p } : {}),
      };
    }
  } catch {
    // An unreadable position: the history scan is over (the current stream is not affected).
  }
  throw new MailProviderError("cursor_expired");
}

/** The two sets of a history scan (together: every message of the period, each once). */
const SCAN_SETS = [
  "-in:sent -category:promotions -category:social",
  "{in:sent category:promotions category:social}",
] as const;
/** Sent and bulk mail: read in full only when the store could keep it. */
const CHECKED_LABELS = new Set(["SENT", "CATEGORY_PROMOTIONS", "CATEGORY_SOCIAL"]);
const METADATA_HEADERS = ["From", "To", "Cc", "Message-ID", "Subject", "Date"] as const;

/** DP-392: one entry of Gmail history's labelsAdded / labelsRemoved. */
interface LabelChange {
  message?: { id?: string };
  labelIds?: string[];
}

interface Part {
  mimeType?: string;
  filename?: string;
  headers?: { name?: string; value?: string }[];
  body?: { data?: string; size?: number; attachmentId?: string };
  parts?: Part[];
}

const b64url = (data: string | undefined): string =>
  data ? Buffer.from(data, "base64url").toString("utf8") : "";

/** "Name <a@b>" / "a@b" lists → addresses (lower case) and the first display name. */
export function parseAddressList(
  value: string | undefined,
): { address: string; name: string | null }[] {
  if (!value) return [];
  const out: { address: string; name: string | null }[] = [];
  // Split on commas outside quotes and angle brackets.
  const items: string[] = [];
  let cur = "";
  let quoted = false;
  let angle = 0;
  for (const ch of value) {
    if (ch === '"') quoted = !quoted;
    else if (ch === "<" && !quoted) angle++;
    else if (ch === ">" && !quoted && angle > 0) angle--;
    if (ch === "," && !quoted && angle === 0) {
      items.push(cur);
      cur = "";
    } else cur += ch;
  }
  items.push(cur);
  for (const item of items) {
    const m = /<([^<>\s]+@[^<>\s]+)>/.exec(item);
    const address = (m?.[1] ?? item)
      .trim()
      .replace(/^mailto:/i, "")
      .toLowerCase();
    if (!/^[^@\s<>"]+@[^@\s<>"]+$/.test(address)) continue;
    const name = m ? item.slice(0, m.index).trim().replace(/^"|"$/g, "").trim() : "";
    out.push({ address, name: name || null });
  }
  return out;
}

function header(headers: Part["headers"], name: string): string | undefined {
  return headers?.find((h) => h.name?.toLowerCase() === name)?.value;
}

/** Walks the MIME tree: the first text/plain and text/html parts, and the attachments. */
function walk(
  part: Part,
  out: { text: string | null; html: string | null; attachments: ProviderMessage["attachments"] },
) {
  const type = (part.mimeType ?? "").toLowerCase();
  if (part.filename) {
    out.attachments.push({
      name: part.filename,
      contentType: type || "application/octet-stream",
      size: Math.max(0, Math.trunc(part.body?.size ?? 0)),
    });
  } else if (type === "text/plain" && out.text === null && part.body?.data) {
    out.text = b64url(part.body.data);
  } else if (type === "text/html" && out.html === null && part.body?.data) {
    out.html = b64url(part.body.data);
  }
  for (const p of part.parts ?? []) walk(p, out);
}

/** A Gmail message (format=full) → ProviderMessage; null for drafts, spam, trash and chats. */
export function gmailMessage(raw: unknown): ProviderMessage | null {
  const m = raw as {
    id?: string;
    threadId?: string;
    labelIds?: string[];
    internalDate?: string;
    payload?: Part;
  };
  if (!m?.id || !m.payload) throw new MailProviderError("bad_response");
  const labels = m.labelIds ?? [];
  if (labels.some((l) => SKIP_LABELS.has(l))) return null;
  const h = m.payload.headers;
  const parts = {
    text: null as string | null,
    html: null as string | null,
    attachments: [] as ProviderMessage["attachments"],
  };
  walk(m.payload, parts);
  const from = parseAddressList(header(h, "from"))[0] ?? null;
  const dateHeader = Date.parse(header(h, "date") ?? "");
  const internal = Number(m.internalDate);
  const sentAt = new Date(
    Number.isFinite(internal) && internal > 0
      ? internal
      : Number.isNaN(dateHeader)
        ? Date.now()
        : dateHeader,
  );
  const mid = header(h, "message-id")?.trim().replace(/^<|>$/g, "") ?? null;
  return {
    providerMessageId: m.id,
    providerThreadId: m.threadId ?? null,
    internetMessageId: mid || null,
    subject: header(h, "subject") ?? "",
    from,
    to: parseAddressList(header(h, "to")).map((a) => a.address),
    cc: parseAddressList(header(h, "cc")).map((a) => a.address),
    sentAt,
    sent: labels.includes("SENT"),
    bulk: labels.includes("CATEGORY_PROMOTIONS") || labels.includes("CATEGORY_SOCIAL"),
    // DP-392: Gmail's read state is the absence of the UNREAD label.
    seen: !labels.includes("UNREAD"),
    bodyText: parts.text,
    bodyHtml: parts.html,
    attachments: parts.attachments,
  };
}

export class GmailAdapter implements MailProviderAdapter {
  readonly provider = "GMAIL" as const;
  constructor(
    private readonly client: OAuthClient,
    private readonly fetchImpl: FetchLike = fetch,
  ) {}

  authorizeUrl(input: AuthorizeInput): string {
    const q = new URLSearchParams({
      client_id: this.client.clientId,
      redirect_uri: input.redirectUri,
      response_type: "code",
      // Reading (sync) and sending (CRM R3); the address comes from the Gmail profile. DP-392:
      // changing the read state only when the owner asked for it.
      scope: [GMAIL_SCOPE, GMAIL_SEND_SCOPE, ...(input.readSync ? [GMAIL_MODIFY_SCOPE] : [])].join(
        " ",
      ),
      state: input.state,
      code_challenge: input.codeChallenge,
      code_challenge_method: "S256",
      access_type: "offline",
      prompt: "consent",
      include_granted_scopes: "false",
    });
    return `${AUTH}?${q.toString()}`;
  }

  async exchangeCode(
    input: { code: string; codeVerifier: string; redirectUri: string },
    opts: CallOptions,
  ): Promise<TokenSet & GrantedAccess> {
    const { body } = await postForm(
      this.fetchImpl,
      TOKEN,
      {
        grant_type: "authorization_code",
        code: input.code,
        code_verifier: input.codeVerifier,
        redirect_uri: input.redirectUri,
        client_id: this.client.clientId,
        client_secret: this.client.clientSecret,
      },
      opts.signal,
    );
    const scopes = String((body as Record<string, unknown> | null)?.["scope"] ?? "").split(/\s+/);
    if (!scopes.includes(GMAIL_SCOPE)) throw new MailProviderError("permission_denied");
    return {
      ...tokenSet(body, null),
      canSend: scopes.includes(GMAIL_SEND_SCOPE),
      canMarkRead: scopes.includes(GMAIL_MODIFY_SCOPE),
    };
  }

  async refresh(refreshToken: string, opts: CallOptions): Promise<TokenSet> {
    const { body } = await postForm(
      this.fetchImpl,
      TOKEN,
      {
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: this.client.clientId,
        client_secret: this.client.clientSecret,
      },
      opts.signal,
    );
    return tokenSet(body, refreshToken);
  }

  async account(accessToken: string, opts: CallOptions): Promise<string> {
    const p = (await getJson(this.fetchImpl, `${API}/profile`, accessToken, opts.signal)) as {
      emailAddress?: string;
    };
    const address = p?.emailAddress?.trim().toLowerCase() ?? "";
    if (!/^[^@\s]+@[^@\s]+$/.test(address)) throw new MailProviderError("bad_response");
    return address;
  }

  private async get(
    accessToken: string,
    url: string,
    units: number,
    opts: CallOptions,
  ): Promise<unknown> {
    return getJson(this.fetchImpl, url, accessToken, opts.signal, {}, opts.meter, units);
  }

  /** One message read in full; null when deleted meanwhile, a draft, spam, trash or a chat. */
  private async full(
    accessToken: string,
    id: string,
    opts: CallOptions,
  ): Promise<ProviderMessage | null> {
    if (opts.meter) opts.meter.fullReads++;
    try {
      return gmailMessage(
        await this.get(
          accessToken,
          `${API}/messages/${encodeURIComponent(id)}?format=full`,
          GMAIL_UNITS.full,
          opts,
        ),
      );
    } catch (error) {
      // Deleted between the listing and the read: skipped.
      if (error instanceof MailProviderError && error.code === "cursor_expired") return null;
      throw error;
    }
  }

  /** One message's headers and labels (20 units instead of 60); null as for `full`. */
  private async metadata(
    accessToken: string,
    id: string,
    opts: CallOptions,
  ): Promise<(ProbeItem & { sentAt: Date; skip: boolean }) | null> {
    if (opts.meter) opts.meter.metadataReads++;
    let raw: unknown;
    try {
      raw = await this.get(
        accessToken,
        `${API}/messages/${encodeURIComponent(id)}?format=metadata` +
          METADATA_HEADERS.map((h) => `&metadataHeaders=${h}`).join(""),
        GMAIL_UNITS.metadata,
        opts,
      );
    } catch (error) {
      if (error instanceof MailProviderError && error.code === "cursor_expired") return null;
      throw error;
    }
    const m = raw as {
      id?: string;
      threadId?: string;
      labelIds?: string[];
      internalDate?: string;
      payload?: Part;
    };
    if (!m?.id) throw new MailProviderError("bad_response");
    const labels = m.labelIds ?? [];
    const h = m.payload?.headers;
    const addresses = [
      ...parseAddressList(header(h, "from")),
      ...parseAddressList(header(h, "to")),
      ...parseAddressList(header(h, "cc")),
    ].map((a) => a.address);
    const internal = Number(m.internalDate);
    return {
      providerMessageId: m.id,
      providerThreadId: m.threadId ?? null,
      internetMessageId: header(h, "message-id")?.trim().replace(/^<|>$/g, "") || null,
      direction: labels.includes("SENT") ? "OUTBOUND" : "INBOUND",
      bulk: labels.includes("CATEGORY_PROMOTIONS") || labels.includes("CATEGORY_SOCIAL"),
      addresses,
      sentAt: new Date(Number.isFinite(internal) && internal > 0 ? internal : Date.now()),
      skip: labels.some((l) => SKIP_LABELS.has(l)),
    };
  }

  /**
   * Reads the messages of one page: ids already held are skipped; `direct` ids in full at once;
   * `checked` ids as headers first and in full only when the store could keep them. A quota
   * answer keeps what was read so far (`partial`, with `position`: this page again).
   */
  private async read(
    accessToken: string,
    ids: { direct: string[]; checked: string[] },
    lookups: SyncLookups,
    position: string,
    opts: CallOptions,
  ): Promise<{ messages: ProviderMessage[]; processed: number; reachedAt: Date | null }> {
    const all = [...new Set([...ids.direct, ...ids.checked])];
    const known = all.length ? await lookups.known(all) : new Set<string>();
    const direct = [...new Set(ids.direct)].filter((id) => !known.has(id));
    const directSet = new Set(ids.direct);
    const checked = [...new Set(ids.checked)].filter((id) => !known.has(id) && !directSet.has(id));
    const messages: ProviderMessage[] = [];
    let processed = known.size;
    let reachedAt: Date | null = null;
    const reach = (d: Date) => {
      if (!reachedAt || d < reachedAt) reachedAt = d;
    };
    try {
      for (const id of direct) {
        const m = await this.full(accessToken, id, opts);
        processed++;
        if (m) {
          messages.push(m);
          reach(m.sentAt);
        }
      }
      const heads: (ProbeItem & { sentAt: Date })[] = [];
      for (const id of checked) {
        const h = await this.metadata(accessToken, id, opts);
        if (!h || h.skip) {
          processed++;
          continue;
        }
        heads.push(h);
      }
      const keep = heads.length ? await lookups.probe(heads) : new Set<string>();
      for (const h of heads) {
        reach(h.sentAt);
        if (keep.has(h.providerMessageId)) {
          const m = await this.full(accessToken, h.providerMessageId, opts);
          if (m) messages.push(m);
        }
        processed++;
      }
    } catch (error) {
      if (error instanceof MailProviderError && error.code === "rate_limited") {
        error.partial = {
          messages,
          cursor: position,
          more: true,
          // Counted when the page is read again in full (its stored messages are then known).
          progress: { processed: 0, reachedAt: null, total: null },
        };
      }
      throw error;
    }
    return { messages, processed, reachedAt };
  }

  async current(
    accessToken: string,
    rawCursor: string | null,
    input: CurrentInput,
    opts: CallOptions,
  ): Promise<CurrentPage> {
    const cursor = readCursor(rawCursor);
    if (cursor === null || cursor.phase === "initial") {
      // Fix the position (a cursor from before E3 keeps its history id: nothing after it is
      // missed) and hand the period over to the history stream.
      let h = cursor?.h;
      if (!h) {
        const p = (await this.get(accessToken, `${API}/profile`, GMAIL_UNITS.profile, opts)) as {
          historyId?: string;
        };
        h = String(p?.historyId ?? "");
        if (!/^\d{1,30}$/.test(h)) throw new MailProviderError("bad_response");
      }
      const until = new Date();
      const scan: ScanCursor = {
        v: 2,
        k: "scan",
        a: Math.floor(input.historyFrom.getTime() / 1000),
        b: Math.ceil(until.getTime() / 1000) + 1,
        s: 0,
      };
      return {
        messages: [],
        cursor: JSON.stringify({ v: 1, phase: "history", h } satisfies Cursor),
        more: false,
        history: { cursor: JSON.stringify(scan), from: input.historyFrom, until, total: null },
      };
    }
    const q = new URLSearchParams({
      startHistoryId: cursor.h,
      maxResults: String(input.pageSize),
      ...(cursor.p ? { pageToken: cursor.p } : {}),
    });
    // DP-392: label changes too — UNREAD added / removed is the read state of a held copy.
    for (const type of ["messageAdded", "labelAdded", "labelRemoved"]) {
      q.append("historyTypes", type);
    }
    const hist = (await this.get(
      accessToken,
      `${API}/history?${q.toString()}`,
      GMAIL_UNITS.history,
      opts,
    )) as {
      history?: {
        messagesAdded?: { message?: { id?: string; labelIds?: string[] } }[];
        labelsAdded?: LabelChange[];
        labelsRemoved?: LabelChange[];
      }[];
      historyId?: string;
      nextPageToken?: string;
    };
    const direct: string[] = [];
    const checked: string[] = [];
    // The last change of a message in this page wins (history is in order).
    const reads = new Map<string, boolean>();
    for (const h of hist?.history ?? []) {
      for (const c of h.labelsAdded ?? []) {
        if (c.message?.id && c.labelIds?.includes("UNREAD")) reads.set(c.message.id, false);
      }
      for (const c of h.labelsRemoved ?? []) {
        if (c.message?.id && c.labelIds?.includes("UNREAD")) reads.set(c.message.id, true);
      }
    }
    for (const h of hist?.history ?? []) {
      for (const a of h.messagesAdded ?? []) {
        const labels = a.message?.labelIds ?? [];
        if (!a.message?.id || labels.some((l) => SKIP_LABELS.has(l))) continue;
        // Labels are known here: sent and bulk mail only in full when the store could keep it.
        if (labels.some((l) => CHECKED_LABELS.has(l))) checked.push(a.message.id);
        else direct.push(a.message.id);
      }
    }
    const { messages } = await this.read(
      accessToken,
      { direct, checked },
      input.lookups,
      JSON.stringify(cursor),
      opts,
    );
    const latest = String(hist?.historyId ?? cursor.h);
    const next: Cursor = hist?.nextPageToken
      ? { v: 1, phase: "history", h: cursor.h, p: hist.nextPageToken }
      : { v: 1, phase: "history", h: /^\d{1,30}$/.test(latest) ? latest : cursor.h };
    return {
      messages,
      cursor: JSON.stringify(next),
      more: !!hist?.nextPageToken,
      reads: [...reads].map(([providerMessageId, seen]) => ({ providerMessageId, seen })),
    };
  }

  async history(
    accessToken: string,
    rawCursor: string,
    input: HistoryInput,
    opts: CallOptions,
  ): Promise<HistoryPage> {
    const cursor = readScanCursor(rawCursor);
    const q = new URLSearchParams({
      q: `after:${cursor.a} before:${cursor.b} -in:chats -in:drafts ${SCAN_SETS[cursor.s]}`,
      maxResults: String(input.pageSize),
      ...(cursor.p ? { pageToken: cursor.p } : {}),
    });
    const list = (await this.get(
      accessToken,
      `${API}/messages?${q.toString()}`,
      GMAIL_UNITS.list,
      opts,
    )) as { messages?: { id?: string }[]; nextPageToken?: string };
    const ids = (list?.messages ?? []).map((m) => m.id).filter((id): id is string => !!id);
    const { messages, processed, reachedAt } = await this.read(
      accessToken,
      cursor.s === 0 ? { direct: ids, checked: [] } : { direct: [], checked: ids },
      input.lookups,
      JSON.stringify(cursor),
      opts,
    );
    let next: ScanCursor | null;
    if (list?.nextPageToken) next = { ...cursor, p: list.nextPageToken };
    else if (cursor.s === 0) next = { v: 2, k: "scan", a: cursor.a, b: cursor.b, s: 1 };
    else next = null;
    return {
      messages,
      cursor: next ? JSON.stringify(next) : JSON.stringify(cursor),
      more: next !== null,
      progress: { processed, reachedAt, total: null },
    };
  }

  async send(accessToken: string, mail: OutgoingMail, opts: CallOptions): Promise<SentMail> {
    const raw = Buffer.from(buildMime(mail), "utf8").toString("base64url");
    let res: { id?: string; threadId?: string } | null;
    try {
      res = (await sendJson(
        this.fetchImpl,
        "POST",
        `${API}/messages/send`,
        accessToken,
        { raw, ...(mail.reply?.providerThreadId ? { threadId: mail.reply.providerThreadId } : {}) },
        opts.signal,
      )) as typeof res;
    } catch (error) {
      throw sendRefusal(error);
    }
    if (!res?.id) throw new MailProviderError("bad_response");
    // The Message-ID Gmail kept or gave (best effort: the send already succeeded).
    let internetMessageId: string | null = null;
    try {
      const meta = (await getJson(
        this.fetchImpl,
        `${API}/messages/${encodeURIComponent(res.id)}?format=metadata&metadataHeaders=Message-ID`,
        accessToken,
        opts.signal,
      )) as { payload?: Part };
      internetMessageId =
        header(meta?.payload?.headers, "message-id")?.trim().replace(/^<|>$/g, "") || null;
    } catch {
      internetMessageId = null;
    }
    return {
      providerMessageId: res.id,
      providerThreadId: res.threadId ?? mail.reply?.providerThreadId ?? null,
      internetMessageId,
    };
  }

  /**
   * DP-392: the UNREAD label added or removed, one `messages.modify` per copy (5 units). A copy
   * deleted meanwhile is `gone`; a consent without gmail.modify is `permission_denied`.
   */
  async setRead(
    accessToken: string,
    items: ReadPush[],
    opts: CallOptions,
  ): Promise<ReadPushOutcome[]> {
    const out: ReadPushOutcome[] = [];
    for (const item of items) {
      try {
        if (opts.meter) {
          opts.meter.requests++;
          opts.meter.units += GMAIL_UNITS.modify;
        }
        await sendJson(
          this.fetchImpl,
          "POST",
          `${API}/messages/${encodeURIComponent(item.providerMessageId)}/modify`,
          accessToken,
          item.seen ? { removeLabelIds: ["UNREAD"] } : { addLabelIds: ["UNREAD"] },
          opts.signal,
        );
        out.push("done");
      } catch (error) {
        if (!(error instanceof MailProviderError)) throw error;
        // A refused token or a quota answer concerns every item: the worker decides.
        if (error.code === "token_revoked" || error.code === "rate_limited") throw error;
        out.push(error.code === "cursor_expired" ? "gone" : error.code);
      }
    }
    return out;
  }

  async revoke(token: string, opts: CallOptions): Promise<boolean> {
    try {
      await postForm(this.fetchImpl, REVOKE, { token }, opts.signal);
      return true;
    } catch {
      return false;
    }
  }
}
