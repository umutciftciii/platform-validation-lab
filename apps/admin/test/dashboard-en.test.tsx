// ML-12e (DP-243) EN regression of the Overview (dashboard): the overview page (date, greeting per
// time of day, with and without a display name, masthead, metadata), the figures strip, recent
// activity, quick actions, the review queue panel (full, more than five, empty, no catalogue
// access, load error, skeleton), the session card (every variant), the sites panel, the [section]
// placeholder page, the console error boundary and the loading screen.
// Every render goes through support/en-baseline-render: it is compared with the HTML recorded in
// fixtures/catalog-en/dashboard-en.json.gz.
// ADM-1 (DP-083): the sample data is gone; the figures strip, recent activity and the sites panel
// read the API (support/overview-fixtures.ts), each with its loading, empty, no-access and error
// state. This file was recorded again with ADM1_RECORD_EN=1; the ML-12e recording it replaces is
// kept in fixtures/adm1-en, and test/adm1-en-texts.test.ts checks that every render of the
// unchanged widgets is identical and that no sample data is left.
// DP-489: recorded again with DP489_RECORD_EN=1 (audit sentences, capability-based actions); the
// UI-1 recording is kept in fixtures/ui1b-en and test/ui1b-en-texts.test.ts allows only those changes.
import {
  ADMIN_CRM_MEETINGS_API,
  type AdminScreenId,
  type StaffSessionResponse,
} from "@dream/contracts";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTranslator } from "../lib/i18n/translate";
import { renderToStaticMarkup } from "./support/en-baseline-render";
import {
  BV_SITE,
  COM_SITE,
  OVERVIEW_PATH,
  PRODUCTS_ONLY,
  RECENT_AUDIT_PATH,
  auditPage,
  overview as overviewData,
} from "./support/overview-fixtures";

