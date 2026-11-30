/**
 * CRM-6 (DP-338, ADR-032 D15): the parts of the e-mail integration that need no database — the
 * environment, the HTML neutralisation and text conversion, the normalisation of provider
 * messages, the token encryption, and the Gmail and Microsoft Graph adapters against recorded
 * answers (a fake `fetch`; no network). Consent, connection, synchronisation, de-duplication,
 * matching, links, the module switch, access and site isolation run against the database in
 * leads.int.test.ts ("CRM-6 e-mail integration").
 */
import { describe, expect, it } from "vitest";
import {
  CrmEmailCallbackInputSchema,
  CrmEmailLinkInputSchema,
  CrmTimelineItemSchema,
} from "@dream/contracts";
import { parseKeyring } from "../../../src/iam/auth/secret-box.js";
import {
  EmailConfigError,
  loadEmailConfig,
  mailboxTokenAad,
  providerConfigured,
} from "../../../src/crm/email/config.js";
import { htmlToText, neutralizeHtml, snippet } from "../../../src/crm/email/html.js";
import { cleanAddress, toStoreMessage } from "../../../src/crm/email/normalize.js";
import { openTokens, sealTokens } from "../../../src/crm/email/tokens.js";
import {
  GmailAdapter,
  gmailMessage,
  parseAddressList,
} from "../../../src/crm/email/providers/gmail.js";
import {
  MicrosoftAdapter,
  graphMessage,
  isGraphUrl,
} from "../../../src/crm/email/providers/microsoft.js";
import { FakeMailAdapter, FakeMailServer } from "../../../src/crm/email/providers/fake.js";
import { createMailAdapters } from "../../../src/crm/email/providers/registry.js";
import {
  NO_LOOKUPS,
  MailProviderError,
  needsReauth,
  type ProviderMessage,
} from "../../../src/crm/email/providers/types.js";

const KEY_A = Buffer.alloc(32, 7).toString("base64url");
const KEY_B = Buffer.alloc(32, 9).toString("base64url");
const ADMIN = "https://admin.example.test";
/** Not a credential: a placeholder made at run time (no literal for secret scanners). */
const FAKE_SECRET = "x".repeat(16);
const signal = new AbortController().signal;

const env = (v: Record<string, string>) => ({ ...v }) as NodeJS.ProcessEnv;

