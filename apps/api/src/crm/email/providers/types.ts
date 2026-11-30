/**
 * CRM-6 (ADR-032 D15): what a mail provider adapter does: consent (OAuth 2.0 authorisation code
 * with PKCE), token exchange and refresh, the account's address, the incremental listing of
 * messages, and revoking a grant. CRM R3 (ADR-032 D18): sending one e-mail written in the CRM
 * from the mailbox (new or a reply), only when the consent granted sending.
 */
import type { CrmMailboxProvider } from "@dream/contracts";

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** Reason codes (stored on the mailbox, audited, shown translated; never provider text). */
export type MailErrorCode =
  | "not_configured"
  | "consent_denied"
  | "invalid_grant"
  | "token_revoked"
  | "permission_denied"
  | "rate_limited"
  | "provider_unavailable"
  | "network_error"
  | "timeout"
  | "bad_response"
  | "cursor_expired"
  /**
   * DP-366: a 403 that is neither a missing permission nor a rate limit (e.g. the API is not
   * enabled for the OAuth project, a policy refusal): retried with back-off, never a new consent.
   */
  | "provider_refused"
  // CRM R3 (sending):
  /** The provider refused the e-mail itself (400/413/422): sending it again does not help. */
  | "message_rejected"
  /** The consent does not cover sending (403): the owner approves again. */
  | "scope_missing"
  /** The deployment does not send to this address (DP_EMAIL_SEND_ALLOWLIST). */
  | "recipient_not_allowed"
  // EMAIL-SETUP E2 (IMAP / SMTP):
  /** The server refused the user name or password: the owner enters it again. */
  | "auth_failed"
  /** Nothing listens on that host and port (the connection was refused). */
  | "connection_refused"
  /** The host name has no address. */
  | "host_not_found"
  /** The server's certificate is expired, self-signed, untrusted or for another name. */
  | "certificate_invalid"
  /** STARTTLS was asked for and the server does not offer it (never continued without TLS). */
  | "tls_required"
  /** The host is a private, local, link-local, metadata or otherwise reserved address. */
  | "server_not_allowed"
  /** The SMTP server refused the mailbox's address as the sender. */
  | "sender_refused"
  /**
   * The SMTP server refused the e-mail for now (4xx before it accepted it): nothing was sent and
   * the same send may be tried again.
   */
  | "send_deferred"
  /** The connection broke before the e-mail was handed over: nothing was sent. */
  | "connection_failed"
  /** The e-mail was handed over but its acceptance was not confirmed: it may have left. */
  | "outcome_unknown";

/**
 * DP-366: what the provider said, for diagnosis only: its own reason code (e.g. Google
 * `rateLimitExceeded`, Graph `ErrorAccessDenied`), never its message, and `Retry-After`.
 */
export interface ProviderErrorDetail {
  /** The provider's reason code, `[A-Za-z0-9_.-]{1,64}`, or null. */
  reason?: string | null;
  /** Seconds the provider asked to wait (Retry-After), at most a day, or null. */
  retryAfterSeconds?: number | null;
}

export class MailProviderError extends Error {
  override name = "MailProviderError";
  readonly reason: string | null;
  readonly retryAfterSeconds: number | null;
  /**
   * EMAIL-SETUP E3: what the page had read when the provider stopped it with a quota answer
   * (stored by the worker before it waits; its cursor is the position to read the rest from).
   */
  partial: (ChangePage & { progress?: HistoryProgress }) | null = null;
  constructor(
    readonly code: MailErrorCode,
    readonly status: number | null = null,
    detail: ProviderErrorDetail = {},
  ) {
    super(code);
    this.reason = detail.reason ?? null;
    this.retryAfterSeconds = detail.retryAfterSeconds ?? null;
  }
}

/**
 * The grant needs the owner to connect again (no retry helps): a refused or withdrawn refresh
 * token (`invalid_grant`), an access token still refused after a refresh (`token_revoked`), or a
 * consent without the needed permission (`permission_denied`). DP-366: rate limits, provider
 * outages and other 403 answers (`provider_refused`) are retried with back-off instead.
 */
