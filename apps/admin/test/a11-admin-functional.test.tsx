// A1.1 admin functional package: the pure parts of DP-188 (which open form holds unsaved work),
// DP-190 (filters kept on the way into a proposal and back), DP-261 (the Language column choice of
// the lead export), DP-448 (cookie settings errors that name the row and the rule) and DP-154 (the
// unpublish events in the publication history), in English and Turkish.
import { LEAD_EXPORT_COLUMNS_PARAM } from "@dream/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { NoticeProvider } from "../components/catalog/notices";
import { xrefDraftDirty } from "../components/catalog/cross-reference-manager";
import { documentDraftDirty } from "../components/catalog/document-manager";
import { HistoryPanel } from "../components/cms/history-panel";
import { LocaleProvider } from "../components/i18n/locale-provider";
import { cookieIssueMessage, messageForIssues } from "../lib/cms-client";
import type { AdminLocale } from "../lib/i18n/config";
import { createTranslator } from "../lib/i18n/translate";
import { exportErrorMessage, exportQueryWithSeparator } from "../lib/leads-client";
import { reviewHref, reviewListHref } from "../lib/review-tabs";
import { HISTORY, HISTORY_UNPUBLISHED, HOME } from "./support/content-fixtures";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
}));

const en = createTranslator("en");
const tr = createTranslator("tr");

describe("DP-188 unsaved work in the product forms", () => {
  const x = { description: "Same grade", comparison: null };
  const draft = (d: Partial<{ description: string; comparison: string; comment: string }>) => ({
    description: "Same grade",
    comparison: "",
    comment: "",
    ...d,
  });

  it("cross-reference card: only a changed field or a written comment counts", () => {
    expect(xrefDraftDirty("view", x, draft({ comment: "x" }))).toBe(false);
    expect(xrefDraftDirty("edit", x, draft({}))).toBe(false);
    expect(xrefDraftDirty("edit", x, draft({ description: "Other" }))).toBe(true);
    expect(xrefDraftDirty("edit", x, draft({ comparison: "Lower ash" }))).toBe(true);
    expect(xrefDraftDirty("request", x, draft({ comment: "   " }))).toBe(false);
    expect(xrefDraftDirty("request", x, draft({ comment: "Checked" }))).toBe(true);
    expect(xrefDraftDirty("reason", x, draft({}))).toBe(false);
    expect(xrefDraftDirty("reason", x, draft({ comment: "Wrong grade" }))).toBe(true);
  });

  it("document card: changed details or a picked file / written note", () => {
    const doc = {
      type: "TDS" as const,
      title: "Data sheet",
      description: null,
      accessPolicy: "PUBLIC" as const,
      language: "en",
    };
    const same = { ...doc, description: "" };
    expect(
      documentDraftDirty("view", doc, { ...same, title: "x" } as never, { file: true, note: "" }),
    ).toBe(false);
    expect(documentDraftDirty("edit", doc, same as never, { file: false, note: "" })).toBe(false);
    expect(
      documentDraftDirty("edit", doc, { ...same, title: "Sheet" } as never, {
        file: false,
        note: "",
      }),
    ).toBe(true);
    expect(
      documentDraftDirty("edit", doc, { ...same, language: "nl" } as never, {
        file: false,
        note: "",
      }),
    ).toBe(true);
    expect(documentDraftDirty("upload", doc, same as never, { file: false, note: " " })).toBe(
      false,
    );
    expect(documentDraftDirty("upload", doc, same as never, { file: true, note: "" })).toBe(true);
    expect(documentDraftDirty("upload", doc, same as never, { file: false, note: "v2" })).toBe(
      true,
    );
  });
});

describe("DP-190 company review filters survive the round trip", () => {
  const id = "0b0f6a0c-5a43-4f43-9a5e-6f1d8c0f1a11";
  const filters = { q: "wax 70", category: "c1", status: "PENDING" };

  it("the row link carries the filters into the proposal", () => {
    expect(reviewHref(id, "bv", "content", filters)).toBe(
      `/company-review/${id}?site=bv&q=wax+70&category=c1&status=PENDING`,
    );
    expect(reviewHref(id, "bv", "history", filters)).toContain("&status=PENDING&tab=history");
    expect(reviewHref(id, undefined, "content")).toBe(`/company-review/${id}`);
  });

  it("the back link returns to the same filtered list", () => {
    expect(reviewListHref("bv", filters)).toBe(
      "/company-review?site=bv&q=wax+70&category=c1&status=PENDING",
    );
    expect(reviewListHref(undefined, {})).toBe("/company-review");
    expect(reviewListHref("bv", { q: "" })).toBe("/company-review?site=bv");
  });
});

