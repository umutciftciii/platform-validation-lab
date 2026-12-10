// CRM R3 (DP-353, ADR-032 D18): the screens of sending e-mail from the CRM — the deployment's
// set-up told apart from the module switch, the Inbox / Sent folders, the sends with their state
// and retry, the compose form (filled in, senders that cannot send), Reply on a message, "Sent
// from CRM" vs "Logged by hand" in the timeline, and the browser client's send and retry calls.
// Rendered on the server in English and Turkish; the API decides every access and the result.
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ADMIN_CRM_EMAIL_API,
  type CrmEmailComposeResponse,
  type CrmEmailFolderResponse,
  type CrmEmailOutbound,
  type CrmEmailOverviewResponse,
  type CrmTimelineItem,
  type CrmEmailCopy,
} from "@dream/contracts";
import { LocaleProvider } from "../components/i18n/locale-provider";
import type { AdminLocale } from "../lib/i18n/config";
import { createTranslator } from "../lib/i18n/translate";

const ui = vi.hoisted(() => ({ locale: "en" as AdminLocale, emailTracking: true }));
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
    features: { aiCenter: false, emailTracking: ui.emailTracking },
  }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
  usePathname: () => "/crm/email",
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
const OUT = "0190f3a0-0000-7000-8000-000000000f01";
const OUT2 = "0190f3a0-0000-7000-8000-000000000f02";
const PERSON = "0190f3a0-0000-7000-8000-000000000c01";
const AT = "2026-11-29T10:00:00.000Z";

const mailbox = (over: Partial<CrmEmailOverviewResponse["mailboxes"][number]> = {}) => ({
  id: BOX,
  siteId: BV,
  siteKey: "BV" as const,
  provider: "GMAIL" as const,
  address: "sales@dream.test",
  owner: { id: ME, displayName: "Me", active: true },
  mine: true,
  status: "CONNECTED" as const,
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
  server: null,
  ...over,
});

const OVERVIEW: CrmEmailOverviewResponse = {
  transport: "live",
  providers: [
    { provider: "GMAIL", configured: true, missing: [], reason: null },
    { provider: "MICROSOFT", configured: true, missing: [], reason: null },
  ],
  sites: [{ id: BV, key: "BV", canConnect: true, canManage: false }],
  mailboxes: [mailbox(), mailbox({ id: BOX2, address: "old@dream.test", sendScope: false })],
  syncIntervalSeconds: 300,
  reviewCount: 0,
  setup: {
    ready: true,
    problems: [],
    redirectUri: "https://localhost:3114/crm/email/callback",
    canManageSetup: true,
    sendRestricted: false,
    sendMode: "LIVE",
  },
  failedSends: 1,
  unreadCount: 0,
};

const summary = (over: Record<string, unknown> = {}) => ({
  id: MSG,
  siteKey: "BV" as const,
  threadKey: "gmail:t1",
  subject: "Quote for base oil",
  from: { address: "sales@dream.test", name: null },
  to: ["mira@acme.example"],
  cc: [],
  sentAt: AT,
  direction: "OUTBOUND" as const,
  mailboxId: BOX as string | null,
  snippet: "Please find the quote",
  attachmentCount: 0,
  possibleDuplicateOf: null,
  ...over,
});

const SENT: CrmEmailFolderResponse = {
  items: [{ message: summary(), linked: true, suggestions: 0, sentFromCrm: true, unread: false }],
  nextCursor: null,
};

const outbound = (over: Partial<CrmEmailOutbound> = {}): CrmEmailOutbound => ({
  id: OUT,
  siteKey: "BV",
  status: "FAILED",
  mailbox: { id: BOX, address: "sales@dream.test", provider: "GMAIL" },
  to: ["mira@acme.example"],
  cc: [],
  subject: "Samples",
  bodyText: "Hello",
  person: { id: PERSON, displayName: "Mira Kaya" },
  company: null,
  replyToMessageId: null,
  messageId: null,
  attempts: 1,
  lastErrorCode: "timeout",
  outcomeUncertain: true,
  retryable: true,
  createdAt: AT,
  lastAttemptAt: AT,
  sentAt: null,
  ...over,
});

