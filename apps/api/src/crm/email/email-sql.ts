/**
 * CRM-6 (ADR-032 D15): the calls of the e-mail integration's SECURITY DEFINER functions
 * (migration crm_6) — the only write path to mailboxes, consents, messages and where they were
 * found. Tagged templates only (every value a bind parameter); no table query. The staff-session
 * ones run in a transaction whose database context is the admin session (`inStaffContext`), the
 * worker ones outside any request.
 */
import type { CrmMailboxProvider } from "@dream/contracts";
import type { Db } from "../../iam/db.js";
import type { StoreMessage } from "./normalize.js";
import type { ProbeItem, ReadPush, ReadState } from "./providers/types.js";

export async function sqlOauthStart(
  tx: Db,
  input: {
    id: string;
    stateHash: string;
    siteId: string;
    provider: CrmMailboxProvider;
    verifier: string;
  },
): Promise<boolean> {
  const rows = await tx.$queryRaw<{ ok: boolean | null }[]>`
    SELECT email_oauth_start(${input.id}::uuid, ${input.stateHash}, ${input.siteId}::uuid,
      ${input.provider}::"CrmMailboxProvider", ${input.verifier}) AS "ok"`;
  return rows[0]?.ok === true;
}

export async function sqlOauthTake(
  tx: Db,
  stateHash: string,
): Promise<{
  stateId: string;
  siteId: string;
  provider: CrmMailboxProvider;
  verifier: string;
} | null> {
  const rows = await tx.$queryRaw<
    { state_id: string; site_id: string; provider: CrmMailboxProvider; verifier: string }[]
  >`SELECT state_id, site_id, provider::text AS provider, verifier FROM email_oauth_take(${stateHash})`;
  const r = rows[0];
  return r
    ? { stateId: r.state_id, siteId: r.site_id, provider: r.provider, verifier: r.verifier }
    : null;
}

export async function sqlMailboxConnect(
  tx: Db,
  input: { stateId: string; newId: string; address: string; ciphertext: string },
): Promise<{
  mailboxId: string | null;
  outcome: "connected" | "reconnected" | "taken" | "refused";
}> {
  const rows = await tx.$queryRaw<{ mailbox_id: string | null; outcome: string }[]>`
    SELECT mailbox_id, outcome FROM email_mailbox_connect(${input.stateId}::uuid,
      ${input.newId}::uuid, ${input.address}, ${input.ciphertext})`;
  const r = rows[0];
  const outcome = r?.outcome;
  return {
    mailboxId: r?.mailbox_id ?? null,
    outcome:
      outcome === "connected" || outcome === "reconnected" || outcome === "taken"
        ? outcome
        : "refused",
  };
}

/**
 * EMAIL-SETUP E2: connects, reconnects or updates an IMAP mailbox (staff session; migration
 * 20270104090100_email_setup_e2_imap_smtp). `mailboxId`: change one's own IMAP mailbox.
 */
export async function sqlMailboxConnectImap(
  tx: Db,
  input: {
    siteId: string;
    newId: string;
    address: string;
    ciphertext: string;
    settings: Record<string, unknown>;
    mailboxId: string | null;
  },
): Promise<{
  mailboxId: string | null;
  outcome: "connected" | "reconnected" | "updated" | "taken" | "refused";
}> {
  const rows = await tx.$queryRaw<{ mailbox_id: string | null; outcome: string }[]>`
    SELECT mailbox_id, outcome FROM email_mailbox_connect_imap(${input.siteId}::uuid,
      ${input.newId}::uuid, ${input.address}, ${input.ciphertext},
      ${JSON.stringify(input.settings)}::jsonb, ${input.mailboxId}::uuid)`;
  const r = rows[0];
  const outcome = r?.outcome;
  return {
    mailboxId: r?.mailbox_id ?? null,
    outcome:
      outcome === "connected" ||
      outcome === "reconnected" ||
      outcome === "updated" ||
      outcome === "taken"
        ? outcome
        : "refused",
  };
}

/**
 * EMAIL-SETUP E2: one's own IMAP mailbox's site, address and sealed credentials, to check changed
 * settings with the stored password (never returned to the console).
 */