describe("CRM-6 environment", () => {
  it("is off by default and needs nothing then", () => {
    const c = loadEmailConfig(env({}), ADMIN);
    expect(c).toMatchObject({ transport: "off", keyring: null, google: null, microsoft: null });
    expect(c.redirectUri).toBe(`${ADMIN}/crm/email/callback`);
    expect(providerConfigured(c, "GMAIL")).toBe(false);
  });

  it("needs its own keyring for fake and live, distinct from IAM and AI keys", () => {
    expect(() => loadEmailConfig(env({ DP_EMAIL_TRANSPORT: "fake" }), ADMIN)).toThrow(
      /DP_EMAIL_ENC_KEYS/,
    );
    expect(() =>
      loadEmailConfig(
        env({
          DP_EMAIL_TRANSPORT: "fake",
          DP_EMAIL_ENC_KEYS: `1:${KEY_A}`,
          IAM_MFA_ENC_KEYS: `1:${KEY_A}`,
        }),
        ADMIN,
      ),
    ).toThrow(/must differ/);
    expect(() =>
      loadEmailConfig(
        env({
          DP_EMAIL_TRANSPORT: "fake",
          DP_EMAIL_ENC_KEYS: `1:${KEY_A}`,
          DP_AI_ENC_KEYS: `1:${KEY_A}`,
        }),
        ADMIN,
      ),
    ).toThrow(/must differ/);
    const fake = loadEmailConfig(
      env({ DP_EMAIL_TRANSPORT: "fake", DP_EMAIL_ENC_KEYS: `1:${KEY_A}` }),
      ADMIN,
    );
    expect(providerConfigured(fake, "GMAIL")).toBe(true);
    expect(providerConfigured(fake, "MICROSOFT")).toBe(true);
  });

  it("live: a provider without its OAuth client is not configured (no fake success)", () => {
    const live = loadEmailConfig(
      env({
        DP_EMAIL_TRANSPORT: "live",
        DP_EMAIL_ENC_KEYS: `1:${KEY_A}`,
        DP_EMAIL_GOOGLE_CLIENT_ID: "client-id-1234.apps.googleusercontent.com",
        DP_EMAIL_GOOGLE_CLIENT_SECRET: FAKE_SECRET,
      }),
      ADMIN,
    );
    expect(providerConfigured(live, "GMAIL")).toBe(true);
    expect(providerConfigured(live, "MICROSOFT")).toBe(false);
    expect(createMailAdapters(live).get("MICROSOFT")).toBeNull();
    expect(createMailAdapters(live).get("GMAIL")).toBeInstanceOf(GmailAdapter);
    expect(() =>
      loadEmailConfig(
        env({
          DP_EMAIL_TRANSPORT: "live",
          DP_EMAIL_ENC_KEYS: `1:${KEY_A}`,
          DP_EMAIL_MICROSOFT_CLIENT_ID: "only-the-id",
        }),
        ADMIN,
      ),
    ).toThrow(EmailConfigError);
  });

  it("validates the intervals and refuses unknown transports", () => {
    expect(() => loadEmailConfig(env({ DP_EMAIL_TRANSPORT: "smtp" }), ADMIN)).toThrow(
      /off, fake or live/,
    );
    expect(() => loadEmailConfig(env({ DP_EMAIL_SYNC_INTERVAL_SECONDS: "5" }), ADMIN)).toThrow(
      /60 to 86400/,
    );
    expect(
      loadEmailConfig(env({ DP_EMAIL_SYNC_INTERVAL_SECONDS: "0" }), ADMIN).syncIntervalSeconds,
    ).toBe(0);
    expect(() => loadEmailConfig(env({ DP_EMAIL_PAGE_SIZE: "500" }), ADMIN)).toThrow(/1 to 100/);
  });
});

describe("CRM-6 tokens at rest", () => {
  const config = loadEmailConfig(
    env({ DP_EMAIL_TRANSPORT: "fake", DP_EMAIL_ENC_KEYS: `1:${KEY_A}` }),
    ADMIN,
  );
  const box = { siteId: "s1", provider: "GMAIL" as const, address: "a@b.test", ownerUserId: "u1" };
  const tokens = { accessToken: "at-secret", refreshToken: "rt-secret", expiresAt: 1 };

  it("are encrypted, bound to their mailbox and readable after a key rotation", () => {
    const sealed = sealTokens(config, box, tokens);
    expect(sealed).not.toContain("secret");
    expect(openTokens(config, box, sealed)).toEqual(tokens);
    // Copied to another mailbox (other owner / address): does not decrypt.
    expect(() => openTokens(config, { ...box, ownerUserId: "u2" }, sealed)).toThrow();
    expect(() => openTokens(config, { ...box, address: "x@b.test" }, sealed)).toThrow();
    const rotated = { ...config, keyring: parseKeyring(`1:${KEY_A},2:${KEY_B}`) };
    expect(openTokens(rotated, box, sealed)).toEqual(tokens);
    expect(sealTokens(rotated, box, tokens).startsWith("v2:")).toBe(true);
    expect(mailboxTokenAad(box)).toBe("email-mailbox|s1|GMAIL|a@b.test|u1");
  });
});

