// CRM-6 (ADR-032 D15): the e-mail integration screens — the integration page (providers,
// connecting, mailboxes, review list), a synchronised message (sandboxed body, attachments,
// links), the E-mails tab pieces, synchronised e-mail in the timeline and the CRM section bar —
// rendered on the server in English and Turkish, plus the browser client. The API and the
// database decide every access and the module switch; these tests check what the console shows
// and sends.
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ADMIN_CRM_EMAIL_API,
  type CrmEmailMessageResponse,
  type CrmEmailOverviewResponse,
  type CrmEmailReviewResponse,
  type CrmEmailThreadsResponse,
  type CrmTimelineItem,
  type CrmEmailCopy,
} from "@dream/contracts";
import { LocaleProvider } from "../components/i18n/locale-provider";
import type { AdminLocale } from "../lib/i18n/config";
import { createTranslator } from "../lib/i18n/translate";

const ui = vi.hoisted(() => ({
  locale: "en" as AdminLocale,
  pathname: "/crm/email",
  emailTracking: true,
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
    user: { id: ME },
    features: { aiCenter: false, emailTracking: ui.emailTracking },
  }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
  usePathname: () => ui.pathname,
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  },
}));

const ME = "0190f3a0-0000-7000-8000-000000009100";
const OTHER = "0190f3a0-0000-7000-8000-000000009200";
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
const PERSON = "0190f3a0-0000-7000-8000-000000000c01";
const COMPANY = "0190f3a0-0000-7000-8000-000000000d01";
const LINK = "0190f3a0-0000-7000-8000-000000000e01";
const LINK2 = "0190f3a0-0000-7000-8000-000000000e02";
const AT = "2026-11-27T10:00:00.000Z";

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
  messagesStored: 12,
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
    {
      provider: "MICROSOFT",
      configured: false,
      missing: ["DP_EMAIL_MICROSOFT_CLIENT_ID", "DP_EMAIL_MICROSOFT_CLIENT_SECRET"],
      reason: "not_configured",
    },
  ],
  sites: [{ id: BV, key: "BV", canConnect: true, canManage: true }],
  mailboxes: [
    mailbox(),
    mailbox({
      id: BOX2,
      provider: "MICROSOFT",
      address: "lab@dream.test",
      owner: { id: OTHER, displayName: "Other Staff", active: true },
      mine: false,
      status: "REAUTH_REQUIRED",
      lastErrorCode: "token_revoked",
      lastErrorAt: AT,
      failures: 1,
    }),
  ],
  syncIntervalSeconds: 300,
  reviewCount: 1,
  setup: {
    ready: true,
    problems: [],
    redirectUri: "https://admin.dream.test/crm/email/callback",
    canManageSetup: true,
    sendRestricted: false,
    sendMode: "LIVE",
  },
  failedSends: 0,
  unreadCount: 0,
};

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
  attachmentCount: 1,
  possibleDuplicateOf: null,
  ...over,
});

const REVIEW: CrmEmailReviewResponse = {
  items: [
    {
      message: summary({ id: MSG2, subject: "Who am I" }),
      suggestions: [
        {
          id: LINK2,
          person: { id: PERSON, displayName: "Shared One" },
          company: null,
          confirmed: false,
          reason: "AMBIGUOUS",
          matchedAddress: "team@acme.example",
          actor: null,
          createdAt: AT,
        },
      ],
    },
  ],
  nextCursor: null,
};

