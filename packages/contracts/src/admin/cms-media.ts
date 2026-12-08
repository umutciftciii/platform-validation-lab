/**
 * DP-016 (ADR-036): the CMS media library of the two public sites. Editors upload images (and GIF
 * animations, the only moving format the CMS fields already support) once and choose them in any
 * asset field (section images, article covers, link-preview images) of the same site.
 *
 * A library item is referenced from content by its public address on its own site:
 *
 *     /cms-media/<site>/<media id>/<width>x<height>.<webp|gif>
 *
 * The address names the site (a BV page can never point at a Corporate item: the contracts check
 * the site, the database refuses it), the item and the size of the file served there, so every
 * place that renders an asset (next/image needs the size) works from the string alone, exactly as
 * for the registered static files (CMS_STATIC_ASSETS) that keep working unchanged. The API accepts
 * an address only when it is the item's own address (same site, kind and size); the database keeps
 * an index of every draft and revision that uses an item (CmsMediaUsage), and an item that is used
 * anywhere (draft, live or older revision) cannot be deleted.
 *
 * Served are only the derived files: a WebP re-encoded without metadata for images, the checked
 * GIF for animations. Originals stay private (admin API only).
 */
import { z } from "zod";
import { UuidSchema } from "../auth/common.js";
import {
  ListPageSchema,
  ListPageSizeSchema,
  ListPaginationSchema,
  ListSearchSchema,
} from "./list-paging.js";

export const CMS_MEDIA_API = "/api/v1/admin/cms/media";
/** First path segment of library files on both sites (reserved for CMS pages). */
export const CMS_MEDIA_PREFIX = "/cms-media";

export const CMS_MEDIA_KINDS = ["IMAGE", "ANIMATION"] as const;
export const CmsMediaKindSchema = z.enum(CMS_MEDIA_KINDS);
export type CmsMediaKind = z.infer<typeof CmsMediaKindSchema>;

/** Accepted upload types. GIF only as an animation (the `animation` asset kind). */
export const CMS_MEDIA_MIME_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"] as const;
export const CmsMediaMimeTypeSchema = z.enum(CMS_MEDIA_MIME_TYPES);
export type CmsMediaMimeType = z.infer<typeof CmsMediaMimeTypeSchema>;

/** Upload limits (the admin proxy and the API enforce the same numbers). */
export const CMS_MEDIA_MAX_BYTES = 10 * 1024 * 1024;
export const CMS_MEDIA_MIN_WIDTH = 320;
export const CMS_MEDIA_MIN_HEIGHT = 240;
/** Longest side of the public WebP of an image (larger uploads are scaled down, never up). */
export const CMS_MEDIA_DISPLAY_SIDE = 2400;
/** An animation is served as uploaded: at most this size per side and this many frames. */
export const CMS_MEDIA_ANIMATION_MAX_SIDE = 2000;
export const CMS_MEDIA_ANIMATION_MAX_FRAMES = 600;
/** Items per site (a soft bound of the list screen; the API refuses more). */
export const CMS_MEDIA_PER_SITE_MAX = 2000;

export const CMS_MEDIA_TITLE_MAX = 120;
export const CMS_MEDIA_ALT_MAX = 300;

type SiteKey = "BV" | "CORPORATE";
const SITE_SEGMENT: Readonly<Record<SiteKey, string>> = { BV: "bv", CORPORATE: "corporate" };

/**
 * `/cms-media/<site>/<uuid>/<w>x<h>.<ext>`: lower-case, no leading zeros, sizes 1..99999. Kept in
 * step with the database trigger of migration 20270115090000_dp_016_cms_media.
 */
const MEDIA_SRC =
  /^\/cms-media\/(bv|corporate)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/([1-9][0-9]{0,4})x([1-9][0-9]{0,4})\.(webp|gif)$/;

export interface CmsMediaRef {
  site: SiteKey;
  id: string;
  width: number;
  height: number;
  /** The asset kind of the CMS fields: a WebP is an image, a GIF an animation. */
  kind: "image" | "animation";
  src: string;
}

/** The library reference at `src`, or null for anything else (a static file, any other URL). */
export function cmsMediaRef(src: string): CmsMediaRef | null {
  const m = MEDIA_SRC.exec(src);
  if (!m) return null;
  return {
    site: m[1] === "bv" ? "BV" : "CORPORATE",
    id: m[2] as string,
    width: Number(m[3]),
    height: Number(m[4]),
    kind: m[5] === "gif" ? "animation" : "image",
    src,
  };
}

/**
 * DP-452 (ADR-036 D8): the address of a library file inside a signed preview of its site.
 *
 *     /preview/<signed preview token>/cms-media/<site>/<media id>/<width>x<height>.<webp|gif>
 *
 * The public address answers only for items used by live content; a preview shows drafts, so the
 * site rewrites the library addresses of a preview (after validating the content) to this form,
 * which the site streams with the token. It is never stored: content keeps the public address
 * (`cmsAsset`, the contracts and the database accept only that one).
 */
