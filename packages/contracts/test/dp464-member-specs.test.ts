// DP-464 (ADR-038): members-only specification values in the contracts — the stored flag, the
// public view of a visitor (values left out, only counted) and of an ACTIVE member.
import { describe, expect, it } from "vitest";
import {
  PublicProductSchema,
  PublishedSnapshotV1Schema,
  readSnapshot,
  SpecValueInputSchema,
  toPublicProduct,
  toPublicSummary,
} from "../src/index.js";

const DEF = "0190a8c4-7c1e-7000-8000-0000000000d1";

const snapshot = (membersOnly: boolean) =>
  PublishedSnapshotV1Schema.parse({
    schemaVersion: 1,
    slug: "base-oil",
    code: "BO-1",
    name: "Base oil",
    summary: null,
    description: null,
    category: { slug: "base-oils", name: "Base oils" },
    sortOrder: 0,
    specs: [
      {
        key: "kv100",
        name: "Kinematic viscosity at 100 °C",
        basis: "SPECIFICATION",
        value: { type: "NUMBER", number: 6.1 },
        unit: "mm²/s",
        testMethod: "ASTM D445",
      },
      {
        key: "pour",
        name: "Pour point",
        basis: "TYPICAL",
        value: { type: "NUMBER", number: -15.5 },
        unit: "°C",
        testMethod: null,
        ...(membersOnly ? { membersOnly: true } : {}),
      },
    ],
    images: [],
  });

describe("DP-464 members-only specification values", () => {
  it("a value input is public unless flagged", () => {
    const base = { definitionId: DEF, value: { type: "NUMBER", number: 1 } };
    expect(SpecValueInputSchema.parse(base).membersOnly).toBe(false);
    expect(SpecValueInputSchema.parse({ ...base, membersOnly: true }).membersOnly).toBe(true);
    expect(SpecValueInputSchema.safeParse({ ...base, membersOnly: "yes" }).success).toBe(false);
  });

  it("the snapshot holds only `membersOnly: true` (false is never stored, older JSON is public)", () => {
    expect(snapshot(false).specs.every((s) => !("membersOnly" in s))).toBe(true);
    const bad = {
      ...snapshot(false),
      specs: [{ ...snapshot(false).specs[0], membersOnly: false }],
    };
    expect(PublishedSnapshotV1Schema.safeParse(bad).success).toBe(false);
    expect(readSnapshot(snapshot(true), "en")?.specs[1]).toMatchObject({ membersOnly: true });
  });

  it("a visitor's view leaves the value out and counts it; nothing of it remains in the JSON", () => {
    const p = toPublicProduct(snapshot(true), "2026-12-05T10:00:00.000Z");
    expect(p.specs.map((s) => s.key)).toEqual(["kv100"]);
    expect(p.membersOnlySpecs).toBe(1);
    expect(JSON.stringify(p)).not.toContain("-15.5");
    expect(JSON.stringify(p)).not.toContain("Pour point");
    expect(PublicProductSchema.parse(p)).toEqual(p);
  });

  it("an ACTIVE member's view holds every value, the members-only one flagged", () => {
    const p = toPublicProduct(snapshot(true), "2026-12-05T10:00:00.000Z", { member: true });
    expect(p.membersOnlySpecs).toBe(0);
    expect(p.specs[1]).toMatchObject({ key: "pour", membersOnly: true });
  });

  it("a product without members-only values is unchanged (0 hidden); the list never has values", () => {
    const p = toPublicProduct(snapshot(false), "2026-12-05T10:00:00.000Z");
    expect(p.specs).toHaveLength(2);
    expect(p.membersOnlySpecs).toBe(0);
    const s = toPublicSummary(snapshot(true), "2026-12-05T10:00:00.000Z");
    expect(s.hasTechnicalData).toBe(true);
    expect(JSON.stringify(s)).not.toContain("-15.5");
    // An older API answer without the count still parses (0).
    const older: Record<string, unknown> = { ...p };
    delete older["membersOnlySpecs"];
    expect(PublicProductSchema.parse(older).membersOnlySpecs).toBe(0);
  });
});
