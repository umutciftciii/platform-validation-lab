/**
 * CRM R2: the HTTP layer of the calendar adapters — deadline (the caller's signal), size limit,
 * JSON, no redirects, and the mapping of failures to reason codes. Error answers are read for
 * their OAuth / API error field only, never logged.
 */
import { CalendarProviderError, type CalendarErrorCode, type FetchLike } from "./types.js";

/** Largest answer read (a calendar list or one event). */
export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

async function readText(res: Response, limit = MAX_RESPONSE_BYTES): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      throw new CalendarProviderError("bad_response", res.status);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function readJson(res: Response, limit = MAX_RESPONSE_BYTES): Promise<unknown> {
  const text = await readText(res, limit);
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new CalendarProviderError("bad_response", res.status);
  }
}

/** The OAuth / API error field of an error answer (lower case), or "". */
async function errorField(res: Response): Promise<string> {
  try {
    const body = (await readJson(res, 64 * 1024)) as Record<string, unknown> | null;
    const e = body?.["error"];
    if (typeof e === "string") return e.toLowerCase();
    if (e && typeof e === "object") {
      const o = e as Record<string, unknown>;
      const reasons = Array.isArray(o["errors"])
        ? (o["errors"] as Record<string, unknown>[]).map((x) => String(x["reason"] ?? ""))
        : [];
      return [String(o["status"] ?? ""), String(o["code"] ?? ""), ...reasons]
        .join(" ")
        .toLowerCase();
    }
  } catch {
    // Mapped by status alone.
  }
  return "";
}

export async function mapCalendarHttpError(
  res: Response,
  tokenEndpoint: boolean,
): Promise<CalendarProviderError> {
  const field = await errorField(res);
  let code: CalendarErrorCode;
  if (tokenEndpoint && (field.includes("invalid_grant") || res.status === 400)) {
    code = "invalid_grant";
  } else if (res.status === 401) code = "token_revoked";
  else if (res.status === 403) {
    code = field.includes("rate") || field.includes("quota") ? "rate_limited" : "permission_denied";
  } else if (res.status === 404 || res.status === 410) code = "not_found";
  else if (res.status === 412) code = "precondition_failed";
  else if (res.status === 429) code = "rate_limited";
  else if (res.status === 408 || res.status === 504) code = "timeout";
  else if (res.status >= 500) code = "provider_unavailable";
  else code = "bad_response";
  return new CalendarProviderError(code, res.status);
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
    if (signal.aborted) throw new CalendarProviderError("timeout");
    if (error instanceof CalendarProviderError) throw error;
    throw new CalendarProviderError("network_error");
  }
}

export interface JsonCall {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  url: string;
  accessToken: string;
  body?: unknown;
  headers?: Record<string, string>;
  /** Statuses answered to the caller instead of thrown (e.g. 409 on an idempotent create). */
  pass?: readonly number[];
}

/** One API call with a bearer token and a JSON body / answer. */
export async function callJson(
  fetchImpl: FetchLike,
  call: JsonCall,
  signal: AbortSignal,
): Promise<{ status: number; body: unknown }> {
  const res = await send(
    fetchImpl,
    call.url,
    {
      method: call.method,
      headers: {
        accept: "application/json",
        authorization: `Bearer ${call.accessToken}`,
        ...(call.body !== undefined ? { "content-type": "application/json" } : {}),
        ...call.headers,
      },
      ...(call.body !== undefined ? { body: JSON.stringify(call.body) } : {}),
    },
    signal,
  );
  if (!res.ok && !call.pass?.includes(res.status)) throw await mapCalendarHttpError(res, false);
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    return { status: res.status, body: null };
  }
  return { status: res.status, body: await readJson(res) };
}

/** A form POST to a token endpoint (code exchange, refresh, revoke). */
export async function postTokenForm(
  fetchImpl: FetchLike,
  url: string,
  form: Record<string, string>,
  signal: AbortSignal,
): Promise<unknown> {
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
  if (!res.ok) throw await mapCalendarHttpError(res, true);
  return readJson(res);
}

const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

/** A token answer → TokenSet (keeps the previous refresh token when none is sent). */
export function calendarTokenSet(body: unknown, previousRefresh: string | null, now = Date.now()) {
  const o = (body ?? {}) as Record<string, unknown>;
  const accessToken = str(o["access_token"]);
  const refreshToken = str(o["refresh_token"]) ?? previousRefresh;
  const expiresIn = typeof o["expires_in"] === "number" ? o["expires_in"] : Number(o["expires_in"]);
  if (!accessToken || !refreshToken) throw new CalendarProviderError("bad_response");
  const seconds = Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 3600;
  return { accessToken, refreshToken, expiresAt: now + seconds * 1000 };
}

export const asString = str;