describe("CRM-6 HTML", () => {
  it("removes scripts, active content, event handlers and remote loads", () => {
    const html = neutralizeHtml(
      `<p onclick="x()">Hi <b>there</b></p><script>alert(1)</script><style>p{}</style>` +
        `<img src="https://track.example/p.gif?id=1" width="1"><img src="data:image/png;base64,AAAA">` +
        `<a href="javascript:alert(1)">bad</a><a href="https://dream.example/x">link</a>` +
        `<iframe src="https://e.example"></iframe><form action="https://x"><input name="p"></form>` +
        `<div style="background:url(https://t.example/a)">s</div><svg><script>1</script></svg>` +
        `<!-- c --><object data="x"></object><base href="https://evil.example/">`,
    );
    expect(html).not.toMatch(
      /script|onclick|track\.example|javascript:|iframe|<form|<input|url\(|<svg|<!--|<object|<base/i,
    );
    expect(html).toContain("<b>there</b>");
    expect(html).toContain('src="data:image/png;base64,AAAA"');
    // Links are never followed: the address stays readable as the title.
    expect(html).toContain('<a title="https://dream.example/x">link</a>');
    expect(html).not.toContain("href=");
  });

  it("drops an unclosed dangerous element and everything after it", () => {
    expect(neutralizeHtml("<p>ok</p><script>while(1){}")).toBe("<p>ok</p>");
  });

  it("turns HTML into readable text and cuts snippets", () => {
    expect(
      htmlToText(
        "<p>Hello&nbsp;<b>Mira</b></p><ul><li>one</li><li>two</li></ul><br>Bye &amp; thanks",
      ),
    ).toBe("Hello Mira\n\n• one\n• two\n\nBye & thanks");
    expect(snippet("a  b\n c", 10)).toBe("a b c");
    expect(snippet("x".repeat(20), 10)).toBe(`${"x".repeat(9)}…`);
  });
});

const msg = (over: Partial<ProviderMessage> = {}): ProviderMessage => ({
  providerMessageId: "m1",
  providerThreadId: "t1",
  internetMessageId: "<ABC@Mail.Example>",
  subject: " Offer\r\n  base oils ",
  from: { address: "Mira.K@Five.Example", name: "Mira Kaya" },
  to: ["sales@dream.test", "bad address", "SALES@dream.test"],
  cc: [],
  sentAt: new Date("2026-11-27T09:00:00Z"),
  sent: null,
  bodyText: null,
  bodyHtml: "<p>Price list please</p>",
  attachments: [{ name: "spec.pdf", contentType: "Application/PDF", size: 1234 }],
  ...over,
});

describe("CRM-6 normalisation", () => {
  it("cleans addresses, subject, ids and derives text from HTML", () => {
    const s = toStoreMessage(msg(), "sales@dream.test");
    expect(s).toMatchObject({
      providerMessageId: "m1",
      internetMessageId: "abc@mail.example",
      subject: "Offer base oils",
      fromAddress: "mira.k@five.example",
      fromName: "Mira Kaya",
      to: ["sales@dream.test"],
      direction: "INBOUND",
      bodyText: "Price list please",
      attachments: [{ name: "spec.pdf", contentType: "application/pdf", size: 1234 }],
    });
  });

  it("decides the direction from the provider, else from the sender", () => {
    expect(
      toStoreMessage(msg({ from: { address: "sales@dream.test", name: null } }), "sales@dream.test")
        ?.direction,
    ).toBe("OUTBOUND");
    expect(toStoreMessage(msg({ sent: true }), "sales@dream.test")?.direction).toBe("OUTBOUND");
    expect(
      toStoreMessage(
        msg({ sent: false, from: { address: "sales@dream.test", name: null } }),
        "sales@dream.test",
      )?.direction,
    ).toBe("INBOUND");
  });

  it("refuses messages without an id or a valid sender, removes control characters", () => {
    expect(toStoreMessage(msg({ providerMessageId: "" }), "x@y.test")).toBeNull();
    expect(toStoreMessage(msg({ from: null }), "x@y.test")).toBeNull();
    expect(
      toStoreMessage(msg({ bodyText: "a\u0000b‮c", bodyHtml: null }), "x@y.test")?.bodyText,
    ).toBe("abc");
    expect(cleanAddress("Not An Address")).toBeNull();
    expect(cleanAddress(" A@B.Example ")).toBe("a@b.example");
  });
});

/** A fake fetch answering recorded responses by URL prefix (and recording the requests). */
function recorded(
  routes: [RegExp, (url: string, init: RequestInit) => { status?: number; body: unknown }][],
) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const route = routes.find(([re]) => re.test(url));
    if (!route) return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    const r = route[1](url, init);
    return new Response(JSON.stringify(r.body), {
      status: r.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  };
  return { calls, fetchImpl };
}

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");

const gmailFull = (id: string, labels: string[] = ["INBOX"]) => ({
  id,
  threadId: `th-${id}`,
  labelIds: labels,
  internalDate: String(Date.parse("2026-11-27T10:00:00Z")),
  payload: {
    mimeType: "multipart/mixed",
    headers: [
      { name: "From", value: '"Kaya, Mira" <mira.k@five.example>' },
      { name: "To", value: "Sales <sales@dream.test>, lab@dream.test" },
      { name: "Cc", value: "" },
      { name: "Subject", value: "Samples" },
      { name: "Message-ID", value: `<${id}@five.example>` },
    ],
    parts: [
      {
        mimeType: "multipart/alternative",
        parts: [
          { mimeType: "text/plain", body: { data: b64("Plain text") } },
          { mimeType: "text/html", body: { data: b64("<p>Html</p>") } },
        ],
      },
      {
        mimeType: "application/pdf",
        filename: "tds.pdf",
        body: { attachmentId: "a1", size: 2048 },
      },
    ],
  },
});

describe("CRM-6 Gmail adapter", () => {
  const client = { clientId: "gid-12345678", clientSecret: FAKE_SECRET };

  it("builds the consent URL with PKCE, offline access, the read scope and (CRM R3) send", () => {
    const url = new URL(
      new GmailAdapter(client).authorizeUrl({
        state: "st",
        codeChallenge: "ch",
        redirectUri: `${ADMIN}/crm/email/callback`,
      }),
    );
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: "gid-12345678",
      state: "st",
      code_challenge: "ch",
      code_challenge_method: "S256",
      access_type: "offline",
      prompt: "consent",
      scope:
        "https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send",
      response_type: "code",
    });
  });

  it("exchanges the code (PKCE verifier sent), refuses a grant without the mail scope", async () => {
    const ok = recorded([
      [
        /oauth2\.googleapis\.com\/token/,
        () => ({
          body: {
            access_token: "AT",
            refresh_token: "RT",
            expires_in: 3599,
            scope: "https://www.googleapis.com/auth/gmail.readonly",
          },
        }),
      ],
    ]);
    const t = await new GmailAdapter(client, ok.fetchImpl).exchangeCode(
      { code: "C", codeVerifier: "V", redirectUri: "R" },
      { signal },
    );
    expect(t).toMatchObject({ accessToken: "AT", refreshToken: "RT" });
    const form = new URLSearchParams(String(ok.calls[0]?.init.body));
    expect(form.get("code_verifier")).toBe("V");
    expect(form.get("grant_type")).toBe("authorization_code");
    const narrow = recorded([
      [/token/, () => ({ body: { access_token: "AT", refresh_token: "RT", scope: "openid" } })],
    ]);
    await expect(
      new GmailAdapter(client, narrow.fetchImpl).exchangeCode(
        { code: "C", codeVerifier: "V", redirectUri: "R" },
        { signal },
      ),
    ).rejects.toMatchObject({ code: "permission_denied" });
    const bad = recorded([[/token/, () => ({ status: 400, body: { error: "invalid_grant" } })]]);
    await expect(
      new GmailAdapter(client, bad.fetchImpl).refresh("RT", { signal }),
    ).rejects.toMatchObject({ code: "invalid_grant" });
    expect(needsReauth("invalid_grant")).toBe(true);
  });

  it("refresh keeps the refresh token when Google sends none", async () => {
    const r = recorded([[/token/, () => ({ body: { access_token: "AT2", expires_in: 60 } })]]);
    expect(await new GmailAdapter(client, r.fetchImpl).refresh("RT", { signal })).toMatchObject({
      accessToken: "AT2",
      refreshToken: "RT",
    });
  });

  it("first sync lists recent messages page by page, then follows the history", async () => {
    const r = recorded([
      [/\/profile$/, () => ({ body: { emailAddress: "Sales@Dream.Test", historyId: "1000" } })],
      [
        /\/messages\?/,
        (url) =>
          // EMAIL-SETUP E3: the history scan lists received mail, then sent / bulk mail.
          new URL(url).searchParams.get("q")?.includes("{in:sent")
            ? { body: { messages: [{ id: "m3" }] } }
            : new URL(url).searchParams.get("pageToken")
              ? { body: { messages: [{ id: "m7" }] } }
              : { body: { messages: [{ id: "m1" }, { id: "m2" }], nextPageToken: "P2" } },
      ],
      [/\/messages\/m7\?/, () => ({ body: gmailFull("m7") })],
      [/\/messages\/m1\?/, () => ({ body: gmailFull("m1") })],
      [/\/messages\/m2\?/, () => ({ body: gmailFull("m2", ["DRAFT"]) })],
      [/\/messages\/m3\?/, () => ({ body: gmailFull("m3", ["SENT"]) })],
      [/\/messages\/m4\?/, () => ({ status: 404, body: {} })],
      [/\/messages\/m5\?/, () => ({ body: gmailFull("m5") })],
      [
        /\/history\?/,
        () => ({
          body: {
            history: [
              {
                messagesAdded: [
                  { message: { id: "m4" } },
                  { message: { id: "m5", labelIds: ["INBOX"] } },
                  { message: { id: "m6", labelIds: ["SPAM"] } },
                ],
              },
            ],
            historyId: "1200",
          },
        }),
      ],
    ]);
    const a = new GmailAdapter(client, r.fetchImpl);
    expect(await a.account("AT", { signal })).toBe("sales@dream.test");
    // EMAIL-SETUP E3: the first current run fixes the position and hands the period over.
    const from = new Date(Date.now() - 30 * 86_400_000);
    const p0 = await a.current(
      "AT",
      null,
      { pageSize: 2, historyFrom: from, lookups: NO_LOOKUPS },
      { signal },
    );
    expect(p0.messages).toEqual([]);
    expect(JSON.parse(p0.cursor)).toEqual({ v: 1, phase: "history", h: "1000" });
    const scan = p0.history!.cursor!;
    const h1 = await a.history("AT", scan, { pageSize: 2, lookups: NO_LOOKUPS }, { signal });
    expect(h1.messages.map((m) => m.providerMessageId)).toEqual(["m1"]); // the draft is skipped
    expect(h1.more).toBe(true);
    const q = new URL(r.calls.find((c) => /\/messages\?/.test(c.url))!.url).searchParams.get("q");
    expect(q).toBe(
      `after:${Math.floor(from.getTime() / 1000)} before:${JSON.parse(scan).b} -in:chats -in:drafts -in:sent -category:promotions -category:social`,
    );
    const h2 = await a.history("AT", h1.cursor, { pageSize: 2, lookups: NO_LOOKUPS }, { signal });
    expect(h2.messages.map((m) => m.providerMessageId)).toEqual(["m7"]);
    expect(h2.more).toBe(true); // the sent / bulk set follows
    const h3 = await a.history("AT", h2.cursor, { pageSize: 2, lookups: NO_LOOKUPS }, { signal });
    expect(h3.messages.map((m) => [m.providerMessageId, m.sent])).toEqual([["m3", true]]);
    expect(h3.more).toBe(false);
    const p3 = await a.current(
      "AT",
      p0.cursor,
      { pageSize: 2, historyFrom: from, lookups: NO_LOOKUPS },
      { signal },
    );
    // A deleted message (404) and spam are skipped; the position moves on.
    expect(p3.messages.map((m) => m.providerMessageId)).toEqual(["m5"]);
    expect(JSON.parse(p3.cursor)).toEqual({ v: 1, phase: "history", h: "1200" });
    for (const c of r.calls) expect(c.init.redirect).toBe("error");
  });

  it("parses headers, parts and attachments; a forgotten history id is cursor_expired", async () => {
    const m = gmailMessage(gmailFull("m1"));
    expect(m).toMatchObject({
      providerThreadId: "th-m1",
      internetMessageId: "m1@five.example",
      from: { address: "mira.k@five.example", name: "Kaya, Mira" },
      to: ["sales@dream.test", "lab@dream.test"],
      bodyText: "Plain text",
      bodyHtml: "<p>Html</p>",
      attachments: [{ name: "tds.pdf", contentType: "application/pdf", size: 2048 }],
      sent: false,
    });
    expect(parseAddressList('"A, B" <a@b.test>, c@d.test, nonsense')).toEqual([
      { address: "a@b.test", name: "A, B" },
      { address: "c@d.test", name: null },
    ]);
    const gone = recorded([[/history/, () => ({ status: 404, body: { error: { code: 404 } } })]]);
    await expect(
      new GmailAdapter(client, gone.fetchImpl).current(
        "AT",
        JSON.stringify({ v: 1, phase: "history", h: "5" }),
        { pageSize: 10, historyFrom: new Date(), lookups: NO_LOOKUPS },
        { signal },
      ),
    ).rejects.toMatchObject({ code: "cursor_expired" });
    const expired = recorded([[/history/, () => ({ status: 401, body: {} })]]);
    await expect(
      new GmailAdapter(client, expired.fetchImpl).current(
        "AT",
        JSON.stringify({ v: 1, phase: "history", h: "5" }),
        { pageSize: 10, historyFrom: new Date(), lookups: NO_LOOKUPS },
        { signal },
      ),
    ).rejects.toMatchObject({ code: "token_revoked" });
  });
});

