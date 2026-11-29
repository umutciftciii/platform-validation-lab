/**
 * CRM R2 (ADR-032 D17): Microsoft Outlook calendars (Microsoft 365, Exchange Online) through
 * Microsoft Graph v1.0. Scopes `offline_access User.Read Calendars.ReadWrite`; consent at
 * login.microsoftonline.com/<tenant> with PKCE.
 *
 * - Idempotent create: `transactionId` is the mapping's key (Graph drops a repeated POST with the
 *   same transactionId) and a private single-value extended property carries it too, so a retry
 *   that Graph refuses as a duplicate (409) finds the first event by that property and updates it.
 * - Update: PATCH with If-Match (the @odata.etag last written); 412 = changed in the calendar.
 * - Invitations: Graph invites every attendee of an event it saves, so attendees are written only
 *   when the CRM invites; otherwise the list is empty (nobody is invited or told). Cancelling an
 *   event whose attendees were invited uses `cancel` (they are told); otherwise it is deleted.
 * - Times: Graph takes a wall-clock time and a zone; the CRM sends the instant in UTC (no daylight
 *   saving ambiguity) and asks for UTC answers (`Prefer: outlook.timezone="UTC"`).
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

export const MICROSOFT_CALENDAR_SCOPES = ["offline_access", "User.Read", "Calendars.ReadWrite"];
const GRAPH = "https://graph.microsoft.com/v1.0";
/** The private extended property of the CRM mapping key (a fixed GUID of this integration). */
export const GRAPH_LINK_PROPERTY =
  "String {6f1c2a52-3c7e-4f0b-9a35-5d2b8e0c7a11} Name dpCrmLinkKey";
const PREFER = { prefer: 'outlook.timezone="UTC"' };
const enc = encodeURIComponent;

/** A Date as Graph's dateTimeTimeZone in UTC: "2026-03-29T00:30:00.0000000". */
export function graphUtc(d: Date): { dateTime: string; timeZone: "UTC" } {
  const iso = d.toISOString(); // 2026-03-29T00:30:00.000Z
  return { dateTime: `${iso.slice(0, 23)}0000`, timeZone: "UTC" };
}

export function graphEventResource(
  body: EventBody,
  invite: boolean,
  key: string,
): Record<string, unknown> {
  return {
    subject: body.title,
    body: { contentType: "text", content: body.description },
    start: graphUtc(body.startsAt),
    end: graphUtc(body.endsAt),
    location: body.location ? { displayName: body.location } : { displayName: "" },
    attendees: invite
      ? body.attendees.map((a) => ({
          emailAddress: { address: a.email, ...(a.name ? { name: a.name } : {}) },
          type: "required",
        }))
      : [],
    isReminderOn: body.reminderMinutes !== null,
    ...(body.reminderMinutes !== null ? { reminderMinutesBeforeStart: body.reminderMinutes } : {}),
    responseRequested: invite,
    singleValueExtendedProperties: [{ id: GRAPH_LINK_PROPERTY, value: key }],
  };
}

export function graphEvent(raw: unknown): ProviderEvent {
  const e = (raw ?? {}) as Record<string, unknown>;
  const id = asString(e["id"]);
  const etag = asString(e["@odata.etag"]) ?? asString(e["changeKey"]);
  if (!id || !etag) throw new CalendarProviderError("bad_response");
  return { id, etag, url: asString(e["webLink"]), cancelled: e["isCancelled"] === true };
}

export class MicrosoftCalendarAdapter implements CalendarProviderAdapter {
  readonly provider = "MICROSOFT" as const;
  private readonly authority: string;

  constructor(
    private readonly client: OAuthClient & { tenant: string },
    private readonly fetchImpl: FetchLike = fetch,
  ) {
    this.authority = `https://login.microsoftonline.com/${enc(client.tenant)}/oauth2/v2.0`;
  }

  authorizeUrl(input: { state: string; codeChallenge: string; redirectUri: string }): string {
    const q = new URLSearchParams({
      client_id: this.client.clientId,
      redirect_uri: input.redirectUri,
      response_type: "code",
      response_mode: "query",
      scope: MICROSOFT_CALENDAR_SCOPES.join(" "),
      prompt: "select_account",
      state: input.state,
      code_challenge: input.codeChallenge,
      code_challenge_method: "S256",
    });
    return `${this.authority}/authorize?${q.toString()}`;
  }

  private token(form: Record<string, string>, signal: AbortSignal) {
    return postTokenForm(
      this.fetchImpl,
      `${this.authority}/token`,
      {
        client_id: this.client.clientId,
        client_secret: this.client.clientSecret,
        scope: MICROSOFT_CALENDAR_SCOPES.join(" "),
        ...form,
      },
      signal,
    );
  }

  async exchangeCode(
    input: { code: string; codeVerifier: string; redirectUri: string },
    opts: CallOptions,
  ): Promise<TokenSet> {
    const body = await this.token(
      {
        grant_type: "authorization_code",
        code: input.code,
        code_verifier: input.codeVerifier,
        redirect_uri: input.redirectUri,
      },
      opts.signal,
    );
    const granted = String((body as Record<string, unknown> | null)?.["scope"] ?? "")
      .toLowerCase()
      .split(/\s+/);
    if (!granted.some((s) => s.endsWith("calendars.readwrite"))) {
      throw new CalendarProviderError("permission_denied");
    }
    return calendarTokenSet(body, null);
  }

  async refresh(refreshToken: string, opts: CallOptions): Promise<TokenSet> {
    const body = await this.token(
      { grant_type: "refresh_token", refresh_token: refreshToken },
      opts.signal,
    );
    return calendarTokenSet(body, refreshToken);
  }

