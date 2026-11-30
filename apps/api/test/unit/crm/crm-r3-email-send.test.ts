/**
 * CRM R3 (DP-353, ADR-032 D18): the parts of sending e-mail that need no database — the safe
 * configuration (problems named by variable, never stopping the API), the redirect origin and the
 * send allow-list, the MIME text (headers, encoding, no injection), the consent's send scope, the
 * Gmail and Microsoft Graph send calls against recorded answers (a fake `fetch`; no network),
 * the meaning of a refused send, and the fake provider's send. Recording, idempotence, retry,
 * links, the sync's de-duplication and reconciliation, the module switch and access run against
 * the database in leads.int.test.ts ("CRM R3").
 */
import { describe, expect, it } from "vitest";
import { CrmEmailSendInputSchema } from "@dream/contracts";
import {
  loadEmailConfig,
  loadEmailConfigSafe,
  providerConfigured,
  providerMissing,
} from "../../../src/crm/email/config.js";
import {
  buildMime,
  encodeWords,
  MimeError,
  newMessageId,
  replySubject,
} from "../../../src/crm/email/mime.js";
import { GmailAdapter } from "../../../src/crm/email/providers/gmail.js";
import { MicrosoftAdapter } from "../../../src/crm/email/providers/microsoft.js";
import { FakeMailAdapter, FakeMailServer } from "../../../src/crm/email/providers/fake.js";
import { sendRefusal } from "../../../src/crm/email/providers/http.js";
import { allowedBy } from "../../../src/crm/email/send-policy.service.js";
import { createMailAdapters } from "../../../src/crm/email/providers/registry.js";
import { MailProviderError, type OutgoingMail } from "../../../src/crm/email/providers/types.js";

const KEY = Buffer.alloc(32, 5).toString("base64url");
const ADMIN = "https://admin.localhost:3114";
/** Not a credential: placeholders made at run time (no literal for secret scanners). */
const FAKE_SECRET = "y".repeat(16);
const signal = new AbortController().signal;
const env = (v: Record<string, string>) => ({ ...v }) as NodeJS.ProcessEnv;
const live = (more: Record<string, string> = {}) =>
  env({
    DP_EMAIL_TRANSPORT: "live",
    DP_EMAIL_ENC_KEYS: `1:${KEY}`,
    DP_EMAIL_GOOGLE_CLIENT_ID: "gid-12345678",
    DP_EMAIL_GOOGLE_CLIENT_SECRET: FAKE_SECRET,
    ...more,
  });

/** A fake `fetch` answering by URL pattern and method; `body: null` answers an empty 202. */
function recorded(
  routes: [
    RegExp,
    string,
    (url: string, init: RequestInit) => { status?: number; body: unknown | null },
  ][],
) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const route = routes.find(([re, method]) => re.test(url) && method === init.method);
    if (!route) return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    const r = route[2](url, init);
    return new Response(r.body === null ? null : JSON.stringify(r.body), {
      status: r.status ?? (r.body === null ? 202 : 200),
      headers: { "content-type": "application/json" },
    });
  };
  return { calls, fetchImpl };
}

const mail = (over: Partial<OutgoingMail> = {}): OutgoingMail => ({
  from: "sales@dream.test",
  to: ["mira@acme.example"],
  cc: [],
  subject: "Base oil quote",
  bodyText: "Hello Mira,\nplease find our quote.",
  messageId: "dpcrm.abc.123@dream.test",
  reply: null,
  ...over,
});

