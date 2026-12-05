import { documentResponse } from "@/lib/catalog-api";
import { grantHeaders } from "@/lib/lead-api";
import { memberDownloadHeaders, memberLocale, memberTokenFrom } from "@/lib/member-api";

/**
 * Technical documents of published BV products (PM-5): the pinned revision of a PUBLIC document
 * the BV publisher shows, proxied from the platform API with this site's key. DP-043: a
 * lead-gated document is served only with the grant cookie set by the request form (stamped for
 * its recipient). DP-040 (ADR-037): a members-only document is served only with the member
 * session cookie of a member it was opened to (stamped for the member). Internal documents are
 * never served (ADR-014).
 *
 * A members-only link carries `?m=<locale>`: without a session the visitor is sent to sign in
 * (and back here afterwards); signed in without access, to the account page, which explains it.
 */
export async function GET(request: Request, ctx: RouteContext<"/product-documents/[id]">) {
  const { id } = await ctx.params;
  const url = new URL(request.url);
  const res = await documentResponse(id, undefined, {
    ...grantHeaders(request, id),
    ...memberDownloadHeaders(request),
  });
  const member = url.searchParams.get("m");
  if (res.status !== 404 || member === null) return res;
  const locale = memberLocale(member);
  const back = `/product-documents/${id}?m=${locale}`;
  const target = memberTokenFrom(request.headers.get("cookie"))
    ? `/${locale}/account?denied=1`
    : `/${locale}/account/sign-in?next=${encodeURIComponent(back)}`;
  return new Response(null, {
    status: 303,
    headers: { Location: target, "Cache-Control": "no-store" },
  });
}
