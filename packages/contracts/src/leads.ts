/**
 * Lead-gated document downloads (DP-042, DP-043; ADR-016). Shared by the API, the public sites
 * and the admin console.
 *
 * - A visitor asks for a `LEAD_REQUIRED` document with a short form: name, company, work e-mail
 *   and country. The privacy notice must be confirmed; marketing consent is a separate, optional,
 *   unticked box. Both texts are versioned here; the API refuses a version it does not know and
 *   stores the version and the SHA-256 of the exact text with every request (consent evidence).
 * - The request answers a short-lived download grant (15 minutes, at most 3 downloads) whose token
 *   only the site's server sees; it travels to the API in `X-DP-Download-Grant`, never in a URL.
 * - Leads are customer data: the admin reads them only with `lead:read` on the lead's site.
 */
import { z } from "zod";
import { EmailSchema, UuidSchema } from "./auth/common.js";
import { DocumentTypeSchema } from "./admin/catalog-documents.js";
import { LocaleTagSchema } from "./site-locales.js";

const IsoDate = z.iso.datetime({ offset: true });

export const PUBLIC_LEADS_API = "/api/v1/public/leads";
export const ADMIN_LEADS_API = "/api/v1/admin/leads";

/** Header that carries a download grant from the site's server to the API. */
export const DOWNLOAD_GRANT_HEADER = "X-DP-Download-Grant";
export const DOWNLOAD_GRANT_TTL_MINUTES = 15;
export const DOWNLOAD_GRANT_MAX_DOWNLOADS = 3;

/**
 * Required information (GDPR Art. 13), not consent. Changing the text needs a new version; the
 * API refuses requests that name an older one (the site then offers the current text, DP-095
 * D-T7), so stored evidence always matches a known text. The version names the language
 * (D-T6): a later language is its own version and hash.
 *
 * `final: false` (DP-095 D-T3): the wording is approved, but it is not final while the controller
 * details of D-T2 are missing (`privacyBlockers()`); it is not published in production until then.
 */
export const LEAD_PRIVACY_NOTICE = {
  version: "2026-11-12.en",
  final: false,
  text:
    "Dream Petroleum B.V. uses your name, company, work e-mail and country to send you this " +
    "document, to keep a record of which document we provided, and to follow up on your " +
    "request. We do this on the basis of our legitimate interest in answering business " +
    "enquiries. The PDF you receive is marked with your name, your company and a request " +
    "reference. We keep these details for 24 months after your last request or your last " +
    "activity under a marketing consent, then anonymise them. You can ask to see, correct or " +
    "delete them, or object to this use, as explained in our Privacy Policy.",
} as const;

/**
 * Optional, separate marketing consent (never required for a download, never pre-ticked). No
 * marketing e-mail is sent before DP-097 (one-click unsubscribe, withdrawal record) is live.
 */
export const LEAD_MARKETING_CONSENT = {
  version: "2026-11-12.en",
  final: true,
  text:
    "Yes, Dream Petroleum B.V. may e-mail me occasional news about its products and technical " +
    "updates. I can withdraw this at any time with the link in every e-mail or as explained in " +
    "the Privacy Policy.",
} as const;

/**
 * DP-151: required information for the contact form (GDPR Art. 13), not consent: shown next to
 * the form with a link to the Privacy Policy, never as a box to tick. Same rules as the document
 * notice: a new wording is a new version, older texts go to the archive. A draft
 * until Dream Petroleum (or its DPO) approves it (`final: false` blocks production publication,
 * `privacyBlockers()`).
 */
export const LEAD_CONTACT_NOTICE = {
  version: "2026-11-13.en",
  final: false,
  text:
    "Dream Petroleum B.V. uses your name, company, e-mail, country, your message and, if you give " +
    "it, your phone number to answer your enquiry and to keep a record of it. We do this on the " +
    "basis of our legitimate interest in answering business enquiries. We keep these details for " +
    "24 months after your last message or request, then anonymise them. You can ask to see, " +
    "correct or delete them, or object to this use, as explained in our Privacy Policy.",
} as const;

/**
 * Earlier texts, kept so the version and SHA-256 stored with an older request can still be
 * checked against the exact words the visitor saw (DP-095 D-T7). Never edit an entry.
 */
export const LEAD_TEXT_ARCHIVE = {
  privacyNotice: [
    {
      version: "2026-11-11",
      text:
        "Dream Petroleum BV uses the details in this form to send you the requested document, to " +
        "keep a record of which document was provided to you, and to follow up on your request. " +
        "The file you receive is marked with your name, company and a request reference. We do not " +
        "sell your details. You can ask us at any time to see or delete them.",
    },
  ],
  marketingConsent: [
    {
      version: "2026-11-11",
      text:
        "Yes, send me occasional e-mails about Dream Petroleum products and technical updates. I can " +
        "unsubscribe at any time.",
    },
  ],
} as const;

/** The current texts of the lead form, as a site serves them to a page that holds older ones. */
export const LeadFormTextsSchema = z.strictObject({
  privacyNotice: z.strictObject({ version: z.string(), text: z.string() }),
  marketingConsent: z.strictObject({ version: z.string(), text: z.string() }),
});
export type LeadFormTexts = z.infer<typeof LeadFormTextsSchema>;

