// DP-489 (UI-1a staging acceptance): the English overview changed only where approved.
//
// dashboard-en was recorded again with DP489_RECORD_EN=1; the UI-1 recording it replaces is kept
// in fixtures/ui1b-en. Against it, the only changes are:
// - recent activity: an audit code without a phrase reads as a neutral sentence instead of the raw
//   code (the code stays the sentence's tooltip); every other entry is unchanged;
// - the overview page: the masthead's "Write a page" and the quick actions depend on the viewer's
//   capabilities now, so they stream in their own boundary and the page's first render no longer
//   has them (no static stand-in that could offer an action the viewer may not take);
// - two new tests (quick actions and "Write a page" per capability) add their renders.
// Nothing else was added, removed or reworded.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");

function load(dir: string): Record<string, string> {
  return JSON.parse(
    gunzipSync(readFileSync(path.join(FIXTURES, dir, "dashboard-en.json.gz"))).toString("utf8"),
  );
}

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

const NEW_TESTS = [
  "Quick actions (EN) > hides the actions the viewer may not create",
  "Quick actions (EN) > reads the capabilities from the screens' own answers, deny by default",
];
const STREAMED = [
  "Write a page",
  "Quick actions",
  "Draft for either site",
  "Add a product",
  "New product master",
  "Answer leads",
  "Open requests",
  "Plan a meeting",
  "CRM calendar",
];

const before = load("ui1b-en");
const after = load("catalog-en");

describe("DP-489: the EN overview changed only where approved", () => {
  it("keeps every render and adds only the new tests'", () => {
    expect(Object.keys(before).filter((k) => !(k in after))).toEqual([]);
    const added = Object.keys(after).filter((k) => !(k in before));
    expect(added.length).toBeGreaterThan(0);
    for (const key of added)
      expect(
        NEW_TESTS.some((t) => key.startsWith(t)),
        key,
      ).toBe(true);
  });

  it("changes only the overview page's streamed actions and the unknown audit code", () => {
    const changed = Object.keys(before).filter((k) => after[k] !== before[k]);
    expect(changed.length).toBeGreaterThan(0);
    for (const key of changed) {
      const was = texts(before[key]!);
      const now = texts(after[key]!);
      const gone = was.filter((t) => !now.includes(t));
      const fresh = now.filter((t) => !was.includes(t));
      if (key.startsWith("Overview page (EN) >")) {
        expect(gone, key).toEqual(STREAMED);
        expect(fresh, key).toEqual([]);
      } else {
        expect(key.startsWith("Recent activity (EN) >"), key).toBe(true);
        expect(gone, key).toEqual([]);
        expect(fresh, key).toEqual(["did something recorded in the audit log"]);
      }
    }
  });

  it("shows no audit code as text any more; each stays a tooltip", () => {
    for (const [key, html] of Object.entries(before))
      for (const m of html.matchAll(/<code[^>]*>([a-z_]+\.[a-z_.]+)<\/code>/g)) {
        expect(after[key]!, key).toContain(`title="${m[1]}"`);
        expect(after[key]!, key).not.toContain(`>${m[1]}</code>`);
      }
  });
});
