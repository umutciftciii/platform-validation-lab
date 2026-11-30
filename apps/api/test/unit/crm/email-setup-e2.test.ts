/**
 * EMAIL-SETUP E2 (DP-373, ADR-032 D21): IMAP / SMTP mailboxes without a database — where a
 * connection may go (net-guard: names, ports, private / reserved / metadata addresses), the
 * settings discovery (known services, autoconfig, ISP database, SRV, MX), the sealed credentials,
 * the MIME message (sender name, HTML, attachments, Turkish text, References), and the adapter
 * against isolated IMAP and SMTP servers in this process (TLS and STARTTLS with a test CA):
 * login, wrong password, certificate errors, refused and silent servers, the first and later
 * synchronisation, UIDVALIDITY changes without new ids, MIME and attachments, the Sent folder,
 * conversations, sending (accepted, refused, deferred, lost answer), the Sent copy without
 * duplicates. Storage, de-duplication in the database, access and isolation run against the
 * database in leads.int.test.ts ("EMAIL-SETUP E2").
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CrmImapSettingsInputSchema } from "@dream/contracts";
import {
  loadEmailConfig,
  providerConfigured,
  providerMissing,
} from "../../../src/crm/email/config.js";
import { buildMime } from "../../../src/crm/email/mime.js";
import { toStoreMessage } from "../../../src/crm/email/normalize.js";
import {
  fromTokenSet,
  MalformedCredentials,
  toTokenSet,
  type ImapCredentials,
} from "../../../src/crm/email/imap/credentials.js";
import {
  discover,
  parseAutoconfig,
  type DiscoveryNet,
} from "../../../src/crm/email/imap/discovery.js";
import { imapErrorCode, smtpErrorCode } from "../../../src/crm/email/imap/errors.js";
import { FakeImapAdapter } from "../../../src/crm/email/imap/fake.js";
import { ImapAdapter, threadIdOf } from "../../../src/crm/email/imap/imap-adapter.js";
import {
  checkHostName,
  isPublicAddress,
  portAllowed,
  resolvePublic,
  type MailNet,
} from "../../../src/crm/email/imap/net-guard.js";
import { FakeMailServer } from "../../../src/crm/email/providers/fake.js";
import { createMailAdapters } from "../../../src/crm/email/providers/registry.js";
import {
  MailProviderError,
  needsReauth,
  NO_LOOKUPS,
  type OutgoingMail,
} from "../../../src/crm/email/providers/types.js";
import {
  closedPort,
  ImapTestServer,
  makeCerts,
  SmtpTestServer,
  TEST_HOST,
  type TestCerts,
} from "./mail-test-servers.js";

const KEY = Buffer.alloc(32, 9).toString("base64url");
const ADMIN = "https://admin.localhost:3114";
const USER = "satis@dream-test.example";
/** Not a credential: a placeholder made at run time (no literal for secret scanners). */
const PASS = ["test", "pw", String(42)].join("-");

const errorCode = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return "resolved";
  } catch (e) {
    return e instanceof MailProviderError ? e.code : `other:${(e as Error).name}`;
  }
};

// --- net-guard -----------------------------------------------------------------------------------