export function currentLeadFormTexts(): LeadFormTexts {
  return {
    privacyNotice: { version: LEAD_PRIVACY_NOTICE.version, text: LEAD_PRIVACY_NOTICE.text },
    marketingConsent: {
      version: LEAD_MARKETING_CONSENT.version,
      text: LEAD_MARKETING_CONSENT.text,
    },
  };
}

/** Error code a site answers its own browser when the form named an older text (D-T7). */
export const LEAD_TEXT_OUTDATED = "LEAD_TEXT_OUTDATED";
export const LEAD_TEXT_FIELDS = ["privacyNoticeVersion", "marketingConsentVersion"] as const;

/**
 * ML-10 (DP-241, ADR-028 D12): the language of a public form. Optional in the input: a site that
 * sends none is an English form, as before (backward compatible). The API accepts a form only in a
 * language that is public on the site and whose legal texts may be offered (legal-texts.ts), and
 * only with that language's current versions: a version of another language is refused
 * (`VALIDATION_FAILED`, rule `locale_mismatch`), an older version of the same language keeps the
 * D-T7 answer (rule `outdated`, the site's LEAD_TEXT_OUTDATED).
 */
export const LEAD_FORM_DEFAULT_LOCALE = "en";
export const LEAD_TEXT_LOCALE_MISMATCH = "locale_mismatch";
/**
 * Error code a site answers its own browser for a `locale_mismatch` (fail closed: the form shows
 * its generic failure; it never swaps in texts of another language by itself).
 */
export const LEAD_TEXT_LOCALE_MISMATCH_CODE = "LEAD_TEXT_LOCALE_MISMATCH";
export const LeadFormLocaleSchema = LocaleTagSchema;

/** ISO 3166-1 alpha-2 codes (249). Names come from Intl.DisplayNames in the UI. */
export const COUNTRY_CODES = [
  "AD",
  "AE",
  "AF",
  "AG",
  "AI",
  "AL",
  "AM",
  "AO",
  "AQ",
  "AR",
  "AS",
  "AT",
  "AU",
  "AW",
  "AX",
  "AZ",
  "BA",
  "BB",
  "BD",
  "BE",
  "BF",
  "BG",
  "BH",
  "BI",
  "BJ",
  "BL",
  "BM",
  "BN",
  "BO",
  "BQ",
  "BR",
  "BS",
  "BT",
  "BV",
  "BW",
  "BY",
  "BZ",
  "CA",
  "CC",
  "CD",
  "CF",
  "CG",
  "CH",
  "CI",
  "CK",
  "CL",
  "CM",
  "CN",
  "CO",
  "CR",
  "CU",
  "CV",
  "CW",
  "CX",
  "CY",
  "CZ",
  "DE",
  "DJ",
  "DK",
  "DM",
  "DO",
  "DZ",
  "EC",
  "EE",
  "EG",
  "EH",
  "ER",
  "ES",
  "ET",
  "FI",
  "FJ",
  "FK",
  "FM",
  "FO",
  "FR",
  "GA",
  "GB",
  "GD",
  "GE",
  "GF",
  "GG",
  "GH",
  "GI",
  "GL",
  "GM",
  "GN",
  "GP",
  "GQ",
  "GR",
  "GS",
  "GT",
  "GU",
  "GW",
  "GY",
  "HK",
  "HM",
  "HN",
  "HR",
  "HT",
  "HU",
  "ID",
  "IE",
  "IL",
  "IM",
  "IN",
  "IO",
  "IQ",
  "IR",
  "IS",
  "IT",
  "JE",
  "JM",
  "JO",
  "JP",
  "KE",
  "KG",
  "KH",
  "KI",
  "KM",
  "KN",
  "KP",
  "KR",
  "KW",
  "KY",
  "KZ",
  "LA",
  "LB",
  "LC",
  "LI",
  "LK",
  "LR",
  "LS",
  "LT",
  "LU",
  "LV",
  "LY",
  "MA",
  "MC",
  "MD",
  "ME",
  "MF",
  "MG",
  "MH",
  "MK",
  "ML",
  "MM",
  "MN",
  "MO",
  "MP",
  "MQ",
  "MR",
  "MS",
  "MT",
  "MU",
  "MV",
  "MW",
  "MX",
  "MY",
  "MZ",
  "NA",
  "NC",
  "NE",
  "NF",
  "NG",
  "NI",
  "NL",
  "NO",
  "NP",
  "NR",
  "NU",
  "NZ",
  "OM",
  "PA",
  "PE",
  "PF",
  "PG",
  "PH",
  "PK",
  "PL",
  "PM",
  "PN",
  "PR",
  "PS",
  "PT",
  "PW",
  "PY",
  "QA",
  "RE",
  "RO",
  "RS",
  "RU",
  "RW",
  "SA",
  "SB",
  "SC",
  "SD",
  "SE",
  "SG",
  "SH",
  "SI",
  "SJ",
  "SK",
  "SL",
  "SM",
  "SN",
  "SO",
  "SR",
  "SS",
  "ST",
  "SV",
  "SX",
  "SY",
  "SZ",
  "TC",
  "TD",
  "TF",
  "TG",
  "TH",
  "TJ",
  "TK",
  "TL",
  "TM",
  "TN",
  "TO",
  "TR",
  "TT",
  "TV",
  "TW",
  "TZ",
  "UA",
  "UG",
  "UM",
  "US",
  "UY",
  "UZ",
  "VA",
  "VC",
  "VE",
  "VG",
  "VI",
  "VN",
  "VU",
  "WF",
  "WS",
  "YE",
  "YT",
  "ZA",
  "ZM",
  "ZW",
] as const;
export const CountryCodeSchema = z.enum(COUNTRY_CODES);
export type CountryCode = z.infer<typeof CountryCodeSchema>;

