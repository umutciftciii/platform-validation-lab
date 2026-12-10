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
 * - EMAIL-SETUP E2 (DP-373, ADR-032 D21): any other mail service (IMAP / SMTP) is connected with
 *   the account's user name and (app) password: the address first (settings found automatically
 *   where possible), the server settings editable, "test the connection" separate from "connect".
 *   The password is stored encrypted like the OAuth tokens and never shown again. Such a mailbox
 *   has the same inbox, sent folder, sending, linking and review as a Gmail or Microsoft one.
 */
import { z } from "zod";
import { EmailSchema, UuidSchema } from "../auth/common.js";
import {
  LIST_PAGE_SIZES,
  ListPageSchema,
  ListPageSizeSchema,
  ListPaginationSchema,
} from "./list-paging.js";

const IsoDate = z.iso.datetime({ offset: true });

/**
 * DP-391 (ADR-032 D24): the platform's send policy (email-send-policy.ts). TEST: only allowed
 * addresses and domains receive mail (the default); LIVE: any valid address.
 */
export const EMAIL_SEND_MODES = ["TEST", "LIVE"] as const;
export const EmailSendModeSchema = z.enum(EMAIL_SEND_MODES);
export type EmailSendMode = z.infer<typeof EmailSendModeSchema>;

/**
 * EMAIL-SETUP E3 (ADR-032 D23): the history period chosen when a mailbox is connected (days).
 * New mailboxes default to 7; mailboxes connected before E3 keep the deployment's setting.
 */
export const CRM_EMAIL_HISTORY_DAYS = [7, 30, 90] as const;
export const CrmEmailHistoryDaysSchema = z.union([z.literal(7), z.literal(30), z.literal(90)]);
export type CrmEmailHistoryDays = z.infer<typeof CrmEmailHistoryDaysSchema>;
export const CRM_EMAIL_DEFAULT_HISTORY_DAYS: CrmEmailHistoryDays = 7;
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
/**
 * DP-393: the folder counters count at most this many (one more is counted, so the console can
 * say "100+" / "1000+" instead of a number that looks exact).
 */
export const CRM_EMAIL_REVIEW_COUNT_MAX = 100;
export const CRM_EMAIL_UNREAD_COUNT_MAX = 1000;
/** Characters of a message's text shown in lists and the timeline. */
export const CRM_EMAIL_SNIPPET_MAX = 280;

/**
 * EMAIL-SETUP E2 (DP-373, ADR-032 D21): `IMAP` is any other mail service (cPanel / Plesk hosting,
 * Zoho Mail, a hosting company's business mail, an own server), connected with the account's
 * user name and (app) password over IMAP (reading) and SMTP (sending). Gmail and Microsoft 365
 * keep their OAuth consent (`CRM_OAUTH_MAILBOX_PROVIDERS`).
 */
export const CRM_MAILBOX_PROVIDERS = ["GMAIL", "MICROSOFT", "IMAP"] as const;
export const CrmMailboxProviderSchema = z.enum(CRM_MAILBOX_PROVIDERS);
export type CrmMailboxProvider = z.infer<typeof CrmMailboxProviderSchema>;
/** The providers connected through an OAuth consent page (Gmail, Microsoft 365). */
export const CRM_OAUTH_MAILBOX_PROVIDERS = ["GMAIL", "MICROSOFT"] as const;
export const CrmOAuthMailboxProviderSchema = z.enum(CRM_OAUTH_MAILBOX_PROVIDERS);
export type CrmOAuthMailboxProvider = z.infer<typeof CrmOAuthMailboxProviderSchema>;

// --- EMAIL-SETUP E2 (DP-373, ADR-032 D21): IMAP / SMTP mailboxes --------------------------------

/** `tls`: TLS from the first byte (IMAPS 993, SMTPS 465); `starttls`: upgraded before login. */
export const CRM_MAIL_SECURITY = ["tls", "starttls"] as const;
export const CrmMailSecuritySchema = z.enum(CRM_MAIL_SECURITY);
export type CrmMailSecurity = z.infer<typeof CrmMailSecuritySchema>;

/**
 * The ports a mail server may be reached on, with the security each allows. Nothing else: the
 * API never opens a connection to an arbitrary port (no SSRF through the settings form), never
 * without TLS and never with an unverified certificate.
 */
export const CRM_IMAP_PORTS: Readonly<Record<number, readonly CrmMailSecurity[]>> = {
  993: ["tls"],
  143: ["starttls"],
};
export const CRM_SMTP_PORTS: Readonly<Record<number, readonly CrmMailSecurity[]>> = {
  465: ["tls"],
  587: ["starttls"],
  25: ["starttls"],
  2525: ["tls", "starttls"],
};

