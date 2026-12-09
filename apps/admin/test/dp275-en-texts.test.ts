// DP-270, DP-272, DP-275: the English console changed only where approved.
//
// 1. Dictionary. fixtures/dp275-en/en-dictionary.json.gz is every English message of private main
//    8a6fa70 (ML-14), flattened. Against it, the only changed messages are the tab names in
//    sentence case (Media & documents, Content review, Missing & verification) and the sentences
//    that name those tabs; the only new message is DP-270's notPublishedNoSource. Nothing else in
//    English changed, removed or added — including messages no render test reaches.
// 2. Renders. content-en, seo-en, company-review-en, company-review-render and product-tabs were
//    recorded again (DP275_RECORD_EN=1); their ML-14 recording is kept in fixtures/dp275-en. Every
//    render of the new recording equals the old one after exactly these changes:
//    - the approved tab names (as in 1);
//    - DP-272: the menu label inside the "Submenu of “…”" heading is its own <span lang="…">
//      (the sentence is three spans, same text), and the link preview's host carries lang="en"
//      (product SEO tab, SEO overview and the CMS page SEO preview).
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { CRMR4_CHANGED } from "./support/crmr4-texts";
import { ADM1_CHANGED, adm1Added, adm1Removed } from "./support/adm1-texts";
import { DP342_CHANGED } from "./support/dp342-texts";
import { UI1_CHANGED, ui1Added, ui1Removed } from "./support/ui1-texts";
import { DP016_CHANGED, dp016Added } from "./support/dp016-texts";
import { LF_CHANGED, lfAdded } from "./support/lf-texts";
import { lsrAdded } from "./support/lsr-texts";
import { UXS1_ADDED_KEYS, uxs1Added } from "./support/uxs1-texts";
import { UXS3_ADDED_KEYS, uxs3Added } from "./support/uxs3-texts";
import { UXS2_ADDED_KEYS, uxs2Added } from "./support/uxs2-texts";
import { mediaFinalAdded } from "./support/media-final-texts";
import { dp039Added } from "./support/dp039-texts";
import { dp464Added } from "./support/dp464-texts";
import { a11Added } from "./support/a11-texts";
import { a12Added } from "./support/a12-texts";
import { en } from "../lib/i18n/messages/en";

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
const RENDERS = [
  "content-en",
  "seo-en",
  "company-review-en",
  "company-review-render",
  "product-tabs",
] as const;

function load(dir: string, file: string): Record<string, string> {
  return JSON.parse(
    gunzipSync(readFileSync(path.join(FIXTURES, dir, `${file}.json.gz`))).toString("utf8"),
  );
}

/** The approved English changes of DP-275 (tab names in sentence case, in prose too). */
function approved(text: string): string {
  return text
    .replaceAll("Media &amp; Documents", "Media &amp; documents")
    .replaceAll("Media & Documents", "Media & documents")
    .replace(/Content Review(?!er)/g, "Content review")
    .replaceAll("Missing &amp; Verification", "Missing &amp; verification")
    .replaceAll("Missing & Verification", "Missing & verification");
}

type Tree = { [key: string]: string | Tree };
function leaves(tree: Tree, prefix = ""): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(tree)) {
    if (typeof v === "string") out[`${prefix}${k}`] = v;
    else Object.assign(out, leaves(v, `${prefix}${k}.`));
  }
  return out;
}

/**
 * COM-1: Admin > SEO shows the chosen site (BV or the corporate site), so the two descriptions that
 * named dreampetroleumbv.com name "the chosen site"; nothing else of their wording changed.
 */
/** COM-1: the render recordings it replaced (kept in fixtures/com1-en, see com1-en-texts). */
const COM1_REPLACED: readonly string[] = ["seo-en", "content-en"];
/** A1.1: the render recordings it replaced (kept in fixtures/a11-en, see a11-en-texts). */
const A11_REPLACED: readonly string[] = ["company-review-en", "company-review-render"];

