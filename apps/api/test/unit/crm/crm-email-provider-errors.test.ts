/**
 * DP-366: provider error answers of the e-mail integration, without a database — Google and
 * Microsoft Graph error bodies → reason codes (a 403 is a missing permission only when the
 * provider says so), Retry-After, the bounded in-call retries of reads with exponential back-off
 * and jitter, and the base retry of a failed run. The sync's outcomes (ERROR vs REAUTH_REQUIRED,
 * refresh on 401, resume without duplicates, times shown) run against the database in
 * leads.int.test.ts ("CRM-6 e-mail integration", DP-366 test).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  classifyError,
  getJson,
  mapHttpError,
  READ_RETRY,
  readRetryDelay,
  retryAfterSeconds,
  sendRefusal,
} from "../../../src/crm/email/providers/http.js";
import { GmailAdapter } from "../../../src/crm/email/providers/gmail.js";
import { MicrosoftAdapter } from "../../../src/crm/email/providers/microsoft.js";
import {
  isTransient,
  NO_LOOKUPS,
  MailProviderError,
  needsReauth,
} from "../../../src/crm/email/providers/types.js";
import { retrySecondsFor } from "../../../src/crm/email/sync-retry.js";

/** Not a credential: a placeholder made at run time (no literal for secret scanners). */
const FAKE_SECRET = "x".repeat(16);

/** Google's error body: `{ error: { code, message, status, errors: [{ reason, domain }] } }`. */
const google = (status: number, apiStatus: string, reason?: string, detailReason?: string) => ({
  error: {
    code: status,
    message: "Some human text that must never be kept (owner@example.test)",
    status: apiStatus,
    ...(reason ? { errors: [{ domain: "usageLimits", reason, message: "x" }] } : {}),
    ...(detailReason
      ? {
          details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: detailReason }],
        }
      : {}),
  },
});
/** Graph's error body: `{ error: { code, message } }`. */
const graph = (code: string) => ({ error: { code, message: "Human text (owner@example.test)" } });

const answer = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