const MESSAGE: CrmEmailMessageResponse = {
  siteId: BV,
  message: {
    ...summary(),
    bodyText: "Please send samples",
    bodyHtml: '<p>Please send <b>samples</b></p><img alt="logo">',
    attachments: [{ name: "tds.pdf", contentType: "application/pdf", size: 204800 }],
  },
  links: [
    {
      id: LINK,
      person: { id: PERSON, displayName: "Mira Kaya" },
      company: null,
      confirmed: true,
      reason: "PERSON_EMAIL",
      matchedAddress: "mira@acme.example",
      actor: null,
      createdAt: AT,
    },
    {
      id: LINK2,
      person: null,
      company: { id: COMPANY, name: "Acme Lubes" },
      confirmed: false,
      reason: "COMPANY_DOMAIN",
      matchedAddress: "mira@acme.example",
      actor: null,
      createdAt: AT,
    },
  ],
  thread: [summary({ id: MSG2, subject: "Re: Base oil samples", direction: "OUTBOUND" })],
  canLink: true,
  inMyMailboxes: [{ id: BOX, address: "sales@dream.test" }],
  copies: [COPY],
  copy: COPY,
};

const THREADS: CrmEmailThreadsResponse = {
  threads: [
    {
      threadKey: "gmail:t1",
      subject: "Base oil samples",
      lastAt: AT,
      count: 2,
      messages: [summary(), summary({ id: MSG2, direction: "OUTBOUND" })],
    },
  ],
  truncated: true,
};

function html(node: ReactElement, locale: AdminLocale = "en"): string {
  return renderToStaticMarkup(<LocaleProvider locale={locale}>{node}</LocaleProvider>);
}

// DP-391: the accounts are on E-mail settings; the review list is the "To link" mailbox view.
const { default: EmailSettingsPage } = await import("../app/(console)/crm/email/accounts/page");
const { default: ReviewPage } = await import("../app/(console)/crm/email/review/page");
const { default: InboxPage } = await import("../app/(console)/crm/email/inbox/page");
const { default: EmailMessagePage } = await import("../app/(console)/crm/email/messages/[id]/page");
const { EmailThreads, MessageBody } = await import("../components/crm/email-parts");
const { frameDocument } = await import("../lib/crm-email-frame");
const { TimelineEntry } = await import("../components/crm/timeline");
const { CrmNav } = await import("../components/crm/crm-nav");
const client = await import("../lib/crm-email-client");

afterEach(() => {
  reads.clear();
  ui.locale = "en";
  ui.emailTracking = true;
  vi.unstubAllGlobals();
});

const page = async (locale: AdminLocale = "en") => {
  ui.locale = locale;
  reads.set(ADMIN_CRM_EMAIL_API, OVERVIEW);
  reads.set(`${ADMIN_CRM_EMAIL_API}/review`, REVIEW);
  // DP-391: E-mail settings (accounts) and the "To link" view (the review list).
  return (
    html(await EmailSettingsPage(), locale) +
    html(await ReviewPage({ searchParams: Promise.resolve({}) } as never), locale)
  );
};

