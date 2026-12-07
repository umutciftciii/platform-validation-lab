/**
 * COOKIE-1 (ADR-035): the cookie consent of the two public sites, managed in the admin.
 *
 * Content: one CMS fragment per site and language — `bv.site-cookies` (BV, EN/NL) and
 * `corporate.site-cookies` (Corporate, EN/TR). No second content system: draft, publication,
 * history, restore, translation and audit are the CMS's (ADR-020); permissions are the CMS's
 * (`content:edit` drafts, `content:publish` publishes, per site). The fragment holds the banner and
 * dialog texts, the categories and the cookie inventory of that site only. The cookie policy text
 * is a separate, versioned legal text (`COOKIE_POLICY`, Content → Legal texts) with its own legal
 * review; the two are never mixed.
 *
 * Rules (every function here is pure; the sites and the admin share them):
 *  - Categories: `necessary` (always on, cannot be refused) and the optional `preferences`,
 *    `analytics`, `marketing`, off until the visitor turns them on. A category is "in use" when the
 *    inventory lists at least one cookie in it. Only optional categories in use are offered.
 *  - The banner appears on a first visit only when the site has an optional category in use; a site
 *    that sets only necessary cookies asks nothing (nothing to consent to) but keeps "Cookie
 *    settings" in the footer and the cookie policy.
 *  - The choice is kept in a first-party cookie (`dp_consent`, 180 days) with the consent revision
 *    it was given under and the cookie policy version shown. The revision is the editor's number
 *    (`consentRevision`, raised by hand for a significant change) plus the optional categories in
 *    use, so adding a new optional category asks every visitor again without anyone remembering to
 *    raise the number. A choice under another revision counts as no choice.
 *  - Withdrawing (or refusing) stops what the page controls at once and removes the first-party
 *    cookies of the refused categories listed in the inventory. Third-party cookies on other
 *    domains cannot be removed by the site (the policy says so). Necessary cookies are never
 *    removed.
 *  - Google Analytics 4 (the only integration that exists, Corporate, COM-6) loads only after
 *    `analytics` was granted, with advertising features off (Consent Mode).
 */
import { z } from "zod";
import { privacyPublication, type PrivacyDeployEnv, type PrivacyPublication } from "./privacy.js";

// --- keys ------------------------------------------------------------------------------------------

export const CMS_COOKIE_SETTINGS_KEYS = {
  BV: "bv.site-cookies",
  CORPORATE: "corporate.site-cookies",
} as const;
export type CmsCookieSettingsKey =
  (typeof CMS_COOKIE_SETTINGS_KEYS)[keyof typeof CMS_COOKIE_SETTINGS_KEYS];
export function cmsIsCookieSettings(templateKey: string): templateKey is CmsCookieSettingsKey {
  return (
    templateKey === CMS_COOKIE_SETTINGS_KEYS.BV ||
    templateKey === CMS_COOKIE_SETTINGS_KEYS.CORPORATE
  );
}

export const PUBLIC_COOKIE_SETTINGS_API = "/api/v1/public/cms/cookie-settings";

export const COOKIE_CATEGORY_KEYS = ["necessary", "preferences", "analytics", "marketing"] as const;
export type CookieCategoryKey = (typeof COOKIE_CATEGORY_KEYS)[number];
export const OPTIONAL_COOKIE_CATEGORIES = ["preferences", "analytics", "marketing"] as const;
export type OptionalCookieCategory = (typeof OPTIONAL_COOKIE_CATEGORIES)[number];
const CATEGORY_CODE: Readonly<Record<OptionalCookieCategory, string>> = {
  preferences: "p",
  analytics: "a",
  marketing: "m",
};

/** The cookie that keeps the visitor's choice (necessary: it is the choice itself). */
export const CONSENT_COOKIE = "dp_consent";
/** 180 days, in seconds. */
export const CONSENT_MAX_AGE = 180 * 24 * 60 * 60;
/** The event the footer's "Cookie settings" sends to reopen the dialog. */
export const COOKIE_SETTINGS_OPEN_EVENT = "dp:cookie-settings";
/** Sent after the choice cookie was written (every reader of the choice renders again). */
export const COOKIE_CHOICE_EVENT = "dp:cookie-choice";

// --- content (the CMS fragment) --------------------------------------------------------------------