/**
 * Well-known free-mail domains. Accepted, but the lead is flagged (`freeMailDomain`) so sales can
 * judge (ADR-016 D1; blocking them is an open owner decision, DP-098).
 */
export const FREE_MAIL_DOMAINS: ReadonlySet<string> = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "msn.com",
  "yahoo.com",
  "ymail.com",
  "aol.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "proton.me",
  "protonmail.com",
  "gmx.com",
  "gmx.de",
  "gmx.net",
  "web.de",
  "mail.com",
  "yandex.com",
  "yandex.ru",
  "mail.ru",
  "qq.com",
  "163.com",
  "126.com",
  "zoho.com",
  "hotmail.co.uk",
  "yahoo.co.uk",
  "outlook.de",
  "hotmail.de",
  "yahoo.de",
  "hotmail.fr",
  "yahoo.fr",
  "orange.fr",
  "laposte.net",
  "libero.it",
  "t-online.de",
]);

export function isFreeMailDomain(email: string): boolean {
  const at = email.lastIndexOf("@");
  return at > 0 && FREE_MAIL_DOMAINS.has(email.slice(at + 1).toLowerCase());
}

/** Free text of the form: trimmed, inner whitespace collapsed, no control or angle characters. */
function formText(min: number, max: number) {
  return z
    .string()
    .transform((v) => v.normalize("NFC").replace(/\s+/g, " ").trim())
    .pipe(
      z
        .string()
        .min(min)
        .max(max)
        .regex(/^[^\p{Cc}\p{Cf}<>]*$/u),
    );
}

export const LEAD_FULL_NAME_MAX = 120;
export const LEAD_COMPANY_MAX = 160;
export const LEAD_EMAIL_MAX = 254;

/**
 * DP-221: the e-mail of a lead form. HTML5's rule accepts a domain without a dot ("a@b"), which
 * the "Lead_email_normalised" CHECK (DP-042) refuses: such a form used to end in a database error
 * (500, "Something went wrong") instead of a field error. Same rule as the CHECK, so the visitor
 * gets 400 naming the e-mail field.
 */
export const LeadEmailSchema = EmailSchema.pipe(
  z
    .string()
    .max(LEAD_EMAIL_MAX)
    .regex(/^[^@\s]+@[^@\s]+\.[^@\s]+$/),
);

/** The short form as the site's server forwards it (strict: unknown keys are refused). */
export const LEAD_PHONE_MAX = 40;
export const LEAD_SUBJECT_MIN = 2;
export const LEAD_SUBJECT_MAX = 160;
export const LEAD_MESSAGE_MIN = 10;
export const LEAD_MESSAGE_MAX = 4000;

/** Multi-line text: line breaks kept (at most one blank line in a row), other control characters refused. */
function messageText(min: number, max: number) {
  return z
    .string()
    .transform((v) =>
      v
        .normalize("NFC")
        .replace(/\r\n?/g, "\n")
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim(),
    )
    .pipe(
      z
        .string()
        .min(min)
        .max(max)
        // Refusing control characters is the point (line feeds stay, everything else goes).
        // eslint-disable-next-line no-control-regex
        .regex(/^[^\p{Cf}<>\u0000-\u0009\u000B-\u001F\u007F]*$/u),
    );
}

/** An optional single-line field: blank becomes null. */
function optionalText(max: number, pattern?: RegExp) {
  return z
    .string()
    .transform((v) => v.normalize("NFC").replace(/\s+/g, " ").trim())
    .pipe(
      z
        .string()
        .max(max)
        .regex(pattern ?? /^[^\p{Cc}\p{Cf}<>]*$/u),
    )
    .transform((v) => (v === "" ? null : v));
}

/**
 * DP-151: the contact form as the site's server forwards it. Name, company, e-mail, country and
 * the message are required (company and country because one person is one lead per site, and a
 * lead always has them); phone and subject are optional.
 * DP-221 (ADR-026 D1): the subject is required too (owner brief 2026-11-19: only the phone is
 * optional). Messages stored before keep their null subject.
 *
 * Owner decisions (2026-11-13): no marketing consent on this form, and no tick box for the
 * notice. Answering an enquiry rests on legitimate interest, not consent, so the notice is
 * information the visitor can read next to the form, not something to agree to. The form sends
 * the version of the notice it showed; the API stores that version and the SHA-256 of its text.
 */
