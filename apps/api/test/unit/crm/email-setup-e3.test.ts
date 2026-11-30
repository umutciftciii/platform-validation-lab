/**
 * EMAIL-SETUP E3 (DP-369, ADR-032 D23): the quota rules (kind, wait, pace), the Gmail adapter's
 * cheaper reads (ids the mailbox holds never read; sent and bulk mail as headers first, in full
 * only when the store could keep it; quota units counted), a page cut short by a quota answer,
 * Microsoft Graph's history listing and throttling, and the console's view of the streams.
 * The database side (claim, store, probe, wait) is tested in leads.int.test.ts.
 */
import { afterEach, describe, expect, it } from "vitest";
import { historyFromOf } from "../../../src/crm/email/email-sync.service.js";
import { openVerifier, syncOf } from "../../../src/crm/email/email.service.js";
import { GmailAdapter } from "../../../src/crm/email/providers/gmail.js";
import { READ_RETRY } from "../../../src/crm/email/providers/http.js";
import { MicrosoftAdapter } from "../../../src/crm/email/providers/microsoft.js";
import {
  MailProviderError,
  newMeter,
  NO_LOOKUPS,
  type ProbeItem,
  type SyncLookups,
} from "../../../src/crm/email/providers/types.js";
import {
  GMAIL_UNITS,
  paceSeconds,
  quotaKindOf,
  quotaWaitSeconds,
} from "../../../src/crm/email/quota.js";

const signal = new AbortController().signal;
const client = { clientId: "cid-12345678", clientSecret: "x".repeat(16) };

function routes(
  list: [
    RegExp,
    (url: string) => { status?: number; body: unknown; headers?: Record<string, string> },
  ][],
) {
  const calls: string[] = [];
  const fetchImpl = async (url: string) => {
    calls.push(url);
    const r = list.find(([re]) => re.test(url));
    if (!r) return new Response("{}", { status: 404 });
    const a = r[1](url);
    return new Response(JSON.stringify(a.body), {
      status: a.status ?? 200,
      headers: { "content-type": "application/json", ...(a.headers ?? {}) },
    });
  };
  return { calls, fetchImpl };
}

const gmail = (id: string, labels: string[], from = "x@else.example") => ({
  id,
  threadId: `t-${id}`,
  labelIds: labels,
  internalDate: String(Date.parse("2026-11-29T10:00:00Z")),
  payload: {
    mimeType: "text/plain",
    headers: [
      { name: "From", value: from },
      { name: "To", value: "me@dream.test" },
      { name: "Subject", value: `S ${id}` },
      { name: "Message-ID", value: `<${id}@x.example>` },
    ],
    body: { data: Buffer.from("t").toString("base64url") },
  },
});
const rateLimited = () => ({
  status: 403,
  body: {
    error: { code: 403, status: "PERMISSION_DENIED", errors: [{ reason: "rateLimitExceeded" }] },
  },
});

afterEach(() => {
  READ_RETRY.random = Math.random;
});