const graphMsg = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  conversationId: `conv-${id}`,
  internetMessageId: `<${id}@five.example>`,
  subject: "Quote",
  from: { emailAddress: { name: "Mira", address: "Mira.K@five.example" } },
  toRecipients: [{ emailAddress: { address: "sales@dream.test" } }],
  ccRecipients: [],
  sentDateTime: "2026-11-27T11:00:00Z",
  body: { contentType: "html", content: "<p>Hi</p>" },
  hasAttachments: false,
  isDraft: false,
  ...over,
});

describe("CRM-6 Microsoft Graph adapter", () => {
  const client = {
    clientId: "ms-client-1234",
    clientSecret: FAKE_SECRET,
    tenant: "organizations",
  };

  it("builds the consent URL with PKCE, Mail.Read and (CRM R3) Mail.Send", () => {
    const url = new URL(
      new MicrosoftAdapter(client).authorizeUrl({
        state: "st",
        codeChallenge: "ch",
        redirectUri: "R",
      }),
    );
    expect(url.origin + url.pathname).toBe(
      "https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize",
    );
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      scope: "offline_access User.Read Mail.Read Mail.Send",
      code_challenge_method: "S256",
      response_mode: "query",
    });
  });

  it("stores a rotated refresh token; refuses a grant without Mail.Read", async () => {
    const r = recorded([
      [
        /\/token$/,
        () => ({
          body: {
            access_token: "A2",
            refresh_token: "R2",
            expires_in: 3600,
            scope: "Mail.Read User.Read",
          },
        }),
      ],
    ]);
    expect(await new MicrosoftAdapter(client, r.fetchImpl).refresh("R1", { signal })).toMatchObject(
      { refreshToken: "R2" },
    );
    const narrow = recorded([
      [/\/token$/, () => ({ body: { access_token: "A", refresh_token: "R", scope: "User.Read" } })],
    ]);
    await expect(
      new MicrosoftAdapter(client, narrow.fetchImpl).exchangeCode(
        { code: "c", codeVerifier: "v", redirectUri: "r" },
        { signal },
      ),
    ).rejects.toMatchObject({ code: "permission_denied" });
  });

  it("reads Inbox and Sent Items by delta, attachments' metadata, and keeps the links", async () => {
    const r = recorded([
      [/\/me\?/, () => ({ body: { mail: null, userPrincipalName: "Sales@Dream.Test" } })],
      [
        /mailFolders\/inbox\/messages\/delta/,
        () => ({
          body: {
            value: [
              graphMsg("i1", { hasAttachments: true }),
              graphMsg("i2", { isDraft: true }),
              { id: "gone", "@removed": { reason: "deleted" } },
            ],
            "@odata.nextLink": "https://graph.microsoft.com/v1.0/next-inbox",
          },
        }),
      ],
      [
        /mailFolders\/sentitems\/messages\/delta/,
        () => ({
          body: {
            value: [graphMsg("s1", { from: { emailAddress: { address: "sales@dream.test" } } })],
            "@odata.deltaLink": "https://graph.microsoft.com/v1.0/delta-sent",
          },
        }),
      ],
      [
        /messages\/i1\/attachments/,
        () => ({
          body: {
            value: [
              { name: "tds.pdf", contentType: "application/pdf", size: 99 },
              { name: "logo.png", contentType: "image/png", size: 5, isInline: true },
            ],
          },
        }),
      ],
      [
        /next-inbox/,
        () => ({
          body: { value: [], "@odata.deltaLink": "https://graph.microsoft.com/v1.0/delta-inbox" },
        }),
      ],
      [
        /delta-sent/,
        () => ({
          body: { value: [], "@odata.deltaLink": "https://graph.microsoft.com/v1.0/delta-sent-2" },
        }),
      ],
    ]);
    const a = new MicrosoftAdapter(client, r.fetchImpl);
    expect(await a.account("AT", { signal })).toBe("sales@dream.test");
    // EMAIL-SETUP E3: a delta from "now" (its first answers may hold the last seconds' mail).
    const p1 = await a.current(
      "AT",
      null,
      { pageSize: 50, historyFrom: new Date(Date.now() - 30 * 86_400_000), lookups: NO_LOOKUPS },
      { signal },
    );
    expect(p1.history?.cursor).toBeTruthy();
    expect(p1.messages.map((m) => [m.providerMessageId, m.sent, m.attachments.length])).toEqual([
      ["i1", false, 1],
      ["s1", true, 0],
    ]);
    expect(p1.more).toBe(true);
    expect(p1.messages[0]).toMatchObject({
      internetMessageId: "i1@five.example",
      providerThreadId: "conv-i1",
      bodyHtml: "<p>Hi</p>",
      bodyText: null,
    });
    const first = r.calls.find((c) => /inbox\/messages\/delta/.test(c.url))!;
    expect(decodeURIComponent(first.url)).toMatch(/\$filter=receivedDateTime ge \d{4}-\d\d-\d\dT/);
    expect((first.init.headers as Record<string, string>)["prefer"]).toContain(
      "odata.maxpagesize=50",
    );
    const p2 = await a.current(
      "AT",
      p1.cursor,
      { pageSize: 50, historyFrom: new Date(Date.now() - 30 * 86_400_000), lookups: NO_LOOKUPS },
      { signal },
    );
    expect(p2.history).toBeUndefined();
    expect(p2.more).toBe(false);
    expect(JSON.parse(p2.cursor)).toMatchObject({ v: 2 });
    expect(JSON.parse(p2.cursor).links).toEqual({
      inbox: "https://graph.microsoft.com/v1.0/delta-inbox",
      sentitems: "https://graph.microsoft.com/v1.0/delta-sent-2",
    });
  });

  it("never follows links off Graph; an expired delta link is cursor_expired", async () => {
    expect(isGraphUrl("https://graph.microsoft.com/v1.0/x")).toBe(true);
    expect(isGraphUrl("https://evil.example/graph.microsoft.com")).toBe(false);
    expect(isGraphUrl("http://graph.microsoft.com/v1.0/x")).toBe(false);
    const evil = recorded([
      [/delta/, () => ({ body: { value: [], "@odata.nextLink": "https://evil.example/steal" } })],
    ]);
    await expect(
      new MicrosoftAdapter(client, evil.fetchImpl).current(
        "AT",
        null,
        { pageSize: 5, historyFrom: new Date(), lookups: NO_LOOKUPS },
        { signal },
      ),
    ).rejects.toMatchObject({ code: "bad_response" });
    const gone = recorded([
      [/delta-x/, () => ({ status: 410, body: { error: { code: "SyncStateNotFound" } } })],
    ]);
    await expect(
      new MicrosoftAdapter(client, gone.fetchImpl).current(
        "AT",
        JSON.stringify({
          v: 1,
          links: {
            inbox: "https://graph.microsoft.com/v1.0/delta-x?$deltatoken=1",
            sentitems: "https://graph.microsoft.com/v1.0/delta-x?$deltatoken=2",
          },
        }),
        { pageSize: 5, historyFrom: new Date(), lookups: NO_LOOKUPS },
        { signal },
      ),
    ).rejects.toMatchObject({ code: "cursor_expired" });
    expect(graphMessage({ id: "x", "@removed": {} }, "inbox")).toBeNull();
    expect(() => graphMessage({}, "inbox")).toThrow(MailProviderError);
  });
});