describe("DP-366 classification of provider answers", () => {
  it.each([
    [
      "Google 403 rateLimitExceeded",
      403,
      google(403, "PERMISSION_DENIED", "rateLimitExceeded"),
      "rate_limited",
    ],
    [
      "Google 403 userRateLimitExceeded",
      403,
      google(403, "PERMISSION_DENIED", "userRateLimitExceeded"),
      "rate_limited",
    ],
    [
      "Google 403 quotaExceeded",
      403,
      google(403, "PERMISSION_DENIED", "quotaExceeded"),
      "rate_limited",
    ],
    [
      "Google 429 RESOURCE_EXHAUSTED",
      429,
      google(429, "RESOURCE_EXHAUSTED", "rateLimitExceeded"),
      "rate_limited",
    ],
    [
      "Google 403 insufficientPermissions",
      403,
      google(403, "PERMISSION_DENIED", "insufficientPermissions"),
      "permission_denied",
    ],
    [
      "Google 403 ACCESS_TOKEN_SCOPE_INSUFFICIENT",
      403,
      google(403, "PERMISSION_DENIED", undefined, "ACCESS_TOKEN_SCOPE_INSUFFICIENT"),
      "permission_denied",
    ],
    [
      "Google 403 accessNotConfigured (API off)",
      403,
      google(403, "PERMISSION_DENIED", "accessNotConfigured", "SERVICE_DISABLED"),
      "provider_refused",
    ],
    ["Google 403 without a reason", 403, google(403, "PERMISSION_DENIED"), "provider_refused"],
    [
      "Google 403 domainPolicy",
      403,
      google(403, "PERMISSION_DENIED", "domainPolicy"),
      "provider_refused",
    ],
    [
      "Google 500 backendError",
      500,
      google(500, "INTERNAL", "backendError"),
      "provider_unavailable",
    ],
    ["Google 503", 503, google(503, "UNAVAILABLE", "backendError"), "provider_unavailable"],
    [
      "Google 401 (expired access token)",
      401,
      google(401, "UNAUTHENTICATED", "authError"),
      "token_revoked",
    ],
    ["Graph 403 ErrorAccessDenied", 403, graph("ErrorAccessDenied"), "permission_denied"],
    [
      "Graph 403 Authorization_RequestDenied",
      403,
      graph("Authorization_RequestDenied"),
      "permission_denied",
    ],
    ["Graph 429 TooManyRequests", 429, graph("TooManyRequests"), "rate_limited"],
    ["Graph 403 ApplicationThrottled", 403, graph("ApplicationThrottled"), "rate_limited"],
    ["Graph 503 ServiceNotAvailable", 503, graph("ServiceNotAvailable"), "provider_unavailable"],
  ])("%s → %s", async (_name, status, body, code) => {
    const e = await mapHttpError(answer(status, body), false);
    expect(e.code).toBe(code);
    expect(e.status).toBe(status);
    // The provider's own code is kept for diagnosis; its message never is.
    expect(JSON.stringify({ ...e, message: e.message })).not.toMatch(/human text|example\.test/i);
  });

  it("keeps the provider's reason code (errors[].reason, else details, else status) — never text", async () => {
    expect(
      (
        await mapHttpError(
          answer(403, google(403, "PERMISSION_DENIED", "userRateLimitExceeded")),
          false,
        )
      ).reason,
    ).toBe("userRateLimitExceeded");
    expect(
      (
        await mapHttpError(
          answer(
            403,
            google(403, "PERMISSION_DENIED", undefined, "ACCESS_TOKEN_SCOPE_INSUFFICIENT"),
          ),
          false,
        )
      ).reason,
    ).toBe("ACCESS_TOKEN_SCOPE_INSUFFICIENT");
    expect((await mapHttpError(answer(403, google(403, "PERMISSION_DENIED")), false)).reason).toBe(
      "PERMISSION_DENIED",
    );
    expect((await mapHttpError(answer(403, graph("ErrorAccessDenied")), false)).reason).toBe(
      "ErrorAccessDenied",
    );
    // A reason that is not a plain code (spaces, an address) is not kept.
    expect(
      (await mapHttpError(answer(403, { error: { status: "bad value with spaces" } }), false))
        .reason,
    ).toBeNull();
    expect(await mapHttpError(new Response("<html>", { status: 502 }), false)).toMatchObject({
      code: "provider_unavailable",
      reason: null,
    });
  });

  it("token endpoint: a refused refresh token, the deployment's client, outages", async () => {
    expect(
      (
        await mapHttpError(
          answer(400, {
            error: "invalid_grant",
            error_description: "Token has been expired or revoked.",
          }),
          true,
        )
      ).code,
    ).toBe("invalid_grant");
    expect((await mapHttpError(answer(400, {}), true)).code).toBe("invalid_grant");
    expect((await mapHttpError(answer(401, { error: "invalid_client" }), true)).code).toBe(
      "not_configured",
    );
    expect((await mapHttpError(answer(400, { error: "unauthorized_client" }), true)).code).toBe(
      "not_configured",
    );
    expect((await mapHttpError(answer(503, {}), true)).code).toBe("provider_unavailable");
    expect((await mapHttpError(answer(429, {}), true)).code).toBe("rate_limited");
  });

  it("only a refused grant or a missing permission needs a new consent", () => {
    for (const c of ["invalid_grant", "token_revoked", "permission_denied"] as const) {
      expect(needsReauth(c), c).toBe(true);
    }
    for (const c of [
      "rate_limited",
      "provider_unavailable",
      "provider_refused",
      "timeout",
      "network_error",
      "not_configured",
      "bad_response",
    ] as const) {
      expect(needsReauth(c), c).toBe(false);
    }
    expect(
      ["rate_limited", "provider_unavailable", "timeout", "network_error"].every((c) =>
        isTransient(c as never),
      ),
    ).toBe(true);
    expect(isTransient("provider_refused")).toBe(false);
    expect(isTransient("permission_denied")).toBe(false);
  });

  it("a refused send: 403 rate limit stays a rate limit, a missing send permission is scope_missing", () => {
    expect(
      (sendRefusal(new MailProviderError("rate_limited", 403)) as MailProviderError).code,
    ).toBe("rate_limited");
    expect(
      (sendRefusal(new MailProviderError("permission_denied", 403)) as MailProviderError).code,
    ).toBe("scope_missing");
    expect(
      (sendRefusal(new MailProviderError("provider_refused", 403)) as MailProviderError).code,
    ).toBe("provider_refused");
  });

  it("classifyError is pure", () => {
    expect(
      classifyError(403, { oauthError: "", apiStatus: "", reasons: ["rateLimitExceeded"] }, false),
    ).toBe("rate_limited");
    expect(classifyError(403, { oauthError: "", apiStatus: "", reasons: [] }, false)).toBe(
      "provider_refused",
    );
  });
});