const COM1_CHANGED: Readonly<Record<string, string>> = {
  "seo.overview.description":
    "Search results and link previews of the chosen site: the site defaults and the SEO of every page, article and product. Changes reach the site when the page or product is published.",
  "seo.redirects.description":
    "Old addresses of the chosen site and where they lead. Changes take effect on the site at once.",
};

/**
 * COM-2b: the registry note of the corporate home page describes the designed page now (it was
 * "Skeleton today"), word for word the contract text.
 */
const COM2B_CHANGED: Readonly<Record<string, string>> = {
  "content.contract.registry.corporateHome":
    "Hero, company overview, services, product groups, strengths and a call to action (COM-2b). No counters, distributorship claims or testimonials.",
};
/**
 * COM-2b: the field texts of the corporate home page and portfolio, and the portfolio's note.
 * COM-3: the note of the corporate news list heading (its fields are the BV heading's texts).
 * COM-4: the note of the corporate contact page.
 */
const com2b = (k: string) =>
  k.startsWith("content.contract.design.corporate") ||
  k === "content.contract.registry.corporateProducts" ||
  k === "content.contract.registry.corporateNewsIndex" ||
  k === "content.contract.registry.corporateContact" ||
  // COM-5: the notes of the live site's pages and posts, the article's original date.
  k === "content.contract.registry.corporateContentPage" ||
  k === "content.contract.registry.corporateContentArticle" ||
  k === "content.contract.article.originalDateLabel" ||
  k === "content.contract.article.originalDateHint";

describe("COM-2b: the corporate designed pages' contract texts", () => {
  it("changes only the home page's registry note and adds only the new field texts", () => {
    const before = load("dp275-en", "en-dictionary");
    const now = leaves(en as unknown as Tree);
    for (const [k, text] of Object.entries(COM2B_CHANGED)) {
      expect(now[k], k).toBe(text);
      expect(before[k], k).toBe(
        "Skeleton today. Built from the dreampetroleum.com inventory in S4.",
      );
    }
    const added = Object.keys(now).filter((k) => !(k in before) && com2b(k));
    // COM-3: +1, the corporate news list heading's registry note. COM-4: +1, the contact page's.
    // COM-5: +4 (two registry notes, the original date's label and hint). COM-7: +8 (a hero's
    // background image, the pictures' hint, the activity areas and the latest news heading).
    expect(added).toHaveLength(45);
    expect(now["content.contract.registry.corporateContact"]).toBe(
      "Contact details from the published footer and the contact form; messages become CORPORATE leads in the CRM (COM-4).",
    );
    expect(now["content.contract.registry.corporateNewsIndex"]).toBe(
      "Heading, introduction and empty state of the corporate news list (COM-3). The articles are under News.",
    );
  });
});

/**
 * CRM-1 (ADR-032 D1): CRM 360° is standard scope and a core module, no longer the optional sales
 * pipeline: the Owner Console names it as such.
 */
const CRM1_CHANGED: Readonly<Record<string, readonly [before: string, now: string]>> = {
  "owner.modules.crm.name": ["CRM", "CRM 360°"],
  "owner.modules.crm.description": [
    "Sales pipeline on top of leads (optional)",
    "Companies, contacts, account owners and contact history",
  ],
};

describe("CRM-5: the lead notification settings name PDF requests (DP-342)", () => {
  it("changes exactly the five notification texts", () => {
    const before = load("dp275-en", "en-dictionary");
    const now = leaves(en as unknown as Tree);
    for (const [k, [was, is]] of Object.entries(DP342_CHANGED)) {
      expect(before[k], k).toBe(was);
      expect(now[k], k).toBe(is);
    }
  });
});

describe("LEGAL-FOOTER: the footer editor's social note (DP-490)", () => {
  it("changes exactly the approved text and adds new messages only", () => {
    const before = load("dp275-en", "en-dictionary");
    const now = leaves(en as unknown as Tree);
    for (const [k, [was, is]] of Object.entries(LF_CHANGED)) {
      expect(before[k], k).toBe(was);
      expect(now[k], k).toBe(is);
    }
    expect(Object.keys(before).filter(lfAdded)).toEqual([]);
    expect(Object.keys(now).filter(lfAdded)).toHaveLength(18);
  });
});

