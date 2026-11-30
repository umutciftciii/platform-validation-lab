/**
 * DP-392 (ADR-032 D25) and DP-393: the parts of the read state and of the copy answered that need
 * no database — the consent's read scope (asked for only when chosen), the providers' read state
 * on listed messages and in their change feeds, setting it at Gmail and Graph against recorded
 * answers (a fake `fetch`; no network), the fake provider, the worker's read states of a page,
 * the copy a folder row is of, the unread rule per copy, and the recipients of a reply between
 * one's own mailboxes. The queue, the worker and isolation run against the database in
 * leads.int.test.ts ("DP-392 / DP-393").
 */
import { describe, expect, it } from "vitest";
import { readsOf } from "../../../src/crm/email/email-sync.service.js";
import { replyRecipients } from "../../../src/crm/email/email-send.service.js";
import { copyUnread, folderCopy } from "../../../src/crm/email/email.service.js";
import { FakeMailAdapter, FakeMailServer } from "../../../src/crm/email/providers/fake.js";
import {
  GMAIL_MODIFY_SCOPE,
  GMAIL_SCOPE,
  GMAIL_SEND_SCOPE,
  GmailAdapter,
  gmailMessage,
} from "../../../src/crm/email/providers/gmail.js";
import { graphMessage, MicrosoftAdapter } from "../../../src/crm/email/providers/microsoft.js";
import { NO_LOOKUPS, type ProviderMessage } from "../../../src/crm/email/providers/types.js";

/** Not a credential: a placeholder made at run time (no literal for secret scanners). */
const FAKE_SECRET = "z".repeat(16);
const signal = () => new AbortController().signal;
const json = (status: number, body: unknown) =>
  new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

function recorder(answer: (url: string, init: RequestInit) => Response) {
  const calls: { url: string; method: string; body: unknown; headers: Headers }[] = [];
  const fetchImpl = async (url: string, init: RequestInit) => {
    calls.push({
      url,
      method: String(init.method ?? "GET"),
      body: typeof init.body === "string" ? safeJson(init.body) : (init.body ?? null),
      headers: new Headers(init.headers),
    });
    return answer(url, init);
  };
  return { calls, fetchImpl };
}
const safeJson = (v: string): unknown => {
  try {
    return JSON.parse(v) as unknown;
  } catch {
    return v;
  }
};
const gmail = (fetchImpl: (url: string, init: RequestInit) => Promise<Response>) =>
  new GmailAdapter({ clientId: "gid-12345678", clientSecret: FAKE_SECRET }, fetchImpl);
const graph = (fetchImpl: (url: string, init: RequestInit) => Promise<Response>) =>
  new MicrosoftAdapter(
    { clientId: "mid-12345678", clientSecret: FAKE_SECRET, tenant: "organizations" },
    fetchImpl,
  );
const AUTH = { state: "s".repeat(20), codeChallenge: "c".repeat(43), redirectUri: "https://a/cb" };

