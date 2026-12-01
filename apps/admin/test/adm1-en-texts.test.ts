// ADM-1 (DP-083): the Overview's EN renders changed only where the sample data was.
//
// dashboard-en was recorded again with ADM1_RECORD_EN=1; the ML-12e recording it replaces is kept
// in fixtures/adm1-en. Every render of the widgets ADM-1 did not touch (quick actions, the review
// queue panel, the session card, the error boundary, the loading screen, the page titles) is
// identical in both; the new recording shows no sample data or marker; the figures strip, recent
// activity and the sites panel are the only new renders.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
const load = (dir: string): Record<string, string> =>
  JSON.parse(
    gunzipSync(readFileSync(path.join(FIXTURES, dir, "dashboard-en.json.gz"))).toString("utf8"),
  );

const UNCHANGED = [
  "Overview page (EN) > has its metadata title",
  "Quick actions (EN)",
  "Review queue panel (EN)",
  "Session card (EN)",
  "Console placeholders (EN) > renders the error boundary",
  "Console placeholders (EN) > renders the loading screen",
];

describe("ADM-1: EN renders of the Overview changed only where the sample data was", () => {
  const before = load("adm1-en");
  const after = load("catalog-en");

  it("keeps every render of the untouched widgets byte for byte", () => {
    const keys = Object.keys(before).filter((k) => UNCHANGED.some((p) => k.startsWith(p)));
    expect(keys.length).toBeGreaterThan(15);
    for (const k of keys) expect(after[k], k).toBe(before[k]);
  });

  it("shows no sample data any more; the live widgets are recorded", () => {
    expect(Object.values(before).some((h) => h.includes("data-demo-marker"))).toBe(true);
    for (const [k, h] of Object.entries(after)) {
      expect(h, k).not.toContain("data-demo-marker");
      expect(h, k).not.toMatch(/Sample data|Sanne de Vries published|Lotte Bakker/);
    }
    for (const p of ["Figures strip (EN)", "Recent activity (EN)", "Sites panel (EN)"])
      expect(
        Object.keys(after).some((k) => k.startsWith(p)),
        p,
      ).toBe(true);
  });
});
