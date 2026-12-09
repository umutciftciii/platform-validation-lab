// DP-515: the English renders of Content changed only where approved.
//
// content-en was recorded again with DP515_RECORD_EN=1; the DP-514 recording it replaces is kept
// in fixtures/dp515-en. Against it, only the BV home page's editor changed, and only by the hints
// of the closing call (no longer shown on the home page) and, where the recorded page lists
// partnership points, of a point's stage name and its label: no text of the editor was removed or
// reworded, every other render is unchanged.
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

/** As rendered: an apostrophe is the entity &#x27; in the markup. */
const ADDED = new Set(
  [
    "Not shown on the home page: the footer's call to action closes the page. Kept so that saved content stays valid.",
    "Title (optional)",
    "The stage's short name on the home page, e.g. Risk Management. Empty: the point is shown with its text alone.",
  ].map((t) => t.replaceAll("'", "&#x27;")),
);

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

describe("DP-515: EN renders changed only where approved", () => {
  const before = load("dp515-en", "content-en");
  const after = load("catalog-en", "content-en");

  it("adds only the closing call's and the stage names' hints to the BV home page's editor", () => {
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
