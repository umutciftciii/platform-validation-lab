/**
 * DP-016 (ADR-036): upload checks of the CMS media library, before anything is stored.
 *
 *  - JPEG, PNG and WebP are images: the product image pipeline (catalog/image-inspect.ts: magic
 *    bytes, declared type, header dimensions, pixel bombs, a full decode) with the library's size
 *    rules (at least 320×240; a public WebP of at most 2400 px per side, re-encoded without any
 *    metadata) and a WebP thumbnail for the admin.
 *  - GIF is an animation, the only moving format the CMS fields support today (asset kind
 *    `animation`). No video player and no conversion (owner scope of DP-016): the frames are kept
 *    byte for byte. DP-454: the file is rewritten without its metadata blocks (`cleanGif`:
 *    comments, XMP, ICC and other application extensions, plain-text blocks and anything after
 *    the trailer go; the loop extension and every frame with its timing stay). The checks: the magic bytes and the declared type, the logical screen size from the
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
  /** The served file: the re-encoded WebP of an image; null for an animation (`stored` is). */
  display: Variant | null;
  /** DP-454: the bytes to store instead of the upload (an animation without its metadata). */
  stored?: Buffer;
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

/**
 * DP-454: a GIF without its metadata, frames untouched. Walks the block structure (GIF87a/89a):
 * keeps the header, the logical screen descriptor and global colour table, every image (its
 * descriptor, local colour table and LZW data, byte for byte), every graphic control extension
 * (frame delay, disposal, transparency) and the looping application extension (NETSCAPE2.0 or
 * ANIMEXTS1.0); drops comment, plain-text and every other application extension (XMP, ICC, …)
 * and anything after the trailer. Idempotent. Throws `ImageRejected("corrupt")` on a truncated
 * or malformed file, or one without an image; at most `maxFrames` images.
 */
export function cleanGif(buf: Buffer, maxFrames: number = CMS_MEDIA_ANIMATION_MAX_FRAMES): Buffer {
  const corrupt = () => new ImageRejected("corrupt");
  if (!isGif(buf)) throw corrupt();
  const out: Buffer[] = [];
  let pos = 13;
  const need = (n: number) => {
    if (pos + n > buf.length) throw corrupt();
  };
  const tableBytes = (packed: number) =>
    (packed & 0x80) !== 0 ? 3 * (1 << ((packed & 7) + 1)) : 0;
  /** The end of the data sub-blocks starting at `pos` (after their 0 terminator). */
  const subBlocksEnd = (start: number): number => {
    let p = start;
    for (;;) {
      if (p >= buf.length) throw corrupt();
      const n = buf[p] as number;
      p += 1 + n;
      if (n === 0) return p;
    }
  };
  const gct = tableBytes(buf[10] as number);
  need(gct);
  out.push(buf.subarray(0, 13 + gct));
  pos = 13 + gct;
  let frames = 0;
  for (;;) {
    need(1);
    const marker = buf[pos] as number;
    if (marker === 0x3b) {
      out.push(buf.subarray(pos, pos + 1));
      break;
    }
    if (marker === 0x2c) {
      need(10);
      const lct = tableBytes(buf[pos + 9] as number);
      need(10 + lct + 1);
      const minCode = buf[pos + 10 + lct] as number;
      if (minCode < 1 || minCode > 11) throw corrupt();
      const end = subBlocksEnd(pos + 10 + lct + 1);
      if (end > buf.length) throw corrupt();
      out.push(buf.subarray(pos, end));
      pos = end;
      frames++;
      if (frames > maxFrames) throw new ImageRejected("too_many_pixels");
      continue;
    }
    if (marker !== 0x21) throw corrupt();
    need(2);
    const label = buf[pos + 1] as number;
    const end = subBlocksEnd(pos + 2);
    if (end > buf.length) throw corrupt();
    let keep = false;
    if (label === 0xf9) {
      // Graphic control: one 4-byte block, then the terminator.
      if (buf[pos + 2] !== 4 || end !== pos + 2 + 1 + 4 + 1) throw corrupt();
      keep = true;
    } else if (label === 0xff && buf[pos + 2] === 11) {
      const app = buf.subarray(pos + 3, pos + 14).toString("latin1");
      keep = app === "NETSCAPE2.0" || app === "ANIMEXTS1.0";
    }
    if (keep) out.push(buf.subarray(pos, end));
    pos = end;
  }
  if (frames === 0) throw corrupt();
  return Buffer.concat(out);
}

const declaredType = (declared: string) => declared.split(";")[0]?.trim().toLowerCase() ?? "";

async function inspectGif(upload: Buffer, declared: string): Promise<InspectedMedia> {
  if (declaredType(declared) !== "image/gif") throw new ImageRejected("type_mismatch");
  const header = gifHeaderSize(upload);
  if (header.width > CMS_MEDIA_ANIMATION_MAX_SIDE || header.height > CMS_MEDIA_ANIMATION_MAX_SIDE) {
    throw new ImageRejected("too_many_pixels");
  }
  // DP-454: every later check (and the stored file, and its hash) is the cleaned GIF.
  const buf = cleanGif(upload);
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
    stored: buf,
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