describe("CRM R3 configuration", () => {
  it("a wrong value no longer stops the API: the integration is unusable and names the variable", () => {
    const c = loadEmailConfigSafe(env({ DP_EMAIL_TRANSPORT: "live" }), ADMIN);
    expect(c.transport).toBe("live");
    expect(c.problems).toEqual([{ code: "missing", variable: "DP_EMAIL_ENC_KEYS" }]);
    expect(c.keyring).toBeNull();
    expect(c.syncIntervalSeconds).toBe(0);
    expect(providerConfigured(c, "GMAIL")).toBe(false);
    expect(createMailAdapters(c).get("GMAIL")).toBeNull();
    expect(
      loadEmailConfigSafe(env({ DP_EMAIL_TRANSPORT: "smtp" }), ADMIN).problems[0],
    ).toMatchObject({ code: "invalid", variable: "DP_EMAIL_TRANSPORT" });
    expect(
      loadEmailConfigSafe(live({ DP_EMAIL_GOOGLE_CLIENT_SECRET: "" }), ADMIN).problems[0],
    ).toMatchObject({ code: "incomplete", variable: "DP_EMAIL_GOOGLE_CLIENT_SECRET" });
    // The problem text never carries a value.
    const reused = loadEmailConfigSafe(live({ IAM_MFA_ENC_KEYS: `1:${KEY}` }), ADMIN);
    expect(reused.problems).toEqual([{ code: "reused", variable: "DP_EMAIL_ENC_KEYS" }]);
    expect(JSON.stringify(reused.problems)).not.toContain(KEY);
  });

  it("a correct live set-up has no problem; a provider without its client names what it needs", () => {
    const c = loadEmailConfigSafe(live(), ADMIN);
    expect(c.problems).toEqual([]);
    expect(providerConfigured(c, "GMAIL")).toBe(true);
    expect(providerMissing(c, "GMAIL")).toEqual([]);
    expect(providerMissing(c, "MICROSOFT")).toEqual([
      "DP_EMAIL_MICROSOFT_CLIENT_ID",
      "DP_EMAIL_MICROSOFT_CLIENT_SECRET",
    ]);
    // Off: nothing is missing (nothing is wanted).
    expect(providerMissing(loadEmailConfigSafe(env({}), ADMIN), "MICROSOFT")).toEqual([]);
  });

  it("the redirect origin may be set apart from the admin origin (Google refuses *.localhost)", () => {
    expect(loadEmailConfig(live(), ADMIN).redirectUri).toBe(`${ADMIN}/crm/email/callback`);
    expect(
      loadEmailConfig(live({ DP_EMAIL_REDIRECT_BASE_URL: "https://localhost:3114" }), ADMIN)
        .redirectUri,
    ).toBe("https://localhost:3114/crm/email/callback");
    for (const bad of ["http://admin.example.test", "https://localhost:3114/x", "nope"]) {
      expect(
        loadEmailConfigSafe(live({ DP_EMAIL_REDIRECT_BASE_URL: bad }), ADMIN).problems[0],
        bad,
      ).toMatchObject({ code: "invalid", variable: "DP_EMAIL_REDIRECT_BASE_URL" });
    }
    expect(
      loadEmailConfig(live({ DP_EMAIL_REDIRECT_BASE_URL: "http://localhost:3112" }), ADMIN)
        .redirectUri,
    ).toBe("http://localhost:3112/crm/email/callback");
  });

  it("the optional send allow-list takes addresses and @domains", () => {
    const open = loadEmailConfig(live(), ADMIN);
    expect(open.sendAllowlist).toBeNull();
    const c = loadEmailConfig(
      live({ DP_EMAIL_SEND_ALLOWLIST: "Owner@Test.example, @sandbox.example" }),
      ADMIN,
    );
    // DP-391: the list is one source of the TEST mode's allowed recipients (send-policy).
    const list = c.sendAllowlist ?? [];
    expect(list).toEqual(["owner@test.example", "@sandbox.example"]);
    expect(allowedBy(list, "owner@test.example")).toBe(true);
    expect(allowedBy(list, "x@sandbox.example")).toBe(true);
    expect(allowedBy(list, "x@customer.example")).toBe(false);
    expect(allowedBy(list, "x@notsandbox.example")).toBe(false);
    expect(
      loadEmailConfigSafe(live({ DP_EMAIL_SEND_ALLOWLIST: "not an address" }), ADMIN).problems[0],
    ).toMatchObject({ variable: "DP_EMAIL_SEND_ALLOWLIST" });
  });
});

