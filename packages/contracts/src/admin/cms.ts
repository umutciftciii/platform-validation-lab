/**
 * CMS page contracts (S1: DP-015 page and section model, ADR-020). The admin console and the API
 * share them.
 *
 * - A page belongs to one site and one of the site's languages (ML-2, ADR-028 D6): each language
 *   is its own page, linked to the others by a translation group (cms-translation.ts).
 * - Three kinds share one table and one draft/SEO model:
 *     TEMPLATE  new pages built from the four ready-made section types below;
 *     DESIGN    the existing hand-designed pages: components and motion stay in code, the CMS
 *               fills their fields (imported in S2, see CMS_SITE_REGISTRY);
 *     FRAGMENT  site-wide parts without a URL (navigation, footer).
 * - Content is validated against the field descriptors here, in the API on every save. Unknown
 *   keys are refused (strict objects); text is plain text, never HTML.
 * - Updates name the `version` they were based on; a stale version answers 409 CONFLICT_STATE
 *   (`details: [{ path: "version", rule: "stale" }]`).
 * - S1 stores drafts only. Publication, revisions and preview come in S2; nothing here is public.
 */
import { CORPORATE_CONTENT_REGISTRY } from "./cms-corporate-content.js";
import { z } from "zod";
import { RedirectedReferenceSchema, RetiringRedirectSchema } from "./seo-references.js";
import { UuidSchema } from "../auth/common.js";
import { SEO_TEXT_LIMITS, SeoCanonicalPathSchema } from "../seo.js";
import { SiteLocaleSchema } from "../site-locales.js";
import { cmsMediaRef, cmsMediaRenderRef } from "./cms-media.js";
import { ListPaginationSchema } from "./list-paging.js";

export const CMS_API = "/api/v1/admin/cms";

const IsoDate = z.iso.datetime({ offset: true });
const VersionSchema = z.number().int().min(1);

/** Control characters other than tab and line breaks are refused in every text. */
// eslint-disable-next-line no-control-regex -- matching control characters is the purpose
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const plain = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine((v) => !CONTROL.test(v), { message: "control_characters" });
const requiredText = (max: number) => plain(max).pipe(z.string().min(1));
/** Optional text: missing, null or blank all mean "no value" (stored as null). */
const optionalText = (max: number) =>
  plain(max)
    .nullish()
    .transform((v) => (v ? v : null));

// --- page kinds and paths ------------------------------------------------------------------

export const CMS_PAGE_KINDS = ["DESIGN", "TEMPLATE", "FRAGMENT"] as const;
export const CmsPageKindSchema = z.enum(CMS_PAGE_KINDS);
export type CmsPageKind = z.infer<typeof CmsPageKindSchema>;

/** The template key of every TEMPLATE page (one template with four section types in S1). */
export const CMS_STANDARD_TEMPLATE = "standard";

/**
 * First path segments that belong to the apps' own routes or are kept for later (locale prefixes
 * of DP-073 are two letters, so every two-letter slug is reserved as well). The database refuses
 * the same list (migration 20261126090000_cms_s1_pages).
 */
export const CMS_RESERVED_SLUGS: readonly string[] = [
  // DP-039: the member area of the public sites (/<locale>/account/...).
  "account",
  "api",
  // DP-016: the media library files of both sites (/cms-media/<site>/<id>/<size>.<ext>).
  "cms-media",
  // COOKIE-1: the cookie policy page of both sites.
  "cookies",
  "demo",
  "lead-form",
  "news",
  "preview",
  "privacy",
  "product-documents",
  "product-images",
  "products",
  "robots",
  "search",
  "sitemap",
];

/** One lower-case kebab-case segment; the page lives at `/<slug>`. */
export const CmsSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(80)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, { message: "format" })
  .refine((s) => !/^[a-z]{2}$/.test(s) && !CMS_RESERVED_SLUGS.includes(s), {
    message: "reserved",
  });

export function cmsPathForSlug(slug: string): string {
  return `/${slug}`;
}

// --- field descriptors -----------------------------------------------------------------------

/**
 * Describes the editable fields of a section or page. The admin renders its form from these and
 * the API validates with `cmsFieldsSchema`, so the two can never disagree. This is a form
 * description, not a page builder: layouts and components stay in the web apps' code.
 */
export type CmsField =
  | {
      type: "text";
      key: string;
      label: string;
      max: number;
      required?: boolean;
      multiline?: boolean;
      /**
       * anchor:   a DOM id / stable key (lower-case kebab-case);
       * position: a focal point, CSS object-position "X% Y%";
       * href:     an optional link target (null = a page that does not exist yet, shown as text).
       * date:     COM-5 (DP-327): an optional calendar date, `YYYY-MM-DD` (null = none).
       */
      format?: "anchor" | "position" | "href" | "date";
      /**
       * Required as soon as the sibling field with this key has a value (e.g. an image's alt
       * text); the schema of the whole object checks it, the admin labels it accordingly.
       */
      requiredWith?: string;
      /** COM-7: the field exists only on these sites (elsewhere it is not part of the content). */
      sites?: readonly CmsSiteKey[];
      hint?: string;
    }
  | { type: "link"; key: string; label: string; required?: boolean; hint?: string }
  | {
      type: "list";
      key: string;
      label: string;
      itemLabel: string;
      min: number;
      max: number;
      fields: readonly CmsField[];
      /** A field whose value must differ between the items (e.g. the anchor). */
      unique?: string;
      /**
       * COM-7: added to a page after content was stored without it: a stored content without the
       * key reads as an empty list (saved again, the list is stored).
       */
      optional?: boolean;
      hint?: string;
    }
  /** A fixed group of fields (one card, one block of a designed page). */
  | {
      type: "group";
      key: string;
      label: string;
      fields: readonly CmsField[];
      /** COM-7: as for a list; a stored content without the key reads as null. */
      optional?: boolean;
      hint?: string;
    }
  /**
   * A registered static asset of the site (CMS_STATIC_ASSETS) or, since DP-016, an item of the
   * site's media library (cms-media.ts).
   */
  | {
      type: "asset";
      key: string;
      label: string;
      kinds: readonly CmsAssetKind[];
      /** Default true. Optional assets (e.g. an article's cover) store null when none is chosen. */
      required?: boolean;
      /**
       * COM-2a (DP-320): sites on which a required asset may be left empty (null). The corporate
       * site has no registered images until their rights are confirmed; its design works without
       * them, so a split section there may have none. Other sites keep the field required.
       */
      optionalOn?: readonly CmsSiteKey[];
      /** COM-7: the field exists only on these sites (elsewhere it is not part of the content). */
      sites?: readonly CmsSiteKey[];
      hint?: string;
    };

// --- registered static assets ------------------------------------------------------------------

export type CmsAssetKind = "image" | "animation";

export interface CmsStaticAsset {
  site: "BV" | "CORPORATE";
  src: string;
  kind: CmsAssetKind;
  width: number;
  height: number;
}