describe("EMAIL-SETUP E3 quota rules", () => {
  const err = (status: number, reason: string | null) =>
    new MailProviderError("rate_limited", status, { reason });

  it("tells the kinds of quota answer apart", () => {
    expect(quotaKindOf(err(403, "userRateLimitExceeded"))).toBe("user_rate");
    expect(quotaKindOf(err(403, "rateLimitExceeded"))).toBe("rate");
    expect(quotaKindOf(err(429, "RESOURCE_EXHAUSTED"))).toBe("rate");
    expect(quotaKindOf(err(429, "TooManyConcurrentRequests"))).toBe("concurrency");
    expect(quotaKindOf(err(403, "dailyLimitExceeded"))).toBe("daily");
    expect(quotaKindOf(err(403, "quotaExceeded"))).toBe("daily");
    expect(quotaKindOf(err(429, "ApplicationThrottled"))).toBe("throttled");
    expect(quotaKindOf(err(429, null))).toBe("throttled");
    expect(quotaKindOf(err(403, null))).toBe("rate");
    expect(quotaKindOf(new MailProviderError("provider_unavailable", 503))).toBeNull();
    expect(quotaKindOf(new MailProviderError("permission_denied", 403))).toBeNull();
  });

  it("waits the provider's Retry-After (never less, at most 10 % more), long or short", () => {
    expect(quotaWaitSeconds("rate", 120, 5, () => 0)).toBe(120);
    expect(quotaWaitSeconds("rate", 120, 0, () => 0.999)).toBe(132);
    expect(quotaWaitSeconds("throttled", 5, 3, () => 0)).toBe(5);
    expect(quotaWaitSeconds("throttled", 0, 0, () => 0)).toBe(1);
  });

  it("without Retry-After: base · 2^strikes with ±50 % jitter, capped; a daily quota at least an hour", () => {
    expect(quotaWaitSeconds("rate", null, 0, () => 0.5)).toBe(60);
    expect(quotaWaitSeconds("rate", null, 1, () => 0.5)).toBe(120);
    expect(quotaWaitSeconds("rate", null, 1, () => 0)).toBe(60);
    expect(quotaWaitSeconds("rate", null, 1, () => 0.999)).toBe(180);
    expect(quotaWaitSeconds("rate", null, 20, () => 0.999)).toBe(21_600);
    expect(quotaWaitSeconds("concurrency", null, 0, () => 0.5)).toBe(15);
    expect(quotaWaitSeconds("daily", null, 0, () => 0)).toBe(3_600);
  });

  it("paces the history stream by what a page cost, slower per strike", () => {
    const m = { ...newMeter(), units: 4_000, requests: 40 };
    expect(paceSeconds("GMAIL", m, 0)).toBe(60);
    expect(paceSeconds("GMAIL", m, 1)).toBe(120);
    expect(paceSeconds("GMAIL", m, 9)).toBe(480);
    expect(paceSeconds("MICROSOFT", m, 0)).toBe(6);
    expect(paceSeconds("IMAP", m, 0)).toBe(0);
    expect(paceSeconds("IMAP", m, 2)).toBe(20);
  });
});