describe("DP-499: the publication card explains the System publisher", () => {
  it("adds one new message only", () => {
    const before = load("dp275-en", "en-dictionary");
    const now = leaves(en as unknown as Tree);
    expect(Object.keys(before).filter(lsrAdded)).toEqual([]);
    expect(Object.keys(now).filter(lsrAdded)).toEqual([
      "content.editor.publication.systemPublisher",
    ]);
  });
});

describe("UX-SCALE-1: the server-paged content list", () => {
  it("adds the pager and the list's filters only", () => {
    const before = load("dp275-en", "en-dictionary");
    const now = leaves(en as unknown as Tree);
    expect(Object.keys(before).filter(uxs1Added)).toEqual([]);
    expect(Object.keys(now).filter(uxs1Added).sort()).toEqual([...UXS1_ADDED_KEYS].sort());
  });
});

describe("UX-SCALE-3: the server-paged lists (DP-506)", () => {
  it("adds the lists' filters, sort choices, totals and pager labels only", () => {
    const before = load("dp275-en", "en-dictionary");
    const now = leaves(en as unknown as Tree);
    expect(Object.keys(before).filter(uxs3Added)).toEqual([]);
    expect(Object.keys(now).filter(uxs3Added).sort()).toEqual([...UXS3_ADDED_KEYS].sort());
  });
});

describe("UX-SCALE-2: the compact CRM dashboard", () => {
  it("adds the dashboard's group labels and card totals only", () => {
    const before = load("dp275-en", "en-dictionary");
    const now = leaves(en as unknown as Tree);
    expect(Object.keys(before).filter(uxs2Added)).toEqual([]);
    expect(Object.keys(now).filter(uxs2Added).sort()).toEqual([...UXS2_ADDED_KEYS].sort());
  });
});

describe("CRM-1: the Owner Console names CRM 360°", () => {
  it("changes exactly the CRM module's name and description", () => {
    const before = load("dp275-en", "en-dictionary");
    const now = leaves(en as unknown as Tree);
    for (const [k, [was, is]] of Object.entries(CRM1_CHANGED)) {
      expect(before[k], k).toBe(was);
      expect(now[k], k).toBe(is);
    }
  });
});

describe("ADM-1: the overview without sample data, Sites and Audit built (DP-083, DP-316, DP-070)", () => {
  it("changes exactly the approved texts and removes only the sample data's", () => {
    const before = load("dp275-en", "en-dictionary");
    const now = leaves(en as unknown as Tree);
    for (const [k, [was, is]] of Object.entries(ADM1_CHANGED)) {
      expect(before[k], k).toBe(was);
      expect(now[k], k).toBe(is);
    }
    const removed = Object.keys(before).filter((k) => !(k in now));
    expect(removed.every((k) => adm1Removed(k) || ui1Removed(k))).toBe(true);
    expect(removed.some((k) => k.startsWith("dashboard.demo."))).toBe(true);
    expect(Object.values(now).filter((v) => /sample data/i.test(v))).toEqual([]);
  });
});

describe("DP-016: the asset fields name the media library", () => {
  it("changes exactly the asset fields' hint", () => {
    const before = load("dp275-en", "en-dictionary");
    const now = leaves(en as unknown as Tree);
    for (const [k, [was, is]] of Object.entries(DP016_CHANGED)) {
      expect(before[k], k).toBe(was);
      expect(now[k], k).toBe(is);
    }
  });
});

describe("CRM R4: no “God Mode” in the console's texts (item 7A)", () => {
  it("changes exactly the four texts that named it", () => {
    const before = load("dp275-en", "en-dictionary");
    const now = leaves(en as unknown as Tree);
    for (const [k, [was, is]] of Object.entries(CRMR4_CHANGED)) {
      expect(before[k], k).toBe(was);
      expect(now[k], k).toBe(is);
    }
    expect(Object.values(now).filter((v) => v.includes("God Mode"))).toEqual([]);
  });
});