describe("CRM R3 the send input", () => {
  const base = {
    clientKey: "0190f3a0-0000-7000-8000-000000000f01",
    mailboxId: "0190f3a0-0000-7000-8000-000000000a01",
    to: ["Mira@Acme.Example"],
    subject: "Quote",
    bodyText: "Hello",
  };
  it("normalises recipients and refuses line breaks in the subject, two records, empty text", () => {
    expect(CrmEmailSendInputSchema.parse(base)).toMatchObject({
      to: ["mira@acme.example"],
      cc: [],
    });
    expect(CrmEmailSendInputSchema.safeParse({ ...base, subject: "a\r\nBcc: x@y.z" }).success).toBe(
      false,
    );
    expect(CrmEmailSendInputSchema.safeParse({ ...base, to: [] }).success).toBe(false);
    expect(CrmEmailSendInputSchema.safeParse({ ...base, bodyText: "" }).success).toBe(false);
    expect(
      CrmEmailSendInputSchema.safeParse({
        ...base,
        personId: base.clientKey,
        companyId: base.mailboxId,
      }).success,
    ).toBe(false);
    expect(CrmEmailSendInputSchema.safeParse({ ...base, extra: 1 }).success).toBe(false);
  });
});

describe("CRM R3 MIME", () => {
  const now = new Date("2026-11-29T10:00:00Z");
  it("one UTF-8 text part, base64, encoded non-ASCII subject, CRLF, our Message-ID", () => {
    const text = buildMime(
      mail({ subject: "Teklif: baz yağı — ölçüm", cc: ["Boss@Acme.Example"] }),
      now,
    );
    const [head, body] = text.split("\r\n\r\n");
    expect(head).toContain("From: sales@dream.test");
    expect(head).toContain("To: mira@acme.example");
    expect(head).toContain("Cc: boss@acme.example");
    expect(head).toContain("Message-ID: <dpcrm.abc.123@dream.test>");
    expect(head).toContain("Date: Sun, 29 Nov 2026 10:00:00 +0000");
    expect(head).toContain('Content-Type: text/plain; charset="UTF-8"');
    expect(head).toContain("Content-Transfer-Encoding: base64");
    expect(head).toMatch(/Subject: =\?UTF-8\?B\?/);
    expect(head).not.toContain("In-Reply-To");
    expect(Buffer.from(String(body).replace(/\r\n/g, ""), "base64").toString("utf8")).toBe(
      "Hello Mira,\r\nplease find our quote.",
    );
    const decoded = String(/Subject: (.*(?:\r\n .*)*)/.exec(String(head))?.[1])
      .split("\r\n ")
      .map((w) => Buffer.from(w.replace(/^=\?UTF-8\?B\?|\?=$/g, ""), "base64").toString("utf8"))
      .join("");
    expect(decoded).toBe("Teklif: baz yağı — ölçüm");
    expect(encodeWords("plain")).toBe("plain");
  });

  it("a reply carries In-Reply-To and References; an odd Message-ID is left out", () => {
    const r = buildMime(
      mail({
        reply: {
          providerMessageId: "p",
          providerThreadId: "t",
          internetMessageId: "CA+x=1@mail.gmail.com",
        },
      }),
      now,
    );
    expect(r).toContain("In-Reply-To: <CA+x=1@mail.gmail.com>");
    expect(r).toContain("References: <CA+x=1@mail.gmail.com>");
    const odd = buildMime(
      mail({
        reply: { providerMessageId: "p", providerThreadId: "t", internetMessageId: "no at sign" },
      }),
      now,
    );
    expect(odd).not.toContain("In-Reply-To");
    expect(replySubject("Quote")).toBe("Re: Quote");
    expect(replySubject("RE: Quote")).toBe("RE: Quote");
    expect(replySubject("Ynt: Teklif")).toBe("Ynt: Teklif");
  });

  it("cannot be used to add headers or recipients", () => {
    const text = buildMime(mail({ subject: "Hi\r\nBcc: spy@evil.example\r\n" }), now);
    expect(text).not.toMatch(/^Bcc:/m);
    expect(text).toContain("Subject: Hi Bcc: spy@evil.example");
    for (const to of [
      "a@b.example\r\nBcc: x@y.example",
      "Name <a@b.example>",
      "a@b.example, c@d.example",
    ]) {
      expect(() => buildMime(mail({ to: [to] }), now), to).toThrow(MimeError);
    }
    expect(() => buildMime(mail({ to: [] }), now)).toThrow(MimeError);
    expect(newMessageId("0190f3a0-0000-7000-8000-000000000f01", "Sales@Dream.Test", "ab12")).toBe(
      "dpcrm.0190f3a0000070008000000000000f01.ab12@dream.test",
    );
  });
});