export const LeadContactMessageInputSchema = z.strictObject({
  fullName: formText(2, LEAD_FULL_NAME_MAX),
  company: formText(1, LEAD_COMPANY_MAX),
  email: LeadEmailSchema,
  country: CountryCodeSchema,
  phone: optionalText(LEAD_PHONE_MAX, /^[+0-9 ()./-]*$/),
  subject: formText(LEAD_SUBJECT_MIN, LEAD_SUBJECT_MAX),
  message: messageText(LEAD_MESSAGE_MIN, LEAD_MESSAGE_MAX),
  /** The notice version shown next to the form (information, not consent). */
  privacyNoticeVersion: z.string().max(20),
  /** ML-10: the form's language (absent: English). */
  locale: LeadFormLocaleSchema.optional(),
  /** Honeypot: hidden in the form, must stay empty. */
  website: z.literal(""),
});
export type LeadContactMessageInput = z.input<typeof LeadContactMessageInputSchema>;

/** Nothing about the stored message comes back to the visitor. */
export const LeadContactMessageResponseSchema = z.strictObject({ received: z.literal(true) });
export type LeadContactMessageResponse = z.infer<typeof LeadContactMessageResponseSchema>;

export const LeadDocumentRequestInputSchema = z.strictObject({
  documentId: UuidSchema,
  fullName: formText(2, LEAD_FULL_NAME_MAX),
  company: formText(1, LEAD_COMPANY_MAX),
  email: LeadEmailSchema,
  country: CountryCodeSchema,
  privacyNoticeVersion: z.string().max(20),
  privacyNoticeAccepted: z.literal(true),
  marketingConsent: z.boolean(),
  /** The marketing text version shown next to the box (required when the box is ticked). */
  marketingConsentVersion: z.string().max(20).nullable(),
  /** ML-10: the form's language (absent: English). */
  locale: LeadFormLocaleSchema.optional(),
  /** Honeypot: hidden in the form, must stay empty. */
  website: z.literal(""),
});
export type LeadDocumentRequestInput = z.infer<typeof LeadDocumentRequestInputSchema>;

/** API answer to the site's server. The token never reaches the browser or a URL. */
export const LeadDocumentRequestResponseSchema = z.strictObject({
  reference: z.string().regex(/^[0-9A-HJKMNP-TV-Z]{8}$/),
  grant: z.strictObject({
    token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    expiresAt: IsoDate,
    maxDownloads: z.number().int().min(1),
  }),
});
export type LeadDocumentRequestResponse = z.infer<typeof LeadDocumentRequestResponseSchema>;

/** What the site's server answers its own browser after a successful request. */
export const SiteLeadRequestResultSchema = z.strictObject({
  reference: z.string(),
  expiresAt: IsoDate,
  maxDownloads: z.number().int().min(1),
  downloadUrl: z.string().startsWith("/"),
});
export type SiteLeadRequestResult = z.infer<typeof SiteLeadRequestResultSchema>;

// --- admin (lead:read on the lead's site) -----------------------------------------------------

export const LEADS_PAGE_SIZE = 50;

// --- sales workflow (DP-041, ADR-019; lead:manage on the lead's site) ----------------------------

/** Where a lead is in the sales workflow. Every lead starts as NEW. */
export const LEAD_STATUSES = ["NEW", "CONTACTED", "QUALIFIED", "UNQUALIFIED", "CONVERTED"] as const;
export const LeadStatusSchema = z.enum(LEAD_STATUSES);
/**
 * CRM-5 (DP-337): the open leads — not yet closed as unqualified or converted. The lead list
 * filters them with `status=OPEN`.
 */
export const LEAD_OPEN_STATUSES = ["NEW", "CONTACTED", "QUALIFIED"] as const;
export const LEAD_STATUS_OPEN = "OPEN";
export type LeadStatus = z.infer<typeof LeadStatusSchema>;

/**
 * Allowed status changes (ADR-019 D2). The database refuses any other one (leads_lead_guard).
 * CONVERTED is final; UNQUALIFIED can be reopened.
 */
export const LEAD_STATUS_TRANSITIONS: Readonly<Record<LeadStatus, readonly LeadStatus[]>> = {
  NEW: ["CONTACTED", "QUALIFIED", "UNQUALIFIED"],
  CONTACTED: ["QUALIFIED", "UNQUALIFIED"],
  QUALIFIED: ["CONVERTED", "UNQUALIFIED"],
  UNQUALIFIED: ["CONTACTED", "QUALIFIED"],
  CONVERTED: [],
};

export function canTransition(from: LeadStatus, to: LeadStatus): boolean {
  return LEAD_STATUS_TRANSITIONS[from].includes(to);
}

/**
 * Statuses that keep a lead out of automatic anonymisation (ADR-019 D5, DP-096 D-R1): an open
 * opportunity (QUALIFIED) or a customer (CONVERTED).
 */
export const LEAD_PIPELINE_HELD: readonly LeadStatus[] = ["QUALIFIED", "CONVERTED"];