// eslint-disable-next-line no-control-regex -- matching control characters is the purpose
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine((v) => !CONTROL.test(v), { message: "control_characters" })
    .pipe(z.string().min(1));

/** A cookie name, or the start of the names of a family (`_ga_`), as browsers store them. */
export const COOKIE_NAME = /^[A-Za-z0-9_.-]{1,100}$/;

export const CookieCategoryContentSchema = z.strictObject({
  key: z.enum(COOKIE_CATEGORY_KEYS),
  title: text(80),
  description: text(600),
});

export const CookieInventoryItemSchema = z.strictObject({
  /** The cookie's name, or with `match: "prefix"` the start every name of the family has. */
  name: z.string().trim().regex(COOKIE_NAME, { message: "cookie_name" }),
  match: z.enum(["exact", "prefix"]),
  category: z.enum(COOKIE_CATEGORY_KEYS),
  /** Who sets it ("Dream Petroleum BV", "Google"); not translated. */
  provider: text(120),
  /** First party: set for this site's own domain (the site can remove it); third: another one. */
  party: z.enum(["first", "third"]),
  duration: text(80),
  purpose: text(400),
});
export type CookieInventoryItem = z.infer<typeof CookieInventoryItemSchema>;

export const CookieBannerLabelsSchema = z.strictObject({
  acceptAll: text(40),
  rejectOptional: text(40),
  customize: text(40),
  save: text(40),
  alwaysOn: text(40),
  /** The dialog's heading and the footer link ("Cookie settings"). */
  settings: text(60),
  policyLink: text(60),
  saved: text(120),
  /** The cookie policy page: the heading of the inventory and its columns. */
  inventoryTitle: text(80),
  cookieName: text(40),
  provider: text(40),
  duration: text(40),
  purpose: text(40),
  /** Shown in the dialog when the site sets no optional cookie. */
  noOptional: text(300),
});
export type CookieBannerLabels = z.infer<typeof CookieBannerLabelsSchema>;

export const CookieSettingsContentSchema = z
  .strictObject({
    /**
     * Raised by hand for a significant change of the policy's scope: every visitor is asked again.
     * (A new optional category in use asks again by itself, see `cookieConsentRevision`.)
     */
    consentRevision: z.number().int().min(1).max(999),
    banner: z.strictObject({ title: text(120), text: text(800) }),
    labels: CookieBannerLabelsSchema,
    categories: z.array(CookieCategoryContentSchema).min(1).max(COOKIE_CATEGORY_KEYS.length),
    cookies: z.array(CookieInventoryItemSchema).max(80),
  })
  .superRefine((v, ctx) => {
    const keys = v.categories.map((c) => c.key);
    if (!keys.includes("necessary")) {
      ctx.addIssue({
        code: "custom",
        path: ["categories"],
        message: "necessary_required",
        params: { rule: "necessary_required" },
      });
    }
    keys.forEach((k, i) => {
      if (keys.indexOf(k) !== i) {
        ctx.addIssue({
          code: "custom",
          path: ["categories", i, "key"],
          message: "duplicate",
          params: { rule: "duplicate" },
        });
      }
    });
    const seen = new Set<string>();
    v.cookies.forEach((c, i) => {
      if (!keys.includes(c.category)) {
        ctx.addIssue({
          code: "custom",
          path: ["cookies", i, "category"],
          message: "category_missing",
          params: { rule: "category_missing" },
        });
      }
      const id = `${c.match}:${c.name}`;
      if (seen.has(id)) {
        ctx.addIssue({
          code: "custom",
          path: ["cookies", i, "name"],
          message: "duplicate",
          params: { rule: "duplicate" },
        });
      }
      seen.add(id);
      // The choice cookie is necessary, always (refusing must never remove the refusal).
      if (c.category !== "necessary" && covers(c, CONSENT_COOKIE)) {
        ctx.addIssue({
          code: "custom",
          path: ["cookies", i, "category"],
          message: "consent_cookie_necessary",
          params: { rule: "consent_cookie_necessary" },
        });
      }
    });
  });
export type CookieSettingsContent = z.infer<typeof CookieSettingsContentSchema>;