describe("CRM R3 consent with sending", () => {
  it("Gmail: canSend only with gmail.send; reading alone still connects", async () => {
    const client = { clientId: "gid-12345678", clientSecret: FAKE_SECRET };
    const token = (scope: string) =>
      recorded([
        [/token/, "POST", () => ({ body: { access_token: "AT", refresh_token: "RT", scope } })],
      ]).fetchImpl;
    const both = await new GmailAdapter(
      client,
      token(
        "https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send",
      ),
    ).exchangeCode({ code: "C", codeVerifier: "V", redirectUri: "R" }, { signal });
    expect(both.canSend).toBe(true);
    const read = await new GmailAdapter(
      client,
      token("https://www.googleapis.com/auth/gmail.readonly"),
    ).exchangeCode({ code: "C", codeVerifier: "V", redirectUri: "R" }, { signal });
    expect(read.canSend).toBe(false);
  });

  it("Microsoft: canSend only with Mail.Send", async () => {
    const client = {
      clientId: "ms-client-1234",
      clientSecret: FAKE_SECRET,
      tenant: "organizations",
    };
    const token = (scope: string) =>
      recorded([
        [/\/token$/, "POST", () => ({ body: { access_token: "AT", refresh_token: "RT", scope } })],
      ]).fetchImpl;
    expect(
      (
        await new MicrosoftAdapter(client, token("User.Read Mail.Read Mail.Send")).exchangeCode(
          { code: "C", codeVerifier: "V", redirectUri: "R" },
          { signal },
        )
      ).canSend,
    ).toBe(true);
    expect(
      (
        await new MicrosoftAdapter(client, token("User.Read Mail.Read")).exchangeCode(
          { code: "C", codeVerifier: "V", redirectUri: "R" },
          { signal },
        )
      ).canSend,
    ).toBe(false);
  });
});

