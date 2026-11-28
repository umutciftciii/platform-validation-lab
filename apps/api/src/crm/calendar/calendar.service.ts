/**
 * CRM R2 (DP-352, ADR-032 D17): the staff side of the calendar integration.
 *
 * - Overview: transport, which providers are configured, whether invitations are allowed in this
 *   deployment, the caller's connections (and, with calendar_admin:manage, the other connections
 *   of those sites: status only) with counts of their mapped meetings.
 * - Connecting: `connect` stores a consent (hashed state, encrypted PKCE verifier, 10 minutes)
 *   and answers the provider's consent page; the provider sends the browser back to the admin
 *   callback page, which posts `state` and `code` to `callback`: the state is used up, the code
 *   exchanged (PKCE), the account's address read, the tokens encrypted (bound to site, provider,
 *   address and owner) and the connection created or reconnected — all by SECURITY DEFINER
 *   functions in the session's database context. No password is ever asked for.
 * - Settings: the owner lists the account's calendars (read at the provider) and chooses the
 *   target calendar (it must accept events) and whether attendees are invited (only where the
 *   deployment allows it). Choosing a calendar queues the owner's upcoming planned meetings.
 * - Disconnecting: the owner or a connection manager; the tokens are removed (and the Google grant
 *   revoked, best effort); the events stay in the calendar, the mappings end.
 * - A meeting's mappings: state, provider, calendar, last write, error, and what the caller may do
 *   about it (retry, apply the CRM version, keep the calendar's, create again).
 *
 * Audit events carry ids, counts, providers, outcomes and reason codes — never an address, a
 * calendar name, a title or a token.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import {
  CRM_CALENDAR_PROVIDERS,
  CrmCalendarCallbackInputSchema,
  CrmCalendarConnectInputSchema,
  CrmCalendarLinkActionInputSchema,
  CrmCalendarSettingsInputSchema,
  type CrmCalendarCallbackResponse,
  type CrmCalendarChoice,
  type CrmCalendarConnectResponse,
  type CrmCalendarConnection,
  type CrmCalendarConnectionResponse,
  type CrmCalendarLink,
  type CrmCalendarLinkAction,
  type CrmCalendarListResponse,
  type CrmCalendarMeetingLinksResponse,
  type CrmCalendarOverviewResponse,
  type CrmCalendarProvider,
  type CrmCalendarSettingsResponse,
} from "@dream/contracts";
import { decryptSecret, encryptSecret } from "../../iam/auth/secret-box.js";
import { ApiError, parseBody } from "../../iam/http/api-error.js";
import type { RequestContext } from "../../iam/http/request-context.js";
import { StaffAccessService, type StaffAccess } from "../../iam/staff/access.js";
import { CrmPeopleService } from "../crm-people.service.js";
import { calendarProviderConfigured, calendarVerifierAad, type CalendarConfig } from "./config.js";
import {
  sqlCalendarConnect,
  sqlCalendarCounts,
  sqlCalendarDecide,
  sqlCalendarDisconnect,
  sqlCalendarOauthStart,
  sqlCalendarOauthTake,
  sqlCalendarReauth,
  sqlCalendarSecret,
  sqlCalendarSettings,
  sqlCalendarStoreTokens,
  sqlMeetingLinks,
  sqlMeetingTarget,
  type ConnectionSecret,
} from "./calendar-sql.js";
import { openCalendarTokens, sealCalendarTokens } from "./tokens.js";
import { CALENDAR_ADAPTERS, CALENDAR_CONFIG, type CalendarAdapters } from "./providers/registry.js";
import {
  CalendarProviderError,
  calendarNeedsReauth,
  type CalendarProviderAdapter,
} from "./providers/types.js";

export const CALENDAR_CONNECT = "calendar:connect";
export const CALENDAR_MANAGE = "calendar_admin:manage";

const FORMER = "Former staff member";
const PROVIDER_TIMEOUT_MS = 20_000;

const conflict = (rule: string, path = "calendar") =>
  new ApiError("CONFLICT_STATE", [{ path, rule }]);

const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");

const CONNECTION_SELECT = {
  id: true,
  siteId: true,
  provider: true,
  address: true,
  ownerUserId: true,
  status: true,
  calendarId: true,
  calendarName: true,
  inviteAttendees: true,
  lastSyncAt: true,
  lastSuccessAt: true,
  lastErrorCode: true,
  lastErrorAt: true,
  connectedAt: true,
  disconnectedAt: true,
  version: true,
} as const;

/** What the caller may do about a mapping in a state (the database decides again). */
function actionsFor(status: string, meetingPlanned: boolean): CrmCalendarLinkAction[] {
  switch (status) {
    case "ERROR":
    case "PENDING":
      return ["retry"];
    case "CONFLICT":
    case "EXTERNAL_CHANGED":
      return ["apply_crm", "keep_external"];
    case "EXTERNAL_DELETED":
      return meetingPlanned ? ["recreate"] : [];
    default:
      return [];
  }
}