const bv = (src: string, width: number, height: number, kind: CmsAssetKind = "image") =>
  ({ site: "BV", src, kind, width, height }) as const;
const corporate = (src: string, width: number, height: number) =>
  ({ site: "CORPORATE", src, kind: "image", width, height }) as const;

/**
 * Files in the web apps' public folders that pages may use (S2). An asset field accepts only these,
 * so a draft can never point at an arbitrary URL; the sizes give next/image its dimensions. The
 * hero's frame sequence and the brand logo stay in code (DP-137, ADR-020 D3).
 */
export const CMS_STATIC_ASSETS: readonly CmsStaticAsset[] = [
  bv("/media/applications/baby-care-concept-1448.webp", 1448, 1086),
  bv("/media/applications/baby-care-concept-828.webp", 828, 621),
  bv("/media/applications/personal-care-packaging-1448.webp", 1448, 1086),
  bv("/media/applications/personal-care-packaging-828.webp", 828, 621),
  bv("/media/applications/transparent-polymers-1448.webp", 1448, 1086),
  bv("/media/applications/transparent-polymers-828.webp", 828, 621),
  // DP-206: from the live dreampetroleumbv.com, byte for byte (Our Leadership Team, the blog post).
  bv("/media/company/team-1.jpg", 1024, 1024),
  bv("/media/company/team-2.jpg", 1024, 1024),
  bv("/media/company/team-3.jpg", 1024, 1024),
  bv("/media/company/team-4.jpg", 1024, 1024),
  bv("/media/ctl-technology/clear-base-oil.webp", 826, 461),
  bv("/media/ctl-technology/industrial-process.webp", 826, 460),
  bv("/media/ctl-technology/molecular-visualization.webp", 826, 460),
  bv("/media/iccsyn-cards/engine-valvetrain.webp", 1200, 900),
  bv("/media/iccsyn-cards/hydraulic-power-unit.webp", 1200, 900),
  bv("/media/iccsyn-cards/turbine-compressor-rotor.webp", 1200, 900),
  bv("/media/iccsyn-cards/temp/compressor-turbine.webp", 900, 675),
  bv("/media/iccsyn-cards/temp/engine-oils.webp", 900, 674),
  bv("/media/iccsyn-cards/temp/hydraulic.webp", 900, 675),
  bv("/media/iccsyn-cards/temp/industrial.webp", 900, 675),
  bv("/media/iccsyn-cards/temp/specialty.webp", 900, 675),
  bv("/media/iccsyn-cards/temp/transmission-gear.webp", 900, 675),
  bv("/media/iccsyn-groups/temp/group-1-loop.gif", 587, 436, "animation"),
  bv("/media/iccsyn-groups/temp/group-1-poster.webp", 587, 436),
  bv("/media/iccsyn-groups/temp/group-2-loop.gif", 587, 435, "animation"),
  bv("/media/iccsyn-groups/temp/group-2-poster.webp", 587, 435),
  bv("/media/iccsyn-groups/temp/group-3-loop.gif", 587, 439, "animation"),
  bv("/media/iccsyn-groups/temp/group-3-poster.webp", 587, 439),
  bv("/media/iccsyn-groups/temp/group-3-plus-loop.gif", 586, 439, "animation"),
  bv("/media/iccsyn-groups/temp/group-3-plus-poster.webp", 586, 439),
  bv("/media/news/why-are-oil-prices-falling.jpg", 960, 540),
  bv("/media/services-showcase/energy-trading-supply-desktop.webp", 1448, 1086),
  bv("/media/services-showcase/energy-trading-supply-mobile.webp", 815, 1086),
  bv("/media/services-showcase/logistics-desktop.webp", 1448, 1086),
  bv("/media/services-showcase/logistics-mobile.webp", 815, 1086),
  bv("/media/services-showcase/storage-distribution-desktop.webp", 1448, 1086),
  bv("/media/services-showcase/storage-distribution-mobile.webp", 815, 1086),
  // COM-7: the corporate visual pack v1 (generated, representative industrial scenes: never shown
  // as Dream Petroleum's own terminal, fleet or plant; apps/web-corporate/public/media).
  corporate("/media/visual-pack-v1/hero-energy-trading.webp", 1672, 941),
  corporate("/media/visual-pack-v1/hero-logistics-supply.webp", 1672, 941),
  corporate("/media/visual-pack-v1/hero-storage-terminal.webp", 1672, 941),
  corporate("/media/visual-pack-v1/hero-petrochemicals.webp", 1672, 941),
];

/**
 * The asset at `src`: a registered static file, or (DP-016) a media library item, whose address
 * carries its site, kind and size (cms-media.ts). Whether a library item exists and the address is
 * its own is the API's and the database's check; here the address is only read.
 */
export function cmsAsset(src: string): CmsStaticAsset | undefined {
  const asset = CMS_STATIC_ASSETS.find((a) => a.src === src);
  if (asset) return asset;
  const ref = cmsMediaRef(src);
  return ref
    ? { site: ref.site, src: ref.src, kind: ref.kind, width: ref.width, height: ref.height }
    : undefined;
}

/**
 * DP-452: for rendering only — `cmsAsset`, or a library file in its preview form (a signed
 * preview's view, `withPreviewMedia`). Never use it to validate stored content.
 */
export function cmsRenderAsset(src: string): CmsStaticAsset | undefined {
  const asset = cmsAsset(src);
  if (asset) return asset;
  const ref = cmsMediaRenderRef(src);
  return ref
    ? { site: ref.site, src: ref.src, kind: ref.kind, width: ref.width, height: ref.height }
    : undefined;
}

/**
 * COM-2a (DP-320): a registered asset of this site (undefined for another site's file). Content of
 * a site may only point at that site's files: each web app serves its own `public/media`.
 */
export function cmsSiteAsset(src: string, site: CmsSiteKey): CmsStaticAsset | undefined {
  const asset = cmsAsset(src);
  return asset?.site === site ? asset : undefined;
}

/** The registered assets of a site (the admin's choices for an asset field). */
export function cmsSiteAssets(site: CmsSiteKey): readonly CmsStaticAsset[] {
  return CMS_STATIC_ASSETS.filter((a) => a.site === site);
}

/**
 * Whether an asset field must hold an asset on this site (see `optionalOn`). Without a site (the
 * shape of a request, before the API knows the page's site) a field optional on any site is
 * optional; the API then validates the content with its site.
 */
export function cmsAssetRequired(
  field: Extract<CmsField, { type: "asset" }>,
  site?: CmsSiteKey,
): boolean {
  if (field.required === false) return false;
  if (!field.optionalOn?.length) return true;
  return site !== undefined && !field.optionalOn.includes(site);
}

/**
 * Link targets: a site path, an in-page anchor, https, mailto or tel. Everything else (javascript:,
 * data:, protocol-relative //host, http) is refused.
 */