describe("CRM-6 fake provider (CI, fixtures)", () => {
  it("returns straight to the callback, signs in as the queued account and pages its mailbox", async () => {
    const server = new FakeMailServer();
    const a = new FakeMailAdapter("GMAIL", server);
    server.nextAccount("GMAIL", "Owner@Dream.Test");
    const url = new URL(
      a.authorizeUrl({
        state: "S",
        codeChallenge: "c",
        redirectUri: `${ADMIN}/crm/email/callback`,
      }),
    );
    expect(url.pathname).toBe("/crm/email/callback");
    const t = await a.exchangeCode({ code: url.searchParams.get("code")! });
    expect(await a.account(t.accessToken)).toBe("owner@dream.test");
    await expect(a.exchangeCode({ code: url.searchParams.get("code")! })).rejects.toMatchObject({
      code: "invalid_grant",
    });
    for (const id of ["1", "2", "3"])
      server.deliver("owner@dream.test", { ...msg(), providerMessageId: id });
    // EMAIL-SETUP E3: what was there before the connection is history (oldest first).
    const lookups = NO_LOOKUPS;
    const historyFrom = new Date(0);
    const p0 = await a.current(t.accessToken, null, { pageSize: 2, historyFrom, lookups });
    expect([p0.messages.length, p0.cursor, p0.history?.total]).toEqual([0, "c:3", null]);
    const h1 = await a.history(t.accessToken, p0.history!.cursor!, { pageSize: 2, lookups });
    expect([h1.messages.map((m) => m.providerMessageId), h1.more]).toEqual([["1", "2"], true]);
    server.failNext("owner@dream.test", "rate_limited");
    await expect(
      a.history(t.accessToken, h1.cursor, { pageSize: 2, lookups }),
    ).rejects.toMatchObject({
      code: "rate_limited",
    });
    const h2 = await a.history(t.accessToken, h1.cursor, { pageSize: 2, lookups });
    expect([h2.messages.map((m) => m.providerMessageId), h2.more]).toEqual([["3"], false]);
    server.deliver("owner@dream.test", { ...msg(), providerMessageId: "4" });
    const p1 = await a.current(t.accessToken, p0.cursor, { pageSize: 2, historyFrom, lookups });
    expect([p1.messages.map((m) => m.providerMessageId), p1.more, p1.cursor]).toEqual([
      ["4"],
      false,
      "c:4",
    ]);
    await a.revoke(t.refreshToken);
    await expect(a.refresh(t.refreshToken)).rejects.toMatchObject({ code: "invalid_grant" });
  });
});

