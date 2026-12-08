// ML-11 (DP-242, ADR-028 D15): the admin's EN/TR dictionary, `t()`, plural rules, the language
// cookie and the one format module. Rendering in both languages is in i18n-render.test.tsx.
import { DEFAULT_ERROR_MESSAGES, type ErrorCode } from "@dream/contracts";
import { describe, expect, it } from "vitest";
import { ALLOWED_COOKIES, allowedSetCookies, filterCookieHeader } from "../lib/api-proxy";
import { COOKIES_BLOCKED_MESSAGE } from "../lib/cookie-support";
import { failureMessage, POLICY_MESSAGES, recoveryCodesText } from "../lib/credential-link";
import {
  ADMIN_LOCALE_COOKIE,
  ADMIN_LOCALES,
  DEFAULT_ADMIN_LOCALE,
  isAdminLocale,
  localeCookie,
  parseAdminLocale,
} from "../lib/i18n/config";
import {
  formatClock,
  formatLinkExpiry,
  formatLongDate,
  formatNumber,
  greeting,
  relativeTime,
} from "../lib/i18n/format";
import { en } from "../lib/i18n/messages/en";
import { tr } from "../lib/i18n/messages/tr";
import { createTranslator, interpolate, lookup, pluralCategory } from "../lib/i18n/translate";
import type { Messages } from "../lib/i18n/types";
import { NAV_GROUPS, NAV_ITEMS } from "../lib/navigation";

type Tree = { [key: string]: string | Tree };

/** Every leaf as [dotted key, text]; plural forms are leaves "key.one" / "key.other". */
function leaves(tree: Tree, prefix = ""): Array<[string, string]> {
  return Object.entries(tree).flatMap(([k, v]) =>
    typeof v === "string" ? [[`${prefix}${k}`, v]] : leaves(v, `${prefix}${k}.`),
  ) as Array<[string, string]>;
}

const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

const EN = leaves(en as unknown as Tree);
const TR = leaves(tr as unknown as Tree);