export const CmsHrefSchema = plain(500)
  .pipe(z.string().min(1))
  .refine(
    (v) =>
      /^\/(?!\/)[^\s]*$/.test(v) ||
      /^#[A-Za-z][\w-]*$/.test(v) ||
      /^https:\/\/[^\s/]+[^\s]*$/.test(v) ||
      /^mailto:[^\s@]+@[^\s@]+$/.test(v) ||
      /^tel:\+?[0-9 ()-]{3,30}$/.test(v),
    { message: "href" },
  );

/**
 * COM-5 (DP-327): a calendar date `YYYY-MM-DD` that exists (2026-02-30 is refused), from 1990 on.
 */
export const CmsDateSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, { message: "date" })
  .refine(
    (v) => {
      const d = new Date(`${v}T12:00:00.000Z`);
      return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v && v >= "1990-01-01";
    },
    { message: "date" },
  );

/**
 * COM-5 (DP-327): the date an article shows and is ordered by — its original date (the date it
 * was first published on the old site) when it has one, else its first publication here. The
 * original date is given at noon UTC so that it is the same calendar day in every time zone the
 * sites format dates in.
 */
export function cmsArticleDate(
  originalDate: string | null | undefined,
  firstPublishedAt: string,
): string {
  return originalDate && CmsDateSchema.safeParse(originalDate).success
    ? `${originalDate}T12:00:00.000Z`
    : firstPublishedAt;
}

export const CmsLinkSchema = z.strictObject({
  label: requiredText(80),
  href: CmsHrefSchema,
});
export type CmsLink = z.infer<typeof CmsLinkSchema>;

const ANCHOR = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const POSITION = /^\d{1,3}% \d{1,3}%$/;

function textSchema(field: Extract<CmsField, { type: "text" }>): z.ZodType {
  switch (field.format) {
    case "anchor":
      return requiredText(Math.min(field.max, 60)).pipe(
        z.string().regex(ANCHOR, { message: "anchor" }),
      );
    case "position":
      return requiredText(12).pipe(z.string().regex(POSITION, { message: "position" }));
    case "href":
      return CmsHrefSchema.nullish()
        .or(z.literal("").transform(() => null))
        .transform((v) => v ?? null);
    case "date":
      return CmsDateSchema.nullish()
        .or(z.literal("").transform(() => null))
        .transform((v) => v ?? null);
    default:
      return field.required ? requiredText(field.max) : optionalText(field.max);
  }
}

/**
 * The schema of one field. With `site` (COM-2a, DP-320) an asset must be one of that site's files
 * and `optionalOn` applies; without it any registered asset is accepted (the shape alone).
 */
function fieldSchema(field: CmsField, site?: CmsSiteKey): z.ZodType {
  switch (field.type) {
    case "text":
      return textSchema(field);
    case "link":
      return field.required ? CmsLinkSchema : CmsLinkSchema.nullish().transform((v) => v ?? null);
    case "list": {
      const list = z.array(cmsFieldsSchema(field.fields, site)).min(field.min).max(field.max);
      const key = field.unique;
      const checked = key
        ? list.refine((items) => new Set(items.map((i) => i[key])).size === items.length, {
            message: "duplicate",
            path: [],
          })
        : list;
      return field.optional ? checked.optional().transform((v) => v ?? []) : checked;
    }
    case "group": {
      const group = cmsFieldsSchema(field.fields, site);
      return field.optional ? group.nullish().transform((v) => v ?? null) : group;
    }
    case "asset": {
      const asset = z.string().refine(
        (src) => {
          const a = site ? cmsSiteAsset(src, site) : cmsAsset(src);
          return Boolean(a && field.kinds.includes(a.kind));
        },
        { message: "asset" },
      );
      if (cmsAssetRequired(field, site)) return asset;
      return asset
        .nullish()
        .or(z.literal("").transform(() => null))
        .transform((v) => v ?? null);
    }
  }
}

/**
 * COM-7: the fields that exist on a site (a field with `sites` only there). Without a site (the
 * shape of a request, before the API knows the page's site) every field.
 */
export function cmsFieldsOn(fields: readonly CmsField[], site?: CmsSiteKey): readonly CmsField[] {
  if (!site) return fields;
  return fields.filter((f) => !("sites" in f) || !f.sites || f.sites.includes(site));
}

/** The strict object schema of a set of fields (`site`: see `fieldSchema`). */
export function cmsFieldsSchema(
  fields: readonly CmsField[],
  site?: CmsSiteKey,
): z.ZodType<Record<string, unknown>> {
  const own = cmsFieldsOn(fields, site);
  // COM-7: a field of some sites only may be absent (content of another site, or stored before
  // it existed): it stays absent instead of becoming null.
  const object = z.strictObject(
    Object.fromEntries(
      own.map((f) => {
        const schema = fieldSchema(f, site);
        return [f.key, "sites" in f && f.sites ? schema.optional() : schema];
      }),
    ),
  );
  // A text required together with a sibling (an image's alt text) while the sibling has a value.
  const together = own.filter(
    (f): f is Extract<CmsField, { type: "text" }> => f.type === "text" && Boolean(f.requiredWith),
  );
  if (!together.length) return object as never;
  return object.superRefine((value, ctx) => {
    const v = value as Record<string, unknown>;
    for (const f of together) {
      if (v[f.requiredWith as string] && !v[f.key]) {
        ctx.addIssue({ code: "custom", path: [f.key], message: "required_with_image" });
      }
    }
  }) as never;
}

// --- section types of TEMPLATE pages -----------------------------------------------------------

export interface CmsSectionType {
  type: string;
  label: string;
  description: string;
  fields: readonly CmsField[];
}

