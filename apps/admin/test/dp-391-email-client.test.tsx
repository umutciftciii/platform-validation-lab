// DP-391 (ADR-032 D24): CRM → E-mail as a mail client — one address per mailbox view, the
// message beside the list, unread mail, the account filter, the narrow-screen list → message
// switch, E-mail settings, System administration → E-mail sending, the TEST refusal in the
// compose form's helper and DP-387's source hint. Rendered on the server in English and Turkish;
// the API decides everything (these tests check what the console shows and sends).
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ADMIN_CRM_EMAIL_API,
  EMAIL_INTEGRATIONS_API,
  EMAIL_KEYRING_API,
  EMAIL_SEND_POLICY_API,
  type CrmEmailFolderResponse,
  type CrmEmailMessageResponse,
  type CrmEmailOverviewResponse,
  type CrmMailbox,
  type EmailSendPolicyResponse,
  type CrmEmailCopy,
} from "@dream/contracts";
import { LocaleProvider } from "../components/i18n/locale-provider";
import type { AdminLocale } from "../lib/i18n/config";

const ui = vi.hoisted(() => ({ locale: "en" as AdminLocale, emailTracking: true, owner: false }));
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
    user: { id: ME },
    isSystemOwner: ui.owner,
    features: { aiCenter: false, emailTracking: ui.emailTracking },
  }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
  usePathname: () => "/crm/email/inbox",
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  },
}));

const ME = "0190f3a0-0000-7000-8000-000000009100";
const BV = "0190f3a0-0000-7000-8000-000000000001";
const BOX = "0190f3a0-0000-7000-8000-000000000a01";
/** DP-392 / DP-393: the copy shown (received in the caller's sales mailbox). */
const COPY: CrmEmailCopy = {
  mailboxId: BOX,
  address: "sales@dream.test",
  provider: "GMAIL",
  direction: "INBOUND",
  read: true,
  readSync: null,
  readSyncError: null,
  readScope: false,
};
const BOX2 = "0190f3a0-0000-7000-8000-000000000a02";
const MSG = "0190f3a0-0000-7000-8000-000000000b01";
const MSG2 = "0190f3a0-0000-7000-8000-000000000b02";
const AT = "2026-11-27T10:00:00.000Z";

