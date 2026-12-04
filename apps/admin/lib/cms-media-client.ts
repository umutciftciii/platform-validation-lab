/**
 * DP-016 (ADR-036): browser-side calls of the CMS media library through the admin's same-origin
 * proxies (JSON under /api/v1/admin/cms, uploads under /api/cms-media-upload/<siteId>). Returns a
 * value instead of throwing, with a message in the admin UI language (by the API's code and rule).
 */
import {
  CMS_API,
  CmsMediaListResponseSchema,
  CmsMediaResponseSchema,
  CmsMediaItemSchema,
  ErrorBodySchema,
  MEDIA_REPLACES_HEADER,
  UPLOAD_FILENAME_HEADER,
  type CmsMediaFileVariant,
  type CmsMediaItem,
  type CmsMediaListResponse,
  type CmsMediaResponse,
} from "@dream/contracts";
import { browserAdminLocale } from "./i18n/config";
import { createTranslator } from "./i18n/translate";
import type { Translate } from "./i18n/types";

export type MediaResult<T> = { ok: true; data: T } | { ok: false; status: number; message: string };

interface Issue {
  path: string;
  rule: string;
}

const browserT = (): Translate => createTranslator(browserAdminLocale());

/** The admin URL of one file of an item (staff only; never a public address). */
export const mediaFileSrc = (id: string, variant: CmsMediaFileVariant) =>
  `${CMS_API}/media/${id}/files/${variant}`;

/** A refused media call → its message in the UI language. */
export function mediaErrorMessage(
  status: number,
  code: string | null,
  issues: readonly Issue[],
  t: Translate = browserT(),
): string {
  const rule = (r: string) => issues.some((i) => i.rule === r);
  if (rule("duplicate")) return t("content.media.errors.duplicate");
  if (rule("kind_mismatch")) return t("content.media.errors.kindMismatch");
  if (rule("too_small")) return t("content.media.errors.tooSmall");
  if (rule("too_many_pixels")) return t("content.media.errors.tooManyPixels");
  if (rule("corrupt") || rule("empty")) return t("content.media.errors.corrupt");
  if (rule("busy") || code === "RATE_LIMITED") return t("content.media.errors.busy");
  if (rule("in_use")) return t("content.media.errors.inUse");
  if (rule("too_many_items")) return t("content.media.errors.tooMany");
  if (rule("stale")) return t("content.media.errors.stale");
  if (code === "PAYLOAD_TOO_LARGE" || status === 413) return t("content.media.errors.tooLarge");
  if (code === "UNSUPPORTED_MEDIA_TYPE" || status === 415) return t("content.media.errors.type");
  if (code === "FORBIDDEN" || status === 403) return t("content.media.errors.forbidden");
  if (code === "STORAGE_UNAVAILABLE" || status === 503) return t("content.media.errors.storage");
  return t("content.media.errors.generic");
}

async function failure(res: Response): Promise<{ ok: false; status: number; message: string }> {
  const json: unknown = await res.json().catch(() => null);
  const parsed = ErrorBodySchema.safeParse(json);
  const code = parsed.success ? parsed.data.error.code : null;
  const issues = parsed.success
    ? parsed.data.error.details.filter((d): d is Issue => typeof d === "object")
    : [];
  return { ok: false, status: res.status, message: mediaErrorMessage(res.status, code, issues) };
}

const unreachable = () => ({
  ok: false as const,
  status: 0,
  message: browserT()("content.media.errors.generic"),
});

/** What `send` needs of a schema (the contracts' zod schemas have it). */
interface Parser<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

const DELETED: Parser<{ deleted: true }> = {
  safeParse: (v) =>
    v && typeof v === "object" && (v as { deleted?: unknown }).deleted === true
      ? { success: true, data: { deleted: true } }
      : { success: false },
};

const UPLOADED: Parser<CmsMediaItem> = {
  safeParse: (v) => {
    const item = CmsMediaItemSchema.safeParse((v as { item?: unknown } | null)?.item);
    return item.success ? { success: true, data: item.data } : { success: false };
  },
};

async function send<T>(url: string, init: RequestInit, schema: Parser<T>): Promise<MediaResult<T>> {
  let res: Response;
  try {
    res = await fetch(url, { credentials: "same-origin", cache: "no-store", ...init });
  } catch {
    return unreachable();
  }
  if (!res.ok) return failure(res);
  const parsed = schema.safeParse(await res.json().catch(() => null));
  return parsed.success ? { ok: true, data: parsed.data } : unreachable();
}

const JSON_HEADERS = { "Content-Type": "application/json", Accept: "application/json" };

export function listMedia(
  siteId: string,
  kind?: "image" | "animation",
): Promise<MediaResult<CmsMediaListResponse>> {
  const query = kind ? `?kind=${kind}` : "";
  return send(
    `${CMS_API}/sites/${siteId}/media${query}`,
    { headers: { Accept: "application/json" } },
    CmsMediaListResponseSchema,
  );
}

export function getMedia(id: string): Promise<MediaResult<CmsMediaResponse>> {
  return send(
    `${CMS_API}/media/${id}`,
    { headers: { Accept: "application/json" } },
    CmsMediaResponseSchema,
  );
}

export function updateMedia(
  id: string,
  body: { title: string; altText: string | null; version: number },
): Promise<MediaResult<CmsMediaResponse>> {
  return send(
    `${CMS_API}/media/${id}`,
    { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body) },
    CmsMediaResponseSchema,
  );
}

export function deleteMedia(id: string, version: number): Promise<MediaResult<{ deleted: true }>> {
  return send(
    `${CMS_API}/media/${id}/delete`,
    { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ version }) },
    DELETED,
  );
}

/**
 * Uploads one file to the site's library (raw body, streamed by the admin's upload proxy). With
 * `replaces` (DP-456) the file is a new version of that item's family.
 */
export function uploadMedia(
  siteId: string,
  file: File,
  replaces?: string,
): Promise<MediaResult<CmsMediaItem>> {
  return send(
    `/api/cms-media-upload/${siteId}`,
    {
      method: "POST",
      headers: {
        "Content-Type": file.type || "application/octet-stream",
        [UPLOAD_FILENAME_HEADER]: encodeURIComponent(file.name).slice(0, 1024),
        ...(replaces ? { [MEDIA_REPLACES_HEADER]: replaces } : {}),
        Accept: "application/json",
      },
      body: file,
    },
    UPLOADED,
  );
}

/** "1.4 MB" / "820 KB" in the UI language's number format. */
export function formatBytes(bytes: number, locale: string): string {
  const nf = (n: number, digits: number) =>
    new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(n);
  if (bytes >= 1024 * 1024) return `${nf(bytes / (1024 * 1024), 1)} MB`;
  return `${nf(Math.max(1, Math.round(bytes / 1024)), 0)} KB`;
}