/** A DNS host name (no IP literal, at least two labels, lower case); checked again by the API. */
export const CrmMailHostSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(/^(?=.{3,253}$)(?:(?!-)[a-z0-9-]{1,63}(?<!-)\.)+(?!-)[a-z0-9-]{2,63}(?<!-)$/)
  .refine((h) => !/^[0-9.]+$/.test(h), { message: "a host name, not an IP address" });

const endpoint = (ports: Readonly<Record<number, readonly CrmMailSecurity[]>>) =>
  z
    .strictObject({
      host: CrmMailHostSchema,
      port: z.number().int().min(1).max(65_535),
      security: CrmMailSecuritySchema,
    })
    .refine((e) => (ports[e.port] ?? []).includes(e.security), {
      path: ["port"],
      message: "port_not_allowed",
    });
export const CrmImapEndpointSchema = endpoint(CRM_IMAP_PORTS);
export const CrmSmtpEndpointSchema = endpoint(CRM_SMTP_PORTS);
export type CrmMailEndpoint = z.infer<typeof CrmImapEndpointSchema>;

/**
 * Where a sent e-mail's copy comes from: `append` — the platform saves it in the Sent folder
 * over IMAP (only when no copy with its Message-ID is there yet); `provider` — the mail service
 * saves SMTP mail itself (Gmail-like), nothing is appended.
 */
export const CrmSentCopySchema = z.enum(["append", "provider"]);
export type CrmSentCopy = z.infer<typeof CrmSentCopySchema>;

/** The server settings of an IMAP mailbox as shown to its owner (no password, ever). */
export const CrmMailboxServerSchema = z.strictObject({
  imap: CrmImapEndpointSchema,
  smtp: CrmSmtpEndpointSchema,
  username: z.string(),
  senderName: z.string().nullable(),
  sentCopy: CrmSentCopySchema,
});
export type CrmMailboxServer = z.infer<typeof CrmMailboxServerSchema>;

/** `POST /api/v1/admin/crm/email/imap/discover`: the settings found for an address. */
export const CrmImapDiscoverInputSchema = z.strictObject({
  siteId: UuidSchema,
  address: EmailSchema,
});
export type CrmImapDiscoverInput = z.input<typeof CrmImapDiscoverInputSchema>;

/**
 * How the settings were found: `known` (the platform's list of mail services), `autoconfig`
 * (the domain's own autoconfig file), `ispdb` (the Thunderbird ISP database; only the domain is
 * sent), `dns_srv` (RFC 6186 / 8314 SRV records), `mx` (the domain's mail exchanger names a known
 * service or a host of the domain itself), `none` (the owner enters them).
 */
export const CrmImapDiscoverySourceSchema = z.enum([
  "known",
  "autoconfig",
  "ispdb",
  "dns_srv",
  "mx",
  "none",
]);
export type CrmImapDiscoverySource = z.infer<typeof CrmImapDiscoverySourceSchema>;

export const CrmImapDiscoverResponseSchema = z.strictObject({
  source: CrmImapDiscoverySourceSchema,
  /** A known service's name ("Zoho Mail", …), else null. */
  serviceName: z.string().nullable(),
  imap: CrmImapEndpointSchema.nullable(),
  smtp: CrmSmtpEndpointSchema.nullable(),
  /** The user name the service expects (the address, or its local part). */
  username: z.string(),
  sentCopy: CrmSentCopySchema,
  /**
   * A hint the console words: `use_gmail` / `use_microsoft` (that address belongs to Gmail or
   * Microsoft 365: connect it with its own button), `app_password` (the service needs an app
   * password when two-step verification is on).
   */
  hint: z.enum(["use_gmail", "use_microsoft", "app_password"]).nullable(),
});
export type CrmImapDiscoverResponse = z.infer<typeof CrmImapDiscoverResponseSchema>;

/**
 * `POST …/imap/test` (checks, stores nothing) and `POST …/imap/connect` (checks, then connects or
 * updates). `mailboxId`: change the settings of one's own IMAP mailbox (also to reconnect it);
 * without `password` its stored password is kept (it is never shown again).
 */
