/**
 * CRM-6 (ADR-032 D15): Microsoft 365 / Outlook through Microsoft Graph (`Mail.Read`, `User.Read`,
 * `offline_access`, and since CRM R3 `Mail.Send`). Consent at login.microsoftonline.com (tenant
 * from DP_EMAIL_MICROSOFT_TENANT, default `organizations`) with PKCE; the refresh token rotates and
 * every new one is stored. A consent without Mail.Send reads but does not send.
 *
 * Sending (CRM R3): a draft (`POST /me/messages`, or `createReply` on the answered message for a
 * reply, then its recipients, subject and text) whose Message-ID Graph fixes at once, then
 * `POST /me/messages/{id}/send` (202). Ids are immutable (`Prefer: IdType="ImmutableId"`), so the
 * draft's id is the sent message's id; the sync later finds the copy in Sent Items by its
 * Message-ID. A draft whose send was refused (4xx) is removed; after a lost answer it is kept
 * (the e-mail may have left).
 *
 * Sync (EMAIL-SETUP E3, ADR-032 D23) — two streams, each with its own opaque cursor (JSON):
 *   - current (new mail): one delta query per folder — Inbox (received) and Sent Items (sent) —
 *     started with `receivedDateTime ge <now>` when the position is fixed (so its first round is
 *     short); each run reads one page of each folder and keeps the `@odata.nextLink` (more pages)
 *     or the `@odata.deltaLink` (caught up). An expired delta link (410, or 400
 *     SyncStateNotFound) is `cursor_expired`. A delta cursor from before E3 is kept as it is when
 *     every folder is caught up; one still in its first round is replaced by a delta from now
 *     and its period handed to the history stream.
 *   - history (the chosen period, oldest first): `/messages` of each folder with
 *     `receivedDateTime ge <from> and lt <until>`, `$orderby=receivedDateTime asc`, following
 *     `@odata.nextLink`.
 * Messages this mailbox already holds are skipped before their attachments are asked for; a
 * throttling answer (429 / 503 with Retry-After) in the middle of a page keeps what was read
 * (`MailProviderError.partial`). Only links on graph.microsoft.com are followed.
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
  type SyncLookups,
  type GrantedAccess,
  type MailProviderAdapter,
  type OutgoingMail,
  type ProviderMessage,
  type ReadPush,
  type ReadPushOutcome,
  type ReadState,
  type SentMail,
  type TokenSet,
} from "./types.js";
import { getJson, postForm, sendJson, sendRefusal, tokenSet } from "./http.js";
import { oneLine } from "../mime.js";
import type { OAuthClient } from "../config.js";

const GRAPH = "https://graph.microsoft.com/v1.0";
const SCOPES = "offline_access User.Read Mail.Read Mail.Send";
/**
 * DP-392 (ADR-032 D25): changing the read state (isRead) needs Mail.ReadWrite, asked for only when
 * the owner turns read synchronisation on. Graph tokens carry the scopes asked for, so every token
 * request of such a mailbox asks for it again (a refresh token covers every scope consented).
 */
const READ_WRITE = "Mail.ReadWrite";
const scopesFor = (readSync: boolean | undefined) =>
  readSync ? `${SCOPES} ${READ_WRITE}` : SCOPES;
const IMMUTABLE = { prefer: 'IdType="ImmutableId"' };
const FOLDERS = ["inbox", "sentitems"] as const;
type Folder = (typeof FOLDERS)[number];
const SELECT =
  "id,conversationId,internetMessageId,subject,from,toRecipients,ccRecipients,sentDateTime,receivedDateTime,body,hasAttachments,isDraft,isRead";

interface Cursor {
  /** 1: before EMAIL-SETUP E3 (its first round may still read the whole period); 2: since. */
  v: 1 | 2;
  /** Per folder: the next page or the delta link. */
  links: Partial<Record<Folder, string>>;
}

