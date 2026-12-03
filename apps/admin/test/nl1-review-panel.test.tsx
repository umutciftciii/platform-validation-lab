// NL-1 (DP-431): the "AI drafts waiting for review" panel of Admin > Translations (EN, TR): counts
// per kind, the "Mark reviewed" button only where the API says the user may, the waiting texts with
// their "edited" and "no longer live" badges.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { TranslationReviewResponse } from "@dream/contracts";
import { LocaleProvider } from "../components/i18n/locale-provider";
import { ReviewPanel } from "../components/translations/review-panel";
import type { AdminLocale } from "../lib/i18n/config";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
  usePathname: () => "/translations",
}));

const SITE = "01a2323d-4741-737d-9254-a78dc395bcf3";
const item = (
  kind: TranslationReviewResponse["items"][number]["kind"],
  n: number,
  over: Partial<TranslationReviewResponse["items"][number]> = {},
): TranslationReviewResponse["items"][number] => ({
  key: `${kind}:${SITE.slice(0, -1)}${n}:title`,
  kind,
  entityId: `${SITE.slice(0, -1)}${n}`,
  field: "title",
  context: `Context ${kind} ${n}`,
  origin: "ai_draft",
  state: "pending",
  edited: false,
  missing: false,
  importedAt: "2026-12-02T10:00:00.000Z",
  reviewedAt: null,
  source: `Source ${kind} ${n}`,
  current: `Bron ${kind} ${n}`,
  currentHash: "a".repeat(64),
  maxLength: 200,
  multiline: false,
  sourceChanged: false,
  importedBy: { id: SITE, name: "Importer" },
  reviewedBy: null,
  ...over,
});
const REVIEW: TranslationReviewResponse = {
  siteId: SITE,
  locale: "nl",
  sourceLocale: "en",
  counts: { pending: 2, reviewed: 1, edited: 1, sourceChanged: 1, missing: 1 },
  byKind: { cms: { pending: 1, reviewed: 1 }, spec: { pending: 1, reviewed: 0 } },
  canMark: {
    cms: true,
    listing: true,
    category: true,
    spec: false,
    image: false,
    ui: false,
    legal: false,
  },
  canPublish: { cms: true, listing: false },
  items: [
    item("cms", 1, { edited: true, sourceChanged: true }),
    item("cms", 2, {
      state: "reviewed",
      reviewedAt: "2026-12-02T11:00:00.000Z",
      reviewedBy: { id: SITE, name: "Reviewer" },
    }),
    item("spec", 3, { missing: true, source: null, current: null }),
  ],
  entities: [
    {
      type: "cms_page",
      id: `${SITE.slice(0, -1)}1`,
      pageId: SITE,
      label: "Home NL",
      publication: "changes",
      draftVersion: 3,
      publicationVersion: 1,
    },
  ],
};
const render = (locale: AdminLocale) =>
  renderToStaticMarkup(
    <LocaleProvider locale={locale}>
      <ReviewPanel siteName="Dream Petroleum BV" review={REVIEW} />
    </LocaleProvider>,
  );

describe("NL-1 review panel", () => {
  it("shows the counts, the waiting texts and marks only what the user may (EN)", () => {
    const html = render("en");
    for (const text of [
      "AI drafts waiting for review — Dream Petroleum BV · NL",
      "2 waiting for review",
      "1 reviewed",
      "1 edited since import",
      "CMS pages, menus and SEO",
      "Specification names",
      "Mark 1 reviewed",
      "Context cms 1",
      "Context spec 3",
      ">edited<",
      ">no longer live<",
    ])
      expect(html, text).toContain(text);
    // spec: no edit permission → no button; the reviewed CMS text is not listed as waiting.
    // Buttons: "Mark 1 reviewed" (CMS), the waiting CMS text's "Correct" and "Mark reviewed",
    // the page's "Publish changes" and "Unpublish".
    expect(html.match(/<button[^>]*>/g)).toHaveLength(5);
    expect(html).not.toContain("Context cms 2");
  });

  it("ML-ADMIN-D: source and translation side by side, badges, progress and publication", () => {
    const html = render("en");
    for (const text of [
      "Source (EN)",
      "Translation (NL)",
      "Source cms 1",
      "Bron cms 1",
      ">source changed<",
      "1 source changed since",
      "33% reviewed (1 of 3)",
      "AI draft imported by Importer",
      "Home NL",
      "Unpublished changes",
      "Publish changes",
      "1 text not reviewed",
      "Review and correct",
    ])
      expect(html, text).toContain(text);
    // Only the waiting text the user may mark has a checkbox (plus "select this page").
    expect(html.match(/type="checkbox"/g)).toHaveLength(2);
    expect(html).toContain('lang="nl"');
  });

  it("ML-ADMIN-D: no publish buttons without content:publish; reviewed rows name the reviewer", () => {
    const html = renderToStaticMarkup(
      <LocaleProvider locale="tr">
        <ReviewPanel
          siteName="Dream Petroleum BV"
          review={{ ...REVIEW, canPublish: { cms: false, listing: false } }}
        />
      </LocaleProvider>,
    );
    expect(html).not.toContain("Değişiklikleri yayımla");
    expect(html).not.toContain("Yayından kaldır");
    expect(html).toContain("Yayımlanmamış değişiklik var");
    expect(html).toContain("İncele ve düzelt");
    expect(html).toContain("kaynak değişti");
  });

  it("speaks Turkish", () => {
    const html = render("tr");
    for (const text of [
      "İnceleme bekleyen AI taslakları — Dream Petroleum BV · NL",
      "2 inceleme bekliyor",
      "Teknik özellik adları",
      "1 metni incelendi işaretle",
    ])
      expect(html, text).toContain(text);
  });
});