describe("EMAIL-SETUP E2: where a mail connection may go (net-guard)", () => {
  it("allows only public unicast addresses", () => {
    for (const ip of ["93.184.216.34", "8.8.8.8", "2a00:1450:4001:82a::200e", "2606:4700::1111"]) {
      expect(isPublicAddress(ip), ip).toBe(true);
    }
    for (const ip of [
      "127.0.0.1",
      "127.8.9.10",
      "10.1.2.3",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.10",
      "169.254.169.254", // cloud metadata
      "100.64.0.1",
      "0.0.0.0",
      "224.0.0.1",
      "255.255.255.255",
      "198.18.0.1",
      "192.0.2.1",
      "::1",
      "::",
      "fe80::1",
      "fd00:ec2::254", // AWS metadata (IPv6)
      "fc00::1",
      "ff02::1",
      "::ffff:127.0.0.1",
      "::ffff:10.0.0.1",
      "::ffff:7f00:1",
      "64:ff9b::a00:1",
      "2002:7f00:1::1",
      "2001:db8::1",
      "not-an-ip",
    ]) {
      expect(isPublicAddress(ip), ip).toBe(false);
    }
  });

  it("accepts DNS host names only (no IP literal, no local names)", () => {
    expect(checkHostName("Mail.Firma.com.tr")).toBe("mail.firma.com.tr");
    expect(checkHostName("imap.zoho.eu")).toBe("imap.zoho.eu");
    for (const bad of [
      "127.0.0.1",
      "10.0.0.1",
      "[::1]",
      "::1",
      "localhost",
      "mail.localhost",
      "intranet.local",
      "metadata.google.internal",
      "router.home.arpa",
      "mail",
      "mail.lan",
      "-bad.example.com",
      "a..b.com",
      "x".repeat(70) + ".com",
      "mail.test",
      "mail.example",
      "host:993",
      "evil.com/path",
    ]) {
      expect(() => checkHostName(bad), bad).toThrow(MailProviderError);
    }
  });

  it("opens only the mail ports, each with its own security (never plain text)", () => {
    expect(portAllowed("imap", 993, "tls")).toBe(true);
    expect(portAllowed("imap", 143, "starttls")).toBe(true);
    expect(portAllowed("imap", 143, "tls")).toBe(false);
    expect(portAllowed("imap", 22, "tls")).toBe(false);
    expect(portAllowed("imap", 6379, "starttls")).toBe(false);
    expect(portAllowed("smtp", 465, "tls")).toBe(true);
    expect(portAllowed("smtp", 587, "starttls")).toBe(true);
    expect(portAllowed("smtp", 25, "starttls")).toBe(true);
    expect(portAllowed("smtp", 2525, "tls")).toBe(true);
    expect(portAllowed("smtp", 587, "tls")).toBe(false);
    expect(portAllowed("smtp", 80, "tls")).toBe(false);
    const base = {
      siteId: "8f0c5c9e-3f39-4a4c-9a4c-3f3f3f3f3f3f",
      address: USER,
      username: USER,
      password: PASS,
      smtp: { host: "smtp.firma.com", port: 465, security: "tls" },
    };
    expect(
      CrmImapSettingsInputSchema.safeParse({
        ...base,
        imap: { host: "imap.firma.com", port: 993, security: "tls" },
      }).success,
    ).toBe(true);
    for (const imap of [
      { host: "imap.firma.com", port: 8080, security: "tls" },
      { host: "imap.firma.com", port: 993, security: "starttls" },
      { host: "169.254.169.254", port: 993, security: "tls" },
      { host: "127.0.0.1", port: 993, security: "tls" },
      { host: "imap.firma.com", port: 993, security: "none" },
    ]) {
      expect(
        CrmImapSettingsInputSchema.safeParse({ ...base, imap }).success,
        JSON.stringify(imap),
      ).toBe(false);
    }
  });

  it("resolves a name and refuses it when ANY of its addresses is not public", async () => {
    const dns = (map: Record<string, string[]>) => async (host: string) => {
      const list = map[host];
      if (!list) throw Object.assign(new Error("nx"), { code: "ENOTFOUND" });
      return list.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
    };
    const lookup = dns({
      "mail.firma.com": ["2a00:1450::1", "93.184.216.34"],
      "rebind.firma.com": ["93.184.216.34", "10.0.0.5"],
      "meta.firma.com": ["169.254.169.254"],
      "loop.firma.com": ["::1"],
      "empty.firma.com": [],
    });
    expect(await resolvePublic("mail.firma.com", lookup)).toBe("93.184.216.34");
    expect(await errorCode(resolvePublic("rebind.firma.com", lookup))).toBe("server_not_allowed");
    expect(await errorCode(resolvePublic("meta.firma.com", lookup))).toBe("server_not_allowed");
    expect(await errorCode(resolvePublic("loop.firma.com", lookup))).toBe("server_not_allowed");
    expect(await errorCode(resolvePublic("nx.firma.com", lookup))).toBe("host_not_found");
    expect(await errorCode(resolvePublic("empty.firma.com", lookup))).toBe("host_not_found");
    expect(await errorCode(resolvePublic("localhost", lookup))).toBe("server_not_allowed");
    const slow = () => new Promise<never>(() => undefined);
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 20);
    expect(await errorCode(resolvePublic("mail.firma.com", slow, ac.signal))).toBe("timeout");
  });
});

// --- discovery -----------------------------------------------------------------------------------

const AUTOCONFIG = (host: string, socket = "SSL", port = 993) => `<?xml version="1.0"?>
<clientConfig version="1.1"><emailProvider id="firma.com">
<incomingServer type="pop3"><hostname>pop.${host}</hostname><port>995</port><socketType>SSL</socketType></incomingServer>
<incomingServer type="imap"><hostname>imap.%EMAILDOMAIN%</hostname><port>${port}</port><socketType>${socket}</socketType><username>%EMAILLOCALPART%</username></incomingServer>
<outgoingServer type="smtp"><hostname>smtp.${host}</hostname><port>587</port><socketType>STARTTLS</socketType><username>%EMAILADDRESS%</username></outgoingServer>
</emailProvider></clientConfig>`;

function dnet(over: Partial<{ [k: string]: unknown }> = {}): DiscoveryNet & { urls: string[] } {
  const urls: string[] = [];
  return {
    urls,
    fetchText: async (url: string) => {
      urls.push(url);
      return ((over["files"] as Record<string, string> | undefined) ?? {})[url] ?? null;
    },
    srv: async (name: string) =>
      ((over["srv"] as Record<string, { name: string; port: number; priority: number }[]>) ?? {})[
        name
      ] ?? [],
    mx: async (domain: string) =>
      ((over["mx"] as Record<string, { exchange: string; priority: number }[]>) ?? {})[domain] ??
      [],
  };
}