@Injectable()
export class CrmCalendarService {
  constructor(
    @Inject(StaffAccessService) private readonly access: StaffAccessService,
    @Inject(CrmPeopleService) private readonly people: CrmPeopleService,
    @Inject(CALENDAR_CONFIG) private readonly config: CalendarConfig,
    @Inject(CALENDAR_ADAPTERS) private readonly adapters: CalendarAdapters,
  ) {}

  // --- helpers ---------------------------------------------------------------------------------

  private siteKey(access: StaffAccess, siteId: string): "BV" | "CORPORATE" {
    return access.sites.find((s) => s.id === siteId)?.key ?? "BV";
  }

  /** Any permission of the module on any site, or 403 (audited). */
  private async anyAccess(access: StaffAccess): Promise<void> {
    const held = [CALENDAR_CONNECT, CALENDAR_MANAGE].some((p) => access.sitesWith(p).length > 0);
    if (!held) {
      await access.require(
        CALENDAR_CONNECT,
        { scope: "platform" },
        { type: "crm_calendar", id: null },
      );
    }
  }

  private async connections(
    access: StaffAccess,
    where: Record<string, unknown>,
  ): Promise<CrmCalendarConnection[]> {
    const connect = new Set(access.sitesWith(CALENDAR_CONNECT));
    const manage = new Set(access.sitesWith(CALENDAR_MANAGE));
    const siteIds = [...new Set([...connect, ...manage])];
    if (siteIds.length === 0) return [];
    const rows = await access.crmData({ siteIds, includePlatform: false }, (tx) =>
      tx.crmCalendarConnection.findMany({
        where: { siteId: { in: siteIds }, ...where },
        select: CONNECTION_SELECT,
        orderBy: [{ connectedAt: "desc" }, { id: "asc" }],
      }),
    );
    const visible = rows.filter(
      (r) => (r.ownerUserId === access.userId && connect.has(r.siteId)) || manage.has(r.siteId),
    );
    const counts = await access.staffData((tx) =>
      sqlCalendarCounts(
        tx,
        visible.map((r) => r.id),
      ),
    );
    const names = await access.staffNames([...new Set(visible.map((r) => r.ownerUserId))]);
    return visible.map((r) => {
      const mine = r.ownerUserId === access.userId;
      return {
        id: r.id,
        siteId: r.siteId,
        siteKey: this.siteKey(access, r.siteId),
        provider: r.provider,
        address: r.address,
        owner: {
          id: r.ownerUserId,
          displayName: names.get(r.ownerUserId) ?? FORMER,
          active: names.has(r.ownerUserId),
        },
        mine,
        status: r.status,
        calendarId: r.calendarId,
        calendarName: r.calendarName,
        inviteAttendees: r.inviteAttendees,
        lastSyncAt: r.lastSyncAt?.toISOString() ?? null,
        lastSuccessAt: r.lastSuccessAt?.toISOString() ?? null,
        lastErrorCode: r.lastErrorCode,
        lastErrorAt: r.lastErrorAt?.toISOString() ?? null,
        links: counts.get(r.id) ?? { synced: 0, pending: 0, attention: 0 },
        connectedAt: r.connectedAt.toISOString(),
        disconnectedAt: r.disconnectedAt?.toISOString() ?? null,
        version: r.version,
        canDisconnect:
          r.status !== "DISCONNECTED" && ((mine && connect.has(r.siteId)) || manage.has(r.siteId)),
      } satisfies CrmCalendarConnection;
    });
  }