export const CMS_SECTION_TYPES: readonly CmsSectionType[] = [
  {
    type: "hero",
    label: "Hero",
    description: "The page opening: eyebrow, heading, intro and an optional button.",
    fields: [
      { type: "text", key: "eyebrow", label: "Eyebrow", max: 60 },
      { type: "text", key: "title", label: "Heading", max: 120, required: true },
      { type: "text", key: "intro", label: "Intro", max: 400, multiline: true },
      { type: "link", key: "cta", label: "Button" },
      // COM-7: a full-width picture behind the corporate page opening (none: a plain heading).
      {
        type: "asset",
        key: "image",
        label: "Background image",
        kinds: ["image"],
        required: false,
        sites: ["CORPORATE"],
        hint: "A representative scene; never presented as the company's own site or fleet.",
      },
      {
        type: "text",
        key: "imageAlt",
        label: "Alt text",
        max: 300,
        requiredWith: "image",
        multiline: true,
        sites: ["CORPORATE"],
      },
    ],
  },
  {
    type: "text",
    label: "Text",
    description: "A heading and body text. A blank line starts a new paragraph.",
    fields: [
      { type: "text", key: "title", label: "Heading", max: 120 },
      {
        type: "text",
        key: "body",
        label: "Body",
        max: 6000,
        required: true,
        multiline: true,
        hint: "Plain text. A blank line starts a new paragraph.",
      },
    ],
  },
  {
    type: "cards",
    label: "Cards",
    description: "A heading and a list of cards (features, services, facts).",
    fields: [
      { type: "text", key: "title", label: "Heading", max: 120 },
      { type: "text", key: "intro", label: "Intro", max: 400, multiline: true },
      {
        type: "list",
        key: "items",
        label: "Cards",
        itemLabel: "Card",
        min: 1,
        max: 12,
        fields: [
          { type: "text", key: "title", label: "Title", max: 120, required: true },
          { type: "text", key: "description", label: "Description", max: 400, multiline: true },
          { type: "link", key: "link", label: "Link" },
        ],
      },
    ],
  },
  {
    type: "cta",
    label: "Call to action",
    description: "A closing message with one button.",
    fields: [
      { type: "text", key: "title", label: "Heading", max: 120, required: true },
      { type: "text", key: "text", label: "Text", max: 400, multiline: true },
      { type: "link", key: "button", label: "Button", required: true },
    ],
  },
  // BV content pages (DP-135): a page opening or block with a registered image, a technical
  // data-sheet style list (term and detail per row), and a pull quote.
  {
    type: "split",
    label: "Image and text",
    description:
      "Heading and text next to a site image or a file of the site's media library. As the first section it is the page heading.",
    fields: [
      { type: "text", key: "eyebrow", label: "Eyebrow", max: 60 },
      { type: "text", key: "title", label: "Heading", max: 120, required: true },
      {
        type: "text",
        key: "body",
        label: "Text",
        max: 1200,
        required: true,
        multiline: true,
        hint: "Plain text. A blank line starts a new paragraph.",
      },
      { type: "asset", key: "image", label: "Image", kinds: ["image"], optionalOn: ["CORPORATE"] },
      {
        type: "text",
        key: "imageAlt",
        label: "Alt text",
        max: 300,
        // COM-2a: required with the image (always on BV, where the image is required).
        requiredWith: "image",
        multiline: true,
      },
      {
        type: "text",
        key: "imageNote",
        label: "Image note",
        max: 200,
        hint: "Shown under the image, e.g. that a render is illustrative.",
      },
    ],
  },
  {
    type: "specList",
    label: "Specification list",
    description: "A heading and rows of a term with an optional detail, like a data sheet.",
    fields: [
      { type: "text", key: "title", label: "Heading", max: 120, required: true },
      { type: "text", key: "intro", label: "Intro", max: 600, multiline: true },
      {
        type: "list",
        key: "items",
        label: "Rows",
        itemLabel: "Row",
        min: 1,
        max: 16,
        fields: [
          { type: "text", key: "term", label: "Term", max: 160, required: true },
          { type: "text", key: "detail", label: "Detail", max: 300, multiline: true },
        ],
      },
      { type: "link", key: "link", label: "Link" },
    ],
  },
  {
    type: "quote",
    label: "Quote",
    description: "A short statement set large.",
    fields: [
      { type: "text", key: "text", label: "Quote", max: 300, required: true, multiline: true },
      { type: "text", key: "source", label: "Source", max: 120 },
    ],
  },
  {
    type: "contact",
    label: "Contact details and form",
    description:
      "Phone, e-mail and address from the published footer, next to the contact form. The form does not send until it is connected (DP-151); the note says so.",
    fields: [
      { type: "text", key: "title", label: "Heading", max: 120, required: true },
      { type: "text", key: "intro", label: "Introduction", max: 400, multiline: true },
      { type: "text", key: "formTitle", label: "Form heading", max: 120, required: true },
      {
        type: "text",
        key: "formNote",
        label: "Note on the form",
        max: 300,
        required: true,
        multiline: true,
        hint: "Shown above the form while it cannot send messages.",
      },
    ],
  },
];

export const CMS_SECTION_TYPE_KEYS = CMS_SECTION_TYPES.map((s) => s.type);
export const CMS_SECTIONS_MAX = 30;

/** Client-generated section id (stable React key and later preview anchor). */
const SectionIdSchema = z.string().regex(/^[a-z0-9-]{8,40}$/);

const sectionSchema = (allowed: readonly string[], site?: CmsSiteKey) =>
  z.looseObject({ id: SectionIdSchema, type: z.string() }).transform((value, ctx) => {
    const def = allowed.includes(value.type)
      ? CMS_SECTION_TYPES.find((s) => s.type === value.type)
      : undefined;
    if (!def) {
      ctx.addIssue({ code: "custom", path: ["type"], message: "unknown_section" });
      return z.NEVER;
    }
    const { id, type, ...fields } = value;
    const parsed = cmsFieldsSchema(def.fields, site).safeParse(fields);
    if (!parsed.success) {
      // The original code is kept as the message; the error envelope reports `custom`.
      for (const issue of parsed.error.issues) {
        ctx.addIssue({ code: "custom", path: issue.path, message: issue.code });
      }
      return z.NEVER;
    }
    return { id, type, ...parsed.data };
  });

export type CmsSection = { id: string; type: string } & Record<string, unknown>;

const sectionList = (allowed: readonly string[], site?: CmsSiteKey) =>
  z
    .array(sectionSchema(allowed, site))
    .max(CMS_SECTIONS_MAX)
    .refine((list) => new Set(list.map((s) => s.id)).size === list.length, {
      message: "duplicate_section_id",
    });

/**
 * The shape of a TEMPLATE page's content, whatever its site: any registered asset, and an image a
 * site may leave empty may be empty (see `cmsTemplateContentSchema` for a site's own rules).
 */
export const CmsTemplateContentSchema = z.strictObject({
  sections: sectionList(CMS_SECTION_TYPE_KEYS),
});

const templateContentBySite = new Map<CmsSiteKey, z.ZodType>();

/**
 * COM-2a (DP-320): a TEMPLATE page's content on its site: its images are that site's files, and a
 * split section's image may be empty where the site allows it (`optionalOn`). The API validates
 * drafts, publications and public reads with this; the sites parse their own content with it.
 */
export function cmsTemplateContentSchema(site: CmsSiteKey): typeof CmsTemplateContentSchema {
  let schema = templateContentBySite.get(site);
  if (!schema) {
    schema = z.strictObject({ sections: sectionList(CMS_SECTION_TYPE_KEYS, site) });
    templateContentBySite.set(site, schema);
  }
  return schema as typeof CmsTemplateContentSchema;
}
export type CmsTemplateContent = { sections: CmsSection[] };

// --- articles (DP-020: Blog / News) -------------------------------------------------------------

/**
 * A news article is a TEMPLATE page with the template key "article" at `/news/<slug>` (ADR-020
 * addendum, DP-020): the same draft, revision, preview and publication model as every CMS page.
 * Its own fields are a summary and an optional cover image; its body is a list of the text-like
 * section types. Categories, tags, comments and a rich-text editor are out of scope (phase 1).
 * The date shown on the site is the first publication (revision 1), so republishing a correction
 * does not move an article up the list.
 */
