/**
 * EMAIL-SETUP E2 (DP-373, ADR-032 D21): finding an address's IMAP and SMTP settings, in this
 * order (the first that gives both servers wins):
 *
 *   1. `known`      — the platform's own list of mail services (domain → servers);
 *   2. `autoconfig` — the domain's own Mozilla autoconfig file
 *                     (https://autoconfig.<domain>/mail/config-v1.1.xml, then
 *                     https://<domain>/.well-known/autoconfig/mail/config-v1.1.xml);
 *      `ispdb`      — the Thunderbird ISP database (https://autoconfig.thunderbird.net/v1.1/<domain>;
 *                     only the domain is sent, never the address);
 *   3. `dns_srv`    — RFC 6186 / RFC 8314 SRV records (_imaps._tcp, _imap._tcp, _submissions._tcp,
 *                     _submission._tcp);
 *      `mx`         — the domain's mail exchanger: a known service's (a Zoho Mail domain, …) or a
 *                     host of the domain itself (cPanel / Plesk hosting: mail.<domain>);
 *   4. `none`       — the owner enters the servers.
 *
 * Limits: HTTPS only (no redirect followed, ≤ 64 KiB, 4 s each), every host through net-guard
 * (public addresses only, mail / HTTPS ports only), at most 8 DNS questions (3 s each), the whole
 * discovery within 12 s. Only settings with TLS or STARTTLS on an allowed port are taken; a found
 * host is only a proposal — nothing is trusted before the owner's connection test logs in.
 */
import { Resolver } from "node:dns/promises";
import { request } from "node:https";
import { isIP } from "node:net";
import type {
  CrmImapDiscoverResponse,
  CrmImapDiscoverySource,
  CrmMailEndpoint,
  CrmMailSecurity,
  CrmSentCopy,
} from "@dream/contracts";
import { checkHostName, portAllowed, type MailNet } from "./net-guard.js";

export const DISCOVERY_TIMEOUT_MS = 12_000;
const STEP_TIMEOUT_MS = 4_000;
const MAX_BYTES = 64 * 1024;
const MAX_DNS_QUESTIONS = 8;

type Hint = CrmImapDiscoverResponse["hint"];

interface Service {
  name: string;
  imap: CrmMailEndpoint;
  smtp: CrmMailEndpoint;
  /** "address" (default) or "local_part". */
  username?: "address" | "local_part";
  hint?: Hint;
  sentCopy?: CrmSentCopy;
}

const ep = (host: string, port: number, security: CrmMailSecurity): CrmMailEndpoint => ({
  host,
  port,
  security,
});

const ZOHO = (tld: string): Service => ({
  name: "Zoho Mail",
  imap: ep(`imap.zoho.${tld}`, 993, "tls"),
  smtp: ep(`smtp.zoho.${tld}`, 465, "tls"),
  hint: "app_password",
});
const YANDEX: Service = {
  name: "Yandex Mail",
  imap: ep("imap.yandex.com", 993, "tls"),
  smtp: ep("smtp.yandex.com", 465, "tls"),
  hint: "app_password",
};
const FASTMAIL: Service = {
  name: "Fastmail",
  imap: ep("imap.fastmail.com", 993, "tls"),
  smtp: ep("smtp.fastmail.com", 465, "tls"),
  hint: "app_password",
};

/** Mail services by the address's domain. */
const KNOWN_DOMAINS: Record<string, Service> = {
  "zoho.com": ZOHO("com"),
  "zohomail.com": ZOHO("com"),
  "zoho.eu": ZOHO("eu"),
  "zohomail.eu": ZOHO("eu"),
  "zoho.in": ZOHO("in"),
  "zohomail.in": ZOHO("in"),
  "zoho.com.au": ZOHO("com.au"),
  "yandex.com": YANDEX,
  "yandex.ru": YANDEX,
  "yandex.com.tr": YANDEX,
  "ya.ru": YANDEX,
  "yahoo.com": {
    name: "Yahoo Mail",
    imap: ep("imap.mail.yahoo.com", 993, "tls"),
    smtp: ep("smtp.mail.yahoo.com", 465, "tls"),
    hint: "app_password",
  },
  "icloud.com": {
    name: "iCloud Mail",
    imap: ep("imap.mail.me.com", 993, "tls"),
    smtp: ep("smtp.mail.me.com", 587, "starttls"),
    hint: "app_password",
  },
  "aol.com": {
    name: "AOL Mail",
    imap: ep("imap.aol.com", 993, "tls"),
    smtp: ep("smtp.aol.com", 465, "tls"),
    hint: "app_password",
  },
  "gmx.com": {
    name: "GMX",
    imap: ep("imap.gmx.com", 993, "tls"),
    smtp: ep("mail.gmx.com", 587, "starttls"),
  },
  "gmx.net": {
    name: "GMX",
    imap: ep("imap.gmx.net", 993, "tls"),
    smtp: ep("mail.gmx.net", 587, "starttls"),
  },
  "web.de": {
    name: "WEB.DE",
    imap: ep("imap.web.de", 993, "tls"),
    smtp: ep("smtp.web.de", 587, "starttls"),
  },
  "fastmail.com": FASTMAIL,
};
for (const d of ["me.com", "mac.com"]) KNOWN_DOMAINS[d] = KNOWN_DOMAINS["icloud.com"]!;

