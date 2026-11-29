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
}

export function createMailAdapters(
  config: EmailConfig,
  fetchImpl: FetchLike = fetch,
): MailAdapters {
  if (config.transport === "off" || config.problems.length > 0)
    return { get: () => null, fake: null };
  if (config.transport === "fake") {
    const server = new FakeMailServer();
    const gmail = new FakeMailAdapter("GMAIL", server);
    const ms = new FakeMailAdapter("MICROSOFT", server);
    return { get: (p) => (p === "GMAIL" ? gmail : ms), fake: server };
  }
  const gmail = config.google ? new GmailAdapter(config.google, fetchImpl) : null;
  const ms = config.microsoft ? new MicrosoftAdapter(config.microsoft, fetchImpl) : null;
  return { get: (p) => (p === "GMAIL" ? gmail : ms), fake: null };
}

/** Injection tokens (strings: the integration tests reach the fake server by name). */
export const EMAIL_CONFIG = "DP_EMAIL_CONFIG";
export const MAIL_ADAPTERS = "DP_MAIL_ADAPTERS";
