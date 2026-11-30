/**
 * CRM-6: the HTTP layer of the mail adapters — deadline (the caller's signal), size limit, JSON,
 * no redirects, and the mapping of failures to reason codes. Bodies of error answers are read for
 * their codes only (OAuth `error`, Google `error.status` / `errors[].reason`, Graph `error.code`),
 * never their message, and never logged. DP-366: reads are retried on transient failures.
 */
import {
  isTransient,
  MailProviderError,
  type FetchLike,
  type MailErrorCode,
  type UsageMeter,
} from "./types.js";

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

/** DP-366: what an error answer says, parsed without its human-readable message. */
export interface ErrorAnswer {
  /** OAuth `error` (token endpoint): `invalid_grant`, `invalid_client`, … ("" if none). */
  oauthError: string;
  /** Google `error.status` (`PERMISSION_DENIED`, `RESOURCE_EXHAUSTED`, …) or Graph `error.code`. */
  apiStatus: string;
  /** Google `error.errors[].reason` and `error.details[].reason` (ErrorInfo), in order. */
  reasons: string[];
}

const REASON_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const safe = (v: unknown): string | null => (typeof v === "string" && REASON_RE.test(v) ? v : null);

/** Reads an error answer (≤ 64 KiB) for its codes only; the message is never kept. */
async function readErrorAnswer(res: Response): Promise<ErrorAnswer> {
  const out: ErrorAnswer = { oauthError: "", apiStatus: "", reasons: [] };
  try {
    const body = (await readJson(res, 64 * 1024)) as Record<string, unknown> | null;
    const e = body?.["error"];
    if (typeof e === "string") {
      out.oauthError = safe(e) ?? "";
    } else if (e && typeof e === "object") {
      const o = e as Record<string, unknown>;
      // Google: { code: 403, status: "PERMISSION_DENIED", errors: [{ reason }], details: [...] }
      // Graph:  { code: "ErrorAccessDenied", message, innerError }
      out.apiStatus = safe(o["status"]) ?? safe(o["code"]) ?? "";
      for (const list of [o["errors"], o["details"]]) {
        if (!Array.isArray(list)) continue;
        for (const item of list) {
          const r = safe((item as Record<string, unknown> | null)?.["reason"]);
          if (r && !out.reasons.includes(r)) out.reasons.push(r);
        }
      }
    }
  } catch {
    // Mapped by status alone.
  }
  return out;
}

/** Retry-After as seconds (delta-seconds or an HTTP date), at most a day; null if absent. */
export function retryAfterSeconds(header: string | null, now = Date.now()): number | null {
  if (!header) return null;
  const v = header.trim();
  let s: number;
  if (/^\d{1,9}$/.test(v)) s = Number(v);
  else {
    const at = Date.parse(v);
    if (!Number.isFinite(at)) return null;
    s = Math.ceil((at - now) / 1000);
  }
  return Math.max(0, Math.min(s, 86_400));
}

/** Google and Graph reason codes of a rate or quota limit (lower case, substring match). */
const RATE_HINTS = [
  "ratelimit",
  "rate_limit",
  "quota",
  "dailylimit",
  "throttl",
  "resource_exhausted",
  "concurrency",
  "toomanyrequests",
];
/** Reason codes of a consent without the needed permission (lower case, exact). */
const PERMISSION_REASONS = new Set([
  "insufficientpermissions",
  "access_token_scope_insufficient",
  "insufficient_scope",
  "erroraccessdenied",
  "accessdenied",
  "authorization_requestdenied",
]);

/**
 * DP-366: one failure → a reason code. A 403 is a missing permission only when the provider says
 * so (`insufficientPermissions`, `ACCESS_TOKEN_SCOPE_INSUFFICIENT`, Graph `ErrorAccessDenied`);
 * a rate or quota reason is `rate_limited`; any other 403 is `provider_refused` (retried, never a
 * new consent). Token endpoint: `invalid_grant` (or an unexplained 400) is a refused refresh
 * token; `invalid_client` / `unauthorized_client` is the deployment's OAuth client.
 */
export function classifyError(
  status: number,
  answer: ErrorAnswer,
  tokenEndpoint: boolean,
): MailErrorCode {
  const oauth = answer.oauthError.toLowerCase();
  const api = answer.apiStatus.toLowerCase();
  const reasons = answer.reasons.map((r) => r.toLowerCase());
  const all = [oauth, api, ...reasons].filter(Boolean);
  const rate = all.some((r) => RATE_HINTS.some((h) => r.includes(h)));
  if (tokenEndpoint) {
    if (oauth === "invalid_client" || oauth === "unauthorized_client") return "not_configured";
    if (oauth === "invalid_grant" || (status === 400 && oauth === "")) return "invalid_grant";
    if (status === 400) return "invalid_grant";
  }
  if (status === 401) return "token_revoked";
  if (status === 403) {
    if (rate) return "rate_limited";
    if (all.some((r) => PERMISSION_REASONS.has(r))) return "permission_denied";
    return "provider_refused";
  }
  if (status === 404 || status === 410) return "cursor_expired";
  if (status === 429) return "rate_limited";
  if (status === 408 || status === 504) return "timeout";
  if (status >= 500) return "provider_unavailable";
  return "bad_response";
}

