// COOKIE-1 (ADR-035): the English renders of Content changed only where approved.
//
// content-en was recorded again with COOKIE1_RECORD_EN=1; the COM-7 recording it replaces is kept
// in fixtures/cookie1-en. Against it, the only change is one new row per site in the content list:
// the site's cookie settings fragment (`bv.site-cookies`, `corporate.site-cookies`) with its
// registry note, ready to import. Nothing else was added, removed or reworded.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { CMS_SITE_REGISTRY } from "@dream/contracts";
import { describe, expect, it } from "vitest";

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");

function load(dir: string, file: string): Record<string, string> {
  return JSON.parse(
    gunzipSync(readFileSync(path.join(FIXTURES, dir, `${file}.json.gz`))).toString("utf8"),
  );
}

/** One registry row of the content list. */
const ROW =
  /<li class="grid grid-cols-1 gap-x-4 gap-y-2 px-5 py-3\.5[^"]*">(?:(?!<\/li>).)*<\/li>/g;

describe("COOKIE-1: EN renders changed only where approved", () => {
  const before = load("cookie1-en", "content-en");
  // DP-016 recorded content-en again; COOKIE-1's own recording is the one it replaced.
  const after = load("dp016-en", "content-en");
  const notes = CMS_SITE_REGISTRY.filter((e) =>
    ["bv.site-cookies", "corporate.site-cookies"].includes(e.key),
  ).map((e) => e.note);

  it("adds exactly one cookie settings row per listed site, and nothing else", () => {
    expect(notes).toHaveLength(2);
    expect(Object.keys(after).sort()).toEqual(Object.keys(before).sort());
    const changed = Object.keys(before).filter((k) => after[k] !== before[k]);
    expect(changed.length).toBeGreaterThan(0);
    for (const key of changed) {
      expect(key.startsWith("content list (EN) > "), key).toBe(true);
      const added = (after[key]!.match(ROW) ?? []).filter((row) =>
        notes.some((n) => row.includes(n)),
      );
      expect(added, key).toHaveLength(1);
      expect(added[0]).toContain("Cookie settings");
      let html = after[key]!;
      for (const row of added) html = html.replace(row, "");
      expect(html, key).toBe(before[key]);
    }
  });
});