  private async one(access: StaffAccess, id: string): Promise<CrmCalendarConnection> {
    const [connection] = await this.connections(access, { id });
    if (!connection) throw new ApiError("NOT_FOUND");
    return connection;
  }

  private audit(
    access: StaffAccess,
    siteId: string,
    action: string,
    resourceId: string | null,
    permission: string,
    metadata: Record<string, unknown>,
    failure?: string,
  ) {
    return access.audit(access.db({ siteIds: [siteId], includePlatform: false }), {
      action,
      resourceType: "crm_calendar_connection",
      resourceId,
      siteId,
      permission,
      ...(failure ? { failure: { reason: failure } } : {}),
      metadata,
    });
  }

  /**
   * The caller's own live connection with fresh tokens (refreshed and stored when they expire
   * within a minute). A refused grant marks the connection REAUTH_REQUIRED (409 reauth_required).
   */
  private async ownTokens(
    access: StaffAccess,
    id: string,
  ): Promise<{ secret: ConnectionSecret; adapter: CalendarProviderAdapter; token: string }> {
    const secret = await access.staffData((tx) => sqlCalendarSecret(tx, id));
    if (!secret) {
      await access.denied(
        CALENDAR_CONNECT,
        { type: "crm_calendar_connection", id },
        "not_own_connection",
      );
      throw new ApiError("NOT_FOUND");
    }
    const adapter = this.adapters.get(secret.provider);
    if (
      !adapter ||
      !this.config.keyring ||
      !calendarProviderConfigured(this.config, secret.provider)
    ) {
      throw conflict("provider_not_configured", "provider");
    }
    if (!secret.ciphertext) throw conflict("reauth_required", "connection");
    const signal = AbortSignal.timeout(PROVIDER_TIMEOUT_MS);
    try {
      let tokens = openCalendarTokens(this.config, secret, secret.ciphertext);
      if (tokens.expiresAt - Date.now() < 60_000) {
        tokens = await adapter.refresh(tokens.refreshToken, { signal });
        const sealed = sealCalendarTokens(this.config, secret, tokens);
        await access.staffData((tx) => sqlCalendarStoreTokens(tx, id, sealed));
      }
      return { secret, adapter, token: tokens.accessToken };
    } catch (error) {
      return this.providerFailure(access, id, error);
    }
  }

  private async providerFailure(access: StaffAccess, id: string, error: unknown): Promise<never> {
    const code =
      error instanceof CalendarProviderError
        ? error.code
        : (error as Error)?.name === "SecretBoxError"
          ? "token_unreadable"
          : "provider_unavailable";
    const reauth =
      error instanceof CalendarProviderError
        ? calendarNeedsReauth(error.code)
        : code === "token_unreadable";
    if (reauth) {
      await access.staffData((tx) => sqlCalendarReauth(tx, id, code));
      throw conflict("reauth_required", "connection");
    }
    throw conflict(code, "provider");
  }

  // --- overview --------------------------------------------------------------------------------

  async overview(ctx: RequestContext): Promise<CrmCalendarOverviewResponse> {
    const access = await this.access.begin(ctx);
    await this.anyAccess(access);
    const connect = new Set(access.sitesWith(CALENDAR_CONNECT));
    const manage = new Set(access.sitesWith(CALENDAR_MANAGE));
    const connections = await this.connections(access, {});
    const mine = connections.filter((c) => c.mine);
    await access.audit(access.db({ siteIds: [], includePlatform: true }), {
      action: "calendar.overview_viewed",
      resourceType: "crm_calendar",
      resourceId: null,
      siteId: null,
      permission: CALENDAR_CONNECT,
      metadata: { connections: connections.length, mine: mine.length },
    });
    return {
      transport: this.config.transport,
      invitesAllowed: this.config.transport !== "off" && this.config.invitesAllowed,
      providers: CRM_CALENDAR_PROVIDERS.map((provider) => ({
        provider,
        configured: calendarProviderConfigured(this.config, provider),
      })),
      sites: access.sites
        .filter((s) => connect.has(s.id) || manage.has(s.id))
        .map((s) => ({
          id: s.id,
          key: s.key,
          canConnect: connect.has(s.id),
          canManage: manage.has(s.id),
        })),
      connections: [...mine, ...connections.filter((c) => !c.mine)],
      syncIntervalSeconds: this.config.transport === "off" ? 0 : this.config.syncIntervalSeconds,
    };
  }