describe("EMAIL-SETUP E2: settings discovery", () => {
  it("1. known services first, without any network", async () => {
    const net = dnet();
    const zoho = await discover("ali@zoho.eu", net);
    expect(zoho).toMatchObject({
      source: "known",
      serviceName: "Zoho Mail",
      imap: { host: "imap.zoho.eu", port: 993, security: "tls" },
      smtp: { host: "smtp.zoho.eu", port: 465, security: "tls" },
      username: "ali@zoho.eu",
      hint: "app_password",
    });
    expect(net.urls).toEqual([]);
    expect((await discover("x@gmail.com", net)).hint).toBe("use_gmail");
    expect((await discover("x@hotmail.com", net)).hint).toBe("use_microsoft");
  });

  it("2. the domain's autoconfig file, then the ISP database (only the domain is sent)", async () => {
    const net = dnet({
      files: { "https://autoconfig.firma.com/mail/config-v1.1.xml": AUTOCONFIG("firma.com") },
    });
    const r = await discover("satis@firma.com", net);
    expect(r).toMatchObject({
      source: "autoconfig",
      imap: { host: "imap.firma.com", port: 993, security: "tls" },
      smtp: { host: "smtp.firma.com", port: 587, security: "starttls" },
      username: "satis",
    });
    const isp = dnet({
      files: { "https://autoconfig.thunderbird.net/v1.1/firma.com": AUTOCONFIG("firma.com") },
    });
    expect((await discover("satis@firma.com", isp)).source).toBe("ispdb");
    expect(isp.urls.every((u) => !u.includes("satis"))).toBe(true);
  });

  it("ignores plain-text, odd-port and non-public autoconfig entries", () => {
    expect(parseAutoconfig(AUTOCONFIG("firma.com", "plain", 143), "a@firma.com")).toBeNull();
    expect(parseAutoconfig(AUTOCONFIG("firma.com", "SSL", 1993), "a@firma.com")).toBeNull();
    expect(parseAutoconfig(AUTOCONFIG("localhost"), "a@firma.com")).toBeNull();
    expect(parseAutoconfig("<clientConfig/>", "a@firma.com")).toBeNull();
  });

  it("3. DNS: SRV records, then a known MX, then the domain's own mail server", async () => {
    const srv = dnet({
      srv: {
        "_imaps._tcp.firma.com": [{ name: "imap.hosting.net.", port: 993, priority: 0 }],
        "_submissions._tcp.firma.com": [{ name: "smtp.hosting.net.", port: 465, priority: 0 }],
      },
    });
    expect(await discover("a@firma.com", srv)).toMatchObject({
      source: "dns_srv",
      imap: { host: "imap.hosting.net", port: 993 },
      smtp: { host: "smtp.hosting.net", port: 465 },
    });
    const zohoMx = dnet({ mx: { "firma.com": [{ exchange: "mx.zoho.eu", priority: 10 }] } });
    expect(await discover("a@firma.com", zohoMx)).toMatchObject({
      source: "mx",
      serviceName: "Zoho Mail",
    });
    const gws = dnet({ mx: { "firma.com": [{ exchange: "aspmx.l.google.com", priority: 1 }] } });
    expect((await discover("a@firma.com", gws)).hint).toBe("use_gmail");
    const own = dnet({ mx: { "firma.com": [{ exchange: "mail.firma.com.", priority: 0 }] } });
    expect(await discover("a@firma.com", own)).toMatchObject({
      source: "mx",
      imap: { host: "mail.firma.com", port: 993, security: "tls" },
      smtp: { host: "mail.firma.com", port: 465, security: "tls" },
    });
    // An SRV answer naming a local host or a non-mail port is not taken.
    const bad = dnet({
      srv: {
        "_imaps._tcp.firma.com": [{ name: "localhost.", port: 993, priority: 0 }],
        "_imap._tcp.firma.com": [{ name: "imap.firma.com", port: 6379, priority: 0 }],
      },
    });
    expect((await discover("a@firma.com", bad)).source).toBe("none");
  });

  it("4. nothing found: the owner enters the servers", async () => {
    const r = await discover("a@bilinmeyen-firma.com", dnet());
    expect(r).toMatchObject({
      source: "none",
      imap: null,
      smtp: null,
      username: "a@bilinmeyen-firma.com",
    });
    // A network that fails or hangs never fails the discovery.
    const broken: DiscoveryNet = {
      fetchText: async () => {
        throw new Error("boom");
      },
      srv: async () => {
        throw new Error("boom");
      },
      mx: () => new Promise(() => undefined),
    };
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 50);
    expect((await discover("a@firma.com", broken, ac.signal)).source).toBe("none");
  });
});

// --- credentials, config, MIME -------------------------------------------------------------------

const creds = (over: Partial<ImapCredentials> = {}): ImapCredentials => ({
  v: 1,
  address: USER,
  username: USER,
  password: PASS,
  imap: { host: TEST_HOST, port: 993, security: "tls" },
  smtp: { host: TEST_HOST, port: 465, security: "tls" },
  senderName: "Satış Ekibi",
  sentCopy: "append",
  source: "manual",
  ...over,
});

