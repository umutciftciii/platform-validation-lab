// A1.1 (DP-190, DP-261): the English renders changed only where approved.
//
// company-review-en, company-review-render and leads-en were recorded again with A11_RECORD_EN=1;
// the recordings they replace are kept in fixtures/a11-en. Against them, the only changes are:
// - DP-190: in a filtered company review list, the link of each proposal carries the list's
//   filters (q, category, status) after the site, so the proposal's back link returns to the same
//   filtered list; an unfiltered list's links are unchanged;
// - DP-261: the lead export bar gains the "Add a Language column" checkbox with its hint, right
//   after the separator hint.
// Nothing else was added, removed or reworded.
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

/** A proposal link with the list filters after the site (DP-190). */
const FILTERED_LINK =
  /(href="\/company-review\/[0-9a-f-]{36}\?site=[a-z]+)((?:&amp;(?:q|category|status)=[^"&]+)+)"/g;
/** The Language column choice of the export bar (DP-261). */
const LANGUAGE =
  /<div class="flex items-start gap-2\.5"><input id="[^"]+" type="checkbox" class="mt-0\.5 size-4 shrink-0 accent-petrol"(?: disabled="")? aria-describedby="[^"]+"\/><div class="min-w-0"><label for="[^"]+" class="text-sm font-medium text-ink"><span>Add a Language column<\/span><\/label><p id="[^"]+" class="text-xs text-ink-3"><span>The language of each lead&#x27;s newest form, as the last column\. Empty when it was not recorded \(forms before multilingual sites\)\.<\/span><\/p><\/div><\/div>/g;

describe("A1.1: EN renders changed only where approved", () => {
  it.each(["company-review-en", "company-review-render"])(
    "%s: only the filtered lists' proposal links carry the filters",
    (file) => {
      const before = load("a11-en", file);
      const after = load("catalog-en", file);
      expect(Object.keys(after).sort()).toEqual(Object.keys(before).sort());
      const changed = Object.keys(before).filter((k) => after[k] !== before[k]);
      expect(changed.length).toBeGreaterThan(0);
      for (const key of changed) {
        const html = after[key]!;
        expect(html.match(FILTERED_LINK)?.length ?? 0, key).toBeGreaterThan(0);
        expect(html.replace(FILTERED_LINK, '$1"'), key).toBe(before[key]);
      }
      // An unchanged render has no filtered proposal link.
      for (const key of Object.keys(before).filter((k) => !changed.includes(k)))
        expect(after[key]!.match(FILTERED_LINK), key).toBeNull();
    },
  );

  it("leads-en: only the export bar's Language column choice is new", () => {
    const before = load("a11-en", "leads-en");
    const after = load("catalog-en", "leads-en");
    expect(Object.keys(after).sort()).toEqual(Object.keys(before).sort());
    const changed = Object.keys(before).filter((k) => after[k] !== before[k]);
    expect(changed.length).toBeGreaterThan(0);
    for (const key of changed) {
      const html = after[key]!;
      expect(html.match(LANGUAGE), key).toHaveLength(1);
      expect(html.replace(LANGUAGE, ""), key).toBe(before[key]);
    }
    // Every export bar in the recording has the choice.
    for (const [key, html] of Object.entries(after))
      if (html.includes(">Export CSV</span></button>"))
        expect(html.match(LANGUAGE)?.length ?? 0, key).toBe(1);
  });
});
