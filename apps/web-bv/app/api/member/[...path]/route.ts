import { handleMemberAction } from "@/lib/member-api";

/**
 * DP-039 (ADR-037): the member forms of this site, forwarded to the platform API with this
 * site's key (lib/member-api.ts). Only the listed actions pass; the member session cookie is the
 * API's own (HttpOnly), relayed as it is.
 */
async function handle(request: Request, ctx: RouteContext<"/api/member/[...path]">) {
  const { path } = await ctx.params;
  return handleMemberAction(request, path.join("/"));
}

export const POST = handle;
export const PATCH = handle;
