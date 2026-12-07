// COOKIE-1 (ADR-035): the rules of the shared cookie consent — content contract, consent revision,
// the stored choice, what is granted, which cookies are removed and when GA4 may run.
import { describe, expect, it } from "vitest";
import {
  CMS_DESIGN_TEMPLATES,
  CMS_RESERVED_SLUGS,
  CMS_SITE_REGISTRY,
  COOKIE_SETTINGS_PROPOSALS,
  COOKIE_SETTINGS_SEEDS,
  CONSENT_COOKIE,
  CookieSettingsContentSchema,
  LEGAL_DOCUMENTS,
  NECESSARY_ONLY_COOKIE_TEXT,
  NO_GRANTS,
  PublicCookieSettingsResponseSchema,
  applyCookieGrants,
  applyGa4,
  cmsContentTexts,
  cmsIsCookieSettings,
  cmsTranslationDraft,
  cmsTranslationHasProposal,
  cmsTranslationProposal,
  consentCookieAssignment,
  cookieConsentRevision,
  cookieSettingsForEnvironment,
  cookiePolicyPublication,
  cookiesToRemove,
  effectiveGrants,
  encodeCookieChoice,
  expireCookieAssignments,
  ga4MeasurementId,
  ga4ScriptUrl,
  grantsFor,
  isGa4InventoryCookie,
  legalDocumentSiteOnly,
  offeredCategories,
  optionalCategoriesInUse,
  publicCookieSettings,
  publicationText,
  readCookieChoice,
  type CookieConsentEnv,
  type CookieSettingsContent,
} from "../src/index.js";

const BV = COOKIE_SETTINGS_SEEDS["bv.site-cookies"].content;
const CORP = COOKIE_SETTINGS_SEEDS["corporate.site-cookies"].content;
const POLICY = { version: "2026-12-03.en.1", legalReview: "REQUIRED" as const, text: "Policy." };

function fakeEnv(cookies: string[] = [], hostname = "www.dreampetroleum.com") {
  const jar = new Map(cookies.map((c) => [c.split("=")[0]!, c]));
  const writes: string[] = [];
  const scripts: string[] = [];
  const win: Record<string, unknown> = {};
  const env: CookieConsentEnv = {
    readCookies: () => [...jar.values()].join("; "),
    writeCookie: (a) => {
      writes.push(a);
      const [pair] = a.split(";");
      const name = pair!.split("=")[0]!;
      if (/Max-Age=0/.test(a)) jar.delete(name);
      else jar.set(name, pair!);
    },
    hostname,
    secure: true,
    win,
    addScript: (src) => scripts.push(src),
    hasScript: (src) => scripts.includes(src),
  };
  return { env, jar, writes, scripts, win };
}

