// CRM R1 (DP-351, ADR-032 D16): meeting planning and the CRM calendar — the calendar's dates in
// Amsterdam time (summer and winter time), the month/week/day ranges, overlaps, the .ics export,
// the calendar page, a meeting's page, profile meetings, the browser client and the readable
// refusal of a contact logged in the future. The API and the database decide every access.
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ADMIN_CRM_MEETINGS_API,
  type CrmMeeting,
  type CrmMeetingListResponse,
} from "@dream/contracts";
import { LocaleProvider } from "../components/i18n/locale-provider";
import type { AdminLocale } from "../lib/i18n/config";
import { createTranslator } from "../lib/i18n/translate";

const ui = vi.hoisted(() => ({ locale: "en" as AdminLocale, pathname: "/crm/calendar" }));
const reads = new Map<string, unknown>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (name === "dp-admin-locale" ? { value: ui.locale } : undefined),
    has: () => false,
  }),
  headers: async () => new Headers(),
}));
vi.mock("../lib/server-api", () => ({
  serverRead: async (p: string, schema: { parse(v: unknown): unknown }) => {
    if (!reads.has(p)) return { ok: false, status: 404, code: "NOT_FOUND" };
    return { ok: true, data: schema.parse(reads.get(p)) };
  },
}));
vi.mock("../lib/server-session", () => ({
  requireStaffSession: async () => ({
    user: { id: ME },
    features: { aiCenter: false, emailTracking: false },
  }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => undefined, refresh: () => undefined, back: () => undefined }),
  usePathname: () => ui.pathname,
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
const COMPANY = "0190f3a0-0000-7000-8000-000000000101";
const PIA = "0190f3a0-0000-7000-8000-000000000201";
const M1 = "0190f3a0-0000-7000-8000-000000000301";
const M2 = "0190f3a0-0000-7000-8000-000000000302";
const M3 = "0190f3a0-0000-7000-8000-000000000303";

const cal = await import("../lib/crm-calendar");
const client = await import("../lib/crm-meetings-client");
const crmClient = await import("../lib/crm-client");
const { default: CalendarPage } = await import("../app/(console)/crm/calendar/page");
const { default: MeetingPage } = await import("../app/(console)/crm/calendar/[id]/page");
const { ProfileMeetings } = await import("../components/crm/profile-meetings");
const { CrmNav } = await import("../components/crm/crm-nav");

function html(node: ReactElement, locale: AdminLocale = "en"): string {
  return renderToStaticMarkup(<LocaleProvider locale={locale}>{node}</LocaleProvider>);
}

const meeting = (over: Partial<CrmMeeting> = {}): CrmMeeting => ({
  id: M1,
  site: { id: BV, key: "BV", name: "Dream Petroleum BV" },
  title: "Plant visit",
  description: "Tour of the blending plant",
  startsAt: "2026-12-15T09:00:00.000Z",
  endsAt: "2026-12-15T10:00:00.000Z",
  location: "Rotterdam, Waalhaven",
  onlineUrl: null,
  status: "PLANNED",
  owner: { id: ME, displayName: "Mira Manager", active: true },
  company: { id: COMPANY, name: "Polar Lubes" },
  people: [{ id: PIA, displayName: "Pia Polar" }],
  reminderMinutes: 30,
  remindAt: "2026-12-15T08:30:00.000Z",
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

const SITES: CrmMeetingListResponse["sites"] = [
  {
    site: { id: BV, key: "BV", name: "Dream Petroleum BV" },
    canManage: true,
    owners: [
      { id: ME, displayName: "Mira Manager" },
      { id: OTHER, displayName: "Otto Other" },
    ],
  },
];

afterEach(() => {
  reads.clear();
  ui.locale = "en";
  vi.unstubAllGlobals();
});

describe("CRM R1 calendar dates (Amsterdam time)", () => {
  it("turns wall-clock times into instants in winter and summer time", () => {
    expect(cal.zonedToUtc("2026-01-15", 9, 0).toISOString()).toBe("2026-01-15T08:00:00.000Z");
    expect(cal.zonedToUtc("2026-07-15", 9, 0).toISOString()).toBe("2026-07-15T07:00:00.000Z");
    // The day summer time starts (29 March 2026: 02:00 → 03:00) and ends (25 October 2026).
    expect(cal.zonedToUtc("2026-03-29").toISOString()).toBe("2026-03-28T23:00:00.000Z");
    expect(cal.zonedToUtc("2026-03-30").toISOString()).toBe("2026-03-29T22:00:00.000Z");
    expect(cal.zonedToUtc("2026-10-26").toISOString()).toBe("2026-10-25T23:00:00.000Z");
    expect(cal.dayKey(new Date("2026-07-15T22:30:00.000Z"))).toBe("2026-07-16");
    expect(cal.toLocalInput(new Date("2026-12-15T09:00:00.000Z"))).toBe("2026-12-15T10:00");
    expect(cal.fromLocalInput("2026-12-15T10:00")?.toISOString()).toBe("2026-12-15T09:00:00.000Z");
    expect(cal.fromLocalInput("2026-02-30T10:00")).toBeNull();
    expect(cal.fromLocalInput("not a time")).toBeNull();
  });

  it("builds month, week and day ranges from Monday and steps between them", () => {
    const month = cal.viewRange("month", "2026-12-15");
    expect(month.first).toBe("2026-11-30"); // the Monday before 1 December
    expect(month.last).toBe("2027-01-03"); // the Sunday after 31 December
    expect(month.days).toHaveLength(35);
    expect(month.from.toISOString()).toBe("2026-11-29T23:00:00.000Z");
    expect(month.to.toISOString()).toBe("2027-01-03T23:00:00.000Z");
    const week = cal.viewRange("week", "2026-12-17");
    expect(week.days).toEqual([
      "2026-12-14",
      "2026-12-15",
      "2026-12-16",
      "2026-12-17",
      "2026-12-18",
      "2026-12-19",
      "2026-12-20",
    ]);
    expect(cal.viewRange("day", "2026-12-17").days).toEqual(["2026-12-17"]);
    expect(cal.stepDay("month", "2026-12-31", 1)).toBe("2027-01-01");
    expect(cal.stepDay("month", "2026-03-31", -1)).toBe("2026-02-01");
    expect(cal.stepDay("week", "2026-12-17", -1)).toBe("2026-12-10");
    expect(cal.stepDay("day", "2026-12-31", 1)).toBe("2027-01-01");
    expect(cal.readView("year")).toBe("month");
    expect(cal.readDay("2026-13-01", new Date("2026-12-01T12:00:00Z"))).toBe("2026-12-01");
    // Every month view stays within the API's 45-day range.
    for (let m = 1; m <= 12; m++) {
      const r = cal.viewRange("month", `2026-${String(m).padStart(2, "0")}-10`);
      expect(r.to.getTime() - r.from.getTime()).toBeLessThanOrEqual(45 * 86_400_000);
    }
  });

  it("places a meeting on the days it covers and finds overlaps of the same staff member or person", () => {
    const days = cal.viewRange("week", "2026-12-15").days;
    expect(cal.meetingDays(meeting(), days)).toEqual(["2026-12-15"]);
    expect(
      cal.meetingDays(
        meeting({ startsAt: "2026-12-15T21:00:00.000Z", endsAt: "2026-12-16T23:00:00.000Z" }),
        days,
      ),
    ).toEqual(["2026-12-15", "2026-12-16"]);
    const a = meeting();
    const b = meeting({
      id: M2,
      startsAt: "2026-12-15T09:30:00.000Z",
      endsAt: "2026-12-15T10:30:00.000Z",
      people: [],
    });
    const c = meeting({
      id: M3,
      owner: { id: OTHER, displayName: "Otto Other", active: true },
      people: [],
      startsAt: "2026-12-15T09:30:00.000Z",
    });
    expect([...cal.overlappingIds([a, b, c])].sort()).toEqual([M1, M2]);
    // Back to back is no overlap; a cancelled meeting never conflicts.
    expect(
      cal.overlappingIds([
        a,
        meeting({ id: M2, startsAt: a.endsAt, endsAt: "2026-12-15T11:00:00.000Z" }),
      ]).size,
    ).toBe(0);
    expect(cal.overlappingIds([a, { ...b, status: "CANCELLED" }]).size).toBe(0);
  });
});

describe("CRM R1 .ics export", () => {
  it("writes one event per meeting in UTC, escaped and folded, with the reminder", () => {
    const ics = cal.meetingsIcs(
      [
        meeting({ title: "Offer; prices, terms\\next", description: "x".repeat(120) }),
        meeting({ id: M2, status: "CANCELLED", reminderMinutes: null, remindAt: null }),
      ],
      { now: new Date("2026-11-29T10:00:00.000Z") },
    );
    expect(ics.startsWith("BEGIN:VCALENDAR\r\nVERSION:2.0\r\n")).toBe(true);
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
    expect(ics).toContain(`UID:${M1}@crm.dreampetroleum`);
    expect(ics).toContain("DTSTART:20261215T090000Z");
    expect(ics).toContain("DTEND:20261215T100000Z");
    expect(ics).toContain("DTSTAMP:20261129T100000Z");
    expect(ics).toContain("SUMMARY:Offer\\; prices\\, terms\\\\next");
    expect(ics).toContain("TRIGGER:-PT30M");
    expect(ics).toContain("STATUS:CANCELLED");
    expect(ics.match(/BEGIN:VEVENT/g)).toHaveLength(2);
    expect(ics.match(/BEGIN:VALARM/g)).toHaveLength(1);
    for (const line of ics.split("\r\n")) {
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    }
    // No attendee addresses.
    expect(ics).not.toMatch(/ATTENDEE|mailto:/);
  });
});

describe("CRM R1 calendar page", () => {
  const load = (locale: AdminLocale, list: CrmMeeting[]) => {
    ui.locale = locale;
    const range = cal.viewRange("month", "2026-12-15");
    reads.set(
      `${ADMIN_CRM_MEETINGS_API}?${new URLSearchParams({
        from: range.from.toISOString(),
        to: range.to.toISOString(),
        status: "PLANNED,COMPLETED",
      }).toString()}`,
      { meetings: list, truncated: false, sites: SITES },
    );
    reads.set(`${ADMIN_CRM_MEETINGS_API}?upcoming=1`, {
      meetings: list.filter((m) => m.status === "PLANNED"),
      truncated: false,
      sites: SITES,
    });
  };

  it("shows the month with its meetings, overlaps, upcoming list, filters and planning", async () => {
    load("en", [
      meeting(),
      meeting({
        id: M2,
        title: "Price talk",
        startsAt: "2026-12-15T09:30:00.000Z",
        endsAt: "2026-12-15T10:30:00.000Z",
      }),
    ]);
    const out = html(
      await CalendarPage({ searchParams: Promise.resolve({ date: "2026-12-15" }) } as never),
    );
    expect(out).toContain("Calendar");
    expect(out).toContain("December 2026");
    expect(out).toContain("Plant visit");
    expect(out).toContain(`/crm/calendar/${M1}`);
    expect(out).toContain('href="/crm/calendar/new"');
    expect(out).toContain("/crm/calendar/new?date=2026-12-15");
    expect(out).toContain("2 meetings overlap");
    expect(out).toContain("Upcoming");
    expect(out).toContain("Responsible: Mira Manager");
    expect(out).toContain("Export (.ics)");
    expect(out).toContain("My meetings");
    expect(out).toContain("Otto Other");
    // Times are Amsterdam time: 09:00 UTC is 10:00.
    expect(out).toContain("10:00");
    expect(out).toMatch(/view=week/);
    expect(out).toMatch(/view=day/);
  });

  it("is translated into Turkish", async () => {
    load("tr", [meeting()]);
    const out = html(
      await CalendarPage({ searchParams: Promise.resolve({ date: "2026-12-15" }) } as never),
      "tr",
    );
    expect(out).toContain("Takvim");
    expect(out).toContain("Toplantı planla");
    expect(out).toContain("Aralık 2026");
    expect(out).toContain("Yaklaşan");
    expect(out).toContain("Benim toplantılarım");
    expect(out).toContain("Dışa aktar (.ics)");
  });

  it("offers no planning to staff who may only read", async () => {
    ui.locale = "en";
    const range = cal.viewRange("month", "2026-12-15");
    const readOnly = [{ ...SITES[0]!, canManage: false, owners: [] }];
    reads.set(
      `${ADMIN_CRM_MEETINGS_API}?${new URLSearchParams({
        from: range.from.toISOString(),
        to: range.to.toISOString(),
        status: "PLANNED,COMPLETED",
      }).toString()}`,
      { meetings: [meeting({ canManage: false })], truncated: false, sites: readOnly },
    );
    reads.set(`${ADMIN_CRM_MEETINGS_API}?upcoming=1`, {
      meetings: [],
      truncated: false,
      sites: readOnly,
    });
    const out = html(
      await CalendarPage({ searchParams: Promise.resolve({ date: "2026-12-15" }) } as never),
    );
    expect(out).toContain("Plant visit");
    expect(out).not.toContain("/crm/calendar/new");
  });

  it("puts Calendar in the CRM section bar", () => {
    const out = html(<CrmNav />);
    expect(out).toContain('href="/crm/calendar"');
    expect(out).toContain("Calendar");
    expect(html(<CrmNav />, "tr")).toContain("Takvim");
  });
});

describe("CRM R1 a meeting's page and profiles", () => {
  it("shows a planned meeting with its actions and the .ics download", async () => {
    reads.set(`${ADMIN_CRM_MEETINGS_API}/${M1}`, {
      meeting: meeting({ onlineUrl: "https://meet.example/abc" }),
    });
    const out = html(
      await MeetingPage({
        params: Promise.resolve({ id: M1 }),
        searchParams: Promise.resolve({ saved: "1" }),
      } as never),
    );
    expect(out).toContain("Plant visit");
    expect(out).toContain("Meeting saved.");
    expect(out).toContain("Planned");
    expect(out).toContain("Mark as held");
    expect(out).toContain("Cancel meeting");
    expect(out).toContain(`/crm/calendar/${M1}/edit`);
    expect(out).toContain("Download (.ics)");
    expect(out).toContain("https://meet.example/abc");
    expect(out).toContain('rel="noreferrer noopener"');
    expect(out).toContain(`/crm/companies/${COMPANY}`);
    expect(out).toContain(`/crm/people/${PIA}`);
    expect(out).toContain("30 minutes before");
  });

  it("shows a held meeting as final, with its notes and a link to the contact history", async () => {
    ui.locale = "tr";
    reads.set(`${ADMIN_CRM_MEETINGS_API}/${M1}`, {
      meeting: meeting({
        status: "COMPLETED",
        notes: "Agreed on a trial order.",
        completedAt: "2026-12-15T10:05:00.000Z",
        activityId: "0190f3a0-0000-7000-8000-000000000401",
        version: 1,
      }),
    });
    const out = html(
      await MeetingPage({
        params: Promise.resolve({ id: M1 }),
        searchParams: Promise.resolve({}),
      } as never),
      "tr",
    );
    expect(out).toContain("Tamamlandı");
    expect(out).toContain("Agreed on a trial order.");
    expect(out).toContain(`/crm/companies/${COMPANY}?tab=contacts&amp;type=MEETING`);
    expect(out).not.toContain("Tamamlandı olarak işaretle<");
    expect(out).not.toContain(`/crm/calendar/${M1}/edit`);
  });

  it("lists a profile's planned and earlier meetings with planning", () => {
    const t = createTranslator("en");
    const out = html(
      <ProfileMeetings
        upcoming={[meeting()]}
        earlier={[
          meeting({
            id: M2,
            title: "Kick-off",
            status: "CANCELLED",
            cancelledAt: "2026-11-01T10:00:00.000Z",
          }),
        ]}
        failed={false}
        planHref={`/crm/calendar/new?companyId=${COMPANY}`}
        calendarHref="/crm/calendar"
        locale="en"
        t={t}
        now={Date.parse("2026-12-15T08:45:00.000Z")}
      />,
    );
    expect(out).toContain("Planned");
    expect(out).toContain("Earlier");
    expect(out).toContain("Kick-off");
    expect(out).toContain("Cancelled");
    expect(out).toContain(`/crm/calendar/new?companyId=${COMPANY}`);
    // 08:45 UTC: the 30-minute reminder of the 09:00 meeting is due.
    expect(out).toContain("Reminder");
  });
});

describe("CRM R1 browser client and readable refusals", () => {
  const refusal = (status: number, code: string, details: unknown[]) =>
    new Response(JSON.stringify({ error: { code, message: "x", requestId: "r", details } }), {
      status,
    });

  it("creates, completes and cancels through the proxy and names refused fields", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const answers = [
      refusal(409, "CONFLICT_STATE", [{ path: "startsAt", rule: "meeting_conflict" }]),
      refusal(400, "VALIDATION_FAILED", [{ path: "endsAt", rule: "custom" }]),
      refusal(400, "VALIDATION_FAILED", [{ path: "onlineUrl", rule: "invalid_format" }]),
      refusal(409, "CONFLICT_STATE", [{ path: "status", rule: "meeting_final" }]),
      refusal(400, "VALIDATION_FAILED", [{ path: "ownerUserId", rule: "owner_not_eligible" }]),
      new Response(JSON.stringify({ meeting: meeting() }), { status: 200 }),
    ];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return answers.shift()!;
    });
    const body = {
      siteId: BV,
      title: "Plant visit",
      startsAt: "2026-12-15T09:00:00.000Z",
      endsAt: "2026-12-15T10:00:00.000Z",
      ownerUserId: ME,
      companyId: COMPANY,
    };
    expect(await client.createMeeting(body)).toMatchObject({
      ok: false,
      rule: "meeting_conflict",
      message: "This time overlaps another planned meeting.",
    });
    expect(calls[0]?.url).toBe(ADMIN_CRM_MEETINGS_API);
    expect(await client.createMeeting(body)).toMatchObject({
      field: "endsAt",
      message: "The end must be after the start (at most 14 days later).",
    });
    expect(await client.createMeeting(body)).toMatchObject({
      field: "onlineUrl",
      message: "Check the field “Online meeting link”.",
    });
    expect(await client.completeMeeting(M1, { version: 0, notes: "ok" })).toMatchObject({
      rule: "meeting_final",
    });
    expect(calls[3]?.url).toBe(`${ADMIN_CRM_MEETINGS_API}/${M1}/complete`);
    expect(await client.updateMeeting(M1, { ...body, version: 0 })).toMatchObject({
      field: "ownerUserId",
      rule: "owner_not_eligible",
    });
    expect(await client.cancelMeeting(M1, { version: 0 })).toMatchObject({ ok: true });
    expect(calls[5]?.url).toBe(`${ADMIN_CRM_MEETINGS_API}/${M1}/cancel`);
  });

  it("explains a contact logged in the future instead of “invalid request”", () => {
    const t = createTranslator("tr");
    const json = {
      error: {
        code: "VALIDATION_FAILED",
        message: "x",
        requestId: "r",
        details: [{ path: "occurredAt", rule: "custom" }],
      },
    };
    const out = crmClient.crmErrorMessage(json, t);
    expect(out.message).toContain("zaman gelecekte olamaz");
    expect(out.message).toContain("Toplantı planla");
    expect(out.message).not.toBe("İstek geçersiz.");
  });
});