export const CrmImapSettingsInputSchema = z.strictObject({
  siteId: UuidSchema,
  address: EmailSchema,
  username: z
    .string()
    .trim()
    .min(1)
    .max(320)
    // eslint-disable-next-line no-control-regex -- control characters are what is refused here
    .regex(/^[^\s\u0000-\u001f\u007f]+$/),
  password: z
    .string()
    .min(1)
    .max(1024)
    // eslint-disable-next-line no-control-regex -- control characters are what is refused here
    .regex(/^[^\r\n\u0000]+$/)
    .optional(),
  imap: CrmImapEndpointSchema,
  smtp: CrmSmtpEndpointSchema,
  senderName: z
    .string()
    .trim()
    .max(120)
    // eslint-disable-next-line no-control-regex -- control characters are what is refused here
    .regex(/^[^\r\n<>"\u0000-\u001f\u007f]*$/)
    .nullable()
    .optional(),
  sentCopy: CrmSentCopySchema.default("append"),
  /** How the settings were found (the discovery's answer), else they were typed: audit only. */
  source: CrmImapDiscoverySourceSchema.optional(),
  mailboxId: UuidSchema.optional(),
  /** EMAIL-SETUP E3: the history period of a new (or reconnected) mailbox; see the OAuth input. */
  historyDays: CrmEmailHistoryDaysSchema.optional(),
});
export type CrmImapSettingsInput = z.input<typeof CrmImapSettingsInputSchema>;

/**
 * Reason codes of a check (the console words them; never a server's own text):
 * `auth_failed` (user name or password refused), `connection_refused`, `host_not_found`,
 * `timeout`, `certificate_invalid` (expired, self-signed, wrong name), `tls_required` (the server
 * offers no STARTTLS), `server_not_allowed` (a private, local or reserved address), `network_error`,
 * `sender_refused` (the SMTP server refuses the address as sender), `bad_response`.
 */
export const CrmImapCheckSchema = z.strictObject({
  ok: z.boolean(),
  code: z.string().nullable(),
});
export const CrmImapTestResponseSchema = z.strictObject({
  ok: z.boolean(),
  imap: CrmImapCheckSchema,
  smtp: CrmImapCheckSchema,
});
export type CrmImapTestResponse = z.infer<typeof CrmImapTestResponseSchema>;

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

/**
 * EMAIL-SETUP E3: where the two synchronisation streams of a mailbox are. `current` is new mail
 * (independent of the history scan); `history` is the chosen period behind it. `percent` only
 * when the provider tells the total reliably (IMAP); otherwise the console shows the count and
 * the dates reached. `quota`: the provider asked to wait (not an error; no new consent).
 */
export const CrmMailboxSyncSchema = z.strictObject({
  current: z.strictObject({
    /** The current stream has fixed its position (new mail is followed). */
    started: z.boolean(),
    lastSuccessAt: IsoDate.nullable(),
  }),
  history: z.strictObject({
    /** none: no scan (yet, or connected before E3 and already complete). */
    state: z.enum(["none", "running", "done"]),
    /** The period in days (the deployment's setting for mailboxes connected before E3). */
    windowDays: z.number().int().positive(),
    /** The period was chosen at connection (else the deployment's setting applies). */
    windowChosen: z.boolean(),
    from: IsoDate.nullable(),
    until: IsoDate.nullable(),
    processed: z.number().int().nonnegative(),
    total: z.number().int().nonnegative().nullable(),
    percent: z.number().int().min(0).max(100).nullable(),
    /** The oldest send time the scan has examined. */
    reachedAt: IsoDate.nullable(),
    lastSuccessAt: IsoDate.nullable(),
  }),
  quota: z.strictObject({
    waiting: z.boolean(),
    until: IsoDate.nullable(),
    /** The provider's reason code (rateLimitExceeded, …), never its message. */
    reason: z.string().nullable(),
  }),
});
export type CrmMailboxSync = z.infer<typeof CrmMailboxSyncSchema>;

/**
 * P0 CRM EMAIL PRIVACY (ADR-032 D27): PERSONAL — only the owner reads its messages, linked or not
 * (linking is not access); SHARED — a company mailbox: its linked messages are readable by staff
 * with email:read and crm:read on the site. Set by email_admin:manage only.
 */
export const CrmMailboxScopeSchema = z.enum(["PERSONAL", "SHARED"]);
export type CrmMailboxScope = z.infer<typeof CrmMailboxScopeSchema>;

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
  /** ADR-032 D27: personal (owner only) or shared (linked messages for the site's readers). */
  scope: CrmMailboxScopeSchema,
  /** ADR-032 D27: the caller may change the scope (email_admin:manage on its site). */
  canChangeScope: z.boolean(),
  /** Optimistic lock of the scope change (0 for a mailbox never changed). */
  version: z.number().int().nonnegative(),
  /** CRM R3: the last consent granted sending (else the owner approves again to send). */
  sendScope: z.boolean(),
  /**
   * DP-392 (ADR-032 D25): read states the owner changes in the CRM are also set at the provider
   * (the last consent covers it: gmail.modify / Mail.ReadWrite; IMAP always). False: they stay
   * in the CRM until the owner approves again with read synchronisation.
   */
  readScope: z.boolean(),
  /** EMAIL-SETUP E2: an IMAP mailbox's server settings, for its owner only (else null). */
  server: CrmMailboxServerSchema.nullable(),
  /** EMAIL-SETUP E3: the synchronisation streams. */
  sync: CrmMailboxSyncSchema,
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
  /**
   * Unlinked or suggested messages waiting in the caller's mailboxes. DP-393: at most
   * CRM_EMAIL_REVIEW_COUNT_MAX + 1 counted (more than the maximum: the console shows "100+").
   */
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
    /**
     * Sending is limited to allowed addresses / domains. DP-391: true exactly when `sendMode` is
     * TEST (kept for existing callers).
     */
    sendRestricted: z.boolean(),
    /** DP-391: the platform's send policy (TEST: allowed recipients only; LIVE: any). */
    sendMode: EmailSendModeSchema,
  }),
  /** CRM R3: the caller's sends that failed and wait for a retry (at most 100 counted). */
  failedSends: z.number().int().nonnegative(),
  /**
   * DP-391: unread received e-mails in the caller's mailboxes. DP-393: at most
   * CRM_EMAIL_UNREAD_COUNT_MAX + 1 counted (the console shows "1000+").
   */
  unreadCount: z.number().int().nonnegative(),
});
export type CrmEmailOverviewResponse = z.infer<typeof CrmEmailOverviewResponseSchema>;