describe("UI-1: the overview's quick actions (F-10)", () => {
  it("changes exactly the data sheet action into Add a product, removes two actions", () => {
    const before = load("dp275-en", "en-dictionary");
    const now = leaves(en as unknown as Tree);
    for (const [k, [was, is]] of Object.entries(UI1_CHANGED)) {
      expect(before[k], k).toBe(was);
      expect(now[k], k).toBe(is);
    }
    const removed = Object.keys(before).filter((k) => ui1Removed(k));
    expect(removed).toHaveLength(4);
    for (const k of removed) expect(now[k], k).toBeUndefined();
  });
});

describe("COM-1: the SEO descriptions name the chosen site", () => {
  it("changes exactly the two descriptions, the site name only", () => {
    const before = load("dp275-en", "en-dictionary");
    const now = leaves(en as unknown as Tree);
    for (const [k, text] of Object.entries(COM1_CHANGED)) {
      expect(now[k], k).toBe(text);
      expect(before[k]!.replace("dreampetroleumbv.com", "the chosen site"), k).toBe(text);
    }
  });
});

/** DP-513: the field texts of the optional BV home sections (new contract texts only). */
const DP513_ADDED_KEYS = [
  "content.contract.design.bvHomePortfolioLabel",
  "content.contract.design.bvHomePortfolioHint",
  "content.contract.design.bvHomeSectionTitleLabel",
  "content.contract.design.bvHomePortfolioItemsLabel",
  "content.contract.design.bvHomePortfolioItemLabel",
  "content.contract.design.bvHomePortfolioCategoryLabel",
  "content.contract.design.bvHomePortfolioCategoryHint",
  "content.contract.design.bvHomePortfolioCardLinkLabel",
  "content.contract.design.bvHomePortfolioAllLabel",
  "content.contract.design.bvHomePortfolioAllHint",
  "content.contract.design.bvHomeMarketsLabel",
  "content.contract.design.bvHomeMarketsHint",
  "content.contract.design.bvHomeMarketsRegionsLabel",
  "content.contract.design.bvHomeMarketsRegionLabel",
  "content.contract.design.bvHomeMarketsCountriesLabel",
  "content.contract.design.bvHomePartnershipLabel",
  "content.contract.design.bvHomeInsightsLabel",
  "content.contract.design.bvHomeInsightsHint",
  "content.contract.design.bvHomeInsightsAllLabel",
  "content.contract.design.bvHomeClosingLabel",
] as const;
const dp513Added = (k: string) => (DP513_ADDED_KEYS as readonly string[]).includes(k);

/** DP-514: the new field texts of the market regions' images ("Image note" exists already). */
const DP514_ADDED_KEYS = [
  "content.contract.design.bvHomeMarketsImageHint",
  "content.contract.design.bvHomeMarketsImageNoteHint",
] as const;
const dp514Added = (k: string) => (DP514_ADDED_KEYS as readonly string[]).includes(k);

/** DP-515: the hints of a partnership point's stage name and of the (no longer shown) closing call. */
const DP515_ADDED_KEYS = [
  "content.contract.design.bvHomePartnershipPointTitleHint",
  "content.contract.design.bvHomeClosingHint",
] as const;
const dp515Added = (k: string) => (DP515_ADDED_KEYS as readonly string[]).includes(k);