describe("EMAIL-SETUP E2: credentials, configuration and MIME", () => {
  it("credentials travel as a non-expiring token set and are checked when opened", () => {
    const t = toTokenSet(creds());
    expect(t.expiresAt).toBe(Number.MAX_SAFE_INTEGER);
    expect(fromTokenSet(t)).toEqual(creds());
    expect(() => fromTokenSet({ ...t, refreshToken: "x" })).toThrow(MalformedCredentials);
    expect(() => fromTokenSet({ ...t, accessToken: "{}" })).toThrow(MalformedCredentials);
    expect(() =>
      fromTokenSet({ ...t, accessToken: JSON.stringify({ ...creds(), extra: 1 }) }),
    ).toThrow(MalformedCredentials);
    expect(needsReauth("auth_failed")).toBe(true);
  });

  it("IMAP needs no platform application (live and fake)", () => {
    const live = loadEmailConfig(
      { DP_EMAIL_TRANSPORT: "live", DP_EMAIL_ENC_KEYS: `1:${KEY}` } as NodeJS.ProcessEnv,
      ADMIN,
    );
    expect(providerConfigured(live, "IMAP")).toBe(true);
    expect(providerConfigured(live, "GMAIL")).toBe(false);
    expect(providerMissing(live, "IMAP")).toEqual([]);
    const adapters = createMailAdapters(live);
    expect(adapters.get("IMAP")).toBeInstanceOf(ImapAdapter);
    expect(adapters.imap).not.toBeNull();
    const fake = createMailAdapters(
      loadEmailConfig(
        { DP_EMAIL_TRANSPORT: "fake", DP_EMAIL_ENC_KEYS: `1:${KEY}` } as NodeJS.ProcessEnv,
        ADMIN,
      ),
    );
    expect(fake.get("IMAP")).toBeInstanceOf(FakeImapAdapter);
    const off = createMailAdapters(loadEmailConfig({} as NodeJS.ProcessEnv, ADMIN));
    expect(off.imap).toBeNull();
  });

  const mail = (over: Partial<OutgoingMail> = {}): OutgoingMail => ({
    from: USER,
    to: ["musteri@alici-firma.com"],
    cc: [],
    subject: "Teklif: çelik boru – Şubat",
    bodyText: "Merhaba,\nTeşekkürler. Ğğ Üü Şş İı Öö Çç",
    messageId: "dpcrm.1.abc@dream-test.example",
    reply: null,
    ...over,
  });

  it("writes the sender's name, HTML, attachments and Turkish text correctly", async () => {
    const raw = buildMime(
      mail({
        fromName: "Satış Ekibi",
        bodyHtml: "<p>Merhaba <b>Şükrü</b></p>",
        attachments: [
          {
            name: "Fiyat listesi ğüş.pdf",
            contentType: "application/pdf",
            content: Buffer.from("%PDF-1.4 test"),
          },
        ],
      }),
    );
    expect(raw).toMatch(/^From: =\?UTF-8\?B\?[A-Za-z0-9+/=]+\?= <satis@dream-test\.example>\r\n/m);
    expect(raw).toContain("multipart/mixed");
    expect(raw).toContain("multipart/alternative");
    expect(raw).toContain("filename*=UTF-8''Fiyat%20listesi%20%C4%9F%C3%BC%C5%9F.pdf");
    // Parsed back exactly as a mail client would.
    const parsed = await toStoreMessageOf(raw);
    expect(parsed.subject).toBe("Teklif: çelik boru – Şubat");
    expect(parsed.fromName).toBe("Satış Ekibi");
    expect(parsed.bodyText).toContain("Ğğ Üü Şş İı Öö Çç");
    expect(parsed.bodyHtml).toContain("<b>Şükrü</b>");
    expect(parsed.attachments).toEqual([
      { name: "Fiyat listesi ğüş.pdf", contentType: "application/pdf", size: 13 },
    ]);
    // Plain text without extras is unchanged (Gmail / Graph path).
    expect(buildMime(mail())).toContain(
      'Content-Type: text/plain; charset="UTF-8"\r\nContent-Transfer-Encoding: base64\r\n\r\n',
    );
    expect(buildMime(mail())).not.toContain("multipart");
    expect(buildMime(mail({ fromName: 'A "B" <c>' }))).toContain(
      'From: "A B c" <satis@dream-test.example>',
    );
  });

  it("puts the conversation's root first in References", () => {
    const raw = buildMime(
      mail({
        reply: {
          providerMessageId: "p",
          providerThreadId: "t:root@x.com",
          internetMessageId: "parent@y.com",
        },
        references: ["root@x.com", "bad id"],
      }),
    );
    expect(raw).toContain(
      "In-Reply-To: <parent@y.com>\r\nReferences: <root@x.com>\r\n <parent@y.com>\r\n",
    );
  });

  it("maps server errors to codes only", () => {
    expect(imapErrorCode(Object.assign(new Error("x"), { authenticationFailed: true }))).toBe(
      "auth_failed",
    );
    expect(imapErrorCode(Object.assign(new Error("x"), { code: "ECONNREFUSED" }))).toBe(
      "connection_refused",
    );
    expect(
      imapErrorCode(Object.assign(new Error("x"), { code: "DEPTH_ZERO_SELF_SIGNED_CERT" })),
    ).toBe("certificate_invalid");
    expect(imapErrorCode(Object.assign(new Error("x"), { tlsFailed: true }))).toBe("tls_required");
    expect(
      smtpErrorCode(
        Object.assign(new Error("x"), { code: "EAUTH", responseCode: 535 }),
        "before_data",
      ),
    ).toBe("auth_failed");
    expect(
      smtpErrorCode(
        Object.assign(new Error("x"), { code: "EAUTH", responseCode: 454 }),
        "before_data",
      ),
    ).toBe("send_deferred");
    expect(
      smtpErrorCode(
        Object.assign(new Error("x"), {
          code: "EENVELOPE",
          responseCode: 553,
          command: "MAIL FROM",
        }),
        "before_data",
      ),
    ).toBe("sender_refused");
    expect(
      smtpErrorCode(
        Object.assign(new Error("x"), { code: "ECONNECTION", command: "CONN" }),
        "before_data",
      ),
    ).toBe("connection_failed");
    // nodemailer says "CONN" for a connection closed after the message too: the phase decides.
    expect(
      smtpErrorCode(
        Object.assign(new Error("closed"), { code: "ECONNECTION", command: "CONN" }),
        "after_data",
      ),
    ).toBe("outcome_unknown");
    // A server's refusal after the message is a refusal, not an uncertain outcome.
    expect(
      smtpErrorCode(
        Object.assign(new Error("x"), { code: "EMESSAGE", responseCode: 554, command: "DATA" }),
        "after_data",
      ),
    ).toBe("message_rejected");
    expect(smtpErrorCode(Object.assign(new Error("x"), { code: "ETIMEDOUT" }), "test")).toBe(
      "timeout",
    );
  });
});