export async function sqlMailboxCredentials(
  tx: Db,
  mailboxId: string,
): Promise<{ siteId: string; address: string; ciphertext: string } | null> {
  const rows = await tx.$queryRaw<
    { site_id: string; address: string; token_ciphertext: string | null }[]
  >`SELECT site_id, address, token_ciphertext FROM email_mailbox_credentials(${mailboxId}::uuid)`;
  const r = rows[0];
  return r?.token_ciphertext
    ? { siteId: r.site_id, address: r.address, ciphertext: r.token_ciphertext }
    : null;
}

export async function sqlMailboxDisconnect(
  tx: Db,
  mailboxId: string,
): Promise<{
  siteId: string;
  provider: CrmMailboxProvider;
  address: string;
  ownerUserId: string;
  ciphertext: string | null;
} | null> {
  const rows = await tx.$queryRaw<
    {
      site_id: string;
      provider: CrmMailboxProvider;
      address: string;
      owner_user_id: string;
      token_ciphertext: string | null;
    }[]
  >`SELECT site_id, provider::text AS provider, address, owner_user_id, token_ciphertext
    FROM email_mailbox_disconnect(${mailboxId}::uuid)`;
  const r = rows[0];
  return r
    ? {
        siteId: r.site_id,
        provider: r.provider,
        address: r.address,
        ownerUserId: r.owner_user_id,
        ciphertext: r.token_ciphertext,
      }
    : null;
}

/**
 * ADR-032 D27: the mailbox's scope (email_admin:manage on its site, checked again by the
 * database). `refused`: no session, unknown mailbox or no right; `stale`: the version moved.
 */
export async function sqlMailboxSetScope(
  tx: Db,
  mailboxId: string,
  scope: "PERSONAL" | "SHARED",
  version: number,
): Promise<{ outcome: "changed" | "unchanged" | "stale" | "refused"; oldScope: string | null }> {
  const rows = await tx.$queryRaw<{ outcome: string; old_scope: string | null }[]>`
    SELECT outcome, old_scope FROM email_mailbox_set_scope(${mailboxId}::uuid,
      ${scope}::"CrmMailboxScope", ${version}::integer)`;
  const r = rows[0];
  const outcome = (["changed", "unchanged", "stale", "refused"] as const).find(
    (o) => o === r?.outcome,
  );
  return { outcome: outcome ?? "refused", oldScope: r?.old_scope ?? null };
}

/** EMAIL-SETUP E3 (ADR-032 D23): one claimed stream run of a mailbox. */
export interface ClaimedMailbox {
  mailboxId: string;
  siteId: string;
  provider: CrmMailboxProvider;
  address: string;
  ownerUserId: string;
  ciphertext: string | null;
  stream: "current" | "history";
  cursor: string | null;
  historyCursor: string | null;
  historyState: "NONE" | "RUNNING" | "DONE";
  /** 7, 30 or 90; null: the deployment's DP_EMAIL_INITIAL_DAYS (mailboxes before E3). */
  historyWindowDays: number | null;
  /** The provider forgot the current position: the next history scan covers the gap from here. */
  historyGapSince: Date | null;
  quotaStrikes: number;
  lease: string;
}

export async function sqlSyncClaim(tx: Db, leaseSeconds: number): Promise<ClaimedMailbox | null> {
  const rows = await tx.$queryRaw<
    {
      mailbox_id: string;
      site_id: string;
      provider: CrmMailboxProvider;
      address: string;
      owner_user_id: string;
      token_ciphertext: string | null;
      stream: string;
      sync_cursor: string | null;
      history_cursor: string | null;
      history_state: string;
      history_window_days: number | null;
      history_gap_since: Date | null;
      quota_strikes: number;
      lease_token: string;
    }[]
  >`SELECT mailbox_id, site_id, provider::text AS provider, address, owner_user_id,
           token_ciphertext, stream, sync_cursor, history_cursor, history_state,
           history_window_days, history_gap_since, quota_strikes, lease_token
    FROM email_sync_claim_stream(${leaseSeconds}::int)`;
  const r = rows[0];
  return r
    ? {
        mailboxId: r.mailbox_id,
        siteId: r.site_id,
        provider: r.provider,
        address: r.address,
        ownerUserId: r.owner_user_id,
        ciphertext: r.token_ciphertext,
        stream: r.stream === "history" ? "history" : "current",
        cursor: r.sync_cursor,
        historyCursor: r.history_cursor,
        historyState:
          r.history_state === "RUNNING" || r.history_state === "DONE" ? r.history_state : "NONE",
        historyWindowDays: r.history_window_days,
        historyGapSince: r.history_gap_since,
        quotaStrikes: r.quota_strikes,
        lease: r.lease_token,
      }
    : null;
}

