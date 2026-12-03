/**
 * ML-13a (DP-244, ADR-028 D13): translation packages — export every source text unit of a site,
 * have it translated outside the system, import the reviewed package as DRAFTS ONLY.
 *
 * Format `dream-translation-package` version 1 (owner decision 2026-11-25: JSON).
 *
 *  - One package = one site, its default language as the source and one other enabled language as
 *    the target. `types` says which parts it holds: "cms" (pages, articles, menus and other
 *    fragments with their titles, addresses and SEO texts) and/or "catalog" (listing texts and
 *    their SEO texts, categories, specification names, alt texts of public images).
 *  - A unit is one text with a stable key `<kind>:<id>:<field>`: the id of the translation group
 *    (CMS), listing, category, specification definition or image. CMS content fields are dot
 *    paths (`content.sections.@<sectionId>.heading`), the same in every language of a group.
 *  - `source` is the text in the source language when the package was exported and `sourceHash`
 *    its SHA-256 (hex, UTF-8). `current`/`currentHash` are the target language's text at export
 *    (null: none). Translators fill `target` only; null or blank means "no translation".
 *  - Import (and its read-only dry run) decides per unit:
 *      outdated  — the source text changed since the export (its hash differs): skipped;
 *      conflict  — the target text changed since the export, the translation's structure differs
 *                  from the source, the address is taken, or the product is archived: skipped;
 *      invalid   — too long, control characters, a bad or reserved address, or a page that would
 *                  need to be created without a title: skipped;
 *      not_found — the page, listing, category, definition or image no longer exists: skipped;
 *      empty     — no target text: nothing to do;
 *      unchanged — the target already holds exactly this text (a repeated import writes nothing);
 *      create / update — written to the draft.
 *    The other units are still processed (owner decision 2026-11-25). A package that does not
 *    match this schema (or whose `source` does not match its `sourceHash`), and a caller without
 *    the permissions of every part the package holds, is refused as a whole.
 *  - A repeated import of the same package writes no content and raises no version (every unit
 *    `unchanged`, `written` all zero). It still writes its one summary audit event
 *    (`translation.package_imported`, the attempt with its digest and counts) — deliberately: an
 *    import is an accountable action even when it changes nothing. No per-row event is written
 *    for a row that does not change.
 *  - CMS source texts are those of the PUBLISHED revision of the default-language page; a newer
 *    draft is not exported, and a page that is not live is out of scope (export and import).
 *  - Nothing is published: CMS texts go into the page's draft (a missing translation is created as
 *    a draft page of the group), catalogue texts into the language rows that the next publication
 *    reads. Publication rows, snapshots and the language's `public` switch are never written.
 */
import { z } from "zod";
import { SEO_TEXT_LIMITS } from "../seo.js";
import { LocaleTagSchema } from "../site-locales.js";
import { UI_TEXT_MAX_LENGTH } from "../ui-texts.js";
import { DESCRIPTION_MAX } from "./catalog.js";
import { ALT_TEXT_MAX } from "./catalog-specs.js";
import { CMS_PAGE_KINDS, CMS_SITE_KEYS } from "./cms.js";

export const TRANSLATION_PACKAGE_API = "/api/v1/admin/translation-packages";
export const TRANSLATION_PACKAGE_FORMAT = "dream-translation-package";
export const TRANSLATION_PACKAGE_VERSION = 1;

/**
 * The JSON body limit of the dry-run and import requests (the only admin JSON routes besides the
 * redirect import with a larger limit, applied by the API and, with ML-13b, the admin proxy).
 */
export const TRANSLATION_PACKAGE_MAX_BODY_BYTES = 4 * 1024 * 1024;
export const TRANSLATION_PACKAGE_BODY_PATH =
  /^\/api\/v1\/admin\/translation-packages\/(dry-run|import)$/;