async function toStoreMessageOf(raw: string) {
  const { toProviderMessage } = await import("../../../src/crm/email/imap/imap-adapter.js");
  const pm = await toProviderMessage(
    { source: Buffer.from(raw, "utf8"), size: raw.length, internalDate: null },
    "inbox",
    false,
  );
  const sm = pm ? toStoreMessage(pm, "kutu@dream-test.example") : null;
  if (!sm) throw new Error("not parsed");
  return sm;
}

// --- the adapter against isolated servers --------------------------------------------------------

const message = (o: {
  id?: string | null;
  from?: string;
  to?: string;
  subject?: string;
  date?: Date;
  body?: string;
  refs?: string[];
  extraHeaders?: string;
}) => {
  const date = (o.date ?? new Date()).toUTCString();
  return [
    `From: ${o.from ?? '"Müşteri A.Ş." <musteri@alici-firma.com>'}`,
    `To: ${o.to ?? USER}`,
    `Subject: ${o.subject ?? "Fiyat teklifi"}`,
    `Date: ${date}`,
    ...(o.id === null
      ? []
      : [`Message-ID: <${o.id ?? `m${Math.random().toString(36).slice(2)}@alici-firma.com`}>`]),
    ...(o.refs?.length
      ? [`In-Reply-To: <${o.refs.at(-1)}>`, `References: ${o.refs.map((r) => `<${r}>`).join(" ")}`]
      : []),
    ...(o.extraHeaders ? [o.extraHeaders] : []),
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: 8bit",
    "",
    o.body ?? "Merhaba, fiyat alabilir miyiz?",
    "",
  ].join("\r\n");
};

