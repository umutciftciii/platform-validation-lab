import { DOWNLOAD_OPERATION_HEADER } from "@dream/contracts";

import { MEMBER_BLOCK_HEADER, documentResponse } from "@/lib/catalog-api";
import { grantHeaders } from "@/lib/lead-api";
import { memberDownloadHeaders, memberLocale, memberTokenFrom } from "@/lib/member-api";
import {
  downloadOpFrom,
  memberDownloadBlockTarget,
  type MemberDownloadBlock,
} from "@/lib/member-paths";

/**
 * Technical documents of published BV products (PM-5): the pinned revision of a PUBLIC document
 * the BV publisher shows, proxied from the platform API with this site's key. DP-043: a
 * lead-gated document is served only with the grant cookie set by the request form (stamped for
 * its recipient). DP-040 (ADR-037): a members-only document is served only with the member
 * session cookie of a member it was opened to (stamped for the member). DP-466 (ADR-039): an
 * ACTIVE member downloads a lead-gated document with the member session, without the form.
 * Internal documents are never served (ADR-014).
 *
 * A member link carries `?m=<locale>`: without a session the visitor is sent to sign in (and
 * back here afterwards); signed in without access, to the account page, which explains it. An
 * ACTIVE member who still has to confirm the member notice or complete the profile is sent to
 * the account page (DP-466). DP-468: `?op=` (a fresh key per click) is forwarded, so a technical
 * repeat of the same click is not recorded twice.
 */
export async function GET(request: Request, ctx: RouteContext<"/product-documents/[id]">) {
  const { id } = await ctx.params;
  const url = new URL(request.url);
  const op = downloadOpFrom(url.searchParams.get("op"));
  const res = await documentResponse(id, undefined, {
    ...grantHeaders(request, id),
    ...memberDownloadHeaders(request),
    ...(op ? { [DOWNLOAD_OPERATION_HEADER]: op } : {}),
  });
  const member = url.searchParams.get("m");
  if (res.status === 409) {
    const block = res.headers.get(MEMBER_BLOCK_HEADER) as MemberDownloadBlock;
    return redirect(memberDownloadBlockTarget(member ?? "en", block));
  }
  if (res.status !== 404 || member === null) return res;
  const locale = memberLocale(member);
  const back = `/product-documents/${id}?m=${locale}`;
  return redirect(
    memberTokenFrom(request.headers.get("cookie"))
      ? `/${locale}/account?denied=1`
      : `/${locale}/account/sign-in?next=${encodeURIComponent(back)}`,
  );
}

function redirect(target: string): Response {
  return new Response(null, {
    status: 303,
    headers: { Location: target, "Cache-Control": "no-store" },
  });
}
