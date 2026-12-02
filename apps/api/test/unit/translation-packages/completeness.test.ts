// ML-ADMIN-A (DP-436): counting the completeness of a language from package units.
import { describe, expect, it } from "vitest";
import { countCompleteness } from "../../../src/translation-packages/completeness.js";

const G = "0190f2a1-0000-7000-8000-00000000a001";
const L = "0190f2a1-0000-7000-8000-00000000a002";
const C = "0190f2a1-0000-7000-8000-00000000a003";

const units = [
  { key: `cms:${G}:title`, kind: "cms" as const, current: "Titel" },
  { key: `cms:${G}:seo.title`, kind: "cms" as const, current: null },
  { key: `listing:${L}:title`, kind: "listing" as const, current: "Produkt" },
  { key: `listing:${L}:seo.title`, kind: "listing" as const, current: "SEO" },
  { key: `category:${C}:name`, kind: "category" as const, current: "Fette" },
];

describe("countCompleteness", () => {
  it("counts missing, current and outdated per kind and in total", () => {
    const r = countCompleteness(units, new Set([`listing:${L}:seo`]), new Map());
    expect(r.totals).toMatchObject({ total: 5, current: 3, outdated: 1, missing: 1 });
    expect(r.percent).toBe(60);
    const listing = r.kinds.find((k) => k.kind === "listing")!.counts;
    expect(listing).toMatchObject({ total: 2, current: 1, outdated: 1, missing: 0 });
    expect(r.kinds.map((k) => k.kind)).toEqual([
      "cms",
      "listing",
      "category",
      "spec",
      "image",
      "ui",
      "legal",
    ]);
  });

  it("marks a whole CMS group outdated, never its missing units", () => {
    const r = countCompleteness(units, new Set([`cms:${G}`]), new Map());
    const cms = r.kinds.find((k) => k.kind === "cms")!.counts;
    expect(cms).toMatchObject({ total: 2, current: 0, outdated: 1, missing: 1 });
  });

  it("counts review marks of existing texts only", () => {
    const marks = new Map([
      [`cms:${G}:title`, false],
      [`cms:${G}:seo.title`, false],
      [`category:${C}:name`, true],
    ]);
    const r = countCompleteness(units, new Set(), marks);
    expect(r.totals).toMatchObject({ reviewPending: 1, reviewed: 1 });
  });

  it("is complete when there is nothing to translate", () => {
    expect(countCompleteness([], new Set(), new Map()).percent).toBe(100);
  });
});