function readCursor(raw: string | null): Cursor | null {
  if (raw === null) return null;
  try {
    const c = JSON.parse(raw) as Partial<Cursor>;
    if ((c.v === 1 || c.v === 2) && c.links && typeof c.links === "object") {
      const links: Cursor["links"] = {};
      for (const f of FOLDERS) {
        const l = (c.links as Record<string, unknown>)[f];
        if (typeof l === "string" && isGraphUrl(l)) links[f] = l;
      }
      return { v: c.v, links };
    }
  } catch {
    // An unreadable position starts over.
  }
  throw new MailProviderError("cursor_expired");
}

/** EMAIL-SETUP E3: a delta link (caught up), as opposed to a next page of the first round. */
const isDeltaLink = (url: string): boolean => /[?&]\$?deltatoken=/i.test(url);

const iso = (d: Date): string => d.toISOString().replace(/\.\d{3}Z$/, "Z");

/** EMAIL-SETUP E3: the history stream's position. */
interface ScanCursor {
  v: 2;
  k: "list";
  /** The period (ISO, whole seconds): received at or after `a`, before `b`. */
  a: string;
  b: string;
  /** Folder index (0 Inbox, 1 Sent Items). */
  f: 0 | 1;
  /** The next page of that folder's listing. */
  n?: string;
}

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

function readScanCursor(raw: string): ScanCursor {
  try {
    const c = JSON.parse(raw) as Partial<ScanCursor>;
    if (
      c.v === 2 &&
      c.k === "list" &&
      typeof c.a === "string" &&
      ISO_RE.test(c.a) &&
      typeof c.b === "string" &&
      ISO_RE.test(c.b) &&
      (c.f === 0 || c.f === 1)
    ) {
      return {
        v: 2,
        k: "list",
        a: c.a,
        b: c.b,
        f: c.f,
        ...(typeof c.n === "string" && isGraphUrl(c.n) ? { n: c.n } : {}),
      };
    }
  } catch {
    // fall through
  }
  throw new MailProviderError("cursor_expired");
}

/** Links from Graph answers are followed only on Graph itself (the bearer token goes along). */
export function isGraphUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && u.hostname === "graph.microsoft.com";
  } catch {
    return false;
  }
}

interface GraphAddress {
  emailAddress?: { name?: string; address?: string };
}

const addr = (a: GraphAddress | undefined) => {
  const address = a?.emailAddress?.address?.trim().toLowerCase() ?? "";
  return /^[^@\s]+@[^@\s]+$/.test(address)
    ? { address, name: a?.emailAddress?.name?.trim() || null }
    : null;
};

/** A Graph message (+ its attachments' metadata) → ProviderMessage; null for drafts. */
export function graphMessage(
  raw: unknown,
  folder: Folder,
  attachments: ProviderMessage["attachments"] = [],
): ProviderMessage | null {
  const m = raw as {
    id?: string;
    conversationId?: string;
    internetMessageId?: string;
    subject?: string;
    from?: GraphAddress;
    toRecipients?: GraphAddress[];
    ccRecipients?: GraphAddress[];
    sentDateTime?: string;
    receivedDateTime?: string;
    body?: { contentType?: string; content?: string };
    isDraft?: boolean;
    isRead?: boolean;
    "@removed"?: unknown;
  };
  if (m?.["@removed"] !== undefined) return null;
  if (!m?.id) throw new MailProviderError("bad_response");
  if (m.isDraft) return null;
  const at = Date.parse(m.sentDateTime ?? m.receivedDateTime ?? "");
  const html = (m.body?.contentType ?? "").toLowerCase() === "html";
  return {
    providerMessageId: m.id,
    providerThreadId: m.conversationId ?? null,
    internetMessageId: m.internetMessageId?.trim().replace(/^<|>$/g, "") || null,
    subject: m.subject ?? "",
    from: addr(m.from),
    to: (m.toRecipients ?? [])
      .map(addr)
      .filter((a) => a !== null)
      .map((a) => a.address),
    cc: (m.ccRecipients ?? [])
      .map(addr)
      .filter((a) => a !== null)
      .map((a) => a.address),
    sentAt: new Date(Number.isNaN(at) ? Date.now() : at),
    sent: folder === "sentitems",
    // DP-392: a delta link from before DP-392 does not select isRead (then not told).
    ...(folder === "inbox" && typeof m.isRead === "boolean" ? { seen: m.isRead } : {}),
    bodyText: html ? null : (m.body?.content ?? null),
    bodyHtml: html ? (m.body?.content ?? null) : null,
    attachments,
  };
}

