/**
 * EMAIL-SETUP E2: the IMAP mailbox in the fake transport (DP_EMAIL_TRANSPORT=fake: CI, fixtures).
 * No network. Synchronisation and sending are the shared FakeMailServer's (deliver, failNext,
 * sent, copyMode), keyed by the mailbox's address like the OAuth fakes; the settings check answers
 * from the settings themselves, so tests and fixtures drive every outcome:
 *
 *   password "wrong-password"         → IMAP and SMTP auth_failed
 *   IMAP host "unreachable.*"         → IMAP connection_refused
 *   IMAP host "slow.*"                → IMAP timeout
 *   IMAP / SMTP host "badcert.*"      → certificate_invalid
 *   SMTP host "nosmtp.*"              → SMTP connection_refused
 *   anything else                     → both ok
 *
 * Discovery uses the platform's list of known services and, for domains ending in
 * `.autoconfig.example.com`, an autoconfig file (no DNS, no HTTPS).
 */
import type { CrmMailboxProvider } from "@dream/contracts";
import { FakeMailAdapter, type FakeMailServer } from "../providers/fake.js";
import type {
  CallOptions,
  CurrentInput,
  CurrentPage,
  HistoryInput,
  HistoryPage,
  GrantedAccess,
  MailProviderAdapter,
  OutgoingMail,
  ReadPush,
  ReadPushOutcome,
  SentMail,
  TokenSet,
} from "../providers/types.js";
import { MailProviderError } from "../providers/types.js";
import { fromTokenSet, IMAP_TOKEN_MARKER, type ImapCredentials } from "./credentials.js";
import type { DiscoveryNet } from "./discovery.js";
import type { ImapCheck } from "./imap-adapter.js";

const creds = (accessToken: string): ImapCredentials => {
  try {
    return fromTokenSet({ accessToken, refreshToken: IMAP_TOKEN_MARKER, expiresAt: 0 });
  } catch {
    throw new MailProviderError("auth_failed");
  }
};

export class FakeImapAdapter implements MailProviderAdapter {
  readonly provider: CrmMailboxProvider = "IMAP";
  private readonly inner: FakeMailAdapter;
  /** Settings checks made (tests count them). */
  readonly tests: { address: string; imapHost: string; smtpHost: string }[] = [];

  constructor(private readonly server: FakeMailServer) {
    this.inner = new FakeMailAdapter("IMAP", server);
  }

  authorizeUrl(): string {
    throw new MailProviderError("not_configured");
  }
  async exchangeCode(): Promise<TokenSet & GrantedAccess> {
    throw new MailProviderError("not_configured");
  }
  async refresh(): Promise<TokenSet> {
    throw new MailProviderError("auth_failed");
  }
  async revoke(): Promise<boolean> {
    return false;
  }
  async account(accessToken: string): Promise<string> {
    return creds(accessToken).address;
  }

  private access(accessToken: string): string {
    const c = creds(accessToken);
    // A password changed at the service after connecting: the next run is refused.
    if (this.server.revoked.includes(`imap-password:${c.address}:${c.password}`)) {
      throw new MailProviderError("auth_failed");
    }
    return `fake-access:${c.address}`;
  }

  async test(c: ImapCredentials): Promise<{ imap: ImapCheck; smtp: ImapCheck }> {
    this.tests.push({ address: c.address, imapHost: c.imap.host, smtpHost: c.smtp.host });
    const fail = (code: ImapCheck["code"]): ImapCheck => ({ ok: false, code });
    const ok: ImapCheck = { ok: true, code: null };
    if (c.password === "wrong-password")
      return { imap: fail("auth_failed"), smtp: fail("auth_failed") };
    const imap = c.imap.host.startsWith("unreachable.")
      ? fail("connection_refused")
      : c.imap.host.startsWith("slow.")
        ? fail("timeout")
        : c.imap.host.startsWith("badcert.")
          ? fail("certificate_invalid")
          : ok;
    const smtp = c.smtp.host.startsWith("nosmtp.")
      ? fail("connection_refused")
      : c.smtp.host.startsWith("badcert.")
        ? fail("certificate_invalid")
        : ok;
    return { imap, smtp };
  }

  async current(
    accessToken: string,
    cursor: string | null,
    input: CurrentInput,
    opts?: CallOptions,
  ): Promise<CurrentPage> {
    return this.inner.current(this.access(accessToken), cursor, input, opts);
  }

  async history(
    accessToken: string,
    cursor: string,
    input: HistoryInput,
    opts?: CallOptions,
  ): Promise<HistoryPage> {
    return this.inner.history(this.access(accessToken), cursor, input, opts);
  }

  async send(
    accessToken: string,
    mail: OutgoingMail,
    opts: CallOptions & { prepared?: (internetMessageId: string) => Promise<void> },
  ): Promise<SentMail> {
    return this.inner.send(this.access(accessToken), mail, opts);
  }

  /** DP-392: IMAP needs no extra consent; a copy without a Message-ID cannot be found. */
  async setRead(
    accessToken: string,
    items: ReadPush[],
    opts: CallOptions,
  ): Promise<ReadPushOutcome[]> {
    const access = this.access(accessToken);
    const addressable = items.map((i) => i.internetMessageId !== null);
    const done = await this.inner.setRead(
      access,
      items.filter((_, n) => addressable[n]),
      opts,
    );
    let k = 0;
    return items.map((_, n) => (addressable[n] ? (done[k++] as ReadPushOutcome) : "unsupported"));
  }
}

/** Discovery in the fake transport: known services, plus one autoconfig test domain. */
export const FAKE_DISCOVERY_NET: DiscoveryNet = {
  fetchText: async (url) => {
    const m =
      /^https:\/\/autoconfig\.([a-z0-9.-]+\.autoconfig\.example\.com)\/mail\/config-v1\.1\.xml$/.exec(
        url,
      );
    if (!m) return null;
    return `<?xml version="1.0"?><clientConfig version="1.1"><emailProvider id="${m[1]}">
<incomingServer type="imap"><hostname>imap.${m[1]}</hostname><port>993</port><socketType>SSL</socketType><username>%EMAILADDRESS%</username></incomingServer>
<outgoingServer type="smtp"><hostname>smtp.${m[1]}</hostname><port>587</port><socketType>STARTTLS</socketType><username>%EMAILADDRESS%</username></outgoingServer>
</emailProvider></clientConfig>`;
  },
  srv: async () => [],
  mx: async () => [],
};