/** Domains of the OAuth providers: connected with their own button, never with a password. */
const GMAIL_DOMAINS = new Set(["gmail.com", "googlemail.com"]);
const MICROSOFT_DOMAINS = new Set(["outlook.com", "hotmail.com", "live.com", "msn.com"]);

/** Mail services by the domain's MX host (custom domains hosted there). */
const KNOWN_MX: { suffix: string; service: Service | "gmail" | "microsoft" }[] = [
  { suffix: "zoho.com", service: ZOHO("com") },
  { suffix: "zoho.eu", service: ZOHO("eu") },
  { suffix: "zoho.in", service: ZOHO("in") },
  { suffix: "zoho.com.au", service: ZOHO("com.au") },
  { suffix: "zohomail.com", service: ZOHO("com") },
  { suffix: "yandex.net", service: YANDEX },
  { suffix: "yandex.ru", service: YANDEX },
  { suffix: "messagingengine.com", service: FASTMAIL },
  {
    suffix: "secureserver.net",
    service: {
      name: "GoDaddy Workspace Email",
      imap: ep("imap.secureserver.net", 993, "tls"),
      smtp: ep("smtpout.secureserver.net", 465, "tls"),
    },
  },
  {
    suffix: "titan.email",
    service: {
      name: "Titan Mail",
      imap: ep("imap.titan.email", 993, "tls"),
      smtp: ep("smtp.titan.email", 465, "tls"),
    },
  },
  {
    suffix: "hostinger.com",
    service: {
      name: "Hostinger Email",
      imap: ep("imap.hostinger.com", 993, "tls"),
      smtp: ep("smtp.hostinger.com", 465, "tls"),
    },
  },
  { suffix: "google.com", service: "gmail" },
  { suffix: "googlemail.com", service: "gmail" },
  { suffix: "outlook.com", service: "microsoft" },
];

/** How discovery reaches the network (DNS and HTTPS); tests and the fake transport inject one. */
export interface DiscoveryNet {
  /** The body of an HTTPS GET (200 only, no redirect, size-limited), or null. */
  fetchText(url: string, signal: AbortSignal): Promise<string | null>;
  srv(
    name: string,
    signal: AbortSignal,
  ): Promise<{ name: string; port: number; priority: number }[]>;
  mx(domain: string, signal: AbortSignal): Promise<{ exchange: string; priority: number }[]>;
}

export function liveDiscoveryNet(net: MailNet): DiscoveryNet {
  const resolver = new Resolver({ timeout: 3_000, tries: 1 });
  return {
    fetchText: (url, signal) => httpsText(url, net, signal),
    srv: async (name) => (await resolver.resolveSrv(name)).map((r) => ({ ...r })),
    mx: async (domain) => (await resolver.resolveMx(domain)).map((r) => ({ ...r })),
  };
}

