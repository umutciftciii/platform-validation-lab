/**
 * CRM R2: the in-process fake calendar provider (DP_CALENDAR_TRANSPORT=fake: CI, fixtures). No
 * network, no e-mail. The consent page is skipped: `authorizeUrl` points straight back at the
 * callback with a code for the next account of the provider (`nextAccount`, default
 * `fake.<provider>.<n>@calendar.test`). Every account has a writable primary calendar (its address)
 * and a read-only "Holidays" calendar.
 *
 * It behaves like the real providers where the sync depends on it: an idempotent key per event (a
 * second create with the same key returns the first event, updated), a new etag on every change,
 * If-Match refused after a change made "outside" (`editOutside`), deleted events not found
 * (`deleteOutside`), and invitations recorded (`invitations`) instead of sent. Tests drive it
 * through `failNext` (the next call of an account fails with a reason code).
 */
import type { CrmCalendarProvider } from "@dream/contracts";
import {
  CalendarProviderError,
  type CalendarChoice,
  type CalendarErrorCode,
  type CalendarProviderAdapter,
  type EventBody,
  type ProviderEvent,
  type TokenSet,
} from "./types.js";

export interface FakeEvent {
  id: string;
  key: string;
  calendarId: string;
  etag: string;
  body: EventBody;
  /** Attendee addresses written (only with invitations). */
  attendees: string[];
  cancelled: boolean;
  /** Deleted outside the CRM: not found any more. */
  gone: boolean;
}

export class FakeCalendarServer {
  private readonly accounts = new Map<string, string[]>();
  private readonly codes = new Map<string, string>();
  private readonly events = new Map<string, FakeEvent[]>();
  private readonly failures = new Map<string, CalendarErrorCode[]>();
  private counter = 0;
  /** Grants revoked through `revoke` (refresh tokens). */
  readonly revoked: string[] = [];
  /** Every provider-side create (tests count them: a retry must not make a second event). */
  readonly creates: { address: string; key: string; deduplicated: boolean }[] = [];
  /** Invitations the provider would have sent: address of the account, attendee, event. */
  readonly invitations: { account: string; attendee: string; eventId: string; kind: string }[] = [];

  nextAccount(provider: CrmCalendarProvider, address: string): void {
    const list = this.accounts.get(provider) ?? [];
    list.push(address.toLowerCase());
    this.accounts.set(provider, list);
  }

  issueCode(provider: CrmCalendarProvider): string {
    const queued = this.accounts.get(provider);
    const address =
      queued?.shift() ?? `fake.${provider.toLowerCase()}.${++this.counter}@calendar.test`;
    const code = `fake-cal-code-${provider.toLowerCase()}-${++this.counter}`;
    this.codes.set(code, address);
    return code;
  }

  addressOfCode(code: string): string | undefined {
    const address = this.codes.get(code);
    this.codes.delete(code);
    return address;
  }

  calendarsOf(address: string): CalendarChoice[] {
    return [
      { id: address, name: address, primary: true, canWrite: true },
      { id: `team-${address}`, name: "Team", primary: false, canWrite: true },
      { id: `holidays-${address}`, name: "Holidays", primary: false, canWrite: false },
    ];
  }

  /** The events of an account (every calendar), as stored. */
  list(address: string): FakeEvent[] {
    return this.events.get(address.toLowerCase()) ?? [];
  }

  /** The live (not cancelled, not deleted) events of an account. */
  live(address: string): FakeEvent[] {
    return this.list(address).filter((e) => !e.cancelled && !e.gone);
  }

  private bump(e: FakeEvent): void {
    e.etag = `"etag-${++this.counter}"`;
  }

  /** Someone changes the event in the calendar app (new etag). */
  editOutside(address: string, eventId: string, title: string): void {
    const e = this.list(address).find((x) => x.id === eventId);
    if (!e) throw new Error("fake: no such event");
    e.body = { ...e.body, title };
    this.bump(e);
  }

  /** Someone deletes the event in the calendar app. */
  deleteOutside(address: string, eventId: string): void {
    const e = this.list(address).find((x) => x.id === eventId);
    if (!e) throw new Error("fake: no such event");
    e.gone = true;
  }

  /** The next provider call for this account fails with `code`. */
  failNext(address: string, code: CalendarErrorCode): void {
    const list = this.failures.get(address.toLowerCase()) ?? [];
    list.push(code);
    this.failures.set(address.toLowerCase(), list);
  }

  takeFailure(address: string): void {
    const code = this.failures.get(address)?.shift();
    if (code) throw new CalendarProviderError(code, null);
  }

  store(address: string, e: FakeEvent): void {
    const list = this.events.get(address) ?? [];
    list.push(e);
    this.events.set(address, list);
  }

  newId(): string {
    return `fakeevt${++this.counter}`;
  }

  newEtag(): string {
    return `"etag-${++this.counter}"`;
  }
}

const addressOfToken = (token: string): string => {
  const m = /^fake-cal-(?:access|refresh):(.+)$/.exec(token);
  if (!m?.[1]) throw new CalendarProviderError("token_revoked", 401);
  return m[1];
};

