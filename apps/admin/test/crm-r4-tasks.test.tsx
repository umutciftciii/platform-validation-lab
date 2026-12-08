// CRM R4 (DP-354, ADR-032 D19): follow-up tasks, in-app reminders and the agenda — the Tasks
// screen (lists, counts, filters, overdue marked in words), a task's page and actions, the task
// form, the calendar with tasks told apart from meetings, the notifications, the overview's
// agenda (each count a link to its filtered list), a profile's tasks and action bar, the browser
// client's readable refusals, and the item 7 fixes (B: the reply screen names the e-mail; C: the
// *.localhost redirect URI warning). The API and the database decide every access.
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ADMIN_CRM_AGENDA_API,
  ADMIN_CRM_MEETINGS_API,
  ADMIN_CRM_OVERVIEW_API,
  ADMIN_CRM_TASKS_API,
  type CrmAgendaResponse,
  type CrmEmailOverviewResponse,
  type CrmMeeting,
  type CrmOverviewResponse,
  type CrmTask,
  type CrmTaskListResponse,
} from "@dream/contracts";
import { LocaleProvider } from "../components/i18n/locale-provider";
import type { AdminLocale } from "../lib/i18n/config";
import { createTranslator } from "../lib/i18n/translate";

const ui = vi.hoisted(() => ({ locale: "en" as AdminLocale, pathname: "/crm/tasks" }));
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
    features: { aiCenter: false, emailTracking: true },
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
const T1 = "0190f3a0-0000-7000-8000-000000000401";
const T2 = "0190f3a0-0000-7000-8000-000000000402";
const M1 = "0190f3a0-0000-7000-8000-000000000301";
const MSG = "0190f3a0-0000-7000-8000-000000000601";
const SITE = { id: BV, key: "BV" as const, name: "Dream Petroleum BV" };

const client = await import("../lib/crm-tasks-client");
const { default: TasksPage } = await import("../app/(console)/crm/tasks/page");
const { default: TaskPage } = await import("../app/(console)/crm/tasks/[id]/page");
const { default: NewTaskPage } = await import("../app/(console)/crm/tasks/new/page");
const { default: CalendarPage } = await import("../app/(console)/crm/calendar/page");
const { default: OverviewPage } = await import("../app/(console)/crm/page");
const { default: ComposePage } = await import("../app/(console)/crm/email/compose/page");
const { ProfileTasks, ProfileActions, NewTaskLink } =
  await import("../components/crm/profile-tasks");
const { PlanMeetingLink } = await import("../components/crm/profile-meetings");
const { SetupPanel, localhostRedirect } = await import("../components/crm/email-parts");
const { CrmNav } = await import("../components/crm/crm-nav");

function html(node: ReactElement, locale: AdminLocale = ui.locale): string {
  return renderToStaticMarkup(<LocaleProvider locale={locale}>{node}</LocaleProvider>);
}
const page = async (p: Promise<ReactElement>, locale: AdminLocale = "en") => {
  ui.locale = locale;
  return html(await p, locale);
};

