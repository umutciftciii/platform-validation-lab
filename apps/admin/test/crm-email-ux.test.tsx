// CRM-EMAIL-UX (ADR-032 D26): CRM → E-mail with four tabs — Inbox, Sent, Accounts, Settings.
// Settings is the system owner's single place for the platform's e-mail set-up (encryption key,
// OAuth applications, send policy, diagnosis); the old addresses lead to the right tab; the
// encryption panel never shows a key, only short fingerprints; staff never see the Settings tab.
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EMAIL_INTEGRATIONS_API,
  EMAIL_KEYRING_API,
  EMAIL_SEND_POLICY_API,
  type EmailIntegrationsResponse,
  type EmailKeyringStatus,
  type EmailSendPolicyResponse,
} from "@dream/contracts";
import { LocaleProvider } from "../components/i18n/locale-provider";
import type { AdminLocale } from "../lib/i18n/config";

const ui = vi.hoisted(() => ({
  locale: "en" as AdminLocale,
  emailTracking: true,
  owner: true,
}));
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
    if (!reads.has(p)) return { ok: false, status: 404, code: "NOT_FOUND" };
    return { ok: true, data: schema.parse(reads.get(p)) };
  },
}));
vi.mock("../lib/server-session", () => ({
  requireStaffSession: async () => ({
    user: { id: "0190f3a0-0000-7000-8000-000000009100" },
    isSystemOwner: ui.owner,
    features: { aiCenter: false, emailTracking: ui.emailTracking },
  }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
  usePathname: () => "/crm/email/configuration",
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  },
}));

const AT = "2026-12-07T09:00:00.000Z";

const INTEGRATIONS: EmailIntegrationsResponse = {
  transport: "off",
  moduleEnabled: false,
  keyringReady: true,
  setupProblems: [],
  redirectUri: "https://admin.dream.test/crm/email/callback",
  redirectLocalhostHost: null,
  providers: [
    {
      provider: "GMAIL",
      source: "none",
      configured: false,
      problems: [],
      stored: null,
      environmentConfigured: false,
    },
    {
      provider: "MICROSOFT",
      source: "none",
      configured: false,
      problems: [],
      stored: null,
      environmentConfigured: false,
    },
  ],
};

const POLICY: EmailSendPolicyResponse = {
  mode: "TEST",
  version: null,
  updatedAt: null,
  updatedBy: null,
  entries: [],
  transport: "off",
};

const READY: EmailKeyringStatus = {
  state: "ready",
  source: "environment",
  current: 1,
  versions: [
    {
      version: 1,
      source: "environment",
      fingerprint: "0a1b-2c3d-4e5f",
      current: true,
      withdrawn: false,
      addedAt: null,
      origin: null,
      records: 0,
    },
  ],
  store: { configured: true, writable: true, present: false, problem: null },
  records: { total: 0, notCurrent: 0, unknownVersion: 0 },
  transport: "off",
  restartRequired: false,
  canSetUp: false,
  canRotate: true,
  canRollBack: false,
};

const MISSING: EmailKeyringStatus = {
  ...READY,
  state: "missing",
  source: "none",
  current: null,
  versions: [],
  canSetUp: true,
  canRotate: false,
};

function html(node: ReactElement, locale: AdminLocale = "en"): string {
  return renderToStaticMarkup(<LocaleProvider locale={locale}>{node}</LocaleProvider>);
}

const { default: ConfigurationPage } =
  await import("../app/(console)/crm/email/configuration/page");
const { default: LegacySettings } = await import("../app/(console)/crm/email/settings/page");
const { default: LegacyIntegrations } =
  await import("../app/(console)/owner/email-integrations/page");
const { default: LegacySending } = await import("../app/(console)/owner/email-sending/page");
const { EmailTabs, emailTabsFor } = await import("../components/crm/email-tabs");
const { keyringSetupState } = await import("../lib/email-setup-state");
const { createTranslator } = await import("../lib/i18n/translate");
const { en } = await import("../lib/i18n/messages/en");
const { tr } = await import("../lib/i18n/messages/tr");

const configuration = async (keyring: EmailKeyringStatus = READY, locale: AdminLocale = "en") => {
  ui.locale = locale;
  reads.set(EMAIL_INTEGRATIONS_API, INTEGRATIONS);
  reads.set(EMAIL_SEND_POLICY_API, POLICY);
  reads.set(EMAIL_KEYRING_API, keyring);
  return html(await ConfigurationPage(), locale);
};