/** Texts that are the same in both languages on purpose (names, brands, technical terms). */
const SAME_IN_TR = new Set([
  // CRM-6: provider names (brands) and "Site" (the same word in Turkish).
  "crmEmail.providers.GMAIL",
  "crmEmail.providers.MICROSOFT",
  // EMAIL-SETUP E1: the providers' names on System administration → E-mail integrations (brands).
  "owner.emailIntegrations.provider.GMAIL",
  "owner.emailIntegrations.provider.MICROSOFT",
  "crmEmail.connect.site",
  "crmEmail.mailboxes.site",
  // EMAIL-SETUP E2: "Port", the protocol names and the server line (technical terms).
  "crmEmail.imap.port",
  "crmEmail.imap.servers",
  "crmEmail.imap.starttls",
  "crmEmail.imap.tls",
  // DP-393: a counter at its limit ("100+"): a number and a sign.
  "crmEmail.client.countMax",
  // UX-SCALE-3 (DP-506): a filter's label with its count ("{label} ({count})"): no words.
  "seo.overview.list.filterCount",
  "content.media.list.filterCount",
  // CRM R1: "Site" (the same word in Turkish).
  "crmMeetings.fields.siteId",
  // CRM R4: "Site" and "Normal" (the same words in Turkish).
  "crmTasks.fields.siteId",
  "crmTasks.list.site",
  "crmTasks.priority.NORMAL",
  // CRM R2: provider names (brands) and "Site" (the same word in Turkish).
  "crmCalendarSync.providers.MICROSOFT",
  "crmCalendarSync.connect.site",
  // ML-ADMIN-B: "Form" (the same word in Turkish) and two lines made only of placeholders.
  "uiTextsPage.row.form",
  "legal.texts.workflow.events.at",
  "legal.texts.workflow.events.by",
  // DP-293: the same word in Turkish ("Limit", "Model", "Site", "Platform"), a range and "UTC".
  "ai.budgets.limit",
  "ai.budgets.limitField",
  "ai.budgets.siteScope",
  "ai.engine.concurrencyHint",
  "ai.filters.model",
  "ai.filters.site",
  "ai.time.local",
  "ai.time.utc",
  "ai.usage.platform",
  "language.english",
  "language.turkish",
  "shell.environments.staging",
  "shell.environments.production",
  "nav.items.seo.label",
  "auth.logoAlt",
  // ML-12a: a name, technical terms, or a message made only of parameters
  "catalog.common.site",
  "catalog.common.tabs.seo",
  "catalog.issues.spec.invalid_range",
  "catalog.list.review.when.known",
  "catalog.media.documents.fields.typeOption",
  "catalog.taxonomy.categories.slug",
  // ML-12b: technical terms and the word "Site" (the same in Turkish)
  "companyReview.current.slug",
  "companyReview.list.site",
  // ML-12c: messages made only of parameters and punctuation, and the technical term noindex
  "content.api.path.menu",
  "content.api.path.seo",
  "content.api.pathWords.noindex",
  "content.common.registry.stage",
  "content.editor.fields.item",
  "content.editor.fields.listCountRange",
  "content.editor.seo.title",
  "content.editor.seo.titleFallback",
  "content.editor.translationTabs.menuWarnings.item",
  "content.menus.references.change",
  "content.pages.news.headingAfter",
  // A1.2 (DP-215): "Canonical" is the technical term in Turkish too.
  "seo.overview.redirected.canonical",
  // ML-12d: "SEO" and "Noindex" are technical terms; two formats with parameters only.
  "seo.overview.filters.noindex",
  "seo.overview.list.noindex",
  "seo.overview.metaTitle",
  "seo.overview.title",
  "seo.redirects.find.withCount",
  "seo.redirects.row.event",
  "seo.tabs.label",
  // ML-12e Overview: "{greeting}, {name}". ADM-1: a site's share of a reading ("{site} {count}").
  "dashboard.overview.greeting",
  "dashboard.kpi.bySite",
  // ADM-1: the audit log's "Site" and "Platform" (the same words in Turkish) and a language's
  // "public" (the console's term, as the Content area's site languages).
  "auditLog.filters.site",
  "auditLog.list.site",
  "auditLog.list.platform",
  "sitesPage.locale.public",
  // ML-12e: the word "Site" (the same in Turkish), messages made only of parameters, a name, CRM
  "leads.list.site",
  // DP-039: the Members screen — "Site", "CRM" and the empty value "—" are the same words.
  "members.list.site",
  "members.detail.site",
  "members.detail.crm",
  "members.detail.none",
  // COM-1: the site switcher's name in Admin > SEO ("Site" in both languages, as leads.list.site).
  "seo.common.site",
  "staff.assign.site",
  "staff.invite.site",
  "staff.page.unknownSite",
  "staff.page.roleSite",
  "staff.page.membershipNotActive",
  "owner.modules.crm.name",
  // CRM-1: the CRM navigation entry ("CRM", a technical term) and the word "Site" (as above).
  "nav.items.crm.label",
  "crm.form.site",
  // CRM-2: the lead page's CRM panel is titled "CRM" in both languages.
  "crm.leadPanel.title",
  "crm.list.site",
  // CRM-5: "Site" is the same word in Turkish.
  "crm.manual.site",
  // ML-13b: the word "Site", the technical term CMS, and a format made only of parameters
  "translationPackages.ai.site",
  "translationPackages.export.site",
  "translationPackages.types.cms",
  "translationPackages.report.filterChip",
  // DP-404: a format made only of parameters ("{source} · {site}").
  "notifications.detail.lead",
  // DP-016: the media library's size of a file and its upload failure line (parameters only).
  "content.media.card.size",
  "content.media.upload.failed",
]);

describe("dictionary completeness (EN source, TR)", () => {
  it("TR has exactly the English keys, every text non-empty", () => {
    expect(TR.map(([k]) => k)).toEqual(EN.map(([k]) => k));
    for (const [key, text] of [...EN, ...TR]) expect(text.trim(), key).not.toBe("");
  });

  it("TR uses the same parameters as English in every message", () => {
    const english = new Map(EN);
    for (const [key, text] of TR)
      expect(placeholders(text), key).toEqual(placeholders(english.get(key)!));
  });

  it("TR is translated: only names, brands and technical terms stay English", () => {
    const english = new Map(EN);
    const same = TR.filter(([key, text]) => text === english.get(key)).map(([k]) => k);
    expect(same.sort()).toEqual([...SAME_IN_TR].sort());
  });

  it("counts the keys of this release", () => {
    // ML-11 scope: shell, navigation, auth, errors, 404 and the error boundary (ADR-028 D15);
    // ML-12a adds the Products/Catalog area (catalog.*), ML-12b the Company Review area, ML-12c
    // the Content area (content.*), ML-12d the SEO area (seo.*).
    expect(EN.length).toBe(TR.length);
    expect(EN.length).toBeGreaterThan(200);
    expect(EN.filter(([k]) => k.startsWith("catalog.")).length).toBeGreaterThan(1000);
    expect(EN.filter(([k]) => k.startsWith("companyReview.")).length).toBeGreaterThan(200);
    // ML-12c: the Content area (pages, news, editor, menus, CMS contract texts, API messages)
    expect(EN.filter(([k]) => k.startsWith("content.")).length).toBeGreaterThan(500);
    // ML-12d: the SEO area (overview, redirects, rule messages, history).
    expect(EN.filter(([k]) => k.startsWith("seo.")).length).toBeGreaterThan(200);
    // ML-12e: Leads, Staff and access, the owner console and the overview.
    expect(EN.filter(([k]) => k.startsWith("leads.")).length).toBeGreaterThan(200);
    expect(EN.filter(([k]) => k.startsWith("staff.")).length).toBeGreaterThan(100);
    expect(EN.filter(([k]) => k.startsWith("owner.")).length).toBeGreaterThan(80);
    expect(EN.filter(([k]) => k.startsWith("dashboard.")).length).toBeGreaterThan(70);
  });

  it("a missing or an extra Turkish key is a compile error", () => {
    const { tryAgain, ...common } = tr.common;
    expect(tryAgain).toBe("Tekrar dene");
    // @ts-expect-error a dictionary without `common.tryAgain` does not satisfy Messages
    const missing: Messages = { ...tr, common };
    // @ts-expect-error a key English does not have is rejected too
    const extra: Messages = { ...tr, common: { ...tr.common, unknownKey: "x" } };
    // @ts-expect-error an unknown key cannot be translated
    createTranslator("tr")("common.unknownKey");
    // @ts-expect-error a message with a parameter needs it
    createTranslator("tr")("shell.environment");
    // @ts-expect-error a plural needs its count
    createTranslator("tr")("time.days", {});
    expect(missing && extra).toBeTruthy();
  });
});

