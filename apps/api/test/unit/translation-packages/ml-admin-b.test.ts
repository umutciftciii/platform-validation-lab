// ML-ADMIN-B (DP-437): interface texts as data (states, totals, the public gate's counts), the
// package part "ui" (exact values, placeholders) and the site/shared precedence of legal texts.
import { createHash } from "node:crypto";
import {
  LEGAL_DOCUMENTS,
  TRANSLATION_PACKAGE_FORMAT,
  TRANSLATION_PACKAGE_VERSION,
  TranslationUnitSchema,
  type TranslationPackage,
} from "@dream/contracts";
import { describe, expect, it } from "vitest";

import { publishedTextsFrom, type PublishedRow } from "../../../src/legal/published-texts.js";
import { legalUnitMaxLength } from "../../../src/translation-packages/legal-part.js";
import { planUi } from "../../../src/translation-packages/ui-part.js";
import {
  knownUiKeys,
  uiMissingCounts,
  uiPairs,
  uiState,
  uiTotals,
} from "../../../src/ui-texts/ui-texts.js";

const sha = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");
const SITE = "0190f2a1-0000-7000-8000-0000000000b1";
const id = (n: number) => `0190f2a1-0000-7000-8000-${String(n).padStart(12, "0")}`;

interface Row {
  id: string;
  siteId: string;
  locale: string;
  key: string;
  value: string;
  sourceHash: string | null;
  origin: string;
  revision: number;
  updatedAt: Date;
}

/** A fake `siteUiText.findMany` with the filters the code uses (equality, `in`). */
function fakeDb(rows: Row[]) {
  const match = (r: Row, where: Record<string, unknown>) =>
    Object.entries(where).every(([k, v]) => {
      const value = (r as unknown as Record<string, unknown>)[k];
      if (v && typeof v === "object" && "in" in (v as object)) {
        return ((v as { in: unknown[] }).in ?? []).includes(value);
      }
      return value === v;
    });
  return {
    siteUiText: {
      findMany: async (args: unknown) => {
        const { where } = args as { where: Record<string, unknown> };
        return rows.filter((r) => match(r, where)).map((r) => ({ ...r }));
      },
    },
  };
}

let n = 0;
const row = (
  locale: string,
  key: string,
  value: string,
  sourceHash: string | null = null,
): Row => ({
  id: id(++n),
  siteId: SITE,
  locale,
  key,
  value,
  sourceHash,
  origin: "seed",
  revision: 1,
  updatedAt: new Date("2026-12-02T10:00:00Z"),
});