describe("EMAIL-SETUP E3 Gmail: fewer full reads, counted units, a cut page", () => {
  const scan = JSON.stringify({ v: 2, k: "scan", a: 100, b: 200, s: 1 });

  it("reads sent and bulk mail as headers first and in full only what the store could keep; known ids never", async () => {
    const r = routes([
      [
        /\/messages\?/,
        () => ({ body: { messages: [{ id: "k1" }, { id: "s1" }, { id: "b1" }, { id: "s2" }] } }),
      ],
      [/\/messages\/s1\?/, () => ({ body: gmail("s1", ["SENT"], "me@dream.test") })],
      [/\/messages\/s2\?/, () => ({ body: gmail("s2", ["SENT"], "me@dream.test") })],
      [
        /\/messages\/b1\?/,
        () => ({ body: gmail("b1", ["INBOX", "CATEGORY_PROMOTIONS"], "partner@crm.example") }),
      ],
    ]);
    const probed: ProbeItem[] = [];
    const lookups: SyncLookups = {
      known: async (ids) => new Set(ids.filter((id) => id === "k1")),
      probe: async (items) => {
        probed.push(...items);
        return new Set(
          items
            .filter((i) => i.addresses.includes("partner@crm.example"))
            .map((i) => i.providerMessageId),
        );
      },
    };
    const meter = newMeter();
    const page = await new GmailAdapter(client, r.fetchImpl).history(
      "AT",
      scan,
      { pageSize: 50, lookups },
      { signal, meter },
    );
    expect(page.messages.map((m) => m.providerMessageId)).toEqual(["b1"]);
    expect(probed.map((p) => [p.providerMessageId, p.direction, p.bulk])).toEqual([
      ["s1", "OUTBOUND", false],
      ["b1", "INBOUND", true],
      ["s2", "OUTBOUND", false],
    ]);
    expect(r.calls.some((u) => /\/messages\/k1\?/.test(u))).toBe(false);
    expect(r.calls.filter((u) => /format=metadata/.test(u))).toHaveLength(3);
    expect(r.calls.filter((u) => /format=full/.test(u))).toHaveLength(1);
    expect(meter).toEqual({
      requests: 5,
      units: GMAIL_UNITS.list + 3 * GMAIL_UNITS.metadata + GMAIL_UNITS.full,
      fullReads: 1,
      metadataReads: 3,
    });
    // All four were examined (the known one included).
    expect(page.progress.processed).toBe(4);
    expect(page.more).toBe(false);
  });

  it("new mail by labels: received non-bulk in full at once, sent only when the store could keep it", async () => {
    const r = routes([
      [
        /\/history\?/,
        () => ({
          body: {
            history: [
              {
                messagesAdded: [
                  { message: { id: "i1", labelIds: ["INBOX", "CATEGORY_PERSONAL"] } },
                ],
              },
              { messagesAdded: [{ message: { id: "s1", labelIds: ["SENT"] } }] },
            ],
            historyId: "20",
          },
        }),
      ],
      [/\/messages\/i1\?/, () => ({ body: gmail("i1", ["INBOX"]) })],
      [/\/messages\/s1\?/, () => ({ body: gmail("s1", ["SENT"], "me@dream.test") })],
    ]);
    const lookups: SyncLookups = { known: NO_LOOKUPS.known, probe: async () => new Set() };
    const page = await new GmailAdapter(client, r.fetchImpl).current(
      "AT",
      JSON.stringify({ v: 1, phase: "history", h: "10" }),
      { pageSize: 50, historyFrom: new Date(), lookups },
      { signal },
    );
    expect(page.messages.map((m) => m.providerMessageId)).toEqual(["i1"]);
    expect(r.calls.filter((u) => /\/messages\/i1\?format=full/.test(u))).toHaveLength(1);
    expect(r.calls.filter((u) => /\/messages\/s1\?format=metadata/.test(u))).toHaveLength(1);
    expect(r.calls.some((u) => /\/messages\/s1\?format=full/.test(u))).toBe(false);
  });

  it("a quota answer in the middle keeps what was read, with the page's own position; no retry in the call", async () => {
    let n = 0;
    const r = routes([
      [/\/messages\?/, () => ({ body: { messages: [{ id: "a" }, { id: "b" }, { id: "c" }] } })],
      [
        /\/messages\/[abc]\?/,
        (url) =>
          ++n === 3 ? rateLimited() : { body: gmail(/messages\/(\w)/.exec(url)![1]!, ["INBOX"]) },
      ],
    ]);
    const plain = JSON.stringify({ v: 2, k: "scan", a: 100, b: 200, s: 0 });
    const e = (await new GmailAdapter(client, r.fetchImpl)
      .history("AT", plain, { pageSize: 50, lookups: NO_LOOKUPS }, { signal })
      .catch((x: unknown) => x)) as MailProviderError;
    expect(e).toMatchObject({ code: "rate_limited", reason: "rateLimitExceeded" });
    expect(e.partial?.messages.map((m) => m.providerMessageId)).toEqual(["a", "b"]);
    expect(e.partial?.cursor).toBe(plain);
    expect(r.calls.filter((u) => /\/messages\/c\?/.test(u))).toHaveLength(1);
  });

  it("fixes the position at the profile's history id and hands over the period (a pre-E3 cursor keeps its id)", async () => {
    const r = routes([
      [/\/profile$/, () => ({ body: { emailAddress: "me@dream.test", historyId: "77" } })],
    ]);
    const from = new Date("2026-11-23T00:00:00Z");
    const a = new GmailAdapter(client, r.fetchImpl);
    const fresh = await a.current(
      "AT",
      null,
      { pageSize: 50, historyFrom: from, lookups: NO_LOOKUPS },
      { signal },
    );
    expect(JSON.parse(fresh.cursor)).toEqual({ v: 1, phase: "history", h: "77" });
    expect(JSON.parse(fresh.history!.cursor!)).toMatchObject({
      v: 2,
      k: "scan",
      a: from.getTime() / 1000,
      s: 0,
    });
    const legacy = await a.current(
      "AT",
      JSON.stringify({ v: 1, phase: "initial", h: "55", p: "TOKEN" }),
      { pageSize: 50, historyFrom: from, lookups: NO_LOOKUPS },
      { signal },
    );
    expect(JSON.parse(legacy.cursor)).toEqual({ v: 1, phase: "history", h: "55" });
    expect(legacy.history?.cursor).toBeTruthy();
    expect(r.calls).toHaveLength(1); // the legacy cursor needed no profile call
    await expect(
      a.history("AT", "{broken", { pageSize: 5, lookups: NO_LOOKUPS }, { signal }),
    ).rejects.toMatchObject({
      code: "cursor_expired",
    });
  });
});

