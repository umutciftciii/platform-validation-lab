/**
 * CRM-6 (DP-338, ADR-032 D9/D15): the optional automatic e-mail integration. Shared by the API
 * and the admin console.
 *
 * - Module `email_tracking`, switched platform-wide by the system owner (Owner Console), OFF by
 *   default. While it is off every route below answers 404, no mailbox is synchronised and the
 *   CRM shows no synchronised e-mail; nothing stored is deleted. The manual CRM (companies,
 *   people, e-mails logged by hand) works either way.
 * - Gmail / Google Workspace and Microsoft 365 (Microsoft Graph) mailboxes, connected by the staff
 *   member who owns them through the provider's consent page (OAuth 2.0 with PKCE; no password
 *   is ever asked for). A provider whose OAuth application is not configured shows as such; the
 *   integration never pretends to be connected.
 * - Permissions (site): `mailbox:connect` (connect and disconnect one's own mailbox, review its
 *   unlinked messages), `email_admin:manage` (see the status of every mailbox of the site, disconnect
 *   any; never their messages), `email:read` (read synchronised e-mails linked to the site's CRM
 *   records), `email:link` (link, confirm and remove links).
 * - Messages are read-only. No sending, campaigns, automatic replies or open/click tracking.
 */
import { z } from "zod";
import { UuidSchema } from "../auth/common.js";

const IsoDate = z.iso.datetime({ offset: true });
const SiteKey = z.enum(["BV", "CORPORATE"]);

export const ADMIN_CRM_EMAIL_API = "/api/v1/admin/crm/email";
/** The module's key in the IAM catalogue and the Owner Console. */
export const EMAIL_TRACKING_MODULE = "email_tracking";
/** The admin page the providers send the browser back to (registered as the redirect URI). */
export const CRM_EMAIL_CALLBACK_PATH = "/crm/email/callback";

export const CRM_EMAIL_THREADS_PAGE_SIZE = 30;
export const CRM_EMAIL_REVIEW_PAGE_SIZE = 30;
/** Characters of a message's text shown in lists and the timeline. */
export const CRM_EMAIL_SNIPPET_MAX = 280;

export const CRM_MAILBOX_PROVIDERS = ["GMAIL", "MICROSOFT"] as const;
export const CrmMailboxProviderSchema = z.enum(CRM_MAILBOX_PROVIDERS);
export type CrmMailboxProvider = z.infer<typeof CrmMailboxProviderSchema>;

export const CRM_MAILBOX_STATUSES = [
  "CONNECTED",
  "ERROR",
  "REAUTH_REQUIRED",
  "DISCONNECTED",
] as const;
export const CrmMailboxStatusSchema = z.enum(CRM_MAILBOX_STATUSES);
export type CrmMailboxStatus = z.infer<typeof CrmMailboxStatusSchema>;

/** Where the provider calls go: nowhere, the built-in fake provider (tests), the real ones. */
export const CrmEmailTransportSchema = z.enum(["off", "fake", "live"]);
export type CrmEmailTransport = z.infer<typeof CrmEmailTransportSchema>;

export const CRM_EMAIL_LINK_REASONS = [
  "PERSON_EMAIL",
  "COMPANY_EMAIL",
  "AMBIGUOUS",
  "COMPANY_DOMAIN",
  "THREAD",
  "STAFF",
] as const;
export const CrmEmailLinkReasonSchema = z.enum(CRM_EMAIL_LINK_REASONS);

const StaffRef = z.strictObject({
  id: UuidSchema,
  displayName: z.string(),
  /** Still an active staff user. */
  active: z.boolean(),
});