/** The translatable texts of the fragment (dot paths); everything else is structure. */
export function cookieSettingsTextPath(path: string): boolean {
  return (
    /^banner\.(title|text)$/.test(path) ||
    /^labels\.[a-zA-Z]+$/.test(path) ||
    /^categories\.\d+\.(title|description)$/.test(path) ||
    /^cookies\.\d+\.(duration|purpose)$/.test(path)
  );
}

// --- derived rules ---------------------------------------------------------------------------------

function covers(item: { name: string; match: "exact" | "prefix" }, name: string): boolean {
  return item.match === "exact" ? item.name === name : name.startsWith(item.name);
}

/** The optional categories the inventory uses, in the fixed order. */
export function optionalCategoriesInUse(
  cookies: readonly Pick<CookieInventoryItem, "category">[],
): OptionalCookieCategory[] {
  return OPTIONAL_COOKIE_CATEGORIES.filter((k) => cookies.some((c) => c.category === k));
}

/**
 * The consent revision: the editor's number and the optional categories in use (`3-a`: revision 3,
 * analytics; `1-0`: nothing optional). A choice given under another revision is asked again.
 */
export function cookieConsentRevision(
  content: Pick<CookieSettingsContent, "consentRevision" | "cookies">,
): string {
  const scope = optionalCategoriesInUse(content.cookies)
    .map((k) => CATEGORY_CODE[k])
    .join("");
  return `${content.consentRevision}-${scope || "0"}`;
}

// --- public shape --------------------------------------------------------------------------------

export const PublicCookieCategorySchema = CookieCategoryContentSchema.extend({
  /** `necessary`: always on. */
  required: z.boolean(),
  /** The inventory lists a cookie in it (an optional category not in use is never offered). */
  inUse: z.boolean(),
});

export const PublicCookieSettingsSchema = z.strictObject({
  locale: z.string(),
  revision: z.string().regex(/^\d{1,3}-(0|p?a?m?)$/),
  banner: z.strictObject({ title: z.string(), text: z.string() }),
  labels: CookieBannerLabelsSchema,
  categories: z.array(PublicCookieCategorySchema),
  cookies: z.array(CookieInventoryItemSchema),
  /**
   * The site's current published cookie policy in this language (legal text `COOKIE_POLICY`), or
   * null. `legalReview` REQUIRED: a draft wording (shown locally and on staging only, as the
   * privacy policy, never in production).
   */
  policy: z
    .strictObject({
      version: z.string(),
      legalReview: z.enum(["REQUIRED", "APPROVED"]),
      text: z.string(),
    })
    .nullable(),
});
export type PublicCookieSettings = z.infer<typeof PublicCookieSettingsSchema>;

export const PublicCookieSettingsResponseSchema = z.strictObject({
  /** Null while the site's fragment is not published in this language (no banner, nothing loads). */
  settings: PublicCookieSettingsSchema.nullable(),
});
export type PublicCookieSettingsResponse = z.infer<typeof PublicCookieSettingsResponseSchema>;

/** The public shape of a published fragment (the API; categories in their stored order). */
export function publicCookieSettings(
  locale: string,
  content: CookieSettingsContent,
  policy: PublicCookieSettings["policy"],
): PublicCookieSettings {
  const inUse = new Set<CookieCategoryKey>(optionalCategoriesInUse(content.cookies));
  return {
    locale,
    revision: cookieConsentRevision(content),
    banner: content.banner,
    labels: content.labels,
    categories: content.categories.map((c) => ({
      ...c,
      required: c.key === "necessary",
      inUse: c.key === "necessary" || inUse.has(c.key),
    })),
    cookies: content.cookies,
    policy,
  };
}

/** The optional categories a visitor is asked about (in use, listed). */
export function offeredCategories(settings: PublicCookieSettings): OptionalCookieCategory[] {
  return settings.categories
    .filter((c) => !c.required && c.inUse)
    .map((c) => c.key as OptionalCookieCategory);
}

/** The cookie policy's production gate: a wording without legal approval is a draft. */
export function cookiePolicyBlockers(settings: PublicCookieSettings | null): string[] {
  const policy = settings?.policy;
  if (!policy) return ["cookie_policy_unpublished"];
  return policy.legalReview === "APPROVED"
    ? []
    : [`legal_review_required:COOKIE_POLICY.${settings.locale}`];
}