describe("error codes: the admin translates by code (ADR-028 D15)", () => {
  const codes = Object.keys(DEFAULT_ERROR_MESSAGES) as ErrorCode[];

  it("English equals the contract's text for every code", () => {
    expect(Object.keys(en.errors).sort()).toEqual([...codes].sort());
    for (const code of codes) expect(en.errors[code], code).toBe(DEFAULT_ERROR_MESSAGES[code]);
  });

  it("Turkish has a message for every code; the codes themselves never change", () => {
    for (const code of codes) expect(tr.errors[code], code).not.toBe(DEFAULT_ERROR_MESSAGES[code]);
    const t = createTranslator("tr");
    expect(failureMessage("other", "FORBIDDEN", t)).toBe(tr.errors.FORBIDDEN);
    expect(failureMessage("link", "AUTH_TOKEN_INVALID", t)).toBe(tr.link.failure.link);
  });

  it("keeps the English link messages and policy texts byte for byte", () => {
    expect(failureMessage("rate", null)).toBe(
      "Too many attempts. Wait a few minutes before trying again.",
    );
    expect(failureMessage("other", "CONFLICT_STATE")).toBe(
      "This action is not possible in the current state.",
    );
    expect(failureMessage("other", null)).toBe("Something went wrong. Try again in a moment.");
    expect(POLICY_MESSAGES.too_short).toBe("Use at least 12 characters.");
    expect(COOKIES_BLOCKED_MESSAGE).toMatch(/^This browser did not keep the secure sign-in cookie/);
  });

  it("writes the recovery-code file in the console's language", () => {
    const codes = ["ABCDE-12345"];
    expect(recoveryCodesText(codes, "r***@x.test")).toBe(
      [
        "Dream Petroleum admin console: recovery codes",
        "Account: r***@x.test",
        "",
        "Each code works once, for sign-in when your authenticator is not at hand.",
        "Keep this file offline and out of shared folders.",
        "",
        "ABCDE-12345",
        "",
      ].join("\n"),
    );
    const turkish = recoveryCodesText(codes, "r***@x.test", createTranslator("tr"));
    expect(turkish).toContain("Hesap: r***@x.test");
    expect(turkish).toContain("ABCDE-12345");
  });
});

describe("t(): parameters, plural rules, fallback", () => {
  const enT = createTranslator("en");
  const trT = createTranslator("tr");

  it("fills parameters", () => {
    expect(enT("shell.environment", { name: "Staging" })).toBe("Environment: Staging");
    expect(trT("shell.environment", { name: "Staging" })).toBe("Ortam: Staging");
    expect(interpolate("{a} and {b}", { a: 1 })).toBe("1 and {b}");
  });

  it("chooses plural forms with Intl.PluralRules", () => {
    expect(enT("time.days", { count: 1 })).toBe("1 day");
    expect(enT("time.days", { count: 2 })).toBe("2 days");
    expect(enT("time.days", { count: 0 })).toBe("0 days");
    expect(trT("time.days", { count: 1 })).toBe("1 gün");
    expect(trT("time.days", { count: 5 })).toBe("5 gün");
    expect(pluralCategory("en", 1)).toBe("one");
    expect(pluralCategory("tr", 1)).toBe("one");
    expect(pluralCategory("tr", 2)).toBe("other");
  });

  it("returns one string per key, also for nested keys", () => {
    expect(enT("nav.items.staff.label")).toBe("Staff and access");
    expect(trT("nav.items.staff.label")).toBe("Personel ve erişim");
    expect(lookup(en, "nav.items")).toBeUndefined();
  });

  it("falls back to English, then to the key, for an unknown key at run time", () => {
    const loose = trT as unknown as (k: string) => string;
    expect(loose("does.not.exist")).toBe("does.not.exist");
  });

  it("navigation keeps its English labels; every item and group has a message", () => {
    expect(NAV_ITEMS.find((i) => i.slug === "staff")?.label).toBe("Staff and access");
    for (const item of NAV_ITEMS) {
      expect(trT(`nav.items.${item.id}.label`)).not.toBe("");
      expect(item.label).toBe(en.nav.items[item.id].label);
    }
    for (const group of NAV_GROUPS) expect(group.label).toBe(en.nav.groups[group.id]);
  });
});