export const CrmMailboxSchema = z.strictObject({
  id: UuidSchema,
  siteId: UuidSchema,
  siteKey: SiteKey,
  provider: CrmMailboxProviderSchema,
  address: z.string(),
  owner: StaffRef,
  /** The caller connected it (sees its unlinked messages, may disconnect it). */
  mine: z.boolean(),
  status: CrmMailboxStatusSchema,
  lastSyncAt: IsoDate.nullable(),
  lastSuccessAt: IsoDate.nullable(),
  /** A reason code (`token_revoked`, `provider_unavailable`, …), never a provider message. */
  lastErrorCode: z.string().nullable(),
  lastErrorAt: IsoDate.nullable(),
  failures: z.number().int().nonnegative(),
  nextSyncAt: IsoDate,
  messagesStored: z.number().int().nonnegative(),
  connectedAt: IsoDate,
  disconnectedAt: IsoDate.nullable(),
  /** The caller may disconnect it (owner, or email_admin:manage on its site). */
  canDisconnect: z.boolean(),
});
export type CrmMailbox = z.infer<typeof CrmMailboxSchema>;

export const CrmEmailProviderStateSchema = z.strictObject({
  provider: CrmMailboxProviderSchema,
  /** The OAuth application (client id and secret) is configured for this deployment. */
  configured: z.boolean(),
});

export const CrmEmailOverviewResponseSchema = z.strictObject({
  transport: CrmEmailTransportSchema,
  providers: z.array(CrmEmailProviderStateSchema),
  /** Sites where the caller connects their own mailbox / manages mailboxes. */
  sites: z.array(
    z.strictObject({
      id: UuidSchema,
      key: SiteKey,
      canConnect: z.boolean(),
      canManage: z.boolean(),
    }),
  ),
  /** The caller's mailboxes, then (email_admin:manage) the others of the sites they manage. */
  mailboxes: z.array(CrmMailboxSchema),
  /** Synchronisation interval in seconds (0: the worker does not run in this deployment). */
  syncIntervalSeconds: z.number().int().nonnegative(),
  /** Unlinked or suggested messages waiting in the caller's mailboxes (at most 100 counted). */
  reviewCount: z.number().int().nonnegative(),
});
export type CrmEmailOverviewResponse = z.infer<typeof CrmEmailOverviewResponseSchema>;

export const CrmEmailConnectInputSchema = z.strictObject({
  siteId: UuidSchema,
  provider: CrmMailboxProviderSchema,
});
export const CrmEmailConnectResponseSchema = z.strictObject({
  /** The provider's consent page; the browser goes there and comes back to the callback page. */
  authorizeUrl: z.url(),
});
export type CrmEmailConnectResponse = z.infer<typeof CrmEmailConnectResponseSchema>;

/** What the provider sent back to the callback page (`error` when the user declined). */
export const CrmEmailCallbackInputSchema = z.strictObject({
  state: z.string().min(16).max(200),
  code: z.string().min(1).max(4096).optional(),
  error: z.string().max(200).optional(),
});
export const CrmEmailCallbackResponseSchema = z.strictObject({
  outcome: z.enum(["connected", "reconnected"]),
  mailbox: CrmMailboxSchema,
});
export type CrmEmailCallbackResponse = z.infer<typeof CrmEmailCallbackResponseSchema>;

export const CrmMailboxResponseSchema = z.strictObject({ mailbox: CrmMailboxSchema });
export type CrmMailboxResponse = z.infer<typeof CrmMailboxResponseSchema>;

export const CrmEmailAttachmentSchema = z.strictObject({
  name: z.string(),
  contentType: z.string(),
  /** Bytes as reported by the provider. */
  size: z.number().int().nonnegative(),
});
export type CrmEmailAttachment = z.infer<typeof CrmEmailAttachmentSchema>;

export const CrmEmailMessageSummarySchema = z.strictObject({
  id: UuidSchema,
  siteKey: SiteKey,
  threadKey: z.string(),
  subject: z.string(),
  from: z.strictObject({ address: z.string(), name: z.string().nullable() }),
  to: z.array(z.string()),
  cc: z.array(z.string()),
  sentAt: IsoDate,
  /** As seen from the mailbox it was found in (received or sent). */
  direction: z.enum(["INBOUND", "OUTBOUND"]),
  snippet: z.string(),
  attachmentCount: z.number().int().nonnegative(),
  /** A possible repeat of an e-mail logged by hand (both are kept). */
  possibleDuplicateOf: UuidSchema.nullable(),
});
export type CrmEmailMessageSummary = z.infer<typeof CrmEmailMessageSummarySchema>;