describe("DP-392 consent: the read permission is asked for only when chosen", () => {
  it("Gmail: gmail.modify only with readSync; canMarkRead from the granted scopes", async () => {
    const plainScopes = new URL(gmail(fetch).authorizeUrl(AUTH)).searchParams.get("scope");
    expect(plainScopes?.split(" ")).toEqual([GMAIL_SCOPE, GMAIL_SEND_SCOPE]);
    const withRead = new URL(gmail(fetch).authorizeUrl({ ...AUTH, readSync: true }));
    expect(withRead.searchParams.get("scope")?.split(" ")).toEqual([
      GMAIL_SCOPE,
      GMAIL_SEND_SCOPE,
      GMAIL_MODIFY_SCOPE,
    ]);
    // Never added to an earlier consent behind the owner's back.
    expect(withRead.searchParams.get("include_granted_scopes")).toBe("false");
    const token = (scope: string) =>
      recorder(() =>
        json(200, { access_token: "AT", refresh_token: "RT", expires_in: 3600, scope }),
      );
    const granted = await gmail(
      token(`${GMAIL_SCOPE} ${GMAIL_SEND_SCOPE} ${GMAIL_MODIFY_SCOPE}`).fetchImpl,
    ).exchangeCode(
      { code: "c", codeVerifier: "v", redirectUri: "https://a/cb" },
      { signal: signal() },
    );
    expect(granted).toMatchObject({ canSend: true, canMarkRead: true });
    const declined = await gmail(
      token(`${GMAIL_SCOPE} ${GMAIL_SEND_SCOPE}`).fetchImpl,
    ).exchangeCode(
      { code: "c", codeVerifier: "v", redirectUri: "https://a/cb" },
      { signal: signal() },
    );
    expect(declined.canMarkRead).toBe(false);
  });

  it("Microsoft: Mail.ReadWrite only with readSync, in the consent, the code exchange and the refresh", async () => {
    const scopes = (url: string) => new URL(url).searchParams.get("scope")?.split(" ") ?? [];
    expect(scopes(graph(fetch).authorizeUrl(AUTH))).not.toContain("Mail.ReadWrite");
    expect(scopes(graph(fetch).authorizeUrl({ ...AUTH, readSync: true }))).toContain(
      "Mail.ReadWrite",
    );
    const r = recorder(() =>
      json(200, {
        access_token: "AT",
        refresh_token: "RT",
        expires_in: 3600,
        scope: "openid User.Read Mail.Read Mail.Send Mail.ReadWrite",
      }),
    );
    const m = graph(r.fetchImpl);
    const granted = await m.exchangeCode(
      { code: "c", codeVerifier: "v", redirectUri: "https://a/cb", readSync: true },
      { signal: signal() },
    );
    expect(granted).toMatchObject({ canSend: true, canMarkRead: true });
    await m.refresh("RT", { signal: signal() });
    await m.refresh("RT", { signal: signal(), readSync: true });
    const sent = r.calls.map((c) => new URLSearchParams(String(c.body)).get("scope") ?? "");
    expect(sent[0]).toContain("Mail.ReadWrite");
    expect(sent[1]).not.toContain("Mail.ReadWrite");
    expect(sent[2]).toContain("Mail.ReadWrite");
  });
});