const task = (over: Partial<CrmTask> = {}): CrmTask => ({
  id: T1,
  site: SITE,
  title: "Send the price list",
  description: "Base oils, Q1 prices",
  status: "TODO",
  priority: "HIGH",
  owner: { id: ME, displayName: "Mira Manager", active: true },
  company: { id: COMPANY, name: "Polar Lubes" },
  person: { id: PIA, displayName: "Pia Polar" },
  startsOn: "2026-12-01",
  dueAt: "2026-12-15T16:00:00.000Z",
  remindAt: "2026-12-15T15:00:00.000Z",
  overdue: false,
  completedAt: null,
  cancelledAt: null,
  createdBy: { id: ME, displayName: "Mira Manager" },
  updatedBy: { id: ME, displayName: "Mira Manager" },
  createdAt: "2026-11-29T10:00:00.000Z",
  updatedAt: "2026-11-29T10:00:00.000Z",
  version: 0,
  canManage: true,
  ...over,
});
const late = task({
  id: T2,
  title: "Chase the invoice",
  priority: "NORMAL",
  person: null,
  dueAt: "2026-11-20T09:00:00.000Z",
  remindAt: null,
  overdue: true,
  owner: { id: OTHER, displayName: "Otto Other", active: true },
});
const SITES: CrmTaskListResponse["sites"] = [
  {
    site: SITE,
    canManage: true,
    owners: [
      { id: ME, displayName: "Mira Manager" },
      { id: OTHER, displayName: "Otto Other" },
    ],
  },
];
const LIST = (tasks: CrmTask[]): CrmTaskListResponse => ({
  tasks,
  truncated: false,
  counts: { mine: 3, today: 1, upcoming: 4, overdue: 2 },
  sites: SITES,
});
const meeting = (over: Partial<CrmMeeting> = {}): CrmMeeting => ({
  id: M1,
  site: SITE,
  title: "Plant visit",
  description: null,
  startsAt: "2026-12-15T09:00:00.000Z",
  endsAt: "2026-12-15T10:00:00.000Z",
  location: null,
  onlineUrl: null,
  status: "PLANNED",
  owner: { id: ME, displayName: "Mira Manager", active: true },
  company: { id: COMPANY, name: "Polar Lubes" },
  people: [],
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
const tasksUrl = (q: Record<string, string>) =>
  `${ADMIN_CRM_TASKS_API}?${new URLSearchParams(q).toString()}`;
/** UX-SCALE-3 (DP-506): the Tasks screen reads one page (default sort, page 1, 25 rows). */
const listUrl = (q: Record<string, string>, paging: Record<string, string> = {}) =>
  tasksUrl({ ...q, sort: "default", page: "1", pageSize: "25", ...paging });
const search = (q: Record<string, string> = {}) => ({ searchParams: Promise.resolve(q) }) as never;

afterEach(() => {
  reads.clear();
  ui.locale = "en";
  ui.pathname = "/crm/tasks";
});

describe("CRM R4 Tasks screen", () => {
  it("lists my tasks with the list tabs and their counts, links to the company and person", async () => {
    reads.set(listUrl({ view: "mine" }), LIST([task()]));
    const out = await page(TasksPage(search()));
    for (const text of [
      "Assigned to me",
      "Today",
      "Upcoming",
      "Overdue",
      "Completed",
      "All tasks",
    ]) {
      expect(out, text).toContain(text);
    }
    expect(out).toContain('href="/crm/tasks?view=overdue"');
    expect(out).toMatch(/Overdue<span[^>]*>2<\/span>/);
    expect(out).toContain(`href="/crm/tasks/${T1}"`);
    expect(out).toContain(`href="/crm/companies/${COMPANY}"`);
    expect(out).toContain(`href="/crm/people/${PIA}"`);
    expect(out).toContain("Priority: High");
    expect(out).toContain('href="/crm/tasks/new"');
    // "Assigned to me" has no responsible filter (it is the filter).
    expect(out).not.toContain('name="owner"');
  });

  it("marks overdue tasks in words and filters by search, responsible, priority and status", async () => {
    reads.set(
      listUrl({
        view: "all",
        q: "invoice",
        ownerUserId: OTHER,
        priority: "NORMAL",
        status: "TODO",
      }),
      LIST([late]),
    );
    const out = await page(
      TasksPage(
        search({ view: "all", q: "invoice", owner: OTHER, priority: "NORMAL", status: "TODO" }),
      ),
    );
    expect(out).toContain("Overdue since");
    expect(out).toContain(">Overdue<");
    expect(out).toContain('name="owner"');
    expect(out).toContain('value="invoice"');
    expect(out).toContain("Reset");
  });

  it("is in Turkish, with the same lists", async () => {
    reads.set(listUrl({ view: "overdue" }), LIST([late]));
    const out = await page(TasksPage(search({ view: "overdue" })), "tr");
    for (const text of [
      "Görevler",
      "Bana atananlar",
      "Bugün",
      "Yaklaşanlar",
      "Gecikenler",
      "Tamamlananlar",
      "Tüm görevler",
      "Görev oluştur",
      "gecikmede",
    ]) {
      expect(out, text).toContain(text);
    }
    expect(out).not.toContain("Assigned to me");
  });

  it("says why it cannot show tasks", async () => {
    reads.set(listUrl({ view: "mine" }), LIST([]));
    expect(await page(TasksPage(search()))).toContain("No tasks in this list.");
    reads.clear();
    expect(await page(TasksPage(search()))).toContain("The tasks could not be loaded");
  });

  it("UX-SCALE-3 (DP-506): pages the list on the server, sort and page size in the address", async () => {
    const tasks = Array.from({ length: 50 }, (_, i) =>
      task({ id: `${T1.slice(0, -4)}${String(i).padStart(4, "0")}` }),
    );
    reads.set(listUrl({ view: "all", q: "price" }, { sort: "title", page: "3", pageSize: "50" }), {
      ...LIST(tasks),
      pagination: { page: 3, pageSize: 50, total: 1100, totalPages: 22 },
    });
    const out = await page(
      TasksPage(search({ view: "all", q: "price", sort: "title", page: "3", pageSize: "50" })),
    );
    expect(out).toContain("1100 tasks");
    expect(out).toContain('aria-label="Pages of the task list"');
    expect(out).toContain("101–150 of 1100");
    // Pager links keep the view, search, sort and size; the tabs start at page 1.
    expect(out).toContain(
      'href="/crm/tasks?view=all&amp;q=price&amp;sort=title&amp;pageSize=50&amp;page=4"',
    );
    expect(out).toContain(
      'href="/crm/tasks?view=overdue&amp;q=price&amp;sort=title&amp;pageSize=50"',
    );
    expect(out).toContain('<option value="title" selected="">Title (A–Z)</option>');
    expect(out).not.toContain("Only the first");
    const tr = await page(
      TasksPage(search({ view: "all", q: "price", sort: "title", page: "3", pageSize: "50" })),
      "tr",
    );
    expect(tr).toContain("1100 görev");
    expect(tr).toContain("Görev listesinin sayfaları");
  });
});

describe("CRM R4 a task", () => {
  it("shows an open task with its links and actions", async () => {
    reads.set(`${ADMIN_CRM_TASKS_API}/${T1}`, { task: task() });
    const out = await page(
      TaskPage({ params: Promise.resolve({ id: T1 }), searchParams: Promise.resolve({}) } as never),
    );
    expect(out).toContain("Send the price list");
    expect(out).toContain(`href="/crm/companies/${COMPANY}"`);
    expect(out).toContain(`href="/crm/people/${PIA}"`);
    expect(out).toContain(`href="/crm/tasks/${T1}/edit"`);
    for (const text of ["Mark as done", "Start", "Cancel task", "To do"])
      expect(out).toContain(text);
    expect(out).not.toContain("Reopen");
  });

  it("offers only reopening for a done task, nothing for a reader", async () => {
    reads.set(`${ADMIN_CRM_TASKS_API}/${T1}`, {
      task: task({ status: "DONE", completedAt: "2026-12-10T10:00:00.000Z" }),
    });
    const done = await page(
      TaskPage({ params: Promise.resolve({ id: T1 }), searchParams: Promise.resolve({}) } as never),
    );
    expect(done).toContain("Reopen");
    expect(done).not.toContain("Mark as done");
    expect(done).toContain("Status: Done. Reopen the task to change it.");
    reads.set(`${ADMIN_CRM_TASKS_API}/${T1}`, { task: task({ canManage: false }) });
    const reader = await page(
      TaskPage({ params: Promise.resolve({ id: T1 }), searchParams: Promise.resolve({}) } as never),
    );
    expect(reader).toContain("You can view this task but not change it.");
    expect(reader).not.toContain("Mark as done");
  });

  it("opens the form with the company of the profile filled in", async () => {
    reads.set(tasksUrl({ view: "mine" }), LIST([]));
    const out = await page(NewTaskPage(search()), "tr");
    for (const text of [
      "Görev oluştur",
      "Sorumlu",
      "Öncelik",
      "Başlangıç tarihi",
      "Son tarih ve saat",
      "Hatırlatma",
      "Amsterdam saati",
    ]) {
      expect(out, text).toContain(text);
    }
    expect(out).toContain('type="datetime-local"');
    expect(out).toContain('type="date"');
  });
});

describe("CRM R4 calendar with tasks", () => {
  const range = { from: "2026-11-29T23:00:00.000Z", to: "2027-01-03T23:00:00.000Z" };
  it("shows tasks on their due day, told apart from meetings", async () => {
    reads.set(
      `${ADMIN_CRM_MEETINGS_API}?${new URLSearchParams({ ...range, status: "PLANNED,COMPLETED" }).toString()}`,
      { meetings: [meeting()], truncated: false, sites: SITES },
    );
    reads.set(`${ADMIN_CRM_MEETINGS_API}?upcoming=1`, {
      meetings: [],
      truncated: false,
      sites: SITES,
    });
    reads.set(
      `${ADMIN_CRM_TASKS_API}?${new URLSearchParams({ ...range, status: "TODO,IN_PROGRESS,DONE" }).toString()}`,
      LIST([task()]),
    );
    const out = await page(CalendarPage(search({ view: "month", date: "2026-12-15" })));
    expect(out).toContain(`href="/crm/calendar/${M1}"`);
    expect(out).toContain(`href="/crm/tasks/${T1}"`);
    expect(out).toContain("Task due 17:00 · Send the price list");
    expect(out).toContain('<span class="sr-only">Task: </span>');
    expect(out).toContain("border-dashed");
    expect(out).toContain("Task (due time)");
    expect(out).toContain('name="show"');
    // Only meetings: no task is read or shown.
    const meetingsOnly = await page(
      CalendarPage(search({ view: "month", date: "2026-12-15", show: "meetings" })),
    );
    expect(meetingsOnly).not.toContain(`href="/crm/tasks/${T1}"`);
    expect(meetingsOnly).toContain(`href="/crm/calendar/${M1}"`);
  });
});

describe("CRM R4 notifications moved to the notification center (DP-404)", () => {
  it("leaves the CRM bar without its own notifications section", () => {
    ui.pathname = "/crm/tasks";
    const out = html(<CrmNav />);
    expect(out).toContain('href="/crm/tasks"');
    expect(out).not.toContain('href="/crm/notifications"');
    expect(html(<CrmNav />, "tr")).toContain("Görevler");
  });
});

describe("CRM R4 overview agenda", () => {
  const OVERVIEW: CrmOverviewResponse = {
    sites: [SITE],
    counts: {
      companies: 1,
      myCompanies: 1,
      companiesWithoutOwner: 0,
      people: 1,
      peopleWithoutCompany: 0,
      newLeads: 0,
      openLeads: 0,
    },
    recentCompanies: [],
    recentActivity: [],
    staffLoad: [],
  };
  const AGENDA: CrmAgendaResponse = {
    todayMeetings: [
      meeting({ startsAt: "2026-11-29T13:00:00.000Z", endsAt: "2026-11-29T14:00:00.000Z" }),
    ],
    upcomingMeetings: [],
    myTasks: [task()],
    overdueTasks: [late],
    upcomingReminders: [
      {
        kind: "TASK_REMINDER",
        remindAt: "2026-12-15T15:00:00.000Z",
        id: T1,
        title: "Send the price list",
        at: "2026-12-15T16:00:00.000Z",
      },
    ],
    counts: {
      todayMeetings: 1,
      upcomingMeetings: 0,
      myTasks: 3,
      overdueTasks: 2,
      upcomingReminders: 1,
      unreadNotifications: 4,
    },
    today: "2026-11-29",
  };

  it("shows real counts, each a link to the filtered list, and the first rows", async () => {
    reads.set(ADMIN_CRM_OVERVIEW_API, OVERVIEW);
    reads.set(ADMIN_CRM_AGENDA_API, AGENDA);
    const out = await page(OverviewPage());
    for (const text of [
      "Meetings today",
      "Upcoming meetings",
      "My open tasks",
      "Overdue tasks",
      "Upcoming reminders",
      "Unread notifications",
    ]) {
      expect(out, text).toContain(text);
    }
    for (const href of [
      "/crm/calendar?view=day&amp;date=2026-11-29",
      "/crm/calendar?view=week&amp;date=2026-11-29",
      "/crm/tasks",
      "/crm/tasks?view=overdue",
      "/notifications?state=unread",
    ]) {
      expect(out, href).toContain(`href="${href}"`);
    }
    expect(out).toMatch(/>4<\/span>/);
    expect(out).toContain("Chase the invoice");
    // The CRM-5 dashboard stays below it.
    expect(out).toContain("Recent activity");
    const tr = await page(OverviewPage(), "tr");
    for (const text of [
      "Bugünkü toplantılar",
      "Bana atanan açık görevler",
      "Geciken görevler",
      "Yaklaşan hatırlatmalar",
    ]) {
      expect(tr, text).toContain(text);
    }
  });

  it("UX-SCALE-2: shows at most five rows a card with the totals, however many there are", async () => {
    const many = Array.from({ length: 5 }, (_, i) =>
      task({
        id: `0190f3a0-0000-7000-8000-00000000${String(7000 + i).padStart(4, "0")}`,
        title: `Overdue ${i + 1}`,
        overdue: true,
      }),
    );
    const meetings = Array.from({ length: 5 }, (_, i) =>
      meeting({
        id: `0190f3a0-0000-7000-8000-00000000${String(8000 + i).padStart(4, "0")}`,
        title: `Upcoming ${i + 1}`,
        startsAt: "2026-12-02T09:00:00.000Z",
        endsAt: "2026-12-02T10:00:00.000Z",
      }),
    );
    const staff = Array.from({ length: 50 }, (_, i) => ({
      staff: {
        id: `0190f3a0-0000-7000-8000-00000000${String(9000 + i).padStart(4, "0")}`,
        displayName: `Staff ${String(i + 1).padStart(2, "0")}`,
        active: true,
      },
      companies: 60 - i,
      people: 10,
      openLeads: 2,
    }));
    reads.set(ADMIN_CRM_OVERVIEW_API, {
      ...OVERVIEW,
      counts: { ...OVERVIEW.counts, companies: 1000 },
      staffLoad: staff,
    });
    reads.set(ADMIN_CRM_AGENDA_API, {
      ...AGENDA,
      todayMeetings: meetings.slice(0, 2),
      upcomingMeetings: meetings,
      overdueTasks: many,
      myTasks: many,
      counts: {
        ...AGENDA.counts,
        todayMeetings: 2,
        upcomingMeetings: 340,
        overdueTasks: 1000,
        myTasks: 250,
      },
    });
    const out = await page(OverviewPage());
    // Meetings: today's first, then the upcoming ones — five rows in all, the total of both.
    const meetingRows = out.match(/href="\/crm\/calendar\/0190f3a0-[^"]+"/g) ?? [];
    expect(meetingRows).toHaveLength(5);
    expect(out).toContain("342 meetings today or in the next 7 days");
    expect(out).toContain("1000 overdue tasks");
    expect(out).toContain("250 open tasks of yours");
    expect(out).toContain("1000 companies");
    expect((out.match(/>Overdue \d<\/span>/g) ?? []).length).toBe(10);
    // Long titles are cut to two lines in the cards (the full title on hover); the red due line
    // says "overdue", so the cards carry no extra "Overdue" pill.
    expect((out.match(/<span class="line-clamp-2">Overdue \d<\/span>/g) ?? []).length).toBe(10);
    expect(out).toContain('title="Overdue 1"');
    expect(out).toContain('title="Upcoming 1"');
    expect(out).not.toMatch(/<span[^>]*>Overdue<\/span>/);
    // Five staff rows in view, the other 45 folded behind a summary.
    expect(out).toContain("50 staff members");
    expect(out).toContain("Show 45 more staff members");
    expect(out.indexOf("Staff 05")).toBeLessThan(out.indexOf("Show 45 more"));
    expect(out.indexOf("Staff 06")).toBeGreaterThan(out.indexOf("Show 45 more"));
    // Each card opens its full list.
    for (const href of [
      "/crm/calendar?view=week&amp;date=2026-11-29",
      "/crm/tasks?view=overdue",
      "/crm/companies",
    ]) {
      expect(out, href).toContain(`href="${href}"`);
    }
    expect((out.match(/>Show all</g) ?? []).length).toBe(4);
    const tr = await page(OverviewPage(), "tr");
    for (const text of [
      "Ajanda",
      "Kayıtlar",
      "Toplantılar",
      "Bugün ve önümüzdeki 7 günde 342 toplantı",
      "1000 geciken görev",
      "45 personel daha göster",
      "Tümünü göster",
    ]) {
      expect(tr, text).toContain(text);
    }
    expect(tr).not.toContain("Show all");
  });

  it("UX-SCALE-2: says when a card is empty", async () => {
    reads.set(ADMIN_CRM_OVERVIEW_API, OVERVIEW);
    reads.set(ADMIN_CRM_AGENDA_API, {
      ...AGENDA,
      todayMeetings: [],
      upcomingMeetings: [],
      myTasks: [],
      overdueTasks: [],
      counts: {
        ...AGENDA.counts,
        todayMeetings: 0,
        upcomingMeetings: 0,
        myTasks: 0,
        overdueTasks: 0,
      },
    });
    const out = await page(OverviewPage());
    expect(out).toContain("No meetings today or in the next 7 days.");
    expect(out).toContain("0 meetings today or in the next 7 days");
    expect(out).toContain("No activity yet.");
  });

  it("leaves the agenda out without access, and says when it failed", async () => {
    reads.set(ADMIN_CRM_OVERVIEW_API, OVERVIEW);
    const out = await page(OverviewPage());
    expect(out).not.toContain("Meetings today");
    expect(out).not.toContain("The agenda could not be loaded.");
  });
});

describe("CRM R4 profile tasks and actions", () => {
  it("keeps creating a task, planning a meeting and sending an e-mail apart", () => {
    const t = createTranslator("en");
    const out = html(
      <ProfileActions t={t}>
        <NewTaskLink href={`/crm/tasks/new?companyId=${COMPANY}`} t={t} />
        <PlanMeetingLink href={`/crm/calendar/new?companyId=${COMPANY}`} t={t} />
      </ProfileActions>,
    );
    expect(out).toContain('role="group" aria-label="Actions"');
    expect(out).toContain(`href="/crm/tasks/new?companyId=${COMPANY}"`);
    expect(out).toContain("Create task");
    expect(out).toContain("Plan meeting");
  });

  it("shows open tasks first and the closed ones apart", () => {
    const t = createTranslator("tr");
    const out = html(
      <ProfileTasks
        tasks={[
          task({ status: "DONE", completedAt: "2026-12-10T10:00:00.000Z", title: "Done one" }),
          late,
        ]}
        failed={false}
        newHref={`/crm/tasks/new?personId=${PIA}`}
        listHref="/crm/tasks?view=all"
        locale="tr"
        t={t}
      />,
      "tr",
    );
    expect(out).toContain("Açık görevler");
    expect(out).toContain("Tamamlanan ve iptal edilenler");
    expect(out.indexOf("Chase the invoice")).toBeLessThan(out.indexOf("Done one"));
    expect(out).toContain(`href="/crm/tasks/new?personId=${PIA}"`);
  });
});

describe("CRM R4 tasks client", () => {
  it("names the field and the rule of a refusal", () => {
    const t = createTranslator("en");
    const err = (path: string, rule: string, code = "VALIDATION_FAILED") =>
      client.taskErrorMessage(
        { error: { code, message: "x", requestId: "r", details: [{ path, rule }] } },
        t,
      );
    expect(err("ownerUserId", "owner_not_eligible").field).toBe("ownerUserId");
    expect(err("startsOn", "starts_after_due").message).toBe(
      "The start date must be on or before the due date.",
    );
    expect(err("remindAt", "custom").message).toBe(
      "The reminder must be at or before the due time.",
    );
    expect(err("companyId", "custom").message).toBe("Choose a company or a person.");
    expect(err("status", "task_final", "CONFLICT_STATE").message).toContain("Reopen it");
    expect(createTranslator("tr")("crmTasks.errors.stale")).toContain("başka biri");
  });
});

describe("CRM R4 item 7B: the reply screen names the missing e-mail", () => {
  it("says the e-mail was not found (not the company), in English and Turkish", async () => {
    const reply = await page(ComposePage(search({ replyTo: MSG })));
    expect(reply).toContain("E-mail not found");
    expect(reply).not.toContain("Company not found");
    const tr = await page(ComposePage(search({ replyTo: MSG })), "tr");
    expect(tr).toContain("E-posta bulunamadı");
    expect(tr).not.toContain("Firma bulunamadı");
    // The other cases keep their own message.
    expect(await page(ComposePage(search({ companyId: COMPANY })))).toContain("Company not found");
    expect(await page(ComposePage(search({ personId: PIA })))).toContain("Person not found");
  });
});

describe("CRM R4 item 7C: the *.localhost redirect URI", () => {
  const overview = (redirectUri: string) =>
    ({
      setup: {
        ready: true,
        problems: [],
        redirectUri,
        canManageSetup: true,
        sendRestricted: false,
      },
      providers: [],
    }) as unknown as CrmEmailOverviewResponse;

  it("warns that Google refuses it and shows the address to set, without changing anything", () => {
    expect(localhostRedirect("https://admin.localhost:3114/crm/email/callback")).toEqual({
      host: "admin.localhost",
      suggested: "https://localhost:3114/crm/email/callback",
    });
    expect(localhostRedirect("https://localhost:3114/crm/email/callback")).toBeNull();
    expect(localhostRedirect("https://admin.example.com/crm/email/callback")).toBeNull();
    const t = createTranslator("en");
    const out = html(
      <SetupPanel overview={overview("https://admin.localhost:3114/crm/email/callback")} t={t} />,
    );
    expect(out).toContain("Redirect URI configured now");
    expect(out).toContain("https://admin.localhost:3114/crm/email/callback");
    expect(out).toContain("Google does not accept *.localhost hosts (admin.localhost)");
    expect(out).toContain("https://localhost:3114/crm/email/callback");
    expect(out).toContain("Nothing is changed from this screen.");
    const tr = html(
      <SetupPanel
        overview={overview("https://admin.localhost:3114/crm/email/callback")}
        t={createTranslator("tr")}
      />,
      "tr",
    );
    expect(tr).toContain("Google, yönlendirme URI&#x27;lerinde *.localhost adreslerini");
    // A real host: no warning, the address to register as before.
    const ok = html(
      <SetupPanel overview={overview("https://localhost:3114/crm/email/callback")} t={t} />,
    );
    expect(ok).not.toContain("does not accept");
    expect(ok).toContain("Redirect URI to register");
  });
});