/** A GET over HTTPS to a checked public address (pinned), TLS verified for the host name. */
function httpsText(rawUrl: string, net: MailNet, signal: AbortSignal): Promise<string | null> {
  return new Promise((resolve) => {
    let url: URL;
    try {
      url = new URL(rawUrl);
      if (url.protocol !== "https:" || url.port !== "") return resolve(null);
      checkHostName(url.hostname);
    } catch {
      return resolve(null);
    }
    const req = request(
      {
        host: url.hostname,
        servername: url.hostname,
        port: net.portOf?.("https", 443) ?? 443,
        path: `${url.pathname}${url.search}`,
        method: "GET",
        headers: { accept: "application/xml, text/xml", "user-agent": "DreamPetroleum-CRM" },
        timeout: STEP_TIMEOUT_MS,
        signal,
        ...(net.ca ? { ca: net.ca } : {}),
        // The connection goes to the address net-guard checked, never to another DNS answer.
        lookup: (hostname, options, cb) => {
          net
            .resolve(hostname, signal)
            .then((address) => {
              const family = isIP(address);
              if ((options as { all?: boolean }).all) {
                (cb as unknown as (e: null, a: { address: string; family: number }[]) => void)(
                  null,
                  [{ address, family }],
                );
              } else {
                cb(null, address, family);
              }
            })
            .catch((error: unknown) => cb(error as NodeJS.ErrnoException, "", 4));
        },
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          return resolve(null);
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > MAX_BYTES) {
            req.destroy();
            resolve(null);
          } else chunks.push(c);
        });
        res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
        res.on("error", () => resolve(null));
      },
    );
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(null));
    req.end();
  });
}

interface Found {
  source: CrmImapDiscoverySource;
  serviceName: string | null;
  imap: CrmMailEndpoint;
  smtp: CrmMailEndpoint;
  username: string;
  hint: Hint;
  sentCopy: CrmSentCopy;
}

const decode = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .trim();

const tag = (xml: string, name: string): string | null => {
  const m = new RegExp(`<${name}>([^<]{1,300})</${name}>`, "i").exec(xml);
  return m?.[1] ? decode(m[1]) : null;
};

/** The Mozilla autoconfig (config-v1.1) servers of `address`, or null. */
export function parseAutoconfig(
  xml: string,
  address: string,
): { imap: CrmMailEndpoint; smtp: CrmMailEndpoint; username: string } | null {
  const [local, domain] = [
    address.slice(0, address.lastIndexOf("@")),
    address.slice(address.lastIndexOf("@") + 1),
  ];
  const fill = (v: string) =>
    v
      .replace(/%EMAILADDRESS%/g, address)
      .replace(/%EMAILLOCALPART%/g, local)
      .replace(/%EMAILDOMAIN%/g, domain);
  const pick = (kind: "incomingServer" | "outgoingServer", type: "imap" | "smtp") => {
    const re = new RegExp(`<${kind}\\s+type="${type}"\\s*>([\\s\\S]{0,4000}?)</${kind}>`, "gi");
    for (const m of xml.matchAll(re)) {
      const block = m[1] ?? "";
      const host = tag(block, "hostname");
      const port = Number(tag(block, "port"));
      const socket = (tag(block, "socketType") ?? "").toUpperCase();
      const security: CrmMailSecurity | null =
        socket === "SSL" || socket === "TLS" ? "tls" : socket === "STARTTLS" ? "starttls" : null;
      if (!host || !security || !Number.isInteger(port)) continue;
      let name: string;
      try {
        name = checkHostName(fill(host));
      } catch {
        continue;
      }
      if (!portAllowed(type, port, security)) continue;
      const user = fill(tag(block, "username") ?? "%EMAILADDRESS%");
      return { endpoint: ep(name, port, security), username: user };
    }
    return null;
  };
  const imap = pick("incomingServer", "imap");
  const smtp = pick("outgoingServer", "smtp");
  if (!imap || !smtp) return null;
  return { imap: imap.endpoint, smtp: smtp.endpoint, username: imap.username };
}

const ofService = (s: Service, source: CrmImapDiscoverySource, address: string): Found => ({
  source,
  serviceName: s.name,
  imap: { ...s.imap },
  smtp: { ...s.smtp },
  username: s.username === "local_part" ? address.slice(0, address.lastIndexOf("@")) : address,
  hint: s.hint ?? null,
  sentCopy: s.sentCopy ?? "append",
});

const hostEnds = (host: string, suffix: string) => host === suffix || host.endsWith(`.${suffix}`);