export const LEAD_CONTACT_CHANNELS = ["EMAIL", "PHONE", "MEETING", "OTHER"] as const;
export const LeadContactChannelSchema = z.enum(LEAD_CONTACT_CHANNELS);
export type LeadContactChannel = z.infer<typeof LeadContactChannelSchema>;

export const LEAD_ACTIVITY_KINDS = [
  "NOTE",
  "CONTACT",
  "STATUS_CHANGED",
  "ASSIGNMENT_CHANGED",
] as const;
export const LeadActivityKindSchema = z.enum(LEAD_ACTIVITY_KINDS);
export type LeadActivityKind = z.infer<typeof LeadActivityKindSchema>;

export const LEAD_NOTE_MAX = 4000;

/** Free text of a note or contact summary: NFC, trimmed, no control characters except newlines. */
const ActivityText = z
  .string()
  .transform((v) => v.normalize("NFC").replace(/\r\n?/g, "\n").trim())
  .pipe(
    z
      .string()
      .min(1)
      .max(LEAD_NOTE_MAX)
      .regex(/^(?:[^\p{Cc}\p{Cf}]|\n|\t)*$/u),
  );

/** A staff user a lead can be assigned to (lead:manage on the lead's site). */
export const LeadAssigneeSchema = z.strictObject({
  id: UuidSchema,
  displayName: z.string(),
  email: z.string(),
});
export type LeadAssignee = z.infer<typeof LeadAssigneeSchema>;

/**
 * Status and/or assignment change. `version` is the lead's `workflowVersion` as the caller saw it
 * (stale: 409 CONFLICT_STATE, rule `stale`). `assignedToId: null` unassigns. An optional note is
 * stored with the change (same transaction).
 */
export const LeadWorkflowInputSchema = z
  .strictObject({
    version: z.number().int().min(0),
    status: LeadStatusSchema.optional(),
    assignedToId: UuidSchema.nullable().optional(),
    note: ActivityText.optional(),
  })
  .refine((v) => v.status !== undefined || v.assignedToId !== undefined, {
    message: "status or assignedToId is required",
    path: ["status"],
  });
export type LeadWorkflowInput = z.input<typeof LeadWorkflowInputSchema>;

/** A note, or a record of a contact (channel and when it happened, not in the future). */
export const LeadActivityInputSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("NOTE"), body: ActivityText }),
  z.strictObject({
    kind: z.literal("CONTACT"),
    body: ActivityText,
    channel: LeadContactChannelSchema,
    contactedAt: IsoDate,
  }),
]);
export type LeadActivityInput = z.input<typeof LeadActivityInputSchema>;

export const LeadActivitySchema = z.strictObject({
  id: UuidSchema,
  kind: LeadActivityKindSchema,
  createdAt: IsoDate,
  actor: z.strictObject({ id: UuidSchema, displayName: z.string() }),
  /** Null once the lead was anonymised (`redactedAt`). */
  body: z.string().nullable(),
  redactedAt: IsoDate.nullable(),
  contactChannel: LeadContactChannelSchema.nullable(),
  contactedAt: IsoDate.nullable(),
  fromStatus: LeadStatusSchema.nullable(),
  toStatus: LeadStatusSchema.nullable(),
  fromAssignee: z.strictObject({ id: UuidSchema, displayName: z.string() }).nullable(),
  toAssignee: z.strictObject({ id: UuidSchema, displayName: z.string() }).nullable(),
});
export type LeadActivity = z.infer<typeof LeadActivitySchema>;

export const LEAD_ACTIVITY_LIMIT = 200;

/** List filter `assignee`: `me`, `none` (unassigned) or a staff user id. */
export const LeadAssigneeFilterSchema = z.union([z.literal("me"), z.literal("none"), UuidSchema]);

/**
 * DP-221 (ADR-026 D2): the channel that created the lead, its first contact. Set once by the
 * database row's creator and never changed (leads_lead_guard). A lead that later also uses the
 * other channel keeps its source; its requests and messages show both.
 */
export const LEAD_SOURCES = ["DOCUMENT_REQUEST", "CONTACT_FORM"] as const;
export const LeadSourceSchema = z.enum(LEAD_SOURCES);
export type LeadSource = z.infer<typeof LeadSourceSchema>;

export const LeadSummarySchema = z.strictObject({
  id: UuidSchema,
  siteId: UuidSchema,
  siteKey: z.enum(["BV", "CORPORATE"]),
  email: z.string(),
  fullName: z.string(),
  company: z.string(),
  country: z.string(),
  freeMailDomain: z.boolean(),
  /** DP-221: the channel of the first contact. */
  source: LeadSourceSchema,
  marketingConsentAt: IsoDate.nullable(),
  requestCount: z.number().int().min(0),
  firstRequestAt: IsoDate,
  lastRequestAt: IsoDate,
  /** DP-096: identity fields cleared (retention or erasure request); the row is evidence only. */
  anonymisedAt: IsoDate.nullable(),
  /** DP-096: kept outside the 24-month rule (customer, open opportunity, legal hold). */
  retentionHold: z.enum(["CUSTOMER", "OPEN_OPPORTUNITY", "LEGAL_HOLD"]).nullable(),
  /** DP-041: sales workflow. */
  status: LeadStatusSchema,
  statusChangedAt: IsoDate.nullable(),
  assignedTo: z
    .strictObject({
      id: UuidSchema,
      displayName: z.string(),
      /** False when the assignee no longer holds lead:manage on the lead's site. */
      active: z.boolean(),
    })
    .nullable(),
  assignedAt: IsoDate.nullable(),
  workflowVersion: z.number().int().min(0),
});
export type LeadSummary = z.infer<typeof LeadSummarySchema>;

