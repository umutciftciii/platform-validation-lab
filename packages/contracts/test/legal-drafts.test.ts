// LEGAL-FOOTER: the prepared BV and Corporate legal drafts (packages/contracts/legal-drafts).
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  LEGAL_DRAFT_LOCALES,
  legalDraftFromFile,
  legalDraftOpenPoints,
  legalDraftProblem,
  openReviewMarkers,
  planLegalDrafts,
  type LegalDraft,
} from "../src/index.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../legal-drafts");

function load(): LegalDraft[] {
  const out: LegalDraft[] = [];
  for (const folder of readdirSync(ROOT)) {
    for (const file of readdirSync(path.join(ROOT, folder))) {
      const d = legalDraftFromFile(
        folder,
        file,
        readFileSync(path.join(ROOT, folder, file), "utf8"),
      );
      if (!d) throw new Error(`unexpected file ${folder}/${file}`);
      out.push(d);
    }
  }
  return out;
}

const drafts = load();
const find = (site: string, key: string, locale: string) =>
  drafts.find((d) => d.site === site && d.key === key && d.locale === locale);

describe("LEGAL-FOOTER legal drafts", () => {
  it("has the four texts per site in each language of its source document", () => {
    for (const site of ["BV", "CORPORATE"] as const) {
      for (const locale of LEGAL_DRAFT_LOCALES[site]) {
        for (const key of [
          "PRIVACY_POLICY",
          "COOKIE_POLICY",
          "MARKETING_CONSENT",
          "CONTACT_NOTICE",
        ]) {
          expect(find(site, key, locale), `${site} ${key} ${locale}`).toBeDefined();
        }
      }
    }
    expect(drafts).toHaveLength(16);
  });

  it("passes every rule of the API's draft save", () => {
    for (const d of drafts)
      expect(legalDraftProblem(d), `${d.site} ${d.key} ${d.locale}`).toBeNull();
  });

  it("keeps the hosting-country options open and marked, never chosen", () => {
    for (const [site, locales] of [
      ["BV", ["en", "nl"]],
      ["CORPORATE", ["tr", "en"]],
    ] as const) {
      for (const locale of locales) {
        const d = find(site, "PRIVACY_POLICY", locale)!;
        expect(d.text).toMatch(/Opti(on|e) A|Seçenek A/);
        expect(d.text).toMatch(/Opti(on|e) B|Seçenek B/);
        const points = legalDraftOpenPoints(d).join(" | ");
        expect(points).toMatch(/hosting country|land van de server|sunucu ülkesi/);
        expect(points).toMatch(
          /Standard Contractual|Standaardcontract|standart sözleşme|standard contracts/,
        );
      }
    }
  });

  it("names no cookie the sites do not set (session, CSRF or language cookies)", () => {
    for (const d of drafts.filter((x) => x.key === "COOKIE_POLICY")) {
      expect(d.text).not.toMatch(
        /to be filled|in te vullen|Geliştirici dolduracak|\[duration\]|\[termijn\]|\[süre\]/,
      );
      expect(d.text).not.toMatch(
        /CSRF|Keeping your session|Oturumun sürdürülmesi|taalkeuze|language/i,
      );
    }
  });

  it("marks Corporate's no-analytics statements as valid only while GA4 stays off", () => {
    for (const locale of ["tr", "en"]) {
      expect(legalDraftOpenPoints(find("CORPORATE", "COOKIE_POLICY", locale)!).join()).toMatch(
        /GA4/,
      );
      expect(legalDraftOpenPoints(find("CORPORATE", "PRIVACY_POLICY", locale)!).join()).toMatch(
        /GA4/,
      );
    }
  });

  it("reads the markers and plans only new drafts", () => {
    expect(openReviewMarkers("a [[LEGAL-REVIEW: x ]] b [[LEGAL-REVIEW:y]]")).toEqual(["x", "y"]);
    expect(openReviewMarkers("[LEGAL REVIEW] [COUNTRY]")).toEqual([]);
    const plan = planLegalDrafts(drafts, (d) => d.site === "BV" && d.key === "PRIVACY_POLICY");
    expect(plan.skip.map((s) => `${s.draft.locale}:${s.reason}`)).toEqual([
      "en:draft_exists",
      "nl:draft_exists",
    ]);
    expect(plan.create).toHaveLength(14);
    expect(legalDraftFromFile("bv", "README.md", "x")).toBeNull();
    expect(legalDraftFromFile("other", "PRIVACY_POLICY.en.txt", "x")).toBeNull();
  });
});
