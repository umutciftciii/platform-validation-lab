// DP-496: the staging preview of the legal texts under review, on the 16 real drafts.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  LEGAL_STAGING_PREVIEW_DOCUMENTS,
  LegalStagingPreviewResponseSchema,
  legalPublishRefusal,
  legalStagingPreviewDocumentOf,
  legalStagingPreviewEnabled,
  legalPreviewRepeatsTitle,
  legalStagingPreviewFrom,
  legalStagingPreviewHas,
  legalStagingPreviewLabels,
  legalStagingPreviewRoute,
  stagingPreviewText,
  type LegalStagingPreviewRow,
} from "../src/index.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../legal-drafts");
const draft = (folder: "bv" | "corporate", key: string, locale: string) =>
  readFileSync(path.join(ROOT, folder, `${key}.${locale}.txt`), "utf8").trim();
const SITES = [
  ["BV", "bv", ["en", "nl"]],
  ["CORPORATE", "corporate", ["tr", "en"]],
] as const;

describe("staging preview text (DP-496)", () => {
  it("never shows a review marker or an empty option to a visitor", () => {
    for (const [site, folder, locales] of SITES) {
      for (const locale of locales) {
        for (const key of LEGAL_STAGING_PREVIEW_DOCUMENTS) {
          const stored = draft(folder, key, locale);
          const v = stagingPreviewText(site, locale, stored);
          expect(v.text, `${site} ${key} ${locale}`).not.toMatch(/\[\[|LEGAL-REVIEW|\]\]/);
          expect(v.text).not.toMatch(/\[(COUNTRY|LAND|ÜLKE)\]/);
          expect(v.text).not.toMatch(/^(Option|Optie|Seçenek) [AB] –/m);
          // The stored words are not changed (the admin keeps the markers).
          expect(stored).toBe(draft(folder, key, locale));
        }
      }
    }
  });

  it("BV assumes a server outside the EU in Türkiye and keeps the SCC wording", () => {
    const en = stagingPreviewText("BV", "en", draft("bv", "PRIVACY_POLICY", "en"));
    expect(en.hostingAssumed).toBe(true);
    expect(en.openPoints).toBe(3);
    expect(en.text).toContain("The Site and our CRM are hosted in Türkiye.");
    expect(en.text).not.toContain("hosted within the EU");
    expect(en.text).toMatch(/Standard Contractual Clauses/);
    const nl = stagingPreviewText("BV", "nl", draft("bv", "PRIVACY_POLICY", "nl"));
    expect(nl.text).toContain("De Website en ons CRM worden gehost in Turkije.");
    expect(nl.text).not.toContain("binnen de EU gehost");
    expect(nl.text).toMatch(/Standaardcontractbepalingen/);
  });

  it("Corporate assumes a server in Türkiye and keeps the KVKK Art. 9 transfer to the B.V.", () => {
    const tr = stagingPreviewText("CORPORATE", "tr", draft("corporate", "PRIVACY_POLICY", "tr"));
    expect(tr.hostingAssumed).toBe(true);
    expect(tr.text).toContain("Sitenin ve CRM sisteminin sunucuları Türkiye'de bulunmaktadır.");
    expect(tr.text).toMatch(/KVKK md\. 9/);
    expect(tr.text).not.toContain("ülkesinde bulunmaktadır");
    const en = stagingPreviewText("CORPORATE", "en", draft("corporate", "PRIVACY_POLICY", "en"));
    expect(en.text).toContain("The servers of the Site and our CRM are located in Türkiye.");
    expect(en.text).not.toContain("server abroad");
  });

  it("drops a publication date line that has no date yet", () => {
    const v = stagingPreviewText("BV", "en", draft("bv", "COOKIE_POLICY", "en"));
    expect(v.text).not.toMatch(/Last updated:\s*$/m);
    expect(v.openPoints).toBe(1);
  });

  it("leaves a text without hosting options as it is, markers removed", () => {
    const v = stagingPreviewText("BV", "en", "A [[LEGAL-REVIEW: x]] text.\n\nSecond.");
    expect(v).toEqual({ text: "A text.\n\nSecond.", openPoints: 1, hostingAssumed: false });
  });
});

