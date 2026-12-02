/**
 * ADM-1: the console's own read endpoints that replace the admin's sample data and placeholders.
 *
 * - Overview (DP-083): real counts per site, each block only for the sites where the viewer holds
 *   the module's read permission (`null` = no access there, never 0). BV and Corporate stay apart:
 *   every count is per site; the console adds them up only for the sites it shows.
 * - Audit (DP-070, roadmap A2): the standard audit stream the viewer may read (`audit:read` on a
 *   site; platform events need it platform-wide). Metadata is never returned; the protected
 *   stream stays in the owner console.
 * - Sites (DP-316, roadmap A3): the sites, their domain and languages (`site:read`, read-only).
 */
import { z } from "zod";
import { UuidSchema } from "../auth/common.js";
import { SiteLocaleSchema } from "../site-locales.js";

const IsoDate = z.iso.datetime({ offset: true });
const Count = z.number().int().nonnegative();
const SiteKeySchema = z.enum(["BV", "CORPORATE"]);

// --- overview (DP-083) -------------------------------------------------------------------------

export const ADMIN_OVERVIEW_API = "/api/v1/admin/overview";

/** content:read — CMS pages (design pages, templates' pages; no fragments) and news articles. */
export const OverviewContentSchema = z.strictObject({
  pages: Count,
  pagesPublished: Count,
  news: Count,
  newsPublished: Count,
});

/** product:read — the site's product listings and those the public site shows. */
export const OverviewProductsSchema = z.strictObject({
  listed: Count,
  /** Published and visible: what the public catalogue shows. */
  published: Count,
});

/** lead:read — leads of the site. */
export const OverviewLeadsSchema = z.strictObject({
  new: Count,
  /** NEW, CONTACTED and QUALIFIED (LEAD_OPEN_STATUSES). */
  open: Count,
});

/** crm:read — customers (companies) and tasks of the site. */
export const OverviewCrmSchema = z.strictObject({
  companies: Count,
  /** TODO and IN_PROGRESS. */
  openTasks: Count,
  /** Open and past their due time. */
  overdueTasks: Count,
  /** Open tasks the viewer owns. */
  myOpenTasks: Count,
});

export const OverviewSiteSchema = z.strictObject({
  id: UuidSchema,
  key: SiteKeySchema,
  name: z.string(),
  primaryDomain: z.string(),
  content: OverviewContentSchema.nullable(),
  products: OverviewProductsSchema.nullable(),
  leads: OverviewLeadsSchema.nullable(),
  crm: OverviewCrmSchema.nullable(),
});
export type OverviewSite = z.infer<typeof OverviewSiteSchema>;

/**
 * `GET /api/v1/admin/overview`: the sites where the viewer reads at least one of the blocks (in
 * site-key order); an empty list when the viewer's roles read none of them (not an error).
 */
export const AdminOverviewResponseSchema = z.strictObject({
  generatedAt: IsoDate,
  sites: z.array(OverviewSiteSchema),
});
export type AdminOverviewResponse = z.infer<typeof AdminOverviewResponseSchema>;

// --- audit (DP-070, A2) ------------------------------------------------------------------------

export const ADMIN_AUDIT_API = "/api/v1/admin/audit";
export const AUDIT_PAGE_DEFAULT = 50;
export const AUDIT_PAGE_MAX = 100;

export const AuditOutcomeSchema = z.enum(["SUCCESS", "DENIED", "FAILURE"]);
export type AuditOutcome = z.infer<typeof AuditOutcomeSchema>;

/**
 * Query of `GET /api/v1/admin/audit`. `site`: a site id or "platform" (events without a site);
 * `action`: a prefix of the event code (e.g. "iam." or "cms.page"); `before`: the `nextBefore`
 * of the previous page.
 */
export const AuditListQuerySchema = z.strictObject({
  site: z.union([UuidSchema, z.literal("platform")]).optional(),
  outcome: AuditOutcomeSchema.optional(),
  action: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^[a-z0-9_.:-]+$/)
    .optional(),
  before: z
    .string()
    .max(100)
    .regex(/^[0-9TZ:.+-]+_[0-9a-f-]{36}$/)
    .optional(),
  limit: z.coerce.number().int().min(1).max(AUDIT_PAGE_MAX).optional(),
});
export type AuditListQuery = z.infer<typeof AuditListQuerySchema>;

export const AuditEventSchema = z.strictObject({
  id: UuidSchema,
  occurredAt: IsoDate,
  actorType: z.enum(["USER", "SYSTEM", "BOOTSTRAP"]),
  /** The actor's name (null for system events or a user the viewer cannot name). */
  actor: z.string().nullable(),
  action: z.string(),
  resourceType: z.string(),
  resourceId: z.string().nullable(),
  siteId: UuidSchema.nullable(),
  outcome: AuditOutcomeSchema,
  /** The refusal reason code, or the reason an administrator gave (masked on write). */
  reason: z.string().nullable(),
});
export type AuditEventItem = z.infer<typeof AuditEventSchema>;

