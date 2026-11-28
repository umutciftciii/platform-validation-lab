/**
 * CRM R2 (DP-352, ADR-032 D17): the parts of the calendar integration that need no database — the
 * environment, the event the calendar gets (times across daylight-saving changes, invitations
 * only when switched on), the idempotent key, the token encryption, and the Google Calendar and
 * Microsoft Graph adapters against recorded answers (a fake `fetch`; no network, no real account).
 * Consent, connection, the queue, repeated sync, conflicts, deletions outside, lost grants, the
 * module switch, access and site isolation run against the database in leads.int.test.ts
 * ("CRM R2 calendar integration").
 */
import { describe, expect, it } from "vitest";
import { CrmCalendarLinkActionInputSchema, CrmCalendarSettingsInputSchema } from "@dream/contracts";
import { parseKeyring } from "../../../src/iam/auth/secret-box.js";
import {
  CalendarConfigError,
  calendarProviderConfigured,
  connectionTokenAad,
  loadCalendarConfig,
} from "../../../src/crm/calendar/config.js";
import {
  buildEventBody,
  eventKey,
  parseClaimedMeeting,
  type ClaimedMeeting,
} from "../../../src/crm/calendar/event.js";
import { openCalendarTokens, sealCalendarTokens } from "../../../src/crm/calendar/tokens.js";
import {
  GOOGLE_CALENDAR_SCOPES,
  GOOGLE_EVENT_ID,
  GoogleCalendarAdapter,
  googleEventResource,
} from "../../../src/crm/calendar/providers/google.js";
import {
  GRAPH_LINK_PROPERTY,
  MicrosoftCalendarAdapter,
  graphEventResource,
  graphUtc,
} from "../../../src/crm/calendar/providers/microsoft.js";
import {
  FakeCalendarAdapter,
  FakeCalendarServer,
} from "../../../src/crm/calendar/providers/fake.js";
import { createCalendarAdapters } from "../../../src/crm/calendar/providers/registry.js";
import { calendarNeedsReauth } from "../../../src/crm/calendar/providers/types.js";

const KEY_A = Buffer.alloc(32, 11).toString("base64url");
const KEY_B = Buffer.alloc(32, 13).toString("base64url");
const ADMIN = "https://admin.example.test";
/** Not a credential: a placeholder made at run time (no literal for secret scanners). */
const FAKE_SECRET = "y".repeat(16);
const signal = new AbortController().signal;
const LINK = "0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
const MEETING = "0193a1b2-c3d4-7e5f-8a9b-aaaaaaaaaaaa";

const env = (v: Record<string, string>) => ({ ...v }) as NodeJS.ProcessEnv;

function recorded(
  routes: [RegExp, (url: string, init: RequestInit) => { status?: number; body?: unknown }][],
) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const route = routes.find(([re]) => re.test(`${init.method ?? "GET"} ${url}`));
    if (!route) return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    const r = route[1](url, init);
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), {
      status: r.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  };
  return { calls, fetchImpl };
}

const meeting = (over: Partial<ClaimedMeeting> = {}): ClaimedMeeting => ({
  id: MEETING,
  version: 3,
  status: "PLANNED",
  title: "Plant visit",
  description: "Tour of the blending plant",
  startsAt: "2026-12-02T09:00:00.000Z",
  endsAt: "2026-12-02T10:30:00.000Z",
  location: "Rotterdam, Waalhaven",
  onlineUrl: null,
  reminderMinutes: 30,
  company: "Harbour Oils",
  people: [
    { name: "Pia Jansen", email: "pia@harbour.example" },
    { name: null, email: "anon@harbour.example" },
  ],
  ...over,
});