describe("staging preview of a site (DP-496)", () => {
  const BV = "0198f000-0000-7000-8000-00000000b001";
  const CORP = "0198f000-0000-7000-8000-00000000c001";
  const at = new Date("2026-12-07T10:00:00Z");
  const row = (o: Partial<LegalStagingPreviewRow>): LegalStagingPreviewRow => ({
    siteId: BV,
    key: "CONTACT_NOTICE",
    locale: "en",
    status: "DRAFT",
    version: null,
    legalReview: "REQUIRED",
    text: "Draft words.",
    sha256: "a".repeat(64),
    publishedAt: null,
    updatedAt: at,
    ...o,
  });

  it("shows the site's own draft before any published version; never a shared draft", () => {
    const p = legalStagingPreviewFrom("BV", BV, [
      row({
        siteId: null,
        status: "PUBLISHED",
        version: "2026-11-13.en",
        publishedAt: at,
        text: "Shared.",
      }),
      row({ text: "BV draft." }),
      row({ siteId: null, key: "MARKETING_CONSENT", text: "Shared draft." }),
      row({ siteId: CORP, key: "MARKETING_CONSENT", text: "Corporate draft." }),
    ]);
    expect(LegalStagingPreviewResponseSchema.safeParse(p).success).toBe(true);
    expect(p.documents).toHaveLength(1);
    expect(p.documents[0]).toMatchObject({
      key: "CONTACT_NOTICE",
      source: "draft",
      text: "BV draft.",
    });
  });

  it("falls back to the current published version; offers only the site's languages", () => {
    const p = legalStagingPreviewFrom("CORPORATE", CORP, [
      row({
        siteId: null,
        status: "PUBLISHED",
        version: "2026-11-13.en",
        publishedAt: at,
        text: "Shared.",
      }),
      row({ siteId: CORP, locale: "de", text: "German test." }),
    ]);
    expect(p.documents.map((d) => [d.locale, d.source, d.version])).toEqual([
      ["en", "published", "2026-11-13.en"],
    ]);
  });

  it("gives the privacy policy as sections", () => {
    const p = legalStagingPreviewFrom("BV", BV, [
      row({ key: "PRIVACY_POLICY", text: draft("bv", "PRIVACY_POLICY", "nl"), locale: "nl" }),
    ]);
    const doc = p.documents[0];
    expect(doc?.text).toBeNull();
    expect(doc?.sections?.length).toBeGreaterThan(3);
    expect(JSON.stringify(doc?.sections)).not.toMatch(/LEGAL-REVIEW/);
  });
});

describe("where the preview may answer (DP-496)", () => {
  it("only when switched on, and never in production or an unknown environment", () => {
    expect(legalStagingPreviewEnabled({ deployEnv: "staging", switch: "on" })).toBe(true);
    expect(legalStagingPreviewEnabled({ deployEnv: undefined, switch: "on" })).toBe(true);
    expect(legalStagingPreviewEnabled({ deployEnv: "staging", switch: undefined })).toBe(false);
    expect(legalStagingPreviewEnabled({ deployEnv: "staging", switch: "true" })).toBe(false);
    expect(legalStagingPreviewEnabled({ deployEnv: "production", switch: "on" })).toBe(false);
    expect(legalStagingPreviewEnabled({ deployEnv: "prod", switch: "on" })).toBe(false);
  });

  it("names its documents and shows the owner's TEST wording", () => {
    expect(legalStagingPreviewDocumentOf("privacy")).toBe("PRIVACY_POLICY");
    expect(legalStagingPreviewDocumentOf("cookies")).toBe("COOKIE_POLICY");
    expect(legalStagingPreviewDocumentOf("other")).toBeNull();
    expect(legalStagingPreviewLabels("tr").notice).toBe("TEST — Hukuki inceleme devam ediyor");
    expect(legalStagingPreviewLabels("en").notice).toMatch(/^TEST — /);
    expect(legalStagingPreviewLabels("nl").notice).toMatch(/^TEST — /);
    expect(legalStagingPreviewLabels("de").notice).toBe(legalStagingPreviewLabels("en").notice);
  });
});

describe("production publish gate stays closed (LEGAL-FOOTER, B8)", () => {
  const marked = draft("corporate", "PRIVACY_POLICY", "tr");
  it("refuses every draft with an open review point in production, approved or not", () => {
    for (const legalReview of ["REQUIRED", "APPROVED"] as const) {
      expect(
        legalPublishRefusal({ production: true, text: marked, legalReview, textChanged: false }),
      ).toBe("open_review_markers");
    }
  });

  it("refuses unapproved or changed words in production", () => {
    const text = "Final words.";
    expect(
      legalPublishRefusal({ production: true, text, legalReview: "REQUIRED", textChanged: false }),
    ).toBe("legal_review_required");
    expect(
      legalPublishRefusal({ production: true, text, legalReview: "APPROVED", textChanged: true }),
    ).toBe("legal_review_required");
    expect(
      legalPublishRefusal({ production: true, text, legalReview: "APPROVED", textChanged: false }),
    ).toBeNull();
  });

  it("decides nothing outside production", () => {
    expect(
      legalPublishRefusal({
        production: false,
        text: marked,
        legalReview: "REQUIRED",
        textChanged: true,
      }),
    ).toBeNull();
  });
});

