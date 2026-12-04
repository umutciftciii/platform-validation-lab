import { catalogConfig } from "@/lib/catalog-api";
import { cmsMediaResponse } from "@/lib/cms-media";

/**
 * DP-452 (ADR-036 D8): a CMS media library file inside a signed preview of this site — a file a
 * draft uses, which the public address does not serve. The token of the preview page goes to the
 * API, which checks it; never cached, never indexed.
 */
export async function GET(
  _request: Request,
  ctx: RouteContext<"/preview/[token]/cms-media/[site]/[id]/[file]">,
) {
  const { token, ...params } = await ctx.params;
  return cmsMediaResponse("BV", params, catalogConfig(), fetch, token);
}