afterEach(() => {
  reads.clear();
  ui.locale = "en";
  ui.emailTracking = true;
  ui.owner = true;
});

describe("CRM-EMAIL-UX the e-mail tabs", () => {
  it("shows Settings to the system owner only, and the mail tabs only while the module is on", () => {
    expect(emailTabsFor(true, true)).toEqual(["inbox", "sent", "accounts", "settings"]);
    expect(emailTabsFor(false, true)).toEqual(["inbox", "sent", "accounts"]);
    // The owner prepares the set-up before switching the module on.
    expect(emailTabsFor(true, false)).toEqual(["settings"]);
    expect(emailTabsFor(false, false)).toEqual([]);
  });

  it("marks the current tab and links each to its own address", () => {
    const t = createTranslator("en");
    const out = html(<EmailTabs current="accounts" t={t} isOwner moduleOn />);
    expect(out).toContain('aria-label="E-mail sections"');
    expect(out).toMatch(/<a aria-current="page"[^>]*href="\/crm\/email\/accounts"/);
    for (const href of ["/crm/email/inbox", "/crm/email/sent", "/crm/email/configuration"]) {
      expect(out).toContain(`href="${href}"`);
    }
    const staff = html(<EmailTabs current="inbox" t={t} isOwner={false} moduleOn />);
    expect(staff).not.toContain("/crm/email/configuration");
    // A single tab that is the page itself is not drawn.
    expect(html(<EmailTabs current="settings" t={t} isOwner moduleOn={false} />)).toBe("");
  });
});

describe("CRM-EMAIL-UX old addresses", () => {
  it("lead to the right tab and section", () => {
    expect(() => LegacySettings()).toThrow("NEXT_REDIRECT /crm/email/accounts");
    expect(() => LegacyIntegrations()).toThrow("NEXT_REDIRECT /crm/email/configuration#providers");
    expect(() => LegacySending()).toThrow("NEXT_REDIRECT /crm/email/configuration#sending");
  });
});

describe("CRM-EMAIL-UX Settings (system owner)", () => {
  it("lists the set-up steps with Ready / Missing / Not connected and one section each", async () => {
    const out = await configuration();
    expect(out).toContain("Set-up");
    for (const id of ["encryption", "providers", "redirect", "sending", "diagnostics"]) {
      expect(out).toContain(`id="${id}"`);
    }
    expect(out).toContain('id="provider-gmail"');
    expect(out).toContain('id="provider-microsoft"');
    expect(out).toContain('href="#encryption"');
    expect(out).toContain("Ready");
    expect(out).toContain("Not connected");
    // The module is off and the transport off: said once, without values.
    expect(out).toContain("The server does not connect to Google or Microsoft yet");
    expect(out).toContain("it is not changed from this screen");
    // The send policy stays in test mode; live is never switched on from here by itself.
    expect(out).toContain("Switch to live mode");
    expect(out).toContain("IMAP / SMTP accounts need no platform application");
  });

  it("shows the keyring: version, source, fingerprint — never a key", async () => {
    const out = await configuration();
    expect(out).toContain("Version 1 encrypts new secrets (server environment).");
    expect(out).toContain("0a1b-2c3d-4e5f");
    expect(out).toContain("Encrypts");
    expect(out).toContain("Check the key");
    expect(out).toContain("Rotate the key");
    expect(out).not.toContain("Set up the encryption key");
    expect(out).not.toMatch(/[A-Za-z0-9_-]{43}/);
  });

  it("offers the first set-up only when no key exists", async () => {
    const out = await configuration(MISSING);
    expect(out).toContain("No encryption key is set up yet.");
    expect(out).toContain("Set up the encryption key");
    expect(out).toContain("Create on the server (recommended)");
    expect(out).toContain("Enter my own key");
    expect(out).not.toContain("Rotate the key");
    expect(out).toContain("Missing");
  });

  it("says when the protected key store is missing, damaged or the API must restart", async () => {
    const noStore = await configuration({
      ...READY,
      store: { configured: false, writable: false, present: false, problem: null },
      canRotate: false,
    });
    expect(noStore).toContain("The protected key store is not set up on this server.");
    expect(noStore).toContain("DP_EMAIL_KEYRING_DIR");
    const damaged = await configuration({
      ...READY,
      store: { configured: true, writable: true, present: true, problem: "malformed" },
    });
    expect(damaged).toContain("The protected key file is damaged; its keys are not used.");
    const restart = await configuration({ ...READY, restartRequired: true });
    expect(restart).toContain("after the API is restarted once");
    const unknown = await configuration({
      ...READY,
      records: { total: 3, notCurrent: 3, unknownVersion: 3 },
    });
    expect(unknown).toContain("3 encrypted record(s) use a key version that is not available.");
    expect(unknown).toContain("Faulty");
  });

  it("offers resuming a re-encryption and rolling a rotation back when the server allows it", async () => {
    const out = await configuration({
      ...READY,
      source: "both",
      current: 2,
      versions: [
        { ...READY.versions[0]!, current: false },
        {
          version: 2,
          source: "file",
          fingerprint: "9f8e-7d6c-5b4a",
          current: true,
          withdrawn: false,
          addedAt: AT,
          origin: "generated",
          records: 1,
        },
      ],
      records: { total: 2, notCurrent: 1, unknownVersion: 0 },
      canRollBack: true,
    });
    expect(out).toContain("Decrypts only");
    expect(out).toContain("Re-encrypt remaining records (1)");
    expect(out).toContain("Roll back version 2");
  });

  it("is translated into Turkish", async () => {
    const out = await configuration(MISSING, "tr");
    for (const text of [
      "Ayarlar",
      "Kurulum",
      "Şifreleme",
      "Sağlayıcılar",
      "Gönderim",
      "Tanılama",
      "Eksik",
      "Bağlı değil",
      "Şifreleme anahtarını kur",
      "Sunucuda oluştur (önerilen)",
    ]) {
      expect(out, text).toContain(text);
    }
  });

  it("does not exist for staff, even with the module on; is reachable for the owner with it off", async () => {
    ui.owner = false;
    await expect(configuration()).rejects.toThrow("NEXT_NOT_FOUND");
    ui.owner = true;
    ui.emailTracking = false;
    const out = await configuration();
    expect(out).toContain('id="encryption"');
    // An owner API answering 404 / 403 is a 404 here too.
    reads.delete(EMAIL_KEYRING_API);
    await expect(ConfigurationPage()).rejects.toThrow("NEXT_NOT_FOUND");
  });
});

