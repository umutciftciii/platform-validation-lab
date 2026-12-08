// UX-SCALE-1 (DP-504): the content list is paged on the server. A site with 1,000 CMS pages
// renders one page of rows (25 by default, 50 or 100 on request), the pager keeps search,
// filters, sort and page size in the address, a search or filter change starts at page 1, an
// empty result says so, and the texts exist in English and Turkish. The API is replaced by a
// whole-list fixture answered the way the API pages it (support/cms-paged.ts).
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { pagedRead } from "./support/cms-paged";
import { BV, LOCALES, publication, site, summary } from "./support/content-fixtures";
import type { AdminLocale } from "../lib/i18n/config";
import { pageWindow, readPage, readPageSize, readSearch } from "../lib/list-paging";

const CMS = "/api/v1/admin/cms";
const ui = vi.hoisted(() => ({ locale: "en" as AdminLocale }));
const reads = new Map<string, unknown>();
const requested: string[] = [];

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (name === "dp-admin-locale" ? { value: ui.locale } : undefined),
    has: () => false,
  }),
  headers: async () => new Headers(),
}));
vi.mock("../lib/server-api", () => ({
  serverRead: async (path: string, schema: { parse(v: unknown): unknown }) => {
    requested.push(path);
    const paged = pagedRead(path, (k) => reads.get(k));
    const v = paged ? paged.value : reads.get(path);
    if (v === undefined) return { ok: false, status: 404, code: "NOT_FOUND" };
    return { ok: true, data: schema.parse(v) };
  },
}));
vi.mock("../lib/server-session", () => ({ requireStaffSession: async () => ({}) }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
  usePathname: () => "/content",
  useSearchParams: () => new URLSearchParams(),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: () => {
    throw new Error("NEXT_REDIRECT");
  },
}));

const { default: ContentPage } = await import("../app/(console)/content/page");

const N = 1000;
const id = (i: number) => `0190f2a1-0000-7000-8000-${String(500_000 + i).padStart(12, "0")}`;
const bv = site("BV", { locales: LOCALES });

function seed(): void {
  reads.clear();
  requested.length = 0;
  reads.set(`${CMS}/context`, { sites: [bv] });
  reads.set(`${CMS}/sites/${BV}/pages`, {
    site: bv,
    items: Array.from({ length: N }, (_, i) => {
      const n = String(i + 1).padStart(4, "0");
      return summary({
        id: id(i),
        kind: "TEMPLATE",
        templateKey: "standard",
        path: `/uxs-p${n}`,
        title: `UXS Page ${n}`,
        updatedAt: new Date(Date.parse("2026-01-01T00:00:00Z") + i * 60_000).toISOString(),
        publication: i % 10 === 0 ? publication({ pageVersion: 1 }) : null,
        translations: [],
      });
    }),
  });
}

async function render(q: Record<string, string>): Promise<string> {
  const el = (await ContentPage({
    searchParams: Promise.resolve(q),
  } as never)) as ReactElement;
  return renderToStaticMarkup(el);
}

const rowLinks = (html: string) => html.match(/href="\/content\/0190f2a1-[^"?]+\?site=bv"/g) ?? [];
const decode = (s: string) => s.replace(/&amp;/g, "&");

beforeEach(() => {
  ui.locale = "en";
  seed();
});

