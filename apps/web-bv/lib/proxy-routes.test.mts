// DP-220 + ML-3 (DP-236): the proxy's address forms and its decision. The lead form of a
// lead-gated document is one of the site's own addresses (inside a language since ML-3), only for a
// document the product lists as requestable. Every page address carries its language; `/` and
// unprefixed addresses answer one 301 to `/en`; a language that is not public is a 404.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { SEED_LEGAL_TEXTS, legalTextRegistryFrom } from "@dream/contracts";

import {
  TECHNICAL_PREFIXES,
  classifyPath,
  decide,
  decideRequest,
  documentRequestStatus,
  privacyLocalesOf,
  type DocumentsRead,
  type ProxyDeps,
  type ResolveAnswer,
} from "./proxy-routes.ts";
import type { RouteLocale } from "./locale-routing.ts";

const DOC = "01a1eb64-aeb0-7112-93ac-1a6ee105cdc7";
const OTHER = "0190f2a1-0000-7000-8000-000000000000";

describe("classifyPath", () => {
  it("recognises the document request form inside a language", () => {
    assert.deepEqual(classifyPath(`/en/products/iccsyn-10-ctl-technology/documents/${DOC}`), {
      kind: "document-request",
      locale: "en",
      slug: "iccsyn-10-ctl-technology",
      id: DOC,
    });
    // Without a prefix it is the same address in English (one 301).
    assert.deepEqual(classifyPath(`/products/iccsyn-10-ctl-technology/documents/${DOC}`), {
      kind: "unprefixed",
      rest: `/products/iccsyn-10-ctl-technology/documents/${DOC}`,
    });
  });

  it("answers a malformed document request address with a 404, never an old-site lookup", () => {
    for (const p of [
      `/products/iccsyn-10-ctl-technology/documents/not-an-id`,
      `/products/iccsyn-10-ctl-technology/documents/${DOC.toUpperCase()}`,
      `/products/iccsyn-10-ctl-technology/documents/${DOC}x`,
      `/products/ICCSYN-10/documents/${DOC}`,
      `/products/bad--slug/documents/${DOC}`,
      `/products/${"a".repeat(121)}/documents/${DOC}`,
      `/products/iccsyn-10-ctl-technology/documents/`,
    ]) {
      assert.equal(classifyPath(p).kind, "not-found", p);
      assert.equal(classifyPath(`/en${p}`).kind, "not-found", `/en${p}`);
    }
  });

  it("does not open other /products sub-paths", () => {
    for (const p of [
      `/products/iccsyn-10-ctl-technology/documents`,
      `/products/iccsyn-10-ctl-technology/specs`,
      `/products/iccsyn-10-ctl-technology/files/${DOC}`,
      `/products/iccsyn-10-ctl-technology/documents/${DOC}/download`,
      `/products/a/b`,
    ]) {
      for (const q of [p, `/en${p}`]) {
        const route = classifyPath(q);
        assert.ok(route.kind === "legacy" || route.kind === "not-found", `${q}: ${route.kind}`);
      }
    }
  });

  it("knows the address forms of ML-3", () => {
    const cases: [string, string][] = [
      ["/", "root"],
      ["/en", "home"],
      ["/nl", "home"],
      ["/en/about-us", "content"],
      ["/nl/over-ons", "content"],
      ["/en/news/some-article", "content"],
      ["/en/products/iccsyn-10-ctl-technology", "content"],
      ["/en/products", "list"],
      ["/en/news", "list"],
      ["/nl/products", "list"],
      ["/en/privacy", "privacy"],
      ["/en/cookies", "cookies"],
      ["/nl/cookies", "cookies"],
      // the site's own forms without a prefix: one 301 to /en
      ["/about-us", "unprefixed"],
      ["/news", "unprefixed"],
      ["/news/some-article", "unprefixed"],
      ["/products", "unprefixed"],
      ["/products/iccsyn-10-ctl-technology", "unprefixed"],
      ["/privacy", "unprefixed"],
      ["/cookies", "unprefixed"],
      // DP-039: the member area (app pages, never a CMS slug)
      ["/en/account", "account"],
      ["/nl/account/sign-in", "account"],
      ["/en/account/register", "account"],
      ["/en/account/verify", "account"],
      ["/en/account/forgot", "account"],
      ["/en/account/reset", "account"],
      ["/en/account/other", "not-found"],
      ["/en/account/sign-in/x", "not-found"],
      ["/account", "unprefixed"],
      ["/account/sign-in", "unprefixed"],
      // root files and internals
      ["/favicon.ico", "next"],
      ["/robots.txt", "next"],
      ["/sitemap.xml", "next"],
      ["/media/x.webp", "next"],
      ["/product-documents/x", "next"],
      ["/api/health", "next"],
      // old-site addresses (DP-212): redirect only
      ["/index.html", "legacy"],
      ["/en/products/base-oil/extra", "legacy"],
      ["/en/blog_detail/x/1", "legacy"],
      ["/en/contact-us.html", "legacy"],
      ["/tr", "legacy"],
      ["/tr/hakkimizda", "legacy"],
      ["/tr/products/x", "legacy"],
      ["/EN/About-Us", "legacy"],
      ["/About-Us", "legacy"],
      ["/news/a/b", "legacy"],
      // two-letter segments are languages, never slugs
      ["/en/tr", "legacy"],
      ["/de", "legacy"],
      ["/a/b/c/d/e/f/g", "not-found"],
      ["/x%2e%2e/y", "not-found"],
    ];
    for (const [p, kind] of cases) assert.equal(classifyPath(p).kind, kind, p);
  });

  it("keeps the language of the request for its 404 frame", () => {
    assert.deepEqual(classifyPath("/nl/a/b/c/d/e/f/g"), { kind: "not-found", locale: "nl" });
    assert.deepEqual(classifyPath("/a/b/c/d/e/f/g"), { kind: "not-found", locale: "en" });
  });
});