describe("CRM-EMAIL-UX set-up words", () => {
  it("maps the keyring to Ready / Missing / Faulty", () => {
    expect(keyringSetupState(READY)).toBe("ready");
    expect(keyringSetupState(MISSING)).toBe("missing");
    expect(keyringSetupState({ ...READY, state: "invalid" })).toBe("error");
    expect(keyringSetupState({ ...READY, state: "conflict" })).toBe("error");
    expect(keyringSetupState({ ...READY, state: "reused" })).toBe("error");
  });

  it("has the four words in both languages", () => {
    expect(en.crmEmail.configuration.state).toEqual({
      ready: "Ready",
      missing: "Missing",
      error: "Faulty",
      notConnected: "Not connected",
    });
    expect(tr.crmEmail.configuration.state).toEqual({
      ready: "Hazır",
      missing: "Eksik",
      error: "Hatalı",
      notConnected: "Bağlı değil",
    });
  });
});

describe("CRM-EMAIL-UX the encryption client", () => {
  it("posts to the owner's keyring routes and maps a refusal to its rule", async () => {
    const calls: { url: string; body: unknown }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(
        JSON.stringify({
          error: {
            code: "CONFLICT_STATE",
            message: "x",
            details: [{ path: "keyring", rule: "already_configured" }],
            requestId: "r",
          },
        }),
        { status: 409, headers: { "Content-Type": "application/json" } },
      );
    });
    const client = await import("../lib/email-keyring-client");
    const res = await client.setUpEmailKeyring({ mode: "generate", reason: "first set-up" });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.message).toBe("A key already exists; it is kept. Use rotation to change it.");
      expect(res.stepUp).toBe(false);
    }
    await client.rollBackEmailKeyring(2, "undo rotation");
    expect(calls.map((c) => c.url)).toEqual([
      `${EMAIL_KEYRING_API}/setup`,
      `${EMAIL_KEYRING_API}/rollback`,
    ]);
    expect(calls[1]!.body).toEqual({ version: 2, reason: "undo rotation" });
    vi.unstubAllGlobals();
  });
});