describe("EMAIL-SETUP E2: the IMAP / SMTP adapter against isolated servers", () => {
  let certs: TestCerts;
  let imap: ImapTestServer;
  let imapStarttls: ImapTestServer;
  let imapSelf: ImapTestServer;
  let imapSilent: ImapTestServer;
  let imapNoStarttls: ImapTestServer;
  let smtp: SmtpTestServer;
  let smtpStarttls: SmtpTestServer;
  let smtpSelf: SmtpTestServer;
  let refused: number;
  /** Port → which test server listens (tests name a server by its "public" port). */
  let route: Record<number, number>;

  const net = (ports: { imap: number; smtp: number }): MailNet => ({
    resolve: async () => "127.0.0.1",
    ca: certs.ca,
    portOf: (protocol, port) =>
      protocol === "imap" ? ports.imap : protocol === "smtp" ? ports.smtp : port,
    timeouts: { connect: 2_000, greeting: 1_000, socket: 3_000 },
  });
  const adapter = (ports: { imap: number; smtp: number }) => new ImapAdapter(net(ports));
  const signal = () => AbortSignal.timeout(15_000);
  const token = (c = creds()) => toTokenSet(c).accessToken;
  // EMAIL-SETUP E3: the position is fixed first; what was there is read by the history stream.
  const days30 = () => new Date(Date.now() - 30 * 86_400_000);
  const cur = (a: ImapAdapter, cursor: string | null, pageSize = 50, lookups = NO_LOOKUPS) =>
    a.current(token(), cursor, { pageSize, historyFrom: days30(), lookups }, { signal: signal() });
  const scanAll = async (a: ImapAdapter, pageSize = 10) => {
    const start = await cur(a, null, pageSize);
    const out = [...start.messages];
    let c = start.history?.cursor ?? null;
    while (c) {
      const p = await a.history(
        token(),
        c,
        { pageSize, lookups: NO_LOOKUPS },
        { signal: signal() },
      );
      out.push(...p.messages);
      c = p.more ? p.cursor : null;
    }
    return { start, messages: out };
  };

  beforeAll(async () => {
    certs = await makeCerts();
    imap = new ImapTestServer({ certs, security: "tls", user: USER, pass: PASS });
    imapStarttls = new ImapTestServer({ certs, security: "starttls", user: USER, pass: PASS });
    imapSelf = new ImapTestServer({
      certs,
      security: "tls",
      user: USER,
      pass: PASS,
      selfSigned: true,
    });
    imapSilent = new ImapTestServer({
      certs,
      security: "tls",
      user: USER,
      pass: PASS,
      silent: true,
    });
    imapNoStarttls = new ImapTestServer({
      certs,
      security: "starttls",
      user: USER,
      pass: PASS,
      noStarttls: true,
    });
    smtp = new SmtpTestServer({
      certs,
      security: "tls",
      user: USER,
      pass: PASS,
      rejectRecipients: ["yok@alici-firma.com"],
    });
    smtpStarttls = new SmtpTestServer({ certs, security: "starttls", user: USER, pass: PASS });
    smtpSelf = new SmtpTestServer({
      certs,
      security: "tls",
      user: USER,
      pass: PASS,
      selfSigned: true,
    });
    for (const s of [
      imap,
      imapStarttls,
      imapSelf,
      imapSilent,
      imapNoStarttls,
      smtp,
      smtpStarttls,
      smtpSelf,
    ]) {
      await s.start();
    }
    refused = await closedPort();
    route = {};
  }, 60_000);

  afterAll(async () => {
    for (const s of [
      imap,
      imapStarttls,
      imapSelf,
      imapSilent,
      imapNoStarttls,
      smtp,
      smtpStarttls,
      smtpSelf,
    ]) {
      await s.stop();
    }
  });

  it("connection test: IMAP and SMTP login with TLS and with STARTTLS", async () => {
    void route;
    expect(await adapter({ imap: imap.port, smtp: smtp.port }).test(creds(), signal())).toEqual({
      imap: { ok: true, code: null },
      smtp: { ok: true, code: null },
    });
    const starttls = creds({
      imap: { host: TEST_HOST, port: 143, security: "starttls" },
      smtp: { host: TEST_HOST, port: 587, security: "starttls" },
    });
    expect(
      await adapter({ imap: imapStarttls.port, smtp: smtpStarttls.port }).test(starttls, signal()),
    ).toEqual({
      imap: { ok: true, code: null },
      smtp: { ok: true, code: null },
    });
    // STARTTLS really happened before the login (the server refuses AUTHENTICATE without it).
    expect(imapStarttls.commands.some((c) => / STARTTLS$/i.test(c))).toBe(true);
    expect(smtp.received).toHaveLength(0);
  });

  it("wrong password, untrusted certificate, refused and silent servers, no STARTTLS", async () => {
    const wrong = creds({ password: "yanlis-parola" });
    expect(await adapter({ imap: imap.port, smtp: smtp.port }).test(wrong, signal())).toEqual({
      imap: { ok: false, code: "auth_failed" },
      smtp: { ok: false, code: "auth_failed" },
    });
    expect(
      await adapter({ imap: imapSelf.port, smtp: smtpSelf.port }).test(creds(), signal()),
    ).toEqual({
      imap: { ok: false, code: "certificate_invalid" },
      smtp: { ok: false, code: "certificate_invalid" },
    });
    // The certificate is checked for the host name (another name: refused, same CA).
    const otherName = creds({ imap: { host: "imap.baska-firma.com", port: 993, security: "tls" } });
    expect(
      (await adapter({ imap: imap.port, smtp: smtp.port }).test(otherName, signal())).imap.code,
    ).toBe("certificate_invalid");
    expect(await adapter({ imap: refused, smtp: refused }).test(creds(), signal())).toEqual({
      imap: { ok: false, code: "connection_refused" },
      smtp: { ok: false, code: "connection_refused" },
    });
    expect(
      (await adapter({ imap: imapSilent.port, smtp: smtp.port }).test(creds(), signal())).imap.code,
    ).toBe("timeout");
    const plain = creds({ imap: { host: TEST_HOST, port: 143, security: "starttls" } });
    expect(
      (await adapter({ imap: imapNoStarttls.port, smtp: smtp.port }).test(plain, signal())).imap
        .code,
    ).toBe("tls_required");
    // A host net-guard refuses is never connected to.
    const guarded = new ImapAdapter({
      resolve: async () => {
        throw new MailProviderError("server_not_allowed");
      },
    });
    expect(await guarded.test(creds(), signal())).toEqual({
      imap: { ok: false, code: "server_not_allowed" },
      smtp: { ok: false, code: "server_not_allowed" },
    });
  });

  it("first sync since the date, then only new mail; read-only, nothing changed on the server", async () => {
    const old = new Date(Date.now() - 90 * 86_400_000);
    imap.add("INBOX", message({ id: "eski@alici-firma.com", date: old }), old);
    for (let i = 1; i <= 3; i++)
      imap.add("INBOX", message({ id: `yeni${i}@alici-firma.com`, subject: `Talep ${i}` }));
    imap.add(
      "Sent",
      message({ id: "giden1@dream-test.example", from: USER, to: "musteri@alici-firma.com" }),
    );
    const a = adapter({ imap: imap.port, smtp: smtp.port });
    // The position is fixed; the period goes to the history stream with its total (IMAP knows it).
    const start = await cur(a, null, 2);
    expect(start.messages).toEqual([]);
    expect(start.history?.total).toBe(4);
    const h1 = await a.history(
      token(),
      start.history!.cursor!,
      { pageSize: 2, lookups: NO_LOOKUPS },
      { signal: signal() },
    );
    // Oldest first (a conversation's first message before its replies).
    expect(h1.messages.map((m) => m.internetMessageId)).toEqual([
      "yeni1@alici-firma.com",
      "yeni2@alici-firma.com",
    ]);
    expect([h1.more, h1.progress.processed]).toEqual([true, 2]);
    const h2 = await a.history(
      token(),
      h1.cursor,
      { pageSize: 2, lookups: NO_LOOKUPS },
      { signal: signal() },
    );
    expect(h2.messages.map((m) => m.internetMessageId)).toEqual([
      "yeni3@alici-firma.com",
      "giden1@dream-test.example",
    ]);
    expect(h2.more).toBe(false);
    expect(h2.messages[1]).toMatchObject({ sent: true });
    expect(h2.messages[0]).toMatchObject({
      sent: null,
      from: { address: "musteri@alici-firma.com", name: "Müşteri A.Ş." },
    });
    // Nothing new: nothing fetched (and no SEARCH: UIDNEXT unchanged).
    const before = imap.commands.length;
    const idle = await cur(a, start.cursor);
    expect(idle.messages).toEqual([]);
    expect(idle.more).toBe(false);
    expect(imap.commands.slice(before).some((c) => /SEARCH/i.test(c))).toBe(false);
    // New mail: only it (the 90-day-old one is never fetched).
    imap.add("INBOX", message({ id: "yeni4@alici-firma.com" }));
    const next = await cur(a, idle.cursor);
    expect(next.messages.map((m) => m.internetMessageId)).toEqual(["yeni4@alici-firma.com"]);
    expect(imap.commands.some((c) => /\bSELECT\b|\bSTORE\b|\bEXPUNGE\b|BODY\[\]/i.test(c))).toBe(
      false,
    );
    expect(imap.commands.some((c) => /EXAMINE/i.test(c))).toBe(true);

    // UIDVALIDITY changes: the current stream reads the folder again from a day before its last
    // run, with the same ids — and what the mailbox holds is not read again at all.
    const ids = new Set(
      [...h1.messages, ...h2.messages, ...next.messages].map((m) => m.providerMessageId),
    );
    imap.renumber("INBOX");
    const known = {
      known: async (list: string[]) => new Set(list.filter((x) => ids.has(x))),
      probe: NO_LOOKUPS.probe,
    };
    const again = await cur(a, next.cursor, 50, known);
    expect(again.messages).toEqual([]);
    // New mail after the renumbering keeps coming.
    imap.add("INBOX", message({ id: "yeni5@alici-firma.com" }));
    const after = await cur(a, again.cursor, 50, known);
    expect(after.messages.map((m) => m.internetMessageId)).toEqual(["yeni5@alici-firma.com"]);
    // A cursor that is not ours: started over by the worker.
    expect(await errorCode(cur(a, "{broken", 5))).toBe("cursor_expired");
  });

  it("MIME: Turkish text, HTML, attachments, encoded headers, conversations, bulk mail", async () => {
    const box = new ImapTestServer({ certs, security: "tls", user: USER, pass: PASS });
    await box.start();
    try {
      const raw = buildMime({
        from: "musteri@alici-firma.com",
        fromName: "Şükrü Öztürk",
        to: [USER],
        cc: ["muhasebe@alici-firma.com"],
        subject: "Ynt: Teklif – çelik boru (İzmir)",
        bodyText: "Ekte sipariş formu var. Teşekkürler.",
        bodyHtml: "<p>Ekte <i>sipariş</i> formu var.</p><script>alert(1)</script>",
        attachments: [
          {
            name: "Sipariş formu.xlsx",
            contentType: "application/vnd.ms-excel",
            content: Buffer.alloc(2048, 1),
          },
        ],
        messageId: "cevap@alici-firma.com",
        reply: {
          providerMessageId: "x",
          providerThreadId: null,
          internetMessageId: "ilk@dream-test.example",
        },
        references: ["kok@dream-test.example"],
      });
      box.add("INBOX", raw);
      box.add("INBOX", message({ id: null, subject: "Message-ID'siz" }));
      box.add(
        "INBOX",
        message({ id: "bulten@haber.com", extraHeaders: "List-Unsubscribe: <mailto:u@haber.com>" }),
      );
      const page = await scanAll(adapter({ imap: box.port, smtp: smtp.port }));
      const [reply, noId, bulk] = page.messages; // oldest first
      expect(reply).toMatchObject({
        subject: "Ynt: Teklif – çelik boru (İzmir)",
        from: { address: "musteri@alici-firma.com", name: "Şükrü Öztürk" },
        cc: ["muhasebe@alici-firma.com"],
        internetMessageId: "cevap@alici-firma.com",
        providerThreadId: threadIdOf("kok@dream-test.example"),
        attachments: [
          { name: "Sipariş formu.xlsx", contentType: "application/vnd.ms-excel", size: 2048 },
        ],
      });
      expect(reply?.bodyText).toContain("sipariş formu");
      const stored = toStoreMessage(reply!, USER)!;
      expect(stored.direction).toBe("INBOUND");
      expect(noId?.internetMessageId).toBeNull();
      expect(noId?.providerMessageId).toMatch(/^imap:h:[0-9a-f]{64}$/);
      expect(bulk?.bulk).toBe(true);
      expect(reply?.bulk).toBe(false);
    } finally {
      await box.stop();
    }
  });

  it("sends over SMTP, saves the copy in Sent once, and threads the reply", async () => {
    const box = new ImapTestServer({ certs, security: "tls", user: USER, pass: PASS });
    await box.start();
    try {
      const a = adapter({ imap: box.port, smtp: smtp.port });
      const prepared: string[] = [];
      const sent = await a.send(
        token(),
        {
          from: USER,
          to: ["musteri@alici-firma.com"],
          cc: ["muhasebe@alici-firma.com"],
          subject: "Teklif",
          bodyText: "Teklifimiz ektedir. Saygılarımızla",
          messageId: "dpcrm.aaa.1@dream-test.example",
          reply: {
            providerMessageId: "imap:m:x",
            providerThreadId: "t:kok@alici-firma.com",
            internetMessageId: "soru@alici-firma.com",
          },
        },
        { signal: signal(), prepared: async (id) => void prepared.push(id) },
      );
      expect(prepared).toEqual(["dpcrm.aaa.1@dream-test.example"]);
      expect(sent).toMatchObject({
        internetMessageId: "dpcrm.aaa.1@dream-test.example",
        providerThreadId: "t:kok@alici-firma.com",
      });
      expect(sent.warnings).toBeUndefined();
      const got = smtp.received.at(-1)!;
      expect(got.from).toBe(USER);
      expect(got.to.sort()).toEqual(["muhasebe@alici-firma.com", "musteri@alici-firma.com"]);
      const text = got.raw.toString("utf8");
      expect(text).toContain("From: =?UTF-8?B?");
      expect(text).toContain("References: <kok@alici-firma.com>\r\n <soru@alici-firma.com>");
      // The copy is in Sent exactly once, and its id is the one the sync will compute.
      const sentBox = box.folders.get("Sent")!;
      expect(sentBox.messages).toHaveLength(1);
      expect(sentBox.messages[0]!.flags).toContain("\\Seen");
      const synced = await scanAll(a);
      expect(synced.messages.map((m) => m.providerMessageId)).toEqual([sent.providerMessageId]);
      expect(synced.messages[0]?.providerThreadId).toBe("t:kok@alici-firma.com");

      // The service saved a copy itself (same Message-ID): no second one.
      box.add("Sent", message({ id: "dpcrm.bbb.1@dream-test.example", from: USER }));
      await a.send(
        token(),
        {
          from: USER,
          to: ["musteri@alici-firma.com"],
          cc: [],
          subject: "İkinci",
          bodyText: "x",
          messageId: "dpcrm.bbb.1@dream-test.example",
          reply: null,
        },
        { signal: signal() },
      );
      expect(sentBox.messages.filter((m) => m.raw.toString().includes("dpcrm.bbb.1"))).toHaveLength(
        1,
      );
      // sentCopy "provider": nothing appended at all.
      const count = sentBox.messages.length;
      await a.send(
        token(creds({ sentCopy: "provider" })),
        {
          from: USER,
          to: ["musteri@alici-firma.com"],
          cc: [],
          subject: "Üçüncü",
          bodyText: "x",
          messageId: "dpcrm.ccc.1@dream-test.example",
          reply: null,
        },
        { signal: signal() },
      );
      expect(sentBox.messages.length).toBe(count);
    } finally {
      await box.stop();
    }
  });

  it("refused, deferred and lost sends say whether the e-mail may have left", async () => {
    const send = (a: ImapAdapter, to: string[], c = creds({ sentCopy: "provider" })) =>
      a.send(
        token(c),
        {
          from: USER,
          to,
          cc: [],
          subject: "T",
          bodyText: "x",
          messageId: `dpcrm.${Math.random().toString(36).slice(2)}@dream-test.example`,
          reply: null,
        },
        { signal: signal() },
      );
    const a = adapter({ imap: imap.port, smtp: smtp.port });
    expect(await errorCode(send(a, ["yok@alici-firma.com"]))).toBe("message_rejected");
    const partly = await send(a, ["yok@alici-firma.com", "musteri@alici-firma.com"]);
    expect(partly.warnings).toEqual(["recipients_partly_refused"]);
    expect(
      await errorCode(
        send(a, ["musteri@alici-firma.com"], creds({ password: "yanlis", sentCopy: "provider" })),
      ),
    ).toBe("auth_failed");
    expect(
      await errorCode(
        send(adapter({ imap: imap.port, smtp: smtpSelf.port }), ["musteri@alici-firma.com"]),
      ),
    ).toBe("certificate_invalid");
    expect(
      await errorCode(
        send(adapter({ imap: imap.port, smtp: refused }), ["musteri@alici-firma.com"]),
      ),
    ).toBe("connection_refused");
    const deferred = new SmtpTestServer({
      certs,
      security: "tls",
      user: USER,
      pass: PASS,
      deferData: true,
    });
    const lost = new SmtpTestServer({
      certs,
      security: "tls",
      user: USER,
      pass: PASS,
      dropAfterData: true,
    });
    await deferred.start();
    await lost.start();
    try {
      expect(
        await errorCode(
          send(adapter({ imap: imap.port, smtp: deferred.port }), ["musteri@alici-firma.com"]),
        ),
      ).toBe("send_deferred");
      // The message reached the server but no answer came: it may have left.
      expect(
        await errorCode(
          send(adapter({ imap: imap.port, smtp: lost.port }), ["musteri@alici-firma.com"]),
        ),
      ).toBe("outcome_unknown");
      expect(lost.received).toHaveLength(1);
    } finally {
      await deferred.stop();
      await lost.stop();
    }
  });

  it("the fake transport's IMAP check answers from the settings", async () => {
    const fake = new FakeImapAdapter(new FakeMailServer());
    expect(await fake.test(creds({ password: "wrong-password" }))).toMatchObject({
      imap: { code: "auth_failed" },
    });
    expect(
      await fake.test(creds({ imap: { host: "badcert.firma.com", port: 993, security: "tls" } })),
    ).toMatchObject({
      imap: { code: "certificate_invalid" },
      smtp: { ok: true },
    });
    expect(await fake.test(creds())).toEqual({
      imap: { ok: true, code: null },
      smtp: { ok: true, code: null },
    });
  });
});
