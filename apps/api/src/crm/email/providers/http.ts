/**
 * CRM-6: the HTTP layer of the mail adapters — deadline (the caller's signal), size limit, JSON,
 * no redirects, and the mapping of failures to reason codes. Bodies of error answers are read for
 * their OAuth `error` field only, never logged.
 */
import { MailProviderError, type FetchLike, type MailErrorCode } from "./types.js";

/** Largest answer read: a page of full messages with HTML parts. */
export const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

async function readJson(res: Response, limit = MAX_RESPONSE_BYTES): Promise<unknown> {
  const reader = res.body?.getReader();
  if (!reader) throw new MailProviderError("bad_response", res.status);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      throw new MailProviderError("bad_response", res.status);
    }
    chunks.push(value);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw new MailProviderError("bad_response", res.status);
  }
}

/** The OAuth / API error field of an error answer (e.g. `invalid_grant`), or "". */
async function errorField(res: Response): Promise<string> {
  try {
    const body = (await readJson(res, 64 * 1024)) as Record<string, unknown> | null;
    const e = body?.["error"];
    if (typeof e === "string") return e;
    if (e && typeof e === "object") {
      const o = e as Record<string, unknown>;
      return String(o["status"] ?? o["code"] ?? "");
    }
  } catch {
    // Mapped by status alone.
  }
  return "";
}

export async function mapHttpError(
  res: Response,
  tokenEndpoint: boolean,
): Promise<MailProviderError> {
  const field = (await errorField(res)).toLowerCase();
  let code: MailErrorCode;
  if (tokenEndpoint && (field === "invalid_grant" || res.status === 400)) code = "invalid_grant";
  else if (res.status === 401) code = "token_revoked";
  else if (res.status === 403) code = field.includes("rate") ? "rate_limited" : "permission_denied";
  else if (res.status === 404) code = "cursor_expired";
  else if (res.status === 410) code = "cursor_expired";
  else if (res.status === 429) code = "rate_limited";
  else if (res.status === 408 || res.status === 504) code = "timeout";
  else if (res.status >= 500) code = "provider_unavailable";
  else code = "bad_response";
  return new MailProviderError(code, res.status);
}

async function send(
  fetchImpl: FetchLike,
  url: string,
  init: RequestInit,
  signal: AbortSignal,
): Promise<Response> {
  try {
    return await fetchImpl(url, { ...init, signal, redirect: "error" });
  } catch (error) {
    if (signal.aborted) throw new MailProviderError("timeout");
    if (error instanceof MailProviderError) throw error;
    throw new MailProviderError("network_error");
  }
}

/** One GET with a JSON answer (bearer token). */
export async function getJson(
  fetchImpl: FetchLike,
  url: string,
  accessToken: string,
  signal: AbortSignal,
  headers: Record<string, string> = {},
): Promise<unknown> {
  const res = await send(
    fetchImpl,
    url,
    {
      method: "GET",
      headers: { accept: "application/json", authorization: `Bearer ${accessToken}`, ...headers },
    },
    signal,
  );
  if (!res.ok) throw await mapHttpError(res, false);
  return readJson(res);
}

/** A form POST to a token endpoint (code exchange, refresh, revoke). */
export async function postForm(
  fetchImpl: FetchLike,
  url: string,
  form: Record<string, string>,
  signal: AbortSignal,
): Promise<{ ok: boolean; body: unknown }> {
  const res = await send(
    fetchImpl,
    url,
    {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(form).toString(),
    },
    signal,
  );
  if (!res.ok) throw await mapHttpError(res, true);
  const text = await res.text();
  if (!text) return { ok: true, body: null };
  try {
    return { ok: true, body: JSON.parse(text) as unknown };
  } catch {
    throw new MailProviderError("bad_response", res.status);
  }
}

const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

/** A token answer → TokenSet (keeps the previous refresh token when none is sent). */
export function tokenSet(body: unknown, previousRefresh: string | null, now = Date.now()) {
  const o = (body ?? {}) as Record<string, unknown>;
  const accessToken = str(o["access_token"]);
  const refreshToken = str(o["refresh_token"]) ?? previousRefresh;
  const expiresIn = typeof o["expires_in"] === "number" ? o["expires_in"] : Number(o["expires_in"]);
  if (!accessToken || !refreshToken) throw new MailProviderError("bad_response");
  const seconds = Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 3600;
  return { accessToken, refreshToken, expiresAt: now + seconds * 1000 };
}