export const needsReauth = (code: MailErrorCode): boolean =>
  code === "invalid_grant" ||
  code === "token_revoked" ||
  code === "permission_denied" ||
  // EMAIL-SETUP E2: a refused IMAP / SMTP password waits for the owner (no retry helps; retrying
  // a wrong password could also get the account locked by the mail service).
  code === "auth_failed";

/** DP-366: a failure that may pass by itself (retried in the call, then with back-off). */
export const isTransient = (code: MailErrorCode): boolean =>
  code === "rate_limited" ||
  code === "provider_unavailable" ||
  code === "network_error" ||
  code === "timeout" ||
  code === "connection_failed" ||
  code === "connection_refused" ||
  code === "send_deferred";

export interface TokenSet {
  accessToken: string;
  /** Kept from the previous set when the provider does not rotate it. */
  refreshToken: string;
  /** Epoch milliseconds. */
  expiresAt: number;
}

export interface ProviderAddress {
  address: string;
  name: string | null;
}

/** One message as the provider has it (values not yet cut to the stored limits). */
export interface ProviderMessage {
  providerMessageId: string;
  providerThreadId: string | null;
  internetMessageId: string | null;
  subject: string;
  from: ProviderAddress | null;
  to: string[];
  cc: string[];
  sentAt: Date;
  /** The provider's own signal (Gmail SENT label, Graph Sent Items); else by the from address. */
  sent: boolean | null;
  /**
   * EMAIL-SETUP E1: the provider classified it as bulk mail (Gmail promotions / social): kept
   * only when it concerns a CRM record. Absent: not bulk.
   */
  bulk?: boolean;
  bodyText: string | null;
  bodyHtml: string | null;
  attachments: { name: string; contentType: string; size: number }[];
  /**
   * DP-381: only the beginning of the message was read (IMAP, larger than the fetch limit), so
   * its content cannot prove it equal to another copy. Absent: complete.
   */
  truncated?: boolean;
  /**
   * DP-392 (ADR-032 D25): the provider's read state of a received copy when it was listed (Gmail
   * no UNREAD label, Graph isRead, IMAP \Seen). Absent: not told (sent mail, an old cursor).
   */
  seen?: boolean;
}

/** DP-392: the provider's read state of one copy this mailbox holds (a change, or a snapshot). */
export interface ReadState {
  providerMessageId: string;
  seen: boolean;
}

/** DP-392: a read state the CRM asks the provider to set on one copy of this mailbox. */
export interface ReadPush {
  providerMessageId: string;
  /** The e-mail's Message-ID (IMAP finds its copy by it); null when it has none. */
  internetMessageId: string | null;
  seen: boolean;
}

/**
 * DP-392: what became of one ReadPush. `done`: set (or already so); `gone`: the copy is no longer
 * at the provider; `unsupported`: this copy cannot be addressed (IMAP without a Message-ID);
 * otherwise the MailErrorCode (`permission_denied`: the consent does not cover it; a transient
 * code: tried again later).
 */
export type ReadPushOutcome = "done" | "gone" | "unsupported" | MailErrorCode;

export interface ChangePage {
  messages: ProviderMessage[];
  /** The position to continue from (opaque to the platform; stored on the mailbox). */
  cursor: string;
  /** More pages wait: the worker continues at once. */
  more: boolean;
}

export interface CallOptions {
  signal: AbortSignal;
  /**
   * EMAIL-SETUP E3: counts what the call cost at the provider (requests; Gmail quota units), so
   * the worker paces the next page. Absent: not counted.
   */
  meter?: UsageMeter;
}

/** EMAIL-SETUP E3: the provider cost of one page (ADR-032 D23). */
export interface UsageMeter {
  requests: number;
  /** Gmail quota units (Gmail's published cost per method); 0 for the other providers. */
  units: number;
  /** Messages read in full (the expensive reads), for the comparison in tests. */
  fullReads: number;
  /** Messages read as headers only. */
  metadataReads: number;
}

