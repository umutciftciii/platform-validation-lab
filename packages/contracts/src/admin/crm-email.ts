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
 * - CRM R3 (DP-353, ADR-032 D18): the mailbox's owner reads its received and sent e-mails here,
 *   writes a new e-mail or a reply and sends it through the provider from their own mailbox
 *   (`mailbox:connect` there and `crm:manage` on its site). An e-mail is shown as sent only once
 *   the provider accepted it; a failed send keeps its text and can be sent again. The sent copy
 *   is a CRM e-mail like a synchronised one (linked to the record it was written from). Logging an
 *   e-mail by hand (CRM-4) stays a separate action that sends nothing. No campaigns, automatic
 *   replies, attachments or open/click tracking.
 */
import { z } from "zod";
import { EmailSchema, UuidSchema } from "../auth/common.js";

const IsoDate = z.iso.datetime({ offset: true });
const SiteKey = z.enum(["BV", "CORPORATE"]);

export const ADMIN_CRM_EMAIL_API = "/api/v1/admin/crm/email";
/** The module's key in the IAM catalogue and the Owner Console. */
export const EMAIL_TRACKING_MODULE = "email_tracking";
/** The admin page the providers send the browser back to (registered as the redirect URI). */
export const CRM_EMAIL_CALLBACK_PATH = "/crm/email/callback";

export const CRM_EMAIL_THREADS_PAGE_SIZE = 30;
/** CRM R3: messages per page of the inbox and sent lists; sends per page of the outbox. */
export const CRM_EMAIL_FOLDER_PAGE_SIZE = 30;
export const CRM_EMAIL_OUTBOX_PAGE_SIZE = 50;
/** CRM R3: limits of an e-mail written in the CRM. */
export const CRM_EMAIL_SEND_LIMITS = {
  recipients: 100,
  subject: 998,
  bodyText: 100_000,
} as const;
/** CRM R3: attempts of one send (the first and the retries). */
export const CRM_EMAIL_SEND_ATTEMPTS = 5;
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
  /** CRM R3: the last consent granted sending (else the owner approves again to send). */
  sendScope: z.boolean(),
});
export type CrmMailbox = z.infer<typeof CrmMailboxSchema>;

export const CrmEmailProviderStateSchema = z.strictObject({
  provider: CrmMailboxProviderSchema,
  /** The OAuth application (client id and secret) is configured for this deployment. */
  configured: z.boolean(),
  /**
   * CRM R3: the variables a live deployment still needs for it (names, never values).
   * EMAIL-SETUP E1: filled only for the system owner (the platform's OAuth set-up is never shown
   * to ordinary staff); everyone else gets [] and `reason`.
   */
  missing: z.array(z.string()),
  /**
   * EMAIL-SETUP E1: why it cannot be chosen, as a code the console words for staff (no variable
   * names): `not_configured` (no OAuth client), `setup_problem` (the deployment's set-up is
   * wrong), `off` (synchronisation not set up in this deployment); null when configured.
   */
  reason: z.enum(["not_configured", "setup_problem", "off"]).nullable(),
});

/** CRM R3: a configuration problem of the deployment (the variable's name, never its value). */
export const CrmEmailSetupProblemSchema = z.strictObject({
  code: z.enum(["invalid", "missing", "reused", "incomplete", "malformed"]),
  variable: z.string(),
});
export type CrmEmailSetupProblem = z.infer<typeof CrmEmailSetupProblemSchema>;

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
  /**
   * CRM R3: the deployment's set-up, told apart from the module switch: the module is on (this
   * page answers at all), but the operator layer below may still be missing or wrong.
   */
  setup: z.strictObject({
    /** Transport not off, no problem, at least one provider configured. */
    ready: z.boolean(),
    /** EMAIL-SETUP E1: the system owner only ([] for everyone else). */
    problems: z.array(CrmEmailSetupProblemSchema),
    /**
     * The redirect URI to register with both OAuth applications. EMAIL-SETUP E1: the system
     * owner only (null for everyone else; the owner sees it under System administration).
     */
    redirectUri: z.string().nullable(),
    /**
     * EMAIL-SETUP E1: the caller manages the platform's OAuth set-up (the system owner: System
     * administration → E-mail integrations), so the page may link there.
     */
    canManageSetup: z.boolean(),
    /** Sending is limited to an allow-list of addresses / domains (DP_EMAIL_SEND_ALLOWLIST). */
    sendRestricted: z.boolean(),
  }),
  /** CRM R3: the caller's sends that failed and wait for a retry (at most 100 counted). */
  failedSends: z.number().int().nonnegative(),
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

