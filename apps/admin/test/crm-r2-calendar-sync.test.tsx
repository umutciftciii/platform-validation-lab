// CRM R2 (DP-352, ADR-032 D17): the external calendar integration in the admin — the "External
// calendars" panel of the CRM calendar (providers, one not configured, connections with target
// calendar, state, last success and error, re-connection), the meeting's calendar state with its
// decisions, the callback page, the Turkish texts and the browser client's readable refusals.
// Nothing is shown while the module is off. The API and the database decide every access.
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ADMIN_CRM_CALENDAR_SYNC_API,
  ADMIN_CRM_MEETINGS_API,
  type CrmCalendarConnection,
  type CrmCalendarMeetingLinksResponse,
  type CrmCalendarOverviewResponse,
  type CrmMeeting,
} from "@dream/contracts";
import { LocaleProvider } from "../components/i18n/locale-provider";
import type { AdminLocale } from "../lib/i18n/config";

const ui = vi.hoisted(() => ({ locale: "en" as AdminLocale, calendarSync: true }));
const reads = new Map<string, unknown>();
const refusals = new Map<string, number>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (name === "dp-admin-locale" ? { value: ui.locale } : undefined),
    has: () => false,
  }),
  headers: async () => new Headers(),
}));
vi.mock("../lib/server-api", () => ({
  serverRead: async (p: string, schema: { parse(v: unknown): unknown }) => {
    const refused = refusals.get(p);
    if (refused) return { ok: false, status: refused, code: "FORBIDDEN" };
    if (!reads.has(p)) return { ok: false, status: 404, code: "NOT_FOUND" };
    return { ok: true, data: schema.parse(reads.get(p)) };
  },
}));
vi.mock("../lib/server-session", () => ({
  requireStaffSession: async () => ({
    user: { id: ME },
    features: { aiCenter: false, emailTracking: false, calendarSync: ui.calendarSync },
  }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => undefined, refresh: () => undefined, back: () => undefined }),
  usePathname: () => "/crm/calendar",
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  },
}));

const ME = "0190f3a0-0000-7000-8000-000000009100";
const OTHER = "0190f3a0-0000-7000-8000-000000009200";
const BV = "0190f3a0-0000-7000-8000-000000000001";
const M1 = "0190f3a0-0000-7000-8000-000000000301";
const C1 = "0190f3a0-0000-7000-8000-000000000401";
const C2 = "0190f3a0-0000-7000-8000-000000000402";
const L1 = "0190f3a0-0000-7000-8000-000000000501";

const cal = await import("../lib/crm-calendar");
const client = await import("../lib/crm-calendar-sync-client");
const { default: CalendarPage } = await import("../app/(console)/crm/calendar/page");
const { default: MeetingPage } = await import("../app/(console)/crm/calendar/[id]/page");
const { default: CallbackPage } = await import("../app/(oauth-return)/crm/calendar/callback/page");
const { ConnectionList } = await import("../components/crm/calendar-connections");
const { MeetingCalendarSync } = await import("../components/crm/meeting-calendar-sync");

function html(node: ReactElement, locale: AdminLocale = "en"): string {
  return renderToStaticMarkup(<LocaleProvider locale={locale}>{node}</LocaleProvider>);
}

const meeting = (over: Partial<CrmMeeting> = {}): CrmMeeting => ({
  id: M1,
  site: { id: BV, key: "BV", name: "Dream Petroleum BV" },
  title: "Plant visit",
  description: null,
  startsAt: "2026-12-15T09:00:00.000Z",
  endsAt: "2026-12-15T10:00:00.000Z",
  location: null,
  onlineUrl: null,
  status: "PLANNED",
  owner: { id: ME, displayName: "Mira Manager", active: true },
  company: null,
  people: [{ id: "0190f3a0-0000-7000-8000-000000000201", displayName: "Pia Polar" }],
  reminderMinutes: null,
  remindAt: null,
  notes: null,
  cancelReason: null,
  completedAt: null,
  cancelledAt: null,
  activityId: null,
  createdBy: { id: ME, displayName: "Mira Manager" },
  createdAt: "2026-11-29T10:00:00.000Z",
  updatedAt: "2026-11-29T10:00:00.000Z",
  version: 0,
  canManage: true,
  ...over,
});