const view = (e: FakeEvent): ProviderEvent => ({
  id: e.id,
  etag: e.etag,
  url: `https://calendar.test/event/${e.id}`,
  cancelled: e.cancelled,
});

export class FakeCalendarAdapter implements CalendarProviderAdapter {
  constructor(
    readonly provider: CrmCalendarProvider,
    private readonly server: FakeCalendarServer,
  ) {}

  authorizeUrl(input: { state: string; codeChallenge: string; redirectUri: string }): string {
    const q = new URLSearchParams({
      state: input.state,
      code: this.server.issueCode(this.provider),
    });
    return `${input.redirectUri}?${q.toString()}`;
  }

  async exchangeCode(input: { code: string }): Promise<TokenSet> {
    if (input.code.includes("denied")) throw new CalendarProviderError("consent_denied");
    const address = this.server.addressOfCode(input.code);
    if (!address) throw new CalendarProviderError("invalid_grant", 400);
    return {
      accessToken: `fake-cal-access:${address}`,
      refreshToken: `fake-cal-refresh:${address}`,
      expiresAt: Date.now() + 3_600_000,
    };
  }

  async refresh(refreshToken: string): Promise<TokenSet> {
    const address = addressOfToken(refreshToken);
    if (this.server.revoked.includes(refreshToken)) {
      throw new CalendarProviderError("invalid_grant", 400);
    }
    return {
      accessToken: `fake-cal-access:${address}`,
      refreshToken,
      expiresAt: Date.now() + 3_600_000,
    };
  }

  async account(accessToken: string): Promise<string> {
    return addressOfToken(accessToken);
  }

  async calendars(accessToken: string): Promise<CalendarChoice[]> {
    const address = addressOfToken(accessToken);
    this.server.takeFailure(address);
    return this.server.calendarsOf(address);
  }

  private writable(address: string, calendarId: string): void {
    const cal = this.server.calendarsOf(address).find((c) => c.id === calendarId);
    if (!cal) throw new CalendarProviderError("not_found", 404);
    if (!cal.canWrite) throw new CalendarProviderError("permission_denied", 403);
  }

  private invite(address: string, e: FakeEvent, kind: string): void {
    for (const attendee of e.attendees) {
      this.server.invitations.push({ account: address, attendee, eventId: e.id, kind });
    }
  }

  async createEvent(
    accessToken: string,
    calendarId: string,
    input: { key: string; body: EventBody; invite: boolean },
  ): Promise<ProviderEvent> {
    const address = addressOfToken(accessToken);
    this.server.takeFailure(address);
    this.writable(address, calendarId);
    const existing = this.server
      .list(address)
      .find((e) => e.key === input.key && e.calendarId === calendarId);
    const attendees = input.invite ? input.body.attendees.map((a) => a.email) : [];
    if (existing) {
      this.server.creates.push({ address, key: input.key, deduplicated: true });
      existing.body = input.body;
      existing.attendees = attendees;
      existing.cancelled = false;
      existing.gone = false;
      existing.etag = this.server.newEtag();
      return view(existing);
    }
    const e: FakeEvent = {
      id: this.server.newId(),
      key: input.key,
      calendarId,
      etag: this.server.newEtag(),
      body: input.body,
      attendees,
      cancelled: false,
      gone: false,
    };
    this.server.store(address, e);
    this.server.creates.push({ address, key: input.key, deduplicated: false });
    if (input.invite) this.invite(address, e, "invite");
    return view(e);
  }

  async getEvent(
    accessToken: string,
    _calendarId: string,
    eventId: string,
  ): Promise<ProviderEvent | null> {
    const address = addressOfToken(accessToken);
    this.server.takeFailure(address);
    const e = this.server.list(address).find((x) => x.id === eventId);
    return e && !e.gone && !e.cancelled ? view(e) : null;
  }

  async updateEvent(
    accessToken: string,
    _calendarId: string,
    eventId: string,
    input: { body: EventBody; ifMatch: string | null; invite: boolean },
  ): Promise<ProviderEvent> {
    const address = addressOfToken(accessToken);
    this.server.takeFailure(address);
    const e = this.server.list(address).find((x) => x.id === eventId);
    if (!e || e.gone || e.cancelled) throw new CalendarProviderError("not_found", 404);
    if (input.ifMatch !== null && input.ifMatch !== e.etag) {
      throw new CalendarProviderError("precondition_failed", 412);
    }
    e.body = input.body;
    e.attendees = input.invite ? input.body.attendees.map((a) => a.email) : [];
    e.etag = this.server.newEtag();
    if (input.invite) this.invite(address, e, "update");
    return view(e);
  }

  async cancelEvent(
    accessToken: string,
    _calendarId: string,
    eventId: string,
    input: { notify: boolean },
  ): Promise<void> {
    const address = addressOfToken(accessToken);
    this.server.takeFailure(address);
    const e = this.server.list(address).find((x) => x.id === eventId);
    if (!e || e.gone) return;
    e.cancelled = true;
    e.etag = this.server.newEtag();
    if (input.notify) this.invite(address, e, "cancel");
  }

  async revoke(token: string): Promise<boolean> {
    this.server.revoked.push(token);
    return true;
  }
}
