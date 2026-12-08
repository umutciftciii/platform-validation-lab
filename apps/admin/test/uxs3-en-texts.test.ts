// UX-SCALE-3 (DP-506): the English renders changed only where approved.
//
// catalog-pages-render, company-review-en, company-review-render, content-en and seo-en were
// recorded again with UXS3_RECORD_EN=1; the recordings they replace are kept in fixtures/uxs3-en. Against
// them, the visible text changed only in the lists that are now paged on the server:
// - Brands: the search, state and sort form replaces the client filter, the summary names the
//   active and archived brands, and the pager follows the list.
// - Review queue: the search form above the queue and the pager under it.
// - News: the search, publication and sort form above the articles, and the pager under them.
// - SEO overview: each filter names its count, the search and sort form, the pager, and
//   "N addresses match the search and filter" while a filter or search narrows the list; the rows
//   come in the API's stable order (pages and articles by address, then products), so some rows
//   moved (their text is unchanged).
// - Company review: the sort choice, the pager, "N proposals match the search and filters"
//   instead of "Showing N products of M", and the status counts follow the search and category
//   (the server counts the narrowed list); with the categories unreadable the category choice is
//   empty, and every row still names its category (the API answers it).
// Two tests were renamed ("products cannot be read" → "categories cannot be read"): the page no
// longer reads the products, only the categories. Every other render is unchanged.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");

function load(dir: string, file: string): Record<string, string> {
  return JSON.parse(
    gunzipSync(readFileSync(path.join(FIXTURES, dir, `${file}.json.gz`))).toString("utf8"),
  );
}

function text(html: string): string[] {
  return html
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/g, "")
    .split(/<[^>]+>/)
    .map((t) =>
      t
        .replaceAll("&amp;", "&")
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&quot;", '"')
        .replaceAll("&#x27;", "'")
        .trim(),
    )
    .filter(Boolean);
}

/** Multiset difference: the lines of `a` not matched by a line of `b`. */
function minus(a: string[], b: string[]): string[] {
  const left = new Map<string, number>();
  for (const l of b) left.set(l, (left.get(l) ?? 0) + 1);
  const out: string[] = [];
  for (const l of a) {
    const n = left.get(l) ?? 0;
    if (n > 0) left.set(l, n - 1);
    else out.push(l);
  }
  return out;
}

const RENAMED: Record<string, string> = {
  "says when products cannot be read": "says when categories cannot be read",
  "still renders when products cannot be read": "still renders when categories cannot be read",
};
const renamed = (key: string) =>
  Object.entries(RENAMED).reduce((k, [from, to]) => k.replace(from, to), key);

const PAGER = [/^\d+–\d+ of \d+$/, /^Per page$/, /^(25|50|100)$/];
const COUNTS = [/^\d+$/, /^\d+ pending · \d+ with changes requested · \d+ approved$/];

const AREAS: Record<
  string,
  { prefix: string[]; added: (string | RegExp)[]; removed: (string | RegExp)[] }
> = {
  "catalog-pages-render": {
    prefix: [
      "catalogue screens render (EN baseline) > global brands",
      "catalogue screens render (EN baseline) > every screen with an empty catalogue",
      "catalogue screens render (EN baseline) > review queue",
    ],
    added: [
      "Search brands",
      "State",
      "Active and archived",
      "Active only",
      "Archived only",
      "Sort",
      "Active first, by name",
      "Last changed first",
      "Most products first",
      "Apply",
      "Search",
      /^\d+ brands? · \d+ active · \d+ archived$/,
      ...PAGER,
    ],
    removed: [/^\d+ brands?$/, "Filter brands"],
  },
  "company-review-en": {
    prefix: ["company review list (EN) > "],
    added: [
      "Sort",
      "SKU, then language",
      "Product name (A–Z)",
      "Last changed first",
      "·",
      "Base Oil",
      /^\d+ proposals? match(es)? the search and filters$/,
      ...PAGER,
      ...COUNTS,
    ],
    removed: ["Base Oil", /^Showing \d+ products? of \d+$/, ...COUNTS],
  },
  "company-review-render": {
    prefix: ["company review list > "],
    added: [
      "Sort",
      "SKU, then language",
      "Product name (A–Z)",
      "Last changed first",
      /^\d+ proposals? match(es)? the search and filters$/,
      ...PAGER,
      ...COUNTS,
    ],
    removed: ["Base Oil", "Fuels", /^Showing \d+ products? of \d+$/, ...COUNTS],
  },
  "seo-en": {
    prefix: ["SEO overview (EN) > "],
    added: [
      /^(All|Needs attention|Noindex|Not published|Products|Pages & articles) \(\d+\)$/,
      "Search",
      "Sort",
      "Pages first, by address",
      "Name (A–Z)",
      "Address (A–Z)",
      "Apply",
      /^\d+ address(es)? match(es)? the search and filter$/,
      ...PAGER,
    ],
    removed: [
      /^(All|Needs attention|Noindex|Not published|Products|Pages & articles)$/,
      /^\d+ addresses · \d+ in the sitemap\. Each row opens its editor\.$/,
    ],
  },
  "content-en": {
    prefix: ["news list (EN) > "],
    added: [
      "Search articles",
      "Publication",
      "Any publication state",
      "Never published",
      "On the site",
      "Unpublished",
      "Sort",
      "Last changed first",
      "Oldest change first",
      "Title (A–Z)",
      "Apply",
      ...PAGER,
    ],
    removed: [],
  },
};

const allowed = (line: string, list: (string | RegExp)[]) =>
  list.some((p) => (typeof p === "string" ? p === line : p.test(line)));

describe("UX-SCALE-3: EN renders changed only where approved", () => {
  for (const [file, area] of Object.entries(AREAS)) {
    it(`${file}: only the paged list changed`, () => {
      const before = load("uxs3-en", file);
      // DP-513 recorded content-en again; the UX-SCALE-3 recording is kept in fixtures/dp513-en.
      const after = load(file === "content-en" ? "dp513-en" : "catalog-en", file);
      expect(Object.keys(after).sort()).toEqual(Object.keys(before).map(renamed).sort());
      let changed = 0;
      for (const [key, html] of Object.entries(before)) {
        const now = after[renamed(key)]!;
        if (now === html) continue;
        changed += 1;
        expect(
          area.prefix.some((p) => key.startsWith(p)),
          `${file}: unexpected change in "${key}"`,
        ).toBe(true);
        const was = text(html);
        const is = text(now);
        for (const line of minus(is, was))
          expect(allowed(line, area.added), `${key}: added "${line}"`).toBe(true);
        for (const line of minus(was, is))
          expect(allowed(line, area.removed), `${key}: removed "${line}"`).toBe(true);
      }
      expect(changed).toBeGreaterThan(0);
    });
  }
});