export async function mapHttpError(
  res: Response,
  tokenEndpoint: boolean,
): Promise<MailProviderError> {
  const answer = await readErrorAnswer(res);
  const code = classifyError(res.status, answer, tokenEndpoint);
  return new MailProviderError(code, res.status, {
    reason: answer.reasons[0] ?? (answer.apiStatus || answer.oauthError || null),
    retryAfterSeconds: retryAfterSeconds(res.headers.get("retry-after")),
  });
}

/**
 * DP-366: retries of an idempotent read (GET) inside one call: at most `attempts` tries for a
 * transient failure (rate limit, 5xx, timeout, network), waiting base · 2^n with ±50 % jitter, or
 * the provider's Retry-After when it is short. A longer Retry-After, a permission or token
 * failure, or the caller's deadline ends the call at once (the worker's back-off takes over).
 * Writes (sending) are never retried here. Exported for tests (sleep, random).
 */
export const READ_RETRY = {
  attempts: 3,
  baseMs: 500,
  /** Retry-After up to this is waited in the call; longer is left to the worker's back-off. */
  maxInlineWaitMs: 10_000,
  sleep: (ms: number, signal: AbortSignal): Promise<void> =>
    new Promise((resolve) => {
      if (signal.aborted) return resolve();
      const t = setTimeout(resolve, ms);
      signal.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
    }),
  random: (): number => Math.random(),
};

/**
 * The wait before retry `n` (1-based), or null when the call should not wait. EMAIL-SETUP E3: a
 * rate or quota limit without a short Retry-After is not retried in the call — the provider counts
 * per minute, so a retry a second later only spends more of the quota; the worker's quota wait
 * takes over (ADR-032 D23).
 */
export function readRetryDelay(error: MailProviderError, n: number): number | null {
  if (!isTransient(error.code)) return null;
  if (error.retryAfterSeconds !== null) {
    const ms = error.retryAfterSeconds * 1000;
    return ms <= READ_RETRY.maxInlineWaitMs ? ms : null;
  }
  if (error.code === "rate_limited") return null;
  const base = READ_RETRY.baseMs * 2 ** (n - 1);
  return Math.round(base * (0.5 + READ_RETRY.random()));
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

/**
 * One GET with a JSON answer (bearer token). DP-366: a transient failure is tried again
 * (READ_RETRY); every other failure, and the last try, throws its reason code.
 */
export async function getJson(
  fetchImpl: FetchLike,
  url: string,
  accessToken: string,
  signal: AbortSignal,
  headers: Record<string, string> = {},
  meter?: UsageMeter,
  /** EMAIL-SETUP E3: the provider's cost of one request (Gmail quota units), per attempt. */
  units = 0,
): Promise<unknown> {
  for (let n = 1; ; n++) {
    try {
      if (meter) {
        meter.requests++;
        meter.units += units;
      }
      const res = await send(
        fetchImpl,
        url,
        {
          method: "GET",
          headers: {
            accept: "application/json",
            authorization: `Bearer ${accessToken}`,
            ...headers,
          },
        },
        signal,
      );
      if (!res.ok) throw await mapHttpError(res, false);
      return await readJson(res);
    } catch (error) {
      if (!(error instanceof MailProviderError) || n >= READ_RETRY.attempts || signal.aborted) {
        throw error;
      }
      const wait = readRetryDelay(error, n);
      if (wait === null) throw error;
      await READ_RETRY.sleep(wait, signal);
      if (signal.aborted) throw new MailProviderError("timeout");
    }
  }
}

/**
 * CRM R3: a JSON request with a bearer token (send, draft, reply). Answers the parsed body, or
 * null for an empty one (Graph `send` answers 202 without a body). A refused request throws the
 * mapped reason code; the caller decides what a refusal of a send means.
 */
export async function sendJson(
  fetchImpl: FetchLike,
  method: "POST" | "PATCH" | "DELETE",
  url: string,
  accessToken: string,
  body: unknown,
  signal: AbortSignal,
  headers: Record<string, string> = {},
): Promise<unknown> {
  const res = await send(
    fetchImpl,
    url,
    {
      method,
      headers: {
        accept: "application/json",
        authorization: `Bearer ${accessToken}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    signal,
  );
  if (!res.ok) throw await mapHttpError(res, false);
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new MailProviderError("bad_response", res.status);
  }
}

/**
 * CRM R3: what a refused send means. A 4xx answer means the e-mail did not leave: 400/404/413/
 * 415/422 → `message_rejected` (sending it again does not help), 403 → `scope_missing` (the
 * consent does not cover sending). A 5xx or no answer stays as it is: it may have left.
 */
export function sendRefusal(error: unknown): unknown {
  if (!(error instanceof MailProviderError)) return error;
  const s = error.status;
  if (s === 400 || s === 404 || s === 413 || s === 415 || s === 422) {
    return new MailProviderError("message_rejected", s);
  }
  if (s === 403 && error.code === "permission_denied") {
    return new MailProviderError("scope_missing", s);
  }
  return error;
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
