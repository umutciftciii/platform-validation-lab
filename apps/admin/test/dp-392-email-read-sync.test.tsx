// DP-392 (ADR-032 D25) and the four DP-393 findings: the copy shown (Inbox: received copy and
// its real sender; Sent: sent copy), Reply from the right copy and no own address guessed as the
// recipient, the read state per copy with "Mark as unread" and the provider's outcome, read sync
// in the e-mail settings, "Message not found", the Reply tab title and "100+" counters. Rendered
// on the server in English and Turkish, wide and narrow (the same markup; classes decide).
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ADMIN_CRM_EMAIL_API,
  type CrmEmailFolderResponse,
  type CrmEmailMessageResponse,
  type CrmEmailOverviewResponse,
  type CrmMailbox,
  type CrmEmailComposeResponse,
  type CrmEmailCopy,
} from "@dream/contracts";
import { LocaleProvider } from "../components/i18n/locale-provider";
import type { AdminLocale } from "../lib/i18n/config";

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

const { default: InboxPage } = await import("../app/(console)/crm/email/inbox/page");
const client = await import("../lib/crm-email-client");

afterEach(() => {
  reads.clear();
  ui.locale = "en";
  ui.emailTracking = true;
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

const { default: MessagePage } = await import("../app/(console)/crm/email/messages/[id]/page");
const ComposeModule = await import("../app/(console)/crm/email/compose/page");
const { ReadState, openingMarksRead, requestOpening, restoredView, copyKey } =
  await import("../components/crm/email-client-actions");
const { messageHref } = await import("../components/crm/email-parts");
const { ComposeForm } = await import("../components/crm/email-compose");
const { MailboxList, ConnectMailbox } = await import("../components/crm/email-mailboxes");

/** The same e-mail received in the sales mailbox and sent from the lab mailbox (DP-393). */
const RECEIVED: CrmEmailCopy = { ...COPY, read: false };
const SENT: CrmEmailCopy = {
  ...COPY,
  mailboxId: BOX2,
  address: "lab@dream.test",
  provider: "MICROSOFT",
  direction: "OUTBOUND",
  read: null,
};
const OWN_TO_OWN: CrmEmailMessageResponse = {
  ...MESSAGE,
  message: {
    ...MESSAGE.message,
    from: { address: "lab@dream.test", name: null },
    to: ["sales@dream.test"],
  },
  inMyMailboxes: [
    { id: BOX, address: "sales@dream.test" },
    { id: BOX2, address: "lab@dream.test" },
  ],
  copies: [RECEIVED, SENT],
  copy: RECEIVED,
};

const compose = (over: Partial<CrmEmailComposeResponse> = {}): CrmEmailComposeResponse => ({
  siteId: BV,
  siteKey: "BV",
  senders: [{ id: BOX, address: "sales@dream.test", provider: "GMAIL", blocked: null }],
  to: [],
  cc: [],
  subject: "Re: Base oil samples",
  quote: "",
  person: null,
  company: null,
  replyTo: { id: MSG, subject: "Base oil samples", mailboxId: BOX },
  replyCopies: [],
  recipientChoices: [],
  noAddress: false,
  sendRestricted: true,
  sendMode: "TEST",
  ...over,
});

describe("DP-393 the copy shown and Reply", () => {
  it("shows the received copy (its sender) in the Inbox, reads that copy and answers from it", async () => {
    reads.set(`${ADMIN_CRM_EMAIL_API}/messages/${MSG}?mailboxId=${BOX}`, OWN_TO_OWN);
    const out = await inbox({ m: MSG, mb: BOX });
    expect(out).toContain("Received in sales@dream.test");
    // The other copy is one link away, as its own view.
    expect(out).toContain("Also in your other mailboxes:");
    expect(out).toContain(`href="/crm/email/inbox?m=${MSG}&amp;mb=${BOX2}"`);
    expect(out).toContain("Sent from lab@dream.test");
    // Reply answers the copy shown (its sender), never "the first mailbox".
    expect(out).toContain(`href="/crm/email/compose?replyTo=${MSG}&amp;mailboxId=${BOX}"`);
    expect(out).toContain("Mark as read");
  });

  it("keeps the copy in the list links and in the full page", async () => {
    const out = await inbox();
    expect(out).toContain(`href="/crm/email/inbox?m=${MSG}&amp;mb=${BOX}"`);
    reads.set(`${ADMIN_CRM_EMAIL_API}/messages/${MSG}?mailboxId=${BOX2}`, {
      ...OWN_TO_OWN,
      message: { ...OWN_TO_OWN.message, direction: "OUTBOUND", mailboxId: BOX2 },
      copy: SENT,
    });
    const page = html(
      await MessagePage({
        params: Promise.resolve({ id: MSG }),
        searchParams: Promise.resolve({ mailboxId: BOX2 }),
      } as never),
    );
    expect(page).toContain("Sent from lab@dream.test");
    expect(page).toContain(`href="/crm/email/compose?replyTo=${MSG}&amp;mailboxId=${BOX2}"`);
    expect(page).toContain(`href="/crm/email/messages/${MSG}?mailboxId=${BOX}"`);
    // A sent copy has no read state to change.
    expect(page).not.toContain("Mark as unread");
  });

  it("asks which copy to answer, and never fills in one's own address as the recipient", () => {
    const choose = html(
      <ComposeForm
        data={compose({
          senders: [],
          replyTo: null,
          replyCopies: [
            { mailboxId: BOX, address: "sales@dream.test", direction: "INBOUND" },
            { mailboxId: BOX2, address: "lab@dream.test", direction: "OUTBOUND" },
          ],
        })}
        replyId={MSG}
      />,
    );
    expect(choose).toContain("Which copy are you replying to?");
    expect(choose).toContain(`href="/crm/email/compose?replyTo=${MSG}&amp;mailboxId=${BOX}"`);
    expect(choose).toContain(`href="/crm/email/compose?replyTo=${MSG}&amp;mailboxId=${BOX2}"`);
    expect(choose).not.toContain("No mailbox can send");

    const own = html(
      <ComposeForm
        data={compose({ recipientChoices: [{ address: "lab@dream.test", own: true }] })}
      />,
      "tr",
    );
    expect(own).toContain("Alıcı otomatik doldurulmadı");
    expect(own).toContain("lab@dream.test ekle (kendi adresiniz)");
    // "To" stays empty until the author chooses.
    expect(own).toMatch(/<input id="[^"]*-to"[^>]*value=""/);
  });

  it("names the tab Reply for a reply (DP-393), New e-mail otherwise", async () => {
    ui.locale = "tr";
    const reply = await ComposeModule.generateMetadata({
      searchParams: Promise.resolve({ replyTo: MSG }),
    } as never);
    expect(reply.title).toBe("Yanıtla");
    const fresh = await ComposeModule.generateMetadata({
      searchParams: Promise.resolve({}),
    } as never);
    expect(fresh.title).toBe("Yeni e-posta");
    ui.locale = "en";
    expect(
      (
        await ComposeModule.generateMetadata({
          searchParams: Promise.resolve({ replyTo: MSG }),
        } as never)
      ).title,
    ).toBe("Reply");
  });

  it("says Message not found (not Company not found) in the pane and the full page, TR and EN", async () => {
    const pane = await inbox({ m: MSG2 }, "tr");
    expect(pane).toContain("İleti bulunamadı");
    expect(pane).not.toContain("Firma bulunamadı");
    ui.locale = "en";
    const page = html(
      await MessagePage({
        params: Promise.resolve({ id: MSG2 }),
        searchParams: Promise.resolve({}),
      } as never),
    );
    expect(page).toContain("Message not found");
    expect(page).not.toContain("Company not found");
  });
});

describe("DP-393 counters at their limit", () => {
  it("shows 100+ and 1000+ instead of a number that looks exact", async () => {
    const out = await inbox({}, "en", overview({ reviewCount: 101, unreadCount: 1001 }));
    expect(out).toContain("100+");
    expect(out).toContain("1,000+ unread");
    const exact = await inbox({}, "tr", overview({ reviewCount: 100, unreadCount: 7 }));
    expect(exact).not.toContain("100+");
    expect(exact).toContain("7 okunmamış");
  });
});

describe("DP-392 read state per copy", () => {
  it("offers Mark as unread on a read copy and Mark as read on an unread one", () => {
    expect(html(<ReadState messageId={MSG} copy={COPY} />)).toContain("Mark as unread");
    expect(html(<ReadState messageId={MSG} copy={RECEIVED} />, "tr")).toContain(
      "Okundu olarak işaretle",
    );
    expect(html(<ReadState messageId={MSG} copy={SENT} />)).toBe("");
  });

  it("tells what became of the change at the provider, in words", () => {
    const text = (copy: CrmEmailCopy, locale: AdminLocale = "en") =>
      html(<ReadState messageId={MSG} copy={copy} />, locale);
    expect(text({ ...COPY, readSync: "PENDING" })).toContain("Being set at the provider");
    expect(text({ ...COPY, readSync: "NO_PERMISSION" }, "tr")).toContain(
      "Yalnız CRM&#x27;de değişti: bu posta kutusunun onayı",
    );
    expect(
      text({ ...COPY, readSync: "FAILED", readSyncError: "not_found", readScope: true }),
    ).toContain("no longer in this mailbox at the provider");
    expect(text({ ...COPY, readSync: "FAILED", readSyncError: "rate_limited" }, "tr")).toContain(
      "Sağlayıcıda değiştirilemedi",
    );
    expect(text({ ...COPY, readSync: "UNSUPPORTED" })).toContain("it has no Message-ID");
  });

  it("sends only the shown copy's mailbox when marking", async () => {
    const calls: unknown[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      calls.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ outcome: "updated", updated: 1, copy: SENT }), {
        status: 200,
      });
    });
    await client.markEmailRead(MSG, BOX2, false);
    expect(calls).toEqual([{ mailboxId: BOX2, read: false }]);
  });
});

