// ADM-1: the audit log (DP-070), the Sites screen (DP-316) and the Staff account actions (DP-317)
// in English and Turkish: real API data only, every state (data, empty, no access, error), filters
// and older pages through the URL, and the account actions offered exactly as the API's list says.
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocaleProvider } from "../components/i18n/locale-provider";
import type { AdminLocale } from "../lib/i18n/config";
import { BV_ID, COM_ID, auditPage } from "./support/overview-fixtures";
import { NO_ACTIONS, STAFF, STAFF_API, id, list } from "./support/staff-fixtures";

const ui = vi.hoisted(() => ({ locale: "en" as AdminLocale }));
const reads = new Map<string, unknown>();
const FAIL = Symbol("fail");
const FORBIDDEN = Symbol("forbidden");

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
vi.mock("../lib/server-session", () => ({ requireStaffSession: async () => ({}) }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
  usePathname: () => "/",
}));

const auditModule = await import("../app/(console)/audit/page");
const sitesModule = await import("../app/(console)/sites/page");
const staffModule = await import("../app/(console)/staff/page");
const { readAuditFilters, auditQuery, auditApiPath } = await import("../lib/audit-view");
const client = await import("../lib/staff-client");

const AUDIT = "/api/v1/admin/audit";
const SITES = "/api/v1/admin/sites";

async function render(make: () => Promise<unknown>, locale: AdminLocale = "en"): Promise<string> {
  ui.locale = locale;
  const tree = (await make()) as ReactElement;
  return renderToStaticMarkup(<LocaleProvider locale={locale}>{tree}</LocaleProvider>);
}
const audit = (params: Record<string, string> = {}, locale: AdminLocale = "en") =>
  render(() => auditModule.default({ searchParams: Promise.resolve(params) } as never), locale);

beforeEach(() => reads.clear());
afterEach(() => {
  ui.locale = "en";
  vi.unstubAllGlobals();
});

describe("audit log filters (lib/audit-view.ts)", () => {
  it("keeps valid values and drops malformed ones, so the API never sees a 400", () => {
    expect(
      readAuditFilters({
        site: BV_ID,
        outcome: "DENIED",
        action: " IAM. ",
        before: `2026-11-24T12:53:00.000Z_${id(9)}`,
      }),
    ).toEqual({
      site: BV_ID,
      outcome: "DENIED",
      action: "iam.",
      before: `2026-11-24T12:53:00.000Z_${id(9)}`,
    });
    expect(
      readAuditFilters({ site: "BV", outcome: "MAYBE", action: "drop table", before: "x" }),
    ).toEqual({ site: "", outcome: "", action: "", before: "" });
    expect(readAuditFilters({ site: ["platform", BV_ID] })).toMatchObject({ site: "platform" });
  });

  it("builds the API path and the page links from the filters", () => {
    const f = { site: COM_ID, outcome: "" as const, action: "cms.", before: "" };
    expect(auditApiPath(f)).toBe(`${AUDIT}?site=${COM_ID}&action=cms.`);
    expect(auditQuery({ ...f, before: "c" }, false)).toBe(`?site=${COM_ID}&action=cms.`);
    expect(auditApiPath({ site: "", outcome: "", action: "", before: "" })).toBe(AUDIT);
  });
});

describe("audit log page", () => {
  it("lists entries newest first with actor, event code, site, outcome and reason (EN, TR)", async () => {
    reads.set(AUDIT, auditPage());
    const en = await audit();
    for (const text of [
      "Audit log",
      "cms.page_published",
      "Jonas Peters",
      "Former staff member",
      "System",
      "Platform",
      "Other site",
      "Denied",
      "Failure",
      "not_allowed",
      'value="platform"',
    ])
      expect(en, text).toContain(text);
    expect(en).not.toContain("metadata");
    const tr = await audit({}, "tr");
    for (const text of ["Denetim kaydı", "Eski personel", "Reddedildi", "Başarısız", "Sistem"])
      expect(tr, text).toContain(text);
    expect(tr).not.toMatch(/>Denied<|>Former staff member</);
  });

  it("keeps the filters in the form and on the older page's link", async () => {
    const params = { site: BV_ID, outcome: "DENIED", action: "cms." };
    reads.set(`${AUDIT}?site=${BV_ID}&outcome=DENIED&action=cms.`, {
      ...auditPage(),
      nextBefore: `2026-11-24T09:11:00.000Z_${id(7)}`,
    });
    const html = await audit(params);
    expect(html).toContain(`value="cms."`);
    expect(html).toContain("Clear filters");
    expect(html).toContain(
      `href="/audit?site=${BV_ID}&amp;outcome=DENIED&amp;action=cms.&amp;before=2026-11-24T09%3A11%3A00.000Z_${id(7)}"`,
    );
    expect(html).not.toContain("Back to the newest");
  });

  it("offers the way back to the newest on an older page", async () => {
    const before = `2026-11-24T09:11:00.000Z_${id(7)}`;
    reads.set(`${AUDIT}?before=${encodeURIComponent(before)}`, auditPage());
    const html = await audit({ before });
    expect(html).toContain('href="/audit"');
    expect(html).toContain("Back to the newest");
    expect(html).not.toContain("Older entries");
  });

  it("hides the platform filter from a site-only reader", async () => {
    reads.set(AUDIT, auditPage(undefined, { platform: false, sites: [auditPage().sites[0]!] }));
    const html = await audit();
    expect(html).not.toContain('value="platform"');
    expect(html).not.toContain(`value="${COM_ID}"`);
  });

  it("shows the empty, no-access and error states", async () => {
    reads.set(AUDIT, auditPage([]));
    expect(await audit()).toContain("No audit entries match these filters.");
    reads.set(AUDIT, FORBIDDEN);
    expect(await audit({}, "tr")).toContain("Denetim kaydına erişiminiz yok");
    reads.set(AUDIT, FAIL);
    expect(await audit()).toContain("The audit log could not be loaded");
  });
});