export const LeadListResponseSchema = z.strictObject({
  items: z.array(LeadSummarySchema).max(LEADS_PAGE_SIZE),
  /** Opaque cursor of the next page, or null. */
  nextCursor: z.string().nullable(),
  /** Sites the caller may read leads of (empty: no lead:read anywhere). */
  sites: z.array(
    z.strictObject({ id: UuidSchema, key: z.enum(["BV", "CORPORATE"]), name: z.string() }),
  ),
});
export type LeadListResponse = z.infer<typeof LeadListResponseSchema>;

export const LeadDownloadSchema = z.strictObject({
  deliveredAt: IsoDate,
  byteSize: z.number().int(),
  /** Null once the lead is anonymised (it re-links the stamped PDF, DP-096 D-R5). */
  sha256: z.string().nullable(),
});

export const LeadRequestSchema = z.strictObject({
  id: UuidSchema,
  /** Null once the lead is anonymised (printed on the PDF, DP-096 D-R5). */
  reference: z.string().nullable(),
  createdAt: IsoDate,
  fullName: z.string(),
  company: z.string(),
  country: z.string(),
  product: z.strictObject({ id: UuidSchema, code: z.string(), name: z.string(), slug: z.string() }),
  document: z.strictObject({ id: UuidSchema, type: DocumentTypeSchema, title: z.string() }),
  revision: z.strictObject({ id: UuidSchema, revisionNumber: z.number().int() }),
  privacyNoticeVersion: z.string(),
  privacyNoticeSha256: z.string(),
  marketingConsent: z.boolean(),
  marketingConsentVersion: z.string().nullable(),
  /**
   * ML-10: the language of the form as stored; null for requests stored before ML-10 (read as
   * English, never rewritten). The language of the texts is the one their version names.
   */
  locale: z.string().nullable().default(null),
  grant: z
    .strictObject({
      expiresAt: IsoDate,
      downloadCount: z.number().int(),
      maxDownloads: z.number().int(),
    })
    .nullable(),
  downloads: z.array(LeadDownloadSchema),
});
export type LeadRequest = z.infer<typeof LeadRequestSchema>;

/**
 * DP-221 (ADR-026 D4): delivery state of a staff notification. PENDING until the sender takes
 * it; SENT; SKIPPED when nothing was to be sent (notifications off for the site, nobody eligible
 * on the list, or e-mail delivery off in this environment); FAILED after the last retry.
 */
export const LEAD_NOTIFICATION_STATUSES = ["PENDING", "SENT", "SKIPPED", "FAILED"] as const;
export const LeadNotificationStatusSchema = z.enum(LEAD_NOTIFICATION_STATUSES);
export type LeadNotificationStatus = z.infer<typeof LeadNotificationStatusSchema>;

/** DP-151: a contact-form message. Name, company, phone, subject and text are cleared on anonymisation. */
export const LeadContactMessageSchema = z.strictObject({
  id: UuidSchema,
  createdAt: IsoDate,
  fullName: z.string(),
  company: z.string(),
  country: z.string(),
  phone: z.string().nullable(),
  subject: z.string().nullable(),
  /** Null once the lead is anonymised. */
  message: z.string().nullable(),
  /** The notice shown with the form (version and SHA-256 of its exact text). */
  privacyNoticeVersion: z.string(),
  privacyNoticeSha256: z.string(),
  /** ML-10: the form's language as stored; null before ML-10 (read as English, never rewritten). */
  locale: z.string().nullable().default(null),
  redactedAt: IsoDate.nullable(),
  /** DP-221: the staff e-mail notification of this message (null: stored before DP-221). */
  notification: z
    .strictObject({
      status: LeadNotificationStatusSchema,
      /** Why it was not sent (SKIPPED / FAILED); a code, never a mail server's text. */
      reason: z.string().nullable(),
      attempts: z.number().int().min(0),
      sentAt: IsoDate.nullable(),
      recipientCount: z.number().int().min(0),
    })
    .nullable(),
});
export type LeadContactMessage = z.infer<typeof LeadContactMessageSchema>;

export const LeadDetailResponseSchema = z.strictObject({
  lead: LeadSummarySchema,
  requests: z.array(LeadRequestSchema).max(200),
  /** DP-151: contact-form messages, newest first. */
  contactMessages: z.array(LeadContactMessageSchema).max(200),
  /** DP-041: newest first. */
  activities: z.array(LeadActivitySchema).max(LEAD_ACTIVITY_LIMIT),
  /** The caller holds lead:manage on the lead's site (and the lead is not anonymised). */
  canManage: z.boolean(),
  /** Staff the lead can be assigned to; empty unless `canManage`. */
  assignees: z.array(LeadAssigneeSchema),
});

