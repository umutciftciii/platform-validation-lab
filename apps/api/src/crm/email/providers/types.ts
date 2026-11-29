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
  // CRM R3 (sending):
  /** The provider refused the e-mail itself (400/413/422): sending it again does not help. */
  | "message_rejected"
  /** The consent does not cover sending (403): the owner approves again. */
  | "scope_missing"
  /** The deployment does not send to this address (DP_EMAIL_SEND_ALLOWLIST). */
  | "recipient_not_allowed";

export class MailProviderError extends Error {
  override name = "MailProviderError";
  constructor(
    readonly code: MailErrorCode,
    readonly status: number | null = null,
  ) {
    super(code);
  }
}

/** The grant needs the owner to connect again (no retry helps). */
export const needsReauth = (code: MailErrorCode): boolean =>
  code === "invalid_grant" || code === "token_revoked" || code === "permission_denied";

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
  bodyText: string | null;
  bodyHtml: string | null;
  attachments: { name: string; contentType: string; size: number }[];
}

export interface ChangePage {
  messages: ProviderMessage[];
  /** The position to continue from (opaque to the platform; stored on the mailbox). */
  cursor: string;
  /** More pages wait: the worker continues at once. */
  more: boolean;
}

export interface CallOptions {
  signal: AbortSignal;
}

/** CRM R3: one plain-text e-mail to send (values validated by the API; lower-case addresses). */
export interface OutgoingMail {
  /** The mailbox's own address (the sender). */
  from: string;
  to: string[];
  cc: string[];
  subject: string;
  bodyText: string;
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
}

/** The scopes of a consent the integration cares about. */
export interface GrantedAccess {
  /** The consent covers sending (gmail.send / Mail.Send). */
  canSend: boolean;
}

export interface MailProviderAdapter {
  readonly provider: CrmMailboxProvider;
  /** The consent page for this state and PKCE challenge (S256). */
  authorizeUrl(input: { state: string; codeChallenge: string; redirectUri: string }): string;
  exchangeCode(
    input: { code: string; codeVerifier: string; redirectUri: string },
    opts: CallOptions,
  ): Promise<TokenSet & GrantedAccess>;
  refresh(refreshToken: string, opts: CallOptions): Promise<TokenSet>;
  /** The mailbox's own address (lower case). */
  account(accessToken: string, opts: CallOptions): Promise<string>;
  /**
   * The next page of messages after `cursor` (null: the first sync, reaching back `sinceDays`).
   * A cursor the provider no longer accepts throws `cursor_expired` (the worker starts over).
   */
  changes(
    accessToken: string,
    cursor: string | null,
    input: { sinceDays: number; pageSize: number },
    opts: CallOptions,
  ): Promise<ChangePage>;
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
}
