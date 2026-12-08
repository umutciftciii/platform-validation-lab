// UX-SCALE-1 (DP-504): the English renders of Content changed only where approved.
//
// content-en was recorded again with UXS1_RECORD_EN=1; the LEGAL-FOOTER recording it replaces is
// kept in fixtures/uxs1-en. Against it, the only changes are in the content list:
// - the search and filter form above the CMS pages (the list loses its own top border);
// - the pager under the CMS pages (and one more pixel step of bottom padding for it);
// - the existing site pages folded behind a "Show N existing pages" summary.
// Nothing else was added, removed or reworded; the editor and news renders are unchanged.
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

const FORM = /<form role="search" aria-label="Search and filter pages"(?:(?!<\/form>).)*<\/form>/g;
const PAGER = /<nav aria-label="Pages of the CMS page list"(?:(?!<\/nav>).)*<\/nav>/g;
const SUMMARY =
  /<details class="group\/routes"><summary(?:(?!<\/summary>).)*>Show \d+ existing pages?<\/summary>/g;

describe("UX-SCALE-1: EN renders changed only where approved", () => {
  const before = load("uxs1-en", "content-en");
  // UX-SCALE-3 recorded content-en again; the UX-SCALE-1 recording is kept in fixtures/uxs3-en.
  const after = load("uxs3-en", "content-en");

  it("adds the filter form, the pager and the folded routes to the content list, nothing else", () => {
    expect(Object.keys(after).sort()).toEqual(Object.keys(before).sort());
    const changed = Object.keys(before).filter((k) => after[k] !== before[k]);
    expect(changed.length).toBeGreaterThan(0);
    let forms = 0;
    let pagers = 0;
    let folds = 0;
    for (const key of changed) {
      expect(key.startsWith("content list (EN) > "), key).toBe(true);
      const html = after[key]!;
      forms += (html.match(FORM) ?? []).length;
      pagers += (html.match(PAGER) ?? []).length;
      const summaries = (html.match(SUMMARY) ?? []).length;
      folds += summaries;
      const folded = html
        .replace(FORM, "")
        .replace(PAGER, "")
        .replace(SUMMARY, "")
        .replaceAll("</ul></details>", "</ul>")
        .replace('bodyClassName="px-0! pb-3! pt-3!"', "")
        .replace(
          /(<section id="cms-pages"(?:(?!<\/header>).)*<\/header><div class="[^"]*?)pb-3!/,
          "$1pb-2!",
        )
        .replace(
          '<ul class="divide-y divide-line" aria-label="CMS pages of',
          '<ul class="divide-y divide-line border-t border-line" aria-label="CMS pages of',
        );
      expect(folded, key).toBe(before[key]);
    }
    // Every list of the default language with pages has the form; the pager shows with rows.
    expect(forms).toBeGreaterThanOrEqual(changed.length - 1);
    expect(pagers).toBeGreaterThan(0);
    expect(folds).toBeGreaterThan(0);
  });
});
