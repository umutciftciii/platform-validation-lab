/**
 * DP-365: the browser side of an OAuth return (CRM-6 e-mail, CRM R2 calendar). The provider sends
 * the browser to the callback page with a cross-site navigation, on which the SameSite=Strict
 * session cookie is not sent; the page therefore loads without a session (lib/route-guard.ts) and
 * finishes here:
 *
 * 1. `takeOAuthParams` reads `state` and `code` (or `error`) once and replaces the address at
 *    once, so the single-use code never stays in the history, a bookmark or a Referer.
 * 2. `finishOAuthReturn` posts them with a same-origin fetch (the cookie goes with it). The API
 *    decides everything: session, state owner, expiry, single use, PKCE. Without a session it
 *    answers 401 before the state is touched, and the page says so: never a success it did not get.
 */

/** What the callback posts to the API. */
export interface OAuthReturnBody {
  state: string;
  code?: string;
  error?: string;
}

/** The answer of the browser client's POST (crm-email-client / crm-calendar-sync-client). */
export type OAuthPostResult<T> =
  { ok: true; data: T } | { ok: false; status: number; message: string };

export type OAuthReturn<T> =
  | { kind: "missing" }
  | { kind: "signed_out" }
  | { kind: "done"; data: T }
  | { kind: "failed"; message: string };

/** Upper bounds of what is passed on (the API validates again). */
const MAX_STATE = 200;
const MAX_CODE = 4096;
const MAX_ERROR = 200;

/**
 * Reads the provider's parameters once and clears them from the address bar before anything else.
 * Returns null when the page was not opened by a provider (no state, or neither code nor error).
 */
export function takeOAuthParams(
  location: { pathname: string; search: string },
  history: { replaceState(data: unknown, unused: string, url?: string | null): void },
): OAuthReturnBody | null {
  const params = new URLSearchParams(location.search);
  const state = params.get("state");
  const code = params.get("code");
  const error = params.get("error");
  // The code is single-use and secret: off the address bar first, whatever comes next.
  history.replaceState(null, "", location.pathname);
  if (!state || (!code && !error)) return null;
  return {
    state: state.slice(0, MAX_STATE),
    ...(code ? { code: code.slice(0, MAX_CODE) } : {}),
    ...(error ? { error: error.slice(0, MAX_ERROR) } : {}),
  };
}

/** Posts the parameters once (never retried: a code is single-use) and reads the outcome. */
export async function finishOAuthReturn<T>(
  body: OAuthReturnBody | null,
  post: (body: OAuthReturnBody) => Promise<OAuthPostResult<T>>,
): Promise<OAuthReturn<T>> {
  if (!body) return { kind: "missing" };
  const res = await post(body);
  if (res.ok) return { kind: "done", data: res.data };
  // No (or an expired) session: the API refused before the state was used; nothing connected.
  if (res.status === 401) return { kind: "signed_out" };
  return { kind: "failed", message: res.message };
}