const connection = (over: Partial<CrmCalendarConnection> = {}): CrmCalendarConnection => ({
  id: C1,
  siteId: BV,
  siteKey: "BV",
  provider: "GOOGLE",
  address: "mira@dream.test",
  owner: { id: ME, displayName: "Mira Manager", active: true },
  mine: true,
  status: "CONNECTED",
  calendarId: "mira@dream.test",
  calendarName: "Mira (work)",
  inviteAttendees: false,
  lastSyncAt: "2026-11-29T09:00:00.000Z",
  lastSuccessAt: "2026-11-29T09:00:00.000Z",
  lastErrorCode: null,
  lastErrorAt: null,
  links: { synced: 4, pending: 1, attention: 1 },
  connectedAt: "2026-11-28T09:00:00.000Z",
  disconnectedAt: null,
  version: 2,
  canDisconnect: true,
  ...over,
});

const overview = (
  over: Partial<CrmCalendarOverviewResponse> = {},
): CrmCalendarOverviewResponse => ({
  transport: "live",
  invitesAllowed: false,
  providers: [
    { provider: "GOOGLE", configured: true },
    { provider: "MICROSOFT", configured: false },
  ],
  sites: [{ id: BV, key: "BV", canConnect: true, canManage: false }],
  connections: [connection()],
  syncIntervalSeconds: 60,
  ...over,
});

afterEach(() => {
  reads.clear();
  refusals.clear();
  ui.locale = "en";
  ui.calendarSync = true;
  vi.unstubAllGlobals();
});