  // --- connecting ------------------------------------------------------------------------------

  async connect(ctx: RequestContext, body: unknown): Promise<CrmCalendarConnectResponse> {
    const access = await this.access.begin(ctx);
    const input = parseBody(CrmCalendarConnectInputSchema, body);
    const siteId = input.siteId.toLowerCase();
    await access.require(
      CALENDAR_CONNECT,
      { scope: "site", siteId },
      { type: "crm_calendar_connection", id: null },
    );
    const adapter = this.adapters.get(input.provider);
    if (
      !calendarProviderConfigured(this.config, input.provider) ||
      !adapter ||
      !this.config.keyring
    ) {
      throw conflict("provider_not_configured", "provider");
    }
    const state = randomBytes(32).toString("base64url");
    const verifier = randomBytes(48).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const stateId = randomUUID();
    const sealed = encryptSecret(
      this.config.keyring,
      Buffer.from(verifier, "utf8"),
      calendarVerifierAad(stateId),
    );
    const ok = await access.staffData((tx) =>
      sqlCalendarOauthStart(tx, {
        id: stateId,
        stateHash: sha256(state),
        siteId,
        provider: input.provider,
        verifier: sealed,
      }),
    );
    if (!ok) throw conflict("too_many_pending", "state");
    await this.audit(access, siteId, "calendar.connect_started", null, CALENDAR_CONNECT, {
      provider: input.provider,
      stateId,
    });
    return {
      authorizeUrl: adapter.authorizeUrl({
        state,
        codeChallenge: challenge,
        redirectUri: this.config.redirectUri,
      }),
    };
  }

  async callback(ctx: RequestContext, body: unknown): Promise<CrmCalendarCallbackResponse> {
    const access = await this.access.begin(ctx);
    await this.anyAccess(access);
    const input = parseBody(CrmCalendarCallbackInputSchema, body);
    // The state is used up first, whatever happens next (a code is never tried twice).
    const taken = await access.staffData((tx) => sqlCalendarOauthTake(tx, sha256(input.state)));
    if (!taken) {
      await access.denied(
        CALENDAR_CONNECT,
        { type: "crm_calendar_connection", id: null },
        "oauth_state_invalid",
      );
      throw conflict("oauth_state_invalid", "state");
    }
    const fail = async (rule: string): Promise<never> => {
      await this.audit(
        access,
        taken.siteId,
        "calendar.connect_failed",
        null,
        CALENDAR_CONNECT,
        { provider: taken.provider, stateId: taken.stateId },
        rule,
      );
      throw conflict(rule, "provider");
    };
    if (input.error !== undefined || !input.code) return fail("consent_denied");
    const adapter = this.adapters.get(taken.provider);
    if (
      !adapter ||
      !this.config.keyring ||
      !calendarProviderConfigured(this.config, taken.provider)
    ) {
      return fail("provider_not_configured");
    }
    const verifier = decryptSecret(
      this.config.keyring,
      taken.verifier,
      calendarVerifierAad(taken.stateId),
    ).toString("utf8");
    const signal = AbortSignal.timeout(PROVIDER_TIMEOUT_MS);
    let address: string;
    let sealed: string;
    try {
      const tokens = await adapter.exchangeCode(
        { code: input.code, codeVerifier: verifier, redirectUri: this.config.redirectUri },
        { signal },
      );
      address = (await adapter.account(tokens.accessToken, { signal })).toLowerCase();
      sealed = sealCalendarTokens(
        this.config,
        { siteId: taken.siteId, provider: taken.provider, address, ownerUserId: access.userId },
        tokens,
      );
    } catch (error) {
      return fail(error instanceof CalendarProviderError ? error.code : "oauth_failed");
    }
    const result = await access.staffData((tx) =>
      sqlCalendarConnect(tx, {
        stateId: taken.stateId,
        newId: randomUUID(),
        address,
        ciphertext: sealed,
      }),
    );
    if (result.outcome === "taken") return fail("connection_taken");
    if (result.outcome === "exists") return fail("connection_exists");
    if (result.outcome === "refused" || !result.connectionId) return fail("connect_refused");
    const connectionId = result.connectionId;
    await this.audit(access, taken.siteId, "calendar.connected", connectionId, CALENDAR_CONNECT, {
      provider: taken.provider,
      outcome: result.outcome,
    });
    return { outcome: result.outcome, connection: await this.one(access, connectionId) };
  }

