/**
 * CRM-6: the in-process fake mail provider (DP_EMAIL_TRANSPORT=fake: CI, fixtures). No network.
 * The consent page is skipped: `authorizeUrl` points straight back at the callback with a code for
 * the next account of the provider (`nextAccount`, default `fake.<provider>.<n>@mailbox.test`).
 * Tests and fixtures drive it through `FakeMailServer` (`deliver`, `failNext`); the cursor is the
 * number of messages already returned. Codes containing "denied" fail with consent_denied.
 */
import type { CrmMailboxProvider } from "@dream/contracts";
import {
  MailProviderError,
  type ChangePage,
  type MailErrorCode,
  type MailProviderAdapter,
  type ProviderMessage,
  type TokenSet,
} from "./types.js";

export class FakeMailServer {
  private readonly accounts = new Map<string, string[]>();
  private readonly codes = new Map<string, string>();
  private readonly boxes = new Map<string, ProviderMessage[]>();
  private readonly failures = new Map<string, MailErrorCode[]>();
  private counter = 0;
  /** Grants revoked through `revoke` (refresh tokens). */
  readonly revoked: string[] = [];
  /** Every `changes` call: address and cursor (tests count runs). */
  readonly calls: { address: string; cursor: string | null }[] = [];

  /** The account the next consent of this provider signs in as. */
  nextAccount(provider: CrmMailboxProvider, address: string): void {
    const list = this.accounts.get(provider) ?? [];
    list.push(address.toLowerCase());
    this.accounts.set(provider, list);
  }

  issueCode(provider: CrmMailboxProvider): string {
    const queued = this.accounts.get(provider);
    const address =
      queued?.shift() ?? `fake.${provider.toLowerCase()}.${++this.counter}@mailbox.test`;
    const code = `fake-code-${provider.toLowerCase()}-${++this.counter}`;
    this.codes.set(code, address);
    return code;
  }

  addressOfCode(code: string): string | undefined {
    const address = this.codes.get(code);
    this.codes.delete(code);
    return address;
  }

  /** A message arrives in (or is sent from) the mailbox. */
  deliver(
    address: string,
    message: Omit<ProviderMessage, "providerMessageId"> & { providerMessageId?: string },
  ): string {
    const box = this.boxes.get(address.toLowerCase()) ?? [];
    const id = message.providerMessageId ?? `fake-msg-${++this.counter}`;
    box.push({ ...message, providerMessageId: id });
    this.boxes.set(address.toLowerCase(), box);
    return id;
  }

  /** The next provider call for this mailbox fails with `code`. */
  failNext(address: string, code: MailErrorCode): void {
    const list = this.failures.get(address.toLowerCase()) ?? [];
    list.push(code);
    this.failures.set(address.toLowerCase(), list);
  }

  takeFailure(address: string): MailErrorCode | undefined {
    return this.failures.get(address)?.shift();
  }

  messages(address: string): readonly ProviderMessage[] {
    return this.boxes.get(address) ?? [];
  }
}

const addressOfToken = (token: string): string => {
  const m = /^fake-(?:access|refresh):(.+)$/.exec(token);
  if (!m?.[1]) throw new MailProviderError("token_revoked", 401);
  return m[1];
};

export class FakeMailAdapter implements MailProviderAdapter {
  constructor(
    readonly provider: CrmMailboxProvider,
    private readonly server: FakeMailServer,
  ) {}

  authorizeUrl(input: { state: string; codeChallenge: string; redirectUri: string }): string {
    const q = new URLSearchParams({
      state: input.state,
      code: this.server.issueCode(this.provider),
    });
    return `${input.redirectUri}?${q.toString()}`;
  }

  async exchangeCode(input: { code: string }): Promise<TokenSet> {
    if (input.code.includes("denied")) throw new MailProviderError("consent_denied");
    const address = this.server.addressOfCode(input.code);
    if (!address) throw new MailProviderError("invalid_grant", 400);
    return {
      accessToken: `fake-access:${address}`,
      refreshToken: `fake-refresh:${address}`,
      expiresAt: Date.now() + 3_600_000,
    };
  }

  async refresh(refreshToken: string): Promise<TokenSet> {
    const address = addressOfToken(refreshToken);
    if (this.server.revoked.includes(refreshToken))
      throw new MailProviderError("invalid_grant", 400);
    return {
      accessToken: `fake-access:${address}`,
      refreshToken,
      expiresAt: Date.now() + 3_600_000,
    };
  }

  async account(accessToken: string): Promise<string> {
    return addressOfToken(accessToken);
  }

  async changes(
    accessToken: string,
    cursor: string | null,
    input: { pageSize: number },
  ): Promise<ChangePage> {
    const address = addressOfToken(accessToken);
    this.server.calls.push({ address, cursor });
    const failure = this.server.takeFailure(address);
    if (failure) throw new MailProviderError(failure);
    const from = cursor === null ? 0 : Number(cursor);
    if (!Number.isInteger(from) || from < 0) throw new MailProviderError("cursor_expired");
    const all = this.server.messages(address);
    const page = all.slice(from, from + input.pageSize);
    const next = from + page.length;
    return { messages: page, cursor: String(next), more: next < all.length };
  }

  async revoke(token: string): Promise<boolean> {
    this.server.revoked.push(token);
    return true;
  }
}
