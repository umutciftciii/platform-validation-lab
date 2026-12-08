/**
 * DP-016 (ADR-036): the CMS media library of the two public sites.
 *
 * Authorization (existing IAM permissions of the `cms` module, no new ones):
 *  - list items, read one with its usage, read its files (thumbnail, served file, upload):
 *    `media:read` on the item's site;
 *  - upload, rename / change the suggested alt text, delete an unused item: `media:upload` on the
 *    item's site ("Upload and replace media"; content editors and site admins hold it);
 *  - an item of a site the caller may not act on is simply not found (404, IDOR), and the attempt
 *    is audited (StaffAccess.denied). There is no shared item: each belongs to one site.
 *
 * Upload: the body is streamed with a 10 MB cap through the image processing gate (one decode at
 * a time, PM-3), checked (media-inspect.ts), its files are written under fresh random keys
 * (`cms/<random>/…`), then the row and its audit event in one transaction. If anything fails after
 * a write, every key of this upload is deleted again; a storage failure answers 503. The same file
 * is accepted once per site (409 `duplicate`).
 *
 * Delete: refused with 409 `in_use` while any draft or revision of the site uses the item (the
 * service checks first; the database's foreign key decides in the end, so a save racing the
 * delete cannot leave content pointing at a deleted file). The files are removed after the row.
 *
 * Public (DP-452, ADR-036 D8): the served file of an item (the metadata-free WebP, or the cleaned
 * GIF of an animation), to the item's own site only (the site comes from the proxy key), and only
 * while live content uses it: a published page's live revision, in a public language. A draft,
 * an older revision or a page taken back does not make a file public; such an address is a 404.
 * Signed previews read the file through their token instead (`previewFile`): the previewed
 * page's language drafts (the page and the fragment drafts a preview may show) or live content.
 * Originals and thumbnails never leave the admin API.
 *
 * Versions (DP-456): a new file for an item is a new row of the item's family (`familyId`, the
 * first version's id; `fileVersion` 1, 2, …) with its own files and address. Content using an
 * older version keeps it (published pages are never changed by an upload); an editor chooses the
 * new version in a draft, and publishing serves it. Every version keeps its own usage rows, and
 * a version that any draft or revision uses cannot be deleted (the foreign key, as for any item).
 */
import { Inject, Injectable, Logger } from "@nestjs/common";
import { randomBytes } from "node:crypto";
import type { IncomingMessage } from "node:http";
import {
  CMS_MEDIA_FILE_VARIANTS,
  CMS_MEDIA_MAX_BYTES,
  CMS_MEDIA_PER_SITE_MAX,
  CmsMediaDeleteRequestSchema,
  CmsMediaListKindSchema,
  CmsMediaListQuerySchema,
  CmsMediaUpdateRequestSchema,
  MEDIA_REPLACES_HEADER,
  UPLOAD_FILENAME_HEADER,
  cmsMediaRef,
  cmsMediaSrc,
  listWindow,
  type CmsMediaFileVariant,
  type CmsMediaItem,
  type CmsMediaKind,
  type CmsMediaListResponse,
  type CmsMediaMimeType,
  type CmsMediaResponse,
  type CmsMediaUsage,
  type CmsMediaUsageState,
  type CmsMediaVersion,
} from "@dream/contracts";
import { API_CONFIG, type ApiConfig } from "../iam/http/api-config.js";
import { ApiError, parseBody } from "../iam/http/api-error.js";
import { Clock, FaultInjector } from "../iam/http/clock.js";
import type { RequestContext } from "../iam/http/request-context.js";
import { PublicSiteService } from "../iam/public-site.js";
import { StaffAccessService, type StaffAccess } from "../iam/staff/access.js";
import { ImageGateBusy, ImageProcessingGate } from "../media/image-gate.js";
import { MEDIA_STORAGE } from "../media/media.module.js";
import { newCmsMediaKeys, type MediaStorage } from "../media/storage.js";
import { ImageRejected, sanitizeFilename } from "../catalog/image-inspect.js";
import { readLimited } from "../catalog/images.service.js";
import { verifyPreviewToken } from "./cms-content.js";
import { staleVersion } from "./errors.js";
import { cleanGif, inspectMedia, type InspectedMedia } from "./media-inspect.js";
import { publicLocaleSet, type LocaleReader } from "./site-locales.js";

const READ = "media:read";
const MANAGE = "media:upload";
const RESOURCE = "cms_media";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NO_SITE = "00000000-0000-0000-0000-000000000000";