describe("DP-392 read sync in the e-mail settings", () => {
  it("asks for the read permission only when the owner ticks it", () => {
    const out = html(<ConnectMailbox overview={overview()} />);
    expect(out).toContain("Keep read / unread in step with the provider");
    expect(out).toMatch(/<input id="[^"]*-read-sync" type="checkbox"(?![^>]*checked)/);
    expect(html(<ConnectMailbox overview={overview()} />, "tr")).toContain(
      "Okundu / okunmadı durumunu sağlayıcıyla eşitle",
    );
  });

  it("shows read sync per mailbox and offers to authorise it (OAuth without it only)", () => {
    const out = html(
      <MailboxList
        mailboxes={[
          mailbox(),
          mailbox({ id: BOX2, provider: "MICROSOFT", address: "lab@dream.test", readScope: true }),
          mailbox({
            id: "0190f3a0-0000-7000-8000-000000000a03",
            provider: "IMAP",
            address: "info@dream.test",
            readScope: true,
          }),
        ]}
      />,
    );
    expect(out).toContain("Read state in the CRM only");
    expect(out.match(/Read sync on/g)).toHaveLength(2);
    expect(out.match(/Authorise read sync/g)).toHaveLength(1);
    const tr = html(<MailboxList mailboxes={[mailbox()]} />, "tr");
    expect(tr).toContain("Okundu eşitlemesi için yetkilendir");
    expect(tr).toContain("Mevcut onayınız kendiliğinden genişletilmez.");
  });

  it("starts a consent with readSync only when asked", async () => {
    const bodies: unknown[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ authorizeUrl: "https://example.test/x" }), {
        status: 200,
      });
    });
    await client.startConnect(BV, "GMAIL", 7);
    await client.startConnect(BV, "GMAIL", undefined, true);
    expect(bodies).toEqual([
      { siteId: BV, provider: "GMAIL", historyDays: 7 },
      { siteId: BV, provider: "GMAIL", readSync: true },
    ]);
  });
});