export async function sqlSyncTokens(tx: Db, mailboxId: string, lease: string, ciphertext: string) {
  const rows = await tx.$queryRaw<{ ok: boolean | null }[]>`
    SELECT email_sync_tokens(${mailboxId}::uuid, ${lease}::uuid, ${ciphertext}) AS "ok"`;
  return rows[0]?.ok === true;
}

/** EMAIL-SETUP E3: ends a stream run that stored nothing (a quota wait or a failure). */
export async function sqlSyncFail(
  tx: Db,
  input: {
    mailboxId: string;
    lease: string;
    stream: "current" | "history";
    code: string;
    reauth: boolean;
    retrySeconds: number;
    quota: boolean;
    reason: string | null;
  },
): Promise<boolean> {
  const rows = await tx.$queryRaw<{ ok: boolean | null }[]>`
    SELECT email_sync_fail_stream(${input.mailboxId}::uuid, ${input.lease}::uuid, ${input.stream},
      ${input.code}, ${input.reauth}, ${input.retrySeconds}::int, ${input.quota},
      ${input.reason}) AS "ok"`;
  return rows[0]?.ok === true;
}

export interface StoreResult {
  outcome: "stored" | "module_off" | "lease_lost";
  received?: number;
  stored?: number;
  duplicates?: number;
  skipped?: number;
  linked?: number;
  suggested?: number;
  /** EMAIL-SETUP E1: received e-mails kept without a link (no record matched). */
  unlinked?: number;
  /** DP-392: copies whose read state the page changed. */
  reads?: number;
}

/** EMAIL-SETUP E3: the stream's state stored with a page (email_sync_store_stream). */
export interface StreamState {
  cursor: string | null;
  more: boolean;
  nextSeconds: number;
  processed?: number;
  reachedAt?: string | null;
  total?: number | null;
  /** A history scan this current page starts (`historyFrom` present: hand over). */
  historyCursor?: string | null;
  historyFrom?: string;
  historyUntil?: string;
  paceSeconds?: number;
  quotaWaitSeconds?: number;
  quotaReason?: string | null;
  restart?: boolean;
}

export async function sqlSyncStore(
  tx: Db,
  input: {
    mailboxId: string;
    lease: string;
    stream: "current" | "history";
    messages: readonly StoreMessage[];
    state: StreamState;
    /** DP-392: read states the page told (one per copy). */
    reads?: readonly ReadState[];
  },
): Promise<StoreResult> {
  // DP-404 (ADR-034): tells the database which stream stores this page, for this transaction
  // only — a new inbound copy of the current stream notifies the mailbox's owner, the history
  // scan never does. Must run in the same transaction as the store below.
  await tx.$queryRaw`SELECT notification_email_stream(${input.stream})::text AS "ok"`;
  const rows = await tx.$queryRaw<{ r: StoreResult | null }[]>`
    SELECT email_sync_store_read(${input.mailboxId}::uuid, ${input.lease}::uuid, ${input.stream},
      ${JSON.stringify(input.messages)}::jsonb, ${JSON.stringify(input.state)}::jsonb,
      ${JSON.stringify(input.reads ?? [])}::jsonb) AS "r"`;
  return rows[0]?.r ?? { outcome: "lease_lost" };
}

/** EMAIL-SETUP E3: which of these provider ids the claimed mailbox already holds. */
export async function sqlSyncKnown(
  tx: Db,
  input: { mailboxId: string; lease: string; ids: string[] },
): Promise<Set<string>> {
  const rows = await tx.$queryRaw<{ ids: string[] | null }[]>`
    SELECT email_sync_known(${input.mailboxId}::uuid, ${input.lease}::uuid, ${input.ids}::text[]) AS "ids"`;
  return new Set(rows[0]?.ids ?? []);
}