describe("DP-275: the English dictionary changed only where approved", () => {
  const before = load("dp275-en", "en-dictionary");
  const now = leaves(en as unknown as Tree);

  it("changes only the tab names and the sentences naming them", () => {
    const changed = Object.keys(before)
      .filter(
        (k) =>
          k in now &&
          now[k] !== before[k] &&
          !(k in COM1_CHANGED) &&
          !(k in COM2B_CHANGED) &&
          !(k in CRM1_CHANGED) &&
          !(k in CRMR4_CHANGED) &&
          !(k in DP342_CHANGED) &&
          !(k in ADM1_CHANGED) &&
          !(k in DP016_CHANGED) &&
          !(k in UI1_CHANGED) &&
          !(k in LF_CHANGED),
      )
      .sort();
    expect(changed).toEqual([
      "catalog.common.tabs.media",
      "companyReview.comparison.empty",
      "companyReview.decision.commentPlaceholder",
      "companyReview.editor.placeholderNote",
      "companyReview.editor.reviewNotes",
      "companyReview.tabs.content",
      "companyReview.tabs.verification",
    ]);
    for (const k of changed) expect(now[k], k).toBe(approved(before[k]!));
  });

  it("removes nothing and adds only DP-270's message", () => {
    // ADM-1 removes the sample data's texts (and nothing else).
    expect(
      Object.keys(before).filter((k) => !(k in now) && !adm1Removed(k) && !ui1Removed(k)),
    ).toEqual([]);
    // UI-1 adds new overview texts only (and changes UI1_CHANGED).
    expect(Object.keys(before).filter(ui1Added)).toEqual([]);
    // ML-13b (DP-244) adds a new screen: its own module and its navigation entry, nothing else.
    const ml13b = (k: string) =>
      k.startsWith("translationPackages.") || k.startsWith("nav.items.translations.");
    expect(Object.keys(before).filter(ml13b)).toEqual([]);
    // DP-287 (ADR-030) adds the AI Center (its module and navigation entry) and the Owner
    // Console's platform-module switch; no existing text changes.
    const dp287 = (k: string) =>
      k.startsWith("ai.") ||
      k.startsWith("nav.items.ai.") ||
      k.startsWith("owner.modules.ai.") ||
      [
        "owner.console.platformPanel",
        "owner.console.platformDescription",
        "owner.console.platformState",
        "owner.switch.platformOnLabel",
        "owner.switch.platformOffLabel",
        "owner.switch.hintPlatformOff",
        "owner.switch.hintPlatformOn",
      ].includes(k) ||
      // DP-288 adds the two AI roles' texts (staff.roles.*) to the same screen family.
      k.startsWith("staff.roles.ai_administrator.") ||
      k.startsWith("staff.roles.ai_viewer.");
    expect(Object.keys(before).filter(dp287)).toEqual([]);
    // DP-298 (ADR-031) adds the legal texts screen, the lead consents panel and the AI providers'
    // data-processing terms (one module, legal.*) and the navigation entry; no existing text changes.
    const dp298 = (k: string) => k.startsWith("legal.") || k.startsWith("nav.items.legalTexts.");
    expect(Object.keys(before).filter(dp298)).toEqual([]);
    // CRM-1 (ADR-032) adds the CRM area (one module, crm.*) and its navigation entry.
    const crm1 = (k: string) => k.startsWith("crm.") || k.startsWith("nav.items.crm.");
    expect(Object.keys(before).filter(crm1)).toEqual([]);
    // CRM-6 (ADR-032 D15) adds the e-mail integration (one module, crmEmail.*) and its Owner
    // Console module texts; no existing text changes.
    const crm6 = (k: string) =>
      k.startsWith("crmEmail.") || k.startsWith("owner.modules.email_tracking.");
    expect(Object.keys(before).filter(crm6)).toEqual([]);
    // CRM R1 (DP-351, ADR-032 D16) adds meeting planning and the calendar (one module,
    // crmMeetings.*); its other texts are in crm.* (CRM-1's module, new since this recording).
    const crmR1 = (k: string) => k.startsWith("crmMeetings.");
    expect(Object.keys(before).filter(crmR1)).toEqual([]);
    // CRM R2 (DP-352, ADR-032 D17) adds the calendar integration (one module, crmCalendarSync.*)
    // and its Owner Console module texts; no existing text changes.
    const crmR2 = (k: string) =>
      k.startsWith("crmCalendarSync.") || k.startsWith("owner.modules.calendar_sync.");
    expect(Object.keys(before).filter(crmR2)).toEqual([]);
    // CRM R4 (DP-354, ADR-032 D19) adds tasks, reminders and the agenda (one module, crmTasks.*);
    // the existing texts it changes are item 7A's (CRMR4_CHANGED).
    const crmR4 = (k: string) => k.startsWith("crmTasks.");
    expect(Object.keys(before).filter(crmR4)).toEqual([]);
    // A1 (DP-117, ADR-033) adds Settings → Account (one module, account.*); no existing text changes.
    const a1 = (k: string) => k.startsWith("account.");
    expect(Object.keys(before).filter(a1)).toEqual([]);
    // EMAIL-SETUP E1 (DP-368, ADR-032 D20) adds System administration → E-mail integrations (one
    // area, owner.emailIntegrations.*) and its navigation entry.
    const e1 = (k: string) =>
      k.startsWith("owner.emailIntegrations.") || k.startsWith("nav.items.emailIntegrations.");
    expect(Object.keys(before).filter(e1)).toEqual([]);
    // DP-391 (ADR-032 D24) adds System administration → E-mail sending (one area,
    // owner.emailSending.*) and its navigation entry; the mail client's texts are crmEmail.*.
    const dp391 = (k: string) =>
      k.startsWith("owner.emailSending.") || k.startsWith("nav.items.emailSending.");
    expect(Object.keys(before).filter(dp391)).toEqual([]);
    // CRM-EMAIL-UX (ADR-032 D26) folds E-mail integrations and E-mail sending into one entry,
    // CRM → E-mail → Settings (nav.items.emailSettings.*); its screen texts are crmEmail.*.
    const emailUx = (k: string) => k.startsWith("nav.items.emailSettings.");
    expect(Object.keys(before).filter(emailUx)).toEqual([]);
    // DP-404 (ADR-034) adds the notification center (one module, notifications.*) and the
    // account menu's link to its settings; no existing text changes.
    const dp404 = (k: string) =>
      k.startsWith("notifications.") || k === "userMenu.notificationSettings";
    expect(Object.keys(before).filter(dp404)).toEqual([]);
    // ML-ADMIN-B (DP-437) adds the interface-texts screen (Sites > Interface texts); its other
    // new texts sit in modules the filters above cover (legal.*, translationPackages.*, sitesPage.*).
    const mlAdminB = (k: string) => k.startsWith("uiTextsPage.");
    expect(Object.keys(before).filter(mlAdminB)).toEqual([]);
    // COOKIE-1 (ADR-035) adds the cookie settings editor (content.editor.page.cookies.*) and the
    // registry notes of the two sites' cookie settings; its legal texts are legal.* (DP-298's).
    const cookie1 = (k: string) =>
      k.startsWith("content.editor.page.cookies.") ||
      k === "content.contract.registry.bvSiteCookies" ||
      k === "content.contract.registry.corporateSiteCookies";
    expect(Object.keys(before).filter(cookie1)).toEqual([]);
    // DP-039 (ADR-037) adds the Members screen (members.*, nav.items.members.*).
    expect(Object.keys(before).filter(dp039Added)).toEqual([]);
    // DP-464 (ADR-038) adds the "Members only" switch of a specification value.
    expect(Object.keys(before).filter(dp464Added)).toEqual([]);
    // A1.1 (DP-448, DP-261, DP-154) adds new messages only.
    expect(Object.keys(before).filter(a11Added)).toEqual([]);
    // A1.2 (DP-215, DP-216) adds new messages only.
    expect(Object.keys(before).filter(a12Added)).toEqual([]);
    // DP-513 adds the field texts of the optional BV home sections only.
    expect(Object.keys(before).filter(dp513Added)).toEqual([]);
    expect(Object.keys(now).filter(dp513Added).sort()).toEqual([...DP513_ADDED_KEYS].sort());
    // DP-514 adds the field texts of the market regions' images only.
    expect(Object.keys(before).filter(dp514Added)).toEqual([]);
    expect(Object.keys(now).filter(dp514Added).sort()).toEqual([...DP514_ADDED_KEYS].sort());
    // DP-515 adds the hints of the partnership's stage names and of the closing call only.
    expect(Object.keys(before).filter(dp515Added)).toEqual([]);
    expect(Object.keys(now).filter(dp515Added).sort()).toEqual([...DP515_ADDED_KEYS].sort());
    // DP-285 adds the message of the new API error code DATABASE_UNAVAILABLE.
    expect(
      Object.keys(now).filter(
        (k) =>
          !(k in before) &&
          !dp513Added(k) &&
          !dp514Added(k) &&
          !dp515Added(k) &&
          !ml13b(k) &&
          !dp287(k) &&
          !dp298(k) &&
          !com2b(k) &&
          !crm1(k) &&
          !crm6(k) &&
          !crmR1(k) &&
          !crmR2(k) &&
          !crmR4(k) &&
          !a1(k) &&
          !e1(k) &&
          !dp391(k) &&
          !emailUx(k) &&
          !dp404(k) &&
          !mlAdminB(k) &&
          !cookie1(k) &&
          !adm1Added(k) &&
          !dp016Added(k) &&
          !mediaFinalAdded(k) &&
          !dp039Added(k) &&
          !dp464Added(k) &&
          !a11Added(k) &&
          !a12Added(k) &&
          !ui1Added(k) &&
          !lfAdded(k) &&
          !lsrAdded(k) &&
          !uxs1Added(k) &&
          !uxs2Added(k) &&
          !uxs3Added(k),
      ),
    ).toEqual([
      "errors.DATABASE_UNAVAILABLE",
      // COM-1: the notes of the corporate fragments in Content (CMS_SITE_REGISTRY, contract texts).
      "content.contract.registry.corporateSiteNav",
      "content.contract.registry.corporateSiteFooter",
      "content.contract.registry.corporateSiteSeo",
      "content.editor.translationTabs.summary.notPublishedNoSource",
      // COM-1: the site switcher of Admin > SEO.
      "seo.common.site",
      // CRM-5 (DP-337): the lead list's "Open" status and a staff member's leads.
      "leads.list.openStatus",
      "leads.list.assignedToStaff",
    ]);
    expect(now["seo.common.site"]).toBe("Site");
    expect(now["errors.DATABASE_UNAVAILABLE"]).toBe(
      "The database is not available right now. Try again later.",
    );
    expect(now["content.editor.translationTabs.summary.notPublishedNoSource"]).toBe(
      "The source-language page has not been published yet.",
    );
    expect(Object.keys(before).length).toBe(2793);
  });
});

