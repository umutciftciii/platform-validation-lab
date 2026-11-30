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

export interface ClaimedMailbox {
  mailboxId: string;
  siteId: string;
  provider: CrmMailboxProvider;
  address: string;
  ownerUserId: string;
  ciphertext: string | null;
  cursor: string | null;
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
      sync_cursor: string | null;
      lease_token: string;
    }[]
  >`SELECT mailbox_id, site_id, provider::text AS provider, address, owner_user_id,
           token_ciphertext, sync_cursor, lease_token
    FROM email_sync_claim(${leaseSeconds}::int)`;
  const r = rows[0];
  return r
    ? {
        mailboxId: r.mailbox_id,
        siteId: r.site_id,
        provider: r.provider,
        address: r.address,
        ownerUserId: r.owner_user_id,
        ciphertext: r.token_ciphertext,
        cursor: r.sync_cursor,
        lease: r.lease_token,
      }
    : null;
}

export async function sqlSyncTokens(tx: Db, mailboxId: string, lease: string, ciphertext: string) {
  const rows = await tx.$queryRaw<{ ok: boolean | null }[]>`
    SELECT email_sync_tokens(${mailboxId}::uuid, ${lease}::uuid, ${ciphertext}) AS "ok"`;
  return rows[0]?.ok === true;
}

export async function sqlSyncFail(
  tx: Db,
  input: { mailboxId: string; lease: string; code: string; reauth: boolean; retrySeconds: number },
): Promise<boolean> {
  const rows = await tx.$queryRaw<{ ok: boolean | null }[]>`
    SELECT email_sync_fail(${input.mailboxId}::uuid, ${input.lease}::uuid, ${input.code},
      ${input.reauth}, ${input.retrySeconds}::int) AS "ok"`;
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
}

export async function sqlSyncStore(
  tx: Db,
  input: {
    mailboxId: string;
    lease: string;
    cursor: string;
    messages: readonly StoreMessage[];
    more: boolean;
    nextSeconds: number;
  },
): Promise<StoreResult> {
  const rows = await tx.$queryRaw<{ r: StoreResult | null }[]>`
    SELECT email_sync_store(${input.mailboxId}::uuid, ${input.lease}::uuid, ${input.cursor},
      ${JSON.stringify(input.messages)}::jsonb, ${input.more}, ${input.nextSeconds}::int) AS "r"`;
  return rows[0]?.r ?? { outcome: "lease_lost" };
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