describe("COOKIE-1 content contract", () => {
  it("accepts the four seeds and proposals, all categories described", () => {
    for (const content of [
      BV,
      CORP,
      COOKIE_SETTINGS_PROPOSALS["bv.site-cookies"]!["nl"]!.content,
      COOKIE_SETTINGS_PROPOSALS["corporate.site-cookies"]!["tr"]!.content,
    ]) {
      expect(CookieSettingsContentSchema.safeParse(content).success).toBe(true);
      expect(content.categories.map((c) => c.key)).toEqual([
        "necessary",
        "preferences",
        "analytics",
        "marketing",
      ]);
    }
  });

  it("keeps the two sites' texts apart (no shared wording of the sites' own facts)", () => {
    expect(BV.cookies.map((c) => c.name)).toEqual([
      "dp_consent",
      "dp_dlg_",
      "__Secure-dp_dlg_",
      "__Host-dp_member_session",
    ]);
    expect(CORP.cookies.map((c) => c.name)).toEqual(["dp_consent", "_ga", "_ga_"]);
    expect(BV.banner.text).not.toContain("Google");
    expect(CORP.banner.text).toContain("Google Analytics");
    expect(BV.cookies.every((c) => c.category === "necessary")).toBe(true);
  });

  it("refuses a missing necessary category, duplicates and an optional choice cookie", () => {
    const bad = (patch: Partial<CookieSettingsContent>) =>
      CookieSettingsContentSchema.safeParse({ ...CORP, ...patch }).error?.issues.map(
        (i) => i.message,
      );
    expect(bad({ categories: CORP.categories.slice(1) })).toContain("necessary_required");
    expect(bad({ categories: [...CORP.categories, CORP.categories[0]!] })).toBeDefined();
    expect(bad({ cookies: [...CORP.cookies, CORP.cookies[1]!] })).toContain("duplicate");
    expect(
      bad({ cookies: [{ ...CORP.cookies[0]!, category: "analytics" }, ...CORP.cookies.slice(1)] }),
    ).toContain("consent_cookie_necessary");
    // A prefix that would cover the choice cookie may not be optional either.
    expect(
      bad({
        cookies: [
          ...CORP.cookies,
          { ...CORP.cookies[1]!, name: "dp_", match: "prefix", category: "marketing" },
        ],
      }),
    ).toContain("consent_cookie_necessary");
    expect(
      bad({
        cookies: [{ ...CORP.cookies[1]!, category: "preferences" }],
        categories: [CORP.categories[0]!],
      }),
    ).toContain("category_missing");
    expect(bad({ cookies: [{ ...CORP.cookies[1]!, name: "a b" }] })).toContain("cookie_name");
  });

  it("registers one fragment per site with its own schema, never a site-shared one", () => {
    const keys = CMS_SITE_REGISTRY.filter((e) => cmsIsCookieSettings(e.key));
    expect(keys.map((e) => [e.key, e.site, e.kind])).toEqual([
      ["bv.site-cookies", "BV", "FRAGMENT"],
      ["corporate.site-cookies", "CORPORATE", "FRAGMENT"],
    ]);
    for (const key of ["bv.site-cookies", "corporate.site-cookies"]) {
      const t = CMS_DESIGN_TEMPLATES.find((x) => x.key === key);
      expect(t?.schema).toBe(CookieSettingsContentSchema);
    }
    expect(CMS_RESERVED_SLUGS).toContain("cookies");
  });
});

describe("COOKIE-1 consent revision", () => {
  it("is the editor's number and the optional categories in use", () => {
    expect(cookieConsentRevision(BV)).toBe("1-0");
    expect(cookieConsentRevision(CORP)).toBe("1-a");
    expect(cookieConsentRevision({ ...CORP, consentRevision: 3 })).toBe("3-a");
    const withMarketing = [
      ...CORP.cookies,
      { ...CORP.cookies[1]!, name: "_fbp", category: "marketing" as const },
    ];
    expect(cookieConsentRevision({ ...CORP, cookies: withMarketing })).toBe("1-am");
    expect(optionalCategoriesInUse(withMarketing)).toEqual(["analytics", "marketing"]);
  });

  it("offers only the optional categories in use; BV offers none (no bar)", () => {
    expect(offeredCategories(publicCookieSettings("en", BV, null))).toEqual([]);
    const corp = publicCookieSettings("en", CORP, POLICY);
    expect(offeredCategories(corp)).toEqual(["analytics"]);
    expect(corp.categories.find((c) => c.key === "necessary")).toMatchObject({
      required: true,
      inUse: true,
    });
    expect(corp.categories.find((c) => c.key === "marketing")).toMatchObject({
      required: false,
      inUse: false,
    });
    expect(PublicCookieSettingsResponseSchema.safeParse({ settings: corp }).success).toBe(true);
    expect(PublicCookieSettingsResponseSchema.safeParse({ settings: null }).success).toBe(true);
  });
});