// --- CRM R3 (DP-353, ADR-032 D18): folders, writing and sending ---------------------------------

/** The owner's view of their mailboxes: received or sent e-mails (linked or not). */
export const CrmEmailFolderSchema = z.enum(["inbox", "sent"]);
export type CrmEmailFolder = z.infer<typeof CrmEmailFolderSchema>;

export const CrmEmailFolderResponseSchema = z.strictObject({
  items: z.array(
    z.strictObject({
      message: CrmEmailMessageSummarySchema,
      /** Linked (confirmed) to a person or company. */
      linked: z.boolean(),
      /** Suggestions waiting for staff (an address several records share, a domain). */
      suggestions: z.number().int().nonnegative(),
      /** Sent from the CRM (not only found by the sync). */
      sentFromCrm: z.boolean(),
    }),
  ),
  nextCursor: z.string().nullable(),
});
export type CrmEmailFolderResponse = z.infer<typeof CrmEmailFolderResponseSchema>;

export const CRM_EMAIL_OUTBOUND_STATUSES = ["SENDING", "SENT", "FAILED"] as const;
export const CrmEmailOutboundStatusSchema = z.enum(CRM_EMAIL_OUTBOUND_STATUSES);
export type CrmEmailOutboundStatus = z.infer<typeof CrmEmailOutboundStatusSchema>;

/** A sending mailbox the author may choose (their own; why not, when it cannot send). */
export const CrmEmailSenderSchema = z.strictObject({
  id: UuidSchema,
  address: z.string(),
  provider: CrmMailboxProviderSchema,
  /** null: sends; else why not (approve again for sending, reconnect). */
  blocked: z.enum(["send_scope_missing", "mailbox_unavailable"]).nullable(),
});
export type CrmEmailSender = z.infer<typeof CrmEmailSenderSchema>;

export const CrmEmailOutboundSchema = z.strictObject({
  id: UuidSchema,
  siteKey: SiteKey,
  status: CrmEmailOutboundStatusSchema,
  mailbox: z.strictObject({
    id: UuidSchema,
    address: z.string(),
    provider: CrmMailboxProviderSchema,
  }),
  to: z.array(z.string()),
  cc: z.array(z.string()),
  subject: z.string(),
  bodyText: z.string(),
  person: z.strictObject({ id: UuidSchema, displayName: z.string().nullable() }).nullable(),
  company: z.strictObject({ id: UuidSchema, name: z.string() }).nullable(),
  replyToMessageId: UuidSchema.nullable(),
  /** The stored copy once SENT (the e-mail's page). */
  messageId: UuidSchema.nullable(),
  attempts: z.number().int().nonnegative(),
  /** A reason code (`message_rejected`, `timeout`, …), never a provider message. */
  lastErrorCode: z.string().nullable(),
  /**
   * The provider may have sent it although no answer came (timeout, network, 5xx): check the
   * mailbox's Sent folder before sending again; the sync marks it sent when it finds the copy.
   */
  outcomeUncertain: z.boolean(),
  /** May be sent again now (FAILED, not refused for good, attempts left; or stuck SENDING). */
  retryable: z.boolean(),
  createdAt: IsoDate,
  lastAttemptAt: IsoDate.nullable(),
  sentAt: IsoDate.nullable(),
});
export type CrmEmailOutbound = z.infer<typeof CrmEmailOutboundSchema>;

export const CrmEmailOutboxResponseSchema = z.strictObject({
  items: z.array(CrmEmailOutboundSchema).max(CRM_EMAIL_OUTBOX_PAGE_SIZE),
});
export type CrmEmailOutboxResponse = z.infer<typeof CrmEmailOutboxResponseSchema>;

/**
 * What the compose form starts from: the sending mailboxes of the record's site, the recipients
 * filled from the record (a person's e-mail, a company's general e-mail) or from the e-mail
 * answered (its sender; "reply all" adds the others), the subject ("Re: …") and the quoted text.
 */