const PREVIEW_TOKEN = /v1\.[0-9a-f-]{36}\.(?:BV|CORPORATE)\.\d{10,13}\.[0-9a-f]{64}/;
const PREVIEW_MEDIA_SRC = new RegExp(`^/preview/(${PREVIEW_TOKEN.source})(/cms-media/.+)$`);

/** The preview form of a library address (`src` unchanged when it is not a library address). */
export function cmsMediaPreviewSrc(token: string, src: string): string {
  return cmsMediaRef(src) && new RegExp(`^${PREVIEW_TOKEN.source}$`).test(token)
    ? `/preview/${token}${src}`
    : src;
}

/** The token and the library reference of a preview-form address, or null. */
export function cmsPreviewMediaRef(src: string): { token: string; ref: CmsMediaRef } | null {
  const m = PREVIEW_MEDIA_SRC.exec(src);
  const ref = m ? cmsMediaRef(m[2] as string) : null;
  return m && ref ? { token: m[1] as string, ref: { ...ref, src } } : null;
}

/**
 * For rendering only: a library reference in its public or its preview form (the size and kind
 * of the file). Never use it to validate stored content.
 */
export function cmsMediaRenderRef(src: string): CmsMediaRef | null {
  return cmsMediaRef(src) ?? cmsPreviewMediaRef(src)?.ref ?? null;
}

/**
 * DP-452: whether `src` is a library file (public or preview form). Sites render those without
 * the Next image optimiser: its cache keys on the URL only and would keep serving a file for
 * hours after its page was taken back (ADR-036 D8).
 */
export function isCmsLibrarySrc(src: string | null | undefined): boolean {
  return typeof src === "string" && cmsMediaRenderRef(src) !== null;
}

/**
 * Every string value of `value` that is exactly a library address, in its preview form (a deep
 * copy; other values unchanged). The sites apply it to a validated preview view.
 */
export function withPreviewMedia<T>(value: T, token: string): T {
  const visit = (v: unknown): unknown => {
    if (typeof v === "string") return cmsMediaPreviewSrc(token, v);
    if (Array.isArray(v)) return v.map(visit);
    if (v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype) {
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, visit(x)]));
    }
    return v;
  };
  return visit(value) as T;
}

/** The public address of a library item's served file. */
export function cmsMediaSrc(item: {
  site: SiteKey;
  id: string;
  kind: CmsMediaKind;
  displayWidth: number;
  displayHeight: number;
}): string {
  const ext = item.kind === "ANIMATION" ? "gif" : "webp";
  return `${CMS_MEDIA_PREFIX}/${SITE_SEGMENT[item.site]}/${item.id.toLowerCase()}/${item.displayWidth}x${item.displayHeight}.${ext}`;
}

/**
 * Every library address in a stored value (content JSON, an SEO image), each once: string values
 * that are exactly an address (an address inside a text is not a reference). The database trigger
 * finds the same addresses with the same pattern.
 */
export function cmsMediaRefsIn(value: unknown): CmsMediaRef[] {
  const out = new Map<string, CmsMediaRef>();
  const visit = (v: unknown): void => {
    if (typeof v === "string") {
      const ref = cmsMediaRef(v);
      if (ref) out.set(ref.src, ref);
    } else if (Array.isArray(v)) {
      for (const x of v) visit(x);
    } else if (v && typeof v === "object") {
      for (const x of Object.values(v)) visit(x);
    }
  };
  visit(value);
  return [...out.values()];
}

// --- admin API -----------------------------------------------------------------------------

const IsoDate = z.iso.datetime({ offset: true });
// eslint-disable-next-line no-control-regex -- matching control characters is the purpose
const CONTROL = /[\u0000-\u001f\u007f]/;
const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine((v) => !CONTROL.test(v), { message: "control_characters" });

/** Where an item is used: a page's draft, its live revision, or only older revisions. */
export const CmsMediaUsageStateSchema = z.enum(["DRAFT", "LIVE", "HISTORY"]);
export type CmsMediaUsageState = z.infer<typeof CmsMediaUsageStateSchema>;

export const CmsMediaUsageSchema = z.object({
  pageId: UuidSchema,
  title: z.string(),
  locale: z.string(),
  path: z.string().nullable(),
  kind: z.enum(["DESIGN", "TEMPLATE", "FRAGMENT"]),
  templateKey: z.string(),
  /** Every place the page uses the item (draft and/or live and/or history). */
  states: z.array(CmsMediaUsageStateSchema),
});
export type CmsMediaUsage = z.infer<typeof CmsMediaUsageSchema>;

/** DP-456: one file version of an item's family, with where it is used. */
export const CmsMediaVersionSchema = z.object({
  id: UuidSchema,
  fileVersion: z.number().int().min(1),
  src: z.string(),
  mimeType: CmsMediaMimeTypeSchema,
  byteSize: z.number().int().positive(),
  displayWidth: z.number().int().positive(),
  displayHeight: z.number().int().positive(),
  originalFilename: z.string(),
  createdAt: IsoDate,
  createdBy: z.object({ id: UuidSchema, name: z.string() }),
  /** DP-452: served on the site (used by live content). */
  live: z.boolean(),
  usage: z.array(CmsMediaUsageSchema),
});
export type CmsMediaVersion = z.infer<typeof CmsMediaVersionSchema>;

