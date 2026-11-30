/**
 * CRM-6: the in-process fake mail provider (DP_EMAIL_TRANSPORT=fake: CI, fixtures). No network.
 * The consent page is skipped: `authorizeUrl` points straight back at the callback with a code for
 * the next account of the provider (`nextAccount`, default `fake.<provider>.<n>@mailbox.test`).
 * Tests and fixtures drive it through `FakeMailServer` (`deliver`, `failNext`). Codes containing
 * "denied" fail with consent_denied.
 *
 * EMAIL-SETUP E3: two streams like the real adapters. The current stream's cursor ("c:<n>") is the
 * number of the mailbox's messages it has seen; fixing the position (null cursor) takes every
 * message delivered so far as history: the history stream reads them oldest first (by delivery
 * order), skipping ids the mailbox holds and — only with `honourPeriod` on — those sent before the
 * period (tests deliver fixed dates, so by default every earlier message counts).
 * A plain number (the cursor before E3) is carried over the same way. The IMAP fake reports the
 * scan's total (IMAP knows it); Gmail and Microsoft fakes do not. `failNext` with
 * `afterMessages` lets that many messages be read first and then refuses (a cut page).
 *
 * CRM R3: `send` records every accepted e-mail in `sent` and puts its copy in the mailbox (marked
 * sent) the way the provider does: under the same id (`copyMode` "same", Gmail), under a new id
 * with the same Message-ID ("new_id", Graph's Sent Items) or not at all ("none"). `failNext` with
 * a send code refuses the next send; `outcome_unknown` stores the copy and then loses the answer
 * (a timeout). `nextAccount(…, { send: false })` signs in with a read-only consent.
 *
 * DP-392: read state. A delivered message carries `seen` (absent: the provider does not say).
 * A consent asked with `readSync` grants changing it unless `nextAccount(…, { read: false })`.
 * `setSeenAtProvider` is the owner reading (or marking unread) in the provider's own app: the next
 * current page reports it in `reads`. `setRead` (the CRM's change) records every write in
 * `readWrites` and reports it back the same way (an echo the store must ignore); `failNext` with
 * `{ stream: "read" }` fails the next `setRead` (permission_denied: per item; others: the call).
 */
import type { CrmMailboxProvider } from "@dream/contracts";
import {
  MailProviderError,
  type AuthorizeInput,
  type CallOptions,
  type CurrentInput,
  type CurrentPage,
  type GrantedAccess,
  type HistoryInput,
  type HistoryPage,
  type MailErrorCode,
  type MailProviderAdapter,
  type OutgoingMail,
  type ProviderErrorDetail,
  type ProviderMessage,
  type ReadPush,
  type ReadPushOutcome,
  type SentMail,
  type TokenSet,
} from "./types.js";

/** A failure the fake can be told to produce next (provider codes, or a lost send answer). */
export type FakeFailure = MailErrorCode | "outcome_unknown";
/** DP-366: what the provider would have said with it (HTTP status, reason code, Retry-After). */
export type FakeFailureDetail = ProviderErrorDetail & {
  status?: number;
  /** EMAIL-SETUP E3: read this many messages of the page first, then refuse (a cut page). */
  afterMessages?: number;
  /**
   * EMAIL-SETUP E3: only that stream's next call fails (default: the next call of either).
   * DP-392: "read" — only the next `setRead` (never taken by another call).
   */
  stream?: "current" | "history" | "read";
};

export class FakeMailServer {
  private readonly accounts = new Map<string, FakeAccount[]>();
  private readonly codes = new Map<string, FakeAccount>();
  /** DP-392: read-state changes at the provider, reported by the next current page. */
  private readonly readChanges = new Map<string, { providerMessageId: string; seen: boolean }[]>();
  /** DP-392: every read state the CRM set at the provider (tests count the writes). */
  readonly readWrites: { address: string; providerMessageId: string; seen: boolean }[] = [];
  private readonly boxes = new Map<string, ProviderMessage[]>();
  private readonly failures = new Map<string, { code: FakeFailure; detail: FakeFailureDetail }[]>();
  /** CRM R3: every e-mail the fake accepted (tests read recipients, subject, reply, MIME-free). */
  readonly sent: (OutgoingMail & SentMail & { address: string })[] = [];
  /** EMAIL-SETUP E3: skip history messages sent before the chosen period (off by default). */
  honourPeriod = false;
  /** CRM R3: how the sent copy appears in the mailbox for the sync (see the class comment). */
  copyMode: "same" | "new_id" | "none" = "same";
  private counter = 0;
  /** Grants revoked through `revoke` (refresh tokens). */
  readonly revoked: string[] = [];
  /** Every sync call: address, stream and cursor (tests count runs). */
  readonly calls: { address: string; stream: "current" | "history"; cursor: string | null }[] = [];

  /** The account the next consent of this provider signs in as. */
  nextAccount(
    provider: CrmMailboxProvider,
    address: string,
    grant: { send?: boolean; read?: boolean } = {},
  ): void {
    const list = this.accounts.get(provider) ?? [];
    list.push({
      address: address.toLowerCase(),
      send: grant.send ?? true,
      read: grant.read ?? true,
    });
    this.accounts.set(provider, list);
  }