describe("CRM R2 environment", () => {
  it("is off by default and needs nothing then; invitations off", () => {
    const c = loadCalendarConfig(env({}), ADMIN);
    expect(c).toMatchObject({
      transport: "off",
      keyring: null,
      invitesAllowed: false,
      timeZone: "Europe/Amsterdam",
      syncIntervalSeconds: 60,
    });
    expect(c.redirectUri).toBe(`${ADMIN}/crm/calendar/callback`);
    expect(calendarProviderConfigured(c, "GOOGLE")).toBe(false);
  });

  it("needs its own keyring, distinct from IAM, AI and e-mail keys", () => {
    expect(() => loadCalendarConfig(env({ DP_CALENDAR_TRANSPORT: "fake" }), ADMIN)).toThrow(
      /DP_CALENDAR_ENC_KEYS/,
    );
    for (const other of ["IAM_MFA_ENC_KEYS", "DP_AI_ENC_KEYS", "DP_EMAIL_ENC_KEYS"]) {
      expect(() =>
        loadCalendarConfig(
          env({
            DP_CALENDAR_TRANSPORT: "fake",
            DP_CALENDAR_ENC_KEYS: `1:${KEY_A}`,
            [other]: `1:${KEY_A}`,
          }),
          ADMIN,
        ),
      ).toThrow(/must differ/);
    }
    const fake = loadCalendarConfig(
      env({ DP_CALENDAR_TRANSPORT: "fake", DP_CALENDAR_ENC_KEYS: `1:${KEY_A}` }),
      ADMIN,
    );
    expect(calendarProviderConfigured(fake, "GOOGLE")).toBe(true);
    expect(calendarProviderConfigured(fake, "MICROSOFT")).toBe(true);
  });

  it("live: a provider without its OAuth client is not configured (no fake success)", () => {
    const c = loadCalendarConfig(
      env({
        DP_CALENDAR_TRANSPORT: "live",
        DP_CALENDAR_ENC_KEYS: `1:${KEY_A}`,
        DP_CALENDAR_GOOGLE_CLIENT_ID: "gid-12345678",
        DP_CALENDAR_GOOGLE_CLIENT_SECRET: FAKE_SECRET,
      }),
      ADMIN,
    );
    expect(calendarProviderConfigured(c, "GOOGLE")).toBe(true);
    expect(calendarProviderConfigured(c, "MICROSOFT")).toBe(false);
    expect(createCalendarAdapters(c).get("MICROSOFT")).toBeNull();
    expect(() =>
      loadCalendarConfig(
        env({
          DP_CALENDAR_TRANSPORT: "live",
          DP_CALENDAR_ENC_KEYS: `1:${KEY_A}`,
          DP_CALENDAR_MICROSOFT_CLIENT_ID: "mid-12345678",
        }),
        ADMIN,
      ),
    ).toThrow(/set together/);
  });

  it("validates the switches, intervals and the time zone", () => {
    const base = { DP_CALENDAR_TRANSPORT: "fake", DP_CALENDAR_ENC_KEYS: `1:${KEY_A}` };
    expect(() => loadCalendarConfig(env({ DP_CALENDAR_TRANSPORT: "smtp" }), ADMIN)).toThrow(
      CalendarConfigError,
    );
    expect(() => loadCalendarConfig(env({ ...base, DP_CALENDAR_INVITES: "yes" }), ADMIN)).toThrow(
      /DP_CALENDAR_INVITES/,
    );
    expect(() =>
      loadCalendarConfig(env({ ...base, DP_CALENDAR_SYNC_INTERVAL_SECONDS: "5" }), ADMIN),
    ).toThrow(/DP_CALENDAR_SYNC_INTERVAL_SECONDS/);
    expect(() =>
      loadCalendarConfig(env({ ...base, DP_CALENDAR_TIME_ZONE: "Mars/Olympus" }), ADMIN),
    ).toThrow(/DP_CALENDAR_TIME_ZONE/);
    expect(
      loadCalendarConfig(env({ ...base, DP_CALENDAR_SYNC_INTERVAL_SECONDS: "0" }), ADMIN)
        .syncIntervalSeconds,
    ).toBe(0);
    expect(
      loadCalendarConfig(env({ ...base, DP_CALENDAR_INVITES: "on" }), ADMIN).invitesAllowed,
    ).toBe(true);
  });
});