export const newMeter = (): UsageMeter => ({
  requests: 0,
  units: 0,
  fullReads: 0,
  metadataReads: 0,
});

/**
 * EMAIL-SETUP E3: what the sync can ask the platform during a page: which provider ids this
 * mailbox already holds (never read again), and which messages, described by their headers, the
 * store could keep (only those are read in full).
 */
export interface SyncLookups {
  known(ids: string[]): Promise<Set<string>>;
  probe(items: ProbeItem[]): Promise<Set<string>>;
}

/** A message described by its headers only (Gmail metadata), for `SyncLookups.probe`. */
export interface ProbeItem {
  providerMessageId: string;
  providerThreadId: string | null;
  internetMessageId: string | null;
  direction: "INBOUND" | "OUTBOUND";
  bulk: boolean;
  /** From, To and Cc (lower case). */
  addresses: string[];
}

/** No lookups (tests of an adapter alone): nothing known, everything may be kept. */
export const NO_LOOKUPS: SyncLookups = {
  known: async () => new Set(),
  probe: async (items) => new Set(items.map((i) => i.providerMessageId)),
};

/** EMAIL-SETUP E3: how far a history scan is. */
export interface HistoryProgress {
  /** Messages this page examined (read, skipped as known or as not kept). */
  processed: number;
  /**
   * How far the scan has come in time: the newest send time a page examined when the provider
   * scans oldest first (IMAP, Microsoft), the oldest when it scans newest first (Gmail lists
   * newest first); null when the page examined none.
   */
  reachedAt: Date | null;
  /** The scan's total, only when the provider tells it reliably (IMAP); else null. */
  total: number | null;
}

/** EMAIL-SETUP E3: a history scan the current stream hands over when it fixes its position. */
export interface HistoryStart {
  /** The history stream's first position; null: nothing to scan. */
  cursor: string | null;
  from: Date;
  until: Date;
  total: number | null;
}

/** EMAIL-SETUP E3: one page of the current stream (new mail). */
export interface CurrentPage extends ChangePage {
  /** Set when this call fixed the position (first run, an old single-stream cursor). */
  history?: HistoryStart;
  /**
   * DP-392: read states of copies the mailbox may already hold (Gmail history label changes,
   * Graph delta updates, IMAP flags of the newest Inbox messages). Applied only where they differ
   * from the state last known, and never over a change the CRM is still sending (no loop).
   */
  reads?: ReadState[];
}

/** EMAIL-SETUP E3: one page of the history stream. */
export interface HistoryPage extends ChangePage {
  progress: HistoryProgress;
}

export interface CurrentInput {
  pageSize: number;
  /** Where a history scan handed over by this call starts (the chosen period, or a gap). */
  historyFrom: Date;
  lookups: SyncLookups;
}

export interface HistoryInput {
  pageSize: number;
  lookups: SyncLookups;
}

/** CRM R3: one plain-text e-mail to send (values validated by the API; lower-case addresses). */
export interface OutgoingMail {
  /** The mailbox's own address (the sender). */
  from: string;
  to: string[];
  cc: string[];
  subject: string;
  bodyText: string;
  /**
   * EMAIL-SETUP E2: optional parts the MIME builder supports (SMTP). The CRM's compose form sends
   * plain text only, as with Gmail and Microsoft; these are for the provider layer and its tests.
   */
  fromName?: string | null;
  bodyHtml?: string | null;
  attachments?: { name: string; contentType: string; content: Buffer }[];
  /**
   * EMAIL-SETUP E2: Message-IDs of the conversation before the e-mail answered (oldest first),
   * for the References header (IMAP mailboxes thread by it; Gmail and Graph by their own ids).
   */
  references?: string[];
  /** The Message-ID the platform proposes (without brackets); the provider may replace it. */
  messageId: string;
  /** The e-mail answered, as found in this mailbox; null for a new e-mail. */
  reply: {
    providerMessageId: string;
    providerThreadId: string | null;
    internetMessageId: string | null;
  } | null;
}

