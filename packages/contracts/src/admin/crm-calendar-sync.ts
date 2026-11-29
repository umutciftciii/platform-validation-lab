/**
 * CRM R2 (DP-352, ADR-032 D17): the optional external calendar integration (Google Calendar,
 * Microsoft Outlook Calendar through Microsoft Graph). Shared by the API and the admin console.
 *
 * - Module `calendar_sync`, switched platform-wide by the system owner (Owner Console), OFF by
 *   default. While it is off every route below answers 404 and nothing is written to a provider;
 *   nothing stored is deleted. The CRM's own calendar (R1 meetings, ICS download) works either way
 *   and never needs a Google or Microsoft account.
 * - A staff member connects their own calendar account on a site through the provider's consent
 *   page (OAuth 2.0 with PKCE; no password is ever asked for) and chooses the target calendar.
 *   A provider whose OAuth application is not configured shows as such (never a fake success).
 * - Direction: CRM → calendar. The meetings a staff member is responsible for on that site are
 *   written to their chosen calendar: created, updated, and cancelled with the meeting. Each
 *   meeting has one lasting mapping per connection and calendar (an idempotent event id), so a
 *   repeated or retried sync never creates a second event. The calendar is read back only to see
 *   whether a mapped event was changed or deleted there (it never changes the CRM meeting, so
 *   there is no update loop); a conflicting change is shown and waits for the staff member.
 *   Other events of the calendar are never read into the CRM.
 * - Invitations: none by default. Attendee addresses are written (and the provider invites them)
 *   only when the deployment allows invitations (DP_CALENDAR_INVITES=on) and the connection's
 *   owner switched them on; otherwise the people's names stand in the event's description only.
 * - Permissions (site): `calendar:connect` (connect, configure and disconnect one's own calendar),
 *   `calendar_admin:manage` (see the status of the site's connections, disconnect any; never an
 *   event). The sync state of a meeting is read with the meeting (crm:read).
 * - A failed sync never touches the CRM meeting: the meeting is saved first, the sync follows.
 */
import { z } from "zod";
import { UuidSchema } from "../auth/common.js";

const IsoDate = z.iso.datetime({ offset: true });
const SiteKey = z.enum(["BV", "CORPORATE"]);

export const ADMIN_CRM_CALENDAR_SYNC_API = "/api/v1/admin/crm/calendar-sync";
/** The module's key in the IAM catalogue and the Owner Console. */
export const CALENDAR_SYNC_MODULE = "calendar_sync";
/** The admin page the providers send the browser back to (registered as the redirect URI). */
export const CRM_CALENDAR_CALLBACK_PATH = "/crm/calendar/callback";

export const CRM_CALENDAR_PROVIDERS = ["GOOGLE", "MICROSOFT"] as const;
export const CrmCalendarProviderSchema = z.enum(CRM_CALENDAR_PROVIDERS);
export type CrmCalendarProvider = z.infer<typeof CrmCalendarProviderSchema>;

export const CRM_CALENDAR_CONNECTION_STATUSES = [
  "CONNECTED",
  "ERROR",
  "REAUTH_REQUIRED",
  "DISCONNECTED",
] as const;
export const CrmCalendarConnectionStatusSchema = z.enum(CRM_CALENDAR_CONNECTION_STATUSES);
export type CrmCalendarConnectionStatus = z.infer<typeof CrmCalendarConnectionStatusSchema>;

/**
 * A meeting's mapping to one calendar:
 * - PENDING: waits for its first or next write; SYNCED: the event matches the meeting;
 * - ERROR: the last write failed (retried with back-off);
 * - CONFLICT: the event was changed in the calendar AND the meeting in the CRM; nothing is
 *   overwritten until the staff member decides (apply the CRM version, or keep the calendar's);
 * - EXTERNAL_CHANGED: the event was changed in the calendar only (the CRM meeting is unchanged);
 * - EXTERNAL_DELETED: the event was deleted in the calendar or is no longer reachable; it is not
 *   created again unless asked;
 * - CANCELLED: the meeting was cancelled and so was the event; REMOVED: no longer written there
 *   (another responsible staff member, another calendar, disconnected).
 */
export const CRM_CALENDAR_LINK_STATUSES = [
  "PENDING",
  "SYNCED",
  "ERROR",
  "CONFLICT",
  "EXTERNAL_CHANGED",
  "EXTERNAL_DELETED",
  "CANCELLED",
  "REMOVED",
] as const;
export const CrmCalendarLinkStatusSchema = z.enum(CRM_CALENDAR_LINK_STATUSES);
export type CrmCalendarLinkStatus = z.infer<typeof CrmCalendarLinkStatusSchema>;