const REJECTED_STATUS: Record<string, "UNSUPPORTED_MEDIA_TYPE" | "VALIDATION_FAILED"> = {
  unsupported_type: "UNSUPPORTED_MEDIA_TYPE",
  type_mismatch: "UNSUPPORTED_MEDIA_TYPE",
  too_small: "VALIDATION_FAILED",
  too_many_pixels: "VALIDATION_FAILED",
  corrupt: "VALIDATION_FAILED",
};

const USER = { select: { id: true, displayName: true } } as const;
const ROW_SELECT = {
  id: true,
  siteId: true,
  kind: true,
  storageKey: true,
  displayKey: true,
  thumbKey: true,
  mimeType: true,
  byteSize: true,
  width: true,
  height: true,
  displayWidth: true,
  displayHeight: true,
  sha256: true,
  originalFilename: true,
  title: true,
  altText: true,
  version: true,
  familyId: true,
  fileVersion: true,
  createdAt: true,
  updatedAt: true,
  createdBy: USER,
} as const;

interface MediaRow {
  id: string;
  siteId: string;
  kind: CmsMediaKind;
  storageKey: string;
  displayKey: string;
  thumbKey: string;
  mimeType: string;
  byteSize: number;
  width: number;
  height: number;
  displayWidth: number;
  displayHeight: number;
  sha256: string;
  originalFilename: string;
  title: string;
  altText: string | null;
  version: number;
  familyId: string;
  fileVersion: number;
  createdAt: Date;
  updatedAt: Date;
  createdBy: { id: string; displayName: string | null };
}

/** The structural client calls this service makes (the site-scoped client has them all). */
type Db = ReturnType<StaffAccess["db"]>;

/** A title from the uploaded file's name ("plant-overview_2024.jpg" → "plant-overview_2024"). */
export function titleFromFilename(name: string): string {
  const base = name.replace(/\.[^.]*$/, "").trim();
  return (base || "Untitled").slice(0, 120);
}