const COMPOSE: CrmEmailComposeResponse = {
  siteId: BV,
  siteKey: "BV",
  senders: [
    { id: BOX, address: "sales@dream.test", provider: "GMAIL", blocked: null },
    { id: BOX2, address: "old@dream.test", provider: "MICROSOFT", blocked: "send_scope_missing" },
  ],
  to: ["mira@acme.example"],
  cc: [],
  subject: "",
  quote: "",
  person: { id: PERSON, displayName: "Mira Kaya" },
  company: null,
  replyTo: null,
  replyCopies: [],
  recipientChoices: [],
  noAddress: false,
  sendRestricted: true,
  sendMode: "TEST",
};

function html(node: ReactElement, locale: AdminLocale = "en"): string {
  return renderToStaticMarkup(<LocaleProvider locale={locale}>{node}</LocaleProvider>);
}

// DP-391: one page per mailbox view; the accounts and the set-up are on E-mail settings.
const VIEWS = {
  inbox: (await import("../app/(console)/crm/email/inbox/page")).default,
  sent: (await import("../app/(console)/crm/email/sent/page")).default,
  outbox: (await import("../app/(console)/crm/email/outbox/page")).default,
};
const { default: EmailSettingsPage } = await import("../app/(console)/crm/email/accounts/page");
const { default: ComposePage } = await import("../app/(console)/crm/email/compose/page");
const { default: EmailMessagePage } = await import("../app/(console)/crm/email/messages/[id]/page");
const { TimelineEntry } = await import("../components/crm/timeline");
const { splitAddresses } = await import("../components/crm/email-compose");
const client = await import("../lib/crm-email-client");

afterEach(() => {
  reads.clear();
  ui.locale = "en";
  ui.emailTracking = true;
  vi.unstubAllGlobals();
});

const page = async (
  view: "inbox" | "sent" | "outbox" | "settings",
  overview = OVERVIEW,
  locale: AdminLocale = "en",
) => {
  ui.locale = locale;
  reads.set(ADMIN_CRM_EMAIL_API, overview);
  reads.set(`${ADMIN_CRM_EMAIL_API}/folders/inbox`, { items: [], nextCursor: null });
  reads.set(`${ADMIN_CRM_EMAIL_API}/folders/sent`, SENT);
  // UX-SCALE-3 (DP-506): the outbox reads one page from the server.
  reads.set(`${ADMIN_CRM_EMAIL_API}/outbox?page=1&pageSize=25`, {
    pagination: { page: 1, pageSize: 25, total: 2, totalPages: 1 },
    failed: 1,
    items: [
      outbound(),
      outbound({
        id: OUT2,
        status: "SENT",
        messageId: MSG,
        lastErrorCode: null,
        outcomeUncertain: false,
        retryable: false,
        sentAt: AT,
      }),
    ],
  });
  if (view === "settings") return html(await EmailSettingsPage(), locale);
  const View = VIEWS[view];
  return html(await View({ searchParams: Promise.resolve({}) } as never), locale);
};

