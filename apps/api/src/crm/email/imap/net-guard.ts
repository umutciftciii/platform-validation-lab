/**
 * EMAIL-SETUP E2 (DP-373, ADR-032 D21): where the API may open a mail connection. The settings
 * form takes a host and a port from a staff member, so every connection (IMAP, SMTP, autoconfig
 * HTTPS) goes through here first — no server-side request forgery through the e-mail settings:
 *
 * - a DNS host name only: no IP literal, at least two labels, none of the local / internal
 *   suffixes (`localhost`, `.local`, `.internal`, `.home.arpa`, …);
 * - only the mail ports of CRM_IMAP_PORTS / CRM_SMTP_PORTS, each with its own security (TLS or
 *   STARTTLS; never plain text);
 * - the name is resolved here (deadline, at most 16 addresses) and EVERY address must be a public
 *   unicast address: loopback, private (RFC 1918, ULA), link-local (cloud metadata
 *   169.254.169.254 / fd00:ec2::254), carrier-grade NAT, documentation, benchmarking, multicast,
 *   reserved, IPv4-mapped / NAT64 / 6to4 forms of those — refused (`server_not_allowed`);
 * - the connection is then made to that checked address (pinned), with the host name as TLS
 *   server name, so the certificate is verified for the name and a DNS answer that changes
 *   between the check and the connection (rebinding) cannot reach another address.
 */
import { BlockList, isIP } from "node:net";
import { lookup as dnsLookup } from "node:dns/promises";
import {
  CRM_IMAP_PORTS,
  CRM_SMTP_PORTS,
  CrmMailHostSchema,
  type CrmMailSecurity,
} from "@dream/contracts";
import { MailProviderError } from "../providers/types.js";

/** Names that never leave the local network or are not delegated in the public DNS. */
const LOCAL_SUFFIXES = [
  "localhost",
  "local",
  "localdomain",
  "internal",
  "intranet",
  "lan",
  "home",
  "corp",
  "private",
  "home.arpa",
  "in-addr.arpa",
  "ip6.arpa",
  "test",
  "example",
  "invalid",
  "onion",
];

// Two lists: Node's BlockList also matches IPv4 addresses against IPv6 rules in their mapped form
// (::ffff:a.b.c.d), so one list with ::ffff:0:0/96 would refuse every IPv4 address.
const BLOCKED = new BlockList();
const BLOCKED6 = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8], // "this" network
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local (cloud metadata 169.254.169.254)
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.31.196.0", 24], // AS112
  ["192.52.193.0", 24], // AMT
  ["192.88.99.0", 24], // 6to4 relay anycast
  ["192.168.0.0", 16], // private
  ["192.175.48.0", 24], // AS112
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, broadcast
] as const) {
  BLOCKED.addSubnet(net, prefix, "ipv4");
}
for (const [net, prefix] of [
  ["::", 128], // unspecified
  ["::1", 128], // loopback
  ["::ffff:0:0", 96], // IPv4-mapped (checked as IPv4 below as well)
  ["::", 96], // IPv4-compatible (deprecated)
  ["64:ff9b::", 96], // NAT64 well-known
  ["64:ff9b:1::", 48], // NAT64 local use
  ["100::", 64], // discard
  ["2001::", 23], // IETF protocol assignments (Teredo, ORCHID, benchmarking, …)
  ["2001:db8::", 32], // documentation
  ["2002::", 16], // 6to4 (embeds an IPv4 address)
  ["3fff::", 20], // documentation
  ["5f00::", 16], // segment routing
  ["fc00::", 7], // unique local (AWS metadata fd00:ec2::254)
  ["fe80::", 10], // link-local
  ["fec0::", 10], // site-local (deprecated)
  ["ff00::", 8], // multicast
] as const) {
  BLOCKED6.addSubnet(net, prefix, "ipv6");
}