  issueCode(provider: CrmMailboxProvider): string {
    const queued = this.accounts.get(provider);
    const account = queued?.shift() ?? {
      address: `fake.${provider.toLowerCase()}.${++this.counter}@mailbox.test`,
      send: true,
      read: true,
    };
    const code = `fake-code-${provider.toLowerCase()}-${++this.counter}`;
    this.codes.set(code, account);
    return code;
  }

  accountOfCode(code: string): FakeAccount | undefined {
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

  /**
   * DP-366: the next failure with its detail. EMAIL-SETUP E3: `stream` takes the first failure
   * meant for that stream (or for any).
   */
  takeFailureDetail(
    address: string,
    stream?: "current" | "history" | "read",
  ): { code: FakeFailure; detail: FakeFailureDetail } | undefined {
    const list = this.failures.get(address);
    if (!list) return undefined;
    // DP-392: a "read" failure is taken by `setRead` only, and `setRead` takes no other.
    const i = list.findIndex((f) =>
      stream === "read" || f.detail.stream === "read"
        ? f.detail.stream === stream
        : !f.detail.stream || !stream || f.detail.stream === stream,
    );
    return i < 0 ? undefined : list.splice(i, 1)[0];
  }

  messages(address: string): readonly ProviderMessage[] {
    return this.boxes.get(address) ?? [];
  }

  /** DP-392: the read state at the provider changes (the owner used the provider's own app). */
  setSeenAtProvider(address: string, providerMessageId: string, seen: boolean): void {
    const key = address.toLowerCase();
    const m = this.boxes.get(key)?.find((x) => x.providerMessageId === providerMessageId);
    if (!m) throw new Error(`fake: no message ${providerMessageId} in ${key}`);
    m.seen = seen;
    const list = this.readChanges.get(key) ?? [];
    list.push({ providerMessageId, seen });
    this.readChanges.set(key, list);
  }

  /** DP-392: the read state at the provider (undefined: not told). */
  seenAtProvider(address: string, providerMessageId: string): boolean | undefined {
    return this.boxes
      .get(address.toLowerCase())
      ?.find((x) => x.providerMessageId === providerMessageId)?.seen;
  }

  /** DP-392: the changes since the last current page (the page reports them). */
  takeReadChanges(address: string): { providerMessageId: string; seen: boolean }[] {
    const list = this.readChanges.get(address) ?? [];
    this.readChanges.delete(address);
    return list;
  }
}

interface FakeAccount {
  address: string;
  send: boolean;
  /** DP-392: a consent asked with readSync grants changing the read state. */
  read: boolean;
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

  authorizeUrl(input: AuthorizeInput): string {
    const q = new URLSearchParams({
      state: input.state,
      code: this.server.issueCode(this.provider),
    });
    return `${input.redirectUri}?${q.toString()}`;
  }