describe("DP-392 the provider's read state", () => {
  const raw = (labels: string[]) => ({
    id: "m1",
    threadId: "t1",
    labelIds: labels,
    internalDate: String(Date.parse("2026-11-30T10:00:00Z")),
    payload: {
      mimeType: "text/plain",
      headers: [
        { name: "From", value: "x@y.test" },
        { name: "To", value: "a@b.test" },
        { name: "Subject", value: "S" },
      ],
      body: { data: Buffer.from("hi").toString("base64url") },
    },
  });

  it("Gmail: read is the absence of UNREAD", () => {
    expect(gmailMessage(raw(["INBOX", "UNREAD"]))?.seen).toBe(false);
    expect(gmailMessage(raw(["INBOX"]))?.seen).toBe(true);
  });

  it("Graph: isRead of received mail (a delta link without it: not told)", () => {
    const g = { id: "g1", from: { emailAddress: { address: "x@y.test" } }, body: {} };
    expect(graphMessage({ ...g, isRead: false }, "inbox")?.seen).toBe(false);
    expect(graphMessage({ ...g, isRead: true }, "inbox")?.seen).toBe(true);
    expect(graphMessage(g, "inbox")?.seen).toBeUndefined();
    expect(graphMessage({ ...g, isRead: true }, "sentitems")?.seen).toBeUndefined();
  });

  it("Gmail history: label changes of UNREAD become read states (the last one wins)", async () => {
    const r = recorder((url) =>
      /\/history\?/.test(url)
        ? json(200, {
            historyId: "120",
            history: [
              { labelsAdded: [{ message: { id: "a" }, labelIds: ["UNREAD"] }] },
              { labelsRemoved: [{ message: { id: "b" }, labelIds: ["UNREAD"] }] },
              { labelsRemoved: [{ message: { id: "c" }, labelIds: ["STARRED"] }] },
              { labelsRemoved: [{ message: { id: "a" }, labelIds: ["UNREAD", "INBOX"] }] },
            ],
          })
        : json(404, { error: { code: 404 } }),
    );
    const page = await gmail(r.fetchImpl).current(
      "AT",
      JSON.stringify({ v: 1, phase: "history", h: "100" }),
      { pageSize: 50, historyFrom: new Date(), lookups: NO_LOOKUPS },
      { signal: signal() },
    );
    const q = new URL(r.calls[0]!.url).searchParams;
    expect(q.getAll("historyTypes")).toEqual(["messageAdded", "labelAdded", "labelRemoved"]);
    expect(page.reads).toEqual([
      { providerMessageId: "a", seen: true },
      { providerMessageId: "b", seen: true },
    ]);
  });

  it("Graph delta: a held received copy's isRead is reported, a sent one's never", async () => {
    const delta =
      "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=x";
    const sentDelta =
      "https://graph.microsoft.com/v1.0/me/mailFolders/sentitems/messages/delta?$deltatoken=y";
    const r = recorder((url) =>
      url.includes("/inbox/")
        ? json(200, {
            value: [{ id: "held", isRead: true }],
            "@odata.deltaLink": delta,
          })
        : json(200, { value: [{ id: "sent-held", isRead: true }], "@odata.deltaLink": sentDelta }),
    );
    const page = await graph(r.fetchImpl).current(
      "AT",
      JSON.stringify({ v: 2, links: { inbox: delta, sentitems: sentDelta } }),
      {
        pageSize: 50,
        historyFrom: new Date(),
        lookups: { known: async (ids) => new Set(ids), probe: async () => new Set() },
      },
      { signal: signal() },
    );
    expect(page.messages).toEqual([]);
    expect(page.reads).toEqual([{ providerMessageId: "held", seen: true }]);
  });
});

