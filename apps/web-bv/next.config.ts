import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  // ML-4 (DP-237): Next's trailing-slash 308 ran before proxy.ts, so `/tr/` needed 308 + 301. The
  // proxy answers the same 308 itself (`decideRequest` in lib/proxy-routes.ts, every address with a
  // slash) and collapses it with the redirect of the slash-less address into one hop.
  skipTrailingSlashRedirect: true,
  partialPrefetching: true,
  // COOKIE-1: the shared cookie consent (a source package, as in the admin).
  transpilePackages: ["@dream/ui"],
  experimental: {
    // DP-084: no persistent Turbopack dev cache, see apps/admin/next.config.ts (next dev 16.4
    // reload loop, vercel/next.js#100267). Dev only.
    turbopackFileSystemCacheForDev: false,
    // DP-176: dev only, as in apps/admin (DP-181). With the default (true), `next dev` 16.4.5 keeps
    // the React debug channel of every HTML response in a module-level map until a browser opens
    // the HMR socket for that response (server/dev/debug-channel.js; upstream TODO: "clean up after
    // a timeout ... when CURL'ing the page"). Requests without a browser (smoke, readiness, redirect
    // and SEO checks, crawlers) never connect, so each one stayed in memory for good: measured
    // ~0.2-0.5 MiB per page render, never returned when idle (600 × 404: +136 MiB external, +84 MiB
    // after idle), which pushed DEV web-bv to its 2304m limit over repeated checks. With false the
    // debug info is sent inline in the RSC payload; production builds never use the channel.
    // Remove once a Next release cleans the map up (DP-115).
    reactDebugChannel: false,
    // ML-3 (DP-236): the root layouts are per language (`app/[locale]`) and for previews
    // (`app/(preview)`); an address no route matches gets `app/global-not-found.tsx`.
    globalNotFound: true,
  },
  // CMS S2 (DP-134): the home page is filled from the CMS. The former review routes of the
  // prototype rendered the same content from code; they point at the real page instead, so the
  // content has one source. Temporary: no browser caches the redirect. ML-3: the home is `/en`
  // (one hop; `/` itself answers 301 to `/en` in proxy.ts).
  redirects() {
    return [{ source: "/demo/:path*", destination: "/en", permanent: false }];
  },
  // DP-452 (ADR-036 D8): the image optimiser serves only these local files. Its cache keys on the
  // URL alone (at least `minimumCacheTTL`, 4 h, then stale-while-revalidate), so a CMS library
  // file (`/cms-media/…`, a preview's `/preview/<token>/cms-media/…`) never goes through it: such a
  // file is public only while live content uses it and is rendered `unoptimized`.
  images: {
    localPatterns: [
      { pathname: "/media/**" },
      { pathname: "/product-images/**" },
      { pathname: "/preview/catalog/**" },
    ],
  },
  // Preview links carry a signed token: never cached, never sent on as a referrer.
  headers() {
    return [
      // DP-496: the legal texts' staging preview (404 unless switched on outside production).
      {
        source: "/preview/legal/:path*",
        headers: [
          { key: "Cache-Control", value: "no-store, max-age=0" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
        ],
      },
      {
        source: "/preview/:token",
        headers: [
          { key: "Cache-Control", value: "no-store, max-age=0" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
        ],
      },
      // DP-173: the company catalogue preview (list, categories, products, images).
      {
        source: "/preview/catalog/:path*",
        headers: [
          { key: "Cache-Control", value: "no-store, max-age=0" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
        ],
      },
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
