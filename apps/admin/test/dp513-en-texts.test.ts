// DP-513: the English renders of Content changed only where approved.
//
// content-en was recorded again with DP513_RECORD_EN=1; the UX-SCALE-3 recording it replaces is
// kept in fixtures/dp513-en. Against it, only the BV home page's editor changed, and only by the
// optional portfolio, markets, partnership, insights and closing sections added at its end: no
// text of the editor was removed or reworded, every other render is unchanged.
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

/** The visible text of a render, one entry per text node. */
const text = (html: string): string[] =>
  html
    .split(/<[^>]+>/)
    .map((t) => t.trim())
    .filter(Boolean);

/** The texts the new sections bring: their contract labels and hints, and the editor's own. */
const ADDED = new Set([
  "Product portfolio",
  "Each card is a catalogue category: its name and product count come from the live catalogue; a category without live products is not shown.",
  "Categories",
  "Add category",
  "Button below the cards (optional)",
  "Card link label (optional)",
  "Key target markets",
  "Only markets the company confirms; no stock photos.",
  "Regions",
  "Add region",
  "Strategic partnership",
  "Points",
  "Add point",
  "Latest insights",
  "The three newest published articles of this language are listed under this heading; none published: the section is hidden.",
  "Link to all articles (optional)",
  "Closing call to action",
  "Heading (empty: the section is hidden) (optional)",
  "Eyebrow (optional)",
  "Intro (optional)",
  "Text (optional)",
  "Button (optional)",
  "Label",
  "Link",
  "/page, #section, https://…, mailto: or tel:",
  "0/400",
  "(0, 0–6)",
  "(0, 0–8)",
]);

/** The added entries of `after` against `before` (both in order); null if one was removed. */
function additions(before: string[], after: string[]): string[] | null {
  const added: string[] = [];
  let i = 0;
  for (const t of after) {
    if (i < before.length && before[i] === t) i += 1;
    else added.push(t);
  }
  return i === before.length ? added : null;
}

describe("DP-513: EN renders changed only where approved", () => {
  const before = load("dp513-en", "content-en");
  // DP-514 recorded content-en again; the DP-513 recording is kept in fixtures/dp514-en.
  const after = load("dp514-en", "content-en");

  it("adds only the optional home sections to the BV home page's editor", () => {
    expect(Object.keys(after).sort()).toEqual(Object.keys(before).sort());
    const changed = Object.keys(before).filter((k) => after[k] !== before[k]);
    expect(changed.sort()).toEqual([
      "page editor (EN) > renders every kind of page #1",
      "page editor (EN) > renders read-only pages and the load error #1",
    ]);
    for (const key of changed) {
      const added = additions(text(before[key]!), text(after[key]!));
      expect(added, `${key}: a text was removed or reworded`).not.toBeNull();
      expect(added!.length, key).toBeGreaterThan(0);
      expect(
        added!.filter((t) => !ADDED.has(t)),
        key,
      ).toEqual([]);
    }
  });
});
