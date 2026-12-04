/**
 * ML-3 (DP-236, ADR-028 D3): the language prefix of the BV site's public addresses.
 *
 * Two kinds of address meet here:
 *  - the PUBLIC address a visitor sees: `/en/about-us`, `/nl/over-ons`, `/en/products/x`;
 *  - the STORED address the platform API speaks (ML-2, `cmsLocaleAddress` with
 *    `CMS_LOCALE_PREFIX_DEFAULT = false`): the default language without a prefix (`/about-us`),
 *    every other language under its prefix (`/nl/over-ons`). Redirect rows (DP-210/211/212) and
 *    menu targets (DP-219) are stored the same way.
 *
 * The site translates between the two in one place (this module, used by `proxy.ts`, the pages
 * and the link helpers); the API, its data and the redirect rows are unchanged by ML-3.
 *
 * Pure functions only (no Next.js, no fetch, no `@/` imports) so `node --test` runs them as is.
 */

/**
 * ML-ADMIN-B (DP-437 B5): a route language is a language tag, not a code list. The site knows
 * the languages it was built with (`PREBUILT_LOCALES`: prerendered, with bundled dictionaries) and
 * every language the API has named public in this process (`registerSiteLocales`, called with
 * each answer of the language list). Which of them a visitor may see stays data (`public`): the
 * proxy answers 404 under a language that is not public (ML-3).
 */
export const PREBUILT_LOCALES = ["en", "nl"] as const;
export type RouteLocale = string;

/** The source language: stored addresses without a prefix are in it (ADR-028 D3). */
export const DEFAULT_LOCALE: RouteLocale = "en";

/** Open Graph locale per language (ML-5); other languages derive it from their tag. */
const OG_LOCALES: Record<string, string> = { en: "en_GB", nl: "nl_NL" };

const TAG = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
let known: readonly string[] = PREBUILT_LOCALES;

/**
 * B5: the languages the API listed as public join the route languages of this server process
 * (never removed while it runs: a language hidden again answers 404 as "not public", instead of
 * turning its addresses into unprefixed page paths).
 */
export function registerSiteLocales(locales: readonly string[]): void {
  const add = locales.filter(
    (l) => TAG.test(l) && l.length <= 35 && !known.includes(l) && !TECHNICAL_SEGMENTS.includes(l),
  );
  if (add.length) known = [...known, ...add];
}

/** Whether a value is shaped like a language tag of a route (not whether the site has it). */
export function isLocaleTag(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 35 &&
    TAG.test(value) &&
    !TECHNICAL_SEGMENTS.includes(value)
  );
}

/** The route languages known now (prebuilt first). */
export function routeLocales(): readonly string[] {
  return known;
}

/**
 * First segments that are never a page address in a language: framework, API, previews, forms,
 * document and image downloads, static media (as `SEO_INTERNAL_SEGMENTS` in @dream/contracts).
 * A link to them is never given a language prefix.
 */
export const TECHNICAL_SEGMENTS: readonly string[] = [
  "_next",
  "__dp",
  "api",
  // DP-016: the CMS media library's files.
  "cms-media",
  "lead-form",
  "media",
  "preview",
  "product-documents",
  "product-images",
];

/** Files the site answers at its root; never prefixed. */
const SITE_FILES: readonly string[] = ["favicon.ico", "robots.txt", "sitemap.xml"];

export function isRouteLocale(value: unknown): value is RouteLocale {
  return typeof value === "string" && known.includes(value);
}

/** The `og:locale` of a language. */
export function ogLocale(locale: RouteLocale): string {
  const fixed = OG_LOCALES[locale];
  if (fixed) return fixed;
  const [lang = locale, region] = locale.split("-");
  return `${lang}_${(region ?? lang).toUpperCase()}`;
}

/** Splits `/nl/over-ons` into the language and the path inside it (`/over-ons`); null without a prefix. */
export function splitLocale(pathname: string): { locale: RouteLocale; rest: string } | null {
  const first = pathname.split("/")[1] ?? "";
  if (!isRouteLocale(first)) return null;
  const rest = pathname.slice(first.length + 1);
  if (rest !== "" && !rest.startsWith("/")) return null;
  return { locale: first, rest: rest === "" ? "/" : rest };
}

/** The public address of a site path in a language: `("en", "/") → "/en"`, `("nl", "/x") → "/nl/x"`. */
export function localePath(locale: RouteLocale, path: string): string {
  if (!path.startsWith("/")) throw new Error(`localePath: not a site path: ${path}`);
  return path === "/" ? `/${locale}` : `/${locale}${path}`;
}