/**
 * Whether the cookie policy page may be shown (the privacy policy's rule, DP-095 D-T5): without a
 * published policy never; a wording without legal approval locally and on staging only, as a draft.
 */
export function cookiePolicyPublication(
  settings: PublicCookieSettings | null,
  deployEnv: PrivacyDeployEnv,
): PrivacyPublication {
  const gate = privacyPublication(deployEnv, cookiePolicyBlockers(settings));
  return settings?.policy ? gate : { ...gate, publish: false };
}

// --- the stored choice -----------------------------------------------------------------------------

export type CookieGrants = Readonly<Record<OptionalCookieCategory, boolean>>;
export const NO_GRANTS: CookieGrants = { preferences: false, analytics: false, marketing: false };

export interface CookieChoice {
  revision: string;
  grants: CookieGrants;
  /** Seconds since 1970. */
  decidedAt: number;
  /** The cookie policy version the visitor could read, or null (none published). */
  policyVersion: string | null;
}

const STORED = /^v2:(\d{1,3}-(?:0|p?a?m?)):p([01])a([01])m([01]):(\d{1,12}):([0-9a-z.-]{1,24})$/;

/** The cookie value of a choice (`v2:<revision>:p0a1m0:<seconds>:<policy version or ->`). */
export function encodeCookieChoice(choice: CookieChoice): string {
  const g = choice.grants;
  const policy =
    choice.policyVersion && /^[0-9a-z.-]{1,24}$/.test(choice.policyVersion)
      ? choice.policyVersion
      : "-";
  return `v2:${choice.revision}:p${g.preferences ? 1 : 0}a${g.analytics ? 1 : 0}m${g.marketing ? 1 : 0}:${Math.floor(choice.decidedAt)}:${policy}`;
}

/**
 * The visitor's stored choice from a cookie header, or null (none, broken, or COM-6's `v1` form,
 * which is asked again: its scope was different).
 */
export function readCookieChoice(cookieHeader: string | null | undefined): CookieChoice | null {
  for (const part of (cookieHeader ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1 || part.slice(0, eq).trim() !== CONSENT_COOKIE) continue;
    let raw = part.slice(eq + 1).trim();
    try {
      raw = decodeURIComponent(raw);
    } catch {
      return null;
    }
    const m = STORED.exec(raw);
    if (!m) return null;
    return {
      revision: m[1] as string,
      grants: { preferences: m[2] === "1", analytics: m[3] === "1", marketing: m[4] === "1" },
      decidedAt: Number(m[5]),
      policyVersion: m[6] === "-" ? null : (m[6] as string),
    };
  }
  return null;
}

/** The `document.cookie` assignment that stores a choice. */
export function consentCookieAssignment(choice: CookieChoice, secure: boolean): string {
  return `${CONSENT_COOKIE}=${encodeCookieChoice(choice)}; Max-Age=${CONSENT_MAX_AGE}; Path=/; SameSite=Lax${secure ? "; Secure" : ""}`;
}

/**
 * What is granted now: the stored choice when it was given under the current revision, only for
 * categories still offered; null when the visitor has to be asked (no choice, another revision).
 * A site without optional categories never asks: everything optional stays off.
 */
export function effectiveGrants(
  settings: PublicCookieSettings,
  stored: CookieChoice | null,
): CookieGrants | null {
  const offered = offeredCategories(settings);
  if (offered.length === 0) return NO_GRANTS;
  if (!stored || stored.revision !== settings.revision) return null;
  return {
    preferences: offered.includes("preferences") && stored.grants.preferences,
    analytics: offered.includes("analytics") && stored.grants.analytics,
    marketing: offered.includes("marketing") && stored.grants.marketing,
  };
}

/** Grants for "Accept all" (every offered category) or "Reject optional" (none). */
export function grantsFor(settings: PublicCookieSettings, all: boolean): CookieGrants {
  const offered = offeredCategories(settings);
  return {
    preferences: all && offered.includes("preferences"),
    analytics: all && offered.includes("analytics"),
    marketing: all && offered.includes("marketing"),
  };
}

// --- removing cookies -----------------------------------------------------------------------------

/** The names of the cookies present (`document.cookie`). */
export function cookieNamesIn(cookieHeader: string | null | undefined): string[] {
  const names = new Set<string>();
  for (const part of (cookieHeader ?? "").split(";")) {
    const name = part.split("=")[0]?.trim() ?? "";
    if (name) names.add(name);
  }
  return [...names];
}