describe("EMAIL-SETUP E3 Microsoft Graph", () => {
  const ms = (r: ReturnType<typeof routes>) =>
    new MicrosoftAdapter({ ...client, tenant: "organizations" }, r.fetchImpl);
  const graph = (id: string, at: string, extra: Record<string, unknown> = {}) => ({
    id,
    conversationId: `c-${id}`,
    internetMessageId: `<${id}@x.example>`,
    subject: id,
    from: { emailAddress: { address: "x@else.example" } },
    toRecipients: [{ emailAddress: { address: "me@dream.test" } }],
    receivedDateTime: at,
    body: { contentType: "text", content: "t" },
    ...extra,
  });

  it("lists the period oldest first, skips what the mailbox holds before asking for attachments", async () => {
    const r = routes([
      [
        /mailFolders\/inbox\/messages\?/,
        () => ({
          body: {
            value: [
              graph("h1", "2026-11-24T10:00:00Z", { hasAttachments: true }),
              graph("h2", "2026-11-25T10:00:00Z", { hasAttachments: true }),
            ],
          },
        }),
      ],
      [/messages\/h2\/attachments/, () => ({ body: { value: [] } })],
    ]);
    const lookups: SyncLookups = {
      known: async (ids) => new Set(ids.filter((i) => i === "h1")),
      probe: NO_LOOKUPS.probe,
    };
    const scan = JSON.stringify({
      v: 2,
      k: "list",
      a: "2026-11-23T00:00:00Z",
      b: "2026-11-30T00:00:00Z",
      f: 0,
    });
    const page = await ms(r).history("AT", scan, { pageSize: 50, lookups }, { signal });
    expect(page.messages.map((m) => m.providerMessageId)).toEqual(["h2"]);
    expect(page.progress).toMatchObject({
      processed: 2,
      reachedAt: new Date("2026-11-25T10:00:00Z"),
    });
    expect(page.more).toBe(true); // Sent Items follow
    expect(JSON.parse(page.cursor)).toMatchObject({ f: 1 });
    const url = decodeURIComponent(r.calls[0]!);
    expect(url).toContain(
      "receivedDateTime ge 2026-11-23T00:00:00Z and receivedDateTime lt 2026-11-30T00:00:00Z",
    );
    expect(url).toContain("$orderby=receivedDateTime asc");
    expect(r.calls.some((u) => /h1\/attachments/.test(u))).toBe(false);
  });

  it("throttling (429 with Retry-After) keeps what was read and the delta position", async () => {
    const delta =
      "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=A";
    const sent =
      "https://graph.microsoft.com/v1.0/me/mailFolders/sentitems/messages/delta?$deltatoken=B";
    const r = routes([
      [
        /deltatoken=A/,
        () => ({
          body: { value: [graph("n1", "2026-11-30T09:00:00Z")], "@odata.deltaLink": `${delta}2` },
        }),
      ],
      [
        /deltatoken=B/,
        () => ({
          status: 429,
          body: { error: { code: "ApplicationThrottled" } },
          headers: { "retry-after": "30" },
        }),
      ],
    ]);
    const cursor = JSON.stringify({ v: 2, links: { inbox: delta, sentitems: sent } });
    const e = (await ms(r)
      .current(
        "AT",
        cursor,
        { pageSize: 50, historyFrom: new Date(), lookups: NO_LOOKUPS },
        { signal },
      )
      .catch((x: unknown) => x)) as MailProviderError;
    expect(e).toMatchObject({
      code: "rate_limited",
      retryAfterSeconds: 30,
      reason: "ApplicationThrottled",
    });
    expect(quotaKindOf(e)).toBe("throttled");
    expect(e.partial?.messages.map((m) => m.providerMessageId)).toEqual(["n1"]);
    // The links are kept as they were (the inbox page is read again; its message is then known).
    expect(JSON.parse(e.partial!.cursor).links).toEqual({ inbox: delta, sentitems: sent });
  });

  it("keeps a pre-E3 delta cursor that has caught up; one still in its first round hands its period over", async () => {
    const r = routes([
      [
        /delta\?\$select/,
        () => ({
          body: {
            value: [],
            "@odata.deltaLink": "https://graph.microsoft.com/v1.0/d?$deltatoken=N",
          },
        }),
      ],
      [
        /deltatoken=O/,
        () => ({
          body: {
            value: [],
            "@odata.deltaLink": "https://graph.microsoft.com/v1.0/d?$deltatoken=O2",
          },
        }),
      ],
    ]);
    const caughtUp = JSON.stringify({
      v: 1,
      links: {
        inbox: "https://graph.microsoft.com/v1.0/d?$deltatoken=O",
        sentitems: "https://graph.microsoft.com/v1.0/d?$deltatoken=O",
      },
    });
    const kept = await ms(r).current(
      "AT",
      caughtUp,
      { pageSize: 5, historyFrom: new Date(), lookups: NO_LOOKUPS },
      { signal },
    );
    expect(kept.history).toBeUndefined();
    const inFirstRound = JSON.stringify({
      v: 1,
      links: {
        inbox: "https://graph.microsoft.com/v1.0/d?$skiptoken=S",
        sentitems: "https://graph.microsoft.com/v1.0/d?$deltatoken=O",
      },
    });
    const handed = await ms(r).current(
      "AT",
      inFirstRound,
      { pageSize: 5, historyFrom: new Date(), lookups: NO_LOOKUPS },
      { signal },
    );
    expect(handed.history?.cursor).toBeTruthy();
    expect(JSON.parse(handed.cursor)).toMatchObject({ v: 2 });
  });
});