const REVIEW_QUEUE = "/api/v1/admin/catalog/review-queue";
const CMS_CONTEXT = "/api/v1/admin/cms/context";
const CATALOG_CONTEXT = "/api/v1/admin/catalog/context";
const MEETINGS = `${ADMIN_CRM_MEETINGS_API}?upcoming=1`;
const ALL_CAN = { content: true, products: true, meeting: true } as const;
const reads = new Map<string, unknown>();
const FAIL = Symbol("fail");
const FORBIDDEN = Symbol("forbidden");
let session: StaffSessionResponse;

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, has: () => false }),
  headers: async () => new Headers(),
}));
vi.mock("../lib/server-api", () => ({
  serverRead: async (path: string, schema: { parse(v: unknown): unknown }) => {
    if (!reads.has(path)) return { ok: false, status: 404, code: "NOT_FOUND" };
    const v = reads.get(path);
    if (v === FAIL) return { ok: false, status: 500, code: "INTERNAL_ERROR" };
    if (v === FORBIDDEN) return { ok: false, status: 403, code: "FORBIDDEN" };
    return { ok: true, data: schema.parse(v) };
  },
}));
vi.mock("../lib/server-session", () => ({ requireStaffSession: async () => session }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
  usePathname: () => "/",
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

const overviewModule = await import("../app/(console)/page");
const OverviewPage = overviewModule.default;
const { default: Loading } = await import("../app/(console)/loading");
const { default: ConsoleError } = await import("../app/(console)/error");
const sectionModule = await import("../app/(console)/[section]/page");
const { ActivityFeed, ActivityFeedSkeleton } =
  await import("../components/dashboard/activity-feed");
const { KpiStrip, KpiStripSkeleton } = await import("../components/dashboard/kpi-strip");
const { ProductReviewPanel, ProductReviewSkeleton } =
  await import("../components/dashboard/product-review");
const { QuickActions, QuickActionsLive, WritePageButton } =
  await import("../components/dashboard/quick-actions");
const { SessionCard } = await import("../components/dashboard/session-card");
const { SiteStatusPanel, SiteStatusSkeleton } = await import("../components/dashboard/site-status");

const EN = createTranslator("en");
const L = { t: EN, locale: "en" } as const;

// Europe/Amsterdam is UTC+1 on these dates.
const MORNING = new Date("2026-11-24T08:05:00.000Z"); // 09:05
const AFTERNOON = new Date("2026-11-24T13:30:00.000Z"); // 14:30
const EVENING = new Date("2026-11-24T19:45:00.000Z"); // 20:45
const NOW = AFTERNOON;
const iso = (base: Date, minutes: number) =>
  new Date(base.getTime() + minutes * 60_000).toISOString();

const USER_ID = "0190f2a1-0000-7000-8000-000000000901";
const makeSession = (over: Partial<StaffSessionResponse> = {}): StaffSessionResponse => ({
  user: { id: USER_ID, email: "sanne.devries@fixture.invalid", displayName: "Sanne de Vries" },
  mfaVerifiedAt: iso(NOW, -60),
  stepUpValidUntil: iso(NOW, 10),
  idleExpiresAt: iso(NOW, 30),
  absoluteExpiresAt: iso(NOW, 6 * 60 + 30),
  ...over,
});

const reviewItem = (n: number, over: Record<string, unknown> = {}) => ({
  productId: `0190f2a1-0000-7000-8000-0000000003${String(n).padStart(2, "0")}`,
  code: `PRD-${n}`,
  name: `Fixture product ${n}`,
  version: n,
  submittedAt: iso(NOW, -n * 300),
  submittedBy: { id: USER_ID, name: "Jonas Peters" },
  comment: null,
  blockingCount: 0,
  warningCount: 0,
  canReview: true,
  reviewBlockedReason: null,
  ...over,
});

/** Every decision state of a row: ready, blocking, each blocked reason, waiting, no submitter. */
const REVIEW_ITEMS = [
  reviewItem(1, { comment: "Ready for review.", warningCount: 2 }),
  reviewItem(2, { blockingCount: 3, canReview: false }),
  reviewItem(3, { canReview: false, reviewBlockedReason: "own_change" }),
  reviewItem(4, { canReview: false, reviewBlockedReason: "no_permission", submittedBy: null }),
  reviewItem(5, { canReview: false, reviewBlockedReason: "not_in_review" }),
  reviewItem(6, { canReview: false, reviewBlockedReason: "archived" }),
  reviewItem(7, { canReview: false, reviewBlockedReason: null, submittedAt: iso(NOW, -4 * 1440) }),
];

const html = (node: ReactElement) => renderToStaticMarkup(node);

/** DP-489: the answers the create capabilities are read from (CMS, catalogue, meetings). */
function capabilities(can: { content: boolean; products: boolean; meeting: boolean }) {
  const site = { id: BV_SITE.id, key: "BV", name: "Dream Petroleum BV" };
  reads.set(CMS_CONTEXT, {
    sites: [{ ...site, locale: "en", canEdit: can.content, canPublish: false }],
  });
  reads.set(CATALOG_CONTEXT, {
    sites: [{ ...site, canEdit: can.products, canPublish: false }],
    canEditMaster: can.products,
    canApprove: false,
  });
  reads.set(MEETINGS, {
    meetings: [],
    truncated: false,
    sites: [{ site, canManage: can.meeting, owners: [] }],
  });
}
const overview = async () => html((await OverviewPage()) as ReactElement);
const reviewPanel = async (now = NOW) => html((await ProductReviewPanel({ now })) as ReactElement);
const section = (slug: string) => ({ params: Promise.resolve({ section: slug }) }) as never;

beforeEach(() => {
  reads.clear();
  session = makeSession();
});
afterEach(() => {
  vi.useRealTimers();
});

// --- Overview page ----------------------------------------------------------------------------------

describe("Overview page (EN)", () => {
  it("has its metadata title", async () => {
    expect(html(<pre>{JSON.stringify(await overviewModule.generateMetadata())}</pre>)).toContain(
      "Overview",
    );
  });

  it("greets in the morning, afternoon and evening by first name", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    for (const at of [MORNING, AFTERNOON, EVENING]) {
      vi.setSystemTime(at);
      session = makeSession();
      await overview();
    }
    vi.setSystemTime(MORNING);
    expect(await overview()).toContain("Good morning, Sanne");
    vi.setSystemTime(EVENING);
    expect(await overview()).toContain("Good evening, Sanne");
  });

  it("falls back to the e-mail name without a display name, and shows a recovery-code session", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    session = makeSession({
      user: { id: USER_ID, email: "jonas@fixture.invalid", displayName: null },
      mfaVerifiedAt: null,
      stepUpValidUntil: null,
    });
    expect(await overview()).toContain("jonas");
    // A single-word display name and an owner session.
    session = makeSession({
      user: { id: USER_ID, email: "owner@fixture.invalid", displayName: "Mehmet" },
      isSystemOwner: true,
    });
    await overview();
  });
});