describe("CRM R3 Gmail send", () => {
  const client = { clientId: "gid-12345678", clientSecret: FAKE_SECRET };

  it("sends the raw MIME (with the thread for a reply) and reads the Message-ID back", async () => {
    const r = recorded([
      [
        /\/messages\/send$/,
        "POST",
        () => ({ body: { id: "g-1", threadId: "t-9", labelIds: ["SENT"] } }),
      ],
      [
        /\/messages\/g-1\?format=metadata/,
        "GET",
        () => ({
          body: {
            payload: { headers: [{ name: "Message-ID", value: "<CA+abc@mail.gmail.com>" }] },
          },
        }),
      ],
    ]);
    const sent = await new GmailAdapter(client, r.fetchImpl).send(
      "AT",
      mail({
        reply: {
          providerMessageId: "g-0",
          providerThreadId: "t-9",
          internetMessageId: "orig@x.example",
        },
      }),
      { signal },
    );
    expect(sent).toEqual({
      providerMessageId: "g-1",
      providerThreadId: "t-9",
      internetMessageId: "CA+abc@mail.gmail.com",
    });
    const call = r.calls[0];
    expect(call?.url).toBe("https://gmail.googleapis.com/gmail/v1/users/me/messages/send");
    expect(new Headers(call?.init.headers).get("authorization")).toBe("Bearer AT");
    const body = JSON.parse(String(call?.init.body)) as { raw: string; threadId: string };
    expect(body.threadId).toBe("t-9");
    const raw = Buffer.from(body.raw, "base64url").toString("utf8");
    expect(raw).toContain("In-Reply-To: <orig@x.example>");
    expect(raw).toContain("To: mira@acme.example");
  });

  it("a refusal says whether it left: 400 → message_rejected, 403 insufficientPermissions → scope_missing, 5xx stays uncertain", async () => {
    const answer = (status: number, reason?: string) =>
      recorded([
        [
          /\/messages\/send$/,
          "POST",
          () => ({
            status,
            body: {
              error: { code: status, status: "X", ...(reason ? { errors: [{ reason }] } : {}) },
            },
          }),
        ],
      ]).fetchImpl;
    const g = (status: number, reason?: string) =>
      new GmailAdapter(client, answer(status, reason)).send("AT", mail(), { signal });
    await expect(g(400)).rejects.toMatchObject({ code: "message_rejected" });
    // DP-366: a 403 is a missing send permission only when Google says so; a rate limit or another
    // refusal is not (nothing left either way, the sender may try again).
    await expect(g(403, "insufficientPermissions")).rejects.toMatchObject({
      code: "scope_missing",
    });
    await expect(g(403, "userRateLimitExceeded")).rejects.toMatchObject({ code: "rate_limited" });
    await expect(g(403)).rejects.toMatchObject({ code: "provider_refused" });
    await expect(g(401)).rejects.toMatchObject({ code: "token_revoked" });
    await expect(g(429)).rejects.toMatchObject({ code: "rate_limited" });
    await expect(g(503)).rejects.toMatchObject({ code: "provider_unavailable" });
    // The answer was accepted but the Message-ID read failed: still sent.
    const r = recorded([
      [/\/messages\/send$/, "POST", () => ({ body: { id: "g-2", threadId: "t-2" } })],
    ]);
    expect(await new GmailAdapter(client, r.fetchImpl).send("AT", mail(), { signal })).toEqual({
      providerMessageId: "g-2",
      providerThreadId: "t-2",
      internetMessageId: null,
    });
    expect(sendRefusal(new Error("x"))).toBeInstanceOf(Error);
  });
});

