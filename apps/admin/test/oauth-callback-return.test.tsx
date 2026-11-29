// DP-365: the OAuth return of the e-mail (CRM-6) and calendar (CRM R2) integrations. The provider
// sends the browser back with a cross-site top-level navigation: the SameSite=Strict session
// cookie is not sent on it. Before the fix proxy.ts redirected the callback to /login, dropping
// `code` and `state`, and /login (now same-site, with the cookie) went on to /: the connection was
// lost. Covered here: the request the browser really sends (no cookie, Sec-Fetch-Site:
// cross-site, Referer of the provider) passes the proxy with its query; only the two exact paths
// are exempt; the pages render only the frame without reading the session; the browser takes the
// values off the address bar before posting them same-origin; a 401 is shown as "signed out", never
// as a success; the headers keep the code out of a Referer and a cache.
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ADMIN_CRM_CALENDAR_SYNC_API,
  ADMIN_CRM_EMAIL_API,
  ADMIN_SESSION_COOKIE,
} from "@dream/contracts";
import { LocaleProvider } from "../components/i18n/locale-provider";
import type { AdminLocale } from "../lib/i18n/config";
import type { OAuthPostResult, OAuthReturnBody } from "../lib/oauth-return";

const ui = vi.hoisted(() => ({ locale: "en" as AdminLocale, sessionReads: 0 }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (name === "dp-admin-locale" ? { value: ui.locale } : undefined),
    has: () => false,
  }),
  headers: async () => new Headers(),
}));
// The callback pages must never ask for the session: the cross-site request has no cookie.
vi.mock("../lib/server-session", () => ({
  requireStaffSession: async () => {
    ui.sessionReads += 1;
    throw new Error("NEXT_REDIRECT /login");
  },
  getStaffSession: async () => {
    ui.sessionReads += 1;
    return null;
  },
}));

const { proxy } = await import("../proxy");
const { isPublicPath, needsLoginRedirect, OAUTH_CALLBACK_PATHS } =
  await import("../lib/route-guard");
const { finishOAuthReturn, takeOAuthParams } = await import("../lib/oauth-return");
const emailClient = await import("../lib/crm-email-client");
const calendarClient = await import("../lib/crm-calendar-sync-client");
const { default: EmailCallbackPage } =
  await import("../app/(oauth-return)/crm/email/callback/page");
const { default: CalendarCallbackPage } =
  await import("../app/(oauth-return)/crm/calendar/callback/page");
const { default: nextConfig } = await import("../next.config");
const { CREDENTIAL_LINK_HEADERS, OAUTH_CALLBACK_HEADER_PATHS } =
  await import("../lib/security-headers");

const ADMIN = "https://localhost:3114";
const STATE = "s".repeat(43);
const CODE = "4/0AVGzR1-provider-code";
const CALLBACKS = [
  { name: "e-mail", path: "/crm/email/callback", provider: "https://accounts.google.com/" },
  {
    name: "calendar",
    path: "/crm/calendar/callback",
    provider: "https://login.microsoftonline.com/",
  },
] as const;

function html(node: ReactElement, locale: AdminLocale = "en"): string {
  return renderToStaticMarkup(<LocaleProvider locale={locale}>{node}</LocaleProvider>);
}