describe("DP-392 setting the read state at the provider", () => {
  const items = [
    { providerMessageId: "m1", internetMessageId: "a@b", seen: true },
    { providerMessageId: "gone", internetMessageId: "c@d", seen: false },
  ];

  it("Gmail: messages.modify (UNREAD removed / added); a deleted copy is gone", async () => {
    const r = recorder((url) =>
      url.includes("/gone/") ? json(404, { error: {} }) : json(200, {}),
    );
    const out = await gmail(r.fetchImpl).setRead("AT", items, { signal: signal() });
    expect(out).toEqual(["done", "gone"]);
    expect(r.calls.map((c) => [c.method, new URL(c.url).pathname, c.body])).toEqual([
      ["POST", "/gmail/v1/users/me/messages/m1/modify", { removeLabelIds: ["UNREAD"] }],
      ["POST", "/gmail/v1/users/me/messages/gone/modify", { addLabelIds: ["UNREAD"] }],
    ]);
  });

  it("Gmail: a consent without gmail.modify is permission_denied per copy; a quota answer throws", async () => {
    const scope = recorder(() =>
      json(403, {
        error: {
          code: 403,
          status: "PERMISSION_DENIED",
          errors: [{ reason: "insufficientPermissions" }],
        },
      }),
    );
    expect(await gmail(scope.fetchImpl).setRead("AT", items, { signal: signal() })).toEqual([
      "permission_denied",
      "permission_denied",
    ]);
    const quota = recorder(() =>
      json(429, { error: { code: 429, errors: [{ reason: "rateLimitExceeded" }] } }),
    );
    await expect(
      gmail(quota.fetchImpl).setRead("AT", items, { signal: signal() }),
    ).rejects.toMatchObject({ code: "rate_limited" });
  });

  it("Graph: PATCH isRead on the immutable id; 404 gone, 403 permission_denied", async () => {
    const r = recorder((url) =>
      url.endsWith("/gone")
        ? json(404, { error: { code: "ErrorItemNotFound" } })
        : json(200, { id: "m1" }),
    );
    expect(await graph(r.fetchImpl).setRead("AT", items, { signal: signal() })).toEqual([
      "done",
      "gone",
    ]);
    expect(r.calls[0]).toMatchObject({ method: "PATCH", body: { isRead: true } });
    expect(r.calls[0]!.headers.get("prefer")).toBe('IdType="ImmutableId"');
    expect(r.calls[1]!.body).toEqual({ isRead: false });
    const denied = recorder(() => json(403, { error: { code: "ErrorAccessDenied" } }));
    expect(
      await graph(denied.fetchImpl).setRead("AT", items.slice(0, 1), { signal: signal() }),
    ).toEqual(["permission_denied"]);
  });

  it("the fake provider: records writes, reports them back, and fails on request", async () => {
    const server = new FakeMailServer();
    const a = new FakeMailAdapter("GMAIL", server);
    const id = server.deliver("box@x.test", {
      providerThreadId: null,
      internetMessageId: "i@x",
      subject: "S",
      from: { address: "y@x.test", name: null },
      to: ["box@x.test"],
      cc: [],
      sentAt: new Date(),
      sent: null,
      seen: false,
      bodyText: "b",
      bodyHtml: null,
      attachments: [],
    });
    const token = "fake-access:box@x.test";
    expect(
      await a.setRead(token, [{ providerMessageId: id, internetMessageId: "i@x", seen: true }]),
    ).toEqual(["done"]);
    expect(server.readWrites).toEqual([
      { address: "box@x.test", providerMessageId: id, seen: true },
    ]);
    expect(server.takeReadChanges("box@x.test")).toEqual([{ providerMessageId: id, seen: true }]);
    server.failNext("box@x.test", "permission_denied", { stream: "read" });
    // A read failure is never taken by the sync's own calls.
    server.failNext("box@x.test", "rate_limited", { stream: "read" });
    const page = await a.current("fake-access:box@x.test", "c:1", {
      pageSize: 10,
      historyFrom: new Date(),
      lookups: NO_LOOKUPS,
    });
    expect(page.messages).toEqual([]);
    expect(
      await a.setRead(token, [{ providerMessageId: id, internetMessageId: "i@x", seen: false }]),
    ).toEqual(["permission_denied"]);
    await expect(
      a.setRead(token, [{ providerMessageId: id, internetMessageId: "i@x", seen: false }]),
    ).rejects.toMatchObject({ code: "rate_limited" });
    expect(server.readWrites).toHaveLength(1);
  });
});

describe("DP-392 the worker's read states of a page", () => {
  const pm = (id: string, seen: boolean | undefined): ProviderMessage => ({
    providerMessageId: id,
    providerThreadId: null,
    internetMessageId: null,
    subject: "",
    from: { address: "x@y.test", name: null },
    to: [],
    cc: [],
    sentAt: new Date(),
    sent: null,
    bodyText: "",
    bodyHtml: null,
    attachments: [],
    ...(seen === undefined ? {} : { seen }),
  });

  it("one state per copy: a listed received copy wins over an older change; sent copies none", () => {
    const out = readsOf(
      [
        { providerMessageId: "a", seen: false },
        { providerMessageId: "b", seen: true },
      ],
      [pm("a", true), pm("s", true), pm("u", undefined)],
      [
        { providerMessageId: "a", direction: "INBOUND" },
        { providerMessageId: "s", direction: "OUTBOUND" },
        { providerMessageId: "u", direction: "INBOUND" },
      ],
    );
    expect(out).toEqual([
      { providerMessageId: "a", seen: true },
      { providerMessageId: "b", seen: true },
    ]);
  });
});