describe("EMAIL-SETUP E3 helpers", () => {
  const NOW = Date.parse("2026-11-30T12:00:00Z");

  it("the history period: the chosen days, the deployment's for older mailboxes, only the gap after a lost position", () => {
    const base = { historyGapSince: null, historyState: "NONE" as const };
    expect(historyFromOf({ ...base, historyWindowDays: 7 }, 30, NOW).toISOString()).toBe(
      "2026-11-23T12:00:00.000Z",
    );
    expect(historyFromOf({ ...base, historyWindowDays: null }, 30, NOW).toISOString()).toBe(
      "2026-10-31T12:00:00.000Z",
    );
    const gap = new Date("2026-11-29T08:00:00Z");
    expect(
      historyFromOf({ historyWindowDays: 90, historyGapSince: gap, historyState: "DONE" }, 30, NOW),
    ).toEqual(gap);
    // A scan still running when the position was lost starts its whole period again.
    expect(
      historyFromOf(
        { historyWindowDays: 7, historyGapSince: gap, historyState: "RUNNING" },
        30,
        NOW,
      ).toISOString(),
    ).toBe("2026-11-23T12:00:00.000Z");
  });

  it("the console's view: a percent only with a reliable total; a quota wait only while it lasts", () => {
    const row = {
      lastSuccessAt: null,
      historyState: "RUNNING",
      historyWindowDays: 30,
      historyFrom: null,
      historyUntil: null,
      historyProcessed: 450,
      historyTotal: null as number | null,
      historyReachedAt: null,
      lastCurrentSyncAt: new Date(NOW),
      lastHistorySyncAt: null,
      quotaUntil: new Date(NOW + 60_000) as Date | null,
      quotaReason: "rateLimitExceeded" as string | null,
    };
    expect(syncOf(row, 30, NOW)).toMatchObject({
      current: { started: true },
      history: {
        state: "running",
        percent: null,
        processed: 450,
        windowDays: 30,
        windowChosen: true,
      },
      quota: { waiting: true, reason: "rateLimitExceeded" },
    });
    expect(syncOf({ ...row, historyTotal: 600 }, 30, NOW).history.percent).toBe(75);
    // Never 100 % before the scan is done; 100 % when it is.
    expect(syncOf({ ...row, historyTotal: 450 }, 30, NOW).history.percent).toBe(99);
    expect(
      syncOf({ ...row, historyTotal: 450, historyState: "DONE" }, 30, NOW).history.percent,
    ).toBe(100);
    expect(syncOf({ ...row, quotaUntil: new Date(NOW - 1) }, 30, NOW).quota).toEqual({
      waiting: false,
      until: null,
      reason: null,
    });
    // A mailbox from before E3: its period is the deployment's, its last success the current one.
    const legacy = syncOf(
      {
        ...row,
        historyState: "NONE",
        historyWindowDays: null,
        lastCurrentSyncAt: null,
        lastSuccessAt: new Date(NOW),
      },
      30,
      NOW,
    );
    expect(legacy).toMatchObject({
      current: { started: true },
      history: { state: "none", windowDays: 30, windowChosen: false },
    });
  });

  it("the consent verifier carries the chosen period; a verifier from before E3 still opens", () => {
    expect(openVerifier(JSON.stringify({ v: "VER", d: 30 }))).toEqual({
      verifier: "VER",
      historyDays: 30,
      readSync: false,
    });
    expect(openVerifier(JSON.stringify({ v: "VER", d: 14 }))).toEqual({
      verifier: "VER",
      historyDays: null,
      readSync: false,
    });
    expect(openVerifier("plainVerifier")).toEqual({
      verifier: "plainVerifier",
      historyDays: null,
      readSync: false,
    });
    // DP-392: read synchronisation travels the same way.
    expect(openVerifier(JSON.stringify({ v: "VER", d: 7, r: true })).readSync).toBe(true);
  });
});
