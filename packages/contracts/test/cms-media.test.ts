// DP-016 (ADR-036): library addresses, their use as CMS assets and the admin API shapes.
import { describe, expect, it } from "vitest";
import {
  CMS_RESERVED_SLUGS,
  CmsMediaDeleteRequestSchema,
  CmsMediaListKindSchema,
  CmsMediaUpdateRequestSchema,
  CmsSeoSchema,
  cmsAsset,
  cmsMediaRef,
  cmsMediaRefsIn,
  cmsMediaSrc,
  cmsSiteAsset,
  CmsMediaItemSchema,
  MEDIA_REPLACES_HEADER,
  cmsMediaPreviewSrc,
  cmsMediaRenderRef,
  cmsPreviewMediaRef,
  cmsRenderAsset,
  isCmsLibrarySrc,
  withPreviewMedia,
} from "../src/index.js";

const ID = "0b6f0c52-3d1e-4f6a-9b7c-2a1d4e5f6a7b";
const BV_SRC = `/cms-media/bv/${ID}/1600x900.webp`;
const GIF_SRC = `/cms-media/corporate/${ID}/600x400.gif`;

describe("cmsMediaRef", () => {
  it("reads site, item, size and kind from a library address", () => {
    expect(cmsMediaRef(BV_SRC)).toEqual({
      site: "BV",
      id: ID,
      width: 1600,
      height: 900,
      kind: "image",
      src: BV_SRC,
    });
    expect(cmsMediaRef(GIF_SRC)).toMatchObject({ site: "CORPORATE", kind: "animation" });
  });

  it("refuses anything that is not exactly a library address", () => {
    for (const src of [
      "/media/services-showcase/logistics-desktop.webp",
      `/cms-media/bv/${ID}/1600x900.png`,
      `/cms-media/bv/${ID}/1600x900.webp?x=1`,
      `/cms-media/BV/${ID}/1600x900.webp`,
      `/cms-media/bv/${ID.toUpperCase()}/1600x900.webp`,
      `/cms-media/bv/${ID}/0x900.webp`,
      `/cms-media/bv/${ID}/01600x900.webp`,
      `/cms-media/bv/${ID}/100000x900.webp`,
      `/cms-media/other/${ID}/1600x900.webp`,
      `/cms-media/bv/not-a-uuid/1600x900.webp`,
      `https://example.com/cms-media/bv/${ID}/1600x900.webp`,
      `/cms-media/bv/${ID}/../${ID}/1600x900.webp`,
      `/cms-media/bv/${ID}/1600x900.webp/`,
      "",
    ]) {
      expect(cmsMediaRef(src), src).toBeNull();
    }
  });

  it("builds the address of an item and reads it back", () => {
    const src = cmsMediaSrc({
      site: "CORPORATE",
      id: ID.toUpperCase(),
      kind: "ANIMATION",
      displayWidth: 600,
      displayHeight: 400,
    });
    expect(src).toBe(GIF_SRC);
    expect(
      cmsMediaSrc({ site: "BV", id: ID, kind: "IMAGE", displayWidth: 1600, displayHeight: 900 }),
    ).toBe(BV_SRC);
  });

  it("finds every library address in stored content, each once", () => {
    const content = {
      coverImage: BV_SRC,
      sections: [
        { type: "split", image: BV_SRC, body: `Not an address: see ${BV_SRC} in text` },
        { type: "gallery", items: [{ image: GIF_SRC }, { image: "/media/x.webp" }] },
      ],
    };
    expect(cmsMediaRefsIn(content).map((r) => r.src)).toEqual([BV_SRC, GIF_SRC]);
    expect(cmsMediaRefsIn(null)).toEqual([]);
  });
});

describe("library files as CMS assets", () => {
  it("cmsAsset answers a library address with its site, kind and size", () => {
    expect(cmsAsset(BV_SRC)).toEqual({
      site: "BV",
      src: BV_SRC,
      kind: "image",
      width: 1600,
      height: 900,
    });
    expect(cmsAsset(GIF_SRC)?.kind).toBe("animation");
  });

  it("keeps a site's content to that site's library", () => {
    expect(cmsSiteAsset(BV_SRC, "BV")).toBeDefined();
    expect(cmsSiteAsset(BV_SRC, "CORPORATE")).toBeUndefined();
    expect(cmsSiteAsset(GIF_SRC, "BV")).toBeUndefined();
  });

  it("the registered static files keep working unchanged", () => {
    const stat = cmsAsset("/media/services-showcase/logistics-desktop.webp");
    expect(stat).toMatchObject({ site: "BV", kind: "image" });
  });

  it("accepts a library image as link-preview image, never an animation", () => {
    const seo = { title: null, description: null, noindex: false };
    expect(CmsSeoSchema.parse({ ...seo, ogImage: BV_SRC }).ogImage).toBe(BV_SRC);
    expect(CmsSeoSchema.safeParse({ ...seo, ogImage: GIF_SRC }).success).toBe(false);
  });

  it("reserves the cms-media slug for the library's files", () => {
    expect(CMS_RESERVED_SLUGS).toContain("cms-media");
  });
});

