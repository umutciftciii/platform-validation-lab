// DP-456 (ADR-036 D10): the helpers of file versions — UUID v7 ids for new items (a family is
// founded by its first version's id) and the newest version of each family.
import { describe, expect, it } from "vitest";
import { latestByFamily, uuidV7 } from "../../../src/cms/media.service.js";

describe("media versions", () => {
  it("makes RFC 9562 UUID v7 ids in time order", () => {
    const a = uuidV7(1_700_000_000_000);
    const b = uuidV7(1_700_000_000_001);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(a.slice(0, 13).replace("-", "")).toBe(
      (1_700_000_000_000).toString(16).padStart(12, "0"),
    );
    expect(a < b).toBe(true);
    expect(new Set(Array.from({ length: 200 }, () => uuidV7(1))).size).toBe(200);
  });

  it("picks the newest version of each family", () => {
    const rows = [
      { id: "a1", familyId: "a1", fileVersion: 1 },
      { id: "a3", familyId: "a1", fileVersion: 3 },
      { id: "a2", familyId: "a1", fileVersion: 2 },
      { id: "b1", familyId: "b1", fileVersion: 1 },
    ];
    const latest = latestByFamily(rows);
    expect([...latest.values()].map((r) => r.id).sort()).toEqual(["a3", "b1"]);
  });
});
