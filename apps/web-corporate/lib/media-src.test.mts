// DP-452 (ADR-036 D8): CMS library files (public or preview form) skip the image optimiser.
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { isLibraryMediaSrc } from "./media-src.ts";

const ID = "0b6f0c52-3d1e-4f6a-9b7c-2a1d4e5f6a7b";

describe("isLibraryMediaSrc", () => {
  it("recognises library files at their public and preview addresses", () => {
    assert.equal(isLibraryMediaSrc(`/cms-media/bv/${ID}/1600x900.webp`), true);
    assert.equal(isLibraryMediaSrc(`/cms-media/corporate/${ID}/600x400.gif`), true);
    assert.equal(isLibraryMediaSrc(`/preview/v1.token/cms-media/bv/${ID}/1600x900.webp`), true);
  });

  it("leaves static and product files to the optimiser", () => {
    for (const src of [
      "/media/hero.webp",
      "/product-images/x/display",
      "/preview/catalog/t/images/x/thumb",
      "",
      null,
      undefined,
    ]) {
      assert.equal(isLibraryMediaSrc(src), false, String(src));
    }
  });
});
