/**
 * CRM R2 (ADR-032 D17): the calls of the calendar integration's SECURITY DEFINER functions
 * (migration crm_r2) — the only write path to connections, consents and meeting mappings. Tagged
 * templates only (every value a bind parameter). The staff-session ones run in a transaction whose
 * database context is the admin session (`inStaffContext`), the worker ones outside any request.
 */
import type { CrmCalendarProvider } from "@dream/contracts";
import type { Db } from "../../iam/db.js";

export async function sqlCalendarOauthStart(
  tx: Db,
  input: {
    id: string;
    stateHash: string;
    siteId: string;
    provider: CrmCalendarProvider;
    verifier: string;
  },
): Promise<boolean> {
  const rows = await tx.$queryRaw<{ ok: boolean | null }[]>`
    SELECT calendar_oauth_start(${input.id}::uuid, ${input.stateHash}, ${input.siteId}::uuid,
      ${input.provider}::"CrmCalendarProvider", ${input.verifier}) AS "ok"`;
  return rows[0]?.ok === true;
}

export async function sqlCalendarOauthTake(
  tx: Db,
  stateHash: string,
): Promise<{
  stateId: string;
  siteId: string;
  provider: CrmCalendarProvider;
  verifier: string;
} | null> {
  const rows = await tx.$queryRaw<
    { state_id: string; site_id: string; provider: CrmCalendarProvider; verifier: string }[]
  >`SELECT state_id, site_id, provider::text AS provider, verifier
    FROM calendar_oauth_take(${stateHash})`;
  const r = rows[0];
  return r
    ? { stateId: r.state_id, siteId: r.site_id, provider: r.provider, verifier: r.verifier }
    : null;
}

export type ConnectOutcome = "connected" | "reconnected" | "exists" | "taken" | "refused";

export async function sqlCalendarConnect(
  tx: Db,
  input: { stateId: string; newId: string; address: string; ciphertext: string },
): Promise<{ connectionId: string | null; outcome: ConnectOutcome }> {
  const rows = await tx.$queryRaw<{ connection_id: string | null; outcome: string }[]>`
    SELECT connection_id, outcome FROM calendar_connection_connect(${input.stateId}::uuid,
      ${input.newId}::uuid, ${input.address}, ${input.ciphertext})`;
  const r = rows[0];
  const known = ["connected", "reconnected", "exists", "taken"] as const;
  const outcome = (known as readonly string[]).includes(r?.outcome ?? "")
    ? (r?.outcome as ConnectOutcome)
    : "refused";
  return { connectionId: r?.connection_id ?? null, outcome };
}

export interface ConnectionSecret {
  siteId: string;
  provider: CrmCalendarProvider;
  address: string;
  ownerUserId: string;
  ciphertext: string | null;
}