/** The new markup with the DP-272 language marks folded back into the old shape. */
function withoutLanguageMarks(html: string): { html: string; split: number; host: number } {
  let split = 0;
  let host = 0;
  const out = html
    .replace(
      /<span>([^<]*)<\/span><span lang="[a-z]{2}">([^<]*)<\/span><span>([^<]*)<\/span>/g,
      (_m, a: string, b: string, c: string) => {
        split++;
        return `<span>${a}${b}${c}</span>`;
      },
    )
    .replace(/<p lang="en" (class="truncate text-\[11px\] uppercase)/g, (_m, cls: string) => {
      host++;
      return `<p ${cls}`;
    });
  return { html: out, split, host };
}

describe("DP-270/272/275: EN renders changed only where approved", () => {
  for (const file of RENDERS) {
    it(file, () => {
      const before = load("dp275-en", file);
      // COM-1 recorded seo-en and content-en again; the recording it replaced is the DP-275 one.
      const after = load(
        COM1_REPLACED.includes(file)
          ? "com1-en"
          : A11_REPLACED.includes(file)
            ? "a11-en"
            : "ui1-en",
        file,
      );
      expect(Object.keys(after).sort()).toEqual(Object.keys(before).sort());
      let changed = 0;
      let splits = 0;
      let hosts = 0;
      for (const key of Object.keys(before)) {
        const { html, split, host } = withoutLanguageMarks(after[key]!);
        splits += split;
        hosts += host;
        expect(html, `${file} ${key}`).toBe(approved(before[key]!));
        if (after[key] !== before[key]) changed++;
      }
      expect(changed, `${file}: renders that changed`).toBeGreaterThan(0);
      // The language marks show up exactly where DP-272 put them.
      if (file === "content-en") expect(splits).toBeGreaterThan(0);
      else expect(splits).toBe(0);
      if (file.startsWith("company-review")) expect(hosts).toBe(0);
      else expect(hosts).toBeGreaterThan(0);
    });
  }
});