/** The settings proposed for `address` (lower case, valid). Never throws for a network problem. */
export async function discover(
  address: string,
  dnet: DiscoveryNet,
  outer?: AbortSignal,
): Promise<CrmImapDiscoverResponse> {
  const domain = address.slice(address.lastIndexOf("@") + 1).toLowerCase();
  const none: CrmImapDiscoverResponse = {
    source: "none",
    serviceName: null,
    imap: null,
    smtp: null,
    username: address,
    sentCopy: "append",
    hint: null,
  };
  if (GMAIL_DOMAINS.has(domain)) return { ...none, hint: "use_gmail" };
  if (MICROSOFT_DOMAINS.has(domain)) return { ...none, hint: "use_microsoft" };
  const known = KNOWN_DOMAINS[domain];
  if (known) return ofService(known, "known", address);
  try {
    checkHostName(domain);
  } catch {
    return none;
  }
  const deadline = AbortSignal.any([
    AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
    ...(outer ? [outer] : []),
  ]);
  const step = () => AbortSignal.any([deadline, AbortSignal.timeout(STEP_TIMEOUT_MS)]);
  /** One network step: its answer, or the fallback on failure or when its deadline passes. */
  const safe = async <T>(p: (signal: AbortSignal) => Promise<T>, fallback: T): Promise<T> => {
    if (deadline.aborted) return fallback;
    const signal = step();
    let onAbort: (() => void) | null = null;
    const stopped = new Promise<T>((resolve) => {
      onAbort = () => resolve(fallback);
      signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
      return await Promise.race([p(signal), stopped]);
    } catch {
      return fallback;
    } finally {
      if (onAbort) signal.removeEventListener("abort", onAbort);
    }
  };

  // 2. Autoconfig: the domain's own file, then the ISP database.
  for (const [source, url] of [
    ["autoconfig", `https://autoconfig.${domain}/mail/config-v1.1.xml`],
    ["autoconfig", `https://${domain}/.well-known/autoconfig/mail/config-v1.1.xml`],
    ["ispdb", `https://autoconfig.thunderbird.net/v1.1/${encodeURIComponent(domain)}`],
  ] as const) {
    const xml = await safe((sig) => dnet.fetchText(url, sig), null);
    const found = xml ? parseAutoconfig(xml, address) : null;
    if (found) {
      return { ...none, source, ...found };
    }
  }

  // 3. DNS: SRV records, then the mail exchanger.
  let questions = 0;
  const srv = async (name: string) => {
    if (++questions > MAX_DNS_QUESTIONS) return null;
    const records = await safe((sig) => dnet.srv(name, sig), []);
    const best = records
      .filter((r) => r.name && r.name !== ".")
      .sort((a, b) => a.priority - b.priority)[0];
    if (!best) return null;
    try {
      return { host: checkHostName(best.name.replace(/\.$/, "")), port: best.port };
    } catch {
      return null;
    }
  };
  const endpoint = async (
    protocol: "imap" | "smtp",
    names: [string, CrmMailSecurity][],
  ): Promise<CrmMailEndpoint | null> => {
    for (const [name, security] of names) {
      const r = await srv(`${name}.${domain}`);
      if (r && portAllowed(protocol, r.port, security)) return ep(r.host, r.port, security);
    }
    return null;
  };
  const imap = await endpoint("imap", [
    ["_imaps._tcp", "tls"],
    ["_imap._tcp", "starttls"],
  ]);
  const smtp = imap
    ? await endpoint("smtp", [
        ["_submissions._tcp", "tls"],
        ["_submission._tcp", "starttls"],
      ])
    : null;
  if (imap && smtp) return { ...none, source: "dns_srv", imap, smtp };

  const mx = await safe((sig) => dnet.mx(domain, sig), []);
  const exchange = mx
    .filter((r) => r.exchange)
    .sort((a, b) => a.priority - b.priority)[0]
    ?.exchange.toLowerCase()
    .replace(/\.$/, "");
  if (exchange) {
    const match = KNOWN_MX.find((k) => hostEnds(exchange, k.suffix));
    if (match?.service === "gmail") return { ...none, hint: "use_gmail" };
    if (match?.service === "microsoft") return { ...none, hint: "use_microsoft" };
    if (match) return ofService(match.service, "mx", address);
    // A mail server of the domain itself (cPanel / Plesk hosting): mail.<domain> or the MX host.
    if (hostEnds(exchange, domain)) {
      try {
        const host = checkHostName(exchange);
        return {
          ...none,
          source: "mx",
          imap: ep(host, 993, "tls"),
          smtp: ep(host, 465, "tls"),
        };
      } catch {
        // fall through
      }
    }
  }
  return none;
}

/** Discovery without network (transport `fake`): the known list, then `none`. */
export const OFFLINE_DISCOVERY_NET: DiscoveryNet = {
  fetchText: async () => null,
  srv: async () => [],
  mx: async () => [],
};
