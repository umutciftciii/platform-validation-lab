// DP-016 (ADR-036): the English renders of Content changed only where approved.
//
// content-en was recorded again with DP016_RECORD_EN=1; the COOKIE-1 recording it replaces is kept
// in fixtures/dp016-en. Against it, the only changes are:
// - the content lists (pages and news) gain the Media tab after News;
// - every editable asset field of the page editor gains the "Choose from the library" button
//   (read-only pages do not);
// - the asset fields' hint and the article cover's hint name the media library (DP016_CHANGED,
//   word for word).
// Nothing else was added, removed or reworded.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { DP016_CHANGED } from "./support/dp016-texts";

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");

function load(dir: string, file: string): Record<string, string> {
  return JSON.parse(
    gunzipSync(readFileSync(path.join(FIXTURES, dir, `${file}.json.gz`))).toString("utf8"),
  );
}

const TAB = /<a class="[^"]*" href="\/content\/media\?site=[a-z]+">Media<\/a>/g;
const BUTTON =
  /<button type="button" class="[^"]*mt-2"><svg(?:(?!<\/button>).)*<span>Choose from the library<\/span><\/button>/g;
const escape = (s: string) => s.replaceAll("'", "&#x27;");
/** Each approved wording, as rendered: [before, now]. */
const TEXTS = Object.values(DP016_CHANGED).map(([was, is]) => [escape(was), escape(is)] as const);

describe("DP-016: EN renders changed only where approved", () => {
  const before = load("dp016-en", "content-en");
  const after = load("catalog-en", "content-en");

  it("adds the Media tab and the library button and rewords the two hints, nothing else", () => {
    expect(Object.keys(after).sort()).toEqual(Object.keys(before).sort());
    const changed = Object.keys(before).filter((k) => after[k] !== before[k]);
    expect(changed.length).toBeGreaterThan(0);
    let tabs = 0;
    let buttons = 0;
    for (const key of changed) {
      const html = after[key]!;
      const tab = html.match(TAB) ?? [];
      const button = html.match(BUTTON) ?? [];
      if (key.startsWith("content list (EN) > ") || key.startsWith("news list (EN) > ")) {
        expect(tab, key).toHaveLength(1);
        expect(button, key).toHaveLength(0);
      } else {
        expect(key.startsWith("page editor (EN) > "), key).toBe(true);
        expect(tab, key).toHaveLength(0);
      }
      if (key.includes("read-only")) expect(button, key).toHaveLength(0);
      tabs += tab.length;
      buttons += button.length;
      let folded = html.replace(TAB, "").replace(BUTTON, "");
      for (const [was, is] of TEXTS) folded = folded.replaceAll(is, was);
      expect(folded, key).toBe(before[key]);
    }
    expect(tabs).toBeGreaterThan(0);
    expect(buttons).toBeGreaterThan(0);
  });
});