/** Where the provider calls go: nowhere, the built-in fake provider (tests), the real ones. */
export const CrmCalendarTransportSchema = z.enum(["off", "fake", "live"]);
export type CrmCalendarTransport = z.infer<typeof CrmCalendarTransportSchema>;

const StaffRef = z.strictObject({
  id: UuidSchema,
  displayName: z.string(),
  /** Still an active staff user. */
  active: z.boolean(),
});

export const CRM_CALENDAR_LIMITS = {
  calendarId: 1024,
  calendarName: 300,
} as const;

export const CrmCalendarConnectionSchema = z.strictObject({
  id: UuidSchema,
  siteId: UuidSchema,
  siteKey: SiteKey,
  provider: CrmCalendarProviderSchema,
  /** The account's address (lower case). */
  address: z.string(),
  owner: StaffRef,
  /** The caller connected it (configures and disconnects it). */
  mine: z.boolean(),
  status: CrmCalendarConnectionStatusSchema,
  /** The target calendar; null until the owner chooses one (nothing is written before). */
  calendarId: z.string().nullable(),
  calendarName: z.string().nullable(),
  /** The owner switched invitations on (effective only where the deployment allows them). */
  inviteAttendees: z.boolean(),
  lastSyncAt: IsoDate.nullable(),
  lastSuccessAt: IsoDate.nullable(),
  /** A reason code (`token_revoked`, `provider_unavailable`, …), never a provider message. */
  lastErrorCode: z.string().nullable(),
  lastErrorAt: IsoDate.nullable(),
  /** Meetings mapped to the current calendar, by state (counts only). */
  links: z.strictObject({
    synced: z.number().int().nonnegative(),
    pending: z.number().int().nonnegative(),
    attention: z.number().int().nonnegative(),
  }),
  connectedAt: IsoDate,
  disconnectedAt: IsoDate.nullable(),
  version: z.number().int().nonnegative(),
  /** The caller may disconnect it (owner, or calendar_admin:manage on its site). */
  canDisconnect: z.boolean(),
});
export type CrmCalendarConnection = z.infer<typeof CrmCalendarConnectionSchema>;

export const CrmCalendarConnectionResponseSchema = z.strictObject({
  connection: CrmCalendarConnectionSchema,
});
export type CrmCalendarConnectionResponse = z.infer<typeof CrmCalendarConnectionResponseSchema>;

export const CrmCalendarProviderStateSchema = z.strictObject({
  provider: CrmCalendarProviderSchema,
  /** The OAuth application (client id and secret) is configured for this deployment. */
  configured: z.boolean(),
});

export const CrmCalendarOverviewResponseSchema = z.strictObject({
  transport: CrmCalendarTransportSchema,
  /** The deployment allows invitations to attendees (DP_CALENDAR_INVITES=on). */
  invitesAllowed: z.boolean(),
  providers: z.array(CrmCalendarProviderStateSchema),
  /** Sites where the caller connects their own calendar / manages connections. */
  sites: z.array(
    z.strictObject({
      id: UuidSchema,
      key: SiteKey,
      canConnect: z.boolean(),
      canManage: z.boolean(),
    }),
  ),
  /** The caller's connections, then (calendar_admin:manage) the others of the sites they manage. */
  connections: z.array(CrmCalendarConnectionSchema),
  /** Synchronisation interval in seconds (0: the worker does not run in this deployment). */
  syncIntervalSeconds: z.number().int().nonnegative(),
});
export type CrmCalendarOverviewResponse = z.infer<typeof CrmCalendarOverviewResponseSchema>;

export const CrmCalendarConnectInputSchema = z.strictObject({
  siteId: UuidSchema,
  provider: CrmCalendarProviderSchema,
});
export type CrmCalendarConnectInput = z.infer<typeof CrmCalendarConnectInputSchema>;
export const CrmCalendarConnectResponseSchema = z.strictObject({
  /** The provider's consent page; the browser goes there and comes back to the callback page. */
  authorizeUrl: z.url(),
});
export type CrmCalendarConnectResponse = z.infer<typeof CrmCalendarConnectResponseSchema>;

/** What the provider sent back to the callback page (`error` when the user declined). */
export const CrmCalendarCallbackInputSchema = z.strictObject({
  state: z.string().min(16).max(200),
  code: z.string().min(1).max(4096).optional(),
  error: z.string().max(200).optional(),
});
export const CrmCalendarCallbackResponseSchema = z.strictObject({
  outcome: z.enum(["connected", "reconnected"]),
  connection: CrmCalendarConnectionSchema,
});
export type CrmCalendarCallbackResponse = z.infer<typeof CrmCalendarCallbackResponseSchema>;