describe("CRM R2 the calendar page's External calendars panel", () => {
  const load = (o: CrmCalendarOverviewResponse | null) => {
    const range = cal.viewRange("month", "2026-12-15");
    const sites = [
      {
        site: { id: BV, key: "BV" as const, name: "Dream Petroleum BV" },
        canManage: true,
        owners: [{ id: ME, displayName: "Mira Manager" }],
      },
    ];
    reads.set(
      `${ADMIN_CRM_MEETINGS_API}?${new URLSearchParams({
        from: range.from.toISOString(),
        to: range.to.toISOString(),
        status: "PLANNED,COMPLETED",
      }).toString()}`,
      { meetings: [meeting()], truncated: false, sites },
    );
    reads.set(`${ADMIN_CRM_MEETINGS_API}?upcoming=1`, { meetings: [], truncated: false, sites });
    if (o) reads.set(ADMIN_CRM_CALENDAR_SYNC_API, o);
  };
  const page = async () =>
    html(
      await CalendarPage({ searchParams: Promise.resolve({ date: "2026-12-15" }) } as never),
      ui.locale,
    );

  it("connects by provider (one not configured), lists the connection with its calendar, state and counts", async () => {
    load(
      overview({
        connections: [
          connection(),
          connection({
            id: C2,
            mine: false,
            address: "otto@dream.test",
            owner: { id: OTHER, displayName: "Otto Other", active: true },
            calendarId: null,
            calendarName: null,
            status: "REAUTH_REQUIRED",
            lastErrorCode: "token_revoked",
            lastErrorAt: "2026-11-29T08:00:00.000Z",
          }),
        ],
      }),
    );
    const out = await page();
    expect(out).toContain('id="external"');
    expect(out).toContain("External calendars");
    expect(out).toContain("Connected to the real providers.");
    expect(out).toContain("Google Calendar");
    expect(out).toContain("Microsoft Outlook");
    expect(out).toContain("Not configured");
    expect(out).toContain("mira@dream.test");
    expect(out).toContain("Mira (work)");
    expect(out).toContain("4 in sync · 1 waiting · 1 need attention");
    expect(out).toContain("Choose calendar");
    // Another staff member's connection (status only): its error, no settings, no reconnect.
    expect(out).toContain("Owner: Otto Other");
    expect(out).toContain("The provider no longer accepts the connection.");
    expect(out).toContain("Not chosen yet: nothing is written until you choose a calendar.");
    // One connection per staff member and site: the connect button explains why it is off.
    expect(out).toContain("You already have a connected calendar on this site.");
    // The calendar itself is unchanged.
    expect(out).toContain("Plant visit");
  });

  it("says when synchronisation is not configured, and is translated into Turkish", async () => {
    ui.locale = "tr";
    load(
      overview({
        transport: "off",
        connections: [],
        syncIntervalSeconds: 0,
        providers: [
          { provider: "GOOGLE", configured: false },
          { provider: "MICROSOFT", configured: false },
        ],
      }),
    );
    const out = await page();
    expect(out).toContain("Harici takvimler");
    expect(out).toContain("DP_CALENDAR_TRANSPORT=off");
    expect(out).toContain("Yapılandırılmadı");
    expect(out).toContain("Henüz bağlı takvim yok");
    expect(out).not.toMatch(/Connect calendar|External calendars/);
  });

  it("shows nothing while the module is off, or to staff without calendar permissions", async () => {
    ui.calendarSync = false;
    load(overview());
    expect(await page()).not.toContain('id="external"');
    ui.calendarSync = true;
    load(null);
    refusals.set(ADMIN_CRM_CALENDAR_SYNC_API, 403);
    const out = await page();
    expect(out).not.toContain('id="external"');
    expect(out).toContain("Plant visit");
  });

  it("lets a connection manager without CRM access see and disconnect the site's connections", async () => {
    const range = cal.viewRange("month", "2026-12-15");
    refusals.set(
      `${ADMIN_CRM_MEETINGS_API}?${new URLSearchParams({
        from: range.from.toISOString(),
        to: range.to.toISOString(),
        status: "PLANNED,COMPLETED",
      }).toString()}`,
      403,
    );
    reads.set(
      ADMIN_CRM_CALENDAR_SYNC_API,
      overview({
        sites: [{ id: BV, key: "BV", canConnect: false, canManage: true }],
        connections: [
          connection({
            mine: false,
            owner: { id: OTHER, displayName: "Otto Other", active: true },
          }),
        ],
      }),
    );
    const out = await page();
    expect(out).toContain("No access to the CRM");
    expect(out).toContain('id="external"');
    expect(out).toContain("Owner: Otto Other");
    expect(out).toContain("Disconnect");
    expect(out).not.toContain("Connect calendar");
    expect(out).not.toContain("Choose calendar");
  });

  it("re-connects a connection the provider no longer accepts; invitations off where the deployment forbids them", () => {
    const out = html(
      <ConnectionList
        connections={[
          connection({
            status: "REAUTH_REQUIRED",
            lastErrorCode: "invalid_grant",
            lastErrorAt: "2026-11-29T08:00:00.000Z",
          }),
        ]}
        invitesAllowed={false}
      />,
    );
    expect(out).toContain("Connect again");
    expect(out).toContain("The approval expired or was withdrawn.");
    expect(out).not.toContain("Show my calendars");
  });
});