describe("documentRequestStatus", () => {
  const listed = (requestable: boolean, id = DOC): DocumentsRead => ({
    ok: true,
    data: [{ id, requestable }],
  });

  it("renders the form for a requestable document", () => {
    assert.equal(documentRequestStatus(listed(true), DOC), "page");
  });

  it("is a 404 for an unknown document or one without a form", () => {
    assert.equal(documentRequestStatus(listed(true, OTHER), DOC), "not_found");
    assert.equal(documentRequestStatus(listed(false), DOC), "not_found");
    assert.equal(documentRequestStatus({ ok: true, data: [] }, DOC), "not_found");
  });

  it("is a 404 for an unknown or unpublished product", () => {
    assert.equal(documentRequestStatus({ ok: false, reason: "not_found" }, DOC), "not_found");
  });

  it("fails open while the API cannot answer (the page does its own checks)", () => {
    assert.equal(documentRequestStatus({ ok: false, reason: "unavailable" }, DOC), "page");
  });
});

// --- decide --------------------------------------------------------------------------------------

type Call = { path: string; search: string; locale?: string };

function fakeDeps(
  answers: Record<string, ResolveAnswer>,
  {
    publicLocales = ["en"] as readonly string[] | null,
    publicDefault = "en" as string | null,
    privacyPublished = true,
    privacyLocales = ["en"] as readonly RouteLocale[],
    docs = { ok: true, data: [{ id: DOC, requestable: true }] } as DocumentsRead,
    catalogue = {} as Partial<Record<string, "products" | "empty" | "unknown">>,
    cookiePolicy = ["en"] as readonly string[],
  } = {},
): ProxyDeps & { calls: Call[]; loops: string[][]; docCalls: string[] } {
  const docCalls: string[] = [];
  const calls: Call[] = [];
  const loops: string[][] = [];
  return {
    calls,
    loops,
    resolve: async (path, search, locale) => {
      calls.push({ path, search, ...(locale ? { locale } : {}) });
      return answers[`${locale ?? "en"} ${path}`] ?? { status: "not_found" };
    },
    publicLocales: async () => publicLocales,
    publicDefault: async () => publicDefault,
    documents: async (slug, locale) => {
      docCalls.push(`${locale} ${slug}`);
      return docs;
    },
    catalogue: async (locale) => catalogue[locale] ?? "empty",
    privacyPublished,
    privacyLocales,
    cookiePolicyPublished: async (locale) => cookiePolicy.includes(locale),
    onLoop: (t) => loops.push([...t]),
    docCalls,
  };
}