export const AuditSiteSchema = z.strictObject({
  id: UuidSchema,
  key: SiteKeySchema,
  name: z.string(),
});

export const AuditListResponseSchema = z.strictObject({
  items: z.array(AuditEventSchema),
  /** Cursor of the next (older) page; null on the last page. */
  nextBefore: z.string().nullable(),
  /** The sites whose events the viewer reads (filter choices). */
  sites: z.array(AuditSiteSchema),
  /** The viewer reads platform events (siteId null) too. */
  platform: z.boolean(),
});
export type AuditListResponse = z.infer<typeof AuditListResponseSchema>;

// --- sites (DP-316, A3) ------------------------------------------------------------------------

export const ADMIN_SITES_API = "/api/v1/admin/sites";

export const AdminSiteSchema = z.strictObject({
  id: UuidSchema,
  key: SiteKeySchema,
  name: z.string(),
  primaryDomain: z.string(),
  /** The source language (`Site.defaultLocale`, migration data; see `SiteLocale.isDefault`). */
  defaultLocale: z.string(),
  /** ML-ADMIN-A: the language a visitor gets at `/` (`SiteLocale.publicDefault`). */
  publicDefaultLocale: z.string(),
  locales: z.array(SiteLocaleSchema),
  /**
   * ML-ADMIN-B (DP-437 B6): the languages whose interface dictionary is complete (the source, and
   * every language without a missing key): only these can be made public or the visitor default.
   */
  uiLocales: z.array(z.string()),
  /** B6: per language, the interface keys still missing (0 for complete languages). */
  uiMissing: z.record(z.string(), z.number().int().nonnegative()),
  /** B6: per language, whether the legal texts of the forms are published for this site. */
  legalForms: z.record(z.string(), z.boolean()),
});
export type AdminSite = z.infer<typeof AdminSiteSchema>;

/** `GET /api/v1/admin/sites` (site:read, platform): every site, read-only. */
export const AdminSitesResponseSchema = z.strictObject({
  sites: z.array(AdminSiteSchema),
  /**
   * NL-1: the viewer holds `site:manage` (platform; MFA step-up when used) and may switch a
   * language's visibility. Held, not "step-up fresh": the screen asks for the step-up on use.
   */
  canManage: z.boolean(),
});
export type AdminSitesResponse = z.infer<typeof AdminSitesResponseSchema>;

// --- language visibility (NL-1, DP-431, ADR-028 D14) ---------------------------------------------

/** `POST /api/v1/admin/sites/:siteId/locales/:locale/visibility` */
export const adminSiteLocaleVisibilityApi = (siteId: string, locale: string): string =>
  `${ADMIN_SITES_API}/${encodeURIComponent(siteId)}/locales/${encodeURIComponent(locale)}/visibility`;

/**
 * Switch whether visitors see a language of a site (`SiteLocale.public`). `site:manage`
 * (platform) with a fresh MFA step-up (AUTH_STEP_UP_REQUIRED otherwise), audit
 * `site.locale_changed` (old and new flag). 409 CONFLICT_STATE `locale:is_default` for the
 * default language (it is always public), `locale:not_enabled` to make a disabled language
 * public; 404 for an unknown site or language. Setting the current value changes nothing and
 * writes no event (`changed: false`).
 */
export const AdminSiteLocaleVisibilityRequestSchema = z.strictObject({
  public: z.boolean(),
});
export type AdminSiteLocaleVisibilityRequest = z.infer<
  typeof AdminSiteLocaleVisibilityRequestSchema
>;

export const AdminSiteLocaleVisibilityResponseSchema = z.strictObject({
  site: AdminSiteSchema,
  changed: z.boolean(),
});
export type AdminSiteLocaleVisibilityResponse = z.infer<
  typeof AdminSiteLocaleVisibilityResponseSchema
>;

// --- language management (ML-ADMIN-A, DP-436, ADR-028 "ML-ADMIN-A as built") ---------------------
//
// Every change below needs `site:manage` (platform) with a fresh MFA step-up
// (AUTH_STEP_UP_REQUIRED otherwise), runs in one transaction and writes one audit event with the
// old and new values. Setting the current value changes nothing and writes no event
// (`changed: false`). 404 for an unknown site or language; 409 CONFLICT_STATE with detail
// `{ path: "locale", rule }` for a refused change:
//  - `exists`: the language is already a language of the site;
//  - `invalid_tag`: not an addable BCP 47 tag (`isAddableLocaleTag`);
//  - `too_many`: the site has `MAX_SITE_LOCALES` languages;
//  - `is_source`: the source language is never disabled or hidden;
//  - `is_default`: the public default is never disabled or hidden (choose another one first);
//  - `is_public`: a public language is hidden before it is disabled;
//  - `not_enabled` / `not_public`: the public default must be enabled and public;
//  - `ui_unavailable`: the language's interface dictionary still misses keys (ML-ADMIN-B, DP-437);
//  - `order`: the order is not exactly the site's languages, each once;
//  - `changed`: a concurrent change won; reload and try again.