describe("CRM-6 contracts", () => {
  it("links name a person or a company, never both or neither", () => {
    expect(
      CrmEmailLinkInputSchema.safeParse({ personId: "0190a8b4-0000-7000-8000-000000000001" })
        .success,
    ).toBe(true);
    expect(CrmEmailLinkInputSchema.safeParse({}).success).toBe(false);
    expect(CrmEmailLinkInputSchema.safeParse({ personId: "x" }).success).toBe(false);
    expect(
      CrmEmailCallbackInputSchema.safeParse({ state: "s".repeat(43), error: "access_denied" })
        .success,
    ).toBe(true);
  });

  it("timeline items of older answers (without `mail`) still parse", () => {
    const item = {
      key: "crm:0190a8b4-0000-7000-8000-000000000001",
      source: "crm",
      id: "0190a8b4-0000-7000-8000-000000000001",
      type: "NOTE",
      at: "2026-11-28T10:00:00.000Z",
      siteKey: "BV",
      company: null,
      person: null,
      lead: null,
      actor: null,
      channel: null,
      subject: null,
      body: "x",
      email: null,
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
    };
    expect(CrmTimelineItemSchema.safeParse(item).success).toBe(true);
    expect(
      CrmTimelineItemSchema.safeParse({
        ...item,
        source: "mail",
        mail: {
          messageId: item.id,
          threadKey: "gmail:t",
          attachmentCount: 0,
          possibleDuplicateOf: null,
        },
      }).success,
    ).toBe(true);
  });
});
