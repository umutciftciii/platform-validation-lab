/**
 * CRM R2 (ADR-032 D17): Google Calendar through the Calendar API v3. Scopes: `calendar.events`
 * (the events the CRM writes) and `calendar.calendarlist.readonly` (the account's calendars and
 * its address: the primary calendar's id). Consent at accounts.google.com with PKCE,
 * `access_type=offline` and `prompt=consent` (a refresh token every time).
 *
 * - Idempotent create: the event id is the mapping's key (base32hex, chosen by the CRM). A second
 *   insert with the same id answers 409; the adapter then reads that event and updates it, so a
 *   retry after a lost answer never makes a second event (a cancelled one comes back).
 * - Update: PUT with If-Match (the etag last written); 412 = changed in the calendar.
 * - Invitations: `sendUpdates=all` only when the CRM invites (attendees are only written then);
 *   otherwise `sendUpdates=none` and no attendees.
 * - Times: absolute instants (RFC 3339 with Z) plus the display time zone; daylight saving does
 *   not move them.
 */
import type { OAuthClient } from "../../email/config.js";
import {
  CalendarProviderError,
  type CalendarChoice,
  type CalendarProviderAdapter,
  type CallOptions,
  type EventBody,
  type FetchLike,
  type ProviderEvent,
  type TokenSet,
} from "./types.js";
import { asString, calendarTokenSet, callJson, postTokenForm } from "./http.js";

export const GOOGLE_CALENDAR_SCOPES = [
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
] as const;
const AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN = "https://oauth2.googleapis.com/token";
const REVOKE = "https://oauth2.googleapis.com/revoke";
const API = "https://www.googleapis.com/calendar/v3";

/** Google event ids: 5–1024 characters of base32hex (a–v, 0–9). */
export const GOOGLE_EVENT_ID = /^[a-v0-9]{5,1024}$/;

const enc = encodeURIComponent;

/** The event resource the CRM writes (the fields it owns; PUT replaces the rest). */
export function googleEventResource(body: EventBody, invite: boolean): Record<string, unknown> {
  return {
    summary: body.title,
    description: body.description,
    ...(body.location ? { location: body.location } : {}),
    start: { dateTime: body.startsAt.toISOString(), timeZone: body.timeZone },
    end: { dateTime: body.endsAt.toISOString(), timeZone: body.timeZone },
    status: "confirmed",
    attendees: invite
      ? body.attendees.map((a) => ({ email: a.email, ...(a.name ? { displayName: a.name } : {}) }))
      : [],
    reminders:
      body.reminderMinutes === null
        ? { useDefault: true }
        : { useDefault: false, overrides: [{ method: "popup", minutes: body.reminderMinutes }] },
    extendedProperties: { private: { dpCrmMeetingId: body.meetingId, dpCrmLinkId: body.linkId } },
    guestsCanModify: false,
  };
}

export function googleEvent(raw: unknown): ProviderEvent {
  const e = (raw ?? {}) as Record<string, unknown>;
  const id = asString(e["id"]);
  const etag = asString(e["etag"]);
  if (!id || !etag) throw new CalendarProviderError("bad_response");
  return {
    id,
    etag,
    url: asString(e["htmlLink"]),
    cancelled: e["status"] === "cancelled",
  };
}

export class GoogleCalendarAdapter implements CalendarProviderAdapter {
  readonly provider = "GOOGLE" as const;

  constructor(
    private readonly client: OAuthClient,
    private readonly fetchImpl: FetchLike = fetch,
  ) {}

  authorizeUrl(input: { state: string; codeChallenge: string; redirectUri: string }): string {
    const q = new URLSearchParams({
      client_id: this.client.clientId,
      redirect_uri: input.redirectUri,
      response_type: "code",
      scope: GOOGLE_CALENDAR_SCOPES.join(" "),
      access_type: "offline",
      prompt: "consent",
      include_granted_scopes: "false",
      state: input.state,
      code_challenge: input.codeChallenge,
      code_challenge_method: "S256",
    });
    return `${AUTH}?${q.toString()}`;
  }

