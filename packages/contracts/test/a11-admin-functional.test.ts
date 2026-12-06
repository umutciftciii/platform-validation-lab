// A1.1: the contract parts of DP-448 (a refused cookie setting names its own rule) and DP-261
// (the lead export's optional Language column).
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  COOKIE_SETTINGS_SEEDS,
  CONSENT_COOKIE,
  CookieSettingsContentSchema,
  LEAD_EXPORT_COLUMNS,
  LEAD_EXPORT_COLUMNS_V2,
  LEAD_EXPORT_DEFAULT_COLUMN_SET,
  LeadExportColumnSetSchema,
  issueRule,
  leadExportColumns,
  validationDetails,
} from "../src/index.js";

const BV = COOKIE_SETTINGS_SEEDS["bv.site-cookies"].content;

function details(content: unknown) {
  const r = CookieSettingsContentSchema.safeParse(content);
  expect(r.success).toBe(false);
  return validationDetails((r as { error: z.ZodError }).error);
}

describe("DP-448 cookie settings rules", () => {
  it("names each cross-field rule instead of the generic `custom`", () => {
    const necessary = BV.categories.find((c) => c.key === "necessary")!;
    const optional = BV.categories.find((c) => c.key !== "necessary")!;
    const consent = BV.cookies.findIndex((c) => c.name === CONSENT_COOKIE);
    expect(consent).toBeGreaterThanOrEqual(0);

    expect(details({ ...BV, categories: [optional], cookies: [] })).toContainEqual({
      path: "categories",
      rule: "necessary_required",
    });
    expect(details({ ...BV, categories: [necessary, necessary] })).toContainEqual({
      path: "categories.1.key",
      rule: "duplicate",
    });
    const cookies = BV.cookies.map((c, i) =>
      i === consent ? { ...c, category: optional.key } : c,
    );
    expect(details({ ...BV, cookies })).toContainEqual({
      path: `cookies.${consent}.category`,
      rule: "consent_cookie_necessary",
    });
    const twice = [...BV.cookies, BV.cookies[0]!];
    expect(details({ ...BV, cookies: twice })).toContainEqual({
      path: `cookies.${BV.cookies.length}.name`,
      rule: "duplicate",
    });
    const orphan = [{ ...BV.cookies[0]!, category: "marketing" as const }];
    expect(
      details({ ...BV, categories: [necessary], cookies: orphan }).map((d) => d.rule),
    ).toContain("category_missing");
  });

  it("keeps the code of every other issue, and only accepts well-formed rule names", () => {
    const schema = z.string().min(3);
    const issue = schema.safeParse("x").error!.issues[0]!;
    expect(issueRule(issue)).toBe("too_small");
    const custom = (params: unknown) =>
      ({ code: "custom", path: [], message: "m", input: 1, params }) as z.core.$ZodIssue;
    expect(issueRule(custom({ rule: "duplicate" }))).toBe("duplicate");
    expect(issueRule(custom(undefined))).toBe("custom");
    expect(issueRule(custom({ rule: "Not A Rule" }))).toBe("custom");
    expect(issueRule(custom({ rule: "x".repeat(51) }))).toBe("custom");
  });
});

describe("DP-261 lead export column sets", () => {
  it("v1 is the DP-227 file; v2 adds only the Language column at the end", () => {
    expect(LEAD_EXPORT_DEFAULT_COLUMN_SET).toBe("v1");
    expect(leadExportColumns("v1")).toEqual(LEAD_EXPORT_COLUMNS);
    expect(leadExportColumns("v2")).toEqual([...LEAD_EXPORT_COLUMNS, "Language"]);
    expect(LEAD_EXPORT_COLUMNS_V2).toHaveLength(LEAD_EXPORT_COLUMNS.length + 1);
    expect(LeadExportColumnSetSchema.safeParse("v3").success).toBe(false);
  });
});