export const TRANSLATION_PACKAGE_MAX_UNITS = 20_000;
export const TRANSLATION_PACKAGE_MAX_PAGES = 2_000;
/** The longest text of any unit (a listing description is 8000). */
export const TRANSLATION_UNIT_TEXT_MAX = 20_000;

/**
 * ML-ADMIN-B (DP-437, B9): "ui" (the site's interface texts, `SiteUiText`) and "legal" (the form
 * legal texts: imported as drafts of the target language, never published) join the package.
 */
export const TRANSLATION_PACKAGE_TYPES = ["cms", "catalog", "ui", "legal"] as const;
/** The types of an export that names none (unchanged since ML-13a). */
export const TRANSLATION_DEFAULT_EXPORT_TYPES = ["cms", "catalog"] as const;
export const TranslationPackageTypeSchema = z.enum(TRANSLATION_PACKAGE_TYPES);
export type TranslationPackageType = z.infer<typeof TranslationPackageTypeSchema>;

export const TRANSLATION_UNIT_KINDS = [
  "cms",
  "listing",
  "category",
  "spec",
  "image",
  "ui",
  "legal",
] as const;
export const TranslationUnitKindSchema = z.enum(TRANSLATION_UNIT_KINDS);
export type TranslationUnitKind = z.infer<typeof TranslationUnitKindSchema>;