  async exchangeCode(
    input: { code: string; codeVerifier: string; redirectUri: string },
    opts: CallOptions,
  ): Promise<TokenSet> {
    const body = await postTokenForm(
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
    // Google lets the user untick a scope on the consent page: without both, nothing works.
    const granted = String((body as Record<string, unknown> | null)?.["scope"] ?? "").split(/\s+/);
    if (!GOOGLE_CALENDAR_SCOPES.every((s) => granted.includes(s))) {
      throw new CalendarProviderError("permission_denied");
    }
    return calendarTokenSet(body, null);
  }

  async refresh(refreshToken: string, opts: CallOptions): Promise<TokenSet> {
    const body = await postTokenForm(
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
    return calendarTokenSet(body, refreshToken);
  }

  async account(accessToken: string, opts: CallOptions): Promise<string> {
    const { body } = await callJson(
      this.fetchImpl,
      { method: "GET", url: `${API}/users/me/calendarList/primary`, accessToken },
      opts.signal,
    );
    const id = asString((body as Record<string, unknown> | null)?.["id"]);
    if (!id || !/^[^@\s]+@[^@\s]+$/.test(id)) throw new CalendarProviderError("bad_response");
    return id.toLowerCase();
  }

  async calendars(accessToken: string, opts: CallOptions): Promise<CalendarChoice[]> {
    const out: CalendarChoice[] = [];
    let page: string | null = null;
    for (let i = 0; i < 5; i++) {
      const q = new URLSearchParams({ maxResults: "250", showHidden: "false" });
      if (page) q.set("pageToken", page);
      const { body } = await callJson(
        this.fetchImpl,
        { method: "GET", url: `${API}/users/me/calendarList?${q.toString()}`, accessToken },
        opts.signal,
      );
      const o = (body ?? {}) as { items?: unknown[]; nextPageToken?: unknown };
      for (const raw of o.items ?? []) {
        const c = (raw ?? {}) as Record<string, unknown>;
        const id = asString(c["id"]);
        if (!id || id.length > 1024 || c["deleted"] === true) continue;
        const role = String(c["accessRole"] ?? "");
        out.push({
          id,
          name: asString(c["summaryOverride"]) ?? asString(c["summary"]) ?? id,
          primary: c["primary"] === true,
          canWrite: role === "owner" || role === "writer",
        });
      }
      page = asString(o.nextPageToken);
      if (!page) break;
    }
    return out;
  }

  private eventUrl(calendarId: string, eventId: string, query = ""): string {
    return `${API}/calendars/${enc(calendarId)}/events/${enc(eventId)}${query}`;
  }

  async createEvent(
    accessToken: string,
    calendarId: string,
    input: { key: string; body: EventBody; invite: boolean },
    opts: CallOptions,
  ): Promise<ProviderEvent> {
    if (!GOOGLE_EVENT_ID.test(input.key)) throw new CalendarProviderError("bad_response");
    const send = input.invite ? "all" : "none";
    const res = await callJson(
      this.fetchImpl,
      {
        method: "POST",
        url: `${API}/calendars/${enc(calendarId)}/events?sendUpdates=${send}`,
        accessToken,
        body: { id: input.key, ...googleEventResource(input.body, input.invite) },
        pass: [409],
      },
      opts.signal,
    );
    if (res.status !== 409) return googleEvent(res.body);
    // The id exists already: a retry after a lost answer, or an event cancelled since. The CRM's
    // own event (same id) is brought in line instead of making a second one.
    const existing = await this.getEvent(accessToken, calendarId, input.key, opts, true);
    if (!existing) throw new CalendarProviderError("bad_response", 409);
    return this.updateEvent(
      accessToken,
      calendarId,
      input.key,
      { body: input.body, ifMatch: null, invite: input.invite, key: input.key },
      opts,
    );
  }

  async getEvent(
    accessToken: string,
    calendarId: string,
    eventId: string,
    opts: CallOptions,
    includeCancelled = false,
  ): Promise<ProviderEvent | null> {
    try {
      const { body } = await callJson(
        this.fetchImpl,
        { method: "GET", url: this.eventUrl(calendarId, eventId), accessToken },
        opts.signal,
      );
      const ev = googleEvent(body);
      return ev.cancelled && !includeCancelled ? null : ev;
    } catch (error) {
      if (error instanceof CalendarProviderError && error.code === "not_found") return null;
      throw error;
    }
  }

  async updateEvent(
    accessToken: string,
    calendarId: string,
    eventId: string,
    input: { body: EventBody; ifMatch: string | null; invite: boolean; key: string },
    opts: CallOptions,
  ): Promise<ProviderEvent> {
    const send = input.invite ? "all" : "none";
    const { body } = await callJson(
      this.fetchImpl,
      {
        method: "PUT",
        url: this.eventUrl(calendarId, eventId, `?sendUpdates=${send}`),
        accessToken,
        body: googleEventResource(input.body, input.invite),
        ...(input.ifMatch ? { headers: { "if-match": input.ifMatch } } : {}),
      },
      opts.signal,
    );
    return googleEvent(body);
  }

  async cancelEvent(
    accessToken: string,
    calendarId: string,
    eventId: string,
    input: { notify: boolean },
    opts: CallOptions,
  ): Promise<void> {
    try {
      await callJson(
        this.fetchImpl,
        {
          method: "DELETE",
          url: this.eventUrl(calendarId, eventId, `?sendUpdates=${input.notify ? "all" : "none"}`),
          accessToken,
        },
        opts.signal,
      );
    } catch (error) {
      if (error instanceof CalendarProviderError && error.code === "not_found") return;
      throw error;
    }
  }

  async revoke(token: string, opts: CallOptions): Promise<boolean> {
    try {
      await postTokenForm(this.fetchImpl, REVOKE, { token }, opts.signal);
      return true;
    } catch {
      return false;
    }
  }
}
