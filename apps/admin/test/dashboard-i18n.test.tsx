// ML-12e (DP-243): the Overview (dashboard) in Turkish. Every screen and state of dashboard-en.test.tsx
// is rendered twice on the server with the same data — once in English, once with the
// `dp-admin-locale=tr` cookie (and the Turkish translator for the shared widgets) — and compared:
//   1. no English UI text is left in Turkish: a visible text equal in both languages must be data
//      (the user's name and e-mail, product names and codes, site names and domains, audit event
//      codes) or a fixed term;
//   2. the translation changes text only: the element structure, links and data-* attributes
//      are identical;
//   3. dates, greetings, relative times and numbers come from the format module in Turkish.
// ADM-1 (DP-083): the figures, recent activity and sites panel are live (no sample data).
// English itself is covered byte for byte by the EN baseline (dashboard-en.test.tsx).
import type { StaffSessionResponse } from "@dream/contracts";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocaleProvider } from "../components/i18n/locale-provider";
import type { AdminLocale } from "../lib/i18n/config";
import { createTranslator } from "../lib/i18n/translate";
import {
  BV_SITE,
  COM_SITE,
  OVERVIEW_PATH,
  PRODUCTS_ONLY,
  RECENT_AUDIT_PATH,
  auditPage,
  overview as overviewData,
} from "./support/overview-fixtures";

const ui = vi.hoisted(() => ({ locale: "en" as AdminLocale }));
const REVIEW_QUEUE = "/api/v1/admin/catalog/review-queue";
const reads = new Map<string, unknown>();
const FAIL = Symbol("fail");
const FORBIDDEN = Symbol("forbidden");
let session: StaffSessionResponse;

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (name === "dp-admin-locale" ? { value: ui.locale } : undefined),
    has: () => false,
  }),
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
const { ActivityFeed } = await import("../components/dashboard/activity-feed");
const { KpiStrip } = await import("../components/dashboard/kpi-strip");
const { ProductReviewPanel, ProductReviewSkeleton } =
  await import("../components/dashboard/product-review");
const { QuickActions, WritePageButton } = await import("../components/dashboard/quick-actions");
const { SessionCard } = await import("../components/dashboard/session-card");
const { SiteStatusPanel } = await import("../components/dashboard/site-status");

const T = { en: createTranslator("en"), tr: createTranslator("tr") } as const;

const MORNING = new Date("2026-11-24T08:05:00.000Z"); // 09:05 Amsterdam
const NOW = new Date("2026-11-24T13:30:00.000Z"); // 14:30
const iso = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000).toISOString();
const USER_ID = "0190f2a1-0000-7000-8000-000000000901";
const makeSession = (over: Partial<StaffSessionResponse> = {}): StaffSessionResponse => ({
  user: { id: USER_ID, email: "sanne.devries@fixture.invalid", displayName: "Sanne de Vries" },
  mfaVerifiedAt: iso(-60),
  stepUpValidUntil: iso(10),
  idleExpiresAt: iso(30),
  absoluteExpiresAt: iso(6 * 60 + 30),
  ...over,
});
const reviewItem = (n: number, over: Record<string, unknown> = {}) => ({
  productId: `0190f2a1-0000-7000-8000-0000000003${String(n).padStart(2, "0")}`,
  code: `PRD-${n}`,
  name: `Fixture product ${n}`,
  version: n,
  submittedAt: iso(-n * 300),
  submittedBy: { id: USER_ID, name: "Jonas Peters" },
  comment: null,
  blockingCount: 0,
  warningCount: 0,
  canReview: true,
  reviewBlockedReason: null,
  ...over,
});
const REVIEW_ITEMS = [
  reviewItem(1, { warningCount: 2 }),
  reviewItem(2, { blockingCount: 3, canReview: false }),
  reviewItem(3, { canReview: false, reviewBlockedReason: "own_change" }),
  reviewItem(4, { canReview: false, reviewBlockedReason: "no_permission", submittedBy: null }),
  reviewItem(5, { canReview: false, reviewBlockedReason: "not_in_review" }),
  reviewItem(6, { canReview: false, reviewBlockedReason: "archived" }),
];

/** Names, codes and technical terms that are the same in English and Turkish on purpose. */
const SAME_IN_BOTH = new Set([
  "dreampetroleumbv.com",
  "dreampetroleum.com",
  // Site names (SITE_SHORT) and their share of a reading ("Dream Petroleum BV 11").
  "Dream Petroleum BV",
  "Corporate",
  // ADM-1: an audit entry without a site ("Platform", the same word in Turkish).
  "Platform",
  "Sanne de Vries",
  "Jonas Peters",
  "JP", // the submitter's initials (avatar)
]);

const decode = (s: string) =>
  s
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#x27;", "'")
    .replaceAll("&nbsp;", " ");

/** Visible texts: text nodes and the attributes people read or hear. */
function texts(html: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/(?:aria-label|title|placeholder|alt)="([^"]*)"/g))
    out.push(decode(m[1] as string));
  for (const m of html.replace(/<[^>]+>/g, "\u0000").split("\u0000")) out.push(decode(m));
  return out.map((t) => t.replace(/\s+/g, " ").trim()).filter((t) => /[A-Za-z]{2,}/.test(t));
}