describe("CRM R3 the e-mail page", () => {
  it("opens on the folders: Sent lists e-mails sent from the CRM with their link state", async () => {
    const out = await page("sent");
    expect(out).toContain("New e-mail");
    expect(out).toContain('href="/crm/email/compose"');
    expect(out).toContain("Inbox");
    expect(out).toContain("Quote for base oil");
    expect(out).toContain("Sent from CRM");
    expect(out).toContain("Linked");
    expect(out).toContain("1 e-mail failed to send");
  });

  it("marks a read-only mailbox and offers approving it again for sending", async () => {
    // DP-391: the accounts are on E-mail settings; the Inbox has its own empty state.
    const out = await page("settings");
    expect(out).toContain("Reads only");
    expect(out).toContain("Sends");
    expect(out).toContain("Approve again for sending");
    expect(await page("inbox")).toContain("Your inbox is empty");
  });

  it("lists sends: failed with the uncertain-outcome warning and a retry, sent with its e-mail", async () => {
    const out = await page("outbox");
    expect(out).toContain("Failed");
    expect(out).toContain("The provider did not answer in time.");
    expect(out).toContain("the e-mail may have left");
    expect(out).toContain("Send again");
    expect(out).toContain(`href="/crm/email/messages/${MSG}"`);
    expect(out).toContain("1 attempt");
    expect(out).toContain("2 sends · 1 failed");
    expect(out).toContain("1–2 of 2");
  });

  it("UX-SCALE-3: pages the sends on the server; a failed one is counted on every page", async () => {
    await page("outbox");
    reads.set(`${ADMIN_CRM_EMAIL_API}/outbox?page=3&pageSize=50`, {
      pagination: { page: 3, pageSize: 50, total: 1210, totalPages: 25 },
      failed: 7,
      items: [outbound({ id: OUT2, status: "SENT", lastErrorCode: null, retryable: false })],
    });
    const out = html(
      await VIEWS.outbox({
        searchParams: Promise.resolve({ page: "3", pageSize: "50" }),
      } as never),
      "en",
    );
    expect(out).toContain("1210 sends · 7 failed");
    expect(out).toContain("101–150 of 1210");
    expect(out).toContain('href="/crm/email/outbox?page=4&amp;pageSize=50"');
    expect(out).toContain('href="/crm/email/outbox?pageSize=50"');
    await page("outbox", OVERVIEW, "tr");
    const tr = html(
      await VIEWS.outbox({
        searchParams: Promise.resolve({ page: "3", pageSize: "50" }),
      } as never),
      "tr",
    );
    expect(tr).toContain("gönderilemedi");
  });

  it("tells a misconfigured deployment apart from the module switch (variable names, no values)", async () => {
    const out = await page("settings", {
      ...OVERVIEW,
      providers: [
        { provider: "GMAIL", configured: false, missing: [], reason: "setup_problem" },
        { provider: "MICROSOFT", configured: false, missing: [], reason: "setup_problem" },
      ],
      setup: {
        ready: false,
        problems: [{ code: "missing", variable: "DP_EMAIL_ENC_KEYS" }],
        redirectUri: "https://localhost:3114/crm/email/callback",
        canManageSetup: true,
        sendRestricted: true,
        sendMode: "TEST",
      },
    });
    expect(out).toContain("configured wrongly");
    expect(out).toContain("Not ready yet");
    expect(out).toContain("DP_EMAIL_ENC_KEYS is not set.");
    expect(out).toContain("CRM → E-mail → Settings");
    expect(out).toContain('href="/crm/email/configuration"');
    expect(out).not.toContain("God Mode");
    expect(out).toContain("https://localhost:3114/crm/email/callback");
    expect(out).toContain(
      "Test mode: sending only to the allowed recipients (CRM → E-mail → Settings → Sending",
    );
    expect(out).toContain('href="/crm/email/configuration#sending"');
  });

  it("is translated into Turkish", async () => {
    const out = await page("outbox", OVERVIEW, "tr");
    expect(out).toContain("Gelen kutusu");
    expect(out).toContain("Gönderilenler");
    expect(out).toContain("Gönderim durumu");
    expect(out).toContain("Yeniden gönder");
    expect(out).toContain("Yeni e-posta");
    expect(await page("settings", OVERVIEW, "tr")).toContain("Gönderme için yeniden yetkilendir");
  });
});

describe("CRM R3 compose", () => {
  it("fills the recipient of the record, blocks a mailbox without sending and says the manual log is separate", async () => {
    reads.set(`${ADMIN_CRM_EMAIL_API}/compose?personId=${PERSON}`, COMPOSE);
    const out = html(
      await ComposePage({ searchParams: Promise.resolve({ personId: PERSON }) } as never),
    );
    expect(out).toContain('value="mira@acme.example"');
    expect(out).toContain("Mira Kaya");
    expect(out).toMatch(/<option[^>]*disabled=""[^>]*>old@dream.test — Sending not approved yet/);
    expect(out).toContain("Log past activity");
    expect(out).toContain("Test mode: e-mail goes only to addresses the system owner allows.");
    expect(out).toContain(">Send<");
    expect(out).not.toMatch(/type="password"/);
  });

  it("explains when no mailbox can send", async () => {
    reads.set(`${ADMIN_CRM_EMAIL_API}/compose`, { ...COMPOSE, senders: [] });
    const out = html(await ComposePage({ searchParams: Promise.resolve({}) } as never));
    expect(out).toContain("No mailbox can send");
  });

  it("does not exist while the module is off", async () => {
    ui.emailTracking = false;
    await expect(ComposePage({ searchParams: Promise.resolve({}) } as never)).rejects.toThrow(
      "NEXT_NOT_FOUND",
    );
  });

  it("splits and checks addresses before sending", () => {
    expect(splitAddresses("A@x.example, b@y.example; a@x.example bad")).toEqual({
      ok: ["a@x.example", "b@y.example"],
      bad: ["bad"],
    });
  });
});