// --- Figures strip (ADM-1) -------------------------------------------------------------------------

const kpis = async () => html((await KpiStrip()) as ReactElement);

describe("Figures strip (EN)", () => {
  it("adds up both sites and names each site's share", async () => {
    reads.set(OVERVIEW_PATH, overviewData(BV_SITE, COM_SITE));
    const out = await kpis();
    expect(out).toContain("At a glance");
    expect(out).toContain("Open leads");
    expect(out).toContain("1,240");
  });

  it("says No access for a module the viewer reads nowhere", async () => {
    reads.set(OVERVIEW_PATH, overviewData(PRODUCTS_ONLY));
    expect(await kpis()).toContain("No access");
  });

  it("shows the empty, error and loading states", async () => {
    reads.set(OVERVIEW_PATH, overviewData());
    expect(await kpis()).toContain("No figures for your roles");
    reads.set(OVERVIEW_PATH, FAIL);
    expect(await kpis()).toContain("The figures could not be loaded");
    expect(html(<KpiStripSkeleton t={EN} />)).toContain("Loading the figures");
  });
});

// --- Recent activity (ADM-1: the audit log) -----------------------------------------------------------

const activity = async () => html((await ActivityFeed({ now: NOW })) as ReactElement);

describe("Recent activity (EN)", () => {
  it("renders every kind of entry", async () => {
    reads.set(RECENT_AUDIT_PATH, auditPage());
    const out = await activity();
    expect(out).toContain("Open the audit log");
    expect(out).toContain("Former staff member");
    expect(out).toContain("System");
    expect(out).toContain("Denied");
  });

  it("shows its empty, no-access, error and loading states", async () => {
    reads.set(RECENT_AUDIT_PATH, auditPage([]));
    expect(await activity()).toContain("No activity yet");
    reads.set(RECENT_AUDIT_PATH, FORBIDDEN);
    expect(await activity()).toContain("No access to the audit log");
    reads.set(RECENT_AUDIT_PATH, FAIL);
    expect(await activity()).toContain("Recent activity could not be loaded");
    expect(html(<ActivityFeedSkeleton t={EN} />)).toContain("Loading recent activity");
  });
});

// --- Quick actions ----------------------------------------------------------------------------------