export const CmsMediaItemSchema = z.object({
  id: UuidSchema,
  siteId: UuidSchema,
  site: z.enum(["BV", "CORPORATE"]),
  kind: CmsMediaKindSchema,
  mimeType: CmsMediaMimeTypeSchema,
  byteSize: z.number().int().positive(),
  /** Size of the uploaded file. */
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  /** Size of the served file (the WebP of an image, the GIF itself for an animation). */
  displayWidth: z.number().int().positive(),
  displayHeight: z.number().int().positive(),
  /** The address content uses (`cmsMediaSrc`). */
  src: z.string(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  originalFilename: z.string(),
  title: z.string(),
  /** A suggested alternative text; each field still carries its own (required) alt text. */
  altText: z.string().nullable(),
  /** Pages (drafts and revisions) using the item; > 0 means it cannot be deleted. */
  usageCount: z.number().int().min(0),
  /**
   * DP-456: the item's family (the id of its first version) and its file version. A new version
   * is a new item with its own file and address: content using an older version keeps it until
   * an editor chooses the new one in a draft and publishes.
   */
  familyId: UuidSchema,
  fileVersion: z.number().int().min(1),
  /** The family's newest version (its id and number); the library lists only those. */
  latestId: UuidSchema,
  latestVersion: z.number().int().min(1),
  /** DP-452: whether the site serves the file now (used by live content). */
  live: z.boolean(),
  version: z.number().int().min(1),
  createdAt: IsoDate,
  updatedAt: IsoDate,
  createdBy: z.object({ id: UuidSchema, name: z.string() }),
});
export type CmsMediaItem = z.infer<typeof CmsMediaItemSchema>;

export const CmsMediaListResponseSchema = z.object({
  items: z.array(CmsMediaItemSchema),
  /** Whether the caller may upload, edit and delete items of this site (`media:upload`). */
  canManage: z.boolean(),
  /** UX-SCALE-3 (DP-506): paged mode only — the page answered. */
  pagination: ListPaginationSchema.optional(),
  /** UX-SCALE-3 (DP-506): paged mode only — the items of each kind after the search. */
  counts: z
    .strictObject({
      all: z.number().int().min(0),
      image: z.number().int().min(0),
      animation: z.number().int().min(0),
    })
    .optional(),
});
export type CmsMediaListResponse = z.infer<typeof CmsMediaListResponseSchema>;

export const CmsMediaResponseSchema = z.object({
  item: CmsMediaItemSchema,
  usage: z.array(CmsMediaUsageSchema),
  /** DP-456: every version of the item's family, newest first, each with its own usage. */
  versions: z.array(CmsMediaVersionSchema),
  canManage: z.boolean(),
});
export type CmsMediaResponse = z.infer<typeof CmsMediaResponseSchema>;

export const CmsMediaUpdateRequestSchema = z.strictObject({
  title: text(CMS_MEDIA_TITLE_MAX).pipe(z.string().min(1)),
  altText: text(CMS_MEDIA_ALT_MAX)
    .nullish()
    .transform((v) => (v ? v : null)),
  version: z.number().int().min(1),
});
export type CmsMediaUpdateRequest = z.input<typeof CmsMediaUpdateRequestSchema>;

export const CmsMediaDeleteRequestSchema = z.strictObject({
  version: z.number().int().min(1),
});

/** List filter of `GET .../sites/:siteId/media?kind=`. */
export const CmsMediaListKindSchema = z.enum(["image", "animation"]).optional();

/** UX-SCALE-3 (DP-506): the library's sort choices (`newest`: the legacy order). */
export const CMS_MEDIA_LIST_SORTS = ["newest", "oldest", "title"] as const;
export type CmsMediaListSort = (typeof CMS_MEDIA_LIST_SORTS)[number];

/**
 * UX-SCALE-3 (DP-506): `GET .../sites/:siteId/media?page=&pageSize=[&kind&q&sort]` answers one
 * page of the library (the newest version of each family) with `pagination` and `counts`; the
 * search looks in the title, the alternative text and the file name. Without `page` and
 * `pageSize` the answer is the whole library, unchanged (the media picker uses it).
 */
export const CmsMediaListQuerySchema = z.strictObject({
  kind: z.preprocess((v) => (v === "" ? undefined : v), CmsMediaListKindSchema),
  q: ListSearchSchema,
  sort: z.enum(CMS_MEDIA_LIST_SORTS).default("newest"),
  page: ListPageSchema,
  pageSize: ListPageSizeSchema,
});

/** Files of an item the admin API serves (staff only): thumbnails, the served file, the upload. */
/**
 * DP-456: the upload header naming the item a file replaces (a new version of its family, same
 * site and kind). Without it an upload is a new item.
 */
export const MEDIA_REPLACES_HEADER = "x-dp-media-replaces";

export const CMS_MEDIA_FILE_VARIANTS = ["thumb", "display", "original"] as const;
export type CmsMediaFileVariant = (typeof CMS_MEDIA_FILE_VARIANTS)[number];
