/**
 * CRM-6: the adapters of the configured transport. `off`: none; `fake`: both providers backed by
 * one in-process FakeMailServer; `live`: the real adapter of each configured OAuth application
 * (a provider without one is absent: "not configured").
 */
import type { CrmMailboxProvider } from "@dream/contracts";
import type { EmailConfig } from "../config.js";
import type { ImapCredentials } from "../imap/credentials.js";
import { liveDiscoveryNet, OFFLINE_DISCOVERY_NET, type DiscoveryNet } from "../imap/discovery.js";
import { FAKE_DISCOVERY_NET, FakeImapAdapter } from "../imap/fake.js";
import { ImapAdapter, type ImapCheck } from "../imap/imap-adapter.js";
import { LIVE_MAIL_NET, type MailNet } from "../imap/net-guard.js";
import { FakeMailAdapter, FakeMailServer } from "./fake.js";
import { GmailAdapter } from "./gmail.js";
import { MicrosoftAdapter } from "./microsoft.js";
import type { FetchLike, MailProviderAdapter } from "./types.js";

/**
 * EMAIL-SETUP E2: what the IMAP settings form needs besides the adapter — the connection check
 * and the discovery's network (both fake in the fake transport). `resolves`: hosts are resolved
 * and checked against private / reserved addresses (live); the fake transport checks names only.
 */
export interface ImapTools {
  test(c: ImapCredentials, signal: AbortSignal): Promise<{ imap: ImapCheck; smtp: ImapCheck }>;
  discovery: DiscoveryNet;
  net: MailNet | null;
}

export interface MailAdapters {
  get(provider: CrmMailboxProvider): MailProviderAdapter | null;
  /** EMAIL-SETUP E2: null while the transport is off or misconfigured. */
  imap: ImapTools | null;
  /** The fake server (transport fake only). */
  fake: FakeMailServer | null;
  /**
   * EMAIL-SETUP E1: rebuild the live adapters from the config's (effective) clients, after the
   * system owner changed a stored client. Nothing changes for `off` and `fake`.
   */
  reload(config: EmailConfig): void;
}

export function createMailAdapters(
  config: EmailConfig,
  fetchImpl: FetchLike = fetch,
  mailNet: MailNet = LIVE_MAIL_NET,
): MailAdapters {
  if (config.transport === "off" || config.problems.length > 0)
    return { get: () => null, imap: null, fake: null, reload: () => undefined };
  if (config.transport === "fake") {
    const server = new FakeMailServer();
    const gmail = new FakeMailAdapter("GMAIL", server);
    const ms = new FakeMailAdapter("MICROSOFT", server);
    const imap = new FakeImapAdapter(server);
    return {
      get: (p) => (p === "GMAIL" ? gmail : p === "MICROSOFT" ? ms : imap),
      imap: { test: (c) => imap.test(c), discovery: FAKE_DISCOVERY_NET, net: null },
      fake: server,
      reload: () => undefined,
    };
  }
  let gmail: MailProviderAdapter | null = null;
  let ms: MailProviderAdapter | null = null;
  // EMAIL-SETUP E2: IMAP needs no platform application (the owner's own server and password).
  const imap = new ImapAdapter(mailNet);
  const build = (c: EmailConfig) => {
    gmail = c.google ? new GmailAdapter(c.google, fetchImpl) : null;
    ms = c.microsoft ? new MicrosoftAdapter(c.microsoft, fetchImpl) : null;
  };
  build(config);
  return {
    get: (p) => (p === "GMAIL" ? gmail : p === "MICROSOFT" ? ms : imap),
    imap: {
      test: (c, signal) => imap.test(c, signal),
      discovery: mailNet === LIVE_MAIL_NET ? liveDiscoveryNet(mailNet) : OFFLINE_DISCOVERY_NET,
      net: mailNet,
    },
    fake: null,
    reload: build,
  };
}

/** Injection tokens (strings: the integration tests reach the fake server by name). */
export const EMAIL_CONFIG = "DP_EMAIL_CONFIG";
export const MAIL_ADAPTERS = "DP_MAIL_ADAPTERS";
