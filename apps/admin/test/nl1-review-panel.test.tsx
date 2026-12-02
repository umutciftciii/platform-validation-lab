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
  ...over,
});
const REVIEW: TranslationReviewResponse = {
  siteId: SITE,
  locale: "nl",
  counts: { pending: 2, reviewed: 1, edited: 1 },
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
  items: [
    item("cms", 1, { edited: true }),
    item("cms", 2, { state: "reviewed", reviewedAt: "2026-12-02T11:00:00.000Z" }),
    item("spec", 3, { missing: true }),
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
    expect(html.match(/<button[^>]*>/g)).toHaveLength(1);
    expect(html).not.toContain("Context cms 2");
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