describe("language cookie (dp-admin-locale)", () => {
  it("accepts only en and tr; everything else is English", () => {
    expect(ADMIN_LOCALES).toEqual(["en", "tr"]);
    expect(DEFAULT_ADMIN_LOCALE).toBe("en");
    expect(parseAdminLocale("tr")).toBe("tr");
    expect(parseAdminLocale("en")).toBe("en");
    for (const bad of [
      undefined,
      null,
      "",
      "TR",
      "tr-TR",
      "nl",
      "de",
      "tr;",
      " tr",
      "<b>",
      1,
      {},
    ]) {
      expect(parseAdminLocale(bad), String(bad)).toBe("en");
      expect(isAdminLocale(bad)).toBe(false);
    }
  });

  it("is a plain display cookie: path-wide, one year, SameSite=Lax, Secure on https", () => {
    expect(ADMIN_LOCALE_COOKIE).toBe("dp-admin-locale");
    expect(localeCookie("tr", true)).toBe(
      "dp-admin-locale=tr; Path=/; Max-Age=31536000; SameSite=Lax; Secure",
    );
    expect(localeCookie("en", false)).toBe(
      "dp-admin-locale=en; Path=/; Max-Age=31536000; SameSite=Lax",
    );
  });

  it("never reaches the API: the proxy forwards only the two session cookies", () => {
    expect(ALLOWED_COOKIES).not.toContain(ADMIN_LOCALE_COOKIE);
    expect(
      filterCookieHeader("dp-admin-locale=tr; __Host-dp_admin_session=abc; dp-admin-theme=dark"),
    ).toBe("__Host-dp_admin_session=abc");
    expect(filterCookieHeader("dp-admin-locale=tr")).toBeNull();
    expect(allowedSetCookies(["dp-admin-locale=tr; Path=/"])).toEqual([]);
  });
});

describe("format module: English unchanged, Turkish per tr-TR", () => {
  const now = new Date("2026-11-23T12:00:00Z");
  const ago = (ms: number) => new Date(now.getTime() - ms);

  it("relative times", () => {
    expect(relativeTime(ago(20_000), now)).toBe("just now");
    expect(relativeTime(ago(12 * 60_000), now)).toBe("12 min ago");
    expect(relativeTime(ago(3 * 3_600_000), now)).toBe("3 h ago");
    expect(relativeTime(ago(86_400_000), now)).toBe("1 day ago");
    expect(relativeTime(ago(2 * 86_400_000), now)).toBe("2 days ago");
    expect(relativeTime(ago(-25 * 60_000), now)).toBe("in 25 min");
    expect(relativeTime(ago(20_000), now, "tr")).toBe("az önce");
    expect(relativeTime(ago(12 * 60_000), now, "tr")).toBe("12 dk önce");
    expect(relativeTime(ago(2 * 86_400_000), now, "tr")).toBe("2 gün önce");
    expect(relativeTime(ago(-25 * 60_000), now, "tr")).toBe("25 dk sonra");
  });

  it("numbers, clock, long date, greeting", () => {
    expect(formatNumber(12345.5)).toBe("12,345.5");
    expect(formatNumber(12345.5, "tr")).toBe("12.345,5");
    expect(formatClock(now)).toBe("13:00");
    expect(formatClock(now, undefined, "tr")).toBe("13:00");
    expect(formatLongDate(now)).toBe("Monday 23 November");
    expect(formatLongDate(now, undefined, "tr")).toBe("23 Kasım Pazartesi");
    expect(greeting(now)).toBe("Good afternoon");
    expect(greeting(now, undefined, "tr")).toBe("İyi günler");
  });

  it("the credential link expiry is the pre-ML-11 English format", () => {
    const before = new Intl.DateTimeFormat("en-GB", {
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "Europe/Amsterdam",
      timeZoneName: "short",
    });
    expect(formatLinkExpiry(now)).toBe(before.format(now));
    expect(formatLinkExpiry(now, "tr")).toMatch(/^23 Kas/);
  });
});
