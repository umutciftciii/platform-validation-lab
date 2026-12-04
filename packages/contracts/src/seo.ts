/**
 * DP-207: the technical SEO base of the public sites (BV first).
 *
 *  - `GET /api/v1/public/seo/resolve?path=` answers whether a public address has live content on
 *    the site of the proxy key (200 `{ path, kind }`, otherwise 404; a CMS page or article that was
 *    live there and was taken off carries the detail `unpublished`). The site server asks it
 *    BEFORE rendering, so an unknown address answers a real HTTP 404 instead of a streamed
 *    not-found page with status 200 ("soft 404"; DP-050 finding).
 *  - `GET /api/v1/public/seo/sitemap` lists the indexable live addresses of the site: published
 *    CMS pages and articles without noindex, the live products, and the fixed list pages. Drafts,
 *    unpublished, hidden or archived content never appears.
 *  - Indexing policy: a site is indexable only in production, with an explicit switch and a
 *    valid public origin (fail closed). Locally (DEV) and on staging everything stays noindex.
 */
import { z } from "zod";

export const PUBLIC_SEO_API = "/api/v1/public/seo";

const IsoDate = z.iso.datetime({ offset: true });

export const SEO_PATH_KINDS = ["home", "page", "article", "product", "products", "news"] as const;
export type SeoPathKind = (typeof SEO_PATH_KINDS)[number];

const SEGMENT = "[a-z0-9]+(?:-[a-z0-9]+)*";
/**
 * Addresses the resolve endpoint answers with live content: "/", "/<slug>", "/news/<slug>",
 * "/products/<slug>". DP-212: any other address that `seoLegacyPath` accepts is answered with its
 * redirect only (never with live content).
 */
export const SEO_RESOLVABLE_PATH = new RegExp(
  `^/(?:(?:news|products)/${SEGMENT}|(?:${SEGMENT})?)$`,
);

// --- DP-212: addresses of the old site (legacy URL map, ADR-024 D9) -----------------------------

/**
 * The locale prefixes of the old sites: dreampetroleumbv.com (`/en/…`, `/tr/…`) and, COM-6, the
 * old dreampetroleum.com, which also served Russian, Chinese, Spanish and German (`/ru`, `/zh`,
 * `/es`, `/de`). Their homes may be redirect sources; other two-letter first segments stay
 * reserved for the sites' own languages.
 */
export const SEO_LEGACY_LOCALES: readonly string[] = ["en", "tr", "ru", "zh", "es", "de"];

/**
 * First segments that belong to the site itself (framework, API, previews, forms, documents,
 * images, the static files under `public/media` and, DP-016, the CMS media library's files under
 * `/cms-media`): never an old address, never looked up.
 */
export const SEO_INTERNAL_SEGMENTS: readonly string[] = [
  "_next",
  "__dp",
  "api",
  "cms-media",
  "lead-form",
  "media",
  "preview",
  "product-documents",
  "product-images",
];

/** Files the site answers itself at its root. */
export const SEO_SITE_FILES: readonly string[] = ["/favicon.ico", "/robots.txt", "/sitemap.xml"];

/** At most this many segments and characters in an old address (the old site used at most 3). */
export const SEO_LEGACY_MAX_SEGMENTS = 6;
export const SEO_LEGACY_MAX_LENGTH = 300;

/**
 * One segment of an old address: ASCII letters, digits, ".", "_", "~", "-", starting and ending
 * with a letter or digit (so no "..", no hidden ".x" segment, no percent-escapes, no "/" tricks).
 */
const LEGACY_SEGMENT = /^[A-Za-z0-9](?:[A-Za-z0-9._~-]*[A-Za-z0-9])?$/;

/**
 * DP-212: the lookup form of an address the site does not serve in its own form (an address of
 * the old site such as `/en/About-Us`, `/en/blog_detail/<slug>/1`, `/en/contact-us.html`):
 * lower case, without a trailing slash. null when it can never be a redirect source (malformed,
 * too long or deep, `..`, an internal segment or a site file); such a request is simply a 404.
 *
 * Lower case is the only normalisation: the old site's addresses were lower case, so an
 * upper-case spelling of one reaches the same redirect. Nothing else is guessed (".html" is not
 * stripped: `/en/contact-us.html` answered 404 on the old site, so it is a source of its own only
 * when the map names it).
 */