export const CMS_ARTICLE_TEMPLATE = "article";
export const CMS_NEWS_PATH = "/news";

export const CMS_ARTICLE_FIELDS: readonly CmsField[] = [
  {
    type: "text",
    key: "excerpt",
    label: "Summary",
    max: 400,
    required: true,
    multiline: true,
    hint: "Shown on the news list and under the article title.",
  },
  {
    type: "asset",
    key: "coverImage",
    label: "Cover image",
    kinds: ["image"],
    required: false,
    hint: "Optional. A registered site image or a file of the site's media library.",
  },
  {
    type: "text",
    key: "coverAlt",
    label: "Cover image alt text",
    max: 300,
    multiline: true,
    requiredWith: "coverImage",
    hint: "Required when a cover image is chosen: what the image shows.",
  },
  {
    type: "text",
    key: "originalDate",
    label: "Original date",
    max: 10,
    format: "date",
    hint: "Optional. The date the article was first published elsewhere (e.g. on the old site); the site shows and orders it by this date. Empty: the date of its first publication here.",
  },
];

/** Section types an article body may use (no page hero, no contact form). */
export const CMS_ARTICLE_SECTION_TYPES: readonly string[] = [
  "text",
  "split",
  "quote",
  "specList",
  "cards",
  "cta",
];

const articleContentSchema = (site?: CmsSiteKey) =>
  z
    .strictObject({
      ...(Object.fromEntries(
        CMS_ARTICLE_FIELDS.map((f) => [f.key, fieldSchema(f, site)]),
      ) as Record<string, z.ZodType>),
      sections: sectionList(CMS_ARTICLE_SECTION_TYPES, site),
    })
    .superRefine((value, ctx) => {
      const v = value as Record<string, unknown>;
      if (v["coverImage"] && !v["coverAlt"]) {
        ctx.addIssue({ code: "custom", path: ["coverAlt"], message: "required_with_image" });
      }
    });

export const CmsArticleContentSchema = articleContentSchema();

const articleContentBySite = new Map<CmsSiteKey, z.ZodType>();

/** COM-2a (DP-320): an article's content on its site (as `cmsTemplateContentSchema`). */
export function cmsArticleContentSchema(site: CmsSiteKey): typeof CmsArticleContentSchema {
  let schema = articleContentBySite.get(site);
  if (!schema) {
    schema = articleContentSchema(site);
    articleContentBySite.set(site, schema);
  }
  return schema as typeof CmsArticleContentSchema;
}

export interface CmsArticleContent {
  excerpt: string;
  coverImage: string | null;
  coverAlt: string | null;
  /** COM-5 (DP-327): `YYYY-MM-DD`; absent in content saved before it existed (= null). */
  originalDate?: string | null;
  sections: CmsSection[];
}

/** One lower-case kebab-case segment; the article lives at `/news/<slug>`. */
export const CmsArticleSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(80)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, { message: "format" });

export function cmsArticlePath(slug: string): string {
  return `${CMS_NEWS_PATH}/${slug}`;
}

/** Whether a page is a news article (TEMPLATE page with the article template). */
export function cmsIsArticle(page: { kind: string; templateKey: string }): boolean {
  return page.kind === "TEMPLATE" && page.templateKey === CMS_ARTICLE_TEMPLATE;
}

/** The slug of a page path: `/about-us` → about-us, `/news/x` → x (articles). */
export function cmsSlugOfPath(path: string): string {
  return path.startsWith(`${CMS_NEWS_PATH}/`)
    ? path.slice(CMS_NEWS_PATH.length + 1)
    : path.slice(1);
}

// --- the site registry: every page of the two apps and who manages it -------------------------

export const CMS_SITE_KEYS = ["BV", "CORPORATE"] as const;
export type CmsSiteKey = (typeof CMS_SITE_KEYS)[number];

/**
 * How a route of the web apps is managed today.
 *  - cms_pending: becomes a DESIGN page or FRAGMENT when it is imported (stage in `stage`);
 *  - contract:    versioned legal text (privacy, consent); since DP-298 stored as LegalTextVersion
 *                 and edited under Content → Legal texts, never as a CMS page;
 *  - catalog:     product data from the catalogue module; never the CMS.
 */
export interface CmsRegistryEntry {
  key: string;
  site: CmsSiteKey;
  kind: "DESIGN" | "FRAGMENT" | "TEMPLATE" | "LEGAL" | "CATALOG";
  title: string;
  path: string | null;
  managedBy: "cms_pending" | "contract" | "catalog";
  stage: "S2" | "S4" | "content" | null;
  note: string;
  /** The API holds an import seed for it (admin shows "Import into CMS"). */
  importable?: boolean;
}