/** What the provider answered for an accepted e-mail. */
export interface SentMail {
  providerMessageId: string;
  providerThreadId: string | null;
  /** Without brackets; null when the provider did not say. */
  internetMessageId: string | null;
  /**
   * EMAIL-SETUP E2: what went wrong after the provider accepted the e-mail (audited; the send is
   * SENT): `sent_copy_failed` (the copy could not be saved in the Sent folder),
   * `recipients_partly_refused` (the SMTP server refused some recipients).
   */
  warnings?: string[];
}

/** The scopes of a consent the integration cares about. */
export interface GrantedAccess {
  /** The consent covers sending (gmail.send / Mail.Send). */
  canSend: boolean;
  /**
   * DP-392: the consent covers changing the read state (gmail.modify / Mail.ReadWrite). Asked for
   * only when the owner chose it (never added to an existing consent silently).
   */
  canMarkRead: boolean;
}

/** DP-392: what the consent page asks for. */
export interface AuthorizeInput {
  state: string;
  codeChallenge: string;
  redirectUri: string;
  /** Ask for the permission to change the read state too (gmail.modify / Mail.ReadWrite). */
  readSync?: boolean;
}

export interface MailProviderAdapter {
  readonly provider: CrmMailboxProvider;
  /** The consent page for this state and PKCE challenge (S256). */
  authorizeUrl(input: AuthorizeInput): string;
  /** DP-392: `readSync` — the consent page asked for the read-state permission too. */
  exchangeCode(
    input: { code: string; codeVerifier: string; redirectUri: string; readSync?: boolean },
    opts: CallOptions,
  ): Promise<TokenSet & GrantedAccess>;
  /** DP-392: `readSync` — the mailbox's consent covers the read state (Graph asks for it). */
  refresh(refreshToken: string, opts: CallOptions & { readSync?: boolean }): Promise<TokenSet>;
  /** The mailbox's own address (lower case). */
  account(accessToken: string, opts: CallOptions): Promise<string>;
  /**
   * EMAIL-SETUP E3 (ADR-032 D23): the current stream — new mail after `cursor`. Null: fixes the
   * position "now" (no message is listed) and hands over a history scan from
   * `input.historyFrom` until now. An old single-stream cursor (before E3) is carried over the
   * same way, keeping its period. A cursor the provider no longer accepts throws
   * `cursor_expired` (the worker starts the position again and scans the gap).
   */
  current(
    accessToken: string,
    cursor: string | null,
    input: CurrentInput,
    opts: CallOptions,
  ): Promise<CurrentPage>;
  /** EMAIL-SETUP E3: the history stream — the next page of the period behind the position. */
  history(
    accessToken: string,
    cursor: string,
    input: HistoryInput,
    opts: CallOptions,
  ): Promise<HistoryPage>;
  /** Best effort: revokes the grant at the provider (Gmail); false when it has no such call. */
  revoke(token: string, opts: CallOptions): Promise<boolean>;
  /**
   * CRM R3: sends one e-mail from the mailbox. Resolves only on the provider's acceptance; any
   * refusal or missing answer throws (`timeout` / `network_error` / `provider_unavailable`: the
   * e-mail may have left). `prepared` receives the Message-ID when the provider fixes it before
   * sending (Graph drafts), so a lost answer can be reconciled by the sync.
   */
  send(
    accessToken: string,
    mail: OutgoingMail,
    opts: CallOptions & { prepared?: (internetMessageId: string) => Promise<void> },
  ): Promise<SentMail>;
  /**
   * DP-392 (ADR-032 D25): sets the read state of copies in this mailbox, one outcome per item (a
   * failure of one does not stop the others; a failure of the whole call throws). Called by the
   * sync worker only, for changes the mailbox's owner made in the CRM.
   */
  setRead(accessToken: string, items: ReadPush[], opts: CallOptions): Promise<ReadPushOutcome[]>;
}