/** Whether `ip` is a public unicast address a mail server may have. */
export function isPublicAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return !BLOCKED.check(ip, "ipv4");
  if (family === 6) {
    const v = ip.toLowerCase();
    // IPv4-mapped / -compatible written in dotted form: judge the IPv4 address itself too.
    const dotted = /^(?:::ffff:|::)(\d+\.\d+\.\d+\.\d+)$/.exec(v);
    if (dotted?.[1] && BLOCKED.check(dotted[1], "ipv4")) return false;
    return !BLOCKED6.check(v, "ipv6");
  }
  return false;
}

/** A host name the settings may name (syntax and local names), lower case; else throws. */
export function checkHostName(raw: string): string {
  const parsed = CrmMailHostSchema.safeParse(raw);
  if (!parsed.success || isIP(raw.trim()) !== 0) throw new MailProviderError("server_not_allowed");
  const host = parsed.data.replace(/\.$/, "");
  for (const suffix of LOCAL_SUFFIXES) {
    if (host === suffix || host.endsWith(`.${suffix}`)) {
      throw new MailProviderError("server_not_allowed");
    }
  }
  return host;
}

/** Whether the protocol allows this port with this security (no other port is ever opened). */
export function portAllowed(
  protocol: "imap" | "smtp",
  port: number,
  security: CrmMailSecurity,
): boolean {
  const table = protocol === "imap" ? CRM_IMAP_PORTS : CRM_SMTP_PORTS;
  return (table[port] ?? []).includes(security);
}

export type LookupAll = (host: string) => Promise<{ address: string; family: number }[]>;

const systemLookup: LookupAll = (host) => dnsLookup(host, { all: true, verbatim: true });

export const RESOLVE_TIMEOUT_MS = 5_000;
const MAX_ADDRESSES = 16;

/**
 * The checked address to connect to for `host` (the first one; IPv4 first when both exist),
 * or throws `server_not_allowed` / `host_not_found` / `timeout`.
 */
export async function resolvePublic(
  rawHost: string,
  lookupAll: LookupAll = systemLookup,
  signal?: AbortSignal,
): Promise<string> {
  const host = checkHostName(rawHost);
  let addresses: { address: string; family: number }[];
  try {
    addresses = await withDeadline(lookupAll(host), RESOLVE_TIMEOUT_MS, signal);
  } catch (error) {
    if (error instanceof MailProviderError) throw error;
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === "ENOTFOUND" || code === "ENODATA" || code === "EAI_NONAME") {
      throw new MailProviderError("host_not_found");
    }
    throw new MailProviderError("network_error");
  }
  if (addresses.length === 0) throw new MailProviderError("host_not_found");
  const list = addresses.slice(0, MAX_ADDRESSES);
  // Every address must be public: a name with one private address could be steered to it.
  if (list.some((a) => !isPublicAddress(a.address))) {
    throw new MailProviderError("server_not_allowed");
  }
  const v4 = list.find((a) => a.family === 4);
  return (v4 ?? list[0])!.address;
}

function withDeadline<T>(p: Promise<T>, ms: number, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new MailProviderError("timeout")), ms);
    const onAbort = () => reject(new MailProviderError("timeout"));
    signal?.addEventListener("abort", onAbort, { once: true });
    p.then(resolve, reject).finally(() => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    });
  });
}

/**
 * How the IMAP / SMTP / autoconfig code reaches the network: `resolve` returns the checked
 * address of a host (resolvePublic in production). Tests inject their own (a local test server's
 * address) and the test CA their servers' certificates are signed with; production has neither.
 */
export interface MailNet {
  resolve(host: string, signal?: AbortSignal): Promise<string>;
  /** Extra trusted CA (PEM), tests only. Never set in production: the system trust store. */
  ca?: string;
  /** Port overrides, tests only (a test server listens on a free port, not on 993). */
  portOf?: (protocol: "imap" | "smtp" | "https", port: number) => number;
  /** Shorter deadlines, tests only (milliseconds). */
  timeouts?: { connect: number; greeting: number; socket: number };
}

export const LIVE_MAIL_NET: MailNet = {
  resolve: (host, signal) => resolvePublic(host, systemLookup, signal),
};