describe("DP-261 lead export Language column", () => {
  it("asks for the v2 column set only when the box is ticked", () => {
    const off = exportQueryWithSeparator(`?status=NEW&${LEAD_EXPORT_COLUMNS_PARAM}=v2`, ";");
    expect(new URLSearchParams(off).has(LEAD_EXPORT_COLUMNS_PARAM)).toBe(false);
    const on = exportQueryWithSeparator("?status=NEW", ";", true);
    expect(new URLSearchParams(on).get(LEAD_EXPORT_COLUMNS_PARAM)).toBe("v2");
    expect(new URLSearchParams(on).get("status")).toBe("NEW");
  });

  it("explains a refused column choice in both languages", () => {
    const body = {
      error: {
        code: "VALIDATION_FAILED",
        message: "Validation failed.",
        requestId: "req-1",
        details: [{ path: LEAD_EXPORT_COLUMNS_PARAM, rule: "invalid" }],
      },
    };
    expect(exportErrorMessage(400, body, "en")).toMatch(/^The column choice was not accepted/);
    expect(exportErrorMessage(400, body, "tr")).toMatch(/^Kolon seçimi kabul edilmedi/);
    expect(en("leads.export.language.label")).toBe("Add a Language column");
    expect(tr("leads.export.language.label")).not.toBe(en("leads.export.language.label"));
  });
});

describe("DP-448 cookie settings errors", () => {
  const cases = [
    [{ path: "content.categories", rule: "necessary_required" }, "necessaryRequired", undefined],
    [{ path: "content.categories.2.key", rule: "duplicate" }, "duplicateCategory", 3],
    [{ path: "content.cookies.0.category", rule: "category_missing" }, "categoryMissing", 1],
    [
      { path: "content.cookies.4.category", rule: "consent_cookie_necessary" },
      "consentNecessary",
      5,
    ],
    [{ path: "content.cookies.1.name", rule: "duplicate" }, "duplicateCookie", 2],
    [{ path: "content.cookies.1.name", rule: "invalid_format" }, "cookieName", 2],
  ] as const;

  it.each(cases)("%o reads as %s with its row number", (issue, key, n) => {
    for (const t of [en, tr]) {
      const text = cookieIssueMessage(issue, t);
      expect(text).toBe(t(`content.api.cookieRules.${key}`, { n: n ?? 0 } as never));
      if (n !== undefined) expect(text).toContain(String(n));
    }
    expect(cookieIssueMessage(issue, tr)).not.toBe(cookieIssueMessage(issue, en));
  });

  it("other issues fall through to the general messages", () => {
    expect(
      cookieIssueMessage({ path: "content.cookies.0.purpose", rule: "too_big" }, en),
    ).toBeNull();
    expect(
      cookieIssueMessage({ path: "content.cookies.0.category", rule: "duplicate" }, en),
    ).toBeNull();
    const issues = [{ path: "content.cookies.3.category", rule: "consent_cookie_necessary" }];
    expect(messageForIssues("VALIDATION_FAILED", issues, en)).toContain("Cookie 4");
    expect(messageForIssues("VALIDATION_FAILED", issues, en)).not.toMatch(/check the fields/i);
  });
});

describe("DP-154 unpublish events in the publication history", () => {
  const render = (history: unknown, locale: AdminLocale) =>
    renderToStaticMarkup(
      <LocaleProvider locale={locale}>
        <NoticeProvider>
          <HistoryPanel
            pageId={HOME}
            version={4}
            dirty={false}
            canEdit
            history={history as never}
          />
        </NoticeProvider>
      </LocaleProvider>,
    );

  it("lists who took the page off the site and when, newest first", () => {
    const html = render(HISTORY_UNPUBLISHED, "en");
    // 24 Nov removal, revision 2 (20 Nov), 15 Nov removal, revision 1 (13 Nov).
    const off = "Taken off the site";
    const first = html.indexOf(off);
    const rev2 = html.indexOf("Revision 2<");
    const second = html.indexOf(off, first + 1);
    const rev1 = html.indexOf("Revision 1<");
    expect(first).toBeGreaterThanOrEqual(0);
    expect([first, rev2, second, rev1]).toEqual([first, rev2, second, rev1].sort((a, b) => a - b));
    expect(html.split(off).length - 1).toBe(2);
    expect(html).toContain("Revision 2 was live until then.");
    expect(html).not.toContain("Not published yet");
  });

  it("says the same in Turkish", () => {
    const html = render(HISTORY_UNPUBLISHED, "tr");
    expect(html.split("Siteden kaldırıldı").length - 1).toBe(2);
    expect(html).toContain("O zamana kadar 2. revizyon yayındaydı.");
    expect(html).not.toContain("Taken off the site");
  });

  it("shows no removal for a page that was never taken off", () => {
    expect(render(HISTORY, "en")).not.toContain("Taken off the site");
    expect(render({ revisions: [], unpublishes: [] }, "en")).toContain("Not published yet");
  });
});