/** The provider's redirect as the browser sends it: top-level, cross-site, no Strict cookie. */
function providerReturn(path: string, referer: string, cookie?: string): NextRequest {
  const headers = new Headers({
    "sec-fetch-site": "cross-site",
    "sec-fetch-mode": "navigate",
    "sec-fetch-dest": "document",
    referer,
  });
  if (cookie) headers.set("cookie", cookie);
  return new NextRequest(`${ADMIN}${path}?state=${STATE}&code=${encodeURIComponent(CODE)}`, {
    headers,
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  ui.locale = "en";
  ui.sessionReads = 0;
});

describe("DP-365 proxy: the provider's cross-site return", () => {
  it.each(CALLBACKS)(
    "lets the $name callback through without the session cookie, code and state kept",
    ({ path, provider }) => {
      const res = proxy(providerReturn(path, provider));
      expect(res.status).toBe(200);
      expect(res.headers.get("location")).toBeNull();
      expect(res.headers.get("x-middleware-next")).toBe("1");
      // The proxy does not rewrite the URL: the browser keeps the query for the page.
      expect(res.headers.get("x-middleware-rewrite")).toBeNull();
    },
  );

  it.each(CALLBACKS)("the $name callback with the cookie passes the same way", ({ path }) => {
    const res = proxy(
      providerReturn(path, "https://accounts.google.com/", `${ADMIN_SESSION_COOKIE}=x`),
    );
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });

  it("before the fix this is what happened: /login without the query (shown on a console path)", () => {
    const res = proxy(providerReturn("/crm/email", "https://accounts.google.com/"));
    expect(res.status).toBe(307);
    const to = new URL(res.headers.get("location") ?? "");
    expect(to.pathname).toBe("/login");
    expect(to.search).toBe("");
  });

  it("keeps every other console page behind the sign-in, look-alikes included", () => {
    for (const path of [
      "/",
      "/crm",
      "/crm/email",
      "/crm/email/compose",
      "/crm/email/messages/x",
      "/crm/calendar",
      "/crm/calendar/new",
      "/crm/email/callback/x",
      "/crm/email/callback/",
      "/crm/email/callbacks",
      "/crm/email/callback-admin",
      "/crm/calendar/callback/extra",
      "/crm/calendar/callbackx",
      "/crm/Email/callback",
      "/crm/callback",
      "/callback",
      "/staff",
      "/owner",
    ]) {
      expect(needsLoginRedirect(path, false), path).toBe(true);
      expect(isPublicPath(path), path).toBe(false);
      const res = proxy(providerReturn(path, "https://accounts.google.com/"));
      expect(res.status, path).toBe(307);
      // (NextRequest keeps a trailing slash in the test; Next.js itself strips it first.)
      expect(new URL(res.headers.get("location") ?? "").pathname, path).toMatch(/^\/login\/?$/);
    }
  });

  it("exempts exactly the two registered redirect URIs", () => {
    expect([...OAUTH_CALLBACK_PATHS].sort()).toEqual([
      "/crm/calendar/callback",
      "/crm/email/callback",
    ]);
    for (const { path } of CALLBACKS) {
      expect(isPublicPath(path)).toBe(true);
      expect(needsLoginRedirect(path, false)).toBe(false);
    }
  });
});

describe("DP-365 callback pages", () => {
  it("render only the frame, never read the session and carry no code (EN and TR)", async () => {
    const email = html(await EmailCallbackPage());
    expect(email).toContain("Connecting your mailbox");
    expect(email).toContain("Finishing the connection");
    const calendar = html(await CalendarCallbackPage());
    expect(calendar).toContain("Connecting your calendar");
    ui.locale = "tr";
    expect(html(await EmailCallbackPage(), "tr")).toContain("Posta kutunuz bağlanıyor");
    expect(html(await CalendarCallbackPage(), "tr")).toContain("Takviminiz bağlanıyor");
    for (const out of [email, calendar]) {
      expect(out).not.toMatch(/<form|code=|state=/);
      expect(out).not.toContain(CODE);
    }
    expect(ui.sessionReads).toBe(0);
  });

  it("send no Referer and are never cached; frame protection stays on every path", async () => {
    const rules = await nextConfig.headers!();
    expect([...OAUTH_CALLBACK_HEADER_PATHS].sort()).toEqual([...OAUTH_CALLBACK_PATHS].sort());
    for (const { path } of CALLBACKS) {
      expect(rules.find((r) => r.source === path)?.headers).toEqual([...CREDENTIAL_LINK_HEADERS]);
    }
    const all = rules.find((r) => r.source === "/:path*")?.headers ?? [];
    expect(all.map((h) => h.key)).toEqual(["Content-Security-Policy", "X-Frame-Options"]);
  });
});

describe("DP-365 browser: taking the values and finishing", () => {
  const where = (search: string) => ({ pathname: "/crm/email/callback", search });

  it("clears the address bar before anything else and passes on state and code", () => {
    const calls: unknown[][] = [];
    const history = { replaceState: (...a: unknown[]) => calls.push(a) };
    expect(takeOAuthParams(where(`?state=${STATE}&code=${CODE}`), history)).toEqual({
      state: STATE,
      code: CODE,
    });
    expect(calls).toEqual([[null, "", "/crm/email/callback"]]);
  });

  it("passes on a provider's refusal, bounds the lengths, and clears the address even when nothing fits", () => {
    const calls: unknown[][] = [];
    const history = { replaceState: (...a: unknown[]) => calls.push(a) };
    expect(takeOAuthParams(where(`?state=${STATE}&error=access_denied`), history)).toEqual({
      state: STATE,
      error: "access_denied",
    });
    const long = takeOAuthParams(
      where(`?state=${"a".repeat(500)}&code=${"c".repeat(5000)}`),
      history,
    );
    expect(long?.state).toHaveLength(200);
    expect(long?.code).toHaveLength(4096);
    // Missing state, or neither code nor error: not a provider's return.
    for (const search of ["", `?code=${CODE}`, `?state=${STATE}`, "?state=&code=x"]) {
      expect(takeOAuthParams(where(search), history), search).toBeNull();
    }
    expect(calls).toHaveLength(6);
    for (const c of calls) expect(c[2]).toBe("/crm/email/callback");
  });

  it("posts once; 401 is 'signed out', a refusal is a failure, nothing without a provider's values", async () => {
    let posts = 0;
    const post =
      (r: { ok: true; data: string } | { ok: false; status: number; message: string }) =>
      async () => {
        posts += 1;
        return r;
      };
    expect(await finishOAuthReturn(null, post({ ok: true, data: "x" }))).toEqual({
      kind: "missing",
    });
    expect(posts).toBe(0);
    const body = { state: STATE, code: CODE };
    expect(
      await finishOAuthReturn(body, post({ ok: false, status: 401, message: "Please sign in." })),
    ).toEqual({ kind: "signed_out" });
    expect(
      await finishOAuthReturn(body, post({ ok: false, status: 409, message: "Expired." })),
    ).toEqual({ kind: "failed", message: "Expired." });
    expect(await finishOAuthReturn(body, post({ ok: true, data: "x" }))).toEqual({
      kind: "done",
      data: "x",
    });
    expect(posts).toBe(3);
  });

  const refusal = (status: number, code: string, rule?: string) =>
    new Response(
      JSON.stringify({
        error: {
          code,
          message: "x",
          requestId: "r",
          details: rule ? [{ path: "state", rule }] : [],
        },
      }),
      { status },
    );

  it.each([
    {
      name: "e-mail",
      url: `${ADMIN_CRM_EMAIL_API}/callback`,
      post: (b: OAuthReturnBody): Promise<OAuthPostResult<unknown>> => emailClient.finishConnect(b),
    },
    {
      name: "calendar",
      url: `${ADMIN_CRM_CALENDAR_SYNC_API}/callback`,
      post: (b: OAuthReturnBody): Promise<OAuthPostResult<unknown>> =>
        calendarClient.finishCalendarConnect(b),
    },
  ])(
    "the $name client posts same-origin with the cookie; no session → signed out; used or expired state → refused",
    async ({ url, post }) => {
      const seen: { url: string; init: RequestInit }[] = [];
      const answers = [
        refusal(401, "AUTH_SESSION_REQUIRED"),
        refusal(409, "CONFLICT_STATE", "oauth_state_invalid"),
      ];
      vi.stubGlobal("fetch", async (u: string, init: RequestInit) => {
        seen.push({ url: u, init });
        return answers.shift() ?? refusal(500, "INTERNAL");
      });
      const body = { state: STATE, code: CODE };
      expect(await finishOAuthReturn(body, post)).toEqual({ kind: "signed_out" });
      const refused = await finishOAuthReturn(body, post);
      expect(refused.kind).toBe("failed");
      expect(refused.kind === "failed" ? refused.message : "").toMatch(
        /expired|already used|no longer valid/i,
      );
      expect(seen).toHaveLength(2);
      for (const s of seen) {
        // A relative URL: same origin as the page, so the browser sends the Strict cookie.
        expect(s.url).toBe(url);
        expect(s.url.startsWith("/api/")).toBe(true);
        expect(s.init.method).toBe("POST");
        expect(s.init.credentials).toBe("same-origin");
        expect(JSON.parse(String(s.init.body))).toEqual(body);
      }
    },
  );

  it("has the signed-out texts in English and Turkish", async () => {
    const { createTranslator } = await import("../lib/i18n/translate");
    const en = createTranslator("en");
    const tr = createTranslator("tr");
    expect(en("crmEmail.callback.signedOut")).toMatch(/not signed in.*not connected/);
    expect(en("crmCalendarSync.callback.signedOut")).toMatch(/not signed in.*not connected/);
    expect(tr("crmEmail.callback.signedOut")).toMatch(/oturumunuz açık değil.*bağlanmadı/i);
    expect(tr("crmCalendarSync.callback.signedOut")).toMatch(/oturumunuz açık değil.*bağlanmadı/i);
    expect(tr("crmEmail.callback.signIn")).toBe("Oturum aç");
  });
});