describe("Quick actions (EN)", () => {
  it("renders every action (the same for every role)", () => {
    expect(html(<QuickActions t={EN} can={ALL_CAN} />)).toContain("Plan a meeting");
  });

  // UI-1 (F-10): an action shows only when the session opens its screen; new leads are counted.
  it("shows only the actions of the screens the session opens, with the new leads", () => {
    const out = html(
      <QuickActions t={EN} screens={["leads", "content"]} can={ALL_CAN} newLeads={3} />,
    );
    expect(out).toContain('href="/content/new"');
    expect(out).toContain('href="/leads"');
    expect(out).not.toContain('href="/products/new"');
    expect(out).not.toContain('href="/crm/calendar/new"');
    expect(out).toContain("3 new waiting");
    expect(html(<QuickActions t={EN} screens={[]} />)).toBe("");
  });

  // DP-489 (UI-1a staging acceptance): the actions that create show only for a viewer who may
  // create (the screens' own capabilities); reading a screen is not enough.
  it("hides the actions the viewer may not create", () => {
    const none = { content: false, products: false, meeting: false };
    const hrefs = (out: string) => [...out.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
    expect(hrefs(html(<QuickActions t={EN} can={none} />))).toEqual(["/leads"]);
    expect(hrefs(html(<QuickActions t={EN} />))).toEqual(["/leads"]);
    // A read-only viewer of content and products: nothing to create, no quick action.
    expect(html(<QuickActions t={EN} screens={["content", "products"]} can={none} />)).toBe("");
    expect(
      hrefs(
        html(
          <QuickActions
            t={EN}
            screens={["content", "products", "crm"]}
            can={{ content: true, products: false, meeting: true }}
          />,
        ),
      ),
    ).toEqual(["/content/new", "/crm/calendar/new"]);
  });

  it("reads the capabilities from the screens' own answers, deny by default", async () => {
    const hrefs = async (screens?: AdminScreenId[]) =>
      [
        ...html((await QuickActionsLive({ screens })) as ReactElement).matchAll(/href="([^"]+)"/g),
      ].map((m) => m[1]);
    const write = async (screens?: AdminScreenId[]) =>
      html(((await WritePageButton({ screens })) ?? <></>) as ReactElement);
    capabilities({ content: true, products: true, meeting: true });
    expect(await hrefs()).toEqual(["/content/new", "/products/new", "/leads", "/crm/calendar/new"]);
    expect(await write()).toContain("Write a page");
    // A screen the session does not open is not asked.
    expect(await hrefs(["leads"])).toEqual(["/leads"]);
    expect(await write(["leads", "crm"])).toBe("");
    capabilities({ content: false, products: false, meeting: false });
    expect(await hrefs()).toEqual(["/leads"]);
    expect(await write()).toBe("");
    // Refused or failed answers count as "may not".
    reads.set(CMS_CONTEXT, FORBIDDEN);
    reads.set(CATALOG_CONTEXT, FAIL);
    reads.set(MEETINGS, FORBIDDEN);
    expect(await hrefs()).toEqual(["/leads"]);
    expect(await write()).toBe("");
  });
});

// --- Review queue panel -----------------------------------------------------------------------------

describe("Review queue panel (EN)", () => {
  it("lists a short queue with every decision state", async () => {
    reads.set(REVIEW_QUEUE, { items: REVIEW_ITEMS.slice(0, 4), total: 4, canApprove: true });
    expect(await reviewPanel()).toContain("Open queue");
  });

  it("shows the first five of a longer queue", async () => {
    reads.set(REVIEW_QUEUE, { items: REVIEW_ITEMS, total: 12, canApprove: false });
    expect(await reviewPanel()).toContain("12 in review");
  });

  it("shows a single item", async () => {
    reads.set(REVIEW_QUEUE, { items: REVIEW_ITEMS.slice(0, 1), total: 1, canApprove: true });
    await reviewPanel();
  });

  it("shows the empty queue", async () => {
    reads.set(REVIEW_QUEUE, { items: [], total: 0, canApprove: true });
    expect(await reviewPanel()).toContain("Nothing waiting for review");
  });

  it("shows no catalogue access, a load error and a missing endpoint", async () => {
    reads.set(REVIEW_QUEUE, FORBIDDEN);
    expect(await reviewPanel()).toContain("No access to the product catalogue");
    reads.set(REVIEW_QUEUE, FAIL);
    expect(await reviewPanel()).toContain("The review queue could not be loaded");
    reads.delete(REVIEW_QUEUE);
    await reviewPanel();
  });

  it("shows its skeleton", () => {
    expect(html(<ProductReviewSkeleton t={EN} />)).toContain("Loading the review queue");
  });
});