/** A UUID v7 (RFC 9562): 48-bit millisecond time, then 74 random bits (as the database's ids). */
export function uuidV7(now: number = Date.now()): string {
  const b = randomBytes(16);
  b.writeUIntBE(now, 0, 6);
  b[6] = ((b[6] as number) & 0x0f) | 0x70;
  b[8] = ((b[8] as number) & 0x3f) | 0x80;
  const h = b.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** The newest version of each family among `rows` (by family id). */
/** Lower case without accents, for the library search (UX-SCALE-3). */
function foldText(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase();
}

export function latestByFamily<T extends { familyId: string; fileVersion: number }>(
  rows: readonly T[],
): Map<string, T> {
  const out = new Map<string, T>();
  for (const r of rows) {
    const seen = out.get(r.familyId);
    if (!seen || r.fileVersion > seen.fileVersion) out.set(r.familyId, r);
  }
  return out;
}

/**
 * DP-452: which of `mediaIds` live content uses — a usage row of a revision that is its page's
 * published revision, the page in a public language of the site. Reads through the caller's
 * site-scoped client (admin or public).
 */
export async function liveMediaIds(
  db: Pick<Db, "cmsMediaUsage" | "cmsPagePublication" | "cmsPage">,
  siteId: string,
  mediaIds: readonly string[],
): Promise<Set<string>> {
  const out = new Set<string>();
  if (!mediaIds.length) return out;
  const uses = await db.cmsMediaUsage.findMany({
    where: { mediaId: { in: [...mediaIds] }, revisionId: { not: null } },
    select: { mediaId: true, pageId: true, revisionId: true },
  });
  if (!uses.length) return out;
  const pageIds = [...new Set(uses.map((u) => u.pageId))];
  const [pubs, pages, publicLocales] = await Promise.all([
    db.cmsPagePublication.findMany({
      where: { pageId: { in: pageIds }, status: "PUBLISHED" },
      select: { pageId: true, revisionId: true },
    }),
    db.cmsPage.findMany({ where: { id: { in: pageIds } }, select: { id: true, locale: true } }),
    publicLocaleSet(db as unknown as LocaleReader, siteId),
  ]);
  const live = new Map(pubs.map((p) => [p.pageId, p.revisionId]));
  const visible = new Set(pages.filter((p) => publicLocales.has(p.locale)).map((p) => p.id));
  for (const u of uses) {
    if (visible.has(u.pageId) && live.get(u.pageId) === u.revisionId) out.add(u.mediaId);
  }
  return out;
}

/** The usage states of one page: its draft, its live revision, other revisions. */
export function usageStates(
  rows: readonly { revisionId: string | null }[],
  liveRevisionId: string | null,
): CmsMediaUsageState[] {
  const states = new Set<CmsMediaUsageState>();
  for (const r of rows) {
    if (r.revisionId === null) states.add("DRAFT");
    else if (r.revisionId === liveRevisionId) states.add("LIVE");
    else states.add("HISTORY");
  }
  return (["DRAFT", "LIVE", "HISTORY"] as const).filter((s) => states.has(s));
}

@Injectable()
export class CmsMediaService {
  private readonly log = new Logger("CmsMedia");

  constructor(
    @Inject(StaffAccessService) private readonly access: StaffAccessService,
    @Inject(PublicSiteService) private readonly sites: PublicSiteService,
    @Inject(MEDIA_STORAGE) private readonly storage: MediaStorage,
    @Inject(FaultInjector) private readonly faults: FaultInjector,
    @Inject(ImageProcessingGate) private readonly gate: ImageProcessingGate,
    @Inject(API_CONFIG) private readonly config: ApiConfig,
    @Inject(Clock) private readonly clock: Clock,
  ) {}

  private storageError(op: string, e: unknown): ApiError {
    this.log.warn(`media storage ${op} failed (${(e as Error).name})`);
    return new ApiError("STORAGE_UNAVAILABLE");
  }

  /** Best-effort removal of files (orphans are logged, never fatal). */
  private async removeKeys(keys: readonly string[]): Promise<void> {
    for (const key of new Set(keys)) {
      try {
        await this.storage.delete(key);
      } catch (e) {
        this.log.warn(`media orphan left behind, delete failed (${(e as Error).name})`);
      }
    }
  }

  /** Validates a site id from the request and requires `permission` there (403 otherwise). */
  private static async requireSite(
    a: StaffAccess,
    permission: string,
    rawSiteId: unknown,
  ): Promise<string> {
    const id =
      typeof rawSiteId === "string" && UUID.test(rawSiteId) ? rawSiteId.toLowerCase() : NO_SITE;
    await a.require(permission, { scope: "site", siteId: id }, { type: RESOURCE, id: null });
    return id;
  }

  /** Loads an item through the sites where the caller holds `permission` (404 otherwise). */
  private static async itemIn(
    a: StaffAccess,
    permission: string,
    rawId: string,
  ): Promise<{ row: MediaRow; db: Db }> {
    const id = UUID.test(rawId) ? rawId.toLowerCase() : null;
    const sites = a.sitesWith(permission);
    const scoped = a.db({ siteIds: sites, includePlatform: false });
    const row =
      id && sites.length
        ? ((await scoped.cmsMedia.findUnique({
            where: { id },
            select: ROW_SELECT,
          })) as MediaRow | null)
        : null;
    if (!row) {
      await a.denied(permission, { type: RESOURCE, id }, "not_found_in_scope");
      throw new ApiError("NOT_FOUND");
    }
    return { row, db: a.db({ siteIds: [row.siteId], includePlatform: false }) };
  }

  /**
   * An item the caller may change: found through the sites they can read (404 otherwise, no
   * existence oracle), then `media:upload` on its site (403, audited, for a reader of the item).
   */
  private static async itemToManage(
    a: StaffAccess,
    rawId: string,
  ): Promise<{ row: MediaRow; db: Db }> {
    const found = await CmsMediaService.itemIn(a, READ, rawId);
    await a.require(
      MANAGE,
      { scope: "site", siteId: found.row.siteId },
      { type: RESOURCE, id: found.row.id },
    );
    return found;
  }

  private static siteKey(a: StaffAccess, siteId: string): "BV" | "CORPORATE" {
    const site = a.sites.find((s) => s.id === siteId);
    if (!site) throw new ApiError("NOT_FOUND");
    return site.key;
  }

  private static toItem(
    a: StaffAccess,
    r: MediaRow,
    usageCount: number,
    latest: { id: string; fileVersion: number },
    live: boolean,
  ): CmsMediaItem {
    const site = CmsMediaService.siteKey(a, r.siteId);
    return {
      id: r.id,
      siteId: r.siteId,
      site,
      kind: r.kind,
      mimeType: r.mimeType as CmsMediaMimeType,
      byteSize: r.byteSize,
      width: r.width,
      height: r.height,
      displayWidth: r.displayWidth,
      displayHeight: r.displayHeight,
      src: cmsMediaSrc({ site, ...r }),
      sha256: r.sha256,
      originalFilename: r.originalFilename,
      title: r.title,
      altText: r.altText,
      usageCount,
      familyId: r.familyId,
      fileVersion: r.fileVersion,
      latestId: latest.id,
      latestVersion: latest.fileVersion,
      live,
      version: r.version,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
      createdBy: { id: r.createdBy.id, name: r.createdBy.displayName ?? "Staff user" },
    };
  }

  /** Number of pages using each item (drafts and revisions together). */
  private static async usageCounts(db: Db, ids: readonly string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (!ids.length) return out;
    const rows = await db.cmsMediaUsage.groupBy({
      by: ["mediaId", "pageId"],
      where: { mediaId: { in: [...ids] } },
    });
    for (const r of rows) out.set(r.mediaId, (out.get(r.mediaId) ?? 0) + 1);
    return out;
  }

  /** Every page using the item, with where it is used (draft, live, history). */
  private static async usageOf(db: Db, mediaId: string): Promise<CmsMediaUsage[]> {
    const rows = await db.cmsMediaUsage.findMany({
      where: { mediaId },
      select: { pageId: true, revisionId: true },
    });
    if (!rows.length) return [];
    const pageIds = [...new Set(rows.map((r) => r.pageId))];
    // Separate reads: the site-scoped client refuses to-one relations of site-bound models.
    const [pages, publications] = await Promise.all([
      db.cmsPage.findMany({
        where: { id: { in: pageIds } },
        select: {
          id: true,
          title: true,
          locale: true,
          path: true,
          kind: true,
          templateKey: true,
        },
      }),
      db.cmsPagePublication.findMany({
        where: { pageId: { in: pageIds }, status: "PUBLISHED" },
        select: { pageId: true, revisionId: true },
      }),
    ]);
    const live = new Map(publications.map((p) => [p.pageId, p.revisionId]));
    return pages
      .map((p) => ({
        pageId: p.id,
        title: p.title,
        locale: p.locale,
        path: p.path,
        kind: p.kind,
        templateKey: p.templateKey,
        states: usageStates(
          rows.filter((r) => r.pageId === p.id),
          live.get(p.id) ?? null,
        ),
      }))
      .sort((x, y) => x.title.localeCompare(y.title) || x.locale.localeCompare(y.locale));
  }

  // --- reads ---------------------------------------------------------------------------------

  async list(
    ctx: RequestContext,
    rawSiteId: unknown,
    rawKind: unknown,
  ): Promise<CmsMediaListResponse> {
    const a = await this.access.begin(ctx);
    const siteId = await CmsMediaService.requireSite(a, READ, rawSiteId);
    const parsedKind = CmsMediaListKindSchema.safeParse(rawKind === "" ? undefined : rawKind);
    if (!parsedKind.success) {
      throw new ApiError("VALIDATION_FAILED", [{ path: "kind", rule: "unknown" }]);
    }
    const kind: CmsMediaKind | undefined =
      parsedKind.data === "image"
        ? "IMAGE"
        : parsedKind.data === "animation"
          ? "ANIMATION"
          : undefined;
    const db = a.db({ siteIds: [siteId], includePlatform: false });
    const all = (await db.cmsMedia.findMany({
      where: kind ? { kind } : {},
      select: ROW_SELECT,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    })) as MediaRow[];
    // DP-456: the library lists the newest version of each family (older ones in the details).
    const latest = latestByFamily(all);
    const rows = all.filter((r) => latest.get(r.familyId)?.id === r.id);
    const ids = rows.map((r) => r.id);
    const [counts, live] = await Promise.all([
      CmsMediaService.usageCounts(db, ids),
      liveMediaIds(db, siteId, ids),
    ]);
    return {
      items: rows.map((r) =>
        CmsMediaService.toItem(a, r, counts.get(r.id) ?? 0, r, live.has(r.id)),
      ),
      canManage: a.allows(MANAGE, { scope: "site", siteId }),
    };
  }

  /**
   * UX-SCALE-3 (DP-506): one page of the library. The newest version of each family is picked from
   * light rows (no file data), then searched (title, alternative text, file name; case and
   * accents ignored), filtered by kind and sorted with a stable tie-break; usage and live state
   * are read for the page's items only.
   */
  async listPaged(
    ctx: RequestContext,
    rawSiteId: unknown,
    rawQuery: Record<string, unknown>,
  ): Promise<CmsMediaListResponse> {
    const a = await this.access.begin(ctx);
    const siteId = await CmsMediaService.requireSite(a, READ, rawSiteId);
    const query = parseBody(CmsMediaListQuerySchema, rawQuery);
    const db = a.db({ siteIds: [siteId], includePlatform: false });
    const light = await db.cmsMedia.findMany({
      select: {
        id: true,
        kind: true,
        familyId: true,
        fileVersion: true,
        title: true,
        altText: true,
        originalFilename: true,
        createdAt: true,
      },
    });
    const latest = latestByFamily(light);
    const needle = foldText(query.q ?? "");
    const searched = light.filter(
      (r) =>
        latest.get(r.familyId)?.id === r.id &&
        (!needle ||
          [r.title, r.altText ?? "", r.originalFilename].some((v) => foldText(v).includes(needle))),
    );
    const counts = {
      all: searched.length,
      image: searched.filter((r) => r.kind === "IMAGE").length,
      animation: searched.filter((r) => r.kind === "ANIMATION").length,
    };
    const shown = query.kind
      ? searched.filter((r) => (query.kind === "animation") === (r.kind === "ANIMATION"))
      : searched;
    const byId = (x: { id: string }, y: { id: string }) => (x.id < y.id ? 1 : x.id > y.id ? -1 : 0);
    shown.sort((x, y) => {
      if (query.sort === "title") {
        const tx = foldText(x.title);
        const ty = foldText(y.title);
        return tx < ty ? -1 : tx > ty ? 1 : byId(x, y);
      }
      const d = x.createdAt.getTime() - y.createdAt.getTime();
      return (query.sort === "oldest" ? d : -d) || byId(x, y);
    });
    const win = listWindow(shown.length, query.page, query.pageSize);
    const ids = shown.slice(win.skip, win.skip + query.pageSize).map((r) => r.id);
    const [rows, usage, live] = await Promise.all([
      ids.length
        ? (db.cmsMedia.findMany({ where: { id: { in: ids } }, select: ROW_SELECT }) as Promise<
            MediaRow[]
          >)
        : Promise.resolve([] as MediaRow[]),
      CmsMediaService.usageCounts(db, ids),
      liveMediaIds(db, siteId, ids),
    ]);
    const rowOf = new Map(rows.map((r) => [r.id, r]));
    return {
      items: ids.flatMap((id) => {
        const r = rowOf.get(id);
        return r ? [CmsMediaService.toItem(a, r, usage.get(r.id) ?? 0, r, live.has(r.id))] : [];
      }),
      canManage: a.allows(MANAGE, { scope: "site", siteId }),
      pagination: win.pagination,
      counts,
    };
  }

  async get(ctx: RequestContext, rawId: string): Promise<CmsMediaResponse> {
    const a = await this.access.begin(ctx);
    const { row, db } = await CmsMediaService.itemIn(a, READ, rawId);
    const family = (await db.cmsMedia.findMany({
      where: { familyId: row.familyId },
      select: ROW_SELECT,
      orderBy: { fileVersion: "desc" },
    })) as MediaRow[];
    const latest = family[0] ?? row;
    const [usages, live] = await Promise.all([
      Promise.all(family.map((v) => CmsMediaService.usageOf(db, v.id))),
      liveMediaIds(
        db,
        row.siteId,
        family.map((v) => v.id),
      ),
    ]);
    const site = CmsMediaService.siteKey(a, row.siteId);
    const versions: CmsMediaVersion[] = family.map((v, i) => ({
      id: v.id,
      fileVersion: v.fileVersion,
      src: cmsMediaSrc({ site, ...v }),
      mimeType: v.mimeType as CmsMediaMimeType,
      byteSize: v.byteSize,
      displayWidth: v.displayWidth,
      displayHeight: v.displayHeight,
      originalFilename: v.originalFilename,
      createdAt: v.createdAt.toISOString(),
      createdBy: { id: v.createdBy.id, name: v.createdBy.displayName ?? "Staff user" },
      live: live.has(v.id),
      usage: usages[i] ?? [],
    }));
    const usage = versions.find((v) => v.id === row.id)?.usage ?? [];
    return {
      item: CmsMediaService.toItem(a, row, usage.length, latest, live.has(row.id)),
      usage,
      versions,
      canManage: a.allows(MANAGE, { scope: "site", siteId: row.siteId }),
    };
  }

  /** The bytes of one file of an item, to staff with `media:read` on its site. */
  async file(
    ctx: RequestContext,
    rawId: string,
    variant: string,
  ): Promise<{ data: Buffer; contentType: string; filename: string }> {
    const a = await this.access.begin(ctx);
    if (!(CMS_MEDIA_FILE_VARIANTS as readonly string[]).includes(variant)) {
      throw new ApiError("NOT_FOUND");
    }
    const { row } = await CmsMediaService.itemIn(a, READ, rawId);
    const v = variant as CmsMediaFileVariant;
    const key = v === "original" ? row.storageKey : v === "thumb" ? row.thumbKey : row.displayKey;
    let data: Buffer | null;
    try {
      data = await this.storage.get(key);
    } catch (e) {
      throw this.storageError("read", e);
    }
    if (!data) {
      this.log.warn("media object missing for an existing library item");
      throw new ApiError("NOT_FOUND");
    }
    const base = row.originalFilename.replace(/\.[^.]*$/, "") || "media";
    const animated = row.kind === "ANIMATION";
    return {
      data,
      contentType: v === "original" || (v === "display" && animated) ? row.mimeType : "image/webp",
      filename:
        v === "original"
          ? row.originalFilename
          : v === "display" && animated
            ? `${base}.gif`
            : `${base}-${v}.webp`,
    };
  }

  // --- changes -------------------------------------------------------------------------------

  async upload(
    ctx: RequestContext,
    rawSiteId: string,
    req: IncomingMessage,
  ): Promise<{ item: CmsMediaItem }> {
    const a = await this.access.begin(ctx);
    const siteId = await CmsMediaService.requireSite(a, MANAGE, rawSiteId);
    const db = a.db({ siteIds: [siteId], includePlatform: false });
    // DP-456: a new version of an item of this site (404 for anything else: no existence oracle).
    const rawReplaces = req.headers[MEDIA_REPLACES_HEADER];
    const replacesId = Array.isArray(rawReplaces) ? rawReplaces[0] : rawReplaces;
    let replaces: MediaRow | null = null;
    if (replacesId !== undefined) {
      const id = UUID.test(replacesId) ? replacesId.toLowerCase() : null;
      replaces = id
        ? ((await db.cmsMedia.findUnique({ where: { id }, select: ROW_SELECT })) as MediaRow | null)
        : null;
      if (!replaces || replaces.siteId !== siteId) {
        req.resume();
        await a.denied(MANAGE, { type: RESOURCE, id }, "not_found_in_scope");
        throw new ApiError("NOT_FOUND");
      }
    }
    if ((await db.cmsMedia.count()) >= CMS_MEDIA_PER_SITE_MAX) {
      req.resume();
      throw new ApiError("CONFLICT_STATE", [{ path: "(root)", rule: "too_many_items" }]);
    }
    let data: Buffer;
    let inspected: InspectedMedia;
    try {
      // The body is read only once a processing slot is free (memory bound, image-gate.ts).
      ({ data, inspected } = await this.gate.run(async () => {
        const body = await readLimited(req, CMS_MEDIA_MAX_BYTES);
        if (body.length === 0) {
          throw new ApiError("VALIDATION_FAILED", [{ path: "file", rule: "empty" }]);
        }
        return {
          data: body,
          inspected: await inspectMedia(body, String(req.headers["content-type"] ?? "")),
        };
      }));
    } catch (e) {
      if (e instanceof ImageGateBusy) {
        req.resume();
        throw new ApiError("RATE_LIMITED", [{ path: "file", rule: "busy" }]);
      }
      if (e instanceof ImageRejected) {
        throw new ApiError(REJECTED_STATUS[e.reason] ?? "VALIDATION_FAILED", [
          { path: "file", rule: e.reason },
        ]);
      }
      throw e;
    }
    if (replaces && replaces.kind !== inspected.kind) {
      // A field holds one kind: an image's new version is an image, an animation's an animation.
      throw new ApiError("VALIDATION_FAILED", [{ path: "file", rule: "kind_mismatch" }]);
    }
    if (
      await db.cmsMedia.findFirst({ where: { sha256: inspected.sha256 }, select: { id: true } })
    ) {
      throw new ApiError("CONFLICT_STATE", [{ path: "file", rule: "duplicate" }]);
    }
    // DP-454: an animation is stored (and served) without its metadata blocks.
    const stored = inspected.stored ?? data;
    let family: { familyId: string; fileVersion: number; title: string; altText: string | null };
    const id = uuidV7(this.clock.now().getTime());
    if (replaces) {
      const newest = await db.cmsMedia.findFirst({
        where: { familyId: replaces.familyId },
        orderBy: { fileVersion: "desc" },
        select: { fileVersion: true, title: true, altText: true },
      });
      family = {
        familyId: replaces.familyId,
        fileVersion: (newest?.fileVersion ?? replaces.fileVersion) + 1,
        title: newest?.title ?? replaces.title,
        altText: newest?.altText ?? replaces.altText,
      };
    } else {
      family = { familyId: id, fileVersion: 1, title: "", altText: null };
    }
    const rawName = req.headers[UPLOAD_FILENAME_HEADER];
    const filename = sanitizeFilename(Array.isArray(rawName) ? rawName[0] : rawName);
    const keys = newCmsMediaKeys();
    const animated = inspected.kind === "ANIMATION";
    const displayKey = animated ? keys.original : keys.display;
    const written: string[] = [];
    try {
      await this.storage.put(keys.original, stored, inspected.mimeType);
      written.push(keys.original);
      this.faults.check("media.put.display");
      if (inspected.display) {
        await this.storage.put(keys.display, inspected.display.data, "image/webp");
        written.push(keys.display);
      }
      await this.storage.put(keys.thumb, inspected.thumb.data, "image/webp");
      written.push(keys.thumb);
    } catch (e) {
      await this.removeKeys([...written, keys.display, keys.thumb]);
      throw this.storageError("write", e);
    }
    try {
      this.faults.check("media.db.insert");
      const row = await db.$transaction(async (tx) => {
        const created = (await tx.cmsMedia.create({
          data: {
            id,
            familyId: family.familyId,
            fileVersion: family.fileVersion,
            siteId,
            kind: inspected.kind,
            storageKey: keys.original,
            displayKey,
            thumbKey: keys.thumb,
            mimeType: inspected.mimeType,
            byteSize: stored.length,
            width: inspected.width,
            height: inspected.height,
            displayWidth: inspected.displayWidth,
            displayHeight: inspected.displayHeight,
            sha256: inspected.sha256,
            originalFilename: filename,
            title: replaces ? family.title : titleFromFilename(filename),
            altText: family.altText,
            createdById: a.userId,
            updatedById: a.userId,
          },
          select: ROW_SELECT,
        })) as MediaRow;
        await a.audit(tx, {
          action: "cms.media_uploaded",
          resourceType: RESOURCE,
          resourceId: created.id,
          siteId,
          permission: MANAGE,
          metadata: {
            kind: created.kind,
            mimeType: created.mimeType,
            byteSize: created.byteSize,
            width: created.width,
            height: created.height,
            sha256: created.sha256,
            ...(replaces
              ? {
                  replaces: replaces.id,
                  familyId: created.familyId,
                  fileVersion: created.fileVersion,
                }
              : {}),
          },
        });
        return created;
      });
      return { item: CmsMediaService.toItem(a, row, 0, row, false) };
    } catch (e) {
      await this.removeKeys(written);
      if ((e as { code?: unknown }).code === "P2002") {
        const text =
          String((e as Error).message ?? "") + JSON.stringify((e as { meta?: unknown }).meta ?? {});
        // Two new versions of one family at the same moment: the second one retries.
        if (/fileVersion/.test(text)) {
          throw new ApiError("CONFLICT_STATE", [{ path: "(root)", rule: "stale" }]);
        }
        // The same file, uploaded at the same moment by someone else.
        throw new ApiError("CONFLICT_STATE", [{ path: "file", rule: "duplicate" }]);
      }
      throw e;
    }
  }

  async update(ctx: RequestContext, rawId: string, body: unknown): Promise<CmsMediaResponse> {
    const a = await this.access.begin(ctx);
    const { row, db } = await CmsMediaService.itemToManage(a, rawId);
    const input = parseBody(CmsMediaUpdateRequestSchema, body);
    const changed = [
      ...(row.title !== input.title ? ["title"] : []),
      ...(row.altText !== input.altText ? ["altText"] : []),
    ];
    await db.$transaction(async (tx) => {
      const res = await tx.cmsMedia.updateMany({
        where: { id: row.id, version: input.version },
        data: {
          title: input.title,
          altText: input.altText,
          updatedById: a.userId,
          version: { increment: 1 },
        },
      });
      if (res.count !== 1) throw staleVersion();
      await a.audit(tx, {
        action: "cms.media_updated",
        resourceType: RESOURCE,
        resourceId: row.id,
        siteId: row.siteId,
        permission: MANAGE,
        metadata: { changed },
      });
    });
    return this.get(ctx, row.id);
  }

  async remove(ctx: RequestContext, rawId: string, body: unknown): Promise<{ deleted: true }> {
    const a = await this.access.begin(ctx);
    const { row, db } = await CmsMediaService.itemToManage(a, rawId);
    const { version } = parseBody(CmsMediaDeleteRequestSchema, body);
    if (row.version !== version) throw staleVersion();
    const inUse = () => new ApiError("CONFLICT_STATE", [{ path: "(root)", rule: "in_use" }]);
    try {
      await db.$transaction(async (tx) => {
        if ((await tx.cmsMediaUsage.count({ where: { mediaId: row.id } })) > 0) throw inUse();
        const res = await tx.cmsMedia.deleteMany({ where: { id: row.id, version } });
        if (res.count !== 1) throw staleVersion();
        await a.audit(tx, {
          action: "cms.media_deleted",
          resourceType: RESOURCE,
          resourceId: row.id,
          siteId: row.siteId,
          permission: MANAGE,
          metadata: { kind: row.kind, sha256: row.sha256, byteSize: row.byteSize },
        });
      });
    } catch (e) {
      if (e instanceof ApiError) throw e;
      // A draft or revision started using the item meanwhile: the foreign key refused the delete.
      const text =
        String((e as Error).message ?? "") + JSON.stringify((e as { meta?: unknown }).meta ?? {});
      if (
        (e as { code?: unknown }).code === "P2003" ||
        /CmsMediaUsage_mediaId_siteId_fkey/.test(text)
      ) {
        throw inUse();
      }
      throw e;
    }
    await this.removeKeys([row.storageKey, row.displayKey, row.thumbKey]);
    return { deleted: true };
  }

  // --- public --------------------------------------------------------------------------------

  /**
   * The served file at `/cms-media/<site>/<id>/<w>x<h>.<ext>` of the requesting site: only the
   * item's own address answers (site, size and type), so one file has one public URL — and only
   * while live content uses it (DP-452): anything else is the same 404 as an unknown address.
   */
  async publicFile(
    ctx: RequestContext,
    rawId: string,
    file: string,
  ): Promise<{ data: Buffer; contentType: string }> {
    const site = await this.sites.begin(ctx);
    const row = await CmsMediaService.servedRow(site, rawId, file);
    if (!(await liveMediaIds(site.db, site.siteId, [row.id])).has(row.id)) {
      throw new ApiError("NOT_FOUND");
    }
    return this.servedFile(row);
  }

  /**
   * DP-452: the same file inside a signed preview of the requesting site (the token of
   * `/preview/<token>`, 15 minutes): an item that a draft in the previewed page's language uses
   * (the page itself, or the fragment and home drafts a preview may show around it), or live
   * content. Never cached (`private, no-store` in the controller).
   */
  async previewFile(
    ctx: RequestContext,
    rawToken: string,
    rawId: string,
    file: string,
  ): Promise<{ data: Buffer; contentType: string }> {
    const site = await this.sites.begin(ctx);
    const pageId = verifyPreviewToken(
      this.config.secrets.hmacKey,
      rawToken,
      site.siteKey,
      this.clock.now(),
    );
    if (!pageId) throw new ApiError("NOT_FOUND");
    const row = await CmsMediaService.servedRow(site, rawId, file);
    const page = await site.db.cmsPage.findUnique({
      where: { id: pageId },
      select: { locale: true },
    });
    if (!page) throw new ApiError("NOT_FOUND");
    const drafts = await site.db.cmsMediaUsage.findMany({
      where: { mediaId: row.id, revisionId: null },
      select: { pageId: true },
    });
    const draftPages = drafts.length
      ? await site.db.cmsPage.findMany({
          where: { id: { in: drafts.map((d) => d.pageId) }, locale: page.locale },
          select: { id: true },
        })
      : [];
    if (
      draftPages.length === 0 &&
      !(await liveMediaIds(site.db, site.siteId, [row.id])).has(row.id)
    ) {
      throw new ApiError("NOT_FOUND");
    }
    return this.servedFile(row);
  }

  /** The item at its own address on the requesting site, or 404. */
  private static async servedRow(
    site: Awaited<ReturnType<PublicSiteService["begin"]>>,
    rawId: string,
    file: string,
  ): Promise<{ id: string; kind: CmsMediaKind; displayKey: string }> {
    if (!UUID.test(rawId)) throw new ApiError("NOT_FOUND");
    const segment = site.siteKey === "BV" ? "bv" : "corporate";
    const ref = cmsMediaRef(`/cms-media/${segment}/${rawId.toLowerCase()}/${file}`);
    if (!ref) throw new ApiError("NOT_FOUND");
    const row = await site.db.cmsMedia.findUnique({
      where: { id: ref.id },
      select: { id: true, kind: true, displayKey: true, displayWidth: true, displayHeight: true },
    });
    if (
      !row ||
      row.displayWidth !== ref.width ||
      row.displayHeight !== ref.height ||
      (row.kind === "ANIMATION") !== (ref.kind === "animation")
    ) {
      throw new ApiError("NOT_FOUND");
    }
    return row;
  }

  private async servedFile(row: {
    kind: CmsMediaKind;
    displayKey: string;
  }): Promise<{ data: Buffer; contentType: string }> {
    let data: Buffer | null;
    try {
      data = await this.storage.get(row.displayKey);
    } catch {
      throw new ApiError("STORAGE_UNAVAILABLE");
    }
    if (!data) {
      this.log.warn("public media file missing in the media storage");
      throw new ApiError("NOT_FOUND");
    }
    if (row.kind === "ANIMATION") {
      // DP-454: animations uploaded before the clean-up existed are cleaned when served (the
      // stored file is left as it is); a cleaned file passes through unchanged.
      try {
        data = cleanGif(data);
      } catch {
        this.log.warn("public animation is not a well-formed GIF; not served");
        throw new ApiError("NOT_FOUND");
      }
      return { data, contentType: "image/gif" };
    }
    return { data, contentType: "image/webp" };
  }
}