/** Splits an href into its path and the rest (`?query` and/or `#hash`). */
function splitHref(href: string): { path: string; tail: string } {
  const cut = href.search(/[?#]/);
  return cut === -1 ? { path: href, tail: "" } : { path: href.slice(0, cut), tail: href.slice(cut) };
}

/**
 * The href a page in `locale` links with. Only addresses of the site's pages get the prefix:
 * external links, `mailto:`/`tel:`, same-page anchors, technical endpoints, site files and
 * addresses that already carry a language prefix stay as written. Used for hard-coded links and
 * for the links inside CMS content and menus (which are stored without the default prefix).
 */
export function localizeHref(locale: RouteLocale, href: string): string {
  if (!href.startsWith("/") || href.startsWith("//") || href.startsWith("/\\")) return href;
  const { path, tail } = splitHref(href);
  const first = path.split("/")[1] ?? "";
  if (TECHNICAL_SEGMENTS.includes(first) || SITE_FILES.includes(first)) return href;
  if (isRouteLocale(first)) return href;
  return `${localePath(locale, path === "" ? "/" : path)}${tail}`;
}

/**
 * The stored address of a page in a language (what the API's `seo/resolve` and redirect rows
 * use): the default language without a prefix, any other under it (`cmsLocaleAddress`).
 */
export function storedAddress(locale: RouteLocale, rest: string): string {
  return locale === DEFAULT_LOCALE ? rest : localePath(locale, rest);
}

/**
 * The public address of a redirect target stored by the API (DP-210/211/212 rows: `/about-us`,
 * `/products?category=x`, `/nl/over-ons`, or an https URL). A site path without a language prefix
 * is an address of the default language and gets its prefix, so the visitor reaches the final
 * address in ONE hop instead of `/en/old → /new → /en/new`. Absolute URLs stay as they are.
 */
export function publicRedirectTarget(target: string): string {
  if (/^https?:\/\//i.test(target)) return target;
  if (!target.startsWith("/") || target.startsWith("//")) return target;
  const { path } = splitHref(target);
  const first = path.split("/")[1] ?? "";
  if (TECHNICAL_SEGMENTS.includes(first) || SITE_FILES.includes(first)) return target;
  return localizeHref(DEFAULT_LOCALE, target);
}

/**
 * Deep copy of a view (CMS page, menu, footer, home sections) with every internal link prefixed
 * for `locale`: every string property whose name ends with `href`/`Href` is passed through
 * `localizeHref`. Text, images and other fields are untouched.
 */
export function localizeLinks<T>(value: T, locale: RouteLocale): T {
  return walk(value, locale) as T;
}

function walk(value: unknown, locale: RouteLocale): unknown {
  if (Array.isArray(value)) return value.map((v) => walk(v, locale));
  if (value === null || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    out[key] = typeof v === "string" && /href$/i.test(key) ? localizeHref(locale, v) : walk(v, locale);
  }
  return out;
}

// --- language selector (ADR-028 D3/D7, ML-7) -----------------------------------------------------

export interface LanguageOption {
  locale: RouteLocale;
  /** The language's own name, as a visitor of that language reads it. */
  label: string;
  /** Where the option goes; null while the language is not open to visitors (`available`). */
  href: string | null;
  current: boolean;
  /** Public on the site (data, `SiteLocale.public`): only then is the option a link. */
  available: boolean;
}

const LANGUAGE_NAMES: Record<string, string> = { en: "English", nl: "Nederlands" };

/** The language's own name ("Deutsch"); the fixed names of the prebuilt languages unchanged. */
export function languageName(locale: RouteLocale): string {
  const fixed = LANGUAGE_NAMES[locale];
  if (fixed) return fixed;
  try {
    const name = new Intl.DisplayNames([locale], { type: "language", fallback: "code" }).of(locale);
    return name ? name.charAt(0).toLocaleUpperCase(locale) + name.slice(1) : locale;
  } catch {
    return locale;
  }
}

/**
 * ML-7: the options of the language selector, every language the site has routes for, in route
 * order. A public language goes to the counterpart of the current page when one is published in
 * it (`alternates`, public addresses), otherwise to that language's home; never to a guessed
 * address. A language that is not public is listed without a link (`available: false`; the
 * selector says it is coming soon): it becomes a link by data alone when it is made public, and the
 * server still answers 404 under its prefix until then. Never used for automatic redirects.
 */
export function languageOptions(
  current: RouteLocale,
  publicLocales: readonly string[],
  alternates: Partial<Record<RouteLocale, string>> = {},
): LanguageOption[] {
  // ML-ADMIN-B (B5): the prebuilt languages (a hidden one listed without a link, as before), then
  // every other public language in the site's order.
  const prebuilt: readonly string[] = PREBUILT_LOCALES;
  const list = [...prebuilt, ...publicLocales.filter((l) => !prebuilt.includes(l))];
  if (!list.includes(current)) list.push(current);
  return list.map((locale) => {
    const available = publicLocales.includes(locale);
    return {
      locale,
      label: languageName(locale),
      href: available ? (alternates[locale] ?? localePath(locale, "/")) : null,
      current: locale === current,
      available,
    };
  });
}

/**
 * ML-7: the routes on which a query keeps its meaning in another language (the catalogue list's
 * `?category=`). Everywhere else a language change starts without the query.
 */
const QUERY_ROUTES: readonly string[] = ["/products"];

/** The query to carry from `current` (a public address) to `target` (both "?…" or ""). */
export function carriedQuery(current: string, target: string, search: string): string {
  const a = splitLocale(current);
  const b = splitLocale(target);
  if (!a || !b || a.rest !== b.rest || !QUERY_ROUTES.includes(a.rest)) return "";
  return search.startsWith("?") && search.length > 1 ? search : "";
}
