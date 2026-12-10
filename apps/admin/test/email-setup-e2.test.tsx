// EMAIL-SETUP E2 (DP-373, ADR-032 D21): the IMAP / SMTP account screens — the third choice on
// "My accounts", the wizard (address first; then password, user name, sender name, advanced
// server settings; separate test and connect), an IMAP account in the list (its servers, "Change
// settings", "Enter the password again") — rendered in English and Turkish, plus the browser
// client (the three calls and the per-side refusal details). The API decides every check.
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ADMIN_CRM_EMAIL_API,
  type CrmEmailOverviewResponse,
  type CrmMailbox,
} from "@dream/contracts";
import { LocaleProvider } from "../components/i18n/locale-provider";
import type { AdminLocale } from "../lib/i18n/config";
import { createTranslator } from "../lib/i18n/translate";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
  usePathname: () => "/crm/email",
}));

const { ConnectMailbox, MailboxList, imapActionLabel, errorCodeText } =
  await import("../components/crm/email-mailboxes");
const { ImapAccountForm, checkText, endpointText } = await import("../components/crm/email-imap");
const client = await import("../lib/crm-email-client");
const { sendErrorText } = await import("../components/crm/email-compose");

const ME = "0190f3a0-0000-7000-8000-000000009100";
const BV = "0190f3a0-0000-7000-8000-000000000001";
const BOX = "0190f3a0-0000-7000-8000-000000000a01";
const AT = "2026-11-30T10:00:00.000Z";

const imapBox = (over: Partial<CrmMailbox> = {}): CrmMailbox => ({
  id: BOX,
  siteId: BV,
  siteKey: "BV",
  provider: "IMAP",
  address: "satis@firma.com.tr",
  owner: { id: ME, displayName: "Me", active: true },
  mine: true,
  status: "CONNECTED",
  lastSyncAt: AT,
  lastSuccessAt: AT,
  lastErrorCode: null,
  lastErrorAt: null,
  failures: 0,
  nextSyncAt: AT,
  messagesStored: 3,
  sync: {
    current: { started: true, lastSuccessAt: AT },
    history: {
      state: "done" as const,
      windowDays: 7,
      windowChosen: true,
      from: null,
      until: null,
      processed: 0,
      total: null,
      percent: null,
      reachedAt: null,
      lastSuccessAt: AT,
    },
    quota: { waiting: false, until: null, reason: null },
  },
  connectedAt: AT,
  disconnectedAt: null,
  canDisconnect: true,
  scope: "PERSONAL" as const,
  canChangeScope: false,
  version: 1,
  sendScope: true,
  readScope: false,
  server: {
    imap: { host: "mail.firma.com.tr", port: 993, security: "tls" },
    smtp: { host: "mail.firma.com.tr", port: 587, security: "starttls" },
    username: "satis@firma.com.tr",
    senderName: "Satış",
    sentCopy: "append",
  },
  ...over,
});

const OVERVIEW: CrmEmailOverviewResponse = {
  transport: "live",
  providers: [
    { provider: "GMAIL", configured: true, missing: [], reason: null },
    { provider: "MICROSOFT", configured: false, missing: [], reason: "not_configured" },
    { provider: "IMAP", configured: true, missing: [], reason: null },
  ],
  sites: [{ id: BV, key: "BV", canConnect: true, canManage: false }],
  mailboxes: [imapBox()],
  syncIntervalSeconds: 300,
  reviewCount: 0,
  setup: {
    ready: true,
    problems: [],
    redirectUri: null,
    canManageSetup: false,
    sendRestricted: false,
    sendMode: "LIVE",
  },
  failedSends: 0,
  unreadCount: 0,
};