  async exchangeCode(input: {
    code: string;
    readSync?: boolean;
  }): Promise<TokenSet & GrantedAccess> {
    if (input.code.includes("denied")) throw new MailProviderError("consent_denied");
    const account = this.server.accountOfCode(input.code);
    if (!account) throw new MailProviderError("invalid_grant", 400);
    return {
      accessToken: `fake-access:${account.address}`,
      refreshToken: `fake-refresh:${account.address}`,
      expiresAt: Date.now() + 3_600_000,
      canSend: account.send,
      canMarkRead: input.readSync === true && account.read,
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

  private failure(
    address: string,
    stream: "current" | "history",
  ): { code: FakeFailure; detail: FakeFailureDetail } | undefined {
    const failure = this.server.takeFailureDetail(address, stream);
    if (failure && failure.detail.afterMessages === undefined) {
      throw new MailProviderError(
        failure.code === "outcome_unknown" ? "timeout" : failure.code,
        failure.detail.status ?? null,
        failure.detail,
      );
    }
    return failure;
  }

  /** Reads `ids` in order (known ones skipped); a cut-page failure refuses after its count. */
  private async read(
    all: readonly ProviderMessage[],
    indexes: number[],
    input: { lookups: CurrentInput["lookups"] },
    cut: { code: FakeFailure; detail: FakeFailureDetail } | undefined,
    position: string,
    opts?: CallOptions,
  ): Promise<ProviderMessage[]> {
    const ids = indexes.map((i) => all[i]!.providerMessageId);
    const known = ids.length ? await input.lookups.known(ids) : new Set<string>();
    const out: ProviderMessage[] = [];
    for (const i of indexes) {
      const m = all[i]!;
      if (known.has(m.providerMessageId)) continue;
      if (cut && out.length >= (cut.detail.afterMessages ?? 0)) {
        const error = new MailProviderError(
          cut.code === "outcome_unknown" ? "timeout" : cut.code,
          cut.detail.status ?? null,
          cut.detail,
        );
        error.partial = {
          messages: out,
          cursor: position,
          more: true,
          progress: { processed: 0, reachedAt: null, total: null },
        };
        throw error;
      }
      if (opts?.meter) opts.meter.fullReads++;
      out.push(m);
    }
    return out;
  }

  async current(
    accessToken: string,
    cursor: string | null,
    input: CurrentInput,
    opts?: CallOptions,
  ): Promise<CurrentPage> {
    const address = addressOfToken(accessToken);
    this.server.calls.push({ address, stream: "current", cursor });
    if (opts?.meter) opts.meter.requests++;
    const cut = this.failure(address, "current");
    const all = this.server.messages(address);
    const m = cursor === null ? null : /^c:(\d+)$/.exec(cursor);
    if (cursor !== null && !m) {
      // Before E3: the number of messages returned; the rest is history.
      const seen = Number(cursor);
      if (!Number.isInteger(seen) || seen < 0) throw new MailProviderError("cursor_expired");
      return this.fix(all, seen, input);
    }
    if (m === null) return this.fix(all, 0, input);
    const from = Number(m[1]);
    if (from > all.length) throw new MailProviderError("cursor_expired");
    const indexes: number[] = [];
    for (let i = from; i < all.length && indexes.length < input.pageSize; i++) indexes.push(i);
    const messages = await this.read(all, indexes, input, cut, cursor as string, opts);
    const next = from + indexes.length;
    const reads = this.server.takeReadChanges(address);
    return {
      messages,
      cursor: `c:${next}`,
      more: next < all.length,
      ...(reads.length ? { reads } : {}),
    };
  }

  private fix(all: readonly ProviderMessage[], seen: number, input: CurrentInput): CurrentPage {
    const until = new Date();
    const from = input.historyFrom;
    const inPeriod = all
      .slice(seen)
      .filter((x) => !this.server.honourPeriod || x.sentAt >= from).length;
    const scan = { v: 2, k: "fake", lo: seen, hi: all.length - 1, from: from.getTime() };
    return {
      messages: [],
      cursor: `c:${all.length}`,
      more: false,
      history: {
        cursor: all.length > seen ? JSON.stringify(scan) : null,
        from,
        until,
        total: this.provider === "IMAP" ? inPeriod : null,
      },
    };
  }

  async history(
    accessToken: string,
    cursor: string,
    input: HistoryInput,
    opts?: CallOptions,
  ): Promise<HistoryPage> {
    const address = addressOfToken(accessToken);
    this.server.calls.push({ address, stream: "history", cursor });
    if (opts?.meter) opts.meter.requests++;
    const cut = this.failure(address, "history");
    let scan: { lo: number; hi: number; from: number };
    try {
      scan = JSON.parse(cursor) as typeof scan;
      if (![scan.lo, scan.hi, scan.from].every(Number.isSafeInteger)) throw new Error("cursor");
    } catch {
      throw new MailProviderError("cursor_expired");
    }
    const all = this.server.messages(address);
    const examined: number[] = [];
    for (
      let i = scan.lo;
      i <= Math.min(scan.hi, all.length - 1) && examined.length < input.pageSize;
      i++
    ) {
      examined.push(i);
    }
    const wanted = examined.filter(
      (i) => !this.server.honourPeriod || all[i]!.sentAt.getTime() >= scan.from,
    );
    const messages = await this.read(all, wanted, input, cut, cursor, opts);
    let reachedAt: Date | null = null;
    for (const i of wanted) {
      const at = all[i]!.sentAt;
      if (!reachedAt || at > reachedAt) reachedAt = at;
    }
    const lo = examined.length ? examined[examined.length - 1]! + 1 : scan.hi + 1;
    const more = lo <= scan.hi;
    return {
      messages,
      cursor: JSON.stringify({ v: 2, k: "fake", lo, hi: scan.hi, from: scan.from }),
      more,
      progress: { processed: wanted.length, reachedAt, total: null },
    };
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

  async setRead(
    accessToken: string,
    items: ReadPush[],
    opts?: CallOptions,
  ): Promise<ReadPushOutcome[]> {
    const address = addressOfToken(accessToken);
    if (opts?.meter) opts.meter.requests += items.length;
    const failure = this.server.takeFailureDetail(address, "read");
    if (failure && failure.code !== "permission_denied") {
      throw new MailProviderError(
        failure.code === "outcome_unknown" ? "timeout" : failure.code,
        failure.detail.status ?? null,
        failure.detail,
      );
    }
    return items.map((item) => {
      if (failure) return "permission_denied";
      if (this.server.seenAtProvider(address, item.providerMessageId) === undefined) {
        const held = this.server
          .messages(address)
          .some((m) => m.providerMessageId === item.providerMessageId);
        if (!held) return "gone";
      }
      this.server.readWrites.push({
        address,
        providerMessageId: item.providerMessageId,
        seen: item.seen,
      });
      // The provider reports its own change back (the store must not apply it twice).
      this.server.setSeenAtProvider(address, item.providerMessageId, item.seen);
      return "done";
    });
  }
}