export function seoLegacyPath(path: string): string | null {
  if (path.length > SEO_LEGACY_MAX_LENGTH || !path.startsWith("/")) return null;
  const p = path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
  if (p === "/") return null;
  const segments = p.slice(1).split("/");
  if (segments.length > SEO_LEGACY_MAX_SEGMENTS) return null;
  if (!segments.every((s) => LEGACY_SEGMENT.test(s) && !s.includes(".."))) return null;
  const lower = p.toLowerCase();
  if (SEO_INTERNAL_SEGMENTS.includes(lower.split("/")[1] ?? "")) return null;
  if (SEO_SITE_FILES.includes(lower)) return null;
  return lower;
}

/** The address has live content of this kind. */
export const PublicSeoResolveLiveSchema = z.strictObject({
  path: z.string(),
  kind: z.enum(SEO_PATH_KINDS),
});

/**
 * DP-210: the address has no live content but an active redirect (a page, article or product
 * moved; DP-211/DP-212 add manual and imported ones). `target` is a path of the same site
 * (optionally with a query) or an https URL; never another redirect's source (no chain).
 */
export const PublicSeoResolveRedirectSchema = z.strictObject({
  path: z.string(),
  redirect: z.strictObject({
    target: z.string().min(1).max(500),
    statusCode: z.union([z.literal(301), z.literal(302)]),
    /**
     * DP-211: false for a redirect bound to a query (`/old?id=5`): the target is sent as is.
     * Missing or true: the request's query is kept when the target has none (DP-210).
     */
    keepQuery: z.boolean().optional(),
  }),
});

export const PublicSeoResolveResponseSchema = z.union([
  PublicSeoResolveLiveSchema,
  PublicSeoResolveRedirectSchema,
]);
export type PublicSeoResolveResponse = z.infer<typeof PublicSeoResolveResponseSchema>;

/**
 * ML-5 (DP-019, ADR-028 D3): a published counterpart of a sitemap address in another PUBLIC
 * language (same translation group), at its path inside that language. Listed only when the
 * counterpart is itself in the sitemap (indexable, its own canonical): hreflang is reciprocal.
 */
export const PublicSitemapAlternateSchema = z.strictObject({
  locale: z.string().min(2).max(35),
  path: z.string().startsWith("/"),
});
export type PublicSitemapAlternate = z.infer<typeof PublicSitemapAlternateSchema>;

export const PublicSitemapEntrySchema = z.strictObject({
  /** The path inside its language ("/about-us"); the site adds the language prefix (ML-3). */
  path: z.string().startsWith("/"),
  /** ML-5: the language of the address; only public languages are ever listed. */
  locale: z.string().min(2).max(35),
  kind: z.enum(SEO_PATH_KINDS),
  lastModified: IsoDate.nullable(),
  /** ML-5: the counterparts in the other public languages (empty: no hreflang). */
  alternates: z.array(PublicSitemapAlternateSchema).max(20),
});
export type PublicSitemapEntry = z.infer<typeof PublicSitemapEntrySchema>;

export const PublicSitemapResponseSchema = z.strictObject({
  entries: z.array(PublicSitemapEntrySchema).max(5000),
});
export type PublicSitemapResponse = z.infer<typeof PublicSitemapResponseSchema>;

// --- indexing policy ----------------------------------------------------------------------------

export type SeoDeployEnv = "local" | "staging" | "production";

/** Reads DP_DEPLOY_ENV like the API does; anything unknown counts as production (fail closed). */
export function seoDeployEnv(raw: string | undefined): SeoDeployEnv {
  const v = (raw ?? "local").trim() || "local";
  return v === "local" || v === "staging" ? v : "production";
}