describe("Sites page", () => {
  const SITE_LIST = {
    sites: [
      {
        id: BV_ID,
        key: "BV",
        name: "Dream Petroleum BV",
        primaryDomain: "dreampetroleumbv.com",
        defaultLocale: "en",
        publicDefaultLocale: "en",
        uiLocales: ["en", "nl"],
        // ML-ADMIN-B: missing interface keys and published form legal texts per language.
        uiMissing: { en: 0, nl: 0, tr: 12 },
        legalForms: { en: true, nl: true, tr: false },
        locales: [
          {
            locale: "en",
            enabled: true,
            public: true,
            isDefault: true,
            publicDefault: true,
            sortOrder: 0,
          },
          {
            locale: "nl",
            enabled: true,
            public: false,
            isDefault: false,
            publicDefault: false,
            sortOrder: 1,
          },
          {
            locale: "tr",
            enabled: false,
            public: false,
            isDefault: false,
            publicDefault: false,
            sortOrder: 2,
          },
        ],
      },
      {
        id: COM_ID,
        key: "CORPORATE",
        name: "Dream Petroleum",
        primaryDomain: "dreampetroleum.com",
        defaultLocale: "en",
        publicDefaultLocale: "en",
        uiLocales: ["en", "tr"],
        uiMissing: { en: 0, tr: 0 },
        legalForms: { en: true, tr: false },
        locales: [],
      },
    ],
    canManage: false,
  };

  it("shows each site's domain and languages, read-only (EN, TR)", async () => {
    reads.set(SITES, SITE_LIST);
    const en = await render(() => sitesModule.default());
    for (const text of [
      "dreampetroleumbv.com",
      'href="https://dreampetroleum.com"',
      "Source language",
      "Visitor default",
      "visitor default",
      ">source<",
      "English (en)",
      "Dutch (nl)",
      "not public",
      "switched off",
      "No languages yet",
    ])
      expect(en, text).toContain(text);
    expect(en).not.toMatch(/<form/);
    // Read-only: only the translation status of the non-source languages (site:read).
    const buttons = en.match(/<button[^>]*>/g) ?? [];
    expect(buttons).toHaveLength(2);
    expect(en).toContain('aria-label="Show the translation status of NL on Dream Petroleum BV"');
    expect(en).not.toContain("Show the translation status of EN");
    const tr = await render(() => sitesModule.default(), "tr");
    for (const text of [
      "Siteler",
      "Kaynak dil",
      "Ziyaretçi varsayılanı",
      "ziyaretçi varsayılanı",
      "public değil",
      "kapalı",
      "Henüz dil yok",
    ])
      expect(tr, text).toContain(text);
  });

  it("explains a refusal, an error and an empty list", async () => {
    reads.set(SITES, FORBIDDEN);
    expect(await render(() => sitesModule.default())).toContain(
      "Reading the sites needs a platform administrator role.",
    );
    reads.set(SITES, FAIL);
    expect(await render(() => sitesModule.default(), "tr")).toContain("Siteler yüklenemedi");
    reads.set(SITES, { sites: [], canManage: false });
    expect(await render(() => sitesModule.default())).toContain("No sites");
  });

  it("NL-1 / ML-ADMIN-A: with site:manage the language controls follow the rules (EN, TR)", async () => {
    reads.set(SITES, { ...SITE_LIST, canManage: true });
    const en = await render(() => sitesModule.default());
    // EN (source + visitor default): order only, never hidden, switched off or made default.
    expect(en).toContain('aria-label="Move EN up on Dream Petroleum BV"');
    for (const missing of [
      "Hide EN on Dream Petroleum BV",
      "Switch EN off on Dream Petroleum BV",
      "Make EN the visitor default",
      "Make NL the visitor default",
    ])
      expect(en, missing).not.toContain(missing);
    // NL (enabled, hidden, UI available): public switch and switch-off; not yet a default.
    expect(en).toContain('aria-label="Make NL public on Dream Petroleum BV"');
    expect(en).toContain(">Make public<");
    expect(en).toContain('aria-label="Switch NL off on Dream Petroleum BV"');
    // TR (switched off, no BV interface texts): open for editing only, with the reason.
    expect(en).toContain('aria-label="Open TR for editing on Dream Petroleum BV"');
    expect(en).not.toContain("Make TR public");
    // The add form per site.
    expect(en).toContain("Add a language");
    expect(en.match(/<form/g) ?? []).toHaveLength(2);
    const tr = await render(() => sitesModule.default(), "tr");
    expect(tr).toContain(">Public yap<");
    expect(tr).toContain("Dil ekle");

    // NL public: hide and make default; no switch-off while public.
    const shown = {
      ...SITE_LIST,
      canManage: true,
      sites: [
        {
          ...SITE_LIST.sites[0]!,
          locales: SITE_LIST.sites[0]!.locales.map((l) =>
            l.locale === "nl" ? { ...l, public: true } : l,
          ),
        },
      ],
    };
    reads.set(SITES, shown);
    const pub = await render(() => sitesModule.default());
    expect(pub).toContain(">Hide from visitors<");
    expect(pub).toContain('aria-label="Make NL the visitor default on Dream Petroleum BV"');
    expect(pub).not.toContain("Switch NL off");

    // NL the visitor default: EN stays the source (public, not hideable), NL cannot be hidden.
    const switched = {
      ...shown,
      sites: [
        {
          ...shown.sites[0]!,
          publicDefaultLocale: "nl",
          locales: shown.sites[0]!.locales.map((l) => ({ ...l, publicDefault: l.locale === "nl" })),
        },
      ],
    };
    reads.set(SITES, switched);
    const nl = await render(() => sitesModule.default());
    expect(nl).toContain('aria-label="Make EN the visitor default on Dream Petroleum BV"');
    expect(nl).not.toContain("Hide NL on Dream Petroleum BV");
    expect(nl).not.toContain("Hide EN on Dream Petroleum BV");
  });

  it("ML-ADMIN-A: a language without interface texts says why it cannot be made public", async () => {
    const withDe = {
      ...SITE_LIST,
      canManage: true,
      sites: [
        {
          ...SITE_LIST.sites[0]!,
          locales: [
            ...SITE_LIST.sites[0]!.locales,
            {
              locale: "de",
              enabled: true,
              public: false,
              isDefault: false,
              publicDefault: false,
              sortOrder: 30,
            },
          ],
          // ML-ADMIN-B: the API counts the German keys still missing.
          uiMissing: { ...SITE_LIST.sites[0]!.uiMissing, de: 214 },
        },
      ],
    };
    reads.set(SITES, withDe);
    const en = await render(() => sitesModule.default());
    expect(en).toContain("German (de)");
    expect(en).not.toContain("Make DE public");
    expect(en).toContain(
      "214 interface texts are still missing in this language: it can be made public once every text exists.",
    );
    expect(en).toContain("214 missing");
    expect(await render(() => sitesModule.default(), "tr")).toContain(
      "Bu dilde 214 arayüz metni hâlâ eksik: tüm metinler tamamlanınca public yapılabilir.",
    );
  });
});

