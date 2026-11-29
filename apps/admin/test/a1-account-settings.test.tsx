// A1 (DP-117, ADR-033): Settings → Account — the page renders the caller's own account (profile,
// roles, authenticator, recovery codes left, password date, signed-in devices) in English and
// Turkish, warns when few recovery codes are left, names devices without the raw user agent, and
// the browser client asks for an authenticator code only when the API requires a fresh step-up.
// The API decides every change (tests in apps/api staff-auth.int.test.ts).
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StaffAccountResponse, StaffSessionListResponse } from "@dream/contracts";
import { LocaleProvider } from "../components/i18n/locale-provider";
import type { AdminLocale } from "../lib/i18n/config";
import { en } from "../lib/i18n/messages/en";
import { tr } from "../lib/i18n/messages/tr";

const ui = vi.hoisted(() => ({ locale: "en" as AdminLocale }));
const reads = new Map<string, unknown>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (name === "dp-admin-locale" ? { value: ui.locale } : undefined),
    has: () => false,
  }),
  headers: async () => new Headers(),
}));
vi.mock("../lib/server-api", () => ({
  serverRead: async (p: string, schema: { parse(v: unknown): unknown }) => {
    if (!reads.has(p)) return { ok: false, status: 500, code: "INTERNAL" };
    return { ok: true, data: schema.parse(reads.get(p)) };
  },
}));
vi.mock("../lib/server-session", () => ({
  requireStaffSession: async () => ({ user: { id: ME }, features: { aiCenter: false } }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => undefined, refresh: () => undefined, back: () => undefined }),
  usePathname: () => "/settings",
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

const ME = "0190f3a0-0000-7000-8000-000000009100";
const BV = "0190f3a0-0000-7000-8000-000000000001";
const S1 = "0190f3a0-0000-7000-8000-000000000701";
const S2 = "0190f3a0-0000-7000-8000-000000000702";

const { default: SettingsPage } = await import("../app/(console)/settings/page");
const { deviceName } = await import("../components/account/account-security");
const client = await import("../lib/account-client");
const { NAV_ITEMS } = await import("../lib/navigation");

const ACCOUNT = (over: Partial<StaffAccountResponse["mfa"]> = {}): StaffAccountResponse => ({
  user: {
    id: ME,
    email: "mira.manager@fixture.invalid",
    displayName: "Mira Manager",
    createdAt: "2026-11-10T09:00:00.000Z",
  },
  passwordUpdatedAt: "2026-11-20T10:00:00.000Z",
  mfa: {
    enrolledAt: "2026-11-10T09:05:00.000Z",
    recoveryCodesRemaining: 8,
    recoveryCodesTotal: 10,
    ...over,
  },
  roles: [
    {
      key: "sales_crm_user",
      scopeType: "SITE",
      site: { id: BV, key: "BV", name: "Dream Petroleum BV" },
      expiresAt: null,
    },
    { key: "system_owner", scopeType: "PLATFORM", site: null, expiresAt: null },
  ],
});
const CHROME_MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";
const SESSIONS: StaffSessionListResponse = {
  items: [
    {
      id: S1,
      createdAt: "2026-11-29T08:00:00.000Z",
      lastSeenAt: "2026-11-29T09:00:00.000Z",
      ipPrefix: "203.0.113.0/24",
      userAgent: CHROME_MAC,
      current: true,
    },
    {
      id: S2,
      createdAt: "2026-11-28T08:00:00.000Z",
      lastSeenAt: "2026-11-28T18:00:00.000Z",
      ipPrefix: null,
      userAgent: null,
      current: false,
    },
  ],
};

async function render(locale: AdminLocale = "en"): Promise<string> {
  ui.locale = locale;
  const node = (await SettingsPage()) as ReactElement;
  return renderToStaticMarkup(<LocaleProvider locale={locale}>{node}</LocaleProvider>);
}

afterEach(() => {
  reads.clear();
  ui.locale = "en";
  vi.unstubAllGlobals();
});

describe("A1 Settings → Account", () => {
  it("shows the own profile, roles, authenticator, recovery codes left, password and devices", async () => {
    reads.set("/api/v1/auth/staff/account", ACCOUNT());
    reads.set("/api/v1/auth/staff/sessions", SESSIONS);
    const out = await render();
    for (const text of [
      "Account settings",
      "Mira Manager",
      "mira.manager@fixture.invalid",
      "Sales / CRM User",
      "Authenticator set up",
      "8 of 10 recovery codes left",
      "Create new recovery codes",
      "Change password",
      "Last changed",
      "Signed-in devices",
      "Chrome · macOS",
      "This device",
      "Unknown browser",
      "Network 203.0.113.0/24",
      "Sign out all other devices",
    ]) {
      expect(out, text).toContain(text);
    }
    // The raw user agent string is never shown.
    expect(out).not.toContain("AppleWebKit");
    expect(out).not.toContain("God Mode");
    // Three password fields with the browser's password manager hints; no code field until asked.
    expect(out.match(/type="password"/g)).toHaveLength(3);
    expect(out).not.toContain('autocomplete="one-time-code"');
    expect(out).not.toContain("Few recovery codes are left");
  });

  it("warns when few or no recovery codes are left", async () => {
    reads.set("/api/v1/auth/staff/account", ACCOUNT({ recoveryCodesRemaining: 2 }));
    reads.set("/api/v1/auth/staff/sessions", { items: [SESSIONS.items[0]] });
    const low = await render();
    expect(low).toContain("Few recovery codes are left");
    expect(low).toContain("No other device is signed in.");
    expect(low).not.toContain("Sign out all other devices");
    reads.set("/api/v1/auth/staff/account", ACCOUNT({ recoveryCodesRemaining: 0 }));
    expect(await render()).toContain("No recovery code is left");
  });

  it("is in Turkish", async () => {
    reads.set("/api/v1/auth/staff/account", ACCOUNT());
    reads.set("/api/v1/auth/staff/sessions", SESSIONS);
    const out = await render("tr");
    for (const text of [
      "Hesap ayarları",
      "Parola",
      "Mevcut parola",
      "Yeni parola",
      "Parolayı değiştir",
      "Oturum açık cihazlar",
      "Bu cihaz",
      "Diğer tüm cihazlarda oturumu kapat",
      "Doğrulayıcı ve kurtarma kodları",
      "10 kurtarma kodundan 8 tanesi kaldı",
      "Yeni kurtarma kodları oluştur",
      "Tüm siteler",
    ]) {
      expect(out, text).toContain(text);
    }
    expect(out).not.toContain("Change password");
    expect(out).not.toContain("God Mode");
  });

  it("says when the account cannot be loaded", async () => {
    expect(await render()).toContain("Your account could not be loaded");
  });

  it("is a ready section of the navigation", () => {
    expect(NAV_ITEMS.find((i) => i.href === "/settings")?.ready).toBe(true);
  });

  it("has every message in both languages, without God Mode", () => {
    expect(Object.keys(tr.account).sort()).toEqual(Object.keys(en.account).sort());
    expect(JSON.stringify(en.account)).not.toContain("God Mode");
    expect(JSON.stringify(tr.account)).not.toContain("God Mode");
  });
});

describe("A1 device names", () => {
  it("names browser and system, never the raw string", () => {
    expect(deviceName(CHROME_MAC)).toBe("Chrome · macOS");
    expect(
      deviceName(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
      ),
    ).toBe("Safari · iOS");
    expect(
      deviceName(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36 Edg/141.0",
      ),
    ).toBe("Edge · Windows");
    expect(
      deviceName("Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0"),
    ).toBe("Firefox · Linux");
    expect(deviceName("curl/8.0")).toBeNull();
    expect(deviceName(null)).toBeNull();
  });
});

describe("A1 account client", () => {
  it("tells a step-up request apart from a wrong current password and a weak password", async () => {
    const answers = [
      {
        status: 403,
        body: {
          error: { code: "AUTH_STEP_UP_REQUIRED", message: "x", requestId: "r", details: [] },
        },
      },
      {
        status: 401,
        body: {
          error: { code: "AUTH_INVALID_CREDENTIALS", message: "x", requestId: "r", details: [] },
        },
      },
      {
        status: 422,
        body: {
          error: {
            code: "AUTH_PASSWORD_POLICY",
            message: "x",
            requestId: "r",
            details: ["too_short", "breached"],
          },
        },
      },
      { status: 204, body: null },
    ];
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const a = answers.shift()!;
      return new Response(a.body ? JSON.stringify(a.body) : null, { status: a.status });
    });
    expect(await client.changePasswordDetailed("old", "new")).toMatchObject({
      ok: false,
      stepUp: true,
    });
    expect(await client.changePasswordDetailed("old", "new")).toMatchObject({
      ok: false,
      kind: "credentials",
    });
    expect(await client.changePasswordDetailed("old", "new")).toMatchObject({
      ok: false,
      kind: "policy",
      rules: ["too_short", "breached"],
    });
    expect(await client.changePasswordDetailed("old", "new")).toEqual({ ok: true });
    expect(calls[0]!.url).toBe("/api/v1/auth/staff/password/change");
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({
      currentPassword: "old",
      newPassword: "new",
    });
  });

  it("signs out one own device with DELETE and the others with a POST", async () => {
    const calls: { url: string; method: string }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, method: String(init.method) });
      return new Response(null, { status: 204 });
    });
    expect(await client.signOutDevice(S2)).toEqual({ ok: true, data: undefined });
    expect(await client.signOutOtherDevices()).toMatchObject({ ok: true });
    expect(calls).toEqual([
      { url: `/api/v1/auth/staff/sessions/${S2}`, method: "DELETE" },
      { url: "/api/v1/auth/staff/sessions/revoke-others", method: "POST" },
    ]);
  });
});