export const CMS_SITE_REGISTRY: readonly CmsRegistryEntry[] = [
  {
    key: "bv.home",
    site: "BV",
    kind: "DESIGN",
    title: "Home",
    path: "/",
    managedBy: "cms_pending",
    stage: "S2",
    note: "Hero, product groups, services, CTL technology and applications. Motion stays in code.",
    importable: true,
  },
  {
    key: "bv.products-index",
    site: "BV",
    kind: "DESIGN",
    title: "Products",
    path: "/products",
    managedBy: "cms_pending",
    stage: "S2",
    note: "Heading, intro and SEO. The products themselves stay in the catalogue.",
  },
  {
    key: "bv.news-index",
    site: "BV",
    kind: "DESIGN",
    title: "News",
    path: "/news",
    managedBy: "cms_pending",
    stage: "content",
    note: "Heading, introduction and empty state of the news list (DP-153). The articles are under News.",
    importable: true,
  },
  {
    key: "bv.site-nav",
    site: "BV",
    kind: "FRAGMENT",
    title: "Navigation",
    path: null,
    managedBy: "cms_pending",
    stage: "S2",
    note: "Menu items, submenus and contact button of every page (menu editor, DP-219).",
    importable: true,
  },
  {
    key: "bv.site-footer",
    site: "BV",
    kind: "FRAGMENT",
    title: "Footer",
    path: null,
    managedBy: "cms_pending",
    stage: "S2",
    note: "Headline, contact details, link columns, social and legal links (menu editor, DP-219).",
    importable: true,
  },
  {
    key: "bv.site-seo",
    site: "BV",
    kind: "FRAGMENT",
    title: "SEO defaults",
    path: null,
    managedBy: "cms_pending",
    stage: "content",
    note: "Site name, default title, description and Open Graph image (DP-209). Managed under SEO.",
    importable: true,
  },
  {
    key: "bv.site-cookies",
    site: "BV",
    kind: "FRAGMENT",
    title: "Cookie settings",
    path: null,
    managedBy: "cms_pending",
    stage: "content",
    note: "Cookie banner texts, categories and the cookie inventory of the BV site (COOKIE-1). The cookie policy is a legal text.",
    importable: true,
  },
  {
    key: "bv.about-us",
    site: "BV",
    kind: "TEMPLATE",
    title: "About Us",
    path: "/about-us",
    managedBy: "cms_pending",
    stage: "content",
    note: "From the live site (DP-135). Market images not used: stock photos unrelated to the markets.",
    importable: true,
  },
  {
    key: "bv.energy-trading",
    site: "BV",
    kind: "TEMPLATE",
    title: "Energy Trading & Supply",
    path: "/energy-trading",
    managedBy: "cms_pending",
    stage: "content",
    note: "From the live site (DP-135); the unsourced +12% figure is left out.",
    importable: true,
  },
  {
    key: "bv.logistics",
    site: "BV",
    kind: "TEMPLATE",
    title: "Logistics",
    path: "/logistics",
    managedBy: "cms_pending",
    stage: "content",
    note: "From the live site (DP-135).",
    importable: true,
  },
  {
    key: "bv.storage-distribution",
    site: "BV",
    kind: "TEMPLATE",
    title: "Storage & Distribution",
    path: "/storage-distribution",
    managedBy: "cms_pending",
    stage: "content",
    note: "From the live site (DP-135).",
    importable: true,
  },
  {
    key: "bv.contact",
    site: "BV",
    kind: "TEMPLATE",
    title: "Contact Us",
    path: "/contact",
    managedBy: "cms_pending",
    stage: "content",
    note: "DP-150. Contact details come from the published footer; the form sends nothing until DP-151.",
    importable: true,
  },
  {
    key: "bv.strategic-partnership",
    site: "BV",
    kind: "TEMPLATE",
    title: "Strategic Partnership",
    path: "/strategic-partnership",
    managedBy: "cms_pending",
    stage: "content",
    note: "From the live site (DP-206).",
    importable: true,
  },
  {
    key: "bv.sustainability",
    site: "BV",
    kind: "TEMPLATE",
    title: "Sustainability",
    path: "/sustainability",
    managedBy: "cms_pending",
    stage: "content",
    note: "From the live site (DP-206).",
    importable: true,
  },
  {
    key: "bv.our-team",
    site: "BV",
    kind: "TEMPLATE",
    title: "Our Leadership Team",
    path: "/our-team",
    managedBy: "cms_pending",
    stage: "content",
    note: "From the live site (DP-206). The live counters showing 0 are left out.",
    importable: true,
  },
  {
    key: "bv.news-oil-prices-us-iran",
    site: "BV",
    kind: "TEMPLATE",
    title: "Why Are Oil Prices Falling? (news article)",
    path: "/news/why-are-oil-prices-falling-the-impact-of-the-us-iran-agreement-on-energy-markets",
    managedBy: "cms_pending",
    stage: "content",
    note: "The live site's only blog post (DP-206); imported as a news article.",
    importable: true,
  },
  {
    key: "bv.product-detail",
    site: "BV",
    kind: "CATALOG",
    title: "Product pages",
    path: "/products/{slug}",
    managedBy: "catalog",
    stage: null,
    note: "Published product snapshots. Edit them under Products.",
  },
  {
    key: "bv.privacy",
    site: "BV",
    kind: "LEGAL",
    title: "Privacy Policy",
    path: "/privacy",
    managedBy: "contract",
    stage: null,
    note: "Versioned legal text tied to consent records. Changed only through a new version.",
  },
  {
    key: "corporate.home",
    site: "CORPORATE",
    kind: "DESIGN",
    title: "Home",
    path: "/",
    managedBy: "cms_pending",
    stage: "S4",
    note: "Hero, company overview, services, product groups, strengths and a call to action (COM-2b). No counters, distributorship claims or testimonials.",
    importable: true,
  },
  {
    key: "corporate.products",
    site: "CORPORATE",
    kind: "DESIGN",
    title: "Products",
    path: "/products",
    managedBy: "cms_pending",
    stage: "S4",
    note: "The product portfolio: anchored groups and the COA request (COM-2b). Typical values stay hidden until their source is approved.",
    importable: true,
  },
  {
    key: "corporate.news-index",
    site: "CORPORATE",
    kind: "DESIGN",
    title: "News",
    path: "/news",
    managedBy: "cms_pending",
    stage: "S4",
    note: "Heading, introduction and empty state of the corporate news list (COM-3). The articles are under News.",
    importable: true,
  },
  {
    key: "corporate.site-nav",
    site: "CORPORATE",
    kind: "FRAGMENT",
    title: "Navigation",
    path: null,
    managedBy: "cms_pending",
    stage: "S4",
    note: "Menu items and submenus of every corporate page (menu editor, COM-1). Links to pages that do not exist yet stay as text.",
    importable: true,
  },
  {
    key: "corporate.site-footer",
    site: "CORPORATE",
    kind: "FRAGMENT",
    title: "Footer",
    path: null,
    managedBy: "cms_pending",
    stage: "S4",
    note: "Company text, contact details, link columns, social and legal links of every corporate page (COM-1).",
    importable: true,
  },
  {
    key: "corporate.site-seo",
    site: "CORPORATE",
    kind: "FRAGMENT",
    title: "SEO defaults",
    path: null,
    managedBy: "cms_pending",
    stage: "S4",
    note: "Site name, default title and description of the corporate site (COM-1). Managed under SEO.",
    importable: true,
  },
  {
    key: "corporate.site-cookies",
    site: "CORPORATE",
    kind: "FRAGMENT",
    title: "Cookie settings",
    path: null,
    managedBy: "cms_pending",
    stage: "content",
    note: "Cookie banner texts, categories and the cookie inventory of the corporate site (COOKIE-1). The cookie policy is a legal text.",
    importable: true,
  },
  {
    key: "corporate.contact",
    site: "CORPORATE",
    kind: "TEMPLATE",
    title: "Contact Us",
    path: "/contact",
    managedBy: "cms_pending",
    stage: "S4",
    note: "Contact details from the published footer and the contact form; messages become CORPORATE leads in the CRM (COM-4).",
    importable: true,
  },
  {
    key: "corporate.privacy",
    site: "CORPORATE",
    kind: "LEGAL",
    title: "Privacy Policy",
    path: "/privacy",
    managedBy: "contract",
    stage: null,
    note: "Versioned legal text tied to consent records. Changed only through a new version.",
  },
  // COM-5 (DP-038): the content pages and news articles of the live site (generated).
  ...CORPORATE_CONTENT_REGISTRY,
];

// --- requests --------------------------------------------------------------------------------

/**
 * The SEO of a page draft (ADR-020 D-S1; DP-209 adds the canonical override and the Open Graph
 * fields). Every DP-209 field is optional: missing, null or blank is "no value", and the site
 * falls back (SEO title → page title, OG title → SEO title, OG image → page image → site default).
 * The canonical is a path of the same site (contracts `SeoCanonicalPathSchema`), the OG image a
 * registered image asset of the site.
 */