// --- Session card -----------------------------------------------------------------------------------

describe("Session card (EN)", () => {
  it("renders every variant", () => {
    const variants: Partial<StaffSessionResponse>[] = [
      {}, // authenticator, step-up still valid, idle in 30 min
      { stepUpValidUntil: null }, // no step-up yet
      { stepUpValidUntil: iso(NOW, -5) }, // step-up expired
      { stepUpValidUntil: NOW.toISOString() }, // step-up ending right now
      { mfaVerifiedAt: null }, // recovery code
      { mfaVerifiedAt: null, stepUpValidUntil: null },
      { idleExpiresAt: iso(NOW, 0.5) }, // under a minute
      { idleExpiresAt: iso(NOW, 2 * 60) }, // hours
      { idleExpiresAt: iso(NOW, 2 * 1440), absoluteExpiresAt: iso(NOW, 2 * 1440) }, // days
      { idleExpiresAt: iso(NOW, -3) }, // already past
      { absoluteExpiresAt: "2026-11-24T23:30:00.000Z" }, // after midnight local time
    ];
    for (const v of variants) html(<SessionCard {...L} session={makeSession(v)} now={NOW} />);
  });
});

// --- Sites panel (ADM-1) ---------------------------------------------------------------------------

const sitesPanel = async () => {
  const el = (await SiteStatusPanel()) as ReactElement | null;
  return el ? html(el) : "";
};

describe("Sites panel (EN)", () => {
  it("shows each site on its own, only the blocks it reads", async () => {
    reads.set(OVERVIEW_PATH, overviewData(BV_SITE, COM_SITE));
    const out = await sitesPanel();
    expect(out).toContain("24 of 31 published");
    expect(out).toContain("dreampetroleum.com");
    reads.set(OVERVIEW_PATH, overviewData(PRODUCTS_ONLY));
    expect(await sitesPanel()).not.toContain("Leads");
  });

  it("shows nothing without figures (the strip says why) and has a skeleton", async () => {
    reads.set(OVERVIEW_PATH, overviewData());
    expect(await sitesPanel()).toBe("");
    reads.set(OVERVIEW_PATH, FAIL);
    expect(await sitesPanel()).toBe("");
    expect(html(<SiteStatusSkeleton t={EN} />)).toContain("Loading the sites");
  });
});

// --- Placeholder section, error boundary, loading ---------------------------------------------------

describe("Console placeholders (EN)", () => {
  it("renders the placeholder page of every module not built yet, and its titles", async () => {
    // ADM-1: Sites and the audit log have their own screens; no module is left to show here.
    for (const slug of ["sites", "audit"]) {
      await expect(sectionModule.default(section(slug))).rejects.toThrow("NEXT_NOT_FOUND");
      html(<pre>{JSON.stringify(await sectionModule.generateMetadata(section(slug)))}</pre>);
    }
    // A1 (DP-117): Settings is a real page now (app/(console)/settings); its placeholder render
    // was removed from the recording (keys renumbered), its title is unchanged.
    await expect(sectionModule.default(section("settings"))).rejects.toThrow("NEXT_NOT_FOUND");
    html(<pre>{JSON.stringify(await sectionModule.generateMetadata(section("settings")))}</pre>);
    html(<pre>{JSON.stringify(await sectionModule.generateMetadata(section("nope")))}</pre>);
    await expect(sectionModule.default(section("nope"))).rejects.toThrow("NEXT_NOT_FOUND");
    await expect(sectionModule.default(section("content"))).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("renders the error boundary with and without a reference", () => {
    html(
      <ConsoleError error={Object.assign(new Error("x"), { digest: "123456" })} reset={() => {}} />,
    );
    html(<ConsoleError error={new Error("x")} reset={() => {}} />);
  });

  it("renders the loading screen", async () => {
    html((await Loading()) as ReactElement);
  });
});