  // --- settings --------------------------------------------------------------------------------

  async calendars(ctx: RequestContext, rawId: string): Promise<CrmCalendarListResponse> {
    const access = await this.access.begin(ctx);
    await this.anyAccess(access);
    const id = this.people.id(rawId);
    const { adapter, token } = await this.ownTokens(access, id);
    let calendars: CrmCalendarChoice[];
    try {
      calendars = await adapter.calendars(token, {
        signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
      });
    } catch (error) {
      return this.providerFailure(access, id, error);
    }
    return {
      calendars: calendars
        .map((c) => ({ ...c, name: c.name.slice(0, 300) }))
        .sort((a, b) => Number(b.primary) - Number(a.primary) || a.name.localeCompare(b.name)),
    };
  }

  async settings(
    ctx: RequestContext,
    rawId: string,
    body: unknown,
  ): Promise<CrmCalendarSettingsResponse> {
    const access = await this.access.begin(ctx);
    await this.anyAccess(access);
    const id = this.people.id(rawId);
    const input = parseBody(CrmCalendarSettingsInputSchema, body);
    if (input.inviteAttendees && !(this.config.invitesAllowed && this.config.transport !== "off")) {
      throw conflict("invites_not_allowed", "inviteAttendees");
    }
    const { secret, adapter, token } = await this.ownTokens(access, id);
    let calendars: CrmCalendarChoice[];
    try {
      calendars = await adapter.calendars(token, {
        signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
      });
    } catch (error) {
      return this.providerFailure(access, id, error);
    }
    const chosen = calendars.find((c) => c.id === input.calendarId);
    if (!chosen || !chosen.canWrite) throw conflict("calendar_not_writable", "calendarId");
    const before = await this.one(access, id);
    const result = await access.staffData((tx) =>
      sqlCalendarSettings(tx, {
        connectionId: id,
        version: input.version,
        calendarId: chosen.id,
        calendarName: chosen.name,
        invite: input.inviteAttendees,
      }),
    );
    if (result.outcome === "stale") throw conflict("stale", "version");
    if (result.outcome === "refused") throw new ApiError("NOT_FOUND");
    await this.audit(access, secret.siteId, "calendar.settings_changed", id, CALENDAR_CONNECT, {
      provider: secret.provider,
      calendarChanged: before.calendarId !== chosen.id,
      primaryCalendar: chosen.primary,
      inviteAttendees: input.inviteAttendees,
      queued: result.queued,
    });
    return { connection: await this.one(access, id), queued: result.queued };
  }

  async disconnect(ctx: RequestContext, rawId: string): Promise<CrmCalendarConnectionResponse> {
    const access = await this.access.begin(ctx);
    await this.anyAccess(access);
    const id = this.people.id(rawId);
    const [current] = await this.connections(access, { id });
    if (!current) {
      await access.denied(
        CALENDAR_CONNECT,
        { type: "crm_calendar_connection", id },
        "not_found_or_other_site",
      );
      throw new ApiError("NOT_FOUND");
    }
    if (!current.mine) {
      // Someone else's connection: calendar_admin:manage on its site (sensitive: fresh step-up).
      await access.require(
        CALENDAR_MANAGE,
        { scope: "site", siteId: current.siteId },
        { type: "crm_calendar_connection", id },
      );
    }
    if (current.status === "DISCONNECTED") throw conflict("already_disconnected", "connection");
    const gone = await access.staffData((tx) => sqlCalendarDisconnect(tx, id));
    if (!gone) throw conflict("already_disconnected", "connection");
    let revoked = false;
    const adapter = this.adapters.get(gone.provider);
    if (adapter && gone.ciphertext && this.config.keyring) {
      try {
        const tokens = openCalendarTokens(this.config, gone, gone.ciphertext);
        revoked = await adapter.revoke(tokens.refreshToken, {
          signal: AbortSignal.timeout(10_000),
        });
      } catch {
        revoked = false;
      }
    }
    await this.audit(
      access,
      gone.siteId,
      "calendar.disconnected",
      id,
      current.mine ? CALENDAR_CONNECT : CALENDAR_MANAGE,
      { provider: gone.provider, ownConnection: current.mine, revokedAtProvider: revoked },
    );
    return { connection: await this.one(access, id) };
  }