describe("CRM R2 tokens at rest", () => {
  const conn = {
    siteId: "s1",
    provider: "GOOGLE" as const,
    address: "a@b.test",
    ownerUserId: "u1",
  };
  it("are encrypted, bound to their connection and readable after a key rotation", () => {
    const one = loadCalendarConfig(
      env({ DP_CALENDAR_TRANSPORT: "fake", DP_CALENDAR_ENC_KEYS: `1:${KEY_A}` }),
      ADMIN,
    );
    const sealed = sealCalendarTokens(one, conn, {
      accessToken: "AT",
      refreshToken: "RT",
      expiresAt: 1,
    });
    expect(sealed).not.toContain("RT");
    expect(openCalendarTokens(one, conn, sealed).refreshToken).toBe("RT");
    expect(() => openCalendarTokens(one, { ...conn, ownerUserId: "u2" }, sealed)).toThrow();
    const rotated = { ...one, keyring: parseKeyring(`2:${KEY_B},1:${KEY_A}`, "K") };
    expect(openCalendarTokens(rotated, conn, sealed).accessToken).toBe("AT");
    expect(connectionTokenAad(conn)).toBe("calendar-connection|s1|GOOGLE|a@b.test|u1");
  });
});

describe("CRM R2 the event a calendar gets", () => {
  it("names the company and the people, keeps addresses out unless invitations are on", () => {
    const body = buildEventBody(meeting(), {
      linkId: LINK,
      timeZone: "Europe/Amsterdam",
      invite: false,
    });
    expect(body).toMatchObject({
      title: "Plant visit",
      location: "Rotterdam, Waalhaven",
      reminderMinutes: 30,
      attendees: [],
      meetingId: MEETING,
      linkId: LINK,
    });
    expect(body.description).toContain("Tour of the blending plant");
    expect(body.description).toContain("Company: Harbour Oils");
    expect(body.description).toContain("Participants: Pia Jansen");
    expect(body.description).toMatch(/Dream Petroleum CRM/);
    expect(body.description).not.toMatch(/@/);
    const invited = buildEventBody(meeting(), { linkId: LINK, timeZone: "UTC", invite: true });
    expect(invited.attendees).toEqual([
      { email: "pia@harbour.example", name: "Pia Jansen" },
      { email: "anon@harbour.example", name: null },
    ]);
  });

  it("uses the online link as the place when there is none, drops bad addresses and twins", () => {
    const body = buildEventBody(
      meeting({
        location: null,
        onlineUrl: "https://meet.example/abc",
        people: [
          { name: "A", email: "x@y.example" },
          { name: "B", email: "X@Y.example" },
          { name: "C", email: "not-an-address" },
        ],
      }),
      { linkId: LINK, timeZone: "UTC", invite: true },
    );
    expect(body.location).toBe("https://meet.example/abc");
    expect(body.description).toContain("Online meeting: https://meet.example/abc");
    expect(body.attendees).toEqual([{ email: "x@y.example", name: "A" }]);
  });

  it("keeps the real instants and length across daylight-saving changes (Europe/Amsterdam)", () => {
    // 2026-03-29 02:00 CET → 03:00 CEST: 01:30 → 03:30 local is one hour, not two.
    const spring = buildEventBody(
      meeting({ startsAt: "2026-03-29T00:30:00.000Z", endsAt: "2026-03-29T01:30:00.000Z" }),
      { linkId: LINK, timeZone: "Europe/Amsterdam", invite: false },
    );
    expect(spring.endsAt.getTime() - spring.startsAt.getTime()).toBe(3_600_000);
    const g = googleEventResource(spring, false) as {
      start: { dateTime: string; timeZone: string };
      end: { dateTime: string };
    };
    expect(g.start).toEqual({ dateTime: "2026-03-29T00:30:00.000Z", timeZone: "Europe/Amsterdam" });
    expect(g.end.dateTime).toBe("2026-03-29T01:30:00.000Z");
    const m = graphEventResource(spring, false, "k") as {
      start: { dateTime: string; timeZone: string };
      end: { dateTime: string; timeZone: string };
    };
    expect(m.start).toEqual({ dateTime: "2026-03-29T00:30:00.0000000", timeZone: "UTC" });
    expect(m.end).toEqual({ dateTime: "2026-03-29T01:30:00.0000000", timeZone: "UTC" });
    // 2026-10-25 03:00 CEST → 02:00 CET: the repeated local hour stays unambiguous in UTC.
    const autumn = buildEventBody(
      meeting({ startsAt: "2026-10-25T00:15:00.000Z", endsAt: "2026-10-25T01:15:00.000Z" }),
      { linkId: LINK, timeZone: "Europe/Amsterdam", invite: false },
    );
    expect(graphUtc(autumn.startsAt).dateTime).toBe("2026-10-25T00:15:00.0000000");
    expect(graphUtc(autumn.endsAt).dateTime).toBe("2026-10-25T01:15:00.0000000");
    const local = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/Amsterdam",
      hour: "2-digit",
      minute: "2-digit",
    });
    // Both instants read as 02:15 local (once CEST, once CET): only the instant tells them apart.
    expect(local.format(autumn.startsAt)).toBe("02:15");
    expect(local.format(autumn.endsAt)).toBe("02:15");
  });

  it("refuses a claim answer of an unexpected shape", () => {
    expect(() => parseClaimedMeeting({ ...meeting(), title: "" })).toThrow(/meeting/);
    expect(() => parseClaimedMeeting({ ...meeting(), startsAt: "soon" })).toThrow(/time/);
    expect(() => parseClaimedMeeting({ ...meeting(), status: "DRAFT" })).toThrow();
    expect(parseClaimedMeeting({ ...meeting(), reminderMinutes: null }).reminderMinutes).toBeNull();
  });

  it("derives one idempotent key per mapping and creation round (a valid Google event id)", () => {
    const k0 = eventKey(LINK, 0);
    expect(k0).toBe("dpcrm0193a1b2c3d47e5f8a9b0c1d2e3f4a5b");
    expect(eventKey(LINK.toUpperCase(), 0)).toBe(k0);
    expect(eventKey(LINK, 2)).toBe(`${k0}g2`);
    expect(GOOGLE_EVENT_ID.test(k0)).toBe(true);
    expect(GOOGLE_EVENT_ID.test(eventKey(LINK, 2))).toBe(true);
    expect(() => eventKey("nope", 0)).toThrow();
  });
});