export const CrmEmailLinkSchema = z.strictObject({
  id: UuidSchema,
  person: z.strictObject({ id: UuidSchema, displayName: z.string().nullable() }).nullable(),
  company: z.strictObject({ id: UuidSchema, name: z.string() }).nullable(),
  /** Shown in the CRM; a suggestion waits for staff. */
  confirmed: z.boolean(),
  reason: CrmEmailLinkReasonSchema,
  matchedAddress: z.string().nullable(),
  actor: StaffRef.nullable(),
  createdAt: IsoDate,
});
export type CrmEmailLink = z.infer<typeof CrmEmailLinkSchema>;

export const CrmEmailMessageResponseSchema = z.strictObject({
  /** The message's site (links name people and companies of this site only). */
  siteId: UuidSchema,
  message: CrmEmailMessageSummarySchema.extend({
    bodyText: z.string(),
    /**
     * The HTML part with scripts, active content and remote resources removed; the console shows
     * it only in a sandboxed frame. Null when the message has none.
     */
    bodyHtml: z.string().nullable(),
    attachments: z.array(CrmEmailAttachmentSchema),
  }),
  links: z.array(CrmEmailLinkSchema),
  /** The other messages of the conversation the caller may read (oldest first). */
  thread: z.array(CrmEmailMessageSummarySchema),
  /** email:link and crm:manage on the site: the caller links, confirms and removes links. */
  canLink: z.boolean(),
  /** The caller's own mailboxes the message was found in. */
  inMyMailboxes: z.array(z.strictObject({ id: UuidSchema, address: z.string() })),
});
export type CrmEmailMessageResponse = z.infer<typeof CrmEmailMessageResponseSchema>;

/** Link a message to a person or a company of its site (or confirm a suggestion of it). */
export const CrmEmailLinkInputSchema = z.union([
  z.strictObject({ personId: UuidSchema }),
  z.strictObject({ companyId: UuidSchema }),
]);
export type CrmEmailLinkInput = z.infer<typeof CrmEmailLinkInputSchema>;

export const CrmEmailLinksResponseSchema = z.strictObject({ links: z.array(CrmEmailLinkSchema) });
export type CrmEmailLinksResponse = z.infer<typeof CrmEmailLinksResponseSchema>;

/** The review list: messages of the caller's mailboxes that are not linked yet. */
export const CrmEmailReviewResponseSchema = z.strictObject({
  items: z.array(
    z.strictObject({
      message: CrmEmailMessageSummarySchema,
      suggestions: z.array(CrmEmailLinkSchema),
    }),
  ),
  nextCursor: z.string().nullable(),
});
export type CrmEmailReviewResponse = z.infer<typeof CrmEmailReviewResponseSchema>;

/** A conversation on a company or person profile (messages linked to it). */
export const CrmEmailThreadSchema = z.strictObject({
  threadKey: z.string(),
  subject: z.string(),
  lastAt: IsoDate,
  count: z.number().int().positive(),
  /** Newest first. */
  messages: z.array(CrmEmailMessageSummarySchema),
});
export type CrmEmailThread = z.infer<typeof CrmEmailThreadSchema>;

export const CrmEmailThreadsResponseSchema = z.strictObject({
  threads: z.array(CrmEmailThreadSchema).max(CRM_EMAIL_THREADS_PAGE_SIZE),
  /** More conversations than shown (older ones). */
  truncated: z.boolean(),
});
export type CrmEmailThreadsResponse = z.infer<typeof CrmEmailThreadsResponseSchema>;