describe("decide", () => {
  it("answers / with one 302 to /en, keeping the query, without a resolve call", async () => {
    const deps = fakeDeps({});
    assert.deepEqual(await decide("/", "", deps), {
      action: "redirect",
      location: "/en",
      status: 302,
    });
    assert.deepEqual(await decide("/", "?utm=a", deps), {
      action: "redirect",
      location: "/en?utm=a",
      status: 302,
    });
    assert.equal(deps.calls.length, 0);
  });

  it("ML-ADMIN-A: / follows the visitor default switched in the admin (302)", async () => {
    const nl = fakeDeps({}, { publicLocales: ["en", "nl"], publicDefault: "nl" });
    assert.deepEqual(await decide("/", "?utm=a", nl), {
      action: "redirect",
      location: "/nl?utm=a",
      status: 302,
    });
    // /en keeps working after the switch.
    assert.deepEqual(await decide("/en", "", nl), { action: "next" });
    // The default not (yet) public here, without routes, or unknown: the source language.
    for (const [publicLocales, publicDefault] of [
      [["en"], "nl"],
      [["en", "nl", "de"], "de"],
      [["en", "nl"], null],
      [null, "nl"],
    ] as const) {
      const deps = fakeDeps({}, { publicLocales, publicDefault });
      assert.deepEqual(await decide("/", "", deps), {
        action: "redirect",
        location: "/en",
        status: 302,
      });
    }
  });

  it("answers an unprefixed address with one 301 to the /en address", async () => {
    const deps = fakeDeps({ "en /about-us": { status: "found" } });
    assert.deepEqual(await decide("/about-us", "?x=1", deps), {
      action: "redirect",
      location: "/en/about-us?x=1",
      status: 301,
    });
    assert.deepEqual(await decide("/products", "?category=base-oil", deps), {
      action: "redirect",
      location: "/en/products?category=base-oil",
      status: 301,
    });
  });

  it("collapses unprefixed → /en → moved into ONE hop", async () => {
    const deps = fakeDeps({
      "en /old-name": { status: "redirect", target: "/new-name", statusCode: 301 },
    });
    assert.deepEqual(await decide("/old-name", "", deps), {
      action: "redirect",
      location: "/en/new-name",
      status: 301,
    });
  });

  it("serves live English content under /en, asking the API with the stored address", async () => {
    const deps = fakeDeps({ "en /about-us": { status: "found" } });
    assert.deepEqual(await decide("/en/about-us", "", deps), { action: "next" });
    assert.deepEqual(deps.calls, [{ path: "/about-us", search: "" }]);
  });

  it("gives a stored redirect target its /en address", async () => {
    const deps = fakeDeps({
      "en /old": { status: "redirect", target: "/new?x=1", statusCode: 302, keepQuery: false },
    });
    assert.deepEqual(await decide("/en/old", "?y=2", deps), {
      action: "redirect",
      location: "/en/new?x=1",
      status: 302,
    });
  });

  it("asks the old-site row of an /en address only when nothing is live", async () => {
    const deps = fakeDeps({
      "en /en/contact-us": { status: "redirect", target: "/contact", statusCode: 301 },
    });
    assert.deepEqual(await decide("/en/contact-us", "", deps), {
      action: "redirect",
      location: "/en/contact",
      status: 301,
    });
    assert.deepEqual(
      deps.calls.map((c) => c.path),
      ["/contact-us", "/en/contact-us", "/contact", "/en/contact"],
    );
  });

  it("refuses a two-way redirect (DP-212 /en/x → /x meets ML-3 /x → /en/x) with a 404", async () => {
    const deps = fakeDeps({
      "en /en/about-us": { status: "redirect", target: "/about-us", statusCode: 301 },
    });
    assert.deepEqual(await decide("/en/about-us", "", deps), { action: "not-found", locale: "en" });
    assert.deepEqual(deps.loops, [["/en/about-us", "/en/about-us"]]);
    // The unprefixed form: one honest hop to /en/about-us, which then answers its own 404.
    assert.deepEqual(await decide("/about-us", "", deps), {
      action: "redirect",
      location: "/en/about-us",
      status: 301,
    });
  });

  it("refuses longer cycles and over-long chains", async () => {
    const cycle = fakeDeps({
      "en /a": { status: "redirect", target: "/b", statusCode: 301 },
      "en /b": { status: "redirect", target: "/c", statusCode: 301 },
      "en /c": { status: "redirect", target: "/a", statusCode: 301 },
    });
    assert.deepEqual(await decide("/en/a", "", cycle), { action: "not-found", locale: "en" });
    assert.deepEqual(cycle.loops[0], ["/en/a", "/en/b", "/en/c", "/en/a"]);

    const answers: Record<string, ResolveAnswer> = {};
    for (let i = 0; i < 9; i++) {
      answers[`en /s${i}`] = { status: "redirect", target: `/s${i + 1}`, statusCode: 301 };
    }
    const long = fakeDeps(answers);
    assert.deepEqual(await decide("/en/s0", "", long), { action: "not-found", locale: "en" });
    assert.equal(long.loops.length, 1);
  });

  it("answers a short chain in one hop, 302 when any hop is temporary", async () => {
    const deps = fakeDeps({
      "en /a": { status: "redirect", target: "/b", statusCode: 301 },
      "en /b": { status: "redirect", target: "/c", statusCode: 302 },
      "en /c": { status: "found" },
    });
    assert.deepEqual(await decide("/en/a", "", deps), {
      action: "redirect",
      location: "/en/c",
      status: 302,
    });
  });

  it("keeps an external target as the end of the chain", async () => {
    const deps = fakeDeps({
      "en /out": { status: "redirect", target: "https://example.com/x", statusCode: 301 },
    });
    assert.deepEqual(await decide("/en/out", "", deps), {
      action: "redirect",
      location: "https://example.com/x",
      status: 301,
    });
  });

  it("is a 404 under a language that is not public, without asking about content", async () => {
    const deps = fakeDeps({ "nl /over-ons": { status: "found" } }, { publicLocales: ["en"] });
    for (const p of [
      "/nl",
      "/nl/over-ons",
      "/nl/news",
      "/nl/news/x",
      "/nl/products",
      "/nl/privacy",
    ]) {
      assert.deepEqual(await decide(p, "", deps), { action: "not-found", locale: "nl" }, p);
    }
    assert.equal(deps.calls.length, 0);
    // Unknown visibility (API down) is not public either.
    const down = fakeDeps({}, { publicLocales: null });
    assert.deepEqual(await decide("/nl", "", down), { action: "not-found", locale: "nl" });
    // The default language never depends on the list.
    assert.deepEqual(await decide("/en", "", down), { action: "next" });
  });

  it("serves Dutch content once NL is public, asking with the language", async () => {
    const deps = fakeDeps({ "nl /over-ons": { status: "found" } }, { publicLocales: ["en", "nl"] });
    assert.deepEqual(await decide("/nl/over-ons", "", deps), { action: "next" });
    assert.deepEqual(deps.calls[0], { path: "/over-ons", search: "", locale: "nl" });
    assert.deepEqual(await decide("/nl", "", deps), { action: "next" });
    assert.deepEqual(await decide("/nl/news", "", deps), { action: "next" });
    // No English content under /nl: an unknown Dutch address is a 404 (no old-site lookup).
    assert.deepEqual(await decide("/nl/about-us", "", deps), { action: "not-found", locale: "nl" });
    // ML-8c: no product published in Dutch: no Dutch list or product; no Dutch policy (D12).
    for (const p of ["/nl/products", "/nl/products/x", "/nl/privacy"]) {
      assert.deepEqual(await decide(p, "", deps), { action: "not-found", locale: "nl" }, p);
    }
  });

  it("ML-10/DP-298: /nl/privacy is a 404 while no Dutch texts are published, even with NL public", async () => {
    const englishOnly = privacyLocalesOf(legalTextRegistryFrom([SEED_LEGAL_TEXTS["en"]!]));
    assert.deepEqual(englishOnly, ["en"]);
    // The seed's Dutch draft (under review) is not offered either.
    assert.deepEqual(privacyLocalesOf(SEED_LEGAL_TEXTS), ["en"]);
    const deps = fakeDeps({}, { publicLocales: ["en", "nl"], privacyLocales: englishOnly });
    assert.deepEqual(await decide("/nl/privacy", "", deps), { action: "not-found", locale: "nl" });
    assert.deepEqual(await decide("/en/privacy", "", deps), { action: "next" });
  });

  it("DP-298: without a snapshot (API down) no policy is routed, English included", async () => {
    const deps = fakeDeps({}, { publicLocales: ["en", "nl"], privacyLocales: privacyLocalesOf({}) });
    assert.deepEqual(await decide("/en/privacy", "", deps), { action: "not-found", locale: "en" });
    assert.deepEqual(await decide("/nl/privacy", "", deps), { action: "not-found", locale: "nl" });
  });

  it("ML-10: a published Dutch policy is served only while NL is public", async () => {
    const published = legalTextRegistryFrom([SEED_LEGAL_TEXTS["en"]!, SEED_LEGAL_TEXTS["nl"]!]);
    const locales = privacyLocalesOf(published);
    assert.deepEqual(locales, ["en", "nl"]);
    const open = { ...fakeDeps({}, { publicLocales: ["en", "nl"] }), privacyLocales: locales };
    assert.deepEqual(await decide("/nl/privacy", "", open), { action: "next" });
    const closed = { ...fakeDeps({}, { publicLocales: ["en"] }), privacyLocales: locales };
    assert.deepEqual(await decide("/nl/privacy", "", closed), { action: "not-found", locale: "nl" });
    const gated = { ...fakeDeps({}, { publicLocales: ["en", "nl"], privacyPublished: false }), privacyLocales: locales };
    assert.deepEqual(await decide("/nl/privacy", "", gated), { action: "not-found", locale: "nl" });
  });

  it("COOKIE-1: /<l>/cookies opens only where the cookie policy may be shown in that language", async () => {
    const deps = fakeDeps({}, { publicLocales: ["en", "nl"], cookiePolicy: ["en"] });
    assert.deepEqual(await decide("/en/cookies", "", deps), { action: "next" });
    assert.deepEqual(await decide("/nl/cookies", "", deps), { action: "not-found", locale: "nl" });
    const none = fakeDeps({}, { cookiePolicy: [] });
    assert.deepEqual(await decide("/en/cookies", "", none), { action: "not-found", locale: "en" });
    // Never asked to the SEO resolve API (an app page, not a CMS address).
    assert.deepEqual(deps.calls, []);
  });

  it("ML-8c: the Dutch catalogue shows exactly what is published in Dutch", async () => {
    const deps = fakeDeps(
      { "nl /products/white-oil-15": { status: "found" } },
      {
        publicLocales: ["en", "nl"],
        catalogue: { nl: "products" },
        docs: { ok: false, reason: "not_found" },
      },
    );
    assert.deepEqual(await decide("/nl/products", "", deps), { action: "next" });
    assert.deepEqual(await decide("/nl/products", "?category=base-oils&page=2", deps), {
      action: "next",
    });
    // the product is asked with the language (the API answers only a complete Dutch text)
    assert.deepEqual(await decide("/nl/products/white-oil-15", "", deps), { action: "next" });
    assert.deepEqual(deps.calls.at(-1), { path: "/products/white-oil-15", search: "", locale: "nl" });
    // a product without its Dutch text is a 404 under /nl (never the English product)
    assert.deepEqual(await decide("/nl/products/grease-x", "", deps), {
      action: "not-found",
      locale: "nl",
    });
    // the Dutch list never asks for English old-site rows
    assert.equal(
      deps.calls.some((c) => c.locale === undefined),
      false,
    );
    // the document form checks the product in Dutch
    assert.deepEqual(await decide(`/nl/products/grease-x/documents/${DOC}`, "", deps), {
      action: "not-found",
      locale: "nl",
    });
    assert.deepEqual(deps.docCalls, ["nl grease-x"]);
  });

  it("ML-8c: an empty Dutch catalogue is a 404; an unknown answer renders the page", async () => {
    const empty = fakeDeps({}, { publicLocales: ["en", "nl"], catalogue: { nl: "empty" } });
    assert.deepEqual(await decide("/nl/products", "", empty), { action: "not-found", locale: "nl" });
    const down = fakeDeps({}, { publicLocales: ["en", "nl"], catalogue: { nl: "unknown" } });
    assert.deepEqual(await decide("/nl/products", "", down), { action: "next" });
    // English never depends on it
    assert.deepEqual(await decide("/en/products", "", empty), { action: "next" });
  });

  it("ML-8c: a Dutch document form follows the Dutch product's documents", async () => {
    const deps = fakeDeps({}, { publicLocales: ["en", "nl"] });
    assert.deepEqual(await decide(`/nl/products/x/documents/${DOC}`, "", deps), { action: "next" });
    assert.deepEqual(deps.docCalls, ["nl x"]);
  });

  it("keeps the article's 'no longer available' page and 404s other unpublished content", async () => {
    const deps = fakeDeps({
      "en /news/gone": { status: "unpublished" },
      "en /gone": { status: "unpublished" },
    });
    assert.deepEqual(await decide("/en/news/gone", "", deps), { action: "next" });
    assert.deepEqual(await decide("/en/gone", "", deps), { action: "not-found", locale: "en" });
  });

  it("fails open for content while the API cannot answer, closed for old-site addresses", async () => {
    const deps = fakeDeps({
      "en /about-us": { status: "unknown" },
      "en /index.html": { status: "unknown" },
    });
    assert.deepEqual(await decide("/en/about-us", "", deps), { action: "next" });
    assert.deepEqual(await decide("/index.html", "", deps), { action: "not-found", locale: "en" });
  });

  it("DP-039: opens the member pages without a CMS lookup; nothing else below /account", async () => {
    for (const p of ["/en/account", "/en/account/sign-in", "/en/account/register", "/en/account/reset"]) {
      assert.deepEqual(await decide(p, "", fakeDeps({})), { action: "next" }, p);
    }
    // A language that is not public keeps its 404; once public, its member pages open.
    assert.deepEqual(await decide("/nl/account/register", "", fakeDeps({})), {
      action: "not-found",
      locale: "nl",
    });
    assert.deepEqual(
      await decide("/nl/account/register", "", fakeDeps({}, { publicLocales: ["en", "nl"] })),
      { action: "next" },
    );
    assert.deepEqual(await decide("/en/account/admin", "", fakeDeps({})), {
      action: "not-found",
      locale: "en",
    });
  });

  it("keeps privacy and the document form rules", async () => {
    assert.deepEqual(await decide("/en/privacy", "", fakeDeps({})), { action: "next" });
    assert.deepEqual(await decide("/en/privacy", "", fakeDeps({}, { privacyPublished: false })), {
      action: "not-found",
      locale: "en",
    });
    const form = `/en/products/x/documents/${DOC}`;
    assert.deepEqual(await decide(form, "", fakeDeps({})), { action: "next" });
    assert.deepEqual(
      await decide(
        form,
        "",
        fakeDeps({}, { docs: { ok: true, data: [{ id: DOC, requestable: false }] } }),
      ),
      { action: "not-found", locale: "en" },
    );
  });

  it("never touches technical endpoints and root files", async () => {
    const deps = fakeDeps({});
    for (const p of [
      "/favicon.ico",
      "/robots.txt",
      "/sitemap.xml",
      "/media/brand/logo.svg",
      "/product-documents/x",
      "/product-images/x/display",
      // DP-016: the media library's files.
      "/cms-media/bv/0b6f0c52-3d1e-4f6a-9b7c-2a1d4e5f6a7b/1600x900.webp",
      "/lead-form/contact",
      "/preview/x",
      "/api/health",
      "/_next/static/chunk.js",
    ]) {
      assert.deepEqual(await decide(p, "", deps), { action: "next" }, p);
    }
    assert.equal(deps.calls.length, 0);
  });
});