export const CmsSeoSchema = z.strictObject({
  title: optionalText(SEO_TEXT_LIMITS.title.max),
  description: optionalText(SEO_TEXT_LIMITS.description.max),
  noindex: z.boolean(),
  canonicalPath: SeoCanonicalPathSchema.optional().transform((v) => v ?? null),
  ogTitle: optionalText(SEO_TEXT_LIMITS.ogTitle.max),
  ogDescription: optionalText(SEO_TEXT_LIMITS.ogDescription.max),
  ogImage: z
    .string()
    .trim()
    .nullish()
    .transform((v) => (v ? v : null))
    .refine((v) => v === null || cmsAsset(v)?.kind === "image", { message: "asset" }),
});
export type CmsSeo = z.infer<typeof CmsSeoSchema>;
/** What a draft request or an import seed may carry (the DP-209 fields may be left out). */
export type CmsSeoInput = z.input<typeof CmsSeoSchema>;

/** The stored SEO of a page or revision as the API answers it (DP-209 fields null when unset). */
/**
 * The DP-209 fields default to null when missing, so a site server and an API of different
 * releases still read each other during a rolling update.
 */
export const CmsSeoValueSchema = z.object({
  title: z.string().nullable(),
  description: z.string().nullable(),
  noindex: z.boolean(),
  canonicalPath: z.string().nullable().default(null),
  ogTitle: z.string().nullable().default(null),
  ogDescription: z.string().nullable().default(null),
  ogImage: z.string().nullable().default(null),
});
export type CmsSeoValue = z.infer<typeof CmsSeoValueSchema>;

export const CmsPageCreateRequestSchema = z.strictObject({
  title: requiredText(200),
  slug: CmsSlugSchema,
  template: z.literal(CMS_STANDARD_TEMPLATE).optional(),
});
export type CmsPageCreateRequest = z.input<typeof CmsPageCreateRequestSchema>;

/** DP-020: creates an empty news article (a draft at `/news/<slug>`). */
export const CmsArticleCreateRequestSchema = z.strictObject({
  title: requiredText(200),
  slug: CmsArticleSlugSchema,
  template: z.literal(CMS_ARTICLE_TEMPLATE),
});
export type CmsArticleCreateRequest = z.input<typeof CmsArticleCreateRequestSchema>;

/** Saves the whole draft of a TEMPLATE page. DESIGN pages and fragments arrive with S2. */
export const CmsPageDraftRequestSchema = z.strictObject({
  version: VersionSchema,
  title: requiredText(200),
  slug: CmsSlugSchema,
  seo: CmsSeoSchema,
  content: CmsTemplateContentSchema,
});
export type CmsPageDraftRequest = z.input<typeof CmsPageDraftRequestSchema>;

/** DP-020: saves the whole draft of a news article. */
export const CmsArticleDraftRequestSchema = z.strictObject({
  version: VersionSchema,
  title: requiredText(200),
  slug: CmsArticleSlugSchema,
  seo: CmsSeoSchema,
  content: CmsArticleContentSchema,
});
export type CmsArticleDraftRequest = z.input<typeof CmsArticleDraftRequestSchema>;

// --- responses -------------------------------------------------------------------------------

const SiteKeySchema = z.enum(CMS_SITE_KEYS);

export const CmsSiteSchema = z.object({
  id: UuidSchema,
  key: SiteKeySchema,
  name: z.string(),
  locale: z.string(),
  canEdit: z.boolean(),
  canPublish: z.boolean(),
  /**
   * ML-1 (DP-073): every language of the site (default first), read only. Absent in responses
   * of an older API, hence the empty default.
   */
  locales: z.array(SiteLocaleSchema).default([]),
});
export type CmsSite = z.infer<typeof CmsSiteSchema>;

export const CmsContextResponseSchema = z.object({ sites: z.array(CmsSiteSchema) });
export type CmsContextResponse = z.infer<typeof CmsContextResponseSchema>;

const UserRefSchema = z.object({ id: UuidSchema, name: z.string() });

/** S2: the page's current publication (one per page; PM-3 pattern). */
export const CmsPublicationSchema = z.object({
  status: z.enum(["PUBLISHED", "UNPUBLISHED"]),
  revisionNumber: z.number().int(),
  /** The draft version that was published; differs from the page version after an edit. */
  pageVersion: z.number().int(),
  /**
   * DP-210: the address of the published revision ("/about-us", "/news/x"; null for fragments).
   * The live address while PUBLISHED; the draft's `path` may already differ (a slug change takes
   * effect when it is published).
   */
  path: z.string().nullable(),
  publishedAt: IsoDate,
  publishedBy: UserRefSchema,
  unpublishedAt: IsoDate.nullable(),
  unpublishedBy: UserRefSchema.nullable(),
  version: z.number().int(),
});
export type CmsPublication = z.infer<typeof CmsPublicationSchema>;

// --- ML-2 (DP-074, ADR-028 D6): translation state (helpers in cms-translation.ts) --------------

export const CMS_TRANSLATION_STATES = ["missing", "draft", "published", "outdated"] as const;
export const CmsTranslationStateSchema = z.enum(CMS_TRANSLATION_STATES);
export type CmsTranslationState = z.infer<typeof CmsTranslationStateSchema>;

/** One language of a page's translation group. */
export const CmsTranslationSchema = z.object({
  locale: z.string(),
  /** null: no page in this language yet ("missing"). */
  pageId: UuidSchema.nullable(),
  title: z.string().nullable(),
  path: z.string().nullable(),
  /** The group's source language (the site's default language). */
  isSource: z.boolean(),
  state: CmsTranslationStateSchema,
  /**
   * The source has a newer revision than the one this translation was made from (also for a
   * draft; `state` is "outdated" only for a published translation).
   */
  outdated: z.boolean(),
  /** Revision number of the source this translation was made from (null: unknown or source). */
  sourceRevisionNumber: z.number().int().nullable(),
  /** The source's newest revision number (null: the source was never published). */
  sourceLatestRevisionNumber: z.number().int().nullable(),
});
export type CmsTranslation = z.infer<typeof CmsTranslationSchema>;

export const CMS_STRUCTURE_WARNINGS = ["sections", "lists", "images", "links"] as const;
export type CmsStructureWarning = (typeof CMS_STRUCTURE_WARNINGS)[number];

/**
 * ML-7 (DP-238): a link of a menu (header, footer) that the site will not show as a link in the
 * menu's language, computed with the draft. A warning before publishing, never a refusal.
 *  - `not_live`: its content is not live (the site shows the text with the pending note);
 *  - `no_translation`: the page has no published counterpart in this language (hidden);
 *  - `not_in_language`: the address or catalogue item does not exist in this language (hidden;
 *    ML-8c: a product not published in it, a category or product list without such a product);
 *  - `unknown_target`: the referenced page, product or category no longer exists.
 */