describe("CRM R3 reply and timeline", () => {
  it("offers Reply and Reply all on an e-mail in the caller's mailbox", async () => {
    reads.set(`${ADMIN_CRM_EMAIL_API}/messages/${MSG}`, {
      siteId: BV,
      message: {
        ...summary({ direction: "INBOUND", to: ["sales@dream.test", "boss@acme.example"] }),
        bodyText: "x",
        bodyHtml: null,
        attachments: [],
      },
      links: [],
      thread: [],
      canLink: false,
      inMyMailboxes: [{ id: BOX, address: "sales@dream.test" }],
      copies: [COPY],
      copy: COPY,
    });
    const out = html(await EmailMessagePage({ params: Promise.resolve({ id: MSG }) } as never));
    expect(out).toContain(`href="/crm/email/compose?replyTo=${MSG}&amp;mailboxId=${BOX}"`);
    expect(out).toContain(
      `href="/crm/email/compose?replyTo=${MSG}&amp;mailboxId=${BOX}&amp;all=1"`,
    );
  });

  it("marks an e-mail sent from the CRM and one logged by hand differently", () => {
    const t = createTranslator("en");
    const date = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC" });
    const base: CrmTimelineItem = {
      key: `mail:${MSG}`,
      source: "mail",
      id: MSG,
      type: "EMAIL",
      at: AT,
      siteKey: "BV",
      company: null,
      person: null,
      lead: null,
      actor: null,
      channel: "EMAIL",
      subject: "Quote",
      body: "x",
      email: { direction: "OUTBOUND", from: "sales@dream.test", to: "mira@acme.example" },
      phone: null,
      document: null,
      event: null,
      fromStatus: null,
      toStatus: null,
      fromStaff: null,
      toStaff: null,
      fromCompany: null,
      toCompany: null,
      fromPerson: null,
      toPerson: null,
      mail: {
        messageId: MSG,
        threadKey: "gmail:t1",
        attachmentCount: 0,
        possibleDuplicateOf: null,
        sentFromCrm: true,
      },
    };
    const sent = html(<TimelineEntry e={base} t={t} date={date} showPerson={false} />);
    expect(sent).toContain("Sent from CRM");
    const manual = html(
      <TimelineEntry
        e={{ ...base, key: `crm:${MSG}`, source: "crm", mail: null }}
        t={t}
        date={date}
        showPerson={false}
      />,
    );
    expect(manual).toContain("Logged by hand");
    expect(manual).not.toContain("Sent from CRM");
  });
});

describe("CRM R3 browser client", () => {
  it("sends and retries, and maps refusals to their messages", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (url.endsWith("/retry")) {
        return new Response(
          JSON.stringify({
            error: {
              code: "CONFLICT_STATE",
              message: "x",
              requestId: "r",
              details: [{ path: "outbound", rule: "send_scope_missing" }],
            },
          }),
          { status: 409 },
        );
      }
      return new Response(
        JSON.stringify({ outcome: "sent", outbound: outbound({ status: "SENT" }) }),
        {
          status: 200,
        },
      );
    });
    const body = {
      clientKey: OUT,
      mailboxId: BOX,
      to: ["mira@acme.example"],
      cc: [],
      subject: "Samples",
      bodyText: "Hello",
      personId: PERSON,
    };
    const sent = await client.sendEmail(body);
    expect(sent).toMatchObject({ ok: true });
    expect(calls[0]?.url).toBe(`${ADMIN_CRM_EMAIL_API}/send`);
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual(body);
    const again = await client.retrySend(OUT);
    expect(calls[1]?.url).toBe(`${ADMIN_CRM_EMAIL_API}/outbox/${OUT}/retry`);
    expect(again).toMatchObject({
      ok: false,
      rule: "send_scope_missing",
      message: "Sending is not approved for this mailbox. Approve it again in E-mail settings.",
    });
  });
});
