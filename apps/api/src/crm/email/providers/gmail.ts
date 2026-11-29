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
 * Sync position (opaque cursor, JSON): the first sync lists the messages of the last N days
 * (`newer_than:Nd`, not chats, drafts, spam or trash) page by page, remembering the mailbox's
 * history id from before the listing; afterwards the history API returns the messages added
 * since (`messageAdded`). A history id Gmail no longer knows (404) is `cursor_expired`: the worker
 * starts over (nothing is imported twice, the provider id is unique per mailbox).
 */
import {
  MailProviderError,
  type CallOptions,
  type ChangePage,
  type FetchLike,
  type GrantedAccess,
  type MailProviderAdapter,
  type OutgoingMail,
  type ProviderMessage,
  type SentMail,
  type TokenSet,
} from "./types.js";
import { getJson, postForm, sendJson, sendRefusal, tokenSet } from "./http.js";
import { buildMime } from "../mime.js";
import type { OAuthClient } from "../config.js";

export const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
export const GMAIL_SEND_SCOPE = "https://www.googleapis.com/auth/gmail.send";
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

  authorizeUrl(input: { state: string; codeChallenge: string; redirectUri: string }): string {
    const q = new URLSearchParams({
      client_id: this.client.clientId,
      redirect_uri: input.redirectUri,
      response_type: "code",
      // Reading (sync) and sending (CRM R3); the address comes from the Gmail profile.
      scope: `${GMAIL_SCOPE} ${GMAIL_SEND_SCOPE}`,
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
    return { ...tokenSet(body, null), canSend: scopes.includes(GMAIL_SEND_SCOPE) };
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

  private async message(
    accessToken: string,
    id: string,
    signal: AbortSignal,
  ): Promise<ProviderMessage | null> {
    try {
      return gmailMessage(
        await getJson(
          this.fetchImpl,
          `${API}/messages/${encodeURIComponent(id)}?format=full`,
          accessToken,
          signal,
        ),
      );
    } catch (error) {
      // Deleted between the listing and the read: skipped.
      if (error instanceof MailProviderError && error.code === "cursor_expired") return null;
      throw error;
    }
  }

  private async fetchAll(accessToken: string, ids: string[], signal: AbortSignal) {
    const out: ProviderMessage[] = [];
    for (const id of [...new Set(ids)]) {
      const m = await this.message(accessToken, id, signal);
      if (m) out.push(m);
    }
    return out;
  }

  async changes(
    accessToken: string,
    rawCursor: string | null,
    input: { sinceDays: number; pageSize: number },
    opts: CallOptions,
  ): Promise<ChangePage> {
    const cursor = readCursor(rawCursor);
    if (cursor === null || cursor.phase === "initial") {
      let h = cursor?.h;
      if (!h) {
        const p = (await getJson(this.fetchImpl, `${API}/profile`, accessToken, opts.signal)) as {
          historyId?: string;
        };
        h = String(p?.historyId ?? "");
        if (!/^\d{1,30}$/.test(h)) throw new MailProviderError("bad_response");
      }
      const q = new URLSearchParams({
        q: `newer_than:${input.sinceDays}d -in:chats -in:drafts`,
        maxResults: String(input.pageSize),
        ...(cursor?.p ? { pageToken: cursor.p } : {}),
      });
      const list = (await getJson(
        this.fetchImpl,
        `${API}/messages?${q.toString()}`,
        accessToken,
        opts.signal,
      )) as {
        messages?: { id?: string }[];
        nextPageToken?: string;
      };
      const ids = (list?.messages ?? []).map((m) => m.id).filter((id): id is string => !!id);
      const messages = await this.fetchAll(accessToken, ids, opts.signal);
      const next: Cursor = list?.nextPageToken
        ? { v: 1, phase: "initial", h, p: list.nextPageToken }
        : { v: 1, phase: "history", h };
      return { messages, cursor: JSON.stringify(next), more: !!list?.nextPageToken };
    }
    const q = new URLSearchParams({
      startHistoryId: cursor.h,
      historyTypes: "messageAdded",
      maxResults: String(input.pageSize),
      ...(cursor.p ? { pageToken: cursor.p } : {}),
    });
    const hist = (await getJson(
      this.fetchImpl,
      `${API}/history?${q.toString()}`,
      accessToken,
      opts.signal,
    )) as {
      history?: { messagesAdded?: { message?: { id?: string; labelIds?: string[] } }[] }[];
      historyId?: string;
      nextPageToken?: string;
    };
    const ids: string[] = [];
    for (const h of hist?.history ?? []) {
      for (const a of h.messagesAdded ?? []) {
        const labels = a.message?.labelIds ?? [];
        if (a.message?.id && !labels.some((l) => SKIP_LABELS.has(l))) ids.push(a.message.id);
      }
    }
    const messages = await this.fetchAll(accessToken, ids, opts.signal);
    const latest = String(hist?.historyId ?? cursor.h);
    const next: Cursor = hist?.nextPageToken
      ? { v: 1, phase: "history", h: cursor.h, p: hist.nextPageToken }
      : { v: 1, phase: "history", h: /^\d{1,30}$/.test(latest) ? latest : cursor.h };
    return { messages, cursor: JSON.stringify(next), more: !!hist?.nextPageToken };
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

  async revoke(token: string, opts: CallOptions): Promise<boolean> {
    try {
      await postForm(this.fetchImpl, REVOKE, { token }, opts.signal);
      return true;
    } catch {
      return false;
    }
  }
}