describe("CRM R3 Microsoft Graph send", () => {
  const client = { clientId: "ms-client-1234", clientSecret: FAKE_SECRET, tenant: "organizations" };

  it("new e-mail: a draft (immutable id, Message-ID known before the send), then send (202)", async () => {
    const prepared: string[] = [];
    const r = recorded([
      [
        /\/me\/messages$/,
        "POST",
        () => ({
          body: {
            id: "AAMk-1",
            conversationId: "conv-1",
            internetMessageId: "<DB9P@outlook.example>",
          },
        }),
      ],
      [/\/me\/messages\/AAMk-1\/send$/, "POST", () => ({ body: null })],
    ]);
    const sent = await new MicrosoftAdapter(client, r.fetchImpl).send(
      "AT",
      mail({ cc: ["b@c.example"] }),
      {
        signal,
        prepared: async (id) => {
          prepared.push(id);
        },
      },
    );
    expect(sent).toEqual({
      providerMessageId: "AAMk-1",
      providerThreadId: "conv-1",
      internetMessageId: "DB9P@outlook.example",
    });
    expect(prepared).toEqual(["DB9P@outlook.example"]);
    const draft = JSON.parse(String(r.calls[0]?.init.body)) as Record<string, unknown>;
    expect(draft).toEqual({
      subject: "Base oil quote",
      body: { contentType: "Text", content: "Hello Mira,\nplease find our quote." },
      toRecipients: [{ emailAddress: { address: "mira@acme.example" } }],
      ccRecipients: [{ emailAddress: { address: "b@c.example" } }],
    });
    expect(new Headers(r.calls[0]?.init.headers).get("prefer")).toBe('IdType="ImmutableId"');
    expect(r.calls.map((c) => `${c.init.method} ${new URL(c.url).pathname}`)).toEqual([
      "POST /v1.0/me/messages",
      "POST /v1.0/me/messages/AAMk-1/send",
    ]);
  });

  it("reply: createReply on the answered message, then its content, then send", async () => {
    const r = recorded([
      [
        /\/me\/messages\/orig-1\/createReply$/,
        "POST",
        () => ({
          body: { id: "R-1", conversationId: "conv-7", internetMessageId: "<re@o.example>" },
        }),
      ],
      [/\/me\/messages\/R-1$/, "PATCH", () => ({ body: { id: "R-1" } })],
      [/\/me\/messages\/R-1\/send$/, "POST", () => ({ body: null })],
    ]);
    const sent = await new MicrosoftAdapter(client, r.fetchImpl).send(
      "AT",
      mail({
        subject: "Re: Quote",
        reply: {
          providerMessageId: "orig-1",
          providerThreadId: "conv-7",
          internetMessageId: "o@x",
        },
      }),
      { signal },
    );
    expect(sent.providerThreadId).toBe("conv-7");
    expect(r.calls.map((c) => c.init.method)).toEqual(["POST", "PATCH", "POST"]);
  });

  it("a refused send removes the draft; a lost answer keeps it (the e-mail may have left)", async () => {
    const refused = recorded([
      [
        /\/me\/messages$/,
        "POST",
        () => ({ body: { id: "D-1", internetMessageId: "<d1@o.example>" } }),
      ],
      [
        /\/me\/messages\/D-1\/send$/,
        "POST",
        () => ({ status: 400, body: { error: { code: "ErrorInvalidRecipients" } } }),
      ],
      [/\/me\/messages\/D-1$/, "DELETE", () => ({ body: null })],
    ]);
    await expect(
      new MicrosoftAdapter(client, refused.fetchImpl).send("AT", mail(), { signal }),
    ).rejects.toMatchObject({ code: "message_rejected" });
    expect(refused.calls.at(-1)?.init.method).toBe("DELETE");
    const lost = recorded([
      [
        /\/me\/messages$/,
        "POST",
        () => ({ body: { id: "D-2", internetMessageId: "<d2@o.example>" } }),
      ],
      [
        /\/me\/messages\/D-2\/send$/,
        "POST",
        () => ({ status: 503, body: { error: { code: "x" } } }),
      ],
    ]);
    await expect(
      new MicrosoftAdapter(client, lost.fetchImpl).send("AT", mail(), { signal }),
    ).rejects.toMatchObject({ code: "provider_unavailable" });
    expect(lost.calls.some((c) => c.init.method === "DELETE")).toBe(false);
    // A failure before the send call is a plain refusal (nothing left).
    const noDraft = recorded([[/\/me\/messages$/, "POST", () => ({ status: 503, body: {} })]]);
    await expect(
      new MicrosoftAdapter(client, noDraft.fetchImpl).send("AT", mail(), { signal }),
    ).rejects.toMatchObject({ code: "bad_response" });
  });
});

describe("CRM R3 fake provider send", () => {
  it("records the e-mail and puts its copy in the mailbox the way the provider does", async () => {
    const server = new FakeMailServer();
    const a = new FakeMailAdapter("GMAIL", server);
    const token = "fake-access:sales@dream.test";
    const s1 = await a.send(token, mail(), {});
    expect(server.sent).toHaveLength(1);
    expect(server.messages("sales@dream.test")[0]).toMatchObject({
      providerMessageId: s1.providerMessageId,
      sent: true,
      internetMessageId: "dpcrm.abc.123@dream.test",
    });
    server.copyMode = "new_id";
    const s2 = await a.send(token, mail({ messageId: "two@dream.test" }), {});
    expect(server.messages("sales@dream.test")[1]?.providerMessageId).not.toBe(
      s2.providerMessageId,
    );
    server.failNext("sales@dream.test", "message_rejected");
    await expect(a.send(token, mail(), {})).rejects.toMatchObject({
      code: "message_rejected",
      status: 400,
    });
    server.failNext("sales@dream.test", "outcome_unknown");
    await expect(a.send(token, mail({ messageId: "lost@dream.test" }), {})).rejects.toBeInstanceOf(
      MailProviderError,
    );
    expect(server.messages("sales@dream.test").at(-1)?.internetMessageId).toBe("lost@dream.test");
    // A read-only consent.
    server.nextAccount("GMAIL", "ro@dream.test", { send: false });
    const code = server.issueCode("GMAIL");
    expect((await a.exchangeCode({ code })).canSend).toBe(false);
  });
});
