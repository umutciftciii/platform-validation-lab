/**
 * CRM-6: the in-process fake mail provider (DP_EMAIL_TRANSPORT=fake: CI, fixtures). No network.
 * The consent page is skipped: `authorizeUrl` points straight back at the callback with a code for
 * the next account of the provider (`nextAccount`, default `fake.<provider>.<n>@mailbox.test`).
 * Tests and fixtures drive it through `FakeMailServer` (`deliver`, `failNext`); the cursor is the
 * number of messages already returned. Codes containing "denied" fail with consent_denied.
 *
 * CRM R3: `send` records every accepted e-mail in `sent` and puts its copy in the mailbox (marked
 * sent) the way the provider does: under the same id (`copyMode` "same", Gmail), under a new id
 * with the same Message-ID ("new_id", Graph's Sent Items) or not at all ("none"). `failNext` with
 * a send code refuses the next send; `outcome_unknown` stores the copy and then loses the answer
 * (a timeout). `nextAccount(…, { send: false })` signs in with a read-only consent.
 */
import type { CrmMailboxProvider } from "@dream/contracts";
import {
  MailProviderError,
  type ChangePage,
  type GrantedAccess,
  type MailErrorCode,
  type MailProviderAdapter,
  type OutgoingMail,
  type ProviderErrorDetail,
  type ProviderMessage,
  type SentMail,
  type TokenSet,
} from "./types.js";

/** A failure the fake can be told to produce next (provider codes, or a lost send answer). */
export type FakeFailure = MailErrorCode | "outcome_unknown";
/** DP-366: what the provider would have said with it (HTTP status, reason code, Retry-After). */
export type FakeFailureDetail = ProviderErrorDetail & { status?: number };

export class FakeMailServer {
  private readonly accounts = new Map<string, { address: string; send: boolean }[]>();
  private readonly codes = new Map<string, { address: string; send: boolean }>();
  private readonly boxes = new Map<string, ProviderMessage[]>();
  private readonly failures = new Map<string, { code: FakeFailure; detail: FakeFailureDetail }[]>();
  /** CRM R3: every e-mail the fake accepted (tests read recipients, subject, reply, MIME-free). */
  readonly sent: (OutgoingMail & SentMail & { address: string })[] = [];
  /** CRM R3: how the sent copy appears in the mailbox for the sync (see the class comment). */
  copyMode: "same" | "new_id" | "none" = "same";
  private counter = 0;
  /** Grants revoked through `revoke` (refresh tokens). */
  readonly revoked: string[] = [];
  /** Every `changes` call: address and cursor (tests count runs). */
  readonly calls: { address: string; cursor: string | null }[] = [];

  /** The account the next consent of this provider signs in as. */
  nextAccount(provider: CrmMailboxProvider, address: string, grant: { send?: boolean } = {}): void {
    const list = this.accounts.get(provider) ?? [];
    list.push({ address: address.toLowerCase(), send: grant.send ?? true });
    this.accounts.set(provider, list);
  }

  issueCode(provider: CrmMailboxProvider): string {
    const queued = this.accounts.get(provider);
    const account = queued?.shift() ?? {
      address: `fake.${provider.toLowerCase()}.${++this.counter}@mailbox.test`,
      send: true,
    };
    const code = `fake-code-${provider.toLowerCase()}-${++this.counter}`;
    this.codes.set(code, account);
    return code;
  }

  accountOfCode(code: string): { address: string; send: boolean } | undefined {
    const account = this.codes.get(code);
    this.codes.delete(code);
    return account;
  }

  nextId(prefix: string): string {
    return `${prefix}-${++this.counter}`;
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

  /**
   * The next provider call for this mailbox fails with `code`. DP-366: `detail` adds what the
   * provider said (HTTP status, its reason code, Retry-After) as a real adapter reports it.
   */
  failNext(address: string, code: FakeFailure, detail: FakeFailureDetail = {}): void {
    const list = this.failures.get(address.toLowerCase()) ?? [];
    list.push({ code, detail });
    this.failures.set(address.toLowerCase(), list);
  }

  takeFailure(address: string): FakeFailure | undefined {
    return this.takeFailureDetail(address)?.code;
  }

  /** DP-366: the next failure with its detail (the sync's `changes` reports both). */
  takeFailureDetail(address: string): { code: FakeFailure; detail: FakeFailureDetail } | undefined {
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

  async exchangeCode(input: { code: string }): Promise<TokenSet & GrantedAccess> {
    if (input.code.includes("denied")) throw new MailProviderError("consent_denied");
    const account = this.server.accountOfCode(input.code);
    if (!account) throw new MailProviderError("invalid_grant", 400);
    return {
      accessToken: `fake-access:${account.address}`,
      refreshToken: `fake-refresh:${account.address}`,
      expiresAt: Date.now() + 3_600_000,
      canSend: account.send,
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
    const failure = this.server.takeFailureDetail(address);
    if (failure) {
      throw new MailProviderError(
        failure.code === "outcome_unknown" ? "timeout" : failure.code,
        failure.detail.status ?? null,
        failure.detail,
      );
    }
    const from = cursor === null ? 0 : Number(cursor);
    if (!Number.isInteger(from) || from < 0) throw new MailProviderError("cursor_expired");
    const all = this.server.messages(address);
    const page = all.slice(from, from + input.pageSize);
    const next = from + page.length;
    return { messages: page, cursor: String(next), more: next < all.length };
  }

  async send(
    accessToken: string,
    mail: OutgoingMail,
    opts: { prepared?: (internetMessageId: string) => Promise<void> },
  ): Promise<SentMail> {
    const address = addressOfToken(accessToken);
    // The Message-ID is fixed before the send (as Graph drafts do).
    if (opts.prepared) await opts.prepared(mail.messageId.toLowerCase());
    const failure = this.server.takeFailure(address);
    if (failure && failure !== "outcome_unknown") {
      throw new MailProviderError(
        failure,
        failure === "message_rejected" ? 400 : failure === "scope_missing" ? 403 : null,
      );
    }
    const result: SentMail = {
      providerMessageId: this.server.nextId("fake-sent"),
      providerThreadId: mail.reply?.providerThreadId ?? this.server.nextId("fake-thread"),
      internetMessageId: mail.messageId.toLowerCase(),
    };
    this.server.sent.push({ ...mail, ...result, address });
    if (this.server.copyMode !== "none") {
      this.server.deliver(address, {
        providerMessageId:
          this.server.copyMode === "same"
            ? result.providerMessageId
            : this.server.nextId("fake-copy"),
        providerThreadId: result.providerThreadId,
        internetMessageId: result.internetMessageId,
        subject: mail.subject,
        from: { address, name: null },
        to: mail.to,
        cc: mail.cc,
        sentAt: new Date(),
        sent: true,
        bodyText: mail.bodyText,
        bodyHtml: null,
        attachments: [],
      });
    }
    // Sent, but the answer is lost on the way back.
    if (failure === "outcome_unknown") throw new MailProviderError("timeout");
    return result;
  }

  async revoke(token: string): Promise<boolean> {
    this.server.revoked.push(token);
    return true;
  }
}
