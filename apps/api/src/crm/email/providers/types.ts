/**
 * CRM-6 (ADR-032 D15): what a mail provider adapter does. Read-only: consent (OAuth 2.0
 * authorisation code with PKCE), token exchange and refresh, the account's address, the
 * incremental listing of messages, and revoking a grant. Nothing is ever sent.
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
  | "cursor_expired";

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

export interface MailProviderAdapter {
  readonly provider: CrmMailboxProvider;
  /** The consent page for this state and PKCE challenge (S256). */
  authorizeUrl(input: { state: string; codeChallenge: string; redirectUri: string }): string;
  exchangeCode(
    input: { code: string; codeVerifier: string; redirectUri: string },
    opts: CallOptions,
  ): Promise<TokenSet>;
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
}
