// ML-ADMIN-A (DP-436): language management contracts — tag rule, requests, paths, completeness.
import { describe, expect, it } from "vitest";
import {
  AdminSiteDefaultLocaleRequestSchema,
  AdminSiteLocaleAddRequestSchema,
  AdminSiteLocaleCompletenessResponseSchema,
  AdminSiteLocaleEnabledRequestSchema,
  AdminSiteLocaleOrderRequestSchema,
  UI_TEXT_SEED,
  adminSiteDefaultLocaleApi,
  adminSiteLocaleCompletenessApi,
  adminSiteLocaleEnabledApi,
  adminSiteLocaleOrderApi,
  adminSiteLocalesApi,
  isAddableLocaleTag,
} from "../src/index.js";

const ID = "0190f2a1-0000-7000-8000-0000000000b1";

describe("addable language tags (BCP 47)", () => {
  it("accepts canonical tags of known languages", () => {
    for (const tag of ["de", "fr", "nl", "tr", "pt-BR", "zh-Hant", "sr-Latn-RS", "en-GB"]) {
      expect(isAddableLocaleTag(tag), tag).toBe(true);
    }
  });

  it("refuses non-canonical, unknown, private-use and malformed tags", () => {
    for (const tag of [
      "",
      "EN",
      "De",
      "pt-br",
      "pt_BR",
      "xx",
      "qaa",
      "und",
      "iw",
      "de-x-test",
      "de-",
      " de",
      "deutsch",
      "a".repeat(36),
    ]) {
      expect(isAddableLocaleTag(tag), tag).toBe(false);
    }
  });
});

describe("requests and paths", () => {
  it("takes exactly the documented fields", () => {
    expect(AdminSiteLocaleAddRequestSchema.safeParse({ locale: "de" }).success).toBe(true);
    expect(
      AdminSiteLocaleAddRequestSchema.safeParse({ locale: "de", enabled: false }).success,
    ).toBe(true);
    expect(AdminSiteLocaleAddRequestSchema.safeParse({ locale: "de", public: true }).success).toBe(
      false,
    );
    expect(AdminSiteLocaleEnabledRequestSchema.safeParse({ enabled: "yes" }).success).toBe(false);
    expect(AdminSiteDefaultLocaleRequestSchema.safeParse({ locale: "nl" }).success).toBe(true);
    expect(AdminSiteLocaleOrderRequestSchema.safeParse({ locales: [] }).success).toBe(false);
    expect(AdminSiteLocaleOrderRequestSchema.safeParse({ locales: ["en", "nl"] }).success).toBe(
      true,
    );
  });

  it("builds the paths under the sites API", () => {
    expect(adminSiteLocalesApi(ID)).toBe(`/api/v1/admin/sites/${ID}/locales`);
    expect(adminSiteLocaleEnabledApi(ID, "pt-BR")).toBe(
      `/api/v1/admin/sites/${ID}/locales/pt-BR/enabled`,
    );
    expect(adminSiteDefaultLocaleApi(ID)).toBe(`/api/v1/admin/sites/${ID}/default-locale`);
    expect(adminSiteLocaleOrderApi(ID)).toBe(`/api/v1/admin/sites/${ID}/locale-order`);
    expect(adminSiteLocaleCompletenessApi(ID, "de")).toBe(
      `/api/v1/admin/sites/${ID}/locales/de/completeness`,
    );
  });

  it("ML-ADMIN-B: the bundled interface languages are seed data, not a gate", () => {
    expect(Object.keys(UI_TEXT_SEED.BV.locales).sort()).toEqual(["en", "nl"]);
    expect(Object.keys(UI_TEXT_SEED.CORPORATE.locales).sort()).toEqual(["en", "tr"]);
  });
});

describe("completeness", () => {
  const counts = { total: 2, current: 1, outdated: 0, missing: 1, reviewPending: 1, reviewed: 0 };
  it("is strict and bounded", () => {
    const ok = {
      siteId: ID,
      locale: "de",
      sourceLocale: "en",
      percent: 50,
      totals: counts,
      kinds: [{ kind: "cms", counts }],
      notCovered: ["ui", "legal"],
    };
    expect(AdminSiteLocaleCompletenessResponseSchema.safeParse(ok).success).toBe(true);
    expect(
      AdminSiteLocaleCompletenessResponseSchema.safeParse({ ...ok, percent: 101 }).success,
    ).toBe(false);
    expect(
      AdminSiteLocaleCompletenessResponseSchema.safeParse({ ...ok, kinds: [{ kind: "x", counts }] })
        .success,
    ).toBe(false);
  });
});
