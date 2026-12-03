// COOKIE-1 (ADR-035 D6): the BV cookie settings store — read at request time (never a build-time
// value after a deploy), kept a few seconds, fail closed and never stale.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  COOKIE_SETTINGS_SEEDS,
  publicCookieSettings,
  type PublicCookieSettings,
} from "@dream/contracts";

import {
  FAILURE_TTL_MS,
  SETTINGS_TTL_MS,
  createCookieSettingsStore,
  type CookieSettingsAnswer,
} from "./cookie-settings-store.ts";

const ok = (settings: unknown): CookieSettingsAnswer => ({
  status: 200,
  json: async () => ({ settings }),
});
const status = (code: number): CookieSettingsAnswer => ({ status: code, json: async () => ({}) });

function published(locale: string, revision = "1-0"): PublicCookieSettings {
  return { ...structuredClone(SETTINGS), locale, revision };
}
// One valid wire answer: the API's public shape of the BV seed.
const SETTINGS = publicCookieSettings("en", COOKIE_SETTINGS_SEEDS["bv.site-cookies"].content, null);

function harness(answers: Array<CookieSettingsAnswer | Error | null>) {
  let t = 1_000_000;
  const reads: string[] = [];
  const store = createCookieSettingsStore(
    async (locale) => {
      reads.push(locale);
      const a = answers.shift();
      if (a instanceof Error) throw a;
      return a ?? null;
    },
    { now: () => t, log: () => {} },
  );
  return { store, reads, advance: (ms: number) => (t += ms) };
}

describe("cookie settings store", () => {
  it("the first request reads the API: published settings are there at once", async () => {
    const h = harness([ok(published("en"))]);
    assert.equal((await h.store.get("en"))?.locale, "en");
    assert.deepEqual(h.reads, ["en"]);
  });

  it("keeps a read for SETTINGS_TTL_MS only, then shows the new publication", async () => {
    const h = harness([ok(published("en", "1-0")), ok(published("en", "2-a"))]);
    assert.equal((await h.store.get("en"))?.revision, "1-0");
    h.advance(SETTINGS_TTL_MS - 1);
    assert.equal((await h.store.get("en"))?.revision, "1-0");
    h.advance(1);
    assert.equal((await h.store.get("en"))?.revision, "2-a");
    assert.equal(h.reads.length, 2);
    assert.ok(SETTINGS_TTL_MS <= 5_000);
  });

  it("concurrent requests of one language share one read; languages are kept apart", async () => {
    const h = harness([ok(published("en")), ok(null)]);
    const [a, b, nl] = await Promise.all([h.store.get("en"), h.store.get("en"), h.store.get("nl")]);
    assert.equal(a?.locale, "en");
    assert.equal(b?.locale, "en");
    assert.equal(nl, null);
    assert.deepEqual(h.reads.sort(), ["en", "nl"]);
  });

  it("fails closed and never serves the last good answer when the API is down", async () => {
    const h = harness([
      ok(published("en")),
      new Error("ECONNREFUSED"),
      status(503),
      ok({ bad: true }),
      ok(published("en", "3-a")),
    ]);
    assert.ok(await h.store.get("en"));
    h.advance(SETTINGS_TTL_MS);
    assert.equal(await h.store.get("en"), null, "network error: no settings, not the old ones");
    h.advance(FAILURE_TTL_MS - 1);
    assert.equal(await h.store.get("en"), null, "failure remembered: no new read");
    assert.equal(h.reads.length, 2);
    h.advance(1);
    assert.equal(await h.store.get("en"), null, "5xx: no settings");
    h.advance(FAILURE_TTL_MS);
    assert.equal(await h.store.get("en"), null, "off-contract: no settings");
    h.advance(FAILURE_TTL_MS);
    assert.equal((await h.store.get("en"))?.revision, "3-a", "recovers after the failure window");
  });

  it("404 (language not public), unpublished and no API configured are no settings", async () => {
    const h = harness([status(404), ok(null), null]);
    assert.equal(await h.store.get("xx"), null);
    assert.equal(await h.store.get("nl"), null);
    assert.equal(await h.store.get("en"), null);
  });
});

describe("lib/cookie-settings.ts (source)", () => {
  const src = readFileSync(new URL("./cookie-settings.ts", import.meta.url), "utf8");
  it("has no build-time cache: no `use cache`, no cacheLife (proxy-safe)", () => {
    assert.ok(!/["']use cache/.test(src));
    assert.ok(!src.includes("cacheLife"));
    assert.ok(!src.includes("next/cache"));
  });
  it("reads with no-store through the one store, for proxy, pages and footer", () => {
    assert.match(src, /cache: "no-store"/);
    assert.equal(src.split("createCookieSettingsStore(").length - 1, 1);
    assert.match(src, /return store\.get\(locale\)/);
  });
});