const mailbox = (over: Partial<CrmMailbox> = {}): CrmMailbox => ({
  id: BOX,
  siteId: BV,
  siteKey: "BV",
  provider: "GMAIL",
  address: "sales@dream.test",
  owner: { id: ME, displayName: "Me", active: true },
  mine: true,
  status: "CONNECTED",
  lastSyncAt: AT,
  lastSuccessAt: AT,
  lastErrorCode: null,
  lastErrorAt: null,
  failures: 0,
  nextSyncAt: AT,
  messagesStored: 2,
  sync: {
    current: { started: true, lastSuccessAt: AT },
    history: {
      state: "done",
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
  server: null,
  ...over,
});

const overview = (over: Partial<CrmEmailOverviewResponse> = {}): CrmEmailOverviewResponse => ({
  transport: "live",
  providers: [
    { provider: "GMAIL", configured: true, missing: [], reason: null },
    { provider: "MICROSOFT", configured: true, missing: [], reason: null },
    { provider: "IMAP", configured: true, missing: [], reason: null },
  ],
  sites: [{ id: BV, key: "BV", canConnect: true, canManage: false }],
  mailboxes: [mailbox(), mailbox({ id: BOX2, provider: "MICROSOFT", address: "lab@dream.test" })],
  syncIntervalSeconds: 300,
  reviewCount: 3,
  setup: {
    ready: true,
    problems: [],
    redirectUri: null,
    canManageSetup: false,
    sendRestricted: true,
    sendMode: "TEST",
  },
  failedSends: 0,
  unreadCount: 1,
  ...over,
});

const summary = (over: Record<string, unknown> = {}) => ({
  id: MSG,
  siteKey: "BV" as const,
  threadKey: "gmail:t1",
  subject: "Base oil samples",
  from: { address: "mira@acme.example", name: "Mira Kaya" },
  to: ["sales@dream.test"],
  cc: [],
  sentAt: AT,
  direction: "INBOUND" as const,
  mailboxId: BOX as string | null,
  snippet: "Please send samples",
  attachmentCount: 0,
  possibleDuplicateOf: null,
  ...over,
});

const INBOX: CrmEmailFolderResponse = {
  items: [
    { message: summary(), linked: true, suggestions: 0, sentFromCrm: false, unread: true },
    {
      message: summary({
        id: MSG2,
        subject: "Older note",
        from: { address: "x@y.example", name: null },
      }),
      linked: false,
      suggestions: 1,
      sentFromCrm: false,
      unread: false,
    },
  ],
  nextCursor: "abc_123",
};

const MESSAGE: CrmEmailMessageResponse = {
  siteId: BV,
  message: {
    ...summary({ to: ["sales@dream.test", "boss@acme.example"] }),
    bodyText: "Please send samples",
    bodyHtml: null,
    attachments: [],
  },
  links: [],
  thread: [summary({ id: MSG2, subject: "Re: Base oil samples", direction: "OUTBOUND" })],
  canLink: true,
  inMyMailboxes: [{ id: BOX, address: "sales@dream.test" }],
  copies: [COPY],
  copy: COPY,
};

function html(node: ReactElement, locale: AdminLocale = "en"): string {
  return renderToStaticMarkup(<LocaleProvider locale={locale}>{node}</LocaleProvider>);
}

const { default: EmailPage } = await import("../app/(console)/crm/email/page");
const { default: InboxPage } = await import("../app/(console)/crm/email/inbox/page");
const { default: SentPage } = await import("../app/(console)/crm/email/sent/page");
const { default: SettingsPage } = await import("../app/(console)/crm/email/accounts/page");
const { default: SendingRedirect } = await import("../app/(console)/owner/email-sending/page");
// CRM-EMAIL-UX (ADR-032 D26): the send policy is on CRM → E-mail → Settings → Sending.
const { default: ConfigurationPage } =
  await import("../app/(console)/crm/email/configuration/page");
const { mailHref, mailQuery } = await import("../components/crm/email-screen");
const { sourceHintKey } = await import("../components/owner/email-integrations");
const client = await import("../lib/crm-email-client");
const policyClient = await import("../lib/email-send-policy-client");
const { createTranslator } = await import("../lib/i18n/translate");

afterEach(() => {
  reads.clear();
  ui.locale = "en";
  ui.emailTracking = true;
  ui.owner = false;
  vi.unstubAllGlobals();
});

const inbox = async (
  query: Record<string, string> = {},
  locale: AdminLocale = "en",
  o = overview(),
) => {
  ui.locale = locale;
  reads.set(ADMIN_CRM_EMAIL_API, o);
  const params = new URLSearchParams();
  if (query["rc"]) params.set("cursor", query["rc"]);
  if (query["account"]) params.set("mailboxId", query["account"]);
  const qs = params.size ? `?${params.toString()}` : "";
  reads.set(`${ADMIN_CRM_EMAIL_API}/folders/inbox${qs}`, INBOX);
  reads.set(`${ADMIN_CRM_EMAIL_API}/messages/${MSG}`, MESSAGE);
  return html(await InboxPage({ searchParams: Promise.resolve(query) } as never), locale);
};

describe("DP-391 the mail client", () => {
  it("opens CRM → E-mail on the Inbox; the old ?view= addresses lead to their view", async () => {
    await expect(EmailPage({ searchParams: Promise.resolve({}) } as never)).rejects.toThrow(
      "NEXT_REDIRECT /crm/email/inbox",
    );
    await expect(
      EmailPage({ searchParams: Promise.resolve({ view: "sent" }) } as never),
    ).rejects.toThrow("NEXT_REDIRECT /crm/email/sent");
    await expect(
      EmailPage({ searchParams: Promise.resolve({ view: "../x" }) } as never),
    ).rejects.toThrow("NEXT_REDIRECT /crm/email/inbox");
  });

  it("shows the mailboxes with their own addresses, the active one marked, and the counts", async () => {
    const out = await inbox();
    expect(out).toMatch(/<a aria-current="page"[^>]*href="\/crm\/email\/inbox"/);
    for (const f of ["sent", "review", "outbox"]) {
      expect(out).toContain(`href="/crm/email/${f}"`);
    }
    expect(out).toContain("1 unread");
    expect(out).toContain("New e-mail");
    expect(out).toContain('href="/crm/email/accounts"');
    // CRM-EMAIL-UX: the Settings tab is the system owner's only.
    expect(out).not.toContain('href="/crm/email/configuration"');
    expect(out).toContain("Refresh");
    // TEST mode is visible to staff, in words (no variable names).
    expect(out).toContain("Test mode");
    expect(out).not.toContain("DP_EMAIL_SEND_ALLOWLIST");
    // Technical settings are not on the daily screen.
    expect(out).not.toContain("Connect with Gmail");
    expect(out).not.toContain("History period to scan");
  });

  it("marks unread mail (bold, dot, words for screen readers) and shows sender, subject, preview, date and CRM state", async () => {
    const out = await inbox();
    const rows = [
      ...out.matchAll(/<li><a [^>]*href="\/crm\/email\/inbox\?m=[^"]+"[\s\S]*?<\/a><\/li>/g),
    ].map((m) => m[0]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain("Mira Kaya");
    expect(rows[0]).toContain("font-semibold");
    expect(rows[0]).toContain('<span class="sr-only">Unread: </span>');
    expect(rows[0]).toContain("size-2 shrink-0 self-center rounded-full bg-petrol");
    expect(rows[0]).toContain("Please send samples");
    expect(rows[0]).toContain(`dateTime="${AT}"`);
    expect(rows[0]).toContain("Linked");
    expect(rows[1]).not.toContain("Unread");
    expect(rows[1]).toContain("Not linked");
    expect(rows[1]).toContain("1 suggestion");
    expect(out).toContain(`href="/crm/email/inbox?rc=abc_123"`);
    expect(out).toContain("Select a message");
  });

  it("filters by account when there are several, and keeps the filter in the links", async () => {
    const out = await inbox({ account: BOX2 });
    expect(out).toContain("All accounts");
    expect(out).toMatch(/<a aria-current="page"[^>]*href="\/crm\/email\/inbox\?account=[^"]*a02"/);
    expect(out).toContain(`href="/crm/email/inbox?account=${BOX2}&amp;m=${MSG}&amp;mb=${BOX}"`);
    // An unknown or foreign account id is dropped (never sent to the API).
    expect(mailQuery({ account: "not-a-uuid", m: MSG, rc: "../x" })).toEqual({
      account: null,
      m: MSG,
      mb: null,
      rc: null,
    });
    expect(mailHref("review", { account: BOX })).toBe("/crm/email/review");
  });

  it("shows the selected message beside the list (wide) or instead of it (narrow), and marks it read", async () => {
    const out = await inbox({ m: MSG });
    expect(out).toContain('id="mail-subject"');
    expect(out).toContain(`href="/crm/email/compose?replyTo=${MSG}&amp;mailboxId=${BOX}"`);
    expect(out).toContain(
      `href="/crm/email/compose?replyTo=${MSG}&amp;mailboxId=${BOX}&amp;all=1"`,
    );
    expect(out).toContain(`href="/crm/email/messages/${MSG}"`);
    expect(out).toContain("Back to Inbox");
    // The list is hidden below xl while a message is open; the mailbox row (narrow) too.
    expect(out).toMatch(/<section aria-label="Inbox" class="min-w-0 hidden xl:block">/);
    expect(out).not.toContain("-mx-1 flex gap-1 overflow-x-auto");
    expect(out).toMatch(/<a[^>]*aria-current="true"[^>]*href="\/crm\/email\/inbox\?m=/);
    expect(out).toContain(`href="/crm/email/inbox?m=${MSG2}&amp;mb=${BOX}"`);
  });

  it("without a message: the list shows everywhere, the mailboxes as a row on narrow screens", async () => {
    const out = await inbox();
    expect(out).toMatch(/<section aria-label="Inbox" class="min-w-0 block">/);
    expect(out).toContain("-mx-1 flex gap-1 overflow-x-auto");
    expect(out).toMatch(/<section aria-label="E-mail" class="min-w-0 hidden xl:block">/);
  });

  it("Sent names the recipients; empty and no-account states point to the right place", async () => {
    reads.set(
      ADMIN_CRM_EMAIL_API,
      overview({ setup: { ...overview().setup, sendMode: "LIVE", sendRestricted: false } }),
    );
    reads.set(`${ADMIN_CRM_EMAIL_API}/folders/sent`, {
      items: [
        {
          message: summary({ direction: "OUTBOUND", to: ["mira@acme.example"], subject: "Quote" }),
          linked: true,
          suggestions: 0,
          sentFromCrm: true,
          unread: false,
        },
      ],
      nextCursor: null,
    });
    const sent = html(await SentPage({ searchParams: Promise.resolve({}) } as never));
    expect(sent).toContain("To: mira@acme.example");
    expect(sent).toContain("Sent from CRM");
    expect(sent).not.toContain("Test mode");
    reads.set(`${ADMIN_CRM_EMAIL_API}/folders/inbox`, { items: [], nextCursor: null });
    const empty = html(await InboxPage({ searchParams: Promise.resolve({}) } as never));
    expect(empty).toContain("Your inbox is empty");
    reads.set(ADMIN_CRM_EMAIL_API, overview({ mailboxes: [] }));
    const none = html(await InboxPage({ searchParams: Promise.resolve({}) } as never));
    expect(none).toContain("No e-mail account connected");
    expect(none).toContain('href="/crm/email/accounts"');
    expect(none).not.toContain("New e-mail");
  });

  it("is translated into Turkish", async () => {
    const out = await inbox({}, "tr");
    for (const text of [
      "Gelen kutusu",
      "Gönderilenler",
      "Bağlantı bekleyen",
      "Gönderim durumu",
      "Yeni e-posta",
      "Yenile",
      "Hesaplar",
      "1 okunmamış",
      "Test modu",
      "Okunmadı: ",
      "Bir ileti seçin",
    ]) {
      expect(out, text).toContain(text);
    }
  });

  it("does not exist while the module is off", async () => {
    ui.emailTracking = false;
    await expect(InboxPage({ searchParams: Promise.resolve({}) } as never)).rejects.toThrow(
      "NEXT_NOT_FOUND",
    );
  });
});

describe("DP-391 E-mail settings", () => {
  it("holds the accounts, connecting and synchronisation, and shows the send mode", async () => {
    reads.set(ADMIN_CRM_EMAIL_API, overview());
    const out = html(await SettingsPage());
    expect(out).toContain(">Accounts<");
    expect(out).toContain("Connect with Gmail");
    expect(out).toContain("History period to scan");
    expect(out).toContain("sales@dream.test");
    expect(out).toContain("Test mode — e-mail goes only to addresses the system owner allows.");
    // Staff see the mode, never the owner's page.
    expect(out).not.toContain('href="/crm/email/configuration#sending"');
    reads.set(
      ADMIN_CRM_EMAIL_API,
      overview({
        setup: {
          ...overview().setup,
          canManageSetup: true,
          sendMode: "LIVE",
          sendRestricted: false,
        },
      }),
    );
    const owner = html(await SettingsPage());
    expect(owner).toContain('href="/crm/email/configuration#sending"');
    expect(owner).toContain("Live — e-mail can go to any valid address.");
  });
});

describe("DP-391 the send policy (CRM-EMAIL-UX: Settings → Sending)", () => {
  /** The Settings tab reads the integrations and the keyring as well. */
  const SendingPage = async () => {
    ui.owner = true;
    if (!reads.has(EMAIL_INTEGRATIONS_API)) {
      reads.set(EMAIL_INTEGRATIONS_API, {
        transport: "fake",
        moduleEnabled: true,
        keyringReady: true,
        setupProblems: [],
        redirectUri: "https://admin.dream.test/crm/email/callback",
        redirectLocalhostHost: null,
        providers: [],
      });
      reads.set(EMAIL_KEYRING_API, {
        state: "ready",
        source: "environment",
        current: 1,
        versions: [],
        store: { configured: false, writable: false, present: false, problem: null },
        records: { total: 0, notCurrent: 0, unknownVersion: 0 },
        transport: "fake",
        restartRequired: false,
        canSetUp: false,
        canRotate: false,
        canRollBack: false,
      });
    }
    return ConfigurationPage();
  };

  const POLICY: EmailSendPolicyResponse = {
    mode: "TEST",
    version: 2,
    updatedAt: AT,
    updatedBy: "System Owner",
    entries: [
      { entry: "mira@acme.example", source: "database", createdAt: AT, createdBy: "System Owner" },
      { entry: "@team.example", source: "environment", createdAt: null, createdBy: null },
    ],
    transport: "live",
  };

  it("shows the mode, its change history, the saved and the environment's entries", async () => {
    reads.set(EMAIL_SEND_POLICY_API, POLICY);
    const out = html(await SendingPage());
    expect(out).toContain('id="sending"');
    expect(out).toContain("Switch to live mode");
    expect(out).toMatch(/<li aria-current="true"[^>]*>[\s\S]*?Test mode/);
    expect(out).toContain("System Owner");
    expect(out).toContain("mira@acme.example");
    expect(out).toContain("Saved here");
    expect(out).toContain("Environment (.env)");
    // Only saved entries can be removed here.
    expect(out.match(/aria-label="Remove: /g)).toHaveLength(1);
    expect(out).toContain("Reason for the change");
  });

  it("warns that an empty list in test mode sends to nobody; is Turkish; 404 for everyone else", async () => {
    reads.set(EMAIL_SEND_POLICY_API, {
      ...POLICY,
      entries: [],
      version: null,
      updatedAt: null,
      updatedBy: null,
    });
    const out = html(await SendingPage());
    expect(out).toContain("The list is empty: in test mode no recipient receives e-mail.");
    expect(out).toContain("Never changed (test mode by default).");
    ui.locale = "tr";
    const tr = html(await SendingPage(), "tr");
    expect(tr).toContain("Gönderim");
    expect(tr).toContain("Gerçek gönderime geç");
    expect(tr).toContain("İzinli alıcılar (test modu)");
    reads.clear();
    await expect(SendingPage()).rejects.toThrow("NEXT_NOT_FOUND");
    // Staff: the page does not exist; the old address leads to the section.
    ui.owner = false;
    await expect(ConfigurationPage()).rejects.toThrow("NEXT_NOT_FOUND");
    expect(() => SendingRedirect()).toThrow("NEXT_REDIRECT /crm/email/configuration#sending");
  });

  it("calls the owner's routes and maps their refusals", async () => {
    const calls: { url: string; body: unknown }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      if (url.endsWith("/mode")) {
        return new Response(
          JSON.stringify({
            error: {
              code: "CONFLICT_STATE",
              message: "x",
              requestId: "r",
              details: [{ path: "version", rule: "stale_version" }],
            },
          }),
          { status: 409 },
        );
      }
      if (url.endsWith("/remove")) {
        return new Response(
          JSON.stringify({
            error: { code: "AUTH_STEP_UP_REQUIRED", message: "x", requestId: "r", details: [] },
          }),
          { status: 403 },
        );
      }
      return new Response(JSON.stringify(POLICY), { status: 200 });
    });
    const mode = await policyClient.setSendMode({ mode: "LIVE", version: 2, reason: "Go live" });
    expect(calls[0]).toEqual({
      url: `${EMAIL_SEND_POLICY_API}/mode`,
      body: { mode: "LIVE", version: 2, reason: "Go live" },
    });
    expect(mode).toMatchObject({
      ok: false,
      stepUp: false,
      message: "The mode was changed meanwhile. Reload the page and try again.",
    });
    expect(
      await policyClient.addSendAllowEntry({ entry: "@x.example", reason: "test" }),
    ).toMatchObject({
      ok: true,
    });
    expect(calls[1]?.url).toBe(`${EMAIL_SEND_POLICY_API}/entries`);
    expect(
      await policyClient.removeSendAllowEntry({ entry: "@x.example", reason: "test" }),
    ).toMatchObject({ ok: false, stepUp: true });
    expect(calls[2]?.url).toBe(`${EMAIL_SEND_POLICY_API}/entries/remove`);
  });
});

describe("DP-391 compose and read state in the browser", () => {
  it("names the recipients the TEST mode refused, from the refusal's details", () => {
    const details = [
      { path: "to.1", rule: "recipient_not_allowed" },
      { path: "cc.0", rule: "recipient_not_allowed" },
      { path: "sendMode", rule: "test_mode" },
    ];
    expect(
      client.blockedRecipients(details, ["ok@a.example", "no@b.example"], ["cc@c.example"]),
    ).toEqual(["no@b.example", "cc@c.example"]);
    expect(
      client.blockedRecipients([{ path: "to", rule: "send_refused" }], ["a@b.example"], []),
    ).toEqual([]);
    expect(client.blockedRecipients(undefined, ["a@b.example"], [])).toEqual([]);
    const t = createTranslator("tr");
    expect(t("crmEmail.compose.blockedRecipients", { list: "no@b.example" })).toContain(
      "test modunda bu alıcılara izin yok: no@b.example",
    );
  });

  it("marks one copy read (or unread) through its own route (DP-392)", async () => {
    const calls: { line: string; body: unknown }[] = [];
    const answer = { outcome: "updated", updated: 1, copy: COPY };
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ line: `${init.method} ${url}`, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify(answer), { status: 200 });
    });
    expect(await client.markEmailRead(MSG, BOX)).toEqual({ ok: true, data: answer });
    await client.markEmailRead(MSG, BOX, false);
    expect(calls).toEqual([
      {
        line: `POST ${ADMIN_CRM_EMAIL_API}/messages/${MSG}/read`,
        body: { mailboxId: BOX, read: true },
      },
      {
        line: `POST ${ADMIN_CRM_EMAIL_API}/messages/${MSG}/read`,
        body: { mailboxId: BOX, read: false },
      },
    ]);
  });
});

describe("DP-387 the OAuth client's source hint", () => {
  it("says which client is used, by where clients are defined", () => {
    const stored = {
      clientId: "x",
      secretHint: "…abcd",
      tenant: null,
      updatedAt: AT,
      updatedBy: null,
      version: 1,
    };
    expect(sourceHintKey({ stored: null, environmentConfigured: true })).toBe("environment");
    expect(sourceHintKey({ stored, environmentConfigured: true })).toBe("both");
    expect(sourceHintKey({ stored, environmentConfigured: false })).toBe("database");
    expect(sourceHintKey({ stored: null, environmentConfigured: false })).toBeNull();
    const tr = createTranslator("tr");
    expect(tr("owner.emailIntegrations.sourceHint.environment")).toBe(
      "Ortam ayarlarındaki istemci kullanılıyor; burada kaydederseniz bu kayıt öncelikli olur.",
    );
    expect(tr("owner.emailIntegrations.sourceHint.both")).toBe(
      "Burada kaydedilen kullanılıyor; kaldırılırsa ortam ayarlarındaki kullanılır.",
    );
    expect(tr("owner.emailIntegrations.sourceHint.database")).not.toMatch(/ortam/i);
  });
});