/**
 * The cookies present that belong to a refused optional category of the inventory (first party:
 * the site can remove them). A name a necessary entry covers is never returned.
 */
export function cookiesToRemove(
  cookieHeader: string | null | undefined,
  cookies: readonly CookieInventoryItem[],
  grants: CookieGrants,
): string[] {
  const refused = cookies.filter(
    (c) => c.category !== "necessary" && c.party === "first" && !grants[c.category],
  );
  const necessary = cookies.filter((c) => c.category === "necessary");
  return cookieNamesIn(cookieHeader).filter(
    (name) =>
      name !== CONSENT_COOKIE &&
      refused.some((c) => covers(c, name)) &&
      !necessary.some((c) => covers(c, name)),
  );
}

/**
 * The assignments that remove a cookie wherever it may have been set: the host itself and every
 * parent domain (analytics writes to the highest one it can, e.g. `.dreampetroleum.com`).
 */
export function expireCookieAssignments(name: string, hostname: string): string[] {
  const base = `${name}=; Max-Age=0; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT`;
  const out = [base];
  const labels = hostname.split(".");
  if (labels.length < 2 || /^[\d.]+$/.test(hostname) || hostname.includes(":")) return out;
  for (let i = 0; i <= labels.length - 2; i++)
    out.push(`${base}; Domain=.${labels.slice(i).join(".")}`);
  return out;
}

// --- integrations that are not configured (DP-498) -----------------------------------------------

/** GA4's own first-party cookies (`_ga`, `_ga_<container>`), as the Corporate inventory lists them. */
export function isGa4InventoryCookie(item: Pick<CookieInventoryItem, "name" | "match">): boolean {
  return item.name === "_ga" || (item.match === "prefix" && item.name === "_ga_");
}

/**
 * DP-498: the banner text of a site that sets necessary cookies only, per language. Used when the
 * inventory's only optional cookies belong to an integration that is not configured in this
 * environment, so the editor's text (which names that integration) would describe cookies the site
 * never sets.
 */
export const NECESSARY_ONLY_COOKIE_TEXT: Readonly<Record<string, string>> = {
  en: "This site uses only the cookies that are necessary for it to work, such as the one that remembers your cookie choice. We use no analytics or advertising cookies. You can see the details at any time under “Cookie settings”.",
  tr: "Bu site yalnızca çalışması için gerekli olan çerezleri, örneğin çerez tercihinizi hatırlayan çerezi kullanır. Analitik veya reklam çerezi kullanmıyoruz. Ayrıntıları istediğiniz zaman “Çerez ayarları” bölümünde görebilirsiniz.",
  nl: "Deze website gebruikt alleen cookies die nodig zijn om de website te laten werken, zoals de cookie die uw cookiekeuze onthoudt. Wij gebruiken geen analytische of advertentiecookies. U kunt de details altijd bekijken onder “Cookie-instellingen”.",
};

/**
 * DP-498: the published settings as this environment actually behaves. While GA4 has no
 * measurement id (`ga4MeasurementId` null) its cookies are never set, so they leave the inventory,
 * `analytics` stops being in use (no banner, nothing to consent to, nothing offered) and, when no
 * optional category is left, the banner text says so in the page's language. With GA4 configured
 * the settings are returned unchanged: the consent (banner, Consent Mode, opt-out) stays as it is.
 */
export function cookieSettingsForEnvironment(
  settings: PublicCookieSettings,
  opts: { ga4: boolean },
): PublicCookieSettings {
  if (opts.ga4) return settings;
  const cookies = settings.cookies.filter((c) => !isGa4InventoryCookie(c));
  if (cookies.length === settings.cookies.length) return settings;
  const inUse = new Set<CookieCategoryKey>(optionalCategoriesInUse(cookies));
  const scope = optionalCategoriesInUse(cookies)
    .map((k) => CATEGORY_CODE[k])
    .join("");
  const number = settings.revision.split("-")[0] as string;
  const base = settings.locale.split("-")[0] as string;
  return {
    ...settings,
    revision: `${number}-${scope || "0"}`,
    banner:
      inUse.size === 0
        ? {
            ...settings.banner,
            text: NECESSARY_ONLY_COOKIE_TEXT[base] ?? (NECESSARY_ONLY_COOKIE_TEXT["en"] as string),
          }
        : settings.banner,
    categories: settings.categories.map((c) => ({
      ...c,
      inUse: c.key === "necessary" || inUse.has(c.key),
    })),
    cookies,
  };
}