describe("ML-4: list views and rows bound to their exact query", () => {
  it("serves a list without a query without an API call", async () => {
    const deps = fakeDeps({});
    assert.deepEqual(await decide("/en/products", "", deps), { action: "next" });
    assert.deepEqual(await decide("/en/news", "", deps), { action: "next" });
    assert.equal(deps.calls.length, 0);
  });

  it("answers a row bound to the exact query of an /en list view in one hop", async () => {
    const deps = fakeDeps({
      "en /en/products": {
        status: "redirect",
        target: "/products?category=solvent-oil",
        statusCode: 301,
        keepQuery: false,
      },
    });
    assert.deepEqual(await decide("/en/products", "?category=grease", deps), {
      action: "redirect",
      location: "/en/products?category=solvent-oil",
      status: 301,
    });
  });

  it("never follows a plain row of the list address (the list itself is live)", async () => {
    // A DP-212 row /en/products → /products (plain: keeps the query) must not turn the list
    // into a redirect to itself.
    const deps = fakeDeps({
      "en /en/products": { status: "redirect", target: "/products", statusCode: 301 },
    });
    for (const q of ["?category=base-oil", "?page=2", "?q=iccsyn"]) {
      assert.deepEqual(await decide("/en/products", q, deps), { action: "next" }, q);
    }
    assert.equal(deps.loops.length, 0);
  });

  it("never answers a bound row that points at the request itself", async () => {
    const deps = fakeDeps({
      "en /en/products": {
        status: "redirect",
        target: "/products?category=base-oil",
        statusCode: 301,
        keepQuery: false,
      },
    });
    assert.deepEqual(await decide("/en/products", "?category=base-oil", deps), { action: "next" });
    assert.equal(deps.loops.length, 0);
  });

  it("renders the list while the API cannot answer or has no row", async () => {
    assert.deepEqual(
      await decide(
        "/en/products",
        "?page=4",
        fakeDeps({ "en /en/products": { status: "unknown" } }),
      ),
      { action: "next" },
    );
    assert.deepEqual(await decide("/en/products", "?category=white-oil", fakeDeps({})), {
      action: "next",
    });
  });

  it("does not ask for rows under another language", async () => {
    const deps = fakeDeps({}, { publicLocales: ["en", "nl"] });
    assert.deepEqual(await decide("/nl/news", "?page=2", deps), { action: "next" });
    assert.equal(deps.calls.length, 0);
  });
});