describe("COOKIE-1 stored choice", () => {
  const corp = publicCookieSettings("en", CORP, POLICY);

  it("round-trips the choice with the revision and the policy version", () => {
    const choice = {
      revision: "1-a",
      grants: { preferences: false, analytics: true, marketing: false },
      decidedAt: 1_796_000_000.7,
      policyVersion: "2026-12-03.en.1",
    };
    const value = encodeCookieChoice(choice);
    expect(value).toBe("v2:1-a:p0a1m0:1796000000:2026-12-03.en.1");
    expect(readCookieChoice(`x=1; ${CONSENT_COOKIE}=${value}; y=2`)).toEqual({
      ...choice,
      decidedAt: 1_796_000_000,
    });
    expect(encodeCookieChoice({ ...choice, policyVersion: null })).toMatch(/:-$/);
    const assignment = consentCookieAssignment(choice, true);
    expect(assignment).toMatch(
      /^dp_consent=v2:1-a:p0a1m0:\d+:[^;]+; Max-Age=15552000; Path=\/; SameSite=Lax; Secure$/,
    );
    expect(consentCookieAssignment(choice, false)).not.toContain("Secure");
  });

  it("asks again for COM-6's v1 value, a broken value or another revision", () => {
    expect(readCookieChoice("dp_consent=v1:a1:1700000000")).toBeNull();
    expect(readCookieChoice("dp_consent=%E0%A4%A")).toBeNull();
    expect(readCookieChoice("dp_consent=v2:1-a:p0a9m0:1:-")).toBeNull();
    expect(readCookieChoice("")).toBeNull();
    const old = readCookieChoice("dp_consent=v2:1-0:p0a0m0:1:-");
    expect(effectiveGrants(corp, old)).toBeNull();
    expect(effectiveGrants(corp, null)).toBeNull();
    // A raised revision (significant change of scope) asks again.
    const raised = publicCookieSettings("en", { ...CORP, consentRevision: 2 }, POLICY);
    expect(effectiveGrants(raised, readCookieChoice("dp_consent=v2:1-a:p0a1m0:1:-"))).toBeNull();
  });

  it("grants only what was chosen under this revision and is still offered", () => {
    const accepted = readCookieChoice("dp_consent=v2:1-a:p1a1m1:1:-");
    expect(effectiveGrants(corp, accepted)).toEqual({
      preferences: false,
      analytics: true,
      marketing: false,
    });
    expect(effectiveGrants(corp, readCookieChoice("dp_consent=v2:1-a:p0a0m0:1:-"))).toEqual(
      NO_GRANTS,
    );
    // A site with nothing optional never asks and grants nothing.
    expect(effectiveGrants(publicCookieSettings("en", BV, null), null)).toEqual(NO_GRANTS);
    expect(grantsFor(corp, true)).toEqual({
      preferences: false,
      analytics: true,
      marketing: false,
    });
    expect(grantsFor(corp, false)).toEqual(NO_GRANTS);
  });
});

describe("COOKIE-1 removing cookies", () => {
  it("removes the first-party cookies of refused categories, never a necessary one", () => {
    const header = "dp_consent=v2:x; _ga=GA1.1.1; _ga_ABC123=GS1; dp_dlg_abc=1; other=1";
    expect(cookiesToRemove(header, CORP.cookies, NO_GRANTS)).toEqual(["_ga", "_ga_ABC123"]);
    expect(cookiesToRemove(header, CORP.cookies, { ...NO_GRANTS, analytics: true })).toEqual([]);
    expect(cookiesToRemove(header, BV.cookies, NO_GRANTS)).toEqual([]);
    // A necessary entry wins over an optional prefix that would also cover the name.
    const cookies = [
      ...CORP.cookies,
      {
        ...CORP.cookies[1]!,
        name: "dp_",
        match: "prefix" as const,
        category: "preferences" as const,
      },
      { ...BV.cookies[1]! },
    ];
    expect(cookiesToRemove(header, cookies, NO_GRANTS)).not.toContain("dp_dlg_abc");
    expect(cookiesToRemove(header, cookies, NO_GRANTS)).not.toContain("dp_consent");
    // A third-party cookie cannot be removed by the site: never attempted.
    const third = [{ ...CORP.cookies[1]!, party: "third" as const }];
    expect(cookiesToRemove(header, third, NO_GRANTS)).toEqual([]);
  });

  it("expires a cookie on the host and every parent domain", () => {
    expect(expireCookieAssignments("_ga", "www.dreampetroleum.com")).toEqual([
      "_ga=; Max-Age=0; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT",
      "_ga=; Max-Age=0; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Domain=.www.dreampetroleum.com",
      "_ga=; Max-Age=0; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Domain=.dreampetroleum.com",
    ]);
    expect(expireCookieAssignments("_ga", "localhost")).toHaveLength(1);
    expect(expireCookieAssignments("_ga", "127.0.0.1")).toHaveLength(1);
  });
});