export class MicrosoftAdapter implements MailProviderAdapter {
  readonly provider = "MICROSOFT" as const;
  private readonly authority: string;
  constructor(
    private readonly client: OAuthClient & { tenant: string },
    private readonly fetchImpl: FetchLike = fetch,
  ) {
    this.authority = `https://login.microsoftonline.com/${encodeURIComponent(client.tenant)}/oauth2/v2.0`;
  }

  authorizeUrl(input: AuthorizeInput): string {
    const q = new URLSearchParams({
      client_id: this.client.clientId,
      response_type: "code",
      redirect_uri: input.redirectUri,
      response_mode: "query",
      scope: scopesFor(input.readSync),
      state: input.state,
      code_challenge: input.codeChallenge,
      code_challenge_method: "S256",
      prompt: "select_account",
    });
    return `${this.authority}/authorize?${q.toString()}`;
  }

  async exchangeCode(
    input: { code: string; codeVerifier: string; redirectUri: string; readSync?: boolean },
    opts: CallOptions,
  ): Promise<TokenSet & GrantedAccess> {
    const { body } = await postForm(
      this.fetchImpl,
      `${this.authority}/token`,
      {
        grant_type: "authorization_code",
        client_id: this.client.clientId,
        client_secret: this.client.clientSecret,
        code: input.code,
        code_verifier: input.codeVerifier,
        redirect_uri: input.redirectUri,
        scope: scopesFor(input.readSync),
      },
      opts.signal,
    );
    const scopes = String((body as Record<string, unknown> | null)?.["scope"] ?? "")
      .toLowerCase()
      .split(/\s+/);
    if (!scopes.some((s) => s.endsWith("mail.read"))) {
      throw new MailProviderError("permission_denied");
    }
    return {
      ...tokenSet(body, null),
      canSend: scopes.some((s) => s.endsWith("mail.send")),
      canMarkRead: scopes.some((s) => s.endsWith("mail.readwrite")),
    };
  }

  async refresh(
    refreshToken: string,
    opts: CallOptions & { readSync?: boolean },
  ): Promise<TokenSet> {
    const { body } = await postForm(
      this.fetchImpl,
      `${this.authority}/token`,
      {
        grant_type: "refresh_token",
        client_id: this.client.clientId,
        client_secret: this.client.clientSecret,
        refresh_token: refreshToken,
        scope: scopesFor(opts.readSync),
      },
      opts.signal,
    );
    return tokenSet(body, refreshToken);
  }