describe("interface texts (B1/B6)", () => {
  const rows = [
    row("en", "nav.openMenu", "Open menu"),
    row("en", "catalogue.inCategory", " in {category}"),
    row("en", "contactForm.send", "Send"),
    row("de", "nav.openMenu", "Menü öffnen", sha("Open menu")),
    row("de", "catalogue.inCategory", " in {category}", sha("an older source")),
  ];
  const db = fakeDb(rows);

  it("states: missing, outdated (another source text), current; the source is always current", async () => {
    const pairs = await uiPairs(db, SITE, "en", "de");
    const by = Object.fromEntries(pairs.map((p) => [p.key, p.state]));
    expect(by).toEqual({
      "nav.openMenu": "current",
      "catalogue.inCategory": "outdated",
      "contactForm.send": "missing",
    });
    expect(uiState(pairs[0]!.source, null, true)).toBe("current");
    const totals = uiTotals("BV", pairs);
    expect(totals).toEqual({
      total: 3,
      missing: 1,
      outdated: 1,
      current: 1,
      formMissing: 1,
      percent: 33,
    });
  });

  it("a key the code no longer has is retired: kept in the database, never counted", async () => {
    const withRetired = fakeDb([
      ...rows,
      row("en", "retiredTest.label", "Old label"),
      row("de", "retiredTest.label", "Altes Label", sha("Old label")),
    ]);
    expect(knownUiKeys("BV").has("nav.openMenu")).toBe(true);
    expect(knownUiKeys("BV").has("retiredTest.label")).toBe(false);
    const pairs = await uiPairs(withRetired, SITE, "en", "de", "BV");
    expect(pairs.map((p) => p.key).sort()).toEqual(
      ["catalogue.inCategory", "contactForm.send", "nav.openMenu"].sort(),
    );
    const counts = await uiMissingCounts(withRetired, SITE, "en", ["de"], "BV");
    expect(counts.get("de")).toBe(1);
  });

  it("the gate counts missing keys per language; an unseeded site fails closed", async () => {
    const counts = await uiMissingCounts(db, SITE, "en", ["en", "de", "fr"]);
    expect(Object.fromEntries(counts)).toEqual({ en: 0, de: 1, fr: 3 });
    const empty = await uiMissingCounts(fakeDb([]), SITE, "en", ["en", "de"]);
    expect(empty.get("en")).toBe(0);
    expect(empty.get("de")).toBe(Number.MAX_SAFE_INTEGER);
  });

  it("a package unit is compared exactly and keeps its source's placeholders", async () => {
    const src = (k: string) => rows.find((r) => r.locale === "en" && r.key === k)!;
    const unit = (k: string, target: string | null, current: string | null) => ({
      key: `ui:${src(k).id}:value`,
      kind: "ui" as const,
      context: k,
      maxLength: 2000,
      multiline: false,
      source: src(k).value,
      sourceHash: sha(src(k).value),
      current,
      currentHash: current === null ? null : sha(current),
      target,
    });
    const pkg: TranslationPackage = {
      format: TRANSLATION_PACKAGE_FORMAT,
      version: TRANSLATION_PACKAGE_VERSION,
      site: { id: SITE, key: "BV" },
      sourceLocale: "en",
      targetLocale: "de",
      exportedAt: "2026-12-02T10:00:00.000Z",
      types: ["ui"],
      pages: [],
      units: [
        unit("nav.openMenu", "Menü öffnen", "Menü öffnen"),
        // the leading space is the text, not noise: an update, never "unchanged" after a trim
        unit("catalogue.inCategory", " in der Kategorie {category}", " in {category}"),
        unit("contactForm.send", "Senden {x}", null),
        { ...unit("contactForm.send", "Senden", null), key: `ui:${id(999)}:value` },
        // exported before the source changed
        {
          ...unit("contactForm.send", "Senden", null),
          source: "Send it",
          sourceHash: sha("Send it"),
        },
      ],
    };
    const plan = await planUi(
      db as never,
      { siteId: SITE, defaultLocale: "en", targetLocale: "de" },
      pkg,
    );
    const status = pkg.units.slice(0, 4).map((u) => plan.decisions.get(u.key));
    expect(status).toEqual([
      { status: "unchanged", rule: null },
      { status: "update", rule: null },
      // the last unit of a key decides (the schema refuses duplicate keys anyway)
      { status: "outdated", rule: "source_changed" },
      { status: "not_found", rule: null },
    ]);
    expect(plan.writes).toEqual([
      {
        key: "catalogue.inCategory",
        ownId: rows[4]!.id,
        revision: 1,
        value: " in der Kategorie {category}",
        sourceHash: sha(" in {category}"),
      },
    ]);
    const placeholders = await planUi(
      db as never,
      { siteId: SITE, defaultLocale: "en", targetLocale: "de" },
      { ...pkg, units: [pkg.units[2]!] },
    );
    expect(placeholders.decisions.get(pkg.units[2]!.key)).toEqual({
      status: "invalid",
      rule: "placeholders",
    });
  });
});

describe("legal texts per site (B7)", () => {
  it("every legal document's unit limit fits a package unit and never exceeds the document's", () => {
    for (const key of Object.keys(LEGAL_DOCUMENTS) as (keyof typeof LEGAL_DOCUMENTS)[]) {
      const max = legalUnitMaxLength(key);
      expect(TranslationUnitSchema.shape.maxLength.safeParse(max).success, key).toBe(true);
      expect(max).toBeLessThanOrEqual(LEGAL_DOCUMENTS[key].maxChars);
    }
    expect(legalUnitMaxLength("PRIVACY_POLICY")).toBe(20_000);
  });

  let m = 0;
  const legal = (
    p: Partial<PublishedRow> & Pick<PublishedRow, "key" | "locale" | "publishedAt">,
  ): PublishedRow => ({
    id: id(500 + ++m),
    siteId: null,
    version: `2026-12-0${m}.${p.locale}`,
    legalReview: "APPROVED",
    text: `text ${m}`,
    sections: null,
    translatesId: null,
    ...p,
  });

  it("a site's own version outranks a newer shared one; the newest wins within a scope", () => {
    const shared = legal({
      key: "CONTACT_NOTICE",
      locale: "en",
      publishedAt: new Date("2026-12-02"),
    });
    const own = legal({
      key: "CONTACT_NOTICE",
      locale: "en",
      siteId: SITE,
      publishedAt: new Date("2026-11-01"),
    });
    const ownNewer = legal({
      key: "CONTACT_NOTICE",
      locale: "en",
      siteId: SITE,
      publishedAt: new Date("2026-11-20"),
    });
    const t = publishedTextsFrom([shared, own, ownNewer]);
    expect(t.current.get("CONTACT_NOTICE|en")?.id).toBe(ownNewer.id);
    expect(publishedTextsFrom([shared]).current.get("CONTACT_NOTICE|en")?.id).toBe(shared.id);
  });
});
