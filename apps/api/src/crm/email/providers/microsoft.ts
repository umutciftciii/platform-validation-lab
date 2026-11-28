/**
 * CRM-6 (ADR-032 D15): Microsoft 365 / Outlook through Microsoft Graph, read-only (`Mail.Read`,
 * `User.Read`, `offline_access`). Consent at login.microsoftonline.com (tenant from
 * DP_EMAIL_MICROSOFT_TENANT, default `organizations`) with PKCE; the refresh token rotates and
 * every new one is stored.
 *
 * Sync position (opaque cursor, JSON): one delta query per folder — Inbox (received) and Sent
 * Items (sent) — started with `receivedDateTime ge <N days ago>`; each run reads one page of each
 * folder and keeps the `@odata.nextLink` (more pages) or `@odata.deltaLink` (caught up). Only links
 * on graph.microsoft.com are followed. An expired delta link (410, or 400 SyncStateNotFound) is
 * `cursor_expired`: the worker starts over.
 */
import {
  MailProviderError,
  type CallOptions,
  type ChangePage,
  type FetchLike,
  type MailProviderAdapter,
  type ProviderMessage,
  type TokenSet,
} from "./types.js";
import { getJson, postForm, tokenSet } from "./http.js";
import type { OAuthClient } from "../config.js";

const GRAPH = "https://graph.microsoft.com/v1.0";
const SCOPES = "offline_access User.Read Mail.Read";
const FOLDERS = ["inbox", "sentitems"] as const;
type Folder = (typeof FOLDERS)[number];
const SELECT =
  "id,conversationId,internetMessageId,subject,from,toRecipients,ccRecipients,sentDateTime,receivedDateTime,body,hasAttachments,isDraft";

interface Cursor {
  v: 1;
  /** Per folder: the next page or the delta link. */
  links: Partial<Record<Folder, string>>;
}

function readCursor(raw: string | null): Cursor | null {
  if (raw === null) return null;
  try {
    const c = JSON.parse(raw) as Partial<Cursor>;
    if (c.v === 1 && c.links && typeof c.links === "object") {
      const links: Cursor["links"] = {};
      for (const f of FOLDERS) {
        const l = (c.links as Record<string, unknown>)[f];
        if (typeof l === "string" && isGraphUrl(l)) links[f] = l;
      }
      return { v: 1, links };
    }
  } catch {
    // An unreadable position starts over.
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

  authorizeUrl(input: { state: string; codeChallenge: string; redirectUri: string }): string {
    const q = new URLSearchParams({
      client_id: this.client.clientId,
      response_type: "code",
      redirect_uri: input.redirectUri,
      response_mode: "query",
      scope: SCOPES,
      state: input.state,
      code_challenge: input.codeChallenge,
      code_challenge_method: "S256",
      prompt: "select_account",
    });
    return `${this.authority}/authorize?${q.toString()}`;
  }

  async exchangeCode(
    input: { code: string; codeVerifier: string; redirectUri: string },
    opts: CallOptions,
  ): Promise<TokenSet> {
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
        scope: SCOPES,
      },
      opts.signal,
    );
    const scope = String((body as Record<string, unknown> | null)?.["scope"] ?? "").toLowerCase();
    if (!scope.split(/\s+/).some((s) => s.endsWith("mail.read"))) {
      throw new MailProviderError("permission_denied");
    }
    return tokenSet(body, null);
  }

  async refresh(refreshToken: string, opts: CallOptions): Promise<TokenSet> {
    const { body } = await postForm(
      this.fetchImpl,
      `${this.authority}/token`,
      {
        grant_type: "refresh_token",
        client_id: this.client.clientId,
        client_secret: this.client.clientSecret,
        refresh_token: refreshToken,
        scope: SCOPES,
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

  private async attachments(accessToken: string, id: string, signal: AbortSignal) {
    const res = (await getJson(
      this.fetchImpl,
      `${GRAPH}/me/messages/${encodeURIComponent(id)}/attachments?$select=name,contentType,size,isInline`,
      accessToken,
      signal,
    )) as { value?: { name?: string; contentType?: string; size?: number; isInline?: boolean }[] };
    return (res?.value ?? [])
      .filter((a) => !a.isInline && a.name)
      .map((a) => ({
        name: a.name as string,
        contentType: a.contentType || "application/octet-stream",
        size: Math.max(0, Math.trunc(a.size ?? 0)),
      }));
  }

  async changes(
    accessToken: string,
    rawCursor: string | null,
    input: { sinceDays: number; pageSize: number },
    opts: CallOptions,
  ): Promise<ChangePage> {
    const cursor = readCursor(rawCursor) ?? { v: 1 as const, links: {} };
    const since = new Date(Date.now() - input.sinceDays * 86_400_000)
      .toISOString()
      .replace(/\.\d{3}Z$/, "Z");
    const messages: ProviderMessage[] = [];
    const links: Cursor["links"] = {};
    let more = false;
    for (const folder of FOLDERS) {
      const start =
        cursor.links[folder] ??
        // Spaces as %20 (OData), not "+".
        `${GRAPH}/me/mailFolders/${folder}/messages/delta?$select=${encodeURIComponent(SELECT)}` +
          `&$filter=${encodeURIComponent(`receivedDateTime ge ${since}`)}`;
      let page: { value?: unknown[]; "@odata.nextLink"?: string; "@odata.deltaLink"?: string };
      try {
        page = (await getJson(this.fetchImpl, start, accessToken, opts.signal, {
          prefer: `odata.maxpagesize=${input.pageSize}, outlook.body-content-type="html"`,
        })) as typeof page;
      } catch (error) {
        if (error instanceof MailProviderError && error.status === 400 && cursor.links[folder]) {
          throw new MailProviderError("cursor_expired", 400);
        }
        throw error;
      }
      for (const raw of page?.value ?? []) {
        const r = raw as { id?: string; hasAttachments?: boolean; "@removed"?: unknown };
        if (r?.["@removed"] !== undefined) continue;
        const att =
          r?.hasAttachments && r.id ? await this.attachments(accessToken, r.id, opts.signal) : [];
        const m = graphMessage(raw, folder, att);
        if (m) messages.push(m);
      }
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
    return { messages, cursor: JSON.stringify({ v: 1, links }), more };
  }

  /** Graph has no revocation of one refresh token for a confidential client: false. */
  async revoke(): Promise<boolean> {
    return false;
  }
}