/** Local default origin of the BV site (the DEV port), used for canonical URLs in development. */
export const BV_LOCAL_ORIGIN = "http://localhost:3110";
/** COM-1: local default origin of the corporate site (its DEV port). */
export const CORPORATE_LOCAL_ORIGIN = "http://localhost:3111";

/**
 * The public origin of a site (scheme + host, no path) from its environment value. https only
 * outside local development; locally an unset value falls back to the local origin. null: no
 * usable origin (no canonical URLs, no indexing).
 */
export function seoPublicOrigin(
  raw: string | undefined,
  deployEnv: SeoDeployEnv,
  localDefault: string = BV_LOCAL_ORIGIN,
): string | null {
  const value = raw?.trim() || (deployEnv === "local" ? localDefault : "");
  // scheme://host[:port] with an optional trailing slash; no user info, path, query or fragment.
  const m =
    /^(https?):\/\/([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*)(:\d{1,5})?\/?$/i.exec(
      value,
    );
  if (!m) return null;
  const scheme = m[1]!.toLowerCase();
  if (scheme !== "https" && !(scheme === "http" && deployEnv === "local")) return null;
  const port = m[3] && !(scheme === "https" ? m[3] === ":443" : m[3] === ":80") ? m[3] : "";
  return `${scheme}://${m[2]!.toLowerCase()}${port}`;
}

export interface SeoPolicy {
  deployEnv: SeoDeployEnv;
  origin: string | null;
  /** Whether search engines may index the site (robots.txt allows, pages carry no noindex). */
  indexable: boolean;
}

/**
 * The SEO policy of a site from its environment: `DP_DEPLOY_ENV`, the public origin variable and
 * `DP_SEO_INDEXING`. Indexable only when all hold: production, `DP_SEO_INDEXING=on` and a valid
 * https origin. Everything else (local/DEV, staging, a missing or wrong value) is noindex.
 */
export function seoPolicy(env: {
  deployEnv: string | undefined;
  origin: string | undefined;
  indexing: string | undefined;
  /** COM-1: the site's local origin (default: the BV site's). */
  localOrigin?: string;
}): SeoPolicy {
  const deployEnv = seoDeployEnv(env.deployEnv);
  const origin = seoPublicOrigin(env.origin, deployEnv, env.localOrigin);
  const indexable = deployEnv === "production" && env.indexing?.trim() === "on" && origin !== null;
  return { deployEnv, origin, indexable };
}

/**
 * ML-5 (ADR-028 D3): the public address of a path inside a language — every language under its
 * prefix, the default one included: `("en", "/") → "/en"`, `("nl", "/over-ons") → "/nl/over-ons"`.
 * The same rule as the BV site's `localePath` (apps/web-bv/lib/locale-routing.ts); the admin's
 * SEO previews use it so they show the address the site renders.
 */
export function seoLocalePath(locale: string, path: string): string {
  const p = path.startsWith("/") ? path : `/${path}`;
  return p === "/" ? `/${locale}` : `/${locale}${p}`;
}

/** The Open Graph locale of a language (`og:locale`): en → en_GB, nl → nl_NL. */
export const SEO_OG_LOCALES: Readonly<Record<string, string>> = {
  en: "en_GB",
  nl: "nl_NL",
  tr: "tr_TR",
};

/** The canonical absolute URL of a site path ("/products/x"); query and fragment are dropped. */
export function canonicalUrl(origin: string, path: string): string {
  const clean = path.split(/[?#]/, 1)[0] || "/";
  return `${origin.replace(/\/+$/, "")}${clean.startsWith("/") ? clean : `/${clean}`}`;
}

// --- structured data (schema.org JSON-LD) -------------------------------------------------------

export interface OrganizationLd {
  name: string;
  origin: string;
  /** ML-5: the site's home in the page's language ("/en"); default "/". */
  homePath?: string;
  logoPath: string;
  email?: string | null;
  telephone?: string | null;
}

export function organizationJsonLd(o: OrganizationLd): Record<string, unknown> {
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: o.name,
    url: canonicalUrl(o.origin, o.homePath ?? "/"),
    logo: canonicalUrl(o.origin, o.logoPath),
    ...(o.email ? { email: o.email } : {}),
    ...(o.telephone ? { telephone: o.telephone } : {}),
  };
}

export interface ProductLd {
  origin: string;
  path: string;
  name: string;
  code: string;
  description: string | null;
  category: string | null;
  imagePaths: readonly string[];
}

/**
 * A Product without offers: the site publishes no prices (B2B, quote on request), and no rating,
 * review or brand is invented (the snapshot names no manufacturer). Only fields of the published
 * snapshot are used.
 */
export function productJsonLd(p: ProductLd): Record<string, unknown> {
  return {
    "@context": "https://schema.org",
    "@type": "Product",
    name: p.name,
    sku: p.code,
    url: canonicalUrl(p.origin, p.path),
    ...(p.description ? { description: p.description } : {}),
    ...(p.category ? { category: p.category } : {}),
    ...(p.imagePaths.length ? { image: p.imagePaths.map((i) => canonicalUrl(p.origin, i)) } : {}),
  };
}

/**
 * JSON-LD as the text of a `<script type="application/ld+json">`: `<` is escaped so content can
 * never close the script element.
 */
export function jsonLdText(data: unknown): string {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}

// --- DP-209: admin-managed SEO --------------------------------------------------------------------

/**
 * DP-209: the SEO fields an editor manages (CMS pages and articles, BV product listings, the site
 * defaults). Lengths are advice, never a blocker: the stored maximum is the hard limit, the
 * recommended length only produces a warning in the admin (`seoLengthWarning`).
 */
export const SEO_TEXT_LIMITS = {
  title: { max: 120, recommended: 60 },
  description: { max: 320, recommended: 160, short: 50 },
  ogTitle: { max: 120, recommended: 70 },
  ogDescription: { max: 320, recommended: 200 },
} as const;
export type SeoTextField = keyof typeof SEO_TEXT_LIMITS;

/**
 * A readable warning when a value is longer (or, for the description, shorter) than search
 * engines and link previews show; null when the length is fine or the field is empty (the
 * fallback applies). Never a validation error.
 */
export function seoLengthWarning(
  field: SeoTextField,
  value: string | null | undefined,
): string | null {
  const n = (value ?? "").trim().length;
  if (n === 0) return null;
  const limit = SEO_TEXT_LIMITS[field];
  if (n > limit.recommended) {
    return `${n} characters: about ${limit.recommended} are shown, the rest may be cut off.`;
  }
  if ("short" in limit && n < limit.short) {
    return `${n} characters: a description of ${limit.short}–${limit.recommended} characters works best.`;
  }
  return null;
}

/** First path segments a canonical address may never name (app internals, forms, previews). */
export const SEO_CANONICAL_BLOCKED_SEGMENTS: readonly string[] = [
  "_next",
  "__dp",
  "api",
  "lead-form",
  "preview",
  "product-documents",
  "product-images",
];

const CANONICAL_PATH = new RegExp(`^/(?:${SEGMENT}(?:/${SEGMENT}){0,2})?$`);

/**
 * DP-209: a canonical override is a path of the same site ("/about-us", "/products/x"), never a
 * URL: the site makes it absolute with its own public origin, so a canonical can never point at
 * another host, a scheme such as javascript:, a protocol-relative //host, a query or a fragment.
 * At most three lower-case kebab-case segments; app internals (`/api`, `/preview`, …) are refused.
 * Empty, null or missing: the page's own address (stored as null).
 */
export const SeoCanonicalPathSchema = z
  .string()
  .trim()
  .max(200)
  .nullish()
  .transform((v) => (v ? v : null))
  .refine(
    (v) =>
      v === null ||
      (CANONICAL_PATH.test(v) && !SEO_CANONICAL_BLOCKED_SEGMENTS.includes(v.split("/")[1] ?? "")),
    { message: "canonical" },
  );

/** Whether a stored canonical override is usable (the site checks again before rendering). */
export function seoCanonicalPathIsValid(path: string | null | undefined): path is string {
  return typeof path === "string" && SeoCanonicalPathSchema.safeParse(path).success && path !== "";
}

/**
 * Whether a page is its own canonical address: no override, or an override equal to its path.
 * Only such pages belong in the sitemap (a page that names another canonical is a duplicate).
 */
export function seoIsSelfCanonical(
  path: string,
  canonicalPath: string | null | undefined,
): boolean {
  return !canonicalPath || canonicalPath === path;
}

/** The SEO of a published product (DP-209), carried by its snapshot; null fields fall back. */
export const ProductSeoSchema = z.strictObject({
  title: z.string().nullable(),
  description: z.string().nullable(),
  ogTitle: z.string().nullable(),
  ogDescription: z.string().nullable(),
  canonicalPath: z.string().nullable(),
  noindex: z.boolean(),
  /** One of the snapshot's images; null: the cover, then the site default. */
  ogImageId: z.uuid().nullable(),
});
export type ProductSeo = z.infer<typeof ProductSeoSchema>;

export const EMPTY_PRODUCT_SEO: ProductSeo = {
  title: null,
  description: null,
  ogTitle: null,
  ogDescription: null,
  canonicalPath: null,
  noindex: false,
  ogImageId: null,
};

/**
 * DP-209: the site-wide SEO defaults, the published `bv.site-seo` fragment (CMS). Used where a
 * page has no value of its own. `null` while the fragment is not published: the site then uses
 * the defaults in its code (BV: `apps/web-bv/lib/seo.ts`).
 */
export const PublicSiteSeoSettingsSchema = z.strictObject({
  siteName: z.string(),
  defaultTitle: z.string(),
  defaultDescription: z.string(),
  /** COM-1: null on a site without a default image (the corporate site has no assets yet). */
  defaultOgImage: z.string().startsWith("/").nullable(),
});
export type PublicSiteSeoSettings = z.infer<typeof PublicSiteSeoSettingsSchema>;

export const PublicSiteSeoResponseSchema = z.strictObject({
  settings: PublicSiteSeoSettingsSchema.nullable(),
  publishedAt: IsoDate.nullable(),
});
export type PublicSiteSeoResponse = z.infer<typeof PublicSiteSeoResponseSchema>;

// --- DP-210: slug changes and redirects (ADR-024 D7/D8) -------------------------------------------

/** Where a redirect came from (DP-210 writes SLUG_CHANGE; DP-211 MANUAL, DP-212 IMPORT). */
export const SITE_REDIRECT_ORIGINS = ["MANUAL", "SLUG_CHANGE", "IMPORT"] as const;
export type SiteRedirectOrigin = (typeof SITE_REDIRECT_ORIGINS)[number];

/**
 * Sites whose frontend applies the redirects (the proxy of each site). Only there does a slug
 * change of a published page, article or product keep the old address; elsewhere it moves as
 * before. COM-1: the corporate site's proxy applies them too.
 */
export const REDIRECT_SITE_KEYS: readonly string[] = ["BV", "CORPORATE"];

/**
 * COM-1: sites whose frontend has the product catalogue routes (`/products`, `/products/<slug>`).
 * The corporate site has none yet (its portfolio pages are content pages), so the API neither
 * resolves nor lists catalogue addresses for it.
 */
export const CATALOGUE_SITE_KEYS: readonly string[] = ["BV"];

/** Whether an https URL target or a same-site path (the DB CHECK of SiteRedirect, simplified). */
export function seoRedirectTargetIsSitePath(target: string): boolean {
  return target.startsWith("/") && !target.startsWith("//");
}

/**
 * The absolute Location of a redirect for a request: a site path keeps the request's query when
 * the target has none (campaign parameters survive a moved page), an https URL is used as is.
 * DP-211: a redirect bound to a query (`keepQuery` false) sends its target unchanged.
 */
export function seoRedirectLocation(
  target: string,
  requestSearch: string,
  keepQuery = true,
): string {
  if (!seoRedirectTargetIsSitePath(target)) return target;
  return !keepQuery || target.includes("?") || !requestSearch || requestSearch === "?"
    ? target
    : `${target}${requestSearch.startsWith("?") ? requestSearch : `?${requestSearch}`}`;
}