/** EMAIL-SETUP E3: which of these messages (headers only) the store could keep. */
export async function sqlSyncProbe(
  tx: Db,
  input: { mailboxId: string; lease: string; items: readonly ProbeItem[] },
): Promise<Set<string>> {
  const rows = await tx.$queryRaw<{ ids: string[] | null }[]>`
    SELECT email_sync_probe(${input.mailboxId}::uuid, ${input.lease}::uuid,
      ${JSON.stringify(input.items)}::jsonb) AS "ids"`;
  return new Set(rows[0]?.ids ?? []);
}

/** EMAIL-SETUP E3: the history period of one's own mailbox before its first run (7/30/90). */
export async function sqlMailboxHistoryWindow(
  tx: Db,
  mailboxId: string,
  days: number,
): Promise<boolean> {
  const rows = await tx.$queryRaw<{ ok: boolean | null }[]>`
    SELECT email_mailbox_history_window(${mailboxId}::uuid, ${days}::int) AS "ok"`;
  return rows[0]?.ok === true;
}

// --- CRM R3 (DP-353, ADR-032 D18): consent with sending, sends ----------------------------------

export async function sqlMailboxGrant(
  tx: Db,
  input: { stateId: string; mailboxId: string; canSend: boolean },
): Promise<boolean> {
  const rows = await tx.$queryRaw<{ ok: boolean | null }[]>`
    SELECT email_mailbox_grant(${input.stateId}::uuid, ${input.mailboxId}::uuid,
      ${input.canSend}) AS "ok"`;
  return rows[0]?.ok === true;
}

export type OutboundStartOutcome =
  | "started"
  | "existing"
  | "refused"
  | "mailbox_unavailable"
  | "send_scope_missing"
  | "reply_not_in_mailbox"
  | "record_not_here"
  | "not_retryable";

export interface OutboundStart {
  outboundId: string | null;
  outcome: OutboundStartOutcome;
  status: string | null;
  siteId: string | null;
  /** Only when started: the mailbox and its encrypted tokens, the answered e-mail's ids. */
  mailbox: {
    provider: CrmMailboxProvider;
    address: string;
    ownerUserId: string;
    ciphertext: string;
  } | null;
  reply: {
    providerMessageId: string;
    providerThreadId: string | null;
    internetMessageId: string | null;
  } | null;
}

interface OutboundStartRow {
  outbound_id: string | null;
  outcome: string;
  status: string | null;
  site_id: string | null;
  provider: CrmMailboxProvider | null;
  address: string | null;
  owner_user_id: string | null;
  token_ciphertext: string | null;
  reply_provider_message_id: string | null;
  reply_provider_thread_id: string | null;
  reply_internet_message_id: string | null;
}

const OUTCOMES: readonly OutboundStartOutcome[] = [
  "started",
  "existing",
  "refused",
  "mailbox_unavailable",
  "send_scope_missing",
  "reply_not_in_mailbox",
  "record_not_here",
  "not_retryable",
];

function outboundStart(r: OutboundStartRow | undefined): OutboundStart {
  const outcome = (OUTCOMES as readonly string[]).includes(r?.outcome ?? "")
    ? (r?.outcome as OutboundStartOutcome)
    : "refused";
  const started =
    outcome === "started" && r?.provider && r.address && r.owner_user_id && r.token_ciphertext;
  return {
    outboundId: r?.outbound_id ?? null,
    outcome: outcome === "started" && !started ? "refused" : outcome,
    status: r?.status ?? null,
    siteId: r?.site_id ?? null,
    mailbox: started
      ? {
          provider: r.provider as CrmMailboxProvider,
          address: r.address as string,
          ownerUserId: r.owner_user_id as string,
          ciphertext: r.token_ciphertext as string,
        }
      : null,
    reply:
      started && r.reply_provider_message_id
        ? {
            providerMessageId: r.reply_provider_message_id,
            providerThreadId: r.reply_provider_thread_id,
            internetMessageId: r.reply_internet_message_id,
          }
        : null,
  };
}