describe("admin API requests", () => {
  it("trims the title, empties the alt text to null and refuses control characters", () => {
    expect(
      CmsMediaUpdateRequestSchema.parse({ title: "  Terminal  ", altText: "", version: 1 }),
    ).toEqual({ title: "Terminal", altText: null, version: 1 });
    expect(
      CmsMediaUpdateRequestSchema.safeParse({ title: "   ", altText: null, version: 1 }).success,
    ).toBe(false);
    expect(
      CmsMediaUpdateRequestSchema.safeParse({ title: "a\u0000b", altText: null, version: 1 })
        .success,
    ).toBe(false);
    expect(
      CmsMediaUpdateRequestSchema.safeParse({ title: "x".repeat(121), version: 1 }).success,
    ).toBe(false);
    expect(
      CmsMediaUpdateRequestSchema.safeParse({ title: "x", version: 1, extra: true }).success,
    ).toBe(false);
  });

  it("deletes by version only; lists by kind", () => {
    expect(CmsMediaDeleteRequestSchema.parse({ version: 3 })).toEqual({ version: 3 });
    expect(CmsMediaDeleteRequestSchema.safeParse({ version: 0 }).success).toBe(false);
    expect(CmsMediaListKindSchema.parse(undefined)).toBeUndefined();
    expect(CmsMediaListKindSchema.parse("animation")).toBe("animation");
    expect(CmsMediaListKindSchema.safeParse("video").success).toBe(false);
  });
});

// DP-452 (ADR-036 D8): library files inside a signed preview — rendering only, never stored.
describe("preview addresses of library files", () => {
  const TOKEN = `v1.${ID}.BV.1765000000000.${"ab".repeat(32)}`;

  it("rewrites exact library addresses into the preview form, nothing else", () => {
    expect(cmsMediaPreviewSrc(TOKEN, BV_SRC)).toBe(`/preview/${TOKEN}${BV_SRC}`);
    expect(cmsMediaPreviewSrc(TOKEN, "/media/x.webp")).toBe("/media/x.webp");
    expect(cmsMediaPreviewSrc("../../etc", BV_SRC)).toBe(BV_SRC);
    const view = {
      title: `See ${BV_SRC}`,
      hero: { image: BV_SRC, list: [GIF_SRC, "/media/y.webp"] },
      when: new Date(0),
      n: 3,
    };
    const out = withPreviewMedia(view, TOKEN);
    expect(out).toEqual({
      title: `See ${BV_SRC}`,
      hero: {
        image: `/preview/${TOKEN}${BV_SRC}`,
        list: [`/preview/${TOKEN}${GIF_SRC}`, "/media/y.webp"],
      },
      when: view.when,
      n: 3,
    });
    expect(view.hero.image).toBe(BV_SRC);
  });

  it("reads the size and kind of a preview-form address for rendering only", () => {
    const src = `/preview/${TOKEN}${BV_SRC}`;
    expect(cmsPreviewMediaRef(src)).toEqual({
      token: TOKEN,
      ref: { site: "BV", id: ID, width: 1600, height: 900, kind: "image", src },
    });
    expect(cmsRenderAsset(src)).toEqual({
      site: "BV",
      src,
      kind: "image",
      width: 1600,
      height: 900,
    });
    expect(cmsMediaRenderRef(BV_SRC)?.src).toBe(BV_SRC);
    expect(isCmsLibrarySrc(src)).toBe(true);
    expect(isCmsLibrarySrc(BV_SRC)).toBe(true);
    expect(isCmsLibrarySrc("/media/x.webp")).toBe(false);
    expect(isCmsLibrarySrc(null)).toBe(false);
    // Never valid content: stored content keeps the public address only.
    expect(cmsAsset(src)).toBeUndefined();
    expect(cmsSiteAsset(src, "BV")).toBeUndefined();
    expect(cmsMediaRef(src)).toBeNull();
    expect(cmsPreviewMediaRef(`/preview/not-a-token${BV_SRC}`)).toBeNull();
  });

  it("describes versions and public state of items (DP-456, DP-452)", () => {
    expect(MEDIA_REPLACES_HEADER).toBe("x-dp-media-replaces");
    const base = {
      id: ID,
      siteId: ID,
      site: "BV",
      kind: "IMAGE",
      mimeType: "image/jpeg",
      byteSize: 10,
      width: 1600,
      height: 900,
      displayWidth: 1600,
      displayHeight: 900,
      src: BV_SRC,
      sha256: "a".repeat(64),
      originalFilename: "a.jpg",
      title: "A",
      altText: null,
      usageCount: 0,
      version: 1,
      createdAt: "2026-12-04T10:00:00.000Z",
      updatedAt: "2026-12-04T10:00:00.000Z",
      createdBy: { id: ID, name: "Editor" },
    };
    expect(CmsMediaItemSchema.safeParse(base).success).toBe(false);
    expect(
      CmsMediaItemSchema.safeParse({
        ...base,
        familyId: ID,
        fileVersion: 1,
        latestId: ID,
        latestVersion: 1,
        live: false,
      }).success,
    ).toBe(true);
  });
});