export const CMS_MENU_LINK_WARNINGS = [
  "not_live",
  "no_translation",
  "not_in_language",
  "unknown_target",
] as const;
export type CmsMenuLinkWarningRule = (typeof CMS_MENU_LINK_WARNINGS)[number];
export const CmsMenuLinkWarningSchema = z.strictObject({
  /** Content path of the link (`items.3`, `columns.1.links.0`, `cta`). */
  path: z.string().max(80),
  label: z.string().max(200),
  rule: z.enum(CMS_MENU_LINK_WARNINGS),
});
export type CmsMenuLinkWarning = z.infer<typeof CmsMenuLinkWarningSchema>;

export const CmsPageSummarySchema = z.object({
  id: UuidSchema,
  siteId: UuidSchema,
  kind: CmsPageKindSchema,
  templateKey: z.string(),
  path: z.string().nullable(),
  title: z.string(),
  locale: z.string(),
  sectionCount: z.number().int(),
  version: z.number().int(),
  updatedAt: IsoDate,
  updatedBy: UserRefSchema,
  publication: CmsPublicationSchema.nullable(),
  /** ML-2: the page's translation group (absent in responses of an older API). */
  translationGroupId: UuidSchema.optional(),
  /**
   * ML-2: in a list of the source language, the state of the page in each other enabled language
   * of the site (empty for pages of other languages and for an older API).
   */
  translations: z.array(CmsTranslationSchema).default([]),
});
export type CmsPageSummary = z.infer<typeof CmsPageSummarySchema>;

/**
 * UX-SCALE-1 (DP-504): the paged page list. `GET /sites/:siteId/pages` without `type` answers the
 * whole list of one language as before (older callers); with `type` it answers one page of pages
 * (`page`: everything but news articles) or of news articles (`article`), searched, filtered and
 * sorted on the server, with the total.
 */
export const CMS_LIST_PAGE_SIZES = [25, 50, 100] as const;
export const CMS_LIST_PAGE_SIZE_DEFAULT = 25;
export const CMS_LIST_TYPES = ["page", "article"] as const;
export const CMS_LIST_SORTS = ["path", "title", "updated_desc", "updated_asc"] as const;
export type CmsListSort = (typeof CMS_LIST_SORTS)[number];
/** Publication filter: never published, on the site (live or with newer changes), taken off. */
export const CMS_LIST_STATUSES = ["draft", "published", "unpublished"] as const;
export type CmsListStatus = (typeof CMS_LIST_STATUSES)[number];
export const CMS_LIST_QUERY_MAX = 100;
export const CMS_LIST_PAGE_MAX = 10_000;

export const CmsPageListQuerySchema = z.strictObject({
  locale: z.string().max(35).optional(),
  type: z.enum(CMS_LIST_TYPES).optional(),
  q: z.string().trim().max(CMS_LIST_QUERY_MAX).optional(),
  kind: CmsPageKindSchema.optional(),
  status: z.enum(CMS_LIST_STATUSES).optional(),
  sort: z.enum(CMS_LIST_SORTS).default("path"),
  page: z.coerce.number().int().min(1).max(CMS_LIST_PAGE_MAX).default(1),
  pageSize: z.coerce
    .number()
    .int()
    .refine((n) => (CMS_LIST_PAGE_SIZES as readonly number[]).includes(n), "page_size")
    .default(CMS_LIST_PAGE_SIZE_DEFAULT),
});
export type CmsPageListQuery = z.input<typeof CmsPageListQuerySchema>;

/** UX-SCALE-3 (DP-506): the shared list pagination (admin/list-paging.ts). */
export const CmsListPaginationSchema = ListPaginationSchema;
export type CmsListPagination = z.infer<typeof CmsListPaginationSchema>;

export const CmsPageListResponseSchema = z.object({
  site: CmsSiteSchema,
  items: z.array(CmsPageSummarySchema),
  /** UX-SCALE-1: present with `type` (the paged list); `items` then holds at most `pageSize`. */
  pagination: CmsListPaginationSchema.optional(),
  /**
   * UX-SCALE-1: with `type=page` in the site's default language, the CMS_SITE_REGISTRY keys of
   * the site that already have their page in the CMS (they leave the "existing site pages" list),
   * so the admin need not read every page to know it.
   */
  registryCovered: z.array(z.string()).optional(),
  /**
   * UX-SCALE-3 (DP-506): with `type=article`, the designed heading page of the site's news list
   * in that language (CMS_NEWS_INDEX_KEYS), null when it is not in the CMS yet — so the news list
   * need not read every page to find it.
   */
  newsIndex: CmsPageSummarySchema.nullable().optional(),
});
export type CmsPageListResponse = z.infer<typeof CmsPageListResponseSchema>;

export const CmsPageSchema = CmsPageSummarySchema.extend({
  slug: z.string().nullable(),
  seo: CmsSeoValueSchema,
  /**
   * DP-210: older addresses of this page that answer 301 to it (active redirects made by its
   * slug changes), oldest first. Empty on a site without redirects.
   */
  redirectsHere: z.array(z.string()).max(100),
  /** DP-210: whether publishing a new slug keeps the old address as a 301 (the BV site). */
  keepsOldAddress: z.boolean(),
  /**
   * DP-216: active manual or imported redirects whose source is the page's draft address;
   * publishing it switches them off. Empty on a site without redirects and for an older API.
   */
  retiringRedirects: z.array(RetiringRedirectSchema).max(10).default([]),
  /**
   * DP-215: the draft's canonical override and content links that point at the source of an
   * active redirect (use the redirect's target instead). Empty for an older API.
   */
  redirectedReferences: z.array(RedirectedReferenceSchema).max(200).default([]),
  /** TEMPLATE pages: `{ sections }`; DESIGN pages and fragments: their template's fields. */
  content: z.record(z.string(), z.unknown()),
  createdAt: IsoDate,
  createdBy: UserRefSchema,
  /**
   * ML-2 (ADR-028 D6): the structure of a translation differs from its source page (sections,
   * list sizes, images or link targets). A warning before publishing, never a refusal.
   */
  structureWarnings: z.array(z.enum(CMS_STRUCTURE_WARNINGS)).default([]),
  /**
   * ML-7: menus only — links of the draft that the site will not show as links in the page's
   * language (see `CMS_MENU_LINK_WARNINGS`). Empty for other pages and an older API.
   */
  menuWarnings: z.array(CmsMenuLinkWarningSchema).max(200).default([]),
});
export type CmsPage = z.infer<typeof CmsPageSchema>;

export const CmsPageResponseSchema = z.object({
  page: CmsPageSchema,
  site: CmsSiteSchema,
  /**
   * ML-2 (DP-074): every enabled language of the site for this page's translation group, the
   * source (default) language first. Empty in responses of an older API.
   */
  translations: z.array(CmsTranslationSchema).default([]),
});
export type CmsPageResponse = z.infer<typeof CmsPageResponseSchema>;