/** The package type a unit kind belongs to. */
export function translationUnitType(kind: TranslationUnitKind): TranslationPackageType {
  return kind === "cms" || kind === "ui" || kind === "legal" ? kind : "catalog";
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const UuidSchema = z.string().regex(new RegExp(`^${UUID}$`));
const KEY = new RegExp(
  `^(${TRANSLATION_UNIT_KINDS.join("|")}):(${UUID}):([A-Za-z0-9@._-]{1,300})$`,
);
const HashSchema = z.string().regex(/^[0-9a-f]{64}$/);

/** The stable key of a unit. */
export function translationUnitKey(kind: TranslationUnitKind, id: string, field: string): string {
  return `${kind}:${id}:${field}`;
}

/** The parts of a unit key, or null when it is not one. */
export function parseTranslationUnitKey(
  key: string,
): { kind: TranslationUnitKind; id: string; field: string } | null {
  const m = KEY.exec(key);
  if (!m) return null;
  return { kind: m[1] as TranslationUnitKind, id: m[2] as string, field: m[3] as string };
}

/** The fields of the catalogue units, with their length limits (the editors' limits). */
export const TRANSLATION_CATALOG_FIELDS = {
  listing: {
    title: 200,
    summary: 500,
    description: DESCRIPTION_MAX,
    "seo.title": SEO_TEXT_LIMITS.title.max,
    "seo.description": SEO_TEXT_LIMITS.description.max,
    "seo.ogTitle": SEO_TEXT_LIMITS.ogTitle.max,
    "seo.ogDescription": SEO_TEXT_LIMITS.ogDescription.max,
  },
  category: { name: 120, description: 1000 },
  spec: { name: 120 },
  image: { alt: ALT_TEXT_MAX },
} as const satisfies Record<
  Exclude<TranslationUnitKind, "cms" | "ui" | "legal">,
  Record<string, number>
>;

/**
 * ML-ADMIN-B (B9): the fields of the interface and legal units. `ui:<source row id>:value` (the
 * value is compared exactly, never trimmed: " in {category}"); `legal:<source version id>:text`
 * (the limit of each document applies on import).
 */
export const TRANSLATION_OTHER_FIELDS = {
  ui: { value: UI_TEXT_MAX_LENGTH },
  legal: { text: TRANSLATION_UNIT_TEXT_MAX },
} as const;

/** The page fields of a CMS unit besides its content texts (`content.<path>`). */
export const TRANSLATION_CMS_PAGE_FIELDS = {
  title: 200,
  slug: 80,
  "seo.title": SEO_TEXT_LIMITS.title.max,
  "seo.description": SEO_TEXT_LIMITS.description.max,
  "seo.ogTitle": SEO_TEXT_LIMITS.ogTitle.max,
  "seo.ogDescription": SEO_TEXT_LIMITS.ogDescription.max,
} as const;

/** Multi-line fields (the editors offer a text area). */
export const TRANSLATION_MULTILINE_FIELDS: ReadonlySet<string> = new Set([
  "listing:summary",
  "listing:description",
  "listing:seo.description",
  "listing:seo.ogDescription",
  "category:description",
  "cms:seo.description",
  "cms:seo.ogDescription",
  "legal:text",
]);

const UnitTextSchema = z.string().max(TRANSLATION_UNIT_TEXT_MAX);

export const TranslationUnitSchema = z.strictObject({
  key: z.string().regex(KEY),
  kind: TranslationUnitKindSchema,
  /** Where the text is shown (page address and title, product, category, …), for translators. */
  context: z.string().max(400),
  /** The length limit of the field (null: checked by the content schema on import). */
  maxLength: z.number().int().min(1).max(TRANSLATION_UNIT_TEXT_MAX).nullable(),
  multiline: z.boolean(),
  source: UnitTextSchema.min(1),
  sourceHash: HashSchema,
  current: UnitTextSchema.nullable(),
  currentHash: HashSchema.nullable(),
  target: UnitTextSchema.nullable(),
});
export type TranslationUnit = z.infer<typeof TranslationUnitSchema>;

/** A CMS page group of the package (what the import needs besides its units). */
export const TranslationPackagePageSchema = z.strictObject({
  groupId: UuidSchema,
  /** The source page (site's default language) and the revision its texts were exported from. */
  sourcePageId: UuidSchema,
  sourceRevisionNumber: z.number().int().min(1),
  kind: z.enum(CMS_PAGE_KINDS),
  templateKey: z.string().min(1).max(80),
  /** The source page's stored path (null for fragments). */
  path: z.string().max(120).nullable(),
  /** The page of the group in the target language at export (null: none yet). */
  targetPageId: UuidSchema.nullable(),
});
export type TranslationPackagePage = z.infer<typeof TranslationPackagePageSchema>;

export const TranslationPackageSchema = z
  .strictObject({
    format: z.literal(TRANSLATION_PACKAGE_FORMAT),
    version: z.literal(TRANSLATION_PACKAGE_VERSION),
    site: z.strictObject({ id: UuidSchema, key: z.enum(CMS_SITE_KEYS) }),
    sourceLocale: LocaleTagSchema,
    targetLocale: LocaleTagSchema,
    exportedAt: z.iso.datetime({ offset: true }),
    types: z.array(TranslationPackageTypeSchema).min(1).max(TRANSLATION_PACKAGE_TYPES.length),
    pages: z.array(TranslationPackagePageSchema).max(TRANSLATION_PACKAGE_MAX_PAGES),
    units: z.array(TranslationUnitSchema).max(TRANSLATION_PACKAGE_MAX_UNITS),
  })
  .superRefine((p, ctx) => {
    if (p.sourceLocale === p.targetLocale) {
      ctx.addIssue({ code: "custom", path: ["targetLocale"], message: "same_as_source" });
    }
    if (new Set(p.types).size !== p.types.length) {
      ctx.addIssue({ code: "custom", path: ["types"], message: "duplicate" });
    }
    const groups = new Set<string>();
    p.pages.forEach((page, i) => {
      if (groups.has(page.groupId)) {
        ctx.addIssue({ code: "custom", path: ["pages", i, "groupId"], message: "duplicate" });
      }
      groups.add(page.groupId);
    });
    if (p.pages.length > 0 && !p.types.includes("cms")) {
      ctx.addIssue({ code: "custom", path: ["pages"], message: "type_not_declared" });
    }
    const keys = new Set<string>();
    p.units.forEach((u, i) => {
      const at = (field: string) => ["units", i, field];
      if (keys.has(u.key)) ctx.addIssue({ code: "custom", path: at("key"), message: "duplicate" });
      keys.add(u.key);
      const parsed = parseTranslationUnitKey(u.key);
      if (!parsed || parsed.kind !== u.kind) {
        ctx.addIssue({ code: "custom", path: at("kind"), message: "key_mismatch" });
        return;
      }
      if (!p.types.includes(translationUnitType(u.kind))) {
        ctx.addIssue({ code: "custom", path: at("kind"), message: "type_not_declared" });
      }
      if (u.kind === "cms") {
        if (!groups.has(parsed.id)) {
          ctx.addIssue({ code: "custom", path: at("key"), message: "unknown_page" });
        }
        const pageField = parsed.field in TRANSLATION_CMS_PAGE_FIELDS;
        if (!pageField && !/^content\.[A-Za-z0-9@_-]+(\.[A-Za-z0-9@_-]+)*$/.test(parsed.field)) {
          ctx.addIssue({ code: "custom", path: at("key"), message: "unknown_field" });
        }
      } else if (u.kind === "ui" || u.kind === "legal") {
        if (!(parsed.field in TRANSLATION_OTHER_FIELDS[u.kind])) {
          ctx.addIssue({ code: "custom", path: at("key"), message: "unknown_field" });
        }
      } else if (!(parsed.field in TRANSLATION_CATALOG_FIELDS[u.kind])) {
        ctx.addIssue({ code: "custom", path: at("key"), message: "unknown_field" });
      }
      if ((u.current === null) !== (u.currentHash === null)) {
        ctx.addIssue({ code: "custom", path: at("currentHash"), message: "mismatch" });
      }
    });
  });
export type TranslationPackage = z.infer<typeof TranslationPackageSchema>;

// --- requests -------------------------------------------------------------------------------------

/**
 * `GET /api/v1/admin/translation-packages/export?siteId=&locale=&types=cms,catalog`: the package of
 * the site's texts for `locale` (any enabled language other than the default, public or not).
 * "cms" needs `content:read` of the site, "catalog" `product:read` of the site. Read only; one
 * audit event (counts, never texts). Default types: both.
 */
export const TranslationExportQuerySchema = z.strictObject({
  siteId: UuidSchema,
  locale: LocaleTagSchema,
  types: z
    .string()
    .max(40)
    .optional()
    .transform((v, ctx) => {
      const list = (v ?? TRANSLATION_DEFAULT_EXPORT_TYPES.join(","))
        .split(",")
        .map((s) => s.trim());
      const out: TranslationPackageType[] = [];
      for (const t of list) {
        const parsed = TranslationPackageTypeSchema.safeParse(t);
        if (!parsed.success) {
          ctx.addIssue({ code: "custom", message: "unknown_type" });
          return z.NEVER;
        }
        if (!out.includes(parsed.data)) out.push(parsed.data);
      }
      return out;
    }),
});
export type TranslationExportQuery = z.input<typeof TranslationExportQuerySchema>;

/**
 * `POST /api/v1/admin/translation-packages/dry-run` (read only, nothing written, no audit event)
 * and `POST /api/v1/admin/translation-packages/import` (drafts only). The dry run needs the read
 * permissions of the package's parts and reports whether the caller could import it; the import
 * needs `content:edit` of the site for "cms" units, `product:edit` of the site for listing and
 * category units and `product_master:edit` (platform) for specification and image units — all of
 * them, or nothing is written (403).
 */
export const TranslationImportRequestSchema = z.strictObject({
  package: TranslationPackageSchema,
  /**
   * NL-1 (DP-431): where the package's translations come from. `ai_draft` = written by an AI
   * outside the platform: the import records a review mark for every unit it verifies (written or
   * already equal), shown in the admin as "AI draft — review required" until a person marks it
   * reviewed. Absent = a person's translation (no mark). Ignored by the dry run.
   */
  origin: z.enum(["ai_draft"]).optional(),
});
export type TranslationImportRequest = z.input<typeof TranslationImportRequestSchema>;

// --- report ---------------------------------------------------------------------------------------

export const TRANSLATION_UNIT_STATUSES = [
  "create",
  "update",
  "unchanged",
  "empty",
  "outdated",
  "conflict",
  "invalid",
  "not_found",
] as const;
export const TranslationUnitStatusSchema = z.enum(TRANSLATION_UNIT_STATUSES);
export type TranslationUnitStatus = z.infer<typeof TranslationUnitStatusSchema>;

/** Statuses that write the draft. */
export const TRANSLATION_WRITING_STATUSES: readonly TranslationUnitStatus[] = ["create", "update"];

export const TRANSLATION_PAGE_ACTIONS = ["create", "update", "unchanged", "skipped"] as const;

export const TranslationUnitResultSchema = z.strictObject({
  key: z.string(),
  status: TranslationUnitStatusSchema,
  /** Why a unit is skipped (e.g. `target_changed`, `structure`, `slug_taken`, `too_long`). */
  rule: z.string().max(60).nullable(),
});
export type TranslationUnitResult = z.infer<typeof TranslationUnitResultSchema>;

export const TranslationPageResultSchema = z.strictObject({
  groupId: z.string(),
  /** The page in the target language (null: none, and none will be created). */
  targetPageId: z.string().nullable(),
  action: z.enum(TRANSLATION_PAGE_ACTIONS),
  rule: z.string().max(60).nullable(),
});
export type TranslationPageResult = z.infer<typeof TranslationPageResultSchema>;

export const TranslationImportReportSchema = z.strictObject({
  dryRun: z.boolean(),
  /** SHA-256 of the package as received (canonical JSON): names it in the audit event. */
  digest: HashSchema,
  siteId: z.string(),
  sourceLocale: LocaleTagSchema,
  targetLocale: LocaleTagSchema,
  /** Whether the caller holds every permission the import of this package needs. */
  canImport: z.boolean(),
  missingPermissions: z.array(z.string()).max(10),
  counts: z.record(TranslationUnitStatusSchema, z.number().int().min(0)),
  pages: z.array(TranslationPageResultSchema).max(TRANSLATION_PACKAGE_MAX_PAGES),
  units: z.array(TranslationUnitResultSchema).max(TRANSLATION_PACKAGE_MAX_UNITS),
  /** NL-1: review marks recorded or renewed by an `ai_draft` import (0 otherwise). */
  reviewMarks: z.number().int().min(0),
  /** Rows written by the import (all zero for a dry run). */
  written: z.strictObject({
    cmsPagesCreated: z.number().int().min(0),
    cmsPagesUpdated: z.number().int().min(0),
    listings: z.number().int().min(0),
    categories: z.number().int().min(0),
    specs: z.number().int().min(0),
    images: z.number().int().min(0),
    /** ML-ADMIN-B: interface texts created or changed, legal drafts created or changed. */
    uiTexts: z.number().int().min(0),
    legalDrafts: z.number().int().min(0),
  }),
});
export type TranslationImportReport = z.infer<typeof TranslationImportReportSchema>;

// --- NL-1 (DP-431): review marks of AI drafts ------------------------------------------------------

export const TRANSLATION_REVIEW_ORIGINS = ["ai_draft"] as const;
export const TRANSLATION_REVIEW_API = `${TRANSLATION_PACKAGE_API}/review`;
export const TRANSLATION_REVIEW_MARK_API = `${TRANSLATION_PACKAGE_API}/review/mark-reviewed`;
export const TRANSLATION_REVIEW_MAX_ITEMS = TRANSLATION_PACKAGE_MAX_UNITS;
/** Keys per "mark reviewed" request (keeps the body under the default JSON limit). */
export const TRANSLATION_REVIEW_MAX_KEYS = 1_000;

/**
 * `GET …/review?siteId=&locale=`: the AI drafts of a site's language and their review state.
 * Needs `content:read` or `product:read` of the site; lists only the kinds the caller may read
 * (cms → content:read, catalogue kinds → product:read).
 */
export const TranslationReviewQuerySchema = z.strictObject({
  siteId: UuidSchema,
  locale: LocaleTagSchema,
});
export type TranslationReviewQuery = z.input<typeof TranslationReviewQuerySchema>;

/**
 * One AI-drafted text. `state`: pending until a person marks it reviewed. `edited`: the stored
 * text is no longer the imported draft (an editor changed it; still pending until marked).
 * `missing`: the text is no longer in an exportable place (page unpublished, product archived).
 *
 * ML-ADMIN-D (DP-439, docs/i18n/ml-admin-d-design.md D2/D5): `source` and `current` side by side
 * (null when missing / the target field is empty, `currentHash` names the stored text for an
 * edit), `sourceChanged` (the source text changed since the draft was made or last reviewed),
 * who imported and who reviewed it.
 */
export const TranslationReviewActorSchema = z.strictObject({ id: z.string(), name: z.string() });
export type TranslationReviewActor = z.infer<typeof TranslationReviewActorSchema>;

export const TranslationReviewItemSchema = z.strictObject({
  key: z.string(),
  kind: TranslationUnitKindSchema,
  entityId: z.string(),
  field: z.string(),
  context: z.string().max(400).nullable(),
  origin: z.enum(TRANSLATION_REVIEW_ORIGINS),
  state: z.enum(["pending", "reviewed"]),
  edited: z.boolean(),
  missing: z.boolean(),
  importedAt: z.iso.datetime({ offset: true }),
  reviewedAt: z.iso.datetime({ offset: true }).nullable(),
  source: UnitTextSchema.nullable(),
  current: UnitTextSchema.nullable(),
  currentHash: HashSchema.nullable(),
  /** The longest text the field takes (null: checked by the content schema). */
  maxLength: z.number().int().min(1).max(TRANSLATION_UNIT_TEXT_MAX).nullable(),
  multiline: z.boolean(),
  sourceChanged: z.boolean(),
  importedBy: TranslationReviewActorSchema.nullable(),
  reviewedBy: TranslationReviewActorSchema.nullable(),
});
export type TranslationReviewItem = z.infer<typeof TranslationReviewItemSchema>;

/**
 * ML-ADMIN-D (D6): the publication state, in the review's language, of the page or listing an AI
 * draft is part of. `not_published` (no live version in this language), `published` (the live
 * version shows today's texts), `changes` (live, but the saved texts differ from it). Reviewing
 * never publishes; CMS pages are published through the CMS endpoints (`content:publish`),
 * listings through their publication step (`product:publish`).
 */
export const TRANSLATION_REVIEW_PUBLICATION_STATES = [
  "not_published",
  "published",
  "changes",
] as const;
export const TranslationReviewPublicationStateSchema = z.enum(
  TRANSLATION_REVIEW_PUBLICATION_STATES,
);
export type TranslationReviewPublicationState = z.infer<
  typeof TranslationReviewPublicationStateSchema
>;

export const TranslationReviewEntitySchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("cms_page"),
    /** The translation group (the `entityId` of its items). */
    id: z.string(),
    /** The page in the review's language (null: none yet). */
    pageId: z.string().nullable(),
    label: z.string().max(200),
    publication: TranslationReviewPublicationStateSchema,
    /** The draft version a publish names, and the live publication's version for unpublish. */
    draftVersion: z.number().int().min(1).nullable(),
    publicationVersion: z.number().int().min(1).nullable(),
  }),
  z.strictObject({
    type: z.literal("listing"),
    /** The listing (the `entityId` of its items). */
    id: z.string(),
    productId: z.string(),
    label: z.string().max(200),
    publication: TranslationReviewPublicationStateSchema,
  }),
]);
export type TranslationReviewEntity = z.infer<typeof TranslationReviewEntitySchema>;

