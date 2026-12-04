/**
 * DP-016 (ADR-036): upload checks of the CMS media library, before anything is stored.
 *
 *  - JPEG, PNG and WebP are images: the product image pipeline (catalog/image-inspect.ts: magic
 *    bytes, declared type, header dimensions, pixel bombs, a full decode) with the library's size
 *    rules (at least 320×240; a public WebP of at most 2400 px per side, re-encoded without any
 *    metadata) and a WebP thumbnail for the admin.
 *  - GIF is an animation, the only moving format the CMS fields support today (asset kind
 *    `animation`). It is served as uploaded: no video player and no conversion (owner scope of
 *    DP-016). The checks: the magic bytes and the declared type, the logical screen size from the
 *    header before any decoder runs (at most 2000 px per side), the frame count from libvips'
 *    header read (at most 600 frames, and at most 40 million pixels over all frames), and a decode
 *    of the first frame for the admin thumbnail, which refuses a truncated or corrupt file.
 *
 * Nothing from a file is executed or interpreted beyond image decoding.
 */
import { createHash } from "node:crypto";
import sharp from "sharp";
import {
  CMS_MEDIA_ANIMATION_MAX_FRAMES,
  CMS_MEDIA_ANIMATION_MAX_SIDE,
  CMS_MEDIA_DISPLAY_SIDE,
  CMS_MEDIA_MIN_HEIGHT,
  CMS_MEDIA_MIN_WIDTH,
  type CmsMediaKind,
  type CmsMediaMimeType,
} from "@dream/contracts";
import {
  derive,
  detectImageType,
  ImageRejected,
  inspectImage,
  type Variant,
} from "../catalog/image-inspect.js";

/** At most this many pixels over all frames of an animation (memory bound of the header read). */
export const ANIMATION_MAX_TOTAL_PIXELS = 40_000_000;

export interface InspectedMedia {
  kind: CmsMediaKind;
  mimeType: CmsMediaMimeType;
  width: number;
  height: number;
  sha256: string;
  /** The served file: the re-encoded WebP of an image; null for an animation (served as is). */
  display: Variant | null;
  displayWidth: number;
  displayHeight: number;
  thumb: Variant;
}

/** `GIF87a` / `GIF89a`. */
export function isGif(buf: Buffer): boolean {
  if (buf.length < 13) return false;
  const sig = buf.subarray(0, 6).toString("latin1");
  return sig === "GIF87a" || sig === "GIF89a";
}

/** The logical screen size from a GIF header (little-endian, fixed position). */
export function gifHeaderSize(buf: Buffer): { width: number; height: number } {
  return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
}

const declaredType = (declared: string) => declared.split(";")[0]?.trim().toLowerCase() ?? "";

async function inspectGif(buf: Buffer, declared: string): Promise<InspectedMedia> {
  if (declaredType(declared) !== "image/gif") throw new ImageRejected("type_mismatch");
  const header = gifHeaderSize(buf);
  if (header.width > CMS_MEDIA_ANIMATION_MAX_SIDE || header.height > CMS_MEDIA_ANIMATION_MAX_SIDE) {
    throw new ImageRejected("too_many_pixels");
  }
  let width: number;
  let height: number;
  let pages: number;
  try {
    const meta = await sharp(buf, { pages: -1, limitInputPixels: false }).metadata();
    width = meta.width ?? 0;
    height = meta.pageHeight ?? meta.height ?? 0;
    pages = meta.pages ?? 1;
  } catch {
    throw new ImageRejected("corrupt");
  }
  if (!width || !height) throw new ImageRejected("corrupt");
  if (width > CMS_MEDIA_ANIMATION_MAX_SIDE || height > CMS_MEDIA_ANIMATION_MAX_SIDE) {
    throw new ImageRejected("too_many_pixels");
  }
  if (
    pages > CMS_MEDIA_ANIMATION_MAX_FRAMES ||
    width * height * pages > ANIMATION_MAX_TOTAL_PIXELS
  ) {
    throw new ImageRejected("too_many_pixels");
  }
  if (width < CMS_MEDIA_MIN_WIDTH || height < CMS_MEDIA_MIN_HEIGHT) {
    throw new ImageRejected("too_small");
  }
  let thumb: Variant;
  try {
    // The first frame only (derive reads one page).
    thumb = await derive(buf, 480, 78);
  } catch {
    throw new ImageRejected("corrupt");
  }
  return {
    kind: "ANIMATION",
    mimeType: "image/gif",
    width,
    height,
    sha256: createHash("sha256").update(buf).digest("hex"),
    display: null,
    displayWidth: width,
    displayHeight: height,
    thumb,
  };
}

export async function inspectMedia(buf: Buffer, declared: string): Promise<InspectedMedia> {
  if (isGif(buf)) return inspectGif(buf, declared);
  if (!detectImageType(buf)) throw new ImageRejected("unsupported_type");
  const image = await inspectImage(buf, declared, {
    minWidth: CMS_MEDIA_MIN_WIDTH,
    minHeight: CMS_MEDIA_MIN_HEIGHT,
    displaySide: CMS_MEDIA_DISPLAY_SIDE,
  });
  return {
    kind: "IMAGE",
    mimeType: image.mimeType,
    width: image.width,
    height: image.height,
    sha256: image.sha256,
    display: image.display,
    displayWidth: image.display.width,
    displayHeight: image.display.height,
    thumb: image.thumb,
  };
}