/** Data shown as it is: the session, the review queue and the sample people. */
function data(): string[] {
  const out: string[] = [];
  const walk = (v: unknown) => {
    if (typeof v === "string") out.push(v);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk([session, [...reads.values()]]);
  return out;
}

function isData(text: string, values: readonly string[]): boolean {
  if (SAME_IN_BOTH.has(text)) return true;
  if (values.some((d) => d === text)) return true;
  const rest = text.split(/\s*(?:·|,|:)\s*/).filter((p) => /[A-Za-z]{2,}/.test(p));
  // A site's share of a reading: its name and a number.
  const share = (p: string) => SAME_IN_BOTH.has(p.replace(/\s+[\d.,]+$/, ""));
  return (
    rest.length > 0 && rest.every((p) => SAME_IN_BOTH.has(p) || values.includes(p) || share(p))
  );
}

/** The markup without any visible text. */
function structure(html: string): string {
  return html
    .replace(/\s(?:aria-label|title|placeholder|alt)="[^"]*"/g, "")
    .replace(/>[^<]*</g, "><")
    .replace(/<!-- -->/g, "");
}

type Render = (locale: AdminLocale) => Promise<ReactElement> | ReactElement;

async function render(make: Render, locale: AdminLocale): Promise<string> {
  ui.locale = locale;
  const tree = await make(locale);
  return renderToStaticMarkup(<LocaleProvider locale={locale}>{tree}</LocaleProvider>);
}

async function compare(make: Render) {
  const en = await render(make, "en");
  const tr = await render(make, "tr");
  const enTexts = new Set(texts(en));
  const values = data();
  const left = [...new Set(texts(tr))].filter((t) => enTexts.has(t) && !isData(t, values));
  expect(left).toEqual([]);
  expect(structure(tr)).toBe(structure(en));
  return { en, tr };
}

const L = (locale: AdminLocale) => ({ t: T[locale], locale });
const page: Render = async () => (await overviewModule.default()) as ReactElement;
const panel: Render = async () => (await ProductReviewPanel({ now: NOW })) as ReactElement;

beforeEach(() => {
  reads.clear();
  session = makeSession();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  ui.locale = "en";
});

describe("Overview page (TR)", () => {
  it("translates the title", async () => {
    ui.locale = "tr";
    expect(await overviewModule.generateMetadata()).toEqual({ title: "Genel bakış" });
    ui.locale = "en";
    expect(await overviewModule.generateMetadata()).toEqual({ title: "Overview" });
  });

  it("translates the page; the date and greeting are Turkish, the name is the user's", async () => {
    vi.setSystemTime(MORNING);
    const { tr } = await compare(page);
    expect(tr).toContain("24 Kasım Salı");
    expect(tr).toContain("Günaydın, Sanne");
    expect(tr).not.toContain("Örnek veri");
    expect(tr).toContain("İnceleme kuyruğu yükleniyor");
    expect(tr).toContain("Rakamlar yükleniyor");
    vi.setSystemTime(NOW);
    expect((await compare(page)).tr).toContain("İyi günler, Sanne");
  });

  it("keeps the e-mail name and the recovery-code variant", async () => {
    session = makeSession({
      user: { id: USER_ID, email: "jonas@fixture.invalid", displayName: null },
      mfaVerifiedAt: null,
      stepUpValidUntil: null,
    });
    const { tr } = await compare(page);
    expect(tr).toContain("İyi günler, jonas");
    expect(tr).toContain("Kurtarma kodu");
    expect(tr).toContain("Bir kurtarma koduyla oturum açtınız.");
  });
});

describe("Widgets (TR)", () => {
  it("figures strip: labels, Turkish numbers, per-site shares, no access", async () => {
    reads.set(OVERVIEW_PATH, overviewData(BV_SITE, COM_SITE));
    const { tr } = await compare(async () => (await KpiStrip()) as ReactElement);
    expect(tr).toContain("Bir bakışta");
    expect(tr).toContain("Açık talepler");
    // Glossary: lead = talep; no visible Turkish text says "lead" (markup ids may).
    expect(tr.replace(/<[^>]+>/g, " ")).not.toMatch(/lead/i);
    expect(tr).toContain("1.240");
    expect(tr).toContain("2 gecikmiş · 3 sizde");
    reads.set(OVERVIEW_PATH, overviewData(PRODUCTS_ONLY));
    expect((await compare(async () => (await KpiStrip()) as ReactElement)).tr).toContain(
      "Erişim yok",
    );
    reads.set(OVERVIEW_PATH, overviewData());
    expect((await compare(async () => (await KpiStrip()) as ReactElement)).tr).toContain(
      "Rolleriniz için rakam yok",
    );
    reads.set(OVERVIEW_PATH, FAIL);
    expect((await compare(async () => (await KpiStrip()) as ReactElement)).tr).toContain(
      "Rakamlar yüklenemedi",
    );
  });

  it("activity: audit entries, relative times, outcomes and every state; event codes unchanged", async () => {
    reads.set(RECENT_AUDIT_PATH, auditPage());
    const feed = async () => (await ActivityFeed({ now: NOW })) as ReactElement;
    const { tr } = await compare(feed);
    expect(tr).toContain("Jonas Peters");
    expect(tr).toContain("cms.page_published");
    expect(tr).toContain("37 dk önce");
    expect(tr).toContain("Reddedildi");
    expect(tr).toContain("Eski personel");
    expect(tr).toContain("Denetim kaydını aç");
    reads.set(RECENT_AUDIT_PATH, auditPage([]));
    expect((await compare(feed)).tr).toContain("Henüz etkinlik yok");
    reads.set(RECENT_AUDIT_PATH, FORBIDDEN);
    expect((await compare(feed)).tr).toContain("Denetim kaydına erişiminiz yok");
    reads.set(RECENT_AUDIT_PATH, FAIL);
    expect((await compare(feed)).tr).toContain("Son etkinlikler yüklenemedi");
  });

  it("quick actions keep their links", async () => {
    const can = { content: true, products: true, meeting: true };
    const { tr } = await compare((l) => <QuickActions t={T[l]} can={can} />);
    expect(tr).toContain("Hızlı işlemler");
    for (const href of ["/content/new", "/products/new", "/leads", "/crm/calendar/new"])
      expect(tr).toContain(`href="${href}"`);
  });

  // DP-489: the masthead's "Write a page" only for a viewer who may create a page.
  it("write-a-page button: Turkish, only with content:edit", async () => {
    const site = (canEdit: boolean) => ({
      id: "0190f2a1-0000-7000-8000-000000000a01",
      key: "BV",
      name: "Dream Petroleum BV",
      locale: "en",
      canEdit,
      canPublish: false,
    });
    const button = async () => ((await WritePageButton({})) ?? <></>) as ReactElement;
    reads.set("/api/v1/admin/cms/context", { sites: [site(false), site(true)] });
    const { tr } = await compare(button);
    expect(tr).toContain("Sayfa yaz");
    expect(tr).toContain('href="/content"');
    reads.set("/api/v1/admin/cms/context", { sites: [site(false)] });
    expect((await compare(button)).tr).toBe("");
  });

  it("session card: every variant, Turkish times", async () => {
    for (const v of [
      {},
      { stepUpValidUntil: null },
      { mfaVerifiedAt: null },
      { idleExpiresAt: iso(2 * 1440) },
      { idleExpiresAt: iso(-3) },
    ] as Partial<StaffSessionResponse>[]) {
      session = makeSession(v);
      await compare((l) => <SessionCard {...L(l)} session={session} now={NOW} />);
    }
    session = makeSession();
    const { tr } = await compare((l) => <SessionCard {...L(l)} session={session} now={NOW} />);
    expect(tr).toContain("30 dk sonra");
    expect(tr).toContain("14:40 saatine kadar doğrulandı");
    expect(tr).toContain("Doğrulayıcı");
  });

  it("sites panel: each site apart; domains stay", async () => {
    reads.set(OVERVIEW_PATH, overviewData(BV_SITE, COM_SITE));
    const { tr } = await compare(async () => (await SiteStatusPanel()) as ReactElement);
    expect(tr).toContain("31 sayfadan 24 yayında");
    expect(tr).toContain("11 açık · 3 yeni");
    expect(tr).toContain("dreampetroleumbv.com");
  });
});

describe("Review queue panel (TR)", () => {
  it("translates every state with the ML-12a/b terms", async () => {
    reads.set(REVIEW_QUEUE, { items: REVIEW_ITEMS, total: 12, canApprove: true });
    const full = await compare(panel);
    expect(full.tr).toContain("İncelemede: 12");
    expect(full.tr).toContain("Fixture product 1");
    expect(full.tr).toContain("PRD-1");
    expect(full.tr).not.toContain("Fixture product 6");
    reads.set(REVIEW_QUEUE, { items: [], total: 0, canApprove: true });
    expect((await compare(panel)).tr).toContain("İnceleme bekleyen kayıt yok");
    reads.set(REVIEW_QUEUE, FORBIDDEN);
    expect((await compare(panel)).tr).toContain("Ürün kataloğuna erişiminiz yok");
    reads.set(REVIEW_QUEUE, FAIL);
    expect((await compare(panel)).tr).toContain("İnceleme kuyruğu yüklenemedi");
    expect((await compare((l) => <ProductReviewSkeleton t={T[l]} />)).tr).toContain(
      "İnceleme kuyruğu yükleniyor",
    );
  });
});

describe("Number formats (TR)", () => {
  it("writes the KPI change the Turkish way (+%4,2), English unchanged (+4.2%)", async () => {
    const { formatDelta } = await import("../lib/format");
    expect([4.2, -1, 0].map((n) => formatDelta(n, "tr"))).toEqual(["+%4,2", "−%1,0", "%0,0"]);
    expect([4.2, -1, 0].map((n) => formatDelta(n))).toEqual(["+4.2%", "−1.0%", "0.0%"]);
  });
});