const ReviewCountsSchema = z.strictObject({
  pending: z.number().int().min(0),
  reviewed: z.number().int().min(0),
});

export const TranslationReviewResponseSchema = z.strictObject({
  siteId: z.string(),
  locale: LocaleTagSchema,
  /** ML-ADMIN-D: the site's source (default) language the drafts were translated from. */
  sourceLocale: LocaleTagSchema,
  counts: ReviewCountsSchema.extend({
    edited: z.number().int().min(0),
    /** ML-ADMIN-D: marks whose source changed since (pending and reviewed). */
    sourceChanged: z.number().int().min(0),
    missing: z.number().int().min(0),
  }),
  byKind: z.partialRecord(TranslationUnitKindSchema, ReviewCountsSchema),
  /** Whether the caller may mark each kind reviewed (its edit permission). */
  canMark: z.record(TranslationUnitKindSchema, z.boolean()),
  /** ML-ADMIN-D: whether the caller may publish CMS pages / listings of the site. */
  canPublish: z.strictObject({ cms: z.boolean(), listing: z.boolean() }),
  items: z.array(TranslationReviewItemSchema).max(TRANSLATION_REVIEW_MAX_ITEMS),
  entities: z.array(TranslationReviewEntitySchema).max(TRANSLATION_REVIEW_MAX_ITEMS),
});
export type TranslationReviewResponse = z.infer<typeof TranslationReviewResponseSchema>;

