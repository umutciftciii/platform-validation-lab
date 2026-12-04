/**
 * DP-457: the link-preview image (Open Graph and Twitter card) of a corporate page, with the rule of
 * the BV site (apps/web-bv/lib/seo.ts `cmsPageSeo`, DP-209):
 *
 *  - The image is the `seo.ogImage` of the page as the public CMS read answers it, i.e. of its
 *    published revision (a draft never reaches the site; an unpublished page is not read at all).
 *  - Only an image of this site is used: a registered static file of the corporate site or a
 *    WebP of its media library (DP-016). Another site's file, a GIF, an unknown address or any
 *    other URL is ignored (the stored value is checked by the API already; this is the second
 *    gate before an address becomes a crawler-visible meta tag).
 *  - Without a page image the site default applies (unchanged behaviour: none while the corporate
 *    site has no default image).
 *  - Addresses are absolute on the site's public origin; without an origin there is no image.
 *
 * Pure (no `@/` imports) so `node --test` runs it as is.
 */
import { canonicalUrl, cmsSiteAsset } from "@dream/contracts";

export interface OgImage {
  url: string;
  width?: number;
  height?: number;
}

/** The page image at `src` when it is an image of the corporate site, else null. */
export function corporateOgImage(src: string | null | undefined): OgImage | null {
  const asset = src ? cmsSiteAsset(src, "CORPORATE") : undefined;
  return asset && asset.kind === "image"
    ? { url: asset.src, width: asset.width, height: asset.height }
    : null;
}

/**
 * The Open Graph images of a page: its own image of this site, else the site default; absolute
 * URLs on `origin`. null without an origin or without any image.
 */
export function ogImages(
  pageImage: string | null | undefined,
  siteDefault: string | null | undefined,
  origin: string | null | undefined,
): OgImage[] | null {
  if (!origin) return null;
  const image = corporateOgImage(pageImage) ?? (siteDefault ? { url: siteDefault } : null);
  if (!image) return null;
  return [
    { ...image, url: image.url.startsWith("/") ? canonicalUrl(origin, image.url) : image.url },
  ];
}