describe("ML-4: trailing slash (decideRequest)", () => {
  const calls: string[] = [];
  const deps: ProxyDeps = {
    resolve: async (path) => {
      calls.push(path);
      if (path === "/tr") return { status: "redirect", target: "/", statusCode: 301 };
      if (path === "/tr/old") return { status: "redirect", target: "/about-us", statusCode: 302 };
      if (path === "/about-us" || path === "/") return { status: "found" };
      return { status: "not_found" };
    },
    publicLocales: async () => ["en"],
    publicDefault: async () => "en",
    documents: async () => ({ ok: false, reason: "not_found" }),
    catalogue: async () => "empty",
    privacyPublished: true,
    privacyLocales: ["en"],
    cookiePolicyPublished: async () => false,
  };

  it("answers the redirect of the slash-less address at once (one hop)", async () => {
    assert.deepEqual(await decideRequest("/tr/", "", "GET", deps), {
      action: "redirect",
      location: "/en",
      status: 301,
    });
    assert.deepEqual(await decideRequest("/tr/", "?a=1", "HEAD", deps), {
      action: "redirect",
      location: "/en?a=1",
      status: 301,
    });
    // Unprefixed site address: the ML-3 301 directly.
    assert.deepEqual(await decideRequest("/about-us/", "", "GET", deps), {
      action: "redirect",
      location: "/en/about-us",
      status: 301,
    });
    // A temporary redirect stays temporary.
    assert.equal(
      ((await decideRequest("/tr/old/", "", "GET", deps)) as { status: number }).status,
      302,
    );
  });

  it("otherwise normalises with Next's 308 (query kept), without changing the answer", async () => {
    for (const [path, search, location] of [
      ["/en/", "", "/en"],
      ["/en/about-us/", "?x=1", "/en/about-us?x=1"],
      ["/en/no-such-page/", "", "/en/no-such-page"],
      ["/nl/", "", "/nl"],
    ] as const) {
      assert.deepEqual(await decideRequest(path, search, "GET", deps), {
        action: "redirect",
        location,
        status: 308,
      });
    }
  });

  it("never asks the API for technical addresses or other methods; no slash: decide as before", async () => {
    calls.length = 0;
    for (const p of [
      "/_next/static/x/",
      "/api/health/",
      "/media/a/",
      "/preview/t/",
      "/lead-form/c/",
    ]) {
      const d = await decideRequest(p, "", "GET", deps);
      assert.deepEqual(d, { action: "redirect", location: p.slice(0, -1), status: 308 }, p);
    }
    assert.deepEqual(await decideRequest("/tr/", "", "POST", deps), {
      action: "redirect",
      location: "/tr",
      status: 308,
    });
    assert.deepEqual(calls, []);
    assert.deepEqual(await decideRequest("/tr", "", "POST", deps), { action: "next" });
    assert.deepEqual(await decideRequest("/en", "", "GET", deps), { action: "next" });
    assert.deepEqual(await decideRequest("/tr", "", "GET", deps), await decide("/tr", "", deps));
    // Only a slash after a segment: `/` itself and `//` are not normalised here.
    assert.deepEqual(await decideRequest("/", "", "GET", deps), await decide("/", "", deps));
  });

  it("TECHNICAL_PREFIXES are exactly the prefixes the proxy.ts matcher leaves out", () => {
    const src = readFileSync(new URL("../proxy.ts", import.meta.url), "utf8");
    const m = /\(\?!([^)]+)\)/.exec(src);
    assert.ok(m, "matcher exclusion not found");
    const fromMatcher = (m[1] as string).split("|").map((p) => `/${p}`);
    assert.deepEqual([...fromMatcher].sort(), [...TECHNICAL_PREFIXES].sort());
    assert.ok(src.includes('"/:path+/"'), "matcher for addresses with a trailing slash");
    const config = readFileSync(new URL("../next.config.ts", import.meta.url), "utf8");
    assert.match(config, /skipTrailingSlashRedirect: true/);
  });
});
