// ADM-1: the console's overview (DP-083), audit log (DP-070), sites (DP-316) and the staff list's
// account actions (DP-317).
import { describe, expect, it } from "vitest";
import {
  AUDIT_PAGE_MAX,
  AdminOverviewResponseSchema,
  AdminSiteLocaleVisibilityRequestSchema,
  AdminSitesResponseSchema,
  adminSiteLocaleVisibilityApi,
  AuditListQuerySchema,
  AuditListResponseSchema,
  StaffMemberSchema,
} from "../src/index.js";

const ID = "0190f2a1-0000-7000-8000-0000000000b1";

describe("overview", () => {
  it("keeps every site apart and a block the viewer cannot read as null (never 0)", () => {
    const site = {
      id: ID,
      key: "BV",
      name: "Dream Petroleum BV",
      primaryDomain: "dreampetroleumbv.com",
      content: null,
      products: { listed: 3, published: 2 },
      leads: null,
      crm: null,
    };
    expect(
      AdminOverviewResponseSchema.safeParse({
        generatedAt: "2026-12-01T10:00:00.000Z",
        sites: [site],
      }).success,
    ).toBe(true);
    for (const bad of [
      { ...site, leads: undefined },
      { ...site, products: { listed: -1, published: 0 } },
      { ...site, key: "OTHER" },
      { ...site, total: 5 },
    ])
      expect(
        AdminOverviewResponseSchema.safeParse({
          generatedAt: "2026-12-01T10:00:00.000Z",
          sites: [bad],
        }).success,
      ).toBe(false);
  });
});

describe("audit log query", () => {
  it("accepts a site id or platform, an outcome, an event-code prefix, a cursor and a limit", () => {
    expect(
      AuditListQuerySchema.parse({
        site: "platform",
        outcome: "DENIED",
        action: "iam.",
        before: `2026-12-01T10:00:00.000Z_${ID}`,
        limit: "25",
      }),
    ).toMatchObject({ limit: 25 });
    expect(AuditListQuerySchema.safeParse({ site: ID }).success).toBe(true);
  });

  it("refuses anything else (no free text, no oversized page, no unknown key)", () => {
    for (const bad of [
      { site: "BV" },
      { outcome: "MAYBE" },
      { action: "IAM." },
      { action: "x' OR 1=1" },
      { before: "yesterday" },
      { limit: String(AUDIT_PAGE_MAX + 1) },
      { limit: "0" },
      { actor: "someone" },
    ])
      expect(AuditListQuerySchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });

  it("returns entries without metadata", () => {
    const entry = {
      id: ID,
      occurredAt: "2026-12-01T10:00:00.000Z",
      actorType: "USER",
      actor: "Jonas Peters",
      action: "cms.page_published",
      resourceType: "cms_page",
      resourceId: null,
      siteId: null,
      outcome: "SUCCESS",
      reason: null,
    };
    const page = { items: [entry], nextBefore: null, sites: [], platform: true };
    expect(AuditListResponseSchema.safeParse(page).success).toBe(true);
    expect(
      AuditListResponseSchema.safeParse({ ...page, items: [{ ...entry, metadata: {} }] }).success,
    ).toBe(false);
  });
});

describe("staff list", () => {
  it("names the account actions the console may offer (all seven, required; DP-427)", () => {
    const member = {
      id: ID,
      email: "a@x.test",
      displayName: "A",
      status: "ACTIVE",
      mfaEnrolled: true,
      actions: {
        suspend: true,
        reactivate: false,
        unlock: true,
        mfaReset: true,
        enrolmentLink: false,
        revokeSessions: false,
        deactivate: false,
      },
      memberships: [],
      roles: [],
    };
    expect(StaffMemberSchema.safeParse(member).success).toBe(true);
    expect(StaffMemberSchema.safeParse({ ...member, actions: { suspend: true } }).success).toBe(
      false,
    );
  });
});

describe("sites and the language switch (NL-1, DP-431)", () => {
  const site = {
    id: ID,
    key: "BV",
    name: "Dream Petroleum BV",
    primaryDomain: "dreampetroleumbv.com",
    defaultLocale: "en",
    publicDefaultLocale: "en",
    uiLocales: ["en", "nl"],
    uiMissing: { en: 0, nl: 0 },
    legalForms: { en: true, nl: false },
    locales: [
      {
        locale: "en",
        enabled: true,
        public: true,
        isDefault: true,
        publicDefault: true,
        sortOrder: 0,
      },
      {
        locale: "nl",
        enabled: true,
        public: false,
        isDefault: false,
        publicDefault: false,
        sortOrder: 10,
      },
    ],
  };

  it("the list says whether the viewer may switch a language", () => {
    expect(AdminSitesResponseSchema.safeParse({ sites: [site], canManage: true }).success).toBe(
      true,
    );
    expect(AdminSitesResponseSchema.safeParse({ sites: [site] }).success).toBe(false);
  });

  it("the switch takes exactly one boolean and has its own path", () => {
    expect(AdminSiteLocaleVisibilityRequestSchema.safeParse({ public: true }).success).toBe(true);
    for (const bad of [{}, { public: "yes" }, { public: true, isDefault: true }])
      expect(AdminSiteLocaleVisibilityRequestSchema.safeParse(bad).success).toBe(false);
    expect(adminSiteLocaleVisibilityApi(ID, "nl")).toBe(
      `/api/v1/admin/sites/${ID}/locales/nl/visibility`,
    );
  });
});
