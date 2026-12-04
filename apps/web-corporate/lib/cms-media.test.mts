// DP-016 (ADR-036): this site's files of the CMS media library are streamed from the API with the
// site's key; another site's address, a malformed one and a wrong answer never reach the browser.
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { cmsMediaResponse } from "./cms-media.ts";

const ID = "0b6f0c52-3d1e-4f6a-9b7c-2a1d4e5f6a7b";
const CONFIG = { apiUrl: "http://api.internal:3000", proxyKey: "test-key" };

function api(status: number, type: string, body = "bytes") {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(body, { status, headers: { "content-type": type } });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

describe("cms-media route (CORPORATE)", () => {
  it("streams the site's own WebP with the site key, cacheable for a minute (DP-452: live files only)", async () => {
    const { calls, fetchImpl } = api(200, "image/webp");
    const res = await cmsMediaResponse(
      "CORPORATE",
      { site: "corporate", id: ID, file: "1600x900.webp" },
      CONFIG,
      fetchImpl,
    );
    assert.equal(res.status, 200);
    assert.equal(await res.text(), "bytes");
    assert.equal(res.headers.get("content-type"), "image/webp");
    assert.equal(res.headers.get("cache-control"), "public, max-age=60, must-revalidate");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.url, `${CONFIG.apiUrl}/api/v1/public/cms/media/${ID}/1600x900.webp`);
    assert.equal(new Headers(calls[0]!.init.headers).get("x-dp-proxy-key"), "test-key");
  });

  it("serves a GIF animation as a GIF", async () => {
    const { fetchImpl } = api(200, "image/gif");
    const res = await cmsMediaResponse(
      "CORPORATE",
      { site: "corporate", id: ID, file: "600x400.gif" },
      CONFIG,
      fetchImpl,
    );
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "image/gif");
  });

  it("answers 404 for another site's and malformed addresses without calling the API", async () => {
    const { calls, fetchImpl } = api(200, "image/webp");
    for (const params of [
      { site: "bv", id: ID, file: "1600x900.webp" },
      { site: "corporate", id: "not-a-uuid", file: "1600x900.webp" },
      { site: "corporate", id: ID, file: "1600x900.png" },
      { site: "corporate", id: ID, file: "original" },
      { site: "corporate", id: ID.toUpperCase(), file: "1600x900.webp" },
    ]) {
      const res = await cmsMediaResponse("CORPORATE", params, CONFIG, fetchImpl);
      assert.equal(res.status, 404, JSON.stringify(params));
      assert.equal(res.headers.get("cache-control"), "no-store");
    }
    assert.equal(
      (
        await cmsMediaResponse(
          "CORPORATE",
          { site: "corporate", id: ID, file: "1x1.webp" },
          null,
          fetchImpl,
        )
      ).status,
      404,
    );
    assert.equal(calls.length, 0);
  });

  it("never passes on an unexpected answer of the API", async () => {
    const params = { site: "corporate", id: ID, file: "1600x900.webp" };
    assert.equal(
      (await cmsMediaResponse("CORPORATE", params, CONFIG, api(404, "application/json").fetchImpl))
        .status,
      404,
    );
    assert.equal(
      (await cmsMediaResponse("CORPORATE", params, CONFIG, api(200, "text/html").fetchImpl)).status,
      404,
    );
    assert.equal(
      (await cmsMediaResponse("CORPORATE", params, CONFIG, api(503, "application/json").fetchImpl))
        .status,
      502,
    );
    const failing = (async () => {
      throw new Error("down");
    }) as unknown as typeof fetch;
    const errors = console.error;
    console.error = () => {};
    try {
      assert.equal((await cmsMediaResponse("CORPORATE", params, CONFIG, failing)).status, 502);
    } finally {
      console.error = errors;
    }
  });
});

// DP-452 (ADR-036 D8): files of a signed preview go through the token (drafts' files are not
// public); never cached, never indexed.
describe("cms-media preview route (CORPORATE)", () => {
  const TOKEN = `v1.${ID}.CORPORATE.1765000000000.${"ab".repeat(32)}`;
  const params = { site: "corporate", id: ID, file: "1600x900.webp" };

  it("asks the API's preview route with the token and answers uncached", async () => {
    const { calls, fetchImpl } = api(200, "image/webp");
    const res = await cmsMediaResponse("CORPORATE", params, CONFIG, fetchImpl, TOKEN);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    assert.equal(res.headers.get("x-robots-tag"), "noindex, nofollow, noarchive");
    assert.equal(res.headers.get("referrer-policy"), "no-referrer");
    assert.equal(
      calls[0]!.url,
      `${CONFIG.apiUrl}/api/v1/public/cms/media/preview/${TOKEN}/${ID}/1600x900.webp`,
    );
  });

  it("refuses a token of the other site or of another shape without asking the API", async () => {
    const { calls, fetchImpl } = api(200, "image/webp");
    for (const token of [TOKEN.replace(".CORPORATE.", ".BV."), "../../x", `${TOKEN}/..`]) {
      assert.equal(
        (await cmsMediaResponse("CORPORATE", params, CONFIG, fetchImpl, token)).status,
        404,
      );
    }
    assert.equal(calls.length, 0);
  });

  it("answers 404 when the API refuses the token or the file", async () => {
    const { fetchImpl } = api(404, "application/json");
    assert.equal(
      (await cmsMediaResponse("CORPORATE", params, CONFIG, fetchImpl, TOKEN)).status,
      404,
    );
  });
});