/** The answer of every language change: the site as it is now. */
export const AdminSiteChangeResponseSchema = AdminSiteLocaleVisibilityResponseSchema;
export type AdminSiteChangeResponse = AdminSiteLocaleVisibilityResponse;

/** `POST /api/v1/admin/sites/:siteId/locales` — add a language (never public, never a default). */
export const adminSiteLocalesApi = (siteId: string): string =>
  `${ADMIN_SITES_API}/${encodeURIComponent(siteId)}/locales`;

export const AdminSiteLocaleAddRequestSchema = z.strictObject({
  /** BCP 47, canonical form ("de", "pt-BR"). */
  locale: z.string().trim().min(2).max(35),
  /** Open the language for editing at once (default true); it stays hidden from visitors. */
  enabled: z.boolean().optional(),
});
export type AdminSiteLocaleAddRequest = z.infer<typeof AdminSiteLocaleAddRequestSchema>;

/** `POST /api/v1/admin/sites/:siteId/locales/:locale/enabled` — open or close for editing. */
export const adminSiteLocaleEnabledApi = (siteId: string, locale: string): string =>
  `${adminSiteLocalesApi(siteId)}/${encodeURIComponent(locale)}/enabled`;

export const AdminSiteLocaleEnabledRequestSchema = z.strictObject({ enabled: z.boolean() });
export type AdminSiteLocaleEnabledRequest = z.infer<typeof AdminSiteLocaleEnabledRequestSchema>;

/** `POST /api/v1/admin/sites/:siteId/default-locale` — the visitor's default language. */
export const adminSiteDefaultLocaleApi = (siteId: string): string =>
  `${ADMIN_SITES_API}/${encodeURIComponent(siteId)}/default-locale`;

export const AdminSiteDefaultLocaleRequestSchema = z.strictObject({ locale: z.string().max(35) });
export type AdminSiteDefaultLocaleRequest = z.infer<typeof AdminSiteDefaultLocaleRequestSchema>;

/** `POST /api/v1/admin/sites/:siteId/locale-order` — the order of the language lists. */
export const adminSiteLocaleOrderApi = (siteId: string): string =>
  `${ADMIN_SITES_API}/${encodeURIComponent(siteId)}/locale-order`;

export const AdminSiteLocaleOrderRequestSchema = z.strictObject({
  /** Every language of the site exactly once, in the new order. */
  locales: z.array(z.string().max(35)).min(1).max(50),
});
export type AdminSiteLocaleOrderRequest = z.infer<typeof AdminSiteLocaleOrderRequestSchema>;

// --- content completeness of a language (ML-ADMIN-A, DP-436) -----------------------------------

/**
 * `GET /api/v1/admin/sites/:siteId/locales/:locale/completeness` (`site:read`): how much of the
 * source language's translatable content exists in `locale`, per kind of content, from the same
 * units an ML-13 translation package holds (published CMS pages, menus and footers with their SEO
 * fields, catalogue listings, categories, specification names and image alt texts).
 *  - `missing`: no text in the language yet; `outdated`: the source changed after the
 *    translation was made; `current`: translated from the current source;
 *  - `reviewPending` / `reviewed`: AI drafts with their review mark (NL-1);
 *  - the source language itself answers 409 `locale:is_source` (it is the reference).
 * ML-ADMIN-B (DP-437 B9): `ui` counts the interface keys, `legal` the form texts and the
 * privacy policy of the language; `notCovered` stays for compatibility and is empty.
 */
export const adminSiteLocaleCompletenessApi = (siteId: string, locale: string): string =>
  `${adminSiteLocalesApi(siteId)}/${encodeURIComponent(locale)}/completeness`;

export const CompletenessKindSchema = z.enum([
  "cms",
  "listing",
  "category",
  "spec",
  "image",
  "ui",
  "legal",
]);
export type CompletenessKind = z.infer<typeof CompletenessKindSchema>;

export const CompletenessCountsSchema = z.strictObject({
  total: z.number().int().nonnegative(),
  current: z.number().int().nonnegative(),
  outdated: z.number().int().nonnegative(),
  missing: z.number().int().nonnegative(),
  reviewPending: z.number().int().nonnegative(),
  reviewed: z.number().int().nonnegative(),
});
export type CompletenessCounts = z.infer<typeof CompletenessCountsSchema>;

export const AdminSiteLocaleCompletenessResponseSchema = z.strictObject({
  siteId: UuidSchema,
  locale: z.string(),
  sourceLocale: z.string(),
  /** Share of `total` that is `current`, 0…100 (whole number; 100 when there is nothing). */
  percent: z.number().int().min(0).max(100),
  totals: CompletenessCountsSchema,
  kinds: z.array(
    z.strictObject({ kind: CompletenessKindSchema, counts: CompletenessCountsSchema }),
  ),
  notCovered: z.array(z.enum(["ui", "legal"])),
});
export type AdminSiteLocaleCompletenessResponse = z.infer<
  typeof AdminSiteLocaleCompletenessResponseSchema
>;