export async function sqlCalendarSecret(
  tx: Db,
  connectionId: string,
): Promise<ConnectionSecret | null> {
  const rows = await tx.$queryRaw<
    {
      site_id: string;
      provider: CrmCalendarProvider;
      address: string;
      owner_user_id: string;
      token_ciphertext: string | null;
    }[]
  >`SELECT site_id, provider::text AS provider, address, owner_user_id, token_ciphertext
    FROM calendar_connection_secret(${connectionId}::uuid)`;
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

export async function sqlCalendarStoreTokens(tx: Db, connectionId: string, ciphertext: string) {
  const rows = await tx.$queryRaw<{ ok: boolean | null }[]>`
    SELECT calendar_connection_tokens(${connectionId}::uuid, ${ciphertext}) AS "ok"`;
  return rows[0]?.ok === true;
}

export async function sqlCalendarReauth(tx: Db, connectionId: string, code: string) {
  const rows = await tx.$queryRaw<{ ok: boolean | null }[]>`
    SELECT calendar_connection_reauth(${connectionId}::uuid, ${code}) AS "ok"`;
  return rows[0]?.ok === true;
}

export async function sqlCalendarSettings(
  tx: Db,
  input: {
    connectionId: string;
    version: number;
    calendarId: string;
    calendarName: string;
    invite: boolean;
  },
): Promise<{ outcome: "ok" | "stale" | "refused"; queued: number }> {
  const rows = await tx.$queryRaw<{ outcome: string; queued: number }[]>`
    SELECT outcome, queued FROM calendar_connection_settings(${input.connectionId}::uuid,
      ${input.version}::int, ${input.calendarId}, ${input.calendarName}, ${input.invite})`;
  const r = rows[0];
  const outcome = r?.outcome === "ok" || r?.outcome === "stale" ? r.outcome : "refused";
  return { outcome, queued: Number(r?.queued ?? 0) };
}

export async function sqlCalendarDisconnect(
  tx: Db,
  connectionId: string,
): Promise<ConnectionSecret | null> {
  const rows = await tx.$queryRaw<
    {
      site_id: string;
      provider: CrmCalendarProvider;
      address: string;
      owner_user_id: string;
      token_ciphertext: string | null;
    }[]
  >`SELECT site_id, provider::text AS provider, address, owner_user_id, token_ciphertext
    FROM calendar_connection_disconnect(${connectionId}::uuid)`;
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

export async function sqlCalendarCounts(
  tx: Db,
  ids: readonly string[],
): Promise<Map<string, { synced: number; pending: number; attention: number }>> {
  if (ids.length === 0) return new Map();
  const rows = await tx.$queryRaw<
    { connection_id: string; synced: number; pending: number; attention: number }[]
  >`SELECT connection_id, synced, pending, attention
    FROM calendar_connection_counts(${[...ids]}::uuid[])`;
  return new Map(
    rows.map((r) => [
      r.connection_id,
      { synced: Number(r.synced), pending: Number(r.pending), attention: Number(r.attention) },
    ]),
  );
}

export async function sqlCalendarDecide(
  tx: Db,
  linkId: string,
  action: string,
): Promise<"ok" | "not_available" | "refused"> {
  const rows = await tx.$queryRaw<{ r: string | null }[]>`
    SELECT calendar_link_decide(${linkId}::uuid, ${action}) AS "r"`;
  const r = rows[0]?.r;
  return r === "ok" || r === "not_available" ? r : "refused";
}

export interface MeetingLinkRow {
  linkId: string;
  status: string;
  provider: CrmCalendarProvider;
  ownerUserId: string;
  mine: boolean;
  calendarName: string | null;
  externalUrl: string | null;
  invitesSent: boolean;
  lastSyncedAt: Date | null;
  lastErrorCode: string | null;
  lastErrorAt: Date | null;
  nextAttemptAt: Date | null;
  updatedAt: Date;
  connectionStatus: string;
}

export async function sqlMeetingLinks(tx: Db, meetingId: string): Promise<MeetingLinkRow[]> {
  const rows = await tx.$queryRaw<
    {
      link_id: string;
      status: string;
      provider: CrmCalendarProvider;
      owner_user_id: string;
      mine: boolean;
      calendar_name: string | null;
      external_url: string | null;
      invites_sent: boolean;
      last_synced_at: Date | null;
      last_error_code: string | null;
      last_error_at: Date | null;
      next_attempt_at: Date | null;
      updated_at: Date;
      connection_status: string;
    }[]
  >`SELECT link_id, status, provider::text AS provider, owner_user_id, mine, calendar_name,
           external_url, invites_sent, last_synced_at, last_error_code, last_error_at,
           next_attempt_at, updated_at, connection_status
    FROM calendar_meeting_links(${meetingId}::uuid)`;
  return rows.map((r) => ({
    linkId: r.link_id,
    status: r.status,
    provider: r.provider,
    ownerUserId: r.owner_user_id,
    mine: r.mine,
    calendarName: r.calendar_name,
    externalUrl: r.external_url,
    invitesSent: r.invites_sent,
    lastSyncedAt: r.last_synced_at,
    lastErrorCode: r.last_error_code,
    lastErrorAt: r.last_error_at,
    nextAttemptAt: r.next_attempt_at,
    updatedAt: r.updated_at,
    connectionStatus: r.connection_status,
  }));
}

export async function sqlMeetingTarget(tx: Db, meetingId: string): Promise<string | null> {
  const rows = await tx.$queryRaw<{ t: string | null }[]>`
    SELECT calendar_meeting_target(${meetingId}::uuid) AS "t"`;
  return rows[0]?.t ?? null;
}

// --- worker ------------------------------------------------------------------------------------

export interface ClaimedLink {
  linkId: string;
  lease: string;
  kind: "write" | "check";
  siteId: string;
  connectionId: string;
  provider: CrmCalendarProvider;
  address: string;
  ownerUserId: string;
  ciphertext: string | null;
  calendarId: string;
  status: string;
  generation: number;
  externalEventId: string | null;
  externalEtag: string | null;
  syncedVersion: number | null;
  removal: string | null;
  decision: string | null;
  invitesSent: boolean;
  invite: boolean;
  meeting: unknown;
}

export async function sqlCalendarClaim(
  tx: Db,
  leaseSeconds: number,
  invitesAllowed: boolean,
): Promise<ClaimedLink | null> {
  const rows = await tx.$queryRaw<
    {
      link_id: string;
      lease_token: string;
      kind: string;
      site_id: string;
      connection_id: string;
      provider: CrmCalendarProvider;
      address: string;
      owner_user_id: string;
      token_ciphertext: string | null;
      calendar_id: string;
      link_status: string;
      generation: number;
      external_event_id: string | null;
      external_etag: string | null;
      synced_version: number | null;
      removal: string | null;
      decision: string | null;
      invites_sent: boolean;
      invite: boolean;
      meeting: unknown;
    }[]
  >`SELECT link_id, lease_token, kind, site_id, connection_id, provider::text AS provider,
           address, owner_user_id, token_ciphertext, calendar_id, link_status, generation,
           external_event_id, external_etag, synced_version, removal, decision, invites_sent,
           invite, meeting
    FROM calendar_sync_claim(${leaseSeconds}::int, ${invitesAllowed})`;
  const r = rows[0];
  return r
    ? {
        linkId: r.link_id,
        lease: r.lease_token,
        kind: r.kind === "check" ? "check" : "write",
        siteId: r.site_id,
        connectionId: r.connection_id,
        provider: r.provider,
        address: r.address,
        ownerUserId: r.owner_user_id,
        ciphertext: r.token_ciphertext,
        calendarId: r.calendar_id,
        status: r.link_status,
        generation: Number(r.generation),
        externalEventId: r.external_event_id,
        externalEtag: r.external_etag,
        syncedVersion: r.synced_version === null ? null : Number(r.synced_version),
        removal: r.removal,
        decision: r.decision,
        invitesSent: r.invites_sent,
        invite: r.invite,
        meeting: r.meeting,
      }
    : null;
}

export async function sqlCalendarSyncTokens(tx: Db, linkId: string, lease: string, ct: string) {
  const rows = await tx.$queryRaw<{ ok: boolean | null }[]>`
    SELECT calendar_sync_tokens(${linkId}::uuid, ${lease}::uuid, ${ct}) AS "ok"`;
  return rows[0]?.ok === true;
}

export interface DoneResult {
  status: "SYNCED" | "CONFLICT" | "EXTERNAL_CHANGED" | "EXTERNAL_DELETED" | "CANCELLED" | "REMOVED";
  eventId?: string | null;
  etag?: string | null;
  url?: string | null;
  syncedVersion?: number;
  invitesSent?: boolean;
  checkSeconds?: number;
}

export async function sqlCalendarDone(
  tx: Db,
  linkId: string,
  lease: string,
  result: DoneResult,
): Promise<boolean> {
  const rows = await tx.$queryRaw<{ ok: boolean | null }[]>`
    SELECT calendar_sync_done(${linkId}::uuid, ${lease}::uuid, ${JSON.stringify(result)}::jsonb) AS "ok"`;
  return rows[0]?.ok === true;
}

export async function sqlCalendarFail(
  tx: Db,
  input: {
    linkId: string;
    lease: string;
    code: string;
    reauth: boolean;
    retrySeconds: number;
    check: boolean;
  },
): Promise<boolean> {
  const rows = await tx.$queryRaw<{ ok: boolean | null }[]>`
    SELECT calendar_sync_fail(${input.linkId}::uuid, ${input.lease}::uuid, ${input.code},
      ${input.reauth}, ${input.retrySeconds}::int, ${input.check}) AS "ok"`;
  return rows[0]?.ok === true;
}