describe("DP-401 opening reads a copy once; marking it unread lasts", () => {
  it("follows the regression flow: open, mark unread, refresh, switch and come back, mark read", () => {
    const state = { key: null as string | null };
    const A = `${MSG}:${BOX}`;
    const B = `${MSG2}:${BOX}`;
    // 1. Opening an unread copy reads it.
    expect(openingMarksRead(A, true, state)).toBe(true);
    // The refresh after reading shows it read: nothing to do.
    expect(openingMarksRead(A, false, state)).toBe(false);
    // 2. + 3. Marked unread: every later render and refresh of the same open copy keeps it unread.
    for (let i = 0; i < 5; i++) expect(openingMarksRead(A, true, state)).toBe(false);
    // 4. Another message, then back: coming back is opening it again — it is read again
    //    (the defined behaviour; the same as opening it from the list).
    expect(openingMarksRead(B, false, state)).toBe(false);
    expect(openingMarksRead(A, true, state)).toBe(true);
    // The other mailbox's copy of the same e-mail is its own opening.
    expect(openingMarksRead(`${MSG}:${BOX2}`, true, state)).toBe(true);
  });

  it("renders the opening tracker for read copies too (so a re-render never counts as an opening)", async () => {
    // The pane renders the (invisible) tracker for any received copy, read or not; the console
    // marks the copy read only through it, once per opening.
    reads.set(`${ADMIN_CRM_EMAIL_API}/messages/${MSG}?mailboxId=${BOX}`, {
      ...OWN_TO_OWN,
      copy: { ...RECEIVED, read: true },
    });
    const out = await inbox({ m: MSG, mb: BOX });
    expect(out).toContain("Mark as unread");
  });
});

