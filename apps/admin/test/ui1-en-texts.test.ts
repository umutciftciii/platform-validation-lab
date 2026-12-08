// UI-1 (DP-483): the English renders changed only where approved.
//
// Every EN render test was recorded again with UI1_RECORD_EN=1; the recording it replaces is kept
// in fixtures/ui1-en. Against it, the only changes are:
// - F-01 to F-04: the design system's type styles (type-page-title, type-section-title, text-body,
//   text-caption, text-micro, …) and the control height (h-control) replace free text sizes and
//   h-10. Classes only: with every class attribute removed, these renders are byte for byte the same;
// - the overview (dashboard-en), with its texts kept apart from the markup:
//   - F-10: the quick actions are Write a page, Add a product, Answer leads and Plan a meeting
//     (the data sheet, colleague and audit log actions are gone; the audit log keeps its link in
//     the recent activity card and the menu);
//   - F-14: an audit entry reads as a sentence; its event code is still there (the tooltip);
//   - F-08: each figure's per-site share bar is named "Per site: …";
//   - one new test (quick actions per screen) adds its renders.
// Nothing else was added, removed or reworded.
// DP-489: dashboard-en was recorded again; the UI-1 recording this test checks is kept in
// fixtures/ui1b-en (test/ui1b-en-texts.test.ts checks the DP-489 changes against it).
// LEGAL-FOOTER: content-en and leads-en were recorded again; their UI-1 recordings are kept in
// fixtures/lf-en (test/lf-en-texts.test.ts checks the LEGAL-FOOTER changes against them).
import { readFileSync, readdirSync } from "node:fs";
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

const withoutClasses = (html: string) => html.replace(/ class="[^"]*"/g, "");

const decode = (s: string) =>
  s
    .replaceAll("&quot;", '"')
    .replaceAll("&#x27;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");

/** The visible texts of a render and its titles and accessible names, in order, without repeats. */
function texts(html: string): string[] {
  const out = new Set<string>();
  for (const m of html.matchAll(/(?:title|aria-label|placeholder|alt)="([^"]*)"/g))
    out.add(decode(m[1]!));
  for (const part of html.replace(/<[^>]+>/g, "\u0000").split("\u0000")) {
    const text = decode(part).trim();
    if (text) out.add(text);
  }
  return [...out];
}

/**
 * Where the UI-1 recording of a file is now (DP-489 recorded dashboard-en again, LEGAL-FOOTER
 * content-en and leads-en, UX-SCALE-3 the brand, company review and SEO lists).
 */
const UXS3 = new Set([
  "catalog-pages-render",
  "company-review-en",
  "company-review-render",
  "seo-en",
]);
const UI1 = (file: string) =>
  file === "dashboard-en"
    ? "ui1b-en"
    : file === "content-en" || file === "leads-en"
      ? "lf-en"
      : UXS3.has(file)
        ? "uxs3-en"
        : "catalog-en";

const FILES = readdirSync(path.join(FIXTURES, "ui1-en"))
  .filter((f) => f.endsWith(".json.gz"))
  .map((f) => f.replace(/\.json\.gz$/, ""));

const QUICK_BEFORE = [
  "Update a data sheet",
  "Product specifications",
  "Invite a colleague",
  "Staff account and role",
  "Open the audit log",
  "Who changed what, when",
];
const QUICK_AFTER = [
  "Add a product",
  "New product master",
  "Answer leads",
  "Open requests",
  "Plan a meeting",
  "CRM calendar",
];
const NEW_TEST = "Quick actions (EN) > shows only the actions of the screens the session opens";

describe("UI-1: EN renders changed only where approved", () => {
  it("records the same files", () => {
    expect(FILES.length).toBeGreaterThan(0);
    for (const file of FILES) expect(() => load("catalog-en", file), file).not.toThrow();
  });

  it.each(FILES.filter((f) => f !== "dashboard-en"))("%s: only classes changed", (file) => {
    const before = load("ui1-en", file);
    const after = load(UI1(file), file);
    expect(Object.keys(after).sort()).toEqual(Object.keys(before).sort());
    for (const key of Object.keys(before))
      expect(withoutClasses(after[key]!), key).toBe(withoutClasses(before[key]!));
  });

  it("dashboard-en: only the approved texts changed", () => {
    const before = load("ui1-en", "dashboard-en");
    const after = load(UI1("dashboard-en"), "dashboard-en");
    const added = Object.keys(after).filter((k) => !(k in before));
    expect(Object.keys(before).filter((k) => !(k in after))).toEqual([]);
    expect(added.length).toBeGreaterThan(0);
    for (const key of added) expect(key.startsWith(NEW_TEST), key).toBe(true);

    for (const key of Object.keys(before)) {
      const was = texts(before[key]!);
      const now = texts(after[key]!);
      const gone = was.filter((t) => !now.includes(t));
      const fresh = now.filter((t) => !was.includes(t));
      if (gone.length) {
        // Only the quick actions were replaced.
        expect(gone, key).toEqual(QUICK_BEFORE);
        expect(fresh, key).toEqual(QUICK_AFTER);
        continue;
      }
      for (const text of fresh) {
        const approved =
          text.startsWith("Per site: ") ||
          // An audit sentence: its code stays as the tooltip (title) of the same render.
          /^[a-z][a-z -]+$/.test(text);
        expect(approved, `${key}: ${text}`).toBe(true);
      }
    }
  });

  it("dashboard-en: every audit code of the old render is still there", () => {
    const before = load("ui1-en", "dashboard-en");
    const after = load(UI1("dashboard-en"), "dashboard-en");
    for (const [key, html] of Object.entries(before))
      for (const m of html.matchAll(/<code[^>]*>([a-z_]+\.[a-z_.]+)<\/code>/g))
        expect(after[key]!, key).toContain(m[1]!);
  });
});