// LEGAL-PREVIEW-FINAL: the proxy's real 404s and the page's one main heading.
describe("preview addresses (LEGAL-PREVIEW-FINAL)", () => {
  const all = (site: "BV" | "CORPORATE", folder: "bv" | "corporate") =>
    legalStagingPreviewFrom(
      site,
      "s",
      LEGAL_STAGING_PREVIEW_DOCUMENTS.flatMap((key) =>
        (site === "BV" ? ["en", "nl"] : ["tr", "en"]).map((locale) => ({
          siteId: "s",
          key,
          locale,
          status: "DRAFT" as const,
          version: null,
          legalReview: "REQUIRED" as const,
          text: draft(folder, key, locale),
          sha256: "a".repeat(64),
          publishedAt: null,
          updatedAt: new Date("2026-12-08T10:00:00Z"),
        })),
      ),
    );

  it("tells the site's own addresses from everything else", () => {
    expect(legalStagingPreviewRoute("/en/privacy", "BV")).toBeNull();
    expect(legalStagingPreviewRoute("/preview/catalog/x", "BV")).toBeNull();
    expect(legalStagingPreviewRoute("/preview/legalx", "BV")).toBeNull();
    // The trailing-slash 308 answers first.
    expect(legalStagingPreviewRoute("/preview/legal/en/", "BV")).toBeNull();
    expect(legalStagingPreviewRoute("/preview/legal/en", "BV")).toEqual({
      kind: "index",
      locale: "en",
    });
    expect(legalStagingPreviewRoute("/preview/legal/nl/privacy", "BV")).toEqual({
      kind: "document",
      locale: "nl",
      key: "PRIVACY_POLICY",
    });
    expect(legalStagingPreviewRoute("/preview/legal/tr/cookies", "CORPORATE")).toEqual({
      kind: "document",
      locale: "tr",
      key: "COOKIE_POLICY",
    });
  });

  it("answers 404 for another site's language, an unknown document or a deeper path", () => {
    for (const p of [
      "/preview/legal",
      "/preview/legal/tr",
      "/preview/legal/tr/privacy",
      "/preview/legal/de/privacy",
      "/preview/legal/EN/privacy",
      "/preview/legal/en/terms",
      "/preview/legal/en/PRIVACY_POLICY",
      "/preview/legal/en/privacy/x",
    ]) {
      expect(legalStagingPreviewRoute(p, "BV"), p).toEqual({ kind: "not-found" });
    }
    expect(legalStagingPreviewRoute("/preview/legal/nl/privacy", "CORPORATE")).toEqual({
      kind: "not-found",
    });
    expect(legalStagingPreviewRoute("/preview/legal/nl", "CORPORATE")).toEqual({
      kind: "not-found",
    });
  });

  it("has the 16 pages of the drafts, and none without an answer or a document", () => {
    let pages = 0;
    for (const [site, folder, locales] of SITES) {
      const preview = all(site, folder);
      for (const locale of locales) {
        expect(legalStagingPreviewHas(preview, { kind: "index", locale })).toBe(true);
        for (const key of LEGAL_STAGING_PREVIEW_DOCUMENTS) {
          const route = { kind: "document", locale, key } as const;
          expect(legalStagingPreviewHas(preview, route), `${site} ${key} ${locale}`).toBe(true);
          expect(legalStagingPreviewHas(null, route)).toBe(false);
          pages += 1;
        }
      }
      const without = { ...preview, documents: preview.documents.slice(1) };
      const gone = preview.documents[0];
      if (!gone) throw new Error("no document");
      expect(
        legalStagingPreviewHas(without, { kind: "document", locale: gone.locale, key: gone.key }),
      ).toBe(false);
      expect(legalStagingPreviewHas(preview, { kind: "not-found" })).toBe(false);
      expect(
        legalStagingPreviewHas({ ...preview, documents: [] }, { kind: "index", locale: "en" }),
      ).toBe(false);
    }
    expect(pages).toBe(16);
  });

  it("leaves out only the policy heading that repeats the page title (BV EN/NL, Corporate TR/EN)", () => {
    for (const [site, folder, locales] of SITES) {
      const preview = all(site, folder);
      for (const locale of locales) {
        const doc = preview.documents.find(
          (d) => d.key === "PRIVACY_POLICY" && d.locale === locale,
        );
        const title = legalStagingPreviewLabels(locale).documents.PRIVACY_POLICY;
        expect(doc?.sections, `${site} ${locale}`).toBeTruthy();
        expect(legalPreviewRepeatsTitle(title, doc?.sections ?? null), `${site} ${locale}`).toBe(
          true,
        );
        // Only the first section: the numbered sections keep their headings.
        expect(legalPreviewRepeatsTitle(title, doc?.sections?.slice(1) ?? null)).toBe(false);
      }
    }
    expect(legalPreviewRepeatsTitle("Privacy Policy", [{ title: "1. Who is responsible" }])).toBe(
      false,
    );
    expect(legalPreviewRepeatsTitle("Privacy Policy", [{ title: "Policy" }])).toBe(false);
    expect(legalPreviewRepeatsTitle("Privacy Policy", [{ title: "Privacy Pol" }])).toBe(false);
    expect(legalPreviewRepeatsTitle("Privacy Policy", null)).toBe(false);
    expect(legalPreviewRepeatsTitle("Privacy Policy", [])).toBe(false);
  });
});
