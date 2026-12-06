/**
 * Server side of the member area on dreampetroleumbv.com (DP-039 / DP-040, ADR-037).
 *
 *  - The browser posts the member forms to this site (`/api/member/<action>`); this server
 *    forwards them to `/api/v1/auth/member/<action>` with the site's proxy key, the browser's
 *    Origin / Sec-Fetch-Site (the API's CSRF check), the client IP the hosting edge appended and
 *    the member session cookie. Only the listed actions pass (`MEMBER_ACTIONS`).
 *  - The API sets and clears `__Host-dp_member_session` (HttpOnly, Secure, SameSite=Lax); this
 *    server relays exactly that cookie and nothing else. Pages never see the token.
 *  - Server components read the session and the member's documents with the cookie of the
 *    request (`memberSession`, `memberDocuments`).
 */
import {
  MEMBER_AUTH_API,
  MEMBER_SESSION_COOKIE,
  MemberDocumentListResponseSchema,
  MemberSessionResponseSchema,
  type MemberDocument,
  type MemberSessionResponse,
} from "@dream/contracts";

import { catalogConfig } from "./catalog-api";
import { clientIpFrom, trustedHops } from "./lead-api";
import { isRelayableMemberCookie, memberTokenFrom } from "./member-paths.ts";

export { memberLocale, memberTokenFrom, safeNext } from "./member-paths.ts";

const TIMEOUT_MS = 10_000;
export const MAX_MEMBER_BODY_BYTES = 8 * 1024;

/** The browser-facing actions and their method (the API path is the same below the prefix). */
export const MEMBER_ACTIONS: Readonly<Record<string, "POST" | "PATCH">> = {
  register: "POST",
  verify: "POST",
  "verify/resend": "POST",
  login: "POST",
  logout: "POST",
  profile: "PATCH",
  "password/change": "POST",
  "password/forgot": "POST",
  "password/reset": "POST",
  // DP-466 (ADR-039 D3): the member confirms the member privacy notice once.
  "privacy-notice": "POST",
};

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json; charset=utf-8" }),
      "Cache-Control": "no-store",
      ...headers,
    },
  });
}

/** The route handler of `/api/member/<action>`. */
export async function handleMemberAction(request: Request, action: string): Promise<Response> {
  const method = MEMBER_ACTIONS[action];
  if (!method) return json(404, { error: { code: "NOT_FOUND", details: [] } });
  if (request.method !== method) return json(405, { error: { code: "NOT_FOUND", details: [] } }, { Allow: method });
  const config = catalogConfig();
  if (!config) return json(503, { error: { code: "BAD_GATEWAY", details: [] } });
  const type = (request.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase();
  if (type !== "application/json") return json(415, { error: { code: "UNSUPPORTED_MEDIA_TYPE", details: [] } });
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > MAX_MEMBER_BODY_BYTES) {
    return json(413, { error: { code: "PAYLOAD_TOO_LARGE", details: [] } });
  }
  const text = await request.text();
  if (text.length > MAX_MEMBER_BODY_BYTES) return json(413, { error: { code: "PAYLOAD_TOO_LARGE", details: [] } });
  const headers: Record<string, string> = {
    "X-DP-Proxy-Key": config.proxyKey,
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  const origin = request.headers.get("origin");
  const fetchSite = request.headers.get("sec-fetch-site");
  if (origin) headers["Origin"] = origin;
  if (fetchSite) headers["Sec-Fetch-Site"] = fetchSite;
  const ip = clientIpFrom(request.headers.get("x-forwarded-for"), trustedHops());
  if (ip) headers["X-DP-Client-IP"] = ip;
  const token = memberTokenFrom(request.headers.get("cookie"));
  if (token) headers["Cookie"] = `${MEMBER_SESSION_COOKIE}=${token}`;
  let res: Response;
  try {
    res = await fetch(`${config.apiUrl}${MEMBER_AUTH_API}/${action}`, {
      method,
      headers,
      body: text || "{}",
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    console.error(`member: ${action} failed (network)`);
    return json(502, { error: { code: "BAD_GATEWAY", details: [] } });
  }
  const out: Record<string, string> = {};
  const cookie = res.headers.get("set-cookie");
  if (cookie && isRelayableMemberCookie(cookie)) out["Set-Cookie"] = cookie;
  const retry = res.headers.get("retry-after");
  if (retry) out["Retry-After"] = retry;
  const payload: unknown = res.status === 204 ? undefined : await res.json().catch(() => null);
  if (res.status >= 500) return json(502, { error: { code: "BAD_GATEWAY", details: [] } }, out);
  return json(res.status, payload ?? undefined, out);
}

export type MemberRead<T> = { ok: true; data: T } | { ok: false; reason: "signed_out" | "unavailable" };

async function memberGet(path: string, cookieHeader: string | null): Promise<Response | "signed_out" | null> {
  const config = catalogConfig();
  const token = memberTokenFrom(cookieHeader);
  if (!token) return "signed_out";
  if (!config) return null;
  try {
    return await fetch(`${config.apiUrl}${MEMBER_AUTH_API}${path}`, {
      headers: {
        "X-DP-Proxy-Key": config.proxyKey,
        Accept: "application/json",
        Cookie: `${MEMBER_SESSION_COOKIE}=${token}`,
      },
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    console.error(`member: GET ${path} failed (network)`);
    return null;
  }
}

/** The signed-in member of a request (its Cookie header). */
export async function memberSession(cookieHeader: string | null): Promise<MemberRead<MemberSessionResponse>> {
  const res = await memberGet("/session", cookieHeader);
  if (res === "signed_out") return { ok: false, reason: "signed_out" };
  if (!res) return { ok: false, reason: "unavailable" };
  if (res.status === 401) return { ok: false, reason: "signed_out" };
  const parsed = MemberSessionResponseSchema.safeParse(await res.json().catch(() => null));
  return res.ok && parsed.success ? { ok: true, data: parsed.data } : { ok: false, reason: "unavailable" };
}

/** The member-only documents opened to the member (empty while the membership is not active). */
export async function memberDocuments(
  cookieHeader: string | null,
  locale: string,
): Promise<MemberRead<MemberDocument[]>> {
  const res = await memberGet(`/documents?locale=${encodeURIComponent(locale)}`, cookieHeader);
  if (res === "signed_out") return { ok: false, reason: "signed_out" };
  if (!res) return { ok: false, reason: "unavailable" };
  if (res.status === 401) return { ok: false, reason: "signed_out" };
  const parsed = MemberDocumentListResponseSchema.safeParse(await res.json().catch(() => null));
  return res.ok && parsed.success ? { ok: true, data: parsed.data.items } : { ok: false, reason: "unavailable" };
}

/** Header the download route adds for a member: the session cookie, when present. */
export function memberDownloadHeaders(request: Request): Record<string, string> {
  const token = memberTokenFrom(request.headers.get("cookie"));
  return token ? { Cookie: `${MEMBER_SESSION_COOKIE}=${token}` } : {};
}
