import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // COM-1 (ML-4 rule): the trailing-slash 308 is answered by proxy.ts (`decideRequest`), so an old
  // address with a slash that redirects needs one hop, not 308 + 301.
  skipTrailingSlashRedirect: true,
  // COOKIE-1: the shared cookie consent (a source package, as in the admin).
  transpilePackages: ["@dream/ui"],
  experimental: {
    // The root layouts are per language (`app/[locale]`); an address no route matches gets
    // `app/global-not-found.tsx` (as web-bv, ML-3).
    globalNotFound: true,
    // DP-084 / DP-176: dev only, as in web-bv and admin.
    turbopackFileSystemCacheForDev: false,
    reactDebugChannel: false,
  },
  // DP-452 (ADR-036 D8): the site renders pictures without the image optimiser; it may serve only
  // the static files, never a CMS library file (its cache would outlive a taken-back page).
  images: { localPatterns: [{ pathname: "/media/**" }] },
  // COM-2a (DP-321): preview links carry a signed token: never cached, never sent on as a
  // referrer, never indexed (as web-bv).
  headers() {
    return Promise.resolve([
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
    ]);
  },
  // COM-2a: Tailwind 4 (the same version and loader as web-bv).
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