/** Answer of a workflow change or a new activity: the lead as it is now. */
export const LeadWorkflowResponseSchema = z.strictObject({ lead: LeadSummarySchema });
export type LeadWorkflowResponse = z.infer<typeof LeadWorkflowResponseSchema>;
export const LeadActivityResponseSchema = z.strictObject({ activity: LeadActivitySchema });
export type LeadActivityResponse = z.infer<typeof LeadActivityResponseSchema>;
export type LeadDetailResponse = z.infer<typeof LeadDetailResponseSchema>;

// --- contact-form notifications (DP-221, ADR-026; lead:manage on the site) ------------------------

export const LEAD_NOTIFICATIONS_API = "/api/v1/admin/lead-notifications";
export const LEAD_NOTIFICATION_RECIPIENTS_MAX = 10;

/**
 * LEGAL-FOOTER (2026-12-07, DP-223): company mailboxes may be on a site's list next to staff
 * users, only on the company's own domains (the database checks the same rule). The e-mail
 * carries no personal data (ADR-026 D6). Delivery to them needs DP_LEAD_NOTIFICATION_EXTERNAL=on
 * in the API's environment; elsewhere (local, DEV, staging) they are listed but never mailed.
 */
export const LEAD_NOTIFICATION_EXTERNAL_DOMAINS = [
  "dreampetroleum.com",
  "dreampetroleumbv.com",
] as const;
export const LEAD_NOTIFICATION_EXTERNAL_MAX = 10;
const EXTERNAL_EMAIL = /^[a-z0-9._%+-]+@(dreampetroleum\.com|dreampetroleumbv\.com)$/;
export const LeadNotificationExternalEmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .regex(EXTERNAL_EMAIL, { message: "company_domain" });
/** Whether delivery to company mailboxes is switched on in this environment. */
export const LeadNotificationExternalDeliverySchema = z.enum(["off", "on"]);
export type LeadNotificationExternalDelivery = z.infer<
  typeof LeadNotificationExternalDeliverySchema
>;

/**
 * Where e-mail goes in this environment (ADR-026 D5): `off` sends nothing (every notification
 * is SKIPPED), `capture` runs the whole path but hands the e-mail to an in-process sink that never
 * leaves the machine (local and DEV), `smtp` sends through the configured mail server (staging and
 * production only; the API refuses it locally).
 */
export const MAIL_TRANSPORTS = ["off", "capture", "smtp"] as const;
export const MailTransportSchema = z.enum(MAIL_TRANSPORTS);
export type MailTransport = z.infer<typeof MailTransportSchema>;

/** A staff user on, or eligible for, the notification list (lead:read on the site). */
export const LeadNotificationPersonSchema = z.strictObject({
  id: UuidSchema,
  displayName: z.string(),
  email: z.string(),
});
export type LeadNotificationPerson = z.infer<typeof LeadNotificationPersonSchema>;

export const LeadNotificationSiteSettingsSchema = z.strictObject({
  site: z.strictObject({ id: UuidSchema, key: z.enum(["BV", "CORPORATE"]), name: z.string() }),
  enabled: z.boolean(),
  /** The list as stored; `eligible: false` when the person no longer reads the site's leads. */
  recipients: z.array(LeadNotificationPersonSchema.extend({ eligible: z.boolean() })),
  /** Everyone who may be on the list now: active staff with lead:read on the site. */
  candidates: z.array(LeadNotificationPersonSchema),
  /** LEGAL-FOOTER: company mailboxes on the list (lower case, company domains only). */
  externalEmails: z.array(z.string()),
  /** Optimistic concurrency; 0 before the first save. */
  version: z.number().int().min(0),
  updatedAt: IsoDate.nullable(),
  updatedBy: z.strictObject({ id: UuidSchema, displayName: z.string() }).nullable(),
  /** Notifications of the last 30 days by status (no personal data). */
  recent: z.record(LeadNotificationStatusSchema, z.number().int().min(0)),
});
export type LeadNotificationSiteSettings = z.infer<typeof LeadNotificationSiteSettingsSchema>;

export const LeadNotificationSettingsResponseSchema = z.strictObject({
  transport: MailTransportSchema,
  /** LEGAL-FOOTER: whether company mailboxes are mailed here (DP_LEAD_NOTIFICATION_EXTERNAL). */
  externalDelivery: LeadNotificationExternalDeliverySchema,
  /** Sites where the caller manages leads (lead:manage). */
  sites: z.array(LeadNotificationSiteSettingsSchema),
});
export type LeadNotificationSettingsResponse = z.infer<
  typeof LeadNotificationSettingsResponseSchema
>;