describe("CRM R2 a meeting's calendar state", () => {
  const links = (
    over: Partial<CrmCalendarMeetingLinksResponse> = {},
  ): CrmCalendarMeetingLinksResponse => ({
    links: [
      {
        id: L1,
        provider: "GOOGLE",
        status: "CONFLICT",
        owner: { id: ME, displayName: "Mira Manager", active: true },
        calendarName: "Mira (work)",
        externalUrl: "https://calendar.google.com/event?eid=abc",
        invitesSent: false,
        lastSyncedAt: "2026-11-29T09:00:00.000Z",
        lastErrorCode: null,
        lastErrorAt: null,
        nextAttemptAt: null,
        actions: ["apply_crm", "keep_external"],
        updatedAt: "2026-11-29T09:00:00.000Z",
      },
    ],
    notSynced: null,
    ...over,
  });

  it("shows the state, explains a conflict and offers both decisions with the event link", async () => {
    reads.set(`${ADMIN_CRM_MEETINGS_API}/${M1}`, { meeting: meeting() });
    reads.set(`${ADMIN_CRM_CALENDAR_SYNC_API}/meetings/${M1}`, links());
    const out = html(
      await MeetingPage({
        params: Promise.resolve({ id: M1 }),
        searchParams: Promise.resolve({}),
      } as never),
    );
    expect(out).toContain("External calendar");
    expect(out).toContain("Changed in both places");
    expect(out).toContain("Nothing is overwritten until you decide.");
    expect(out).toContain("Overwrite with the CRM version");
    expect(out).toContain("Keep the calendar&#x27;s version");
    expect(out).toContain('href="https://calendar.google.com/event?eid=abc"');
    expect(out).toContain("Nobody was invited.");
  });

  it("says why a meeting is not written to a calendar; nothing while the module is off", async () => {
    expect(
      html(<MeetingCalendarSync initial={{ links: [], notSynced: "no_connection" }} />),
    ).toContain("The responsible staff member has not connected an external calendar.");
    const tr = html(
      <MeetingCalendarSync
        initial={links({
          links: [
            {
              ...links().links[0]!,
              status: "EXTERNAL_DELETED",
              actions: ["recreate"],
              externalUrl: null,
            },
          ],
        })}
      />,
      "tr",
    );
    expect(tr).toContain("Takvimde silindi");
    expect(tr).toContain("Etkinliği yeniden oluştur");
    ui.calendarSync = false;
    reads.set(`${ADMIN_CRM_MEETINGS_API}/${M1}`, { meeting: meeting() });
    const off = html(
      await MeetingPage({
        params: Promise.resolve({ id: M1 }),
        searchParams: Promise.resolve({}),
      } as never),
    );
    expect(off).not.toContain('id="external"');
  });

  it("the callback page is only the frame and needs no session (DP-365: the API decides)", async () => {
    // The provider's cross-site return carries no SameSite=Strict cookie: the page must render
    // without the session; the module switch and the session are checked by the API on the post.
    expect(html(await CallbackPage())).toContain("Connecting your calendar");
    ui.calendarSync = false;
    const out = html(await CallbackPage());
    expect(out).toContain("Connecting your calendar");
    expect(out).toContain("Finishing the connection");
    expect(out).not.toMatch(/<form|state=|code=/);
  });
});

describe("CRM R2 browser client", () => {
  it("starts a connection, saves settings, decides on a mapping and maps refusals", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const refuse = (rule: string) =>
        new Response(
          JSON.stringify({
            error: {
              code: "CONFLICT_STATE",
              message: "x",
              requestId: "r",
              details: [{ path: "p", rule }],
            },
          }),
          { status: 409 },
        );
      if (url.endsWith("/callback")) return refuse("connection_taken");
      if (url.endsWith("/settings")) return refuse("calendar_not_writable");
      if (url.endsWith("/calendars")) return refuse("provider_unavailable");
      if (url.endsWith("/decision"))
        return new Response(JSON.stringify({ links: [], notSynced: null }), { status: 200 });
      return new Response(
        JSON.stringify({ authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth?x=1" }),
        { status: 200 },
      );
    });
    expect(await client.startCalendarConnect(BV, "GOOGLE")).toMatchObject({ ok: true });
    expect(calls[0]?.url).toBe(`${ADMIN_CRM_CALENDAR_SYNC_API}/connect`);
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ siteId: BV, provider: "GOOGLE" });
    expect(await client.finishCalendarConnect({ state: "s".repeat(43), code: "c" })).toMatchObject({
      ok: false,
      rule: "connection_taken",
      message: "This calendar account is already connected by another staff member.",
    });
    expect(
      await client.saveCalendarSettings(C1, {
        calendarId: "x",
        inviteAttendees: false,
        version: 1,
      }),
    ).toMatchObject({ rule: "calendar_not_writable" });
    expect(await client.listCalendars(C1)).toMatchObject({
      message: "The provider is not reachable right now.",
    });
    expect(await client.decideCalendarLink(L1, "apply_crm")).toMatchObject({ ok: true });
    expect(calls.at(-1)?.url).toBe(`${ADMIN_CRM_CALENDAR_SYNC_API}/links/${L1}/decision`);
    expect(JSON.parse(String(calls.at(-1)?.init.body))).toEqual({ action: "apply_crm" });
    expect(
      client.calendarErrorText(
        "weird_code",
        (await import("../lib/i18n/translate")).createTranslator("en"),
      ),
    ).toBe("Error code: weird_code");
  });
});