describe("DP-402 the conversation as seen from the shown copy", () => {
  it("keeps each conversation entry's copy in its link (pane and full page)", async () => {
    reads.set(`${ADMIN_CRM_EMAIL_API}/messages/${MSG}?mailboxId=${BOX}`, {
      ...OWN_TO_OWN,
      thread: [
        {
          ...summary(),
          id: MSG2,
          subject: "Earlier",
          direction: "INBOUND",
          mailboxId: BOX,
          from: { address: "lab@dream.test", name: null },
        },
      ],
    });
    const out = await inbox({ m: MSG, mb: BOX });
    expect(out).toContain(`href="/crm/email/inbox?m=${MSG2}&amp;mb=${BOX}"`);
    // Received in the shown mailbox: its sender, not "To: …".
    expect(out).toMatch(/lab@dream\.test<\/span><time/);
    expect(messageHref(MSG2, BOX)).toBe(`/crm/email/messages/${MSG2}?mailboxId=${BOX}`);
    expect(messageHref(MSG2)).toBe(`/crm/email/messages/${MSG2}`);
  });
});

describe("DP-414 a copy marked unread stays unread through reloads; only a real opening reads it", () => {
  const A = `${MSG}:${BOX}`;
  const B = `${MSG2}:${BOX}`;
  const ORIGIN = "https://localhost:3114";
  const reloadOf = (path: string) => ({ type: "reload", name: `${ORIGIN}${path}` });

  it("knows a reload or a history step of the page that showed this copy (pane and full page)", () => {
    expect(restoredView(A, reloadOf(`/crm/email/inbox?m=${MSG}&mb=${BOX}`))).toBe(true);
    expect(
      restoredView(A, {
        type: "back_forward",
        name: `${ORIGIN}/crm/email/inbox?m=${MSG}&mb=${BOX}`,
      }),
    ).toBe(true);
    expect(restoredView(A, reloadOf(`/crm/email/messages/${MSG}?mailboxId=${BOX}`))).toBe(true);
    // Without a mailbox in the address the page shows the default copy: the same view.
    expect(restoredView(A, reloadOf(`/crm/email/inbox?m=${MSG}`))).toBe(true);
    // Another copy, another message, the list only, or a fresh navigation: an opening.
    expect(restoredView(A, reloadOf(`/crm/email/inbox?m=${MSG}&mb=${BOX2}`))).toBe(false);
    expect(restoredView(A, reloadOf(`/crm/email/inbox?m=${MSG2}&mb=${BOX}`))).toBe(false);
    expect(restoredView(A, reloadOf("/crm/email/inbox"))).toBe(false);
    expect(
      restoredView(A, { type: "navigate", name: `${ORIGIN}/crm/email/inbox?m=${MSG}&mb=${BOX}` }),
    ).toBe(false);
    expect(restoredView(A, undefined)).toBe(false);
  });

  it("follows the decision: F5, refresh and polling keep it unread; another message and back, or the list, read it", () => {
    // The page was reloaded (F5) while it showed A, which the user had marked unread.
    const state = { key: null as string | null };
    const reloadedA = (key: string) => key === A;
    expect(openingMarksRead(A, true, state, reloadedA)).toBe(false);
    // router.refresh / Refresh / any later render of the same copy: still nothing.
    for (let i = 0; i < 5; i++) expect(openingMarksRead(A, true, state, reloadedA)).toBe(false);
    // Another message, then back: an opening — read.
    expect(openingMarksRead(B, false, state, reloadedA)).toBe(false);
    expect(openingMarksRead(A, true, state, reloadedA)).toBe(true);
    // Marked unread again; a click on its row in the list (the copy already shown) reads it.
    expect(openingMarksRead(A, true, state, reloadedA)).toBe(false);
    requestOpening(A, state);
    expect(openingMarksRead(A, true, state, reloadedA)).toBe(true);
    // The request is used up: the refresh after reading changes nothing.
    expect(openingMarksRead(A, true, state, reloadedA)).toBe(false);
  });

  it("asks only the clicked copy: the copy still shown while the next one loads is not read", () => {
    const state = { key: A as string | null };
    requestOpening(B, state);
    // A re-checks first (the click wakes the trackers): not the requested copy, nothing happens.
    expect(openingMarksRead(A, true, state, () => false)).toBe(false);
    expect(openingMarksRead(B, true, state, () => false)).toBe(true);
    // A row without a mailbox asks for whichever copy of that message is then shown.
    const s2 = { key: A as string | null };
    requestOpening(copyKey(MSG, null), s2);
    expect(openingMarksRead(A, true, s2, () => false)).toBe(true);
  });

  it("a reload of the list (no message in the address) does not stop the first opening", () => {
    const state = { key: null as string | null };
    const listReload = (key: string) => restoredView(key, reloadOf("/crm/email/inbox"));
    expect(openingMarksRead(A, true, state, listReload)).toBe(true);
  });

  it("keeps each tab's openings apart (one tab neither reads for nor blocks another)", () => {
    const tab1 = { key: null as string | null };
    const tab2 = { key: null as string | null };
    // Tab 1 opens A (reads it); tab 2 then shows A after the user marked it unread there and
    // reloaded: tab 1's opening does not count in tab 2, and tab 2's reload keeps it unread.
    expect(openingMarksRead(A, true, tab1, () => false)).toBe(true);
    expect(openingMarksRead(A, true, tab2, (k) => k === A)).toBe(false);
    // Tab 2 asking from its list reads it; tab 1 is unaffected (no request of its own).
    requestOpening(A, tab2);
    expect(openingMarksRead(A, true, tab1, () => false)).toBe(false);
    expect(openingMarksRead(A, true, tab2, () => false)).toBe(true);
  });

  it("renders the list rows as plain links (an opening request on click; the address unchanged)", async () => {
    const out = await inbox();
    expect(out).toMatch(/<a [^>]*href="\/crm\/email\/inbox\?m=/);
  });
});

describe("DP-403 the narrow screen is no wider than the phone", () => {
  it("makes the scrolling folder and account rows the containing block of their screen-reader texts", async () => {
    const out = await inbox();
    // The rows (shown below xl) clip the absolutely positioned sr-only counts inside them.
    const rows =
      out.match(/<ul[^>]*class="relative -mx-1 flex gap-1 overflow-x-auto px-1 pb-1"/g) ?? [];
    expect(rows.length).toBeGreaterThanOrEqual(1);
    expect(out).not.toMatch(/class="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1"/);
  });
});