describe("CRM-6 the e-mail integration page", () => {
  it("shows the providers (one not configured), the mailboxes and the review list", async () => {
    const out = await page();
    expect(out).toContain(">Accounts<");
    expect(out).toContain("Gmail / Google Workspace");
    expect(out).toContain("Not available yet: your administrator has not set up this provider.");
    expect(out).toContain("Connect with Gmail");
    expect(out).toContain("Connect with Microsoft 365");
    expect(out).toContain("My accounts");
    // The unconfigured provider cannot be chosen.
    // EMAIL-SETUP E1: one button per provider; the unconfigured one is disabled.
    const buttons = [...out.matchAll(/<button type="submit"[^>]*>[\s\S]*?<\/button>/g)].map(
      (m) => m[0],
    );
    expect(buttons.find((b) => b.includes("Connect with Microsoft 365"))).toContain('disabled=""');
    expect(buttons.find((b) => b.includes("Connect with Gmail"))).not.toContain('disabled=""');
    // EMAIL-SETUP E2: no password for Gmail / Microsoft 365; an IMAP password is stored encrypted.
    expect(out).toContain("no password is asked for");
    expect(out).not.toMatch(/type="password"/);
    expect(out).toContain("sales@dream.test");
    expect(out).toContain("My mailbox");
    expect(out).toContain("Other Staff");
    expect(out).toContain("Needs your approval again");
    expect(out).toContain(
      "The provider no longer accepts the approval. Connect the mailbox again.",
    );
    expect(out).toContain("Last successful sync");
    expect(out).toContain("about every 5 minutes");
    expect(out).toContain("To link");
    expect(out).toContain("Suggested: Shared One");
    expect(out).toContain(`/crm/email/review?m=${MSG2}`);
  });

  it("is translated into Turkish", async () => {
    const out = await page("tr");
    expect(out).toContain(">Hesaplar<");
    expect(out).toContain("Henüz kullanılamıyor");
    expect(out).toContain("Gmail ile bağlan");
    expect(out).toContain("Hesaplarım");
    expect(out).toContain("Microsoft 365 ile bağlan");
    expect(out).toContain("Yeniden onayınız gerekiyor");
    expect(out).toContain("Bağlantı bekleyen");
  });

  it("does not exist while the module is off (no menu, no page)", async () => {
    ui.emailTracking = false;
    await expect(InboxPage({ searchParams: Promise.resolve({}) } as never)).rejects.toThrow(
      "NEXT_NOT_FOUND",
    );
    await expect(EmailSettingsPage()).rejects.toThrow("NEXT_NOT_FOUND");
    const nav = html(<CrmNav email={false} />);
    expect(nav).not.toContain("/crm/email");
    expect(html(<CrmNav email />)).toContain('href="/crm/email"');
  });

  it("ADR-032 D27: marks each mailbox personal or shared; only a manager gets the switch", async () => {
    reads.set(ADMIN_CRM_EMAIL_API, {
      ...OVERVIEW,
      mailboxes: [
        mailbox({ scope: "SHARED", canChangeScope: true }),
        mailbox({ id: BOX2, address: "lab@dream.test", mine: false }),
      ],
    });
    const out = html(await EmailSettingsPage());
    expect(out).toContain(">Shared<");
    expect(out).toContain(">Personal<");
    expect(out).toContain("only its owner reads its e-mails");
    expect(out.match(/data-testid="mailbox-scope-change"/g)?.length).toBe(1);
    expect(out).toContain("Make personal");
    expect(out).not.toContain("Make shared");
    ui.locale = "tr";
    const tr = html(await EmailSettingsPage(), "tr");
    expect(tr).toContain(">Ortak<");
    expect(tr).toContain(">Kişisel<");
    expect(tr).toContain("Kişisel yap");
  });

  it("says when synchronisation is not configured in the deployment", async () => {
    reads.set(ADMIN_CRM_EMAIL_API, { ...OVERVIEW, transport: "off", syncIntervalSeconds: 0 });
    const out = html(await EmailSettingsPage());
    expect(out).toContain("Synchronisation is not configured in this deployment");
  });
});

describe("CRM-6 a synchronised message", () => {
  it("shows the body only in a sandboxed frame, attachments as names and sizes, links and suggestions", async () => {
    reads.set(`${ADMIN_CRM_EMAIL_API}/messages/${MSG}`, MESSAGE);
    const out = html(await EmailMessagePage({ params: Promise.resolve({ id: MSG }) } as never));
    expect(out).toMatch(/<iframe[^>]*sandbox=""/);
    expect(out).not.toMatch(/allow-scripts|allow-same-origin|allow-popups|allow-top-navigation/);
    expect(out).toContain("default-src &#x27;none&#x27;");
    expect(out).toContain("tds.pdf");
    expect(out).toContain("application/pdf · 200 KB");
    expect(out).toContain("attachment content is not stored");
    expect(out).toContain("Mira Kaya");
    expect(out).toContain("Matches the person&#x27;s e-mail");
    expect(out).toContain("Acme Lubes");
    expect(out).toContain("Same domain as the company&#x27;s website");
    expect(out).toContain("Re: Base oil samples");
    expect(out).toContain("Received in sales@dream.test");
    expect(out).toContain("Link to another record");
  });

  it("reads only, with no link controls, for staff without email:link", async () => {
    reads.set(`${ADMIN_CRM_EMAIL_API}/messages/${MSG}`, { ...MESSAGE, canLink: false });
    const out = html(await EmailMessagePage({ params: Promise.resolve({ id: MSG }) } as never));
    expect(out).not.toContain("Remove link");
    expect(out).not.toContain("Link to another record");
  });

  it("the frame document forbids every load and script", () => {
    const doc = frameDocument("<p>x</p>");
    expect(doc).toContain(`content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"`);
    expect(doc).toContain('<meta name="referrer" content="no-referrer">');
    const t = createTranslator("en");
    expect(html(<MessageBody html={null} text="plain only" t={t} />)).not.toContain("<iframe");
  });
});