describe("COOKIE-1 GA4 only after consent", () => {
  const corp = publicCookieSettings("en", CORP, POLICY);
  const ID = "G-TEST12345";

  it("accepts only a GA4 measurement id", () => {
    expect(ga4MeasurementId(" g-test12345 ")).toBe(ID);
    expect(ga4MeasurementId("UA-1-1")).toBeNull();
    expect(ga4MeasurementId("")).toBeNull();
    expect(ga4MeasurementId(undefined)).toBeNull();
  });

  it("loads nothing before a choice or after a refusal, and removes leftover cookies", () => {
    const { env, scripts, jar } = fakeEnv(["_ga=GA1.1.1", "_ga_TEST12345=GS1", "dp_dlg_x=1"]);
    expect(applyCookieGrants(env, corp, null, { ga4: ID })).toEqual({
      ga4: "off",
      removed: ["_ga", "_ga_TEST12345"],
    });
    expect(scripts).toEqual([]);
    expect([...jar.keys()]).toEqual(["dp_dlg_x"]);
    expect(applyCookieGrants(env, corp, NO_GRANTS, { ga4: ID }).ga4).toBe("off");
    expect(scripts).toEqual([]);
  });

  it("loads GA4 once with ad features off when analytics is granted, stops it on withdrawal", () => {
    const { env, scripts, win } = fakeEnv();
    const granted = { ...NO_GRANTS, analytics: true };
    expect(applyCookieGrants(env, corp, granted, { ga4: ID }).ga4).toBe("loaded");
    expect(scripts).toEqual([ga4ScriptUrl(ID)]);
    expect(win[`ga-disable-${ID}`]).toBe(false);
    const layer = (win["dataLayer"] as IArguments[]).map((a) => Array.from(a));
    expect(layer[0]).toEqual([
      "consent",
      "default",
      {
        analytics_storage: "granted",
        ad_storage: "denied",
        ad_user_data: "denied",
        ad_personalization: "denied",
      },
    ]);
    expect(layer[2]).toEqual([
      "config",
      ID,
      { allow_google_signals: false, allow_ad_personalization_signals: false },
    ]);
    // Withdrawn: the opt-out flag stops every further hit, consent is denied, nothing reloaded.
    expect(applyCookieGrants(env, corp, NO_GRANTS, { ga4: ID }).ga4).toBe("stopped");
    expect(win[`ga-disable-${ID}`]).toBe(true);
    expect(Array.from((win["dataLayer"] as IArguments[]).at(-1)!)).toEqual([
      "consent",
      "update",
      { analytics_storage: "denied" },
    ]);
    // Granted again on the same page: resumed, the script is not added twice.
    expect(applyGa4(env, ID, true)).toBe("resumed");
    expect(scripts).toHaveLength(1);
  });

  it("does nothing without a configured id", () => {
    const { env, scripts } = fakeEnv();
    expect(applyGa4(env, null, true)).toBe("off");
    expect(scripts).toEqual([]);
  });
});

describe("COOKIE-1 cookie policy", () => {
  it("is a site-only legal text with the controller's placeholders only", () => {
    expect(LEGAL_DOCUMENTS.COOKIE_POLICY.kind).toBe("POLICY");
    expect(legalDocumentSiteOnly("COOKIE_POLICY")).toBe(true);
    expect(legalDocumentSiteOnly("PRIVACY_POLICY")).toBe(false);
    // Values are filled in at publication like a notice (frozen); no section markup.
    expect(publicationText("COOKIE_POLICY", "Cookies of this site.").ok).toBe(true);
    expect(publicationText("COOKIE_POLICY", "{aiProviders}").ok).toBe(false);
  });

  it("is shown only when published; without legal approval as a draft outside production", () => {
    const draft = publicCookieSettings("en", CORP, POLICY);
    expect(cookiePolicyPublication(draft, "local")).toMatchObject({ publish: true, draft: true });
    expect(cookiePolicyPublication(draft, "staging")).toMatchObject({ publish: true, draft: true });
    expect(cookiePolicyPublication(draft, "production").publish).toBe(false);
    const approved = publicCookieSettings("en", CORP, { ...POLICY, legalReview: "APPROVED" });
    expect(cookiePolicyPublication(approved, "production")).toMatchObject({
      publish: true,
      draft: false,
    });
    expect(cookiePolicyPublication(publicCookieSettings("en", CORP, null), "local").publish).toBe(
      false,
    );
    expect(cookiePolicyPublication(null, "local").publish).toBe(false);
  });
});