describe("CRM R2 Google Calendar adapter", () => {
  const client = { clientId: "gid-12345678", clientSecret: FAKE_SECRET };
  const body = buildEventBody(meeting(), {
    linkId: LINK,
    timeZone: "Europe/Amsterdam",
    invite: false,
  });

  it("builds the consent URL with PKCE, offline access and the two calendar scopes only", () => {
    const url = new URL(
      new GoogleCalendarAdapter(client).authorizeUrl({
        state: "st",
        codeChallenge: "ch",
        redirectUri: `${ADMIN}/crm/calendar/callback`,
      }),
    );
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: "gid-12345678",
      state: "st",
      code_challenge: "ch",
      code_challenge_method: "S256",
      access_type: "offline",
      prompt: "consent",
      scope: GOOGLE_CALENDAR_SCOPES.join(" "),
      redirect_uri: `${ADMIN}/crm/calendar/callback`,
    });
  });

  it("exchanges the code, refuses a grant without both scopes, maps a refused refresh", async () => {
    const ok = recorded([
      [
        /POST .*oauth2\.googleapis\.com\/token/,
        () => ({
          body: {
            access_token: "AT",
            refresh_token: "RT",
            expires_in: 3599,
            scope: GOOGLE_CALENDAR_SCOPES.join(" "),
          },
        }),
      ],
    ]);
    const t = await new GoogleCalendarAdapter(client, ok.fetchImpl).exchangeCode(
      { code: "C", codeVerifier: "V", redirectUri: "R" },
      { signal },
    );
    expect(t).toMatchObject({ accessToken: "AT", refreshToken: "RT" });
    expect(new URLSearchParams(String(ok.calls[0]?.init.body)).get("code_verifier")).toBe("V");
    const narrow = recorded([
      [
        /token/,
        () => ({
          body: { access_token: "AT", refresh_token: "RT", scope: GOOGLE_CALENDAR_SCOPES[1] },
        }),
      ],
    ]);
    await expect(
      new GoogleCalendarAdapter(client, narrow.fetchImpl).exchangeCode(
        { code: "C", codeVerifier: "V", redirectUri: "R" },
        { signal },
      ),
    ).rejects.toMatchObject({ code: "permission_denied" });
    const bad = recorded([[/token/, () => ({ status: 400, body: { error: "invalid_grant" } })]]);
    await expect(
      new GoogleCalendarAdapter(client, bad.fetchImpl).refresh("RT", { signal }),
    ).rejects.toMatchObject({ code: "invalid_grant" });
    expect(calendarNeedsReauth("invalid_grant")).toBe(true);
    expect(calendarNeedsReauth("rate_limited")).toBe(false);
  });

  it("reads the account from the primary calendar and lists writable calendars", async () => {
    const r = recorded([
      [/calendarList\/primary/, () => ({ body: { id: "Sales@Dream.test", primary: true } })],
      [
        /calendarList\?/,
        () => ({
          body: {
            items: [
              { id: "sales@dream.test", summary: "Sales", primary: true, accessRole: "owner" },
              { id: "nl#holiday", summary: "Holidays", accessRole: "reader" },
              { id: "team", summary: "Team", summaryOverride: "Team (mine)", accessRole: "writer" },
            ],
          },
        }),
      ],
    ]);
    const a = new GoogleCalendarAdapter(client, r.fetchImpl);
    expect(await a.account("AT", { signal })).toBe("sales@dream.test");
    expect(await a.calendars("AT", { signal })).toEqual([
      { id: "sales@dream.test", name: "Sales", primary: true, canWrite: true },
      { id: "nl#holiday", name: "Holidays", primary: false, canWrite: false },
      { id: "team", name: "Team (mine)", primary: false, canWrite: true },
    ]);
    expect(
      r.calls.every((c) => new Headers(c.init.headers).get("authorization") === "Bearer AT"),
    ).toBe(true);
  });

  it("creates under the CRM's event id without notifying anyone; a repeated create updates the same event", async () => {
    const key = eventKey(LINK, 0);
    let posts = 0;
    const r = recorded([
      [
        /POST .*\/calendars\/sales%40dream\.test\/events\?sendUpdates=none$/,
        () => {
          posts++;
          return posts === 1
            ? { body: { id: key, etag: '"1"', htmlLink: "https://cal/x", status: "confirmed" } }
            : { status: 409, body: { error: { code: 409, errors: [{ reason: "duplicate" }] } } };
        },
      ],
      [/GET .*\/events\/dpcrm/, () => ({ body: { id: key, etag: '"1"', status: "cancelled" } })],
      [
        /PUT .*\/events\/dpcrm[0-9a-f]+\?sendUpdates=none$/,
        () => ({ body: { id: key, etag: '"2"', htmlLink: "https://cal/x", status: "confirmed" } }),
      ],
    ]);
    const a = new GoogleCalendarAdapter(client, r.fetchImpl);
    const first = await a.createEvent(
      "AT",
      "sales@dream.test",
      { key, body, invite: false },
      { signal },
    );
    expect(first).toEqual({ id: key, etag: '"1"', url: "https://cal/x", cancelled: false });
    const sent = JSON.parse(String(r.calls[0]?.init.body)) as Record<string, unknown>;
    expect(sent).toMatchObject({
      id: key,
      summary: "Plant visit",
      status: "confirmed",
      attendees: [],
      reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 30 }] },
      extendedProperties: { private: { dpCrmMeetingId: MEETING, dpCrmLinkId: LINK } },
    });
    // The retry after a lost answer: 409 → the same event is read and brought back in line.
    const again = await a.createEvent(
      "AT",
      "sales@dream.test",
      { key, body, invite: false },
      { signal },
    );
    expect(again.etag).toBe('"2"');
    expect(r.calls.map((c) => c.init.method)).toEqual(["POST", "POST", "GET", "PUT"]);
    const put = r.calls[3]!;
    expect(new Headers(put.init.headers).get("if-match")).toBeNull();
    expect(JSON.parse(String(put.init.body))).toMatchObject({ status: "confirmed" });
  });

  it("updates with If-Match; a change made in the calendar is precondition_failed; gone is not_found", async () => {
    const r = recorded([
      [
        /PUT .*\/events\/ev1\?/,
        (_u, init) =>
          new Headers(init.headers).get("if-match") === '"7"'
            ? { body: { id: "ev1", etag: '"8"', status: "confirmed" } }
            : { status: 412, body: { error: { code: 412 } } },
      ],
      [/PUT .*\/events\/ev2\?/, () => ({ status: 410, body: { error: { code: 410 } } })],
    ]);
    const a = new GoogleCalendarAdapter(client, r.fetchImpl);
    const key = eventKey(LINK, 0);
    await expect(
      a.updateEvent("AT", "c", "ev1", { body, ifMatch: '"7"', invite: false, key }, { signal }),
    ).resolves.toMatchObject({ etag: '"8"' });
    await expect(
      a.updateEvent("AT", "c", "ev1", { body, ifMatch: '"6"', invite: false, key }, { signal }),
    ).rejects.toMatchObject({ code: "precondition_failed" });
    await expect(
      a.updateEvent("AT", "c", "ev2", { body, ifMatch: null, invite: false, key }, { signal }),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("sends invitations only when asked; cancelling a gone event is done; reads back deleted as null", async () => {
    const invited = buildEventBody(meeting(), { linkId: LINK, timeZone: "UTC", invite: true });
    const r = recorded([
      [/POST .*sendUpdates=all$/, () => ({ body: { id: "dpcrmk1", etag: '"1"' } })],
      [/DELETE .*\/events\/ev9\?sendUpdates=none$/, () => ({ status: 410, body: {} })],
      [/DELETE .*\/events\/ev8\?sendUpdates=all$/, () => ({ status: 204 })],
      [/GET .*\/events\/ev7$/, () => ({ status: 404, body: { error: { code: 404 } } })],
      [/GET .*\/events\/ev6$/, () => ({ body: { id: "ev6", etag: '"3"', status: "cancelled" } })],
    ]);
    const a = new GoogleCalendarAdapter(client, r.fetchImpl);
    await a.createEvent("AT", "c", { key: "dpcrmk1", body: invited, invite: true }, { signal });
    expect(JSON.parse(String(r.calls[0]?.init.body)).attendees).toEqual([
      { email: "pia@harbour.example", displayName: "Pia Jansen" },
      { email: "anon@harbour.example" },
    ]);
    await expect(
      a.cancelEvent("AT", "c", "ev9", { notify: false }, { signal }),
    ).resolves.toBeUndefined();
    await expect(
      a.cancelEvent("AT", "c", "ev8", { notify: true }, { signal }),
    ).resolves.toBeUndefined();
    expect(await a.getEvent("AT", "c", "ev7", { signal })).toBeNull();
    expect(await a.getEvent("AT", "c", "ev6", { signal })).toBeNull();
  });

  it("maps provider failures to reason codes (never provider text)", async () => {
    const r = recorded([
      [/ev-401/, () => ({ status: 401, body: { error: { message: "Invalid Credentials" } } })],
      [
        /ev-403q/,
        () => ({ status: 403, body: { error: { errors: [{ reason: "rateLimitExceeded" }] } } }),
      ],
      [/ev-403/, () => ({ status: 403, body: { error: { errors: [{ reason: "forbidden" }] } } })],
      [/ev-503/, () => ({ status: 503, body: {} })],
    ]);
    const a = new GoogleCalendarAdapter(client, r.fetchImpl);
    for (const [id, code] of [
      ["ev-401", "token_revoked"],
      ["ev-403q", "rate_limited"],
      ["ev-403", "permission_denied"],
      ["ev-503", "provider_unavailable"],
    ] as const) {
      await expect(a.getEvent("AT", "c", id, { signal })).rejects.toMatchObject({ code });
    }
    const down = new GoogleCalendarAdapter(client, async () => {
      throw new TypeError("fetch failed");
    });
    await expect(down.account("AT", { signal })).rejects.toMatchObject({ code: "network_error" });
  });
});

describe("CRM R2 Microsoft Graph adapter", () => {
  const client = { clientId: "mid-12345678", clientSecret: FAKE_SECRET, tenant: "organizations" };
  const body = buildEventBody(meeting(), {
    linkId: LINK,
    timeZone: "Europe/Amsterdam",
    invite: false,
  });
  const key = eventKey(LINK, 0);

  it("builds the consent URL for the tenant with PKCE and the calendar scope", () => {
    const url = new URL(
      new MicrosoftCalendarAdapter(client).authorizeUrl({
        state: "st",
        codeChallenge: "ch",
        redirectUri: `${ADMIN}/crm/calendar/callback`,
      }),
    );
    expect(url.origin + url.pathname).toBe(
      "https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize",
    );
    expect(url.searchParams.get("scope")).toBe("offline_access User.Read Calendars.ReadWrite");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  });

  it("refuses a grant without Calendars.ReadWrite; keeps a rotated refresh token", async () => {
    const narrow = recorded([
      [/token/, () => ({ body: { access_token: "AT", refresh_token: "RT", scope: "User.Read" } })],
    ]);
    await expect(
      new MicrosoftCalendarAdapter(client, narrow.fetchImpl).exchangeCode(
        { code: "C", codeVerifier: "V", redirectUri: "R" },
        { signal },
      ),
    ).rejects.toMatchObject({ code: "permission_denied" });
    const rot = recorded([
      [/token/, () => ({ body: { access_token: "AT2", refresh_token: "RT2", expires_in: 3600 } })],
    ]);
    const t = await new MicrosoftCalendarAdapter(client, rot.fetchImpl).refresh("RT", { signal });
    expect(t.refreshToken).toBe("RT2");
  });

  it("reads the account and the calendars (canEdit = writable)", async () => {
    const r = recorded([
      [/\/me\?\$select/, () => ({ body: { mail: null, userPrincipalName: "Lab@Dream.test" } })],
      [
        /\/me\/calendars\?/,
        () => ({
          body: {
            value: [
              { id: "AAMk1", name: "Calendar", canEdit: true, isDefaultCalendar: true },
              { id: "AAMk2", name: "Birthdays", canEdit: false, isDefaultCalendar: false },
            ],
            "@odata.nextLink": "https://evil.example/next",
          },
        }),
      ],
    ]);
    const a = new MicrosoftCalendarAdapter(client, r.fetchImpl);
    expect(await a.account("AT", { signal })).toBe("lab@dream.test");
    expect(await a.calendars("AT", { signal })).toEqual([
      { id: "AAMk1", name: "Calendar", primary: true, canWrite: true },
      { id: "AAMk2", name: "Birthdays", primary: false, canWrite: false },
    ]);
    // A next link off Graph is never followed.
    expect(r.calls).toHaveLength(2);
  });

  it("creates with transactionId and the private key, UTC times, no attendees; a 409 finds and updates the first event", async () => {
    let posts = 0;
    const r = recorded([
      [
        /POST .*\/me\/calendars\/AAMk1\/events$/,
        () => {
          posts++;
          return posts === 1
            ? {
                status: 201,
                body: { id: "E1", "@odata.etag": 'W/"1"', webLink: "https://outlook/x" },
              }
            : { status: 409, body: { error: { code: "ErrorDuplicateTransactionId" } } };
        },
      ],
      [
        /GET .*\/me\/calendars\/AAMk1\/events\?\$filter=/,
        () => ({ body: { value: [{ id: "E1", "@odata.etag": 'W/"1"' }] } }),
      ],
      [/PATCH .*\/me\/events\/E1$/, () => ({ body: { id: "E1", "@odata.etag": 'W/"2"' } })],
    ]);
    const a = new MicrosoftCalendarAdapter(client, r.fetchImpl);
    const ev = await a.createEvent("AT", "AAMk1", { key, body, invite: false }, { signal });
    expect(ev).toEqual({ id: "E1", etag: 'W/"1"', url: "https://outlook/x", cancelled: false });
    const sent = JSON.parse(String(r.calls[0]?.init.body)) as Record<string, unknown>;
    expect(sent).toMatchObject({
      subject: "Plant visit",
      transactionId: key,
      attendees: [],
      responseRequested: false,
      isReminderOn: true,
      reminderMinutesBeforeStart: 30,
      start: { dateTime: "2026-12-02T09:00:00.0000000", timeZone: "UTC" },
      singleValueExtendedProperties: [{ id: GRAPH_LINK_PROPERTY, value: key }],
    });
    expect(new Headers(r.calls[0]?.init.headers).get("prefer")).toBe('outlook.timezone="UTC"');
    const again = await a.createEvent("AT", "AAMk1", { key, body, invite: false }, { signal });
    expect(again.etag).toBe('W/"2"');
    expect(decodeURIComponent(r.calls[2]!.url)).toContain(`ep/value eq '${key}'`);
  });

  it("PATCHes with If-Match (412 = changed outside); cancels with notice only after invitations", async () => {
    const r = recorded([
      [
        /PATCH .*\/me\/events\/E1$/,
        () => ({ status: 412, body: { error: { code: "ErrorIrresolvableConflict" } } }),
      ],
      [/POST .*\/me\/events\/E2\/cancel$/, () => ({ status: 202 })],
      [
        /DELETE .*\/me\/events\/E3$/,
        () => ({ status: 404, body: { error: { code: "ErrorItemNotFound" } } }),
      ],
      [
        /GET .*\/me\/events\/E4\?/,
        () => ({ body: { id: "E4", "@odata.etag": 'W/"5"', isCancelled: true } }),
      ],
    ]);
    const a = new MicrosoftCalendarAdapter(client, r.fetchImpl);
    await expect(
      a.updateEvent(
        "AT",
        "AAMk1",
        "E1",
        { body, ifMatch: 'W/"1"', invite: false, key },
        { signal },
      ),
    ).rejects.toMatchObject({ code: "precondition_failed" });
    expect(new Headers(r.calls[0]?.init.headers).get("if-match")).toBe('W/"1"');
    await a.cancelEvent("AT", "AAMk1", "E2", { notify: true }, { signal });
    await a.cancelEvent("AT", "AAMk1", "E3", { notify: false }, { signal });
    expect(r.calls.slice(1).map((c) => c.init.method)).toEqual(["POST", "DELETE"]);
    expect(await a.getEvent("AT", "AAMk1", "E4", { signal })).toBeNull();
    expect(await a.revoke()).toBe(false);
  });
});

describe("CRM R2 fake provider (CI, fixtures)", () => {
  it("returns to the callback, de-duplicates by key, versions every change, records invitations", async () => {
    const server = new FakeCalendarServer();
    const a = new FakeCalendarAdapter("GOOGLE", server);
    server.nextAccount("GOOGLE", "Sales@Dream.test");
    const url = new URL(
      a.authorizeUrl({ state: "s", codeChallenge: "c", redirectUri: `${ADMIN}/cb` }),
    );
    const t = await a.exchangeCode({ code: url.searchParams.get("code")! });
    expect(await a.account(t.accessToken)).toBe("sales@dream.test");
    const cals = await a.calendars(t.accessToken);
    expect(cals.find((c) => c.primary)?.id).toBe("sales@dream.test");
    const body = buildEventBody(meeting(), { linkId: LINK, timeZone: "UTC", invite: true });
    const one = await a.createEvent(t.accessToken, "sales@dream.test", {
      key: "dpcrmk",
      body,
      invite: true,
    });
    const two = await a.createEvent(t.accessToken, "sales@dream.test", {
      key: "dpcrmk",
      body,
      invite: true,
    });
    expect(two.id).toBe(one.id);
    expect(two.etag).not.toBe(one.etag);
    expect(server.live("sales@dream.test")).toHaveLength(1);
    expect(server.invitations.map((i) => i.attendee)).toEqual([
      "pia@harbour.example",
      "anon@harbour.example",
    ]);
    await expect(
      a.createEvent(t.accessToken, "holidays-sales@dream.test", { key: "k2", body, invite: false }),
    ).rejects.toMatchObject({ code: "permission_denied" });
    server.editOutside("sales@dream.test", one.id, "Moved by hand");
    await expect(
      a.updateEvent(t.accessToken, "sales@dream.test", one.id, {
        body,
        ifMatch: two.etag,
        invite: false,
      }),
    ).rejects.toMatchObject({ code: "precondition_failed" });
    server.failNext("sales@dream.test", "rate_limited");
    await expect(a.getEvent(t.accessToken, "sales@dream.test", one.id)).rejects.toMatchObject({
      code: "rate_limited",
    });
    server.deleteOutside("sales@dream.test", one.id);
    expect(await a.getEvent(t.accessToken, "sales@dream.test", one.id)).toBeNull();
  });
});

describe("CRM R2 contracts", () => {
  it("knows the staff decisions and keeps invitations off unless sent", () => {
    expect(CrmCalendarLinkActionInputSchema.safeParse({ action: "apply_crm" }).success).toBe(true);
    expect(CrmCalendarLinkActionInputSchema.safeParse({ action: "import" }).success).toBe(false);
    expect(
      CrmCalendarSettingsInputSchema.parse({ calendarId: "c", version: 0 }).inviteAttendees,
    ).toBe(false);
  });
});
