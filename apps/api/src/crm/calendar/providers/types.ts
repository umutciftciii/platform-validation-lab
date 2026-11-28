/**
 * CRM R2 (ADR-032 D17): what a calendar provider adapter does. Consent (OAuth 2.0 authorisation
 * code with PKCE), token exchange and refresh, the account's address, its writable calendars, and
 * the events the CRM writes: create (idempotent), read back, update (with the stored version:
 * a change made in the calendar is never overwritten unasked), cancel. No other event is read.
 */
import type { CrmCalendarProvider } from "@dream/contracts";

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** Reason codes (stored, audited, shown translated; never provider text). */
export type CalendarErrorCode =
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
  /** The event (or calendar) is not there any more. */
  | "not_found"
  /** The event changed at the provider since it was last written (If-Match refused). */
  | "precondition_failed"
  /** The calendar does not accept events from this account. */
  | "calendar_not_writable";

export class CalendarProviderError extends Error {
  override name = "CalendarProviderError";
  constructor(
    readonly code: CalendarErrorCode,
    readonly status: number | null = null,
  ) {
    super(code);
  }
}

/** The grant needs the owner to connect again (no retry helps). */
export const calendarNeedsReauth = (code: CalendarErrorCode): boolean =>
  code === "invalid_grant" || code === "token_revoked";

export interface TokenSet {
  accessToken: string;
  /** Kept from the previous set when the provider does not rotate it. */
  refreshToken: string;
  /** Epoch milliseconds. */
  expiresAt: number;
}

export interface CalendarChoice {
  id: string;
  name: string;
  primary: boolean;
  canWrite: boolean;
}

/** The event as the CRM writes it (provider-neutral). */
export interface EventBody {
  title: string;
  /** Plain text: the meeting's description, the company, the people, the online link. */
  description: string;
  startsAt: Date;
  endsAt: Date;
  /** The display time zone (the instants are absolute either way). */
  timeZone: string;
  location: string | null;
  /** Minutes before the start, or null (the calendar's default reminder). */
  reminderMinutes: number | null;
  /** Written as attendees only when invitations are on (else empty: nobody is invited). */
  attendees: { email: string; name: string | null }[];
  /** Origin marks (private properties of the event): the CRM meeting and the mapping. */
  meetingId: string;
  linkId: string;
}

/** An event as the provider has it. */
export interface ProviderEvent {
  id: string;
  /** The provider's version (Google etag, Graph @odata.etag). */
  etag: string;
  /** The event in the provider's web calendar. */
  url: string | null;
  cancelled: boolean;
}

export interface CallOptions {
  signal: AbortSignal;
}

export interface CalendarProviderAdapter {
  readonly provider: CrmCalendarProvider;
  authorizeUrl(input: { state: string; codeChallenge: string; redirectUri: string }): string;
  exchangeCode(
    input: { code: string; codeVerifier: string; redirectUri: string },
    opts: CallOptions,
  ): Promise<TokenSet>;
  refresh(refreshToken: string, opts: CallOptions): Promise<TokenSet>;
  /** The account's own address (lower case). */
  account(accessToken: string, opts: CallOptions): Promise<string>;
  calendars(accessToken: string, opts: CallOptions): Promise<CalendarChoice[]>;
  /**
   * Creates the event under an idempotent key (the same key twice never makes two events: a
   * retry after a lost answer finds and updates the first one). `invite`: the provider sends
   * invitations to the attendees.
   */
  createEvent(
    accessToken: string,
    calendarId: string,
    input: { key: string; body: EventBody; invite: boolean },
    opts: CallOptions,
  ): Promise<ProviderEvent>;
  /** The event, or null when it was deleted or is not reachable. */
  getEvent(
    accessToken: string,
    calendarId: string,
    eventId: string,
    opts: CallOptions,
  ): Promise<ProviderEvent | null>;
  /**
   * Replaces the event's CRM fields. `ifMatch`: the version last written (a change made at the
   * provider since throws `precondition_failed`); null overwrites. Gone: `not_found`.
   */
  updateEvent(
    accessToken: string,
    calendarId: string,
    eventId: string,
    input: { body: EventBody; ifMatch: string | null; invite: boolean; key: string },
    opts: CallOptions,
  ): Promise<ProviderEvent>;
  /** Cancels the event (attendees are told when `notify`). Already gone counts as done. */
  cancelEvent(
    accessToken: string,
    calendarId: string,
    eventId: string,
    input: { notify: boolean },
    opts: CallOptions,
  ): Promise<void>;
  /** Best effort: revokes the grant at the provider (Google); false when it has no such call. */
  revoke(token: string, opts: CallOptions): Promise<boolean>;
}