/** Save one site's settings. Recipients are staff user ids with lead:read on that site. */
export const LeadNotificationSettingsInputSchema = z
  .strictObject({
    version: z.number().int().min(0),
    enabled: z.boolean(),
    recipientUserIds: z.array(UuidSchema).max(LEAD_NOTIFICATION_RECIPIENTS_MAX),
    /** LEGAL-FOOTER: company mailboxes; absent = none. */
    externalEmails: z
      .array(LeadNotificationExternalEmailSchema)
      .max(LEAD_NOTIFICATION_EXTERNAL_MAX)
      .default([]),
  })
  .refine(
    (v) =>
      new Set(v.recipientUserIds.map((id) => id.toLowerCase())).size === v.recipientUserIds.length,
    { message: "duplicate recipient", path: ["recipientUserIds"] },
  )
  .refine((v) => new Set(v.externalEmails).size === v.externalEmails.length, {
    message: "duplicate recipient",
    path: ["externalEmails"],
  })
  .refine((v) => !v.enabled || v.recipientUserIds.length + v.externalEmails.length > 0, {
    message: "an enabled notification needs at least one recipient",
    path: ["recipientUserIds"],
  });
export type LeadNotificationSettingsInput = z.input<typeof LeadNotificationSettingsInputSchema>;

export const LeadNotificationSaveResponseSchema = z.strictObject({
  site: LeadNotificationSiteSettingsSchema,
});
export type LeadNotificationSaveResponse = z.infer<typeof LeadNotificationSaveResponseSchema>;

// --- CSV export (DP-227; lead:export with its MFA step-up, rows through lead:read) ---------------

/** The CSV file of the filtered leads (`GET`, same filters as the list, without `cursor`). */
export const LEAD_EXPORT_PATH = `${ADMIN_LEADS_API}/export.csv`;
/** How many leads the filters match and whether the caller may export them (`GET`). */
export const LEAD_EXPORT_SUMMARY_PATH = `${ADMIN_LEADS_API}/export/summary`;
/** One export holds at most this many leads; more must be narrowed with the filters. */
export const LEAD_EXPORT_MAX_ROWS = 20_000;
/** Leads read from the database per round while the file streams (bounded memory). */
export const LEAD_EXPORT_BATCH_SIZE = 500;
/** Products and documents named per lead in the file (newest first). */
export const LEAD_EXPORT_MAX_DOCUMENTS = 20;

/**
 * The columns of the file, in order. Message text, marketing consent and the consent evidence
 * are deliberately not exported (sensitive; they stay in the console, owner rule DP-227).
 */
export const LEAD_EXPORT_COLUMNS = [
  "Lead ID",
  "Created",
  "Source",
  "Full name",
  "Company",
  "E-mail",
  "Phone",
  "Country",
  "Subject",
  "Status",
  "Site",
  "Products / documents",
] as const;

/**
 * DP-229: the cell separator of the file, query parameter `separator` of LEAD_EXPORT_PATH. Excel
 * with a Turkish or Dutch locale splits on `;` (there the comma is the decimal sign), so `;` is the
 * default; `,` is the RFC 4180 separator for other tools and English locales. Any other value,
 * an empty one included, is a 400 (`separator` / `invalid`).
 */
export const LEAD_EXPORT_SEPARATORS = [";", ","] as const;
export const LeadExportSeparatorSchema = z.enum(LEAD_EXPORT_SEPARATORS);
export type LeadExportSeparator = z.infer<typeof LeadExportSeparatorSchema>;
export const LEAD_EXPORT_DEFAULT_SEPARATOR: LeadExportSeparator = ";";
export const LEAD_EXPORT_SEPARATOR_PARAM = "separator";

/**
 * DP-261: the column set of the file, query parameter `columns` of LEAD_EXPORT_PATH. Absent or
 * `v1`: exactly LEAD_EXPORT_COLUMNS (the DP-227/DP-229 file, byte for byte). `v2`: the same
 * columns plus "Language" at the end — the language tag of the lead's newest form submission
 * (contact message or document request); empty when it was not recorded (before ML-10). Any
 * other value, an empty one included, is a 400 (`columns` / `invalid`).
 */
export const LEAD_EXPORT_COLUMN_SETS = ["v1", "v2"] as const;
export const LeadExportColumnSetSchema = z.enum(LEAD_EXPORT_COLUMN_SETS);
export type LeadExportColumnSet = z.infer<typeof LeadExportColumnSetSchema>;
export const LEAD_EXPORT_DEFAULT_COLUMN_SET: LeadExportColumnSet = "v1";
export const LEAD_EXPORT_COLUMNS_PARAM = "columns";
export const LEAD_EXPORT_COLUMNS_V2 = [...LEAD_EXPORT_COLUMNS, "Language"] as const;
/** The header of one column set. */
export function leadExportColumns(set: LeadExportColumnSet): readonly string[] {
  return set === "v2" ? LEAD_EXPORT_COLUMNS_V2 : LEAD_EXPORT_COLUMNS;
}

/** A calendar day `YYYY-MM-DD` of the date filters (Europe/Amsterdam, inclusive). */
export const LeadDayFilterSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const LeadExportSummaryResponseSchema = z.strictObject({
  /** Leads the filters match on the sites the caller may read. */
  count: z.number().int().min(0),
  maxRows: z.number().int().min(1),
  /** The caller holds lead:export on every site of the filters (the step-up is asked later). */
  canExport: z.boolean(),
});
export type LeadExportSummaryResponse = z.infer<typeof LeadExportSummaryResponseSchema>;