export async function sqlOutboundBegin(
  tx: Db,
  input: {
    id: string;
    clientKey: string;
    mailboxId: string;
    to: readonly string[];
    cc: readonly string[];
    subject: string;
    bodyText: string;
    replyToMessageId: string | null;
    personId: string | null;
    companyId: string | null;
  },
): Promise<OutboundStart> {
  const rows = await tx.$queryRaw<OutboundStartRow[]>`
    SELECT outbound_id, outcome, status, site_id, provider::text AS provider, address,
           owner_user_id, token_ciphertext, reply_provider_message_id, reply_provider_thread_id,
           reply_internet_message_id
    FROM email_outbound_begin(${input.id}::uuid, ${input.clientKey}::uuid, ${input.mailboxId}::uuid,
      ${[...input.to]}::text[], ${[...input.cc]}::text[], ${input.subject}, ${input.bodyText},
      ${input.replyToMessageId}::uuid, ${input.personId}::uuid, ${input.companyId}::uuid)`;
  return outboundStart(rows[0]);
}

export async function sqlOutboundRetry(tx: Db, id: string): Promise<OutboundStart> {
  const rows = await tx.$queryRaw<OutboundStartRow[]>`
    SELECT outbound_id, outcome, status, site_id, provider::text AS provider, address,
           owner_user_id, token_ciphertext, reply_provider_message_id, reply_provider_thread_id,
           reply_internet_message_id
    FROM email_outbound_retry(${id}::uuid)`;
  return outboundStart(rows[0]);
}

export async function sqlOutboundTokens(tx: Db, id: string, ciphertext: string): Promise<boolean> {
  const rows = await tx.$queryRaw<{ ok: boolean | null }[]>`
    SELECT email_outbound_tokens(${id}::uuid, ${ciphertext}) AS "ok"`;
  return rows[0]?.ok === true;
}

export async function sqlOutboundPrepared(
  tx: Db,
  id: string,
  internetMessageId: string,
): Promise<boolean> {
  const rows = await tx.$queryRaw<{ ok: boolean | null }[]>`
    SELECT email_outbound_prepared(${id}::uuid, ${internetMessageId}) AS "ok"`;
  return rows[0]?.ok === true;
}

/** DP-381: the content key of the author's send in progress (the reconciliation compares it). */
export async function sqlOutboundContent(tx: Db, id: string, contentKey: string): Promise<boolean> {
  const rows = await tx.$queryRaw<{ ok: boolean | null }[]>`
    SELECT email_outbound_content(${id}::uuid, ${contentKey}) AS "ok"`;
  return rows[0]?.ok === true;
}

export async function sqlOutboundSent(
  tx: Db,
  input: {
    id: string;
    providerMessageId: string;
    providerThreadId: string | null;
    internetMessageId: string | null;
    sentAt: Date;
    /** DP-381: contentKeyOf what was sent (copies elsewhere match by content, not by id). */
    contentKey: string;
    contentShareable: boolean;
  },
): Promise<string | null> {
  const rows = await tx.$queryRaw<{ id: string | null }[]>`
    SELECT email_outbound_sent(${input.id}::uuid, ${input.providerMessageId},
      ${input.providerThreadId}, ${input.internetMessageId}, ${input.sentAt}::timestamptz,
      ${input.contentKey}, ${input.contentShareable}) AS "id"`;
  return rows[0]?.id ?? null;
}

export async function sqlOutboundFailed(
  tx: Db,
  input: { id: string; code: string; reauth: boolean; scopeMissing: boolean },
): Promise<boolean> {
  const rows = await tx.$queryRaw<{ ok: boolean | null }[]>`
    SELECT email_outbound_failed(${input.id}::uuid, ${input.code}, ${input.reauth},
      ${input.scopeMissing}) AS "ok"`;
  return rows[0]?.ok === true;
}

export async function sqlOutboundReconcile(tx: Db, mailboxId: string): Promise<number> {
  const rows = await tx.$queryRaw<{ n: number | null }[]>`
    SELECT email_outbound_reconcile(${mailboxId}::uuid) AS "n"`;
  return Number(rows[0]?.n ?? 0);
}