/** The calendars of a connected account (read from the provider when asked). */
export const CrmCalendarChoiceSchema = z.strictObject({
  id: z.string().min(1).max(CRM_CALENDAR_LIMITS.calendarId),
  name: z.string(),
  primary: z.boolean(),
  /** Events can be written there (owner / writer). */
  canWrite: z.boolean(),
});
export type CrmCalendarChoice = z.infer<typeof CrmCalendarChoiceSchema>;
export const CrmCalendarListResponseSchema = z.strictObject({
  calendars: z.array(CrmCalendarChoiceSchema),
});
export type CrmCalendarListResponse = z.infer<typeof CrmCalendarListResponseSchema>;

/** Chooses the target calendar and the invitation setting of one's own connection. */
export const CrmCalendarSettingsInputSchema = z.strictObject({
  calendarId: z.string().min(1).max(CRM_CALENDAR_LIMITS.calendarId),
  inviteAttendees: z.boolean().optional().default(false),
  version: z.number().int().min(0),
});
export type CrmCalendarSettingsInput = z.input<typeof CrmCalendarSettingsInputSchema>;
export const CrmCalendarSettingsResponseSchema = z.strictObject({
  connection: CrmCalendarConnectionSchema,
  /** Upcoming planned meetings newly queued for the chosen calendar. */
  queued: z.number().int().nonnegative(),
});
export type CrmCalendarSettingsResponse = z.infer<typeof CrmCalendarSettingsResponseSchema>;

/**
 * What the staff member may do about one mapping:
 * - `retry`: write again now (ERROR, PENDING);
 * - `apply_crm`: overwrite the calendar's event with the CRM meeting (CONFLICT, EXTERNAL_CHANGED);
 * - `keep_external`: keep the calendar's version; the warning ends, later CRM changes are written
 *   again (CONFLICT, EXTERNAL_CHANGED);
 * - `recreate`: create the event again (EXTERNAL_DELETED).
 */
export const CRM_CALENDAR_LINK_ACTIONS = [
  "retry",
  "apply_crm",
  "keep_external",
  "recreate",
] as const;
export const CrmCalendarLinkActionSchema = z.enum(CRM_CALENDAR_LINK_ACTIONS);
export type CrmCalendarLinkAction = z.infer<typeof CrmCalendarLinkActionSchema>;
export const CrmCalendarLinkActionInputSchema = z.strictObject({
  action: CrmCalendarLinkActionSchema,
});

export const CrmCalendarLinkSchema = z.strictObject({
  id: UuidSchema,
  provider: CrmCalendarProviderSchema,
  status: CrmCalendarLinkStatusSchema,
  owner: StaffRef,
  /** The target calendar's name (shown to readers of the meeting). */
  calendarName: z.string().nullable(),
  /** The event in the provider's web calendar (only for the connection's owner). */
  externalUrl: z.string().nullable(),
  /** Attendees were invited by the provider for this event. */
  invitesSent: z.boolean(),
  lastSyncedAt: IsoDate.nullable(),
  lastErrorCode: z.string().nullable(),
  lastErrorAt: IsoDate.nullable(),
  /** The next write or check, when one is due. */
  nextAttemptAt: IsoDate.nullable(),
  /** What the caller may do now. */
  actions: z.array(CrmCalendarLinkActionSchema),
  updatedAt: IsoDate,
});
export type CrmCalendarLink = z.infer<typeof CrmCalendarLinkSchema>;

export const CrmCalendarMeetingLinksResponseSchema = z.strictObject({
  links: z.array(CrmCalendarLinkSchema),
  /**
   * Why the meeting is not written to a calendar, when it has no live mapping: the responsible
   * staff member has no connected calendar on its site (`no_connection`), has not chosen one
   * (`no_calendar`), or the meeting is final (`final`). Null when mapped.
   */
  notSynced: z.enum(["no_connection", "no_calendar", "final"]).nullable(),
});
export type CrmCalendarMeetingLinksResponse = z.infer<typeof CrmCalendarMeetingLinksResponseSchema>;

/** The API rules of the calendar routes. */
export const CRM_CALENDAR_RULES = [
  "consent_denied",
  "oauth_state_invalid",
  "connection_taken",
  "connection_exists",
  "provider_not_configured",
  "connect_refused",
  "too_many_pending",
  "already_disconnected",
  "calendar_not_writable",
  "invites_not_allowed",
  "action_not_available",
  "reauth_required",
  "stale",
  "not_here",
  "db_guard",
] as const;