/**
 * `POST …/review/mark-reviewed`: mark pending AI drafts reviewed. Needs the edit permission of
 * every key's kind (as the import); keys that are not pending are ignored. One audit event.
 * ML-ADMIN-D (D3): the mark then records the source and the text the reviewer saw (its
 * `sourceHash` and `targetHash` become today's); a key whose text no longer exists is skipped.
 */
export const TranslationReviewMarkRequestSchema = z.strictObject({
  siteId: UuidSchema,
  locale: LocaleTagSchema,
  keys: z.array(z.string().regex(KEY)).min(1).max(TRANSLATION_REVIEW_MAX_KEYS),
});
export type TranslationReviewMarkRequest = z.input<typeof TranslationReviewMarkRequestSchema>;

export const TranslationReviewMarkResponseSchema = z.strictObject({
  marked: z.number().int().min(0),
});
export type TranslationReviewMarkResponse = z.infer<typeof TranslationReviewMarkResponseSchema>;

/**
 * ML-ADMIN-D (D4): `POST …/review/edit` — correct one AI draft in the review screen. Runs the
 * normal package import for this one unit (same field rules, permission, step-up and audit;
 * nothing published). `currentHash` names the stored text the editor started from (null: the
 * field was empty); 409 `stale` when it changed meanwhile. `markReviewed` marks it reviewed in
 * the same request after the text is stored.
 */
export const TRANSLATION_REVIEW_EDIT_API = `${TRANSLATION_PACKAGE_API}/review/edit`;
export const TranslationReviewEditRequestSchema = z.strictObject({
  siteId: UuidSchema,
  locale: LocaleTagSchema,
  key: z.string().regex(KEY),
  text: z.string().max(TRANSLATION_UNIT_TEXT_MAX),
  currentHash: HashSchema.nullable(),
  markReviewed: z.boolean().default(false),
});
export type TranslationReviewEditRequest = z.input<typeof TranslationReviewEditRequestSchema>;

export const TranslationReviewEditResponseSchema = z.strictObject({
  /** The import's decision for the unit (`update`/`create` written, `unchanged` already so). */
  status: TranslationUnitStatusSchema,
  rule: z.string().max(60).nullable(),
  marked: z.boolean(),
});
export type TranslationReviewEditResponse = z.infer<typeof TranslationReviewEditResponseSchema>;