const html = (locale: AdminLocale, node: ReactElement) =>
  renderToStaticMarkup(<LocaleProvider locale={locale}>{node}</LocaleProvider>);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("EMAIL-SETUP E2: the third choice and the wizard", () => {
  it("offers “Other e-mail account (IMAP / SMTP)” next to Gmail and Microsoft 365", () => {
    const en = html("en", <ConnectMailbox overview={OVERVIEW} />);
    expect(en).toContain("Other e-mail account (IMAP / SMTP)");
    expect(en).toContain("Set up the account");
    expect(en).toContain("cPanel / Plesk hosting, Zoho Mail");
    expect(en).not.toContain("never asks for your mailbox password");
    const tr = html("tr", <ConnectMailbox overview={OVERVIEW} />);
    expect(tr).toContain("Diğer e-posta hesabı (IMAP / SMTP)");
    expect(tr).toContain("Hesabı ayarla");
    expect(tr).toContain("uygulama parolası şifreli saklanır");
  });

  it("asks only for the address first", () => {
    const en = html(
      "en",
      <ImapAccountForm siteId={BV} onClose={() => undefined} onDone={() => undefined} />,
    );
    expect(en).toContain("E-mail address");
    expect(en).toContain("Continue");
    expect(en).not.toContain('type="password"');
    expect(en).not.toContain("Advanced settings");
    const tr = html(
      "tr",
      <ImapAccountForm siteId={BV} onClose={() => undefined} onDone={() => undefined} />,
    );
    expect(tr).toContain("E-posta adresi");
    expect(tr).toContain("Devam");
    expect(tr).toContain("ayarlar otomatik aranır");
  });

  it("changing a connected account starts with its servers; the saved password is never shown", () => {
    const en = html(
      "en",
      <ImapAccountForm
        siteId={BV}
        mailbox={imapBox()}
        onClose={() => undefined}
        onDone={() => undefined}
      />,
    );
    expect(en).toContain("Server settings");
    expect(en).toContain('value="mail.firma.com.tr"');
    expect(en).toContain("Leave empty to keep the saved password");
    expect(en).toContain('type="password"');
    expect(en).toContain('autoComplete="new-password"');
    expect(en).toContain("Test connection");
    expect(en).toContain("Save settings");
    expect(en).toContain("Incoming mail (IMAP)");
    expect(en).toContain("Outgoing mail (SMTP)");
    expect(en).toContain("Save a copy in the Sent folder (recommended)");
    // Only the mail ports are offered.
    expect(en).toContain(
      '<option value="143">143</option><option value="993" selected="">993</option></select>',
    );
    expect(en).not.toMatch(/value="(22|80|443|6379)"/);
    // A disconnected account has no saved password any more.
    const gone = html(
      "en",
      <ImapAccountForm
        siteId={BV}
        mailbox={imapBox({ status: "DISCONNECTED" })}
        onClose={() => undefined}
        onDone={() => undefined}
      />,
    );
    expect(gone).not.toContain("Leave empty to keep the saved password");
    const tr = html(
      "tr",
      <ImapAccountForm
        siteId={BV}
        mailbox={imapBox()}
        onClose={() => undefined}
        onDone={() => undefined}
      />,
    );
    expect(tr).toContain("Sunucu ayarları");
    expect(tr).toContain("Bağlantıyı test et");
    expect(tr).toContain("Ayarları kaydet");
    expect(tr).toContain("Kayıtlı parolayı korumak için boş bırakın");
    expect(tr).toContain("Gelen posta (IMAP)");
  });

  it("an IMAP account in the list: its servers, “Change settings”, “Enter the password again”", () => {
    const en = html("en", <MailboxList mailboxes={[imapBox()]} />);
    expect(en).toContain("Other e-mail account (IMAP / SMTP)");
    expect(en).toContain(
      "IMAP mail.firma.com.tr:993 (SSL/TLS) · SMTP mail.firma.com.tr:587 (STARTTLS)",
    );
    expect(en).toContain("Change settings");
    expect(en).not.toContain("Authorise again");
    const reauth = html(
      "tr",
      <MailboxList
        mailboxes={[
          imapBox({ status: "REAUTH_REQUIRED", lastErrorCode: "auth_failed", lastErrorAt: AT }),
        ]}
      />,
    );
    expect(reauth).toContain("Parolayı yeniden gir");
    expect(reauth).toContain("kullanıcı adını veya parolayı reddetti");
    const t = createTranslator("en");
    expect(imapActionLabel({ status: "DISCONNECTED" }, t)).toBe("Connect again");
    expect(errorCodeText("certificate_invalid", t)).toContain("security certificate is not valid");
  });

  it("words every check and send code; never shows a server's own text", () => {
    const en = createTranslator("en");
    const tr = createTranslator("tr");
    expect(checkText("auth_failed", en)).toBe(
      "user name or password refused (an app password may be needed)",
    );
    expect(checkText("server_not_allowed", tr)).toBe(
      "bu sunucu adresine izin verilmiyor (yerel veya özel ağ)",
    );
    expect(checkText("weird_code", en)).toBe("failed (weird_code)");
    expect(endpointText({ host: "imap.zoho.eu", port: 993, security: "tls" }, tr)).toBe(
      "imap.zoho.eu:993 (SSL/TLS)",
    );
    expect(sendErrorText("outcome_unknown", en)).toContain("it may have been sent");
    expect(sendErrorText("connection_failed", tr)).toContain("gönderilmedi");
  });
});

describe("EMAIL-SETUP E2 browser client", () => {
  it("discovers, tests and connects; a failed check comes back per side", async () => {
    const calls: { url: string; body: unknown }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      if (url.endsWith("/imap/connect")) {
        return new Response(
          JSON.stringify({
            error: {
              code: "CONFLICT_STATE",
              message: "x",
              requestId: "r",
              details: [
                { path: "imap", rule: "auth_failed" },
                { path: "smtp", rule: "certificate_invalid" },
              ],
            },
          }),
          { status: 409 },
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    expect(await client.imapDiscover(BV, "satis@firma.com.tr")).toMatchObject({ ok: true });
    expect(calls[0]).toEqual({
      url: `${ADMIN_CRM_EMAIL_API}/imap/discover`,
      body: { siteId: BV, address: "satis@firma.com.tr" },
    });
    const settings = {
      siteId: BV,
      address: "satis@firma.com.tr",
      username: "satis@firma.com.tr",
      password: "x",
      imap: { host: "mail.firma.com.tr", port: 993, security: "tls" as const },
      smtp: { host: "mail.firma.com.tr", port: 465, security: "tls" as const },
    };
    await client.imapTest(settings);
    expect(calls[1]?.url).toBe(`${ADMIN_CRM_EMAIL_API}/imap/test`);
    const refused = await client.imapConnect(settings);
    expect(refused).toMatchObject({
      ok: false,
      status: 409,
      details: [
        { path: "imap", rule: "auth_failed" },
        { path: "smtp", rule: "certificate_invalid" },
      ],
    });
  });
});