  async account(accessToken: string, opts: CallOptions): Promise<string> {
    const me = (await getJson(
      this.fetchImpl,
      `${GRAPH}/me?$select=mail,userPrincipalName`,
      accessToken,
      opts.signal,
    )) as { mail?: string | null; userPrincipalName?: string };
    const address = (me?.mail || me?.userPrincipalName || "").trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+$/.test(address)) throw new MailProviderError("bad_response");
    return address;
  }

  private async attachments(accessToken: string, id: string, opts: CallOptions) {
    const res = (await getJson(
      this.fetchImpl,
      `${GRAPH}/me/messages/${encodeURIComponent(id)}/attachments?$select=name,contentType,size,isInline`,
      accessToken,
      opts.signal,
      {},
      opts.meter,
    )) as { value?: { name?: string; contentType?: string; size?: number; isInline?: boolean }[] };
    return (res?.value ?? [])
      .filter((a) => !a.isInline && a.name)
      .map((a) => ({
        name: a.name as string,
        contentType: a.contentType || "application/octet-stream",
        size: Math.max(0, Math.trunc(a.size ?? 0)),
      }));
  }

  private page(url: string, accessToken: string, pageSize: number, opts: CallOptions) {
    return getJson(
      this.fetchImpl,
      url,
      accessToken,
      opts.signal,
      { prefer: `odata.maxpagesize=${pageSize}, outlook.body-content-type="html"` },
      opts.meter,
    ) as Promise<{ value?: unknown[]; "@odata.nextLink"?: string; "@odata.deltaLink"?: string }>;
  }

  /**
   * The messages of one answer this mailbox does not hold yet (their attachments asked for only
   * then). A throttling answer keeps what was read (`partial`, with `position`).
   */
  private async messagesOf(
    accessToken: string,
    values: unknown[],
    folder: Folder,
    lookups: SyncLookups,
    /** The position to read the rest from; null: no partial page (the position is not fixed). */
    position: string | null,
    read: ProviderMessage[],
    opts: CallOptions,
    /** DP-392: the read state of received copies already held (delta: a changed isRead). */
    reads?: ReadState[],
  ): Promise<{ processed: number; reachedAt: Date | null }> {
    const rows = values as {
      id?: string;
      hasAttachments?: boolean;
      receivedDateTime?: string;
      isRead?: boolean;
      "@removed"?: unknown;
    }[];
    const ids = rows.filter((r) => r?.id && r["@removed"] === undefined).map((r) => r.id as string);
    const known = ids.length ? await lookups.known(ids) : new Set<string>();
    let reachedAt: Date | null = null;
    let processed = 0;
    try {
      for (const raw of rows) {
        if (raw?.["@removed"] !== undefined) continue;
        processed++;
        const at = Date.parse(raw?.receivedDateTime ?? "");
        if (!Number.isNaN(at) && (!reachedAt || at > reachedAt.getTime())) reachedAt = new Date(at);
        if (raw?.id && known.has(raw.id)) {
          if (reads && folder === "inbox" && typeof raw.isRead === "boolean") {
            reads.push({ providerMessageId: raw.id, seen: raw.isRead });
          }
          continue;
        }
        if (opts.meter) opts.meter.fullReads++;
        const att =
          raw?.hasAttachments && raw.id ? await this.attachments(accessToken, raw.id, opts) : [];
        const m = graphMessage(raw, folder, att);
        if (m) read.push(m);
      }
    } catch (error) {
      if (
        error instanceof MailProviderError &&
        error.code === "rate_limited" &&
        position !== null
      ) {
        error.partial = {
          messages: [...read],
          cursor: position,
          more: true,
          progress: { processed: 0, reachedAt: null, total: null },
        };
      }
      throw error;
    }
    return { processed, reachedAt };
  }

  private deltaStart(folder: Folder, since: Date): string {
    const iso = since.toISOString().replace(/\.\d{3}Z$/, "Z");
    // Spaces as %20 (OData), not "+".
    return (
      `${GRAPH}/me/mailFolders/${folder}/messages/delta?$select=${encodeURIComponent(SELECT)}` +
      `&$filter=${encodeURIComponent(`receivedDateTime ge ${iso}`)}`
    );
  }

  async current(
    accessToken: string,
    rawCursor: string | null,
    input: CurrentInput,
    opts: CallOptions,
  ): Promise<CurrentPage> {
    const old = readCursor(rawCursor);
    // A cursor from before E3 still in its first round: its period goes to the history stream
    // (one caught up in every folder is kept as it is).
    const keep =
      old !== null &&
      (old.v === 2 || FOLDERS.every((f) => old.links[f] && isDeltaLink(old.links[f]!)));
    if (!keep) {
      const until = new Date();
      const links: Cursor["links"] = {};
      let more = false;
      const messages: ProviderMessage[] = [];
      for (const folder of FOLDERS) {
        const page = await this.page(
          this.deltaStart(folder, until),
          accessToken,
          input.pageSize,
          opts,
        );
        // Mail of the last seconds may already be in the first answer.
        await this.messagesOf(
          accessToken,
          page?.value ?? [],
          folder,
          input.lookups,
          null,
          messages,
          opts,
        );
        const next = page?.["@odata.nextLink"];
        const delta = page?.["@odata.deltaLink"];
        if (next && isGraphUrl(next)) {
          links[folder] = next;
          more = true;
        } else if (delta && isGraphUrl(delta)) links[folder] = delta;
        else throw new MailProviderError("bad_response");
      }
      const scan: ScanCursor = { v: 2, k: "list", a: iso(input.historyFrom), b: iso(until), f: 0 };
      return {
        messages,
        cursor: JSON.stringify({ v: 2, links } satisfies Cursor),
        more,
        history: { cursor: JSON.stringify(scan), from: input.historyFrom, until, total: null },
      };
    }
    const messages: ProviderMessage[] = [];
    const reads: ReadState[] = [];
    const links: Cursor["links"] = {};
    let more = false;
    for (const folder of FOLDERS) {
      const start = old!.links[folder];
      if (!start) continue;
      let page: { value?: unknown[]; "@odata.nextLink"?: string; "@odata.deltaLink"?: string };
      try {
        page = await this.page(start, accessToken, input.pageSize, opts);
      } catch (error) {
        if (error instanceof MailProviderError && error.status === 400) {
          throw new MailProviderError("cursor_expired", 400);
        }
        if (
          error instanceof MailProviderError &&
          error.code === "rate_limited" &&
          messages.length
        ) {
          // The folders read before keep their messages; their links are kept as they were.
          error.partial = { messages, cursor: JSON.stringify({ ...old, v: 2 }), more: true };
        }
        throw error;
      }
      await this.messagesOf(
        accessToken,
        page?.value ?? [],
        folder,
        input.lookups,
        JSON.stringify({ ...old, v: 2 }),
        messages,
        opts,
        reads,
      );
      const next = page?.["@odata.nextLink"];
      const delta = page?.["@odata.deltaLink"];
      if (next && isGraphUrl(next)) {
        links[folder] = next;
        more = true;
      } else if (delta && isGraphUrl(delta)) {
        links[folder] = delta;
      } else {
        throw new MailProviderError("bad_response");
      }
    }
    return { messages, cursor: JSON.stringify({ v: 2, links } satisfies Cursor), more, reads };
  }

  async history(
    accessToken: string,
    rawCursor: string,
    input: HistoryInput,
    opts: CallOptions,
  ): Promise<HistoryPage> {
    const cursor = readScanCursor(rawCursor);
    const folder = FOLDERS[cursor.f]!;
    const url =
      cursor.n ??
      `${GRAPH}/me/mailFolders/${folder}/messages?$select=${encodeURIComponent(SELECT)}` +
        `&$filter=${encodeURIComponent(`receivedDateTime ge ${cursor.a} and receivedDateTime lt ${cursor.b}`)}` +
        `&$orderby=${encodeURIComponent("receivedDateTime asc")}&$top=${input.pageSize}`;
    const page = await this.page(url, accessToken, input.pageSize, opts);
    const messages: ProviderMessage[] = [];
    const { processed, reachedAt } = await this.messagesOf(
      accessToken,
      page?.value ?? [],
      folder,
      input.lookups,
      JSON.stringify(cursor),
      messages,
      opts,
    );
    const next = page?.["@odata.nextLink"];
    let after: ScanCursor | null;
    if (next && isGraphUrl(next))
      after = { v: 2, k: "list", a: cursor.a, b: cursor.b, f: cursor.f, n: next };
    else if (cursor.f === 0) after = { v: 2, k: "list", a: cursor.a, b: cursor.b, f: 1 };
    else after = null;
    return {
      messages,
      cursor: JSON.stringify(after ?? cursor),
      more: after !== null,
      progress: { processed, reachedAt, total: null },
    };
  }

  async send(
    accessToken: string,
    mail: OutgoingMail,
    opts: CallOptions & { prepared?: (internetMessageId: string) => Promise<void> },
  ): Promise<SentMail> {
    const recipients = (list: string[]) => list.map((address) => ({ emailAddress: { address } }));
    const content = {
      subject: oneLine(mail.subject),
      body: { contentType: "Text", content: mail.bodyText },
      toRecipients: recipients(mail.to),
      ccRecipients: recipients(mail.cc),
    };
    type Draft = { id?: string; conversationId?: string; internetMessageId?: string } | null;
    let draft: Draft;
    try {
      if (mail.reply) {
        draft = (await sendJson(
          this.fetchImpl,
          "POST",
          `${GRAPH}/me/messages/${encodeURIComponent(mail.reply.providerMessageId)}/createReply`,
          accessToken,
          {},
          opts.signal,
          IMMUTABLE,
        )) as Draft;
        if (!draft?.id) throw new MailProviderError("bad_response");
        await sendJson(
          this.fetchImpl,
          "PATCH",
          `${GRAPH}/me/messages/${encodeURIComponent(draft.id)}`,
          accessToken,
          content,
          opts.signal,
          IMMUTABLE,
        );
      } else {
        draft = (await sendJson(
          this.fetchImpl,
          "POST",
          `${GRAPH}/me/messages`,
          accessToken,
          content,
          opts.signal,
          IMMUTABLE,
        )) as Draft;
      }
    } catch (error) {
      // Nothing was sent yet: every failure before the send call is a plain refusal.
      const e = sendRefusal(error);
      throw e instanceof MailProviderError &&
        (e.code === "timeout" || e.code === "network_error" || e.code === "provider_unavailable")
        ? new MailProviderError("bad_response", e.status)
        : e;
    }
    if (!draft?.id) throw new MailProviderError("bad_response");
    const id = draft.id;
    const internetMessageId = draft.internetMessageId?.trim().replace(/^<|>$/g, "") || null;
    if (internetMessageId && opts.prepared) await opts.prepared(internetMessageId);
    try {
      await sendJson(
        this.fetchImpl,
        "POST",
        `${GRAPH}/me/messages/${encodeURIComponent(id)}/send`,
        accessToken,
        undefined,
        opts.signal,
        IMMUTABLE,
      );
    } catch (error) {
      const e = sendRefusal(error);
      if (
        e instanceof MailProviderError &&
        (e.code === "message_rejected" || e.code === "scope_missing")
      ) {
        // Refused: the draft is removed (best effort) so it does not linger in Drafts.
        await sendJson(
          this.fetchImpl,
          "DELETE",
          `${GRAPH}/me/messages/${encodeURIComponent(id)}`,
          accessToken,
          undefined,
          AbortSignal.timeout(10_000),
          IMMUTABLE,
        ).catch(() => undefined);
      }
      throw e;
    }
    return {
      providerMessageId: id,
      providerThreadId: draft.conversationId ?? mail.reply?.providerThreadId ?? null,
      internetMessageId,
    };
  }

  /**
   * DP-392: `isRead` set on each copy (PATCH, one request each). A copy deleted or moved away is
   * `gone` (404); a consent without Mail.ReadWrite is `permission_denied` (403).
   */
  async setRead(
    accessToken: string,
    items: ReadPush[],
    opts: CallOptions,
  ): Promise<ReadPushOutcome[]> {
    const out: ReadPushOutcome[] = [];
    for (const item of items) {
      try {
        if (opts.meter) opts.meter.requests++;
        await sendJson(
          this.fetchImpl,
          "PATCH",
          `${GRAPH}/me/messages/${encodeURIComponent(item.providerMessageId)}`,
          accessToken,
          { isRead: item.seen },
          opts.signal,
          IMMUTABLE,
        );
        out.push("done");
      } catch (error) {
        if (!(error instanceof MailProviderError)) throw error;
        if (error.code === "token_revoked" || error.code === "rate_limited") throw error;
        out.push(error.code === "cursor_expired" ? "gone" : error.code);
      }
    }
    return out;
  }

  /** Graph has no revocation of one refresh token for a confidential client: false. */
  async revoke(): Promise<boolean> {
    return false;
  }
}