// --- EMAIL-SETUP E1 (DP-368, ADR-032 D20): the platform OAuth clients (migration email_setup_e1)

export interface StoredCredential {
  provider: CrmMailboxProvider;
  clientId: string;
  ciphertext: string;
  tenant: string | null;
  version: number;
}

export async function sqlProviderCredentials(tx: Db): Promise<StoredCredential[]> {
  const rows = await tx.$queryRaw<
    {
      provider: CrmMailboxProvider;
      client_id: string;
      secret_ciphertext: string;
      tenant: string | null;
      version: number;
    }[]
  >`SELECT provider::text AS provider, client_id, secret_ciphertext, tenant, version
    FROM email_provider_credentials()`;
  return rows.map((r) => ({
    provider: r.provider,
    clientId: r.client_id,
    ciphertext: r.secret_ciphertext,
    tenant: r.tenant,
    version: Number(r.version),
  }));
}

export interface StoredSetting {
  provider: CrmMailboxProvider;
  clientId: string | null;
  secretHint: string | null;
  tenant: string | null;
  version: number;
  updatedById: string;
  updatedAt: Date;
}

/** The owner's page (session context; nothing for anyone else). */
export async function sqlProviderSettings(tx: Db): Promise<StoredSetting[]> {
  const rows = await tx.$queryRaw<
    {
      provider: CrmMailboxProvider;
      client_id: string | null;
      secret_hint: string | null;
      tenant: string | null;
      version: number;
      updated_by: string;
      updated_at: Date;
    }[]
  >`SELECT provider::text AS provider, client_id, secret_hint, tenant, version, updated_by, updated_at
    FROM email_provider_settings()`;
  return rows.map((r) => ({
    provider: r.provider,
    clientId: r.client_id,
    secretHint: r.secret_hint,
    tenant: r.tenant,
    version: Number(r.version),
    updatedById: r.updated_by,
    updatedAt: r.updated_at,
  }));
}

export type SaveOutcome = "saved" | "refused" | "stale" | "secret_required";

export async function sqlProviderSave(
  tx: Db,
  input: {
    provider: CrmMailboxProvider;
    clientId: string;
    ciphertext: string | null;
    hint: string | null;
    tenant: string | null;
    version: number | null;
  },
): Promise<{ outcome: SaveOutcome; version: number | null }> {
  const rows = await tx.$queryRaw<{ r: { outcome?: string; version?: number | null } | null }[]>`
    SELECT email_provider_save(${input.provider}::"CrmMailboxProvider", ${input.clientId},
      ${input.ciphertext}, ${input.hint}, ${input.tenant}, ${input.version}::int) AS "r"`;
  const r = rows[0]?.r ?? null;
  const outcome = (["saved", "refused", "stale", "secret_required"] as const).find(
    (o) => o === r?.outcome,
  );
  return { outcome: outcome ?? "refused", version: r?.version ?? null };
}

export type RemoveOutcome = "removed" | "refused" | "stale" | "none";

export async function sqlProviderRemove(
  tx: Db,
  provider: CrmMailboxProvider,
  version: number,
): Promise<{ outcome: RemoveOutcome; version: number | null }> {
  const rows = await tx.$queryRaw<{ r: { outcome?: string; version?: number | null } | null }[]>`
    SELECT email_provider_remove(${provider}::"CrmMailboxProvider", ${version}::int) AS "r"`;
  const r = rows[0]?.r ?? null;
  const outcome = (["removed", "refused", "stale", "none"] as const).find((o) => o === r?.outcome);
  return { outcome: outcome ?? "refused", version: r?.version ?? null };
}

// --- DP-391 (ADR-032 D24): the send policy and read state ---------------------------------------

export interface StoredSendPolicy {
  mode: "TEST" | "LIVE";
  /** Null while nothing was ever chosen (TEST). */
  version: number | null;
  updatedById: string | null;
  updatedAt: Date | null;
}

export interface StoredAllowEntry {
  entry: string;
  createdById: string;
  createdAt: Date;
}

