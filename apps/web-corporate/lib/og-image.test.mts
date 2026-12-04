// DP-457: the link-preview image of a corporate page reaches Open Graph and the Twitter card as an
// absolute URL, only when it is an image of this site; otherwise the site default (none today).
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import { corporateOgImage, ogImages } from "./og-image.ts";

const ORIGIN = "https://dreampetroleum.com";
const ID = "0b6f0c52-3d1e-4f6a-9b7c-2a1d4e5f6a7b";
const LIBRARY = `/cms-media/corporate/${ID}/1600x900.webp`;
const STATIC = "/media/visual-pack-v1/hero-logistics-supply.webp";

describe("corporateOgImage", () => {
  it("takes a media library WebP of this site with its size", () => {
    assert.deepEqual(corporateOgImage(LIBRARY), { url: LIBRARY, width: 1600, height: 900 });
  });

  it("takes a registered static image of this site with its size", () => {
    assert.deepEqual(corporateOgImage(STATIC), { url: STATIC, width: 1672, height: 941 });
  });

  it("ignores another site's files, animations, unknown addresses and other URLs", () => {
    for (const src of [
      `/cms-media/bv/${ID}/1600x900.webp`,
      "/media/company/team-1.jpg",
      `/cms-media/corporate/${ID}/600x400.gif`,
      `/cms-media/corporate/${ID}/original`,
      `/cms-media/corporate/${ID.toUpperCase()}/1600x900.webp`,
      "/media/visual-pack-v1/not-registered.webp",
      "https://evil.example/a.png",
      "javascript:alert(1)",
      "",
      null,
      undefined,
    ]) {
      assert.equal(corporateOgImage(src), null, String(src));
    }
  });
});

describe("ogImages", () => {
  it("makes the page image absolute on the public origin", () => {
    assert.deepEqual(ogImages(LIBRARY, null, ORIGIN), [
      { url: `${ORIGIN}${LIBRARY}`, width: 1600, height: 900 },
    ]);
    assert.deepEqual(ogImages(STATIC, "/media/default.webp", `${ORIGIN}/`), [
      { url: `${ORIGIN}${STATIC}`, width: 1672, height: 941 },
    ]);
  });

  it("keeps the site default without a usable page image (unchanged behaviour)", () => {
    assert.equal(ogImages(null, null, ORIGIN), null);
    assert.deepEqual(ogImages(null, "/media/default.webp", ORIGIN), [
      { url: `${ORIGIN}/media/default.webp` },
    ]);
    assert.deepEqual(ogImages(`/cms-media/bv/${ID}/1600x900.webp`, "/media/default.webp", ORIGIN), [
      { url: `${ORIGIN}/media/default.webp` },
    ]);
    assert.deepEqual(ogImages("https://evil.example/a.png", "https://cdn.example/d.png", ORIGIN), [
      { url: "https://cdn.example/d.png" },
    ]);
  });

  it("has no image without a public origin", () => {
    assert.equal(ogImages(LIBRARY, "/media/default.webp", null), null);
    assert.equal(ogImages(LIBRARY, null, ""), null);
  });
});