describe("UX-SCALE-1: the paged content list", () => {
  it("reads one page of 25 by default and renders only those rows", async () => {
    const html = await render({ site: "bv" });
    const read = requested.find((p) => p.includes("/pages?"));
    expect(read).toBe(`${CMS}/sites/${BV}/pages?type=page&sort=path&page=1&pageSize=25`);
    expect(rowLinks(html)).toHaveLength(25);
    expect(html).toContain("1000 pages");
    expect(html).toContain("1–25 of 1000");
    expect(html).toContain('aria-current="page"');
    // The last page and a gap, not 40 page links.
    expect(decode(html)).toContain('href="/content?site=bv&page=40"');
    expect(decode(html)).not.toContain('href="/content?site=bv&page=20"');
  });

  it("keeps search, filters, sort and page size in the pager links", async () => {
    const html = decode(
      await render({
        site: "bv",
        q: "uxs",
        status: "draft",
        sort: "title",
        page: "3",
        pageSize: "50",
      }),
    );
    expect(requested.find((p) => p.includes("/pages?"))).toBe(
      `${CMS}/sites/${BV}/pages?type=page&sort=title&page=3&pageSize=50&q=uxs&status=draft`,
    );
    expect(rowLinks(html)).toHaveLength(50);
    expect(html).toContain("900 matching pages");
    expect(html).toContain("101–150 of 900");
    expect(html).toContain(
      'href="/content?site=bv&q=uxs&status=draft&sort=title&pageSize=50&page=2"',
    );
    expect(html).toContain(
      'href="/content?site=bv&q=uxs&status=draft&sort=title&pageSize=50&page=4"',
    );
    // A page size change starts at page 1 (no page parameter) and keeps the filters.
    expect(html).toContain('href="/content?site=bv&q=uxs&status=draft&sort=title&pageSize=100"');
    // The filter form starts at page 1 too: it sends no page, only the page size it keeps.
    expect(html).toMatch(/<form[^>]*action="\/content"/);
    expect(html).not.toMatch(/<input[^>]*name="page"/);
    expect(html).toMatch(/<input type="hidden" name="pageSize" value="50"\/>/);
    expect(html).toContain("Clear filters");
  });

  it("renders at most 100 rows, the last page short", async () => {
    const html = await render({ site: "bv", pageSize: "100", page: "10" });
    expect(rowLinks(html)).toHaveLength(100);
    expect(html).toContain("901–1000 of 1000");
    const odd = await render({ site: "bv", pageSize: "100", q: "uxs-p00" });
    expect(rowLinks(odd)).toHaveLength(99);
  });

  it("falls back to defaults for a bad page or size in the address", async () => {
    await render({ site: "bv", page: "-4", pageSize: "1000", sort: "evil", status: "x" });
    expect(requested.find((p) => p.includes("/pages?"))).toBe(
      `${CMS}/sites/${BV}/pages?type=page&sort=path&page=1&pageSize=25`,
    );
  });

  it("says when nothing matches and offers to clear", async () => {
    const html = await render({ site: "bv", q: "no-such-page" });
    expect(html).toContain("No pages match these filters");
    expect(rowLinks(html)).toHaveLength(0);
    expect(decode(html)).toContain('href="/content?site=bv"');
  });

  it("shows the load error when the list fails", async () => {
    reads.delete(`${CMS}/sites/${BV}/pages`);
    const html = await render({ site: "bv" });
    expect(html).toContain("The page list could not be loaded");
  });

  it("renders the pager and filters in Turkish", async () => {
    ui.locale = "tr";
    const html = await render({ site: "bv", page: "2" });
    expect(html).toContain("1000 kayıttan 26–50");
    expect(html).toContain("Sayfa başına");
    expect(html).toContain("Sayfa 2 / 40");
    expect(html).toContain("Sayfalarda ara");
    expect(html).toContain("Tüm yayın durumları");
    expect(html).toContain("Uygula");
    expect(html).not.toContain("Per page");
  });
});

describe("UX-SCALE: list paging helpers", () => {
  it("reads page and page size from the address safely", () => {
    expect(readPage({ page: "7" })).toBe(7);
    expect(readPage({ page: "0" })).toBe(1);
    expect(readPage({ page: "1e3" })).toBe(1);
    expect(readPage({ page: ["2", "3"] })).toBe(1);
    expect(readPageSize({ pageSize: "50" })).toBe(50);
    expect(readPageSize({ pageSize: "30" })).toBe(25);
    expect(readSearch({ q: "  oil  " })).toBe("oil");
    expect(readSearch({ q: "x".repeat(300) })).toHaveLength(100);
  });

  it("windows the page numbers", () => {
    expect(pageWindow(1, 1)).toEqual([1]);
    expect(pageWindow(1, 5)).toEqual([1, 2, null, 5]);
    expect(pageWindow(3, 5)).toEqual([1, 2, 3, 4, 5]);
    expect(pageWindow(6, 20)).toEqual([1, null, 5, 6, 7, null, 20]);
    expect(pageWindow(20, 20)).toEqual([1, null, 19, 20]);
  });
});