describe("CRM-6 profiles and timeline", () => {
  const t = createTranslator("en");
  const date = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC" });

  it("lists conversations on the E-mails tab", () => {
    const out = html(<EmailThreads data={THREADS} t={t} date={date} />);
    expect(out).toContain("Base oil samples");
    expect(out).toContain("2 e-mails");
    expect(out).toContain("Received");
    expect(out).toContain("Sent");
    expect(out).toContain("Only the most recent conversations are shown.");
    expect(
      html(<EmailThreads data={{ threads: [], truncated: false }} t={t} date={date} />),
    ).toContain("No synchronised e-mails");
  });

  it("marks synchronised e-mail in the timeline and links to the message", () => {
    const item: CrmTimelineItem = {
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
      subject: "Base oil samples",
      body: "Please send samples",
      email: { direction: "INBOUND", from: "mira@acme.example", to: "sales@dream.test" },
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
        attachmentCount: 2,
        possibleDuplicateOf: LINK,
      },
    };
    const out = html(<TimelineEntry e={item} t={t} date={date} showPerson={false} />);
    expect(out).toContain("Synchronised");
    expect(out).toContain(`href="/crm/email/messages/${MSG}"`);
    expect(out).toContain("2 attachments");
    expect(out).toContain("Possibly also logged by hand");
    expect(out).not.toContain("Sent by a visitor");
  });
});

describe("CRM-6 browser client", () => {
  it("starts a connection, finishes it and maps refusals to their messages", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (url.endsWith("/callback")) {
        return new Response(
          JSON.stringify({
            error: {
              code: "CONFLICT_STATE",
              message: "x",
              requestId: "r",
              details: [{ path: "provider", rule: "mailbox_taken" }],
            },
          }),
          { status: 409 },
        );
      }
      return new Response(
        JSON.stringify({ authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth?x=1" }),
        {
          status: 200,
        },
      );
    });
    const start = await client.startConnect(BV, "GMAIL");
    expect(start).toMatchObject({ ok: true });
    expect(calls[0]?.url).toBe(`${ADMIN_CRM_EMAIL_API}/connect`);
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ siteId: BV, provider: "GMAIL" });
    const done = await client.finishConnect({ state: "s".repeat(43), code: "c" });
    expect(done).toMatchObject({
      ok: false,
      status: 409,
      rule: "mailbox_taken",
      message: "Another staff member has already connected this mailbox on this site.",
    });
    calls.length = 0;
    await client.setMailboxScope(BOX2, { scope: "SHARED", version: 3 });
    expect(calls[0]?.url).toBe(`${ADMIN_CRM_EMAIL_API}/mailboxes/${BOX2}/scope`);
    expect(calls[0]?.init.method).toBe("POST");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ scope: "SHARED", version: 3 });
    await client.removeEmailLink(MSG, LINK);
    expect(calls.at(-1)?.init.method).toBe("DELETE");
    expect(calls.at(-1)?.url).toBe(`${ADMIN_CRM_EMAIL_API}/messages/${MSG}/links/${LINK}`);
  });
});