describe("DP-392 / DP-393 the copy a view is of", () => {
  const connected = new Date("2026-11-30T09:00:00Z");
  const since = new Map([
    ["box-a", connected],
    ["box-b", connected],
  ]);
  const copy = (mailboxId: string, direction: "INBOUND" | "OUTBOUND", over = {}) => ({
    mailboxId,
    direction,
    readAt: null as Date | null,
    detachedAt: null as Date | null,
    providerSeen: null as boolean | null,
    readSync: null as string | null,
    ...over,
  });
  const after = new Date("2026-11-30T10:00:00Z");
  const before = new Date("2026-11-29T10:00:00Z");

  it("an e-mail between one's own mailboxes: the Inbox row is the received copy, Sent the sent one", () => {
    const sightings = [copy("box-a", "OUTBOUND"), copy("box-b", "INBOUND")];
    expect(folderCopy(after, sightings, since, "INBOUND")?.mailboxId).toBe("box-b");
    expect(folderCopy(after, sightings, since, "OUTBOUND")?.mailboxId).toBe("box-a");
    // Not one of the caller's mailboxes, or detached: never the row's copy.
    expect(folderCopy(after, [copy("box-x", "INBOUND")], since, "INBOUND")).toBeUndefined();
    expect(
      folderCopy(after, [copy("box-b", "INBOUND", { detachedAt: after })], since, "INBOUND"),
    ).toBeUndefined();
  });

  it("received in two of one's mailboxes: the unread copy first, else the first by id", () => {
    const both = [copy("box-b", "INBOUND"), copy("box-a", "INBOUND", { readAt: after })];
    expect(folderCopy(after, both, since, "INBOUND")?.mailboxId).toBe("box-b");
    const read = [
      copy("box-b", "INBOUND", { readAt: after }),
      copy("box-a", "INBOUND", { readAt: after }),
    ];
    expect(folderCopy(after, read, since, "INBOUND")?.mailboxId).toBe("box-a");
  });

  it("unread per copy: the provider's or the CRM's known state, else DP-391's connection rule", () => {
    expect(copyUnread(after, copy("box-a", "INBOUND"), connected)).toBe(true);
    expect(copyUnread(before, copy("box-a", "INBOUND"), connected)).toBe(false);
    // Told unread by the provider: unread even from the history scan.
    expect(copyUnread(before, copy("box-a", "INBOUND", { providerSeen: false }), connected)).toBe(
      true,
    );
    // Marked unread in the CRM (waiting for the provider, or without permission).
    expect(
      copyUnread(before, copy("box-a", "INBOUND", { readSync: "NO_PERMISSION" }), connected),
    ).toBe(true);
    expect(copyUnread(after, copy("box-a", "INBOUND", { readAt: after }), connected)).toBe(false);
    expect(copyUnread(after, copy("box-a", "OUTBOUND"), connected)).toBe(false);
    expect(copyUnread(after, copy("box-a", "INBOUND"), undefined)).toBe(false);
  });
});

describe("DP-393 who a reply between one's own mailboxes goes to", () => {
  const own = new Set(["sales@dream.test", "lab@dream.test"]);
  const m = { fromAddress: "lab@dream.test", toAddresses: ["sales@dream.test"], ccAddresses: [] };

  it("answering the received copy: the sender is one's own address — nothing is guessed", () => {
    expect(replyRecipients(m, false, own, false)).toEqual({
      to: [],
      cc: [],
      choices: [
        { address: "lab@dream.test", own: true },
        { address: "sales@dream.test", own: true },
      ],
    });
  });

  it("with someone else in Cc: still a choice (theirs first), not a silent guess", () => {
    const r = replyRecipients({ ...m, ccAddresses: ["boss@acme.example"] }, false, own, true);
    expect(r.to).toEqual([]);
    expect(r.cc).toEqual([]);
    expect(r.choices[0]).toEqual({ address: "boss@acme.example", own: false });
  });

  it("answering a copy received from outside: its sender, never one's own address", () => {
    expect(
      replyRecipients(
        { fromAddress: "mira@acme.example", toAddresses: ["sales@dream.test"], ccAddresses: [] },
        false,
        own,
        false,
      ),
    ).toEqual({ to: ["mira@acme.example"], cc: [], choices: [] });
  });
});