/** The policy in force (TEST when nothing is stored); needs no session. */
export async function sqlSendPolicy(tx: Db): Promise<StoredSendPolicy> {
  const rows = await tx.$queryRaw<
    { mode: string; version: number | null; updated_by: string | null; updated_at: Date | null }[]
  >`SELECT mode, version, updated_by, updated_at FROM email_send_policy_state()`;
  const r = rows[0];
  return {
    mode: r?.mode === "LIVE" ? "LIVE" : "TEST",
    version: r?.version === null || r?.version === undefined ? null : Number(r.version),
    updatedById: r?.updated_by ?? null,
    updatedAt: r?.updated_at ?? null,
  };
}

/** The platform's allowed addresses and domains; needs no session. */
export async function sqlSendAllowEntries(tx: Db): Promise<StoredAllowEntry[]> {
  const rows = await tx.$queryRaw<{ entry: string; created_by: string; created_at: Date }[]>`
    SELECT entry, created_by, created_at FROM email_send_allow_entries()`;
  return rows.map((r) => ({ entry: r.entry, createdById: r.created_by, createdAt: r.created_at }));
}

export type SendModeOutcome = "saved" | "unchanged" | "refused" | "stale";

/** Sets the mode (the system owner's session context only). */
export async function sqlSendModeSet(
  tx: Db,
  mode: "TEST" | "LIVE",
  version: number | null,
): Promise<{ outcome: SendModeOutcome; version: number | null }> {
  const rows = await tx.$queryRaw<{ r: { outcome?: string; version?: number | null } | null }[]>`
    SELECT email_send_policy_set_mode(${mode}, ${version}::int) AS "r"`;
  const r = rows[0]?.r ?? null;
  const outcome = (["saved", "unchanged", "refused", "stale"] as const).find(
    (o) => o === r?.outcome,
  );
  return { outcome: outcome ?? "refused", version: r?.version ?? null };
}

export type AllowAddOutcome = "added" | "exists" | "full" | "invalid" | "refused";

/** Adds an allowed entry (the system owner's session context only). */
export async function sqlSendAllowAdd(tx: Db, entry: string): Promise<AllowAddOutcome> {
  const rows = await tx.$queryRaw<{ r: { outcome?: string } | null }[]>`
    SELECT email_send_allow_add(${entry}) AS "r"`;
  const o = rows[0]?.r?.outcome;
  return (
    (["added", "exists", "full", "invalid", "refused"] as const).find((x) => x === o) ?? "refused"
  );
}

/** Removes a saved entry (the system owner's session context only). */
export async function sqlSendAllowRemove(
  tx: Db,
  entry: string,
): Promise<"removed" | "none" | "refused"> {
  const rows = await tx.$queryRaw<{ r: { outcome?: string } | null }[]>`
    SELECT email_send_allow_remove(${entry}) AS "r"`;
  const o = rows[0]?.r?.outcome;
  return (["removed", "none", "refused"] as const).find((x) => x === o) ?? "refused";
}

/** Marks the caller's own copies of a received e-mail read (the staff session context). */
/** DP-392 read-state codes of a copy (see the migration). */
export type ReadSyncState = "PENDING" | "FAILED" | "NO_PERMISSION" | "UNSUPPORTED";

/**
 * DP-392 (ADR-032 D25): the session's user marks their copy of an e-mail in one of their own
 * mailboxes read or unread (queued for the provider when it differs there).
 */
export async function sqlMessageSetRead(
  tx: Db,
  input: { messageId: string; mailboxId: string; read: boolean },
): Promise<{
  outcome: "not_found" | "unchanged" | "updated";
  readSync: ReadSyncState | null;
  providerSeen: boolean | null;
}> {
  const rows = await tx.$queryRaw<{ r: Record<string, unknown> | null }[]>`
    SELECT email_message_set_read(${input.messageId}::uuid, ${input.mailboxId}::uuid,
      ${input.read}) AS "r"`;
  const r = rows[0]?.r ?? {};
  const outcome =
    r["outcome"] === "updated" || r["outcome"] === "unchanged" ? r["outcome"] : "not_found";
  return {
    outcome,
    readSync: (r["readSync"] as ReadSyncState | null | undefined) ?? null,
    providerSeen: typeof r["providerSeen"] === "boolean" ? r["providerSeen"] : null,
  };
}