  // --- a meeting's mappings --------------------------------------------------------------------

  async meetingLinks(ctx: RequestContext, rawId: string): Promise<CrmCalendarMeetingLinksResponse> {
    const access = await this.access.begin(ctx);
    const siteIds = await this.people.readSites(access);
    const id = this.people.id(rawId);
    const meeting = await access.crmData({ siteIds, includePlatform: false }, (tx) =>
      tx.crmMeeting.findFirst({
        where: { id, siteId: { in: siteIds } },
        select: { id: true, siteId: true, status: true },
      }),
    );
    if (!meeting) return this.people.notFound(access, "crm_meeting", id);
    const { rows, target } = await access.staffData(async (tx) => ({
      rows: await sqlMeetingLinks(tx, id),
      target: await sqlMeetingTarget(tx, id),
    }));
    const names = await access.staffNames([...new Set(rows.map((r) => r.ownerUserId))]);
    const canManage = this.people.canManage(access, meeting.siteId);
    const planned = meeting.status === "PLANNED";
    const links: CrmCalendarLink[] = rows.map((r) => {
      const live = r.connectionStatus === "CONNECTED" || r.connectionStatus === "ERROR";
      return {
        id: r.linkId,
        provider: r.provider as CrmCalendarProvider,
        status: r.status as CrmCalendarLink["status"],
        owner: {
          id: r.ownerUserId,
          displayName: names.get(r.ownerUserId) ?? FORMER,
          active: names.has(r.ownerUserId),
        },
        calendarName: r.calendarName,
        externalUrl: r.externalUrl,
        invitesSent: r.invitesSent,
        lastSyncedAt: r.lastSyncedAt?.toISOString() ?? null,
        lastErrorCode: r.lastErrorCode,
        lastErrorAt: r.lastErrorAt?.toISOString() ?? null,
        nextAttemptAt: r.nextAttemptAt?.toISOString() ?? null,
        actions: live && (r.mine || canManage) ? actionsFor(r.status, planned) : [],
        updatedAt: r.updatedAt.toISOString(),
      };
    });
    const mapped = links.some((l) => l.status !== "CANCELLED" && l.status !== "REMOVED");
    const notSynced = mapped
      ? null
      : !planned
        ? "final"
        : target === "no_connection" || target === "no_calendar"
          ? target
          : null;
    return { links, notSynced };
  }

  async decide(
    ctx: RequestContext,
    rawId: string,
    body: unknown,
  ): Promise<CrmCalendarMeetingLinksResponse> {
    const access = await this.access.begin(ctx);
    const siteIds = await this.people.readSites(access);
    const id = this.people.id(rawId);
    const input = parseBody(CrmCalendarLinkActionInputSchema, body);
    const link = await access.crmData({ siteIds, includePlatform: false }, (tx) =>
      tx.crmCalendarEventLink.findFirst({
        where: { id, siteId: { in: siteIds } },
        select: { id: true, siteId: true, meetingId: true, status: true },
      }),
    );
    if (!link) return this.people.notFound(access, "crm_calendar_link", id);
    const outcome = await access.staffData((tx) => sqlCalendarDecide(tx, id, input.action));
    if (outcome === "refused") {
      await access.denied(
        CALENDAR_CONNECT,
        { type: "crm_calendar_link", id },
        "not_owner_or_manager",
      );
      throw new ApiError("FORBIDDEN");
    }
    if (outcome === "not_available") throw conflict("action_not_available", "action");
    await access.audit(access.db({ siteIds: [link.siteId], includePlatform: false }), {
      action: "calendar.link_decided",
      resourceType: "crm_calendar_link",
      resourceId: id,
      siteId: link.siteId,
      permission: CALENDAR_CONNECT,
      metadata: { action: input.action, from: link.status, meetingId: link.meetingId },
    });
    return this.meetingLinks(ctx, link.meetingId);
  }
}