  async account(accessToken: string, opts: CallOptions): Promise<string> {
    const { body } = await callJson(
      this.fetchImpl,
      { method: "GET", url: `${GRAPH}/me?$select=mail,userPrincipalName`, accessToken },
      opts.signal,
    );
    const o = (body ?? {}) as Record<string, unknown>;
    const address = asString(o["mail"]) ?? asString(o["userPrincipalName"]);
    if (!address || !/^[^@\s]+@[^@\s]+$/.test(address)) {
      throw new CalendarProviderError("bad_response");
    }
    return address.toLowerCase();
  }

  async calendars(accessToken: string, opts: CallOptions): Promise<CalendarChoice[]> {
    const out: CalendarChoice[] = [];
    let url: string | null =
      `${GRAPH}/me/calendars?$select=id,name,canEdit,isDefaultCalendar&$top=100`;
    for (let i = 0; i < 5 && url; i++) {
      const res: { body: unknown } = await callJson(
        this.fetchImpl,
        { method: "GET", url, accessToken },
        opts.signal,
      );
      const o = (res.body ?? {}) as { value?: unknown[]; "@odata.nextLink"?: unknown };
      for (const raw of o.value ?? []) {
        const c = (raw ?? {}) as Record<string, unknown>;
        const id = asString(c["id"]);
        if (!id || id.length > 1024) continue;
        out.push({
          id,
          name: asString(c["name"]) ?? id,
          primary: c["isDefaultCalendar"] === true,
          canWrite: c["canEdit"] === true,
        });
      }
      const next = asString(o["@odata.nextLink"]);
      url = next && next.startsWith(`${GRAPH}/`) ? next : null;
    }
    return out;
  }

  /** The CRM's event of a mapping key, found by its private property (after a 409). */
  private async findByKey(
    accessToken: string,
    calendarId: string,
    key: string,
    opts: CallOptions,
  ): Promise<ProviderEvent | null> {
    const filter = `singleValueExtendedProperties/Any(ep: ep/id eq '${GRAPH_LINK_PROPERTY}' and ep/value eq '${key.replace(/'/g, "''")}')`;
    const { body } = await callJson(
      this.fetchImpl,
      {
        method: "GET",
        url: `${GRAPH}/me/calendars/${enc(calendarId)}/events?$filter=${enc(filter)}&$top=2&$select=id,webLink,isCancelled`,
        accessToken,
        headers: PREFER,
      },
      opts.signal,
    );
    const first = ((body ?? {}) as { value?: unknown[] }).value?.[0];
    return first ? graphEvent(first) : null;
  }

  async createEvent(
    accessToken: string,
    calendarId: string,
    input: { key: string; body: EventBody; invite: boolean },
    opts: CallOptions,
  ): Promise<ProviderEvent> {
    const res = await callJson(
      this.fetchImpl,
      {
        method: "POST",
        url: `${GRAPH}/me/calendars/${enc(calendarId)}/events`,
        accessToken,
        headers: PREFER,
        body: {
          ...graphEventResource(input.body, input.invite, input.key),
          transactionId: input.key,
        },
        pass: [409],
      },
      opts.signal,
    );
    if (res.status !== 409) return graphEvent(res.body);
    const existing = await this.findByKey(accessToken, calendarId, input.key, opts);
    if (!existing) throw new CalendarProviderError("bad_response", 409);
    return this.updateEvent(
      accessToken,
      calendarId,
      existing.id,
      { body: input.body, ifMatch: null, invite: input.invite, key: input.key },
      opts,
    );
  }

  async getEvent(
    accessToken: string,
    _calendarId: string,
    eventId: string,
    opts: CallOptions,
  ): Promise<ProviderEvent | null> {
    try {
      const { body } = await callJson(
        this.fetchImpl,
        {
          method: "GET",
          url: `${GRAPH}/me/events/${enc(eventId)}?$select=id,webLink,isCancelled`,
          accessToken,
          headers: PREFER,
        },
        opts.signal,
      );
      const ev = graphEvent(body);
      return ev.cancelled ? null : ev;
    } catch (error) {
      if (error instanceof CalendarProviderError && error.code === "not_found") return null;
      throw error;
    }
  }

  async updateEvent(
    accessToken: string,
    _calendarId: string,
    eventId: string,
    input: { body: EventBody; ifMatch: string | null; invite: boolean; key: string },
    opts: CallOptions,
  ): Promise<ProviderEvent> {
    const { body } = await callJson(
      this.fetchImpl,
      {
        method: "PATCH",
        url: `${GRAPH}/me/events/${enc(eventId)}`,
        accessToken,
        headers: { ...PREFER, ...(input.ifMatch ? { "if-match": input.ifMatch } : {}) },
        body: graphEventResource(input.body, input.invite, input.key),
      },
      opts.signal,
    );
    return graphEvent(body);
  }

  async cancelEvent(
    accessToken: string,
    _calendarId: string,
    eventId: string,
    input: { notify: boolean },
    opts: CallOptions,
  ): Promise<void> {
    try {
      await callJson(
        this.fetchImpl,
        input.notify
          ? {
              method: "POST",
              url: `${GRAPH}/me/events/${enc(eventId)}/cancel`,
              accessToken,
              body: { comment: "" },
            }
          : { method: "DELETE", url: `${GRAPH}/me/events/${enc(eventId)}`, accessToken },
        opts.signal,
      );
    } catch (error) {
      if (error instanceof CalendarProviderError && error.code === "not_found") return;
      throw error;
    }
  }

  async revoke(): Promise<boolean> {
    // Graph has no token revocation for a single grant; the tokens are deleted on our side.
    return false;
  }
}