describe("DP-366 Retry-After", () => {
  it("reads seconds or an HTTP date, never negative, at most a day", () => {
    const now = Date.parse("2026-11-29T20:00:00Z");
    expect(retryAfterSeconds("120", now)).toBe(120);
    expect(retryAfterSeconds("0", now)).toBe(0);
    expect(retryAfterSeconds("Sun, 29 Nov 2026 20:01:30 GMT", now)).toBe(90);
    expect(retryAfterSeconds("Sun, 29 Nov 2026 19:00:00 GMT", now)).toBe(0);
    expect(retryAfterSeconds("999999999", now)).toBe(86_400);
    expect(retryAfterSeconds("soon", now)).toBeNull();
    expect(retryAfterSeconds(null, now)).toBeNull();
  });

  it("travels with the error", async () => {
    const e = await mapHttpError(
      answer(429, graph("TooManyRequests"), { "retry-after": "7" }),
      false,
    );
    expect(e).toMatchObject({
      code: "rate_limited",
      retryAfterSeconds: 7,
      reason: "TooManyRequests",
    });
  });

  it("a failed run waits at least Retry-After (capped at 6 h), else the code's own base", () => {
    expect(retrySecondsFor("rate_limited", null)).toBe(300);
    expect(retrySecondsFor("rate_limited", 30)).toBe(300);
    expect(retrySecondsFor("rate_limited", 1800)).toBe(1800);
    expect(retrySecondsFor("provider_unavailable", 99_999)).toBe(21_600);
    expect(retrySecondsFor("provider_refused", null)).toBe(900);
    expect(retrySecondsFor("timeout", null)).toBe(120);
  });
});

