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
 * Public: the served file of an item (the metadata-free WebP, or the GIF of an animation), to the
 * item's own site only (the site comes from the proxy key). The address is random (128-bit id);
 * originals and thumbnails never leave the admin API.
 */
import { Inject, Injectable, Logger } from "@nestjs/common";
import type { IncomingMessage } from "node:http";
import {
  CMS_MEDIA_FILE_VARIANTS,
  CMS_MEDIA_MAX_BYTES,
  CMS_MEDIA_PER_SITE_MAX,
  CmsMediaDeleteRequestSchema,
  CmsMediaListKindSchema,
  CmsMediaUpdateRequestSchema,
  UPLOAD_FILENAME_HEADER,
  cmsMediaRef,
  cmsMediaSrc,
  type CmsMediaFileVariant,
  type CmsMediaItem,
  type CmsMediaKind,
  type CmsMediaListResponse,
  type CmsMediaMimeType,
  type CmsMediaResponse,
  type CmsMediaUsage,
  type CmsMediaUsageState,
} from "@dream/contracts";
import { ApiError, parseBody } from "../iam/http/api-error.js";
import { FaultInjector } from "../iam/http/clock.js";
import type { RequestContext } from "../iam/http/request-context.js";
import { PublicSiteService } from "../iam/public-site.js";
import { StaffAccessService, type StaffAccess } from "../iam/staff/access.js";
import { ImageGateBusy, ImageProcessingGate } from "../media/image-gate.js";
import { MEDIA_STORAGE } from "../media/media.module.js";
import { newCmsMediaKeys, type MediaStorage } from "../media/storage.js";
import { ImageRejected, sanitizeFilename } from "../catalog/image-inspect.js";
import { readLimited } from "../catalog/images.service.js";
import { staleVersion } from "./errors.js";
import { inspectMedia, type InspectedMedia } from "./media-inspect.js";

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

  private static toItem(a: StaffAccess, r: MediaRow, usageCount: number): CmsMediaItem {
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
    const rows = (await db.cmsMedia.findMany({
      where: kind ? { kind } : {},
      select: ROW_SELECT,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    })) as MediaRow[];
    const counts = await CmsMediaService.usageCounts(
      db,
      rows.map((r) => r.id),
    );
    return {
      items: rows.map((r) => CmsMediaService.toItem(a, r, counts.get(r.id) ?? 0)),
      canManage: a.allows(MANAGE, { scope: "site", siteId }),
    };
  }

  async get(ctx: RequestContext, rawId: string): Promise<CmsMediaResponse> {
    const a = await this.access.begin(ctx);
    const { row, db } = await CmsMediaService.itemIn(a, READ, rawId);
    const usage = await CmsMediaService.usageOf(db, row.id);
    return {
      item: CmsMediaService.toItem(a, row, usage.length),
      usage,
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
    if (
      await db.cmsMedia.findFirst({ where: { sha256: inspected.sha256 }, select: { id: true } })
    ) {
      throw new ApiError("CONFLICT_STATE", [{ path: "file", rule: "duplicate" }]);
    }
    const rawName = req.headers[UPLOAD_FILENAME_HEADER];
    const filename = sanitizeFilename(Array.isArray(rawName) ? rawName[0] : rawName);
    const keys = newCmsMediaKeys();
    const animated = inspected.kind === "ANIMATION";
    const displayKey = animated ? keys.original : keys.display;
    const written: string[] = [];
    try {
      await this.storage.put(keys.original, data, inspected.mimeType);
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
            siteId,
            kind: inspected.kind,
            storageKey: keys.original,
            displayKey,
            thumbKey: keys.thumb,
            mimeType: inspected.mimeType,
            byteSize: data.length,
            width: inspected.width,
            height: inspected.height,
            displayWidth: inspected.displayWidth,
            displayHeight: inspected.displayHeight,
            sha256: inspected.sha256,
            originalFilename: filename,
            title: titleFromFilename(filename),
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
          },
        });
        return created;
      });
      return { item: CmsMediaService.toItem(a, row, 0) };
    } catch (e) {
      await this.removeKeys(written);
      if ((e as { code?: unknown }).code === "P2002") {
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
   * item's own address answers (site, size and type), so one file has one public URL.
   */
  async publicFile(
    ctx: RequestContext,
    rawId: string,
    file: string,
  ): Promise<{ data: Buffer; contentType: string }> {
    if (!UUID.test(rawId)) throw new ApiError("NOT_FOUND");
    const site = await this.sites.begin(ctx);
    const segment = site.siteKey === "BV" ? "bv" : "corporate";
    const ref = cmsMediaRef(`/cms-media/${segment}/${rawId.toLowerCase()}/${file}`);
    if (!ref) throw new ApiError("NOT_FOUND");
    const row = await site.db.cmsMedia.findUnique({
      where: { id: ref.id },
      select: { kind: true, displayKey: true, displayWidth: true, displayHeight: true },
    });
    if (
      !row ||
      row.displayWidth !== ref.width ||
      row.displayHeight !== ref.height ||
      (row.kind === "ANIMATION") !== (ref.kind === "animation")
    ) {
      throw new ApiError("NOT_FOUND");
    }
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
    return { data, contentType: row.kind === "ANIMATION" ? "image/gif" : "image/webp" };
  }
}