describe("Staff account actions (DP-317)", () => {
  const withActions = list({
    staff: STAFF.map((p, i) =>
      i === 2
        ? { ...p, actions: { suspend: true, reactivate: false, unlock: true } }
        : i === 4
          ? { ...p, actions: { suspend: false, reactivate: true, unlock: true } }
          : { ...p, actions: NO_ACTIONS },
    ),
  });

  it("offers exactly the actions the API allows, named for the person (EN, TR)", async () => {
    reads.set(STAFF_API, withActions);
    const en = await render(() => staffModule.default());
    expect(en).toContain('aria-label="Suspend Sam Sales"');
    expect(en).toContain('aria-label="Unlock sign-in for Sam Sales"');
    expect(en).not.toContain('aria-label="Reactivate Sam Sales"');
    expect(en).toContain('aria-label="Reactivate Sid Suspended"');
    expect(en).not.toContain('aria-label="Suspend Sid Suspended"');
    expect(en.match(/aria-label="Account actions for /g)).toHaveLength(2);
    const tr = await render(() => staffModule.default(), "tr");
    expect(tr).toContain('aria-label="Sam Sales hesabını askıya al"');
    expect(tr).toContain(">Yeniden etkinleştir<");
    expect(tr).toContain(">Kilidi aç<");
  });

  it("calls the existing IAM endpoints with the reason only", async () => {
    const calls: { url: string; body: unknown }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(null, { status: 204 });
    });
    for (const action of ["suspend", "reactivate", "unlock"] as const)
      expect((await client.accountAction(id(3), action, "Paused for the audit")).ok).toBe(true);
    expect(calls).toEqual(
      ["suspend", "reactivate", "unlock"].map((a) => ({
        url: `/api/v1/admin/users/${id(3)}/${a}`,
        body: { reason: "Paused for the audit" },
      })),
    );
  });

  it("asks for a confirmation code when the API wants a step-up", async () => {
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(
          JSON.stringify({
            error: {
              code: "AUTH_STEP_UP_REQUIRED",
              message: "x",
              requestId: "r",
              details: [],
            },
          }),
          { status: 403, headers: { "content-type": "application/json" } },
        ),
    );
    const res = await client.accountAction(id(3), "suspend", "Paused for the audit");
    expect(res).toMatchObject({ ok: false, stepUp: true });
  });
});
