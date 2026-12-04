import { catalogConfig } from "@/lib/catalog-api";
import { cmsMediaResponse } from "@/lib/cms-media";

/**
 * DP-016 (ADR-036): a file of this site's CMS media library (the WebP of an image, the GIF of an
 * animation), proxied from the platform API with this site's key. Originals never are.
 */
export async function GET(_request: Request, ctx: RouteContext<"/cms-media/[site]/[id]/[file]">) {
  return cmsMediaResponse("BV", await ctx.params, catalogConfig());
}
