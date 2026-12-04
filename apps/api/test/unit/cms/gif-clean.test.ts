// DP-454 (ADR-036 D2): GIF animations without metadata — comment, XMP/ICC and other application
// extensions, plain-text blocks and bytes after the trailer are removed; every frame (its
// descriptor, colour table and LZW data), its timing and the loop extension are kept byte for
// byte. Malformed and over-long files are refused.
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { ImageRejected } from "../../../src/catalog/image-inspect.js";
import { cleanGif, inspectMedia } from "../../../src/cms/media-inspect.js";

async function gif(w: number, h: number, frames: number): Promise<Buffer> {
  const pages = await Promise.all(
    Array.from({ length: frames }, (_, i) =>
      sharp({
        create: { width: w, height: h, channels: 3, background: { r: 25 * i, g: 120, b: 40 } },
      })
        .png()
        .toBuffer(),
    ),
  );
  return sharp(pages, { join: { animated: true } })
    .gif({ delay: Array.from({ length: frames }, (_, i) => 50 + 10 * i), loop: 2 })
    .toBuffer();
}

const ext = (label: number, ...blocks: Buffer[]) =>
  Buffer.concat([
    Buffer.from([0x21, label]),
    ...blocks.map((b) => Buffer.concat([Buffer.from([b.length]), b])),
    Buffer.from([0]),
  ]);
const COMMENT = ext(0xfe, Buffer.from("Made by secret-tool on laptop-of-someone"));
const XMP = ext(
  0xff,
  Buffer.from("XMP DataXMP"),
  Buffer.from('<x:xmpmeta>exif:GPSLatitude="52.1"</x:xmpmeta>'),
);
const ICC = ext(0xff, Buffer.from("ICCRGBG1012"), Buffer.alloc(40, 7));
/** A plain text extension: a 12-byte header block, then text. */
const PLAIN_TEXT = ext(0x01, Buffer.alloc(12, 1), Buffer.from("hidden words"));

/** Inserts `blocks` after the global colour table and before every image descriptor. */
function dirty(g: Buffer): Buffer {
  const packed = g[10]!;
  const at = 13 + ((packed & 0x80) !== 0 ? 3 * (1 << ((packed & 7) + 1)) : 0);
  return Buffer.concat([
    g.subarray(0, at),
    COMMENT,
    XMP,
    ICC,
    PLAIN_TEXT,
    g.subarray(at),
    Buffer.from("trailing bytes after the trailer"),
  ]);
}

function reason(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    if (e instanceof ImageRejected) return e.reason;
    throw e;
  }
  return "accepted";
}

describe("cleanGif", () => {
  it("removes metadata blocks and keeps frames, delays and the loop count", async () => {
    const plain = await gif(400, 300, 4);
    const cleaned = cleanGif(dirty(plain));
    for (const marker of [
      "secret-tool",
      "XMP DataXMP",
      "GPSLatitude",
      "ICCRGBG1",
      "hidden words",
      "trailing",
    ]) {
      expect(cleaned.includes(Buffer.from(marker)), marker).toBe(false);
    }
    const [a, b] = await Promise.all([
      sharp(plain, { pages: -1 }).metadata(),
      sharp(cleaned, { pages: -1 }).metadata(),
    ]);
    expect([b.pages, b.delay, b.loop, b.width, b.pageHeight]).toEqual([
      a.pages,
      a.delay,
      a.loop,
      a.width,
      a.pageHeight,
    ]);
    expect(b.delay).toEqual([50, 60, 70, 80]);
    const [pa, pb] = await Promise.all([
      sharp(plain, { pages: -1 }).raw().toBuffer(),
      sharp(cleaned, { pages: -1 }).raw().toBuffer(),
    ]);
    expect(pb.equals(pa)).toBe(true);
    // The loop extension stays.
    expect(cleaned.includes(Buffer.from("NETSCAPE2.0"))).toBe(
      plain.includes(Buffer.from("NETSCAPE2.0")),
    );
  });

  it("is idempotent and keeps a clean file byte for byte", async () => {
    const plain = cleanGif(await gif(400, 300, 3));
    expect(cleanGif(plain).equals(plain)).toBe(true);
    expect(cleanGif(dirty(plain)).equals(plain)).toBe(true);
  });

  it("refuses truncated, malformed and frameless files", async () => {
    const g = await gif(400, 300, 2);
    expect(reason(() => cleanGif(g.subarray(0, g.length - 30)))).toBe("corrupt");
    expect(reason(() => cleanGif(g.subarray(0, 13)))).toBe("corrupt");
    expect(reason(() => cleanGif(Buffer.from("not a gif at all, just text")))).toBe("corrupt");
    // An unknown block marker after the screen descriptor (no global colour table).
    const junk = Buffer.concat([g.subarray(0, 13), Buffer.from([0x99, 0x3b])]);
    junk[10] = 0;
    expect(reason(() => cleanGif(junk))).toBe("corrupt");
    // Header, screen descriptor and trailer only.
    const empty = Buffer.concat([g.subarray(0, 13), Buffer.from([0x3b])]);
    empty[10] = 0; // no global colour table
    expect(reason(() => cleanGif(empty))).toBe("corrupt");
  });

  it("refuses more frames than the limit", async () => {
    expect(reason(() => cleanGif(Buffer.alloc(0)))).toBe("corrupt");
    const g = await gif(320, 240, 4);
    expect(reason(() => cleanGif(g, 3))).toBe("too_many_pixels");
    expect(reason(() => cleanGif(g, 4))).toBe("accepted");
  });

  it("stores the cleaned GIF from an upload (its hash and size), images unchanged", async () => {
    const plain = await gif(400, 300, 3);
    const out = await inspectMedia(dirty(plain), "image/gif");
    expect(out.stored?.equals(cleanGif(plain))).toBe(true);
    expect(out.sha256).toBe((await inspectMedia(plain, "image/gif")).sha256);
    const jpeg = await sharp({
      create: { width: 800, height: 600, channels: 3, background: { r: 1, g: 2, b: 3 } },
    })
      .jpeg()
      .toBuffer();
    expect((await inspectMedia(jpeg, "image/jpeg")).stored).toBeUndefined();
  });
});