export const CrmEmailConnectInputSchema = z.strictObject({
  siteId: UuidSchema,
  /** EMAIL-SETUP E2: OAuth providers only (an IMAP mailbox is connected with its settings). */
  provider: CrmOAuthMailboxProviderSchema,
  /**
   * EMAIL-SETUP E3: the history period to scan (7 by default for a new mailbox). Left out when
   * approving an existing mailbox again: its period is kept.
   */
  historyDays: CrmEmailHistoryDaysSchema.optional(),
  /**
   * DP-392: also ask for the permission to change the read state at the provider (Gmail
   * gmail.modify, Microsoft Mail.ReadWrite). Never added to an existing consent without this.
   */
  readSync: z.boolean().optional(),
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

/** EMAIL-SETUP E2: `POST …/imap/connect` — `updated`: the settings of a working mailbox changed. */
export const CrmImapConnectResponseSchema = z.strictObject({
  outcome: z.enum(["connected", "reconnected", "updated"]),
  mailbox: CrmMailboxSchema,
});
export type CrmImapConnectResponse = z.infer<typeof CrmImapConnectResponseSchema>;

export const CrmMailboxResponseSchema = z.strictObject({ mailbox: CrmMailboxSchema });

/** ADR-032 D27: `POST /api/v1/admin/crm/email/mailboxes/:id/scope` (email_admin:manage). */
export const CrmMailboxScopeInputSchema = z.strictObject({
  scope: CrmMailboxScopeSchema,
  version: z.number().int().nonnegative(),
});
export type CrmMailboxScopeInput = z.infer<typeof CrmMailboxScopeInputSchema>;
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
  /**
   * As seen from the mailbox it was found in (received or sent). DP-393: from the copy named by
   * `mailboxId` — an e-mail sent from one of the caller's mailboxes to another is received in
   * the Inbox and sent in Sent.
   */
  direction: z.enum(["INBOUND", "OUTBOUND"]),
  /** DP-393: the caller's mailbox whose copy this view is of (null: not in their mailboxes). */
  mailboxId: UuidSchema.nullable(),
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

/** DP-392 (ADR-032 D25): what became of a read change at the provider (null: nothing waits). */
export const CrmEmailReadSyncSchema = z.enum(["PENDING", "FAILED", "NO_PERMISSION", "UNSUPPORTED"]);
export type CrmEmailReadSync = z.infer<typeof CrmEmailReadSyncSchema>;

/** DP-392 / DP-393: one copy of the e-mail in one of the caller's own mailboxes. */
export const CrmEmailCopySchema = z.strictObject({
  mailboxId: UuidSchema,
  address: z.string(),
  provider: CrmMailboxProviderSchema,
  /** Received in this mailbox or sent from it. */
  direction: z.enum(["INBOUND", "OUTBOUND"]),
  /** Received copies: read in the CRM (null for sent copies). */
  read: z.boolean().nullable(),
  /** The last change of the CRM at the provider (null: nothing waits or failed). */
  readSync: CrmEmailReadSyncSchema.nullable(),
  /** A reason code of FAILED / NO_PERMISSION (`permission_denied`, `not_found`, …). */
  readSyncError: z.string().nullable(),
  /** The mailbox's consent covers the read state (see CrmMailbox.readScope). */
  readScope: z.boolean(),
});
export type CrmEmailCopy = z.infer<typeof CrmEmailCopySchema>;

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
  /** DP-392 / DP-393: the copies in the caller's own mailboxes (received ones first). */
  copies: z.array(CrmEmailCopySchema),
  /** The copy this view is of (`message.mailboxId`; null: not in the caller's mailboxes). */
  copy: CrmEmailCopySchema.nullable(),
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
      /**
       * DP-391: a received e-mail not opened in the CRM yet. E-mails sent before the mailbox was
       * connected (its history scan) count as read; sent e-mails are never unread.
       */
      unread: z.boolean(),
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

/**
 * UX-SCALE-3 (DP-506): `page` / `pageSize` (25 / 50 / 100) page the caller's sends, newest first,
 * with the pagination and the number of failed sends; without them the answer is the newest
 * CRM_EMAIL_OUTBOX_PAGE_SIZE sends as before.
 */
export const CrmEmailOutboxQuerySchema = z.strictObject({
  page: ListPageSchema,
  pageSize: ListPageSizeSchema,
});
export const CrmEmailOutboxResponseSchema = z.strictObject({
  items: z
    .array(CrmEmailOutboundSchema)
    .max(Math.max(CRM_EMAIL_OUTBOX_PAGE_SIZE, ...LIST_PAGE_SIZES)),
  /** UX-SCALE-3: a paged request only. */
  pagination: ListPaginationSchema.optional(),
  /** UX-SCALE-3: the caller's failed sends among all of them (a paged request only). */
  failed: z.number().int().min(0).optional(),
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
  /**
   * DP-393: the e-mail answered is in several of the caller's own mailboxes and no copy was named
   * (`mailboxId`): the author chooses which copy to answer (nothing is filled in until then).
   * Empty otherwise.
   */
  replyCopies: z.array(
    z.strictObject({
      mailboxId: UuidSchema,
      address: z.string(),
      direction: z.enum(["INBOUND", "OUTBOUND"]),
    }),
  ),
  /**
   * DP-393: no recipient could be chosen safely — everyone the reply could go to is one of the
   * caller's own addresses (an e-mail between their own mailboxes). "To" is left empty and these
   * are offered for the author to choose (`own`: the caller's own address). Empty otherwise.
   */
  recipientChoices: z.array(z.strictObject({ address: z.string(), own: z.boolean() })),
  /** The record has no e-mail address to fill in (the author types one). */
  noAddress: z.boolean(),
  /** Sending is limited to an allow-list in this deployment (DP-391: `sendMode` TEST). */
  sendRestricted: z.boolean(),
  /** DP-391: the platform's send policy. */
  sendMode: EmailSendModeSchema,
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

// --- DP-391 (ADR-032 D24): read state ------------------------------------------------------------

/**
 * `POST /api/v1/admin/crm/email/messages/:id/read`: the caller opened a received e-mail in the
 * CRM, or marks it read / unread. DP-392 (ADR-032 D25): only the copy in `mailboxId` (one of the
 * caller's own mailboxes) changes — never another mailbox's or another person's — and the change
 * is sent to the provider when the mailbox's consent covers it (`copy.readSync`).
 */
export const CrmEmailReadInputSchema = z.strictObject({
  mailboxId: UuidSchema,
  /** true: read (default); false: unread. */
  read: z.boolean().default(true),
});
export type CrmEmailReadInput = z.input<typeof CrmEmailReadInputSchema>;

export const CrmEmailReadResponseSchema = z.strictObject({
  /** unchanged: the copy already had that state (and nothing failed to retry). */
  outcome: z.enum(["updated", "unchanged"]),
  /** Copies changed now (0 or 1; kept for DP-391 callers). */
  updated: z.number().int().min(0).max(1),
  copy: CrmEmailCopySchema,
});
export type CrmEmailReadResponse = z.infer<typeof CrmEmailReadResponseSchema>;