export const CrmEmailComposeResponseSchema = z.strictObject({
  siteId: UuidSchema,
  siteKey: SiteKey,
  senders: z.array(CrmEmailSenderSchema),
  to: z.array(z.string()),
  cc: z.array(z.string()),
  subject: z.string(),
  /** Text to put under the reply (quoted), or "". */
  quote: z.string(),
  person: z.strictObject({ id: UuidSchema, displayName: z.string().nullable() }).nullable(),
  company: z.strictObject({ id: UuidSchema, name: z.string() }).nullable(),
  replyTo: z
    .strictObject({ id: UuidSchema, subject: z.string(), mailboxId: UuidSchema })
    .nullable(),
  /** The record has no e-mail address to fill in (the author types one). */
  noAddress: z.boolean(),
  /** Sending is limited to an allow-list in this deployment. */
  sendRestricted: z.boolean(),
});
export type CrmEmailComposeResponse = z.infer<typeof CrmEmailComposeResponseSchema>;

const SendAddress = EmailSchema;
const NoLineBreak = /^[^\r\n]*$/;

export const CrmEmailSendInputSchema = z
  .strictObject({
    /** The compose form's own id: submitting it again is the same send. */
    clientKey: UuidSchema,
    mailboxId: UuidSchema,
    to: z.array(SendAddress).min(1).max(CRM_EMAIL_SEND_LIMITS.recipients),
    cc: z.array(SendAddress).max(CRM_EMAIL_SEND_LIMITS.recipients).default([]),
    subject: z.string().trim().max(CRM_EMAIL_SEND_LIMITS.subject).regex(NoLineBreak),
    bodyText: z.string().min(1).max(CRM_EMAIL_SEND_LIMITS.bodyText),
    replyToMessageId: UuidSchema.optional(),
    personId: UuidSchema.optional(),
    companyId: UuidSchema.optional(),
  })
  .refine((v) => !(v.personId && v.companyId), { path: ["companyId"], message: "one record" })
  .refine((v) => v.to.length + v.cc.length <= CRM_EMAIL_SEND_LIMITS.recipients, {
    path: ["cc"],
    message: "too many recipients",
  });
export type CrmEmailSendInput = z.input<typeof CrmEmailSendInputSchema>;

export const CrmEmailSendResponseSchema = z.strictObject({
  /** sent: the provider accepted it; failed: refused or no answer (see the send); existing: the
   * same compose form was already submitted (that send, unchanged). */
  outcome: z.enum(["sent", "failed", "existing"]),
  outbound: CrmEmailOutboundSchema,
});
export type CrmEmailSendResponse = z.infer<typeof CrmEmailSendResponseSchema>;

// --- EMAIL-SETUP E1 (DP-368, ADR-032 D20): a new person from an e-mail --------------------------

/**
 * `POST /api/v1/admin/crm/email/messages/:id/person`: creates a person on the e-mail's site with
 * its counterpart's address (the sender of a received e-mail, the first recipient of a sent one)
 * and links the e-mail to them (STAFF). A possible duplicate answers 409 `possible_duplicate`
 * until `confirmDistinct` (as creating a person by hand, CRM-5).
 */
export const CrmEmailPersonCreateInputSchema = z
  .strictObject({
    firstName: z
      .string()
      .trim()
      .max(100)
      .regex(/^[^\r\n]*$/)
      .optional(),
    lastName: z
      .string()
      .trim()
      .max(100)
      .regex(/^[^\r\n]*$/)
      .optional(),
    companyId: UuidSchema.optional(),
    confirmDistinct: z.boolean().optional(),
  })
  .refine((v) => Boolean(v.firstName || v.lastName), {
    path: ["firstName"],
    message: "a first or last name is required",
  });
export type CrmEmailPersonCreateInput = z.input<typeof CrmEmailPersonCreateInputSchema>;

export const CrmEmailPersonCreatedResponseSchema = z.strictObject({
  person: z.strictObject({ id: UuidSchema, displayName: z.string().nullable() }),
  links: z.array(CrmEmailLinkSchema),
});
export type CrmEmailPersonCreatedResponse = z.infer<typeof CrmEmailPersonCreatedResponseSchema>;
