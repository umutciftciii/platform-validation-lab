// DP-016 (ADR-036): upload checks of the CMS media library — images through the product pipeline
// with the library's sizes, GIF animations served as uploaded within their limits; and the
// service's small helpers (title from the file name, usage states).
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { ImageRejected } from "../../../src/catalog/image-inspect.js";
import {
  ANIMATION_MAX_TOTAL_PIXELS,
  gifHeaderSize,
  inspectMedia,
  isGif,
} from "../../../src/cms/media-inspect.js";
import { titleFromFilename, usageStates } from "../../../src/cms/media.service.js";

function image(w: number, h: number, format: "jpeg" | "png" | "webp"): Promise<Buffer> {
  const img = sharp({
    create: { width: w, height: h, channels: 3, background: { r: 11, g: 93, b: 107 } },
  });
  return (format === "jpeg" ? img.jpeg() : format === "png" ? img.png() : img.webp()).toBuffer();
}

/** An animated GIF of `frames` frames of w×h. */
async function gif(w: number, h: number, frames: number): Promise<Buffer> {
  const pages = await Promise.all(
    Array.from({ length: frames }, (_, i) =>
      sharp({
        create: { width: w, height: h, channels: 3, background: { r: 20 * i, g: 120, b: 40 } },
      })
        .png()
        .toBuffer(),
    ),
  );
  return sharp(pages, { join: { animated: true } })
    .gif()
    .toBuffer();
}

async function rejected(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ImageRejected) return e.reason;
    throw e;
  }
  throw new Error("expected a refusal");
}

describe("images", () => {
  it("re-encodes a JPEG as a WebP of at most 2400 px per side, with a thumbnail", async () => {
    const out = await inspectMedia(await image(3000, 1500, "jpeg"), "image/jpeg");
    expect(out).toMatchObject({
      kind: "IMAGE",
      mimeType: "image/jpeg",
      width: 3000,
      height: 1500,
      displayWidth: 2400,
      displayHeight: 1200,
    });
    expect(out.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect((await sharp(out.display!.data).metadata()).format).toBe("webp");
    expect((await sharp(out.thumb.data).metadata()).width).toBe(480);
  });

  it("never scales a smaller image up", async () => {
    const out = await inspectMedia(await image(800, 600, "png"), "image/png");
    expect([out.displayWidth, out.displayHeight]).toEqual([800, 600]);
  });

  it("refuses images under 320 × 240 px", async () => {
    expect(await rejected(inspectMedia(await image(319, 600, "webp"), "image/webp"))).toBe(
      "too_small",
    );
    expect(await rejected(inspectMedia(await image(600, 239, "webp"), "image/webp"))).toBe(
      "too_small",
    );
  });

  it("refuses a declared type that the bytes do not have, and other formats", async () => {
    expect(await rejected(inspectMedia(await image(800, 600, "png"), "image/jpeg"))).toBe(
      "type_mismatch",
    );
    expect(await rejected(inspectMedia(Buffer.from("<svg></svg>"), "image/svg+xml"))).toBe(
      "unsupported_type",
    );
  });
});

describe("GIF animations", () => {
  it("recognises GIF headers and reads the logical screen size", () => {
    const head = Buffer.from("GIF89a\x40\x01\xf0\x00\x00\x00\x00", "latin1");
    expect(isGif(head)).toBe(true);
    expect(gifHeaderSize(head)).toEqual({ width: 320, height: 240 });
    expect(isGif(Buffer.from("GIF90a........", "latin1"))).toBe(false);
    expect(isGif(Buffer.from("GIF89a", "latin1"))).toBe(false);
  });

  it("keeps an animation as uploaded (no display file), with a first-frame thumbnail", async () => {
    const out = await inspectMedia(await gif(400, 300, 3), "image/gif");
    expect(out).toMatchObject({
      kind: "ANIMATION",
      mimeType: "image/gif",
      width: 400,
      height: 300,
      display: null,
      displayWidth: 400,
      displayHeight: 300,
    });
    const thumb = await sharp(out.thumb.data).metadata();
    expect(thumb.format).toBe("webp");
    expect(thumb.pages ?? 1).toBe(1);
  });

  it("refuses a GIF declared as another type, a small one and a corrupt one", async () => {
    const ok = await gif(400, 300, 2);
    expect(await rejected(inspectMedia(ok, "image/png"))).toBe("type_mismatch");
    expect(await rejected(inspectMedia(await gif(300, 300, 2), "image/gif"))).toBe("too_small");
    expect(await rejected(inspectMedia(ok.subarray(0, 40), "image/gif"))).toBe("corrupt");
  });

  it("refuses a logical screen over 2000 px before decoding anything", async () => {
    const big = Buffer.from(await gif(400, 300, 2));
    big.writeUInt16LE(2001, 6);
    expect(await rejected(inspectMedia(big, "image/gif"))).toBe("too_many_pixels");
  });

  it("bounds the pixels over all frames", () => {
    expect(ANIMATION_MAX_TOTAL_PIXELS).toBe(40_000_000);
  });
});

describe("service helpers", () => {
  it("titles an item after its file name, without the extension", () => {
    expect(titleFromFilename("Tank terminal.jpg")).toBe("Tank terminal");
    expect(titleFromFilename("archive.tar.gz")).toBe("archive.tar");
    expect(titleFromFilename(".png")).toBe("Untitled");
    expect(titleFromFilename("x".repeat(200) + ".png")).toHaveLength(120);
  });

  it("names where a page uses an item: draft, live revision, older revisions", () => {
    const live = "rev-live";
    expect(usageStates([{ revisionId: null }], null)).toEqual(["DRAFT"]);
    expect(
      usageStates([{ revisionId: "rev-old" }, { revisionId: live }, { revisionId: null }], live),
    ).toEqual(["DRAFT", "LIVE", "HISTORY"]);
    expect(usageStates([{ revisionId: "rev-old" }], live)).toEqual(["HISTORY"]);
    expect(usageStates([], live)).toEqual([]);
  });
});