// --- Google Analytics 4 (Corporate, COM-6) ------------------------------------------------------

export const GA4_SCRIPT_ORIGIN = "https://www.googletagmanager.com";
const MEASUREMENT_ID = /^G-[A-Z0-9]{4,16}$/;

/** A GA4 measurement id, or null (unset, empty or not a GA4 id). */
export function ga4MeasurementId(raw: string | null | undefined): string | null {
  const id = raw?.trim().toUpperCase() ?? "";
  return MEASUREMENT_ID.test(id) ? id : null;
}

export function ga4ScriptUrl(id: string): string {
  return `${GA4_SCRIPT_ORIGIN}/gtag/js?id=${encodeURIComponent(id)}`;
}

/** The browser objects the consent runtime uses (real ones in the page, fakes in tests). */
export interface CookieConsentEnv {
  readCookies(): string;
  writeCookie(assignment: string): void;
  hostname: string;
  secure: boolean;
  /** `window` (dataLayer, gtag, the GA4 opt-out flag). */
  win: Record<string, unknown>;
  /** Appends `<script async src>` to the document, marked as an optional script. */
  addScript(src: string): void;
  hasScript(src: string): boolean;
}

type Gtag = (...args: unknown[]) => void;
function gtagOf(env: CookieConsentEnv): Gtag {
  const w = env.win;
  if (!Array.isArray(w["dataLayer"])) w["dataLayer"] = [];
  if (typeof w["gtag"] !== "function") {
    // The documented gtag stub: it pushes its `arguments` object onto the data layer.
    w["gtag"] = function gtag() {
      // eslint-disable-next-line prefer-rest-params -- gtag.js reads Arguments objects
      (w["dataLayer"] as unknown[]).push(arguments);
    };
  }
  return w["gtag"] as Gtag;
}

export type Ga4State = "off" | "loaded" | "resumed" | "stopped";

/**
 * GA4 follows `analytics`: loaded once (or resumed) when granted, stopped at once when not (the
 * official opt-out flag stops every further hit; Consent Mode set to denied). Never adds the script
 * without the grant.
 */
export function applyGa4(
  env: CookieConsentEnv,
  measurementId: string | null,
  analytics: boolean,
): Ga4State {
  if (!measurementId) return "off";
  const flag = `ga-disable-${measurementId}`;
  const src = ga4ScriptUrl(measurementId);
  if (analytics) {
    env.win[flag] = false;
    const gtag = gtagOf(env);
    if (env.hasScript(src)) {
      gtag("consent", "update", { analytics_storage: "granted" });
      return "resumed";
    }
    gtag("consent", "default", {
      analytics_storage: "granted",
      ad_storage: "denied",
      ad_user_data: "denied",
      ad_personalization: "denied",
    });
    gtag("js", new Date());
    gtag("config", measurementId, {
      allow_google_signals: false,
      allow_ad_personalization_signals: false,
    });
    env.addScript(src);
    return "loaded";
  }
  const loaded = env.hasScript(src);
  env.win[flag] = true;
  if (loaded) gtagOf(env)("consent", "update", { analytics_storage: "denied" });
  return loaded ? "stopped" : "off";
}

/**
 * Applies what is granted to the page: the integrations follow their category, and the cookies of
 * the refused categories are removed. `grants` null (not decided yet) counts as nothing granted.
 */
export function applyCookieGrants(
  env: CookieConsentEnv,
  settings: PublicCookieSettings,
  grants: CookieGrants | null,
  integrations: { ga4: string | null },
): { ga4: Ga4State; removed: string[] } {
  const g = grants ?? NO_GRANTS;
  const ga4 = applyGa4(env, integrations.ga4, g.analytics);
  const removed = cookiesToRemove(env.readCookies(), settings.cookies, g);
  for (const name of removed) {
    for (const a of expireCookieAssignments(name, env.hostname)) env.writeCookie(a);
  }
  return { ga4, removed };
}