/** DP-392: whether the consent that just (re)connected the mailbox covers the read state. */
export async function sqlMailboxGrantRead(
  tx: Db,
  input: { stateId: string; mailboxId: string; canMarkRead: boolean },
): Promise<boolean> {
  const rows = await tx.$queryRaw<{ ok: boolean | null }[]>`
    SELECT email_mailbox_grant_read(${input.stateId}::uuid, ${input.mailboxId}::uuid,
      ${input.canMarkRead}) AS "ok"`;
  return rows[0]?.ok === true;
}

/** DP-392: the claimed mailbox's changes waiting for the provider (worker, under the lease). */
export async function sqlReadSyncClaim(
  tx: Db,
  input: { mailboxId: string; lease: string; limit: number },
): Promise<{ readScope: boolean; items: ReadPush[] }> {
  const rows = await tx.$queryRaw<{ r: Record<string, unknown> | null }[]>`
    SELECT email_read_sync_claim(${input.mailboxId}::uuid, ${input.lease}::uuid,
      ${input.limit}::int) AS "r"`;
  const r = rows[0]?.r ?? {};
  const items = Array.isArray(r["items"]) ? (r["items"] as ReadPush[]) : [];
  return { readScope: r["readScope"] === true, items };
}

export type ReadSyncResult = {
  providerMessageId: string;
  seen: boolean;
  outcome: "done" | "gone" | "unsupported" | "no_permission" | "retry" | "failed";
  code: string | null;
};

/** DP-392: what the provider answered for those changes (worker, under the lease). */
export async function sqlReadSyncDone(
  tx: Db,
  input: { mailboxId: string; lease: string; results: readonly ReadSyncResult[] },
): Promise<number> {
  const rows = await tx.$queryRaw<{ n: number | null }[]>`
    SELECT email_read_sync_done(${input.mailboxId}::uuid, ${input.lease}::uuid,
      ${JSON.stringify(input.results)}::jsonb) AS "n"`;
  return Number(rows[0]?.n ?? 0);
}

// --- CRM-EMAIL-UX (ADR-032 D26): the keyring's ciphertexts (migration crm_email_ux_keyring) -----

export type KeyringItemKind = "mailbox" | "oauth_state" | "provider_secret";

/** One ciphertext DP_EMAIL_ENC_KEYS protects, with what its additional data is built from. */
export interface KeyringItem {
  kind: KeyringItemKind;
  id: string;
  siteId: string | null;
  provider: CrmMailboxProvider | null;
  address: string | null;
  ownerUserId: string | null;
  ciphertext: string;
}

/** The system owner's session context only (no rows for anyone else). */
export async function sqlKeyringInventory(tx: Db): Promise<KeyringItem[]> {
  const rows = await tx.$queryRaw<
    {
      kind: KeyringItemKind;
      id: string;
      site_id: string | null;
      provider: CrmMailboxProvider | null;
      address: string | null;
      owner_user_id: string | null;
      ciphertext: string;
    }[]
  >`SELECT kind, id, site_id::text AS site_id, provider, address,
           owner_user_id::text AS owner_user_id, ciphertext
    FROM email_keyring_inventory()`;
  return rows.map((r) => ({
    kind: r.kind,
    id: r.id,
    siteId: r.site_id,
    provider: r.provider,
    address: r.address,
    ownerUserId: r.owner_user_id,
    ciphertext: r.ciphertext,
  }));
}

/** Compare-and-swap of one ciphertext; false when it changed meanwhile (or not the owner). */
export async function sqlKeyringRewrite(
  tx: Db,
  item: { kind: KeyringItemKind; id: string },
  oldCiphertext: string,
  newCiphertext: string,
): Promise<boolean> {
  const [r] = await tx.$queryRaw<{ ok: boolean }[]>`
    SELECT email_keyring_rewrite(${item.kind}, ${item.id}, ${oldCiphertext}, ${newCiphertext}) AS "ok"`;
  return r?.ok === true;
}