describe("COOKIE-1 translations", () => {
  const page = (templateKey: string) => ({ kind: "FRAGMENT", templateKey });

  it("lists the texts of the fragment, never the structure", () => {
    const paths = cmsContentTexts(page("corporate.site-cookies"), CORP as never).map((t) => t.path);
    expect(paths).toContain("banner.title");
    expect(paths).toContain("labels.acceptAll");
    expect(paths).toContain("categories.2.description");
    expect(paths).toContain("cookies.1.purpose");
    for (const p of paths) {
      expect(p).not.toMatch(/^cookies\.\d+\.(name|match|category|party|provider)$/);
      expect(p).not.toMatch(/^categories\.\d+\.key$/);
    }
  });

  it("offers Dutch on BV and Turkish on Corporate, filled from the proposal, structure kept", () => {
    expect(cmsTranslationHasProposal("bv.site-cookies", "nl")).toBe(true);
    expect(cmsTranslationHasProposal("corporate.site-cookies", "tr")).toBe(true);
    expect(cmsTranslationHasProposal("bv.site-cookies", "tr")).toBe(false);
    expect(cmsTranslationHasProposal("corporate.site-cookies", "nl")).toBe(false);
    expect(
      cmsTranslationProposal("CORPORATE", { ...page("corporate.site-cookies"), path: null }, "tr"),
    ).toEqual({ title: "Çerez ayarları", slug: null });
    const tr = cmsTranslationDraft(page("corporate.site-cookies"), CORP as never, { locale: "tr" });
    expect(CookieSettingsContentSchema.parse(tr)).toEqual(
      COOKIE_SETTINGS_PROPOSALS["corporate.site-cookies"]!["tr"]!.content,
    );
    const nl = cmsTranslationDraft(page("bv.site-cookies"), BV as never, { locale: "nl" });
    expect(CookieSettingsContentSchema.parse(nl)).toEqual(
      COOKIE_SETTINGS_PROPOSALS["bv.site-cookies"]!["nl"]!.content,
    );
    // Without a proposal: the structure with empty texts (not publishable by mistake).
    const blank = cmsTranslationDraft(
      page("bv.site-cookies"),
      BV as never,
    ) as CookieSettingsContent;
    expect(blank.cookies.map((c) => c.name)).toEqual(BV.cookies.map((c) => c.name));
    expect(blank.banner.title).toBe("");
    expect(CookieSettingsContentSchema.safeParse(blank).success).toBe(false);
  });
});

// DP-498: the Corporate banner named Google Analytics on staging, where GA4 has no measurement id.
describe("cookie settings of the environment (DP-498)", () => {
  const corporate = (locale: "en" | "tr") =>
    publicCookieSettings(
      locale,
      locale === "en"
        ? COOKIE_SETTINGS_SEEDS["corporate.site-cookies"].content
        : (COOKIE_SETTINGS_PROPOSALS["corporate.site-cookies"]?.["tr"]
            ?.content as CookieSettingsContent),
      null,
    );

  it("without GA4 lists no GA4 cookie, asks nothing and never names Google Analytics", () => {
    for (const locale of ["en", "tr"] as const) {
      const published = corporate(locale);
      expect(published.banner.text).toMatch(/Google Analytics/);
      expect(offeredCategories(published)).toEqual(["analytics"]);
      const s = cookieSettingsForEnvironment(published, { ga4: false });
      expect(s.cookies.some(isGa4InventoryCookie)).toBe(false);
      expect(s.cookies.length).toBeGreaterThan(0); // the necessary ones stay listed
      expect(offeredCategories(s)).toEqual([]);
      expect(s.categories.find((c) => c.key === "analytics")?.inUse).toBe(false);
      expect(s.revision).toBe("1-0");
      expect(s.banner.text).toBe(NECESSARY_ONLY_COOKIE_TEXT[locale]);
      expect(s.banner.text).not.toMatch(/Google|Analytics/);
      expect(PublicCookieSettingsResponseSchema.safeParse({ settings: s }).success).toBe(true);
    }
  });

  it("with GA4 configured keeps the settings and the consent unchanged", () => {
    const published = corporate("en");
    expect(cookieSettingsForEnvironment(published, { ga4: true })).toBe(published);
  });

  it("leaves a site without GA4 cookies (BV) as it is", () => {
    const bv = publicCookieSettings("en", COOKIE_SETTINGS_SEEDS["bv.site-cookies"].content, null);
    expect(cookieSettingsForEnvironment(bv, { ga4: false })).toBe(bv);
  });

  it("recognises only GA4's own cookie names", () => {
    expect(isGa4InventoryCookie({ name: "_ga", match: "exact" })).toBe(true);
    expect(isGa4InventoryCookie({ name: "_ga_", match: "prefix" })).toBe(true);
    expect(isGa4InventoryCookie({ name: "_gat", match: "exact" })).toBe(false);
    expect(isGa4InventoryCookie({ name: "dp_consent", match: "exact" })).toBe(false);
  });
});
