/**
 * CRM-6: the adapters of the configured transport. `off`: none; `fake`: both providers backed by
 * one in-process FakeMailServer; `live`: the real adapter of each configured OAuth application
 * (a provider without one is absent: "not configured").
 */
import type { CrmMailboxProvider } from "@dream/contracts";
import type { EmailConfig } from "../config.js";
import { FakeMailAdapter, FakeMailServer } from "./fake.js";
import { GmailAdapter } from "./gmail.js";
import { MicrosoftAdapter } from "./microsoft.js";
import type { FetchLike, MailProviderAdapter } from "./types.js";

export interface MailAdapters {
  get(provider: CrmMailboxProvider): MailProviderAdapter | null;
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
): MailAdapters {
  if (config.transport === "off" || config.problems.length > 0)
    return { get: () => null, fake: null, reload: () => undefined };
  if (config.transport === "fake") {
    const server = new FakeMailServer();
    const gmail = new FakeMailAdapter("GMAIL", server);
    const ms = new FakeMailAdapter("MICROSOFT", server);
    return { get: (p) => (p === "GMAIL" ? gmail : ms), fake: server, reload: () => undefined };
  }
  let gmail: MailProviderAdapter | null = null;
  let ms: MailProviderAdapter | null = null;
  const build = (c: EmailConfig) => {
    gmail = c.google ? new GmailAdapter(c.google, fetchImpl) : null;
    ms = c.microsoft ? new MicrosoftAdapter(c.microsoft, fetchImpl) : null;
  };
  build(config);
  return { get: (p) => (p === "GMAIL" ? gmail : ms), fake: null, reload: build };
}

/** Injection tokens (strings: the integration tests reach the fake server by name). */
export const EMAIL_CONFIG = "DP_EMAIL_CONFIG";
export const MAIL_ADAPTERS = "DP_MAIL_ADAPTERS";