describe("DP-366 bounded retries of reads", () => {
  const saved = { ...READ_RETRY };
  let waits: number[];
  beforeEach(() => {
    waits = [];
    READ_RETRY.sleep = async (ms: number) => {
      waits.push(ms);
    };
    READ_RETRY.random = () => 0.5; // jitter factor 1.0
  });
  afterEach(() => Object.assign(READ_RETRY, saved));

  const scripted = (answers: (() => Response)[]) => {
    let n = 0;
    const urls: string[] = [];
    const fetchImpl = async (url: string) => {
      urls.push(url);
      const a = answers[Math.min(n, answers.length - 1)]!;
      n += 1;
      return a();
    };
    return { fetchImpl, urls, count: () => n };
  };
  const signal = () => new AbortController().signal;

  it("a transient failure then success: exponential back-off with jitter", async () => {
    const s = scripted([
      () => answer(503, google(503, "UNAVAILABLE", "backendError")),
      () => answer(504, {}),
      () => answer(200, { ok: 1 }),
    ]);
    expect(await getJson(s.fetchImpl, "https://gmail.googleapis.com/x", "AT", signal())).toEqual({
      ok: 1,
    });
    expect(s.count()).toBe(3);
    expect(waits).toEqual([500, 1000]);
    READ_RETRY.random = () => 0; // the lower end of the jitter
    expect(readRetryDelay(new MailProviderError("provider_unavailable", 503), 2)).toBe(500);
    READ_RETRY.random = () => 0.999;
    expect(readRetryDelay(new MailProviderError("provider_unavailable", 503), 3)).toBe(2998);
  });

  it("EMAIL-SETUP E3: a rate limit without Retry-After is not retried in the call", async () => {
    for (const reason of ["rateLimitExceeded", "userRateLimitExceeded"]) {
      const s = scripted([
        () => answer(403, google(403, "PERMISSION_DENIED", reason)),
        () => answer(200, { ok: 1 }),
      ]);
      await expect(
        getJson(s.fetchImpl, "https://gmail.googleapis.com/x", "AT", signal()),
      ).rejects.toMatchObject({ code: "rate_limited", reason, retryAfterSeconds: null });
      expect(s.count()).toBe(1);
    }
    expect(waits).toEqual([]);
  });

  it("honours a short Retry-After in the call", async () => {
    const s = scripted([
      () =>
        answer(429, google(429, "RESOURCE_EXHAUSTED", "rateLimitExceeded"), { "retry-after": "2" }),
      () => answer(200, { ok: 2 }),
    ]);
    expect(await getJson(s.fetchImpl, "https://gmail.googleapis.com/x", "AT", signal())).toEqual({
      ok: 2,
    });
    expect(waits).toEqual([2000]);
  });

  it("a long Retry-After ends the call at once (the worker's back-off waits)", async () => {
    const s = scripted([() => answer(429, graph("TooManyRequests"), { "retry-after": "120" })]);
    await expect(
      getJson(s.fetchImpl, "https://graph.microsoft.com/x", "AT", signal()),
    ).rejects.toMatchObject({
      code: "rate_limited",
      retryAfterSeconds: 120,
    });
    expect(s.count()).toBe(1);
    expect(waits).toEqual([]);
  });

  it("stops after the last attempt with the last reason", async () => {
    const s = scripted([() => answer(503, google(503, "UNAVAILABLE", "backendError"))]);
    await expect(
      getJson(s.fetchImpl, "https://gmail.googleapis.com/x", "AT", signal()),
    ).rejects.toMatchObject({
      code: "provider_unavailable",
      reason: "backendError",
    });
    expect(s.count()).toBe(READ_RETRY.attempts);
    expect(waits).toHaveLength(READ_RETRY.attempts - 1);
  });

  it("never retries a missing permission, a token refusal or another 403", async () => {
    for (const a of [
      () => answer(403, google(403, "PERMISSION_DENIED", "insufficientPermissions")),
      () => answer(401, google(401, "UNAUTHENTICATED", "authError")),
      () => answer(403, google(403, "PERMISSION_DENIED", "accessNotConfigured")),
      () => answer(404, {}),
    ]) {
      const s = scripted([a, () => answer(200, {})]);
      await expect(
        getJson(s.fetchImpl, "https://gmail.googleapis.com/x", "AT", signal()),
      ).rejects.toBeInstanceOf(MailProviderError);
      expect(s.count()).toBe(1);
    }
    expect(waits).toEqual([]);
  });

  it("stops when the caller's deadline passes", async () => {
    const c = new AbortController();
    READ_RETRY.sleep = async () => c.abort();
    const s = scripted([() => answer(503, {}), () => answer(200, {})]);
    await expect(
      getJson(s.fetchImpl, "https://gmail.googleapis.com/x", "AT", c.signal),
    ).rejects.toMatchObject({
      code: "timeout",
    });
    expect(s.count()).toBe(1);
  });

  it("Gmail (E3): a rate-limited message read ends the page; what was read is kept", async () => {
    let reads = 0;
    const fetchImpl = async (url: string) => {
      if (/\/profile$/.test(url)) return answer(200, { emailAddress: "a@b.test", historyId: "10" });
      if (/\/messages\?/.test(url)) return answer(200, { messages: [{ id: "m1" }] });
      reads += 1;
      return reads === 1
        ? answer(403, google(403, "PERMISSION_DENIED", "userRateLimitExceeded"))
        : answer(200, {
            id: "m1",
            threadId: "t1",
            labelIds: ["INBOX"],
            internalDate: String(Date.parse("2026-11-27T10:00:00Z")),
            payload: {
              mimeType: "text/plain",
              headers: [
                { name: "From", value: "x@y.test" },
                { name: "To", value: "a@b.test" },
                { name: "Subject", value: "S" },
                { name: "Message-ID", value: "<m1@y.test>" },
              ],
              body: { data: Buffer.from("hi").toString("base64url") },
            },
          });
    };
    const g = new GmailAdapter({ clientId: "gid-12345678", clientSecret: FAKE_SECRET }, fetchImpl);
    const scan = JSON.stringify({ v: 2, k: "scan", a: 1, b: 2, s: 0 });
    const e = await g
      .history("AT", scan, { pageSize: 50, lookups: NO_LOOKUPS }, { signal: signal() })
      .catch((x: unknown) => x);
    expect(e).toMatchObject({ code: "rate_limited", reason: "userRateLimitExceeded" });
    // The page's own position, nothing read yet: the worker waits and reads it again.
    expect((e as MailProviderError).partial).toMatchObject({
      messages: [],
      cursor: scan,
      more: true,
    });
    expect(reads).toBe(1);
    expect(waits).toHaveLength(0);
    const again = await g.history(
      "AT",
      scan,
      { pageSize: 50, lookups: NO_LOOKUPS },
      { signal: signal() },
    );
    expect(again.messages.map((m) => m.providerMessageId)).toEqual(["m1"]);
  });

  it("Graph: a missing permission is not retried and needs a new consent", async () => {
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      return answer(403, graph("ErrorAccessDenied"));
    };
    const m = new MicrosoftAdapter(
      { clientId: "mid-12345678", clientSecret: FAKE_SECRET, tenant: "organizations" },
      fetchImpl,
    );
    const e = await m
      .current(
        "AT",
        null,
        { pageSize: 50, historyFrom: new Date(), lookups: NO_LOOKUPS },
        { signal: signal() },
      )
      .catch((x: unknown) => x);
    expect(e).toMatchObject({ code: "permission_denied", reason: "ErrorAccessDenied" });
    expect(needsReauth((e as MailProviderError).code)).toBe(true);
    expect(calls).toBe(1);
  });
});
