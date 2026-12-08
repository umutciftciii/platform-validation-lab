/**
 * CRM 360° companies (CRM-1, ADR-032). Shared by the API and the admin console.
 *
 * - A company (organisation) belongs to one site, like its leads. It holds legal-entity data:
 *   name, location, the company's general phone and e-mail, a description and staff notes, and
 *   its account owner. People stay on the lead records (CRM-2 links them to companies).
 * - Customer data by access: read with `crm:read` on the company's site, created and changed with
 *   `crm:manage` there (sales_crm_user, platform super admin, system owner). The database checks
 *   the same again (row-level security, guard trigger) and stamps creator, editor and version.
 * - CRM-2 (DP-339): two companies of a site may share a name when country, city or registration
 *   number tells them apart. Saving a name another company of the site already has asks first
 *   (409, rule `possible_duplicate`) unless `confirmDistinct` is sent; the same name, country,
 *   city and registration number twice is refused (409, `duplicate_identity`), a registration
 *   number is unique per site (409, `duplicate_registration`).
 * - CRM-2 (ADR-032 D6): people. A person groups one or more leads of the same site (the same
 *   human with several e-mail addresses) and works for at most one company. The person holds no
 *   personal data itself: name and e-mail come from its leads. Linking needs `crm:manage`.
 * - Changes use optimistic concurrency (`version`; stale: 409, rule `stale`). Companies are never
 *   deleted through the API.
 */
import { z } from "zod";
import { EmailSchema, UuidSchema } from "../auth/common.js";
import { LIST_PAGE_SIZES, ListPaginationSchema } from "./list-paging.js";
import { CountryCodeSchema, LeadContactChannelSchema, LeadStatusSchema } from "../leads.js";

const IsoDate = z.iso.datetime({ offset: true });

export const ADMIN_CRM_API = "/api/v1/admin/crm";
export const ADMIN_CRM_COMPANIES_API = `${ADMIN_CRM_API}/companies`;
/** Staff who may own the companies of the sites the caller manages (`crm:manage`). */
export const ADMIN_CRM_OWNERS_API = `${ADMIN_CRM_API}/owners`;
/** CRM-2: people (`/:id/company`). */
export const ADMIN_CRM_PEOPLE_API = `${ADMIN_CRM_API}/people`;
/** CRM-2: the CRM side of a lead (`/:leadId`, `/:leadId/person`, `/:leadId/candidates`). */
export const ADMIN_CRM_LEADS_API = `${ADMIN_CRM_API}/leads`;

export const CRM_COMPANIES_PAGE_SIZE = 50;
export const CRM_COMPANY_SEARCH_MAX = 100;
/** CRM-2: history entries per page, and lead candidates per answer. */
export const CRM_ACTIVITY_PAGE_SIZE = 50;
export const CRM_CANDIDATES_MAX = 20;
export const CRM_NOTE_MAX = 4000;

/** Field limits (the same as the database columns and CHECKs). */
export const CRM_COMPANY_LIMITS = {
  name: 200,
  registrationId: 40,
  city: 120,
  address: 500,
  website: 300,
  phone: 40,
  email: 254,
  description: 2000,
  internalNotes: 4000,
} as const;

const SINGLE_LINE = /^[^\p{Cc}\p{Cf}]*$/u;
const MULTI_LINE = /^(?:[^\p{Cc}\p{Cf}]|\n|\t)*$/u;

/** NFC, unified line breaks, trimmed. */
const clean = (v: string) => v.normalize("NFC").replace(/\r\n?/g, "\n").trim();

/** A required single-line text. */
const requiredLine = (max: number) =>
  z.string().transform(clean).pipe(z.string().min(1).max(max).regex(SINGLE_LINE));

/**
 * An optional text: `""`, white space only, `null` or a missing key are all "not set" (null), so a
 * form can send its empty fields as they are.
 */
function optional(inner: z.ZodType<string, string>) {
  return z
    .union([z.string(), z.null()])
    .optional()
    .transform((v) => (v === undefined || v === null ? "" : clean(v)))
    .pipe(z.union([z.literal(""), inner]))
    .transform((v): string | null => (v === "" ? null : v));
}

/** The same rule as the "CrmCompany_website" CHECK: an absolute http(s) URL, no spaces. */
export const CrmWebsiteSchema = z
  .string()
  .max(CRM_COMPANY_LIMITS.website)
  .regex(/^https?:\/\/[^\s/?#@]+\.[^\s]+$/i);

/** The same rule as the "CrmCompany_phone" CHECK. */
export const CrmPhoneSchema = z
  .string()
  .max(CRM_COMPANY_LIMITS.phone)
  .regex(/^[+0-9(][0-9 ()./-]{2,39}$/);

/** The company's general e-mail (lower case; the "CrmCompany_email" CHECK needs a dot). */
export const CrmEmailSchema = EmailSchema.pipe(
  z
    .string()
    .max(CRM_COMPANY_LIMITS.email)
    .regex(/^[^@\s]+@[^@\s]+\.[^@\s]+$/),
);

/**
 * DP-339: a registration or VAT number (KvK, VAT, trade register). Spaces, dots, dashes and
 * slashes are dropped and letters upper-cased, so "nl 8512.34.567 B01" and "NL851234567B01" are
 * the same number (the "CrmCompany_registration_id" CHECK: 2–40 letters and digits).
 */
export const CrmRegistrationIdSchema = z
  .string()
  .max(80)
  .transform((v) => v.replace(/[\s./-]+/g, "").toUpperCase())
  .pipe(z.string().regex(/^[A-Z0-9]{2,40}$/));

/** The editable fields of a company (all of them: a save replaces every field). */
const CompanyFields = {
  name: requiredLine(CRM_COMPANY_LIMITS.name),
  registrationId: optional(CrmRegistrationIdSchema),
  country: z
    .union([CountryCodeSchema, z.literal(""), z.null()])
    .optional()
    .transform((v) => (v ? v : null)),
  city: optional(z.string().max(CRM_COMPANY_LIMITS.city).regex(SINGLE_LINE)),
  address: optional(z.string().max(CRM_COMPANY_LIMITS.address).regex(MULTI_LINE)),
  website: optional(CrmWebsiteSchema),
  phone: optional(CrmPhoneSchema),
  email: optional(CrmEmailSchema),
  description: optional(z.string().max(CRM_COMPANY_LIMITS.description).regex(MULTI_LINE)),
  internalNotes: optional(z.string().max(CRM_COMPANY_LIMITS.internalNotes).regex(MULTI_LINE)),
  /** The account owner (crm:manage on the company's site), or null for none. */
  ownerUserId: z
    .union([UuidSchema, z.literal(""), z.null()])
    .optional()
    .transform((v) => (v ? v.toLowerCase() : null)),
};

/**
 * DP-339: the caller saw that another company of the site has this name and confirms this one is
 * a different legal entity (told apart by country, city or registration number).
 */
const ConfirmDistinct = { confirmDistinct: z.boolean().optional() };

export const CrmCompanyCreateInputSchema = z.strictObject({
  siteId: UuidSchema,
  ...CompanyFields,
  ...ConfirmDistinct,
});
export type CrmCompanyCreateInput = z.input<typeof CrmCompanyCreateInputSchema>;
export type CrmCompanyCreate = z.output<typeof CrmCompanyCreateInputSchema>;

/** `version` is the company's version as the caller saw it. */
export const CrmCompanyUpdateInputSchema = z.strictObject({
  version: z.number().int().min(0),
  ...CompanyFields,
  ...ConfirmDistinct,
});
export type CrmCompanyUpdateInput = z.input<typeof CrmCompanyUpdateInputSchema>;
export type CrmCompanyUpdate = z.output<typeof CrmCompanyUpdateInputSchema>;

/** The fields a company carries besides name (for the audit: names of changed fields only). */
export const CRM_COMPANY_FIELDS = [
  "name",
  "registrationId",
  "country",
  "city",
  "address",
  "website",
  "phone",
  "email",
  "description",
  "internalNotes",
  "ownerUserId",
] as const;
export type CrmCompanyField = (typeof CRM_COMPANY_FIELDS)[number];

export const CrmSiteSchema = z.strictObject({
  id: UuidSchema,
  key: z.enum(["BV", "CORPORATE"]),
  name: z.string(),
});
export type CrmSite = z.infer<typeof CrmSiteSchema>;

/** A staff user as the CRM shows them. */
export const CrmStaffSchema = z.strictObject({ id: UuidSchema, displayName: z.string() });
export type CrmStaff = z.infer<typeof CrmStaffSchema>;

/** A staff user who may own the companies of a site (crm:manage there). */
export const CrmOwnerCandidateSchema = z.strictObject({
  id: UuidSchema,
  displayName: z.string(),
  email: z.string(),
});
export type CrmOwnerCandidate = z.infer<typeof CrmOwnerCandidateSchema>;

export const CrmCompanyOwnerSchema = z.strictObject({
  id: UuidSchema,
  displayName: z.string(),
  /** Still holds crm:manage on the company's site. */
  active: z.boolean(),
});

export const CrmCompanySummarySchema = z.strictObject({
  id: UuidSchema,
  siteId: UuidSchema,
  siteKey: z.enum(["BV", "CORPORATE"]),
  name: z.string(),
  registrationId: z.string().nullable(),
  country: z.string().nullable(),
  city: z.string().nullable(),
  website: z.string().nullable(),
  owner: CrmCompanyOwnerSchema.nullable(),
  updatedAt: IsoDate,
});
export type CrmCompanySummary = z.infer<typeof CrmCompanySummarySchema>;

export const CrmCompanySchema = CrmCompanySummarySchema.extend({
  address: z.string().nullable(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  description: z.string().nullable(),
  internalNotes: z.string().nullable(),
  version: z.number().int().min(0),
  createdAt: IsoDate,
  createdBy: CrmStaffSchema,
  updatedBy: CrmStaffSchema,
});
export type CrmCompany = z.infer<typeof CrmCompanySchema>;

/** List filter of the owner: me, none (no owner) or a staff user's id. */
export const CrmOwnerFilterSchema = z.union([z.literal("me"), z.literal("none"), UuidSchema]);

/**
 * CRM-3: a row of the company list — the summary with its number of people (null without
 * lead:read on the site: people are shown through their leads) and its last CRM activity.
 */
export const CrmCompanyListItemSchema = CrmCompanySummarySchema.extend({
  peopleCount: z.number().int().min(0).nullable(),
  lastActivityAt: IsoDate.nullable(),
});
export type CrmCompanyListItem = z.infer<typeof CrmCompanyListItemSchema>;

export const CrmCompanyListResponseSchema = z.strictObject({
  items: z.array(CrmCompanyListItemSchema).max(CRM_COMPANIES_PAGE_SIZE),
  /** Opaque cursor of the next page, or null. */
  nextCursor: z.string().nullable(),
  /** Sites the caller reads companies of. */
  sites: z.array(CrmSiteSchema),
  /** Of those, the sites where the caller may create and change companies (crm:manage). */
  manageableSiteIds: z.array(UuidSchema),
});
export type CrmCompanyListResponse = z.infer<typeof CrmCompanyListResponseSchema>;

export const CrmCompanyDetailResponseSchema = z.strictObject({
  company: CrmCompanySchema,
  /** crm:manage on the company's site. */
  canManage: z.boolean(),
  /** Possible account owners (empty unless `canManage`). */
  owners: z.array(CrmOwnerCandidateSchema),
});
export type CrmCompanyDetailResponse = z.infer<typeof CrmCompanyDetailResponseSchema>;

/** Answer of a create or an update. */
export const CrmCompanyResponseSchema = z.strictObject({ company: CrmCompanySchema });
export type CrmCompanyResponse = z.infer<typeof CrmCompanyResponseSchema>;

/** Possible account owners per site where the caller may create companies. */
export const CrmOwnersResponseSchema = z.strictObject({
  sites: z.array(
    z.strictObject({
      site: CrmSiteSchema,
      owners: z.array(CrmOwnerCandidateSchema),
    }),
  ),
});
export type CrmOwnersResponse = z.infer<typeof CrmOwnersResponseSchema>;

// --- CRM-2: people, their leads and companies (ADR-032 D6) ---------------------------------------

/** A company as other CRM records name it. */
export const CrmCompanyRefSchema = z.strictObject({ id: UuidSchema, name: z.string() });
export type CrmCompanyRef = z.infer<typeof CrmCompanyRefSchema>;

/** One lead of a person (an anonymised lead keeps its place, without its identity). */
export const CrmPersonLeadSchema = z.strictObject({
  id: UuidSchema,
  fullName: z.string().nullable(),
  email: z.string().nullable(),
  /** The company name the person typed into the form (free text). */
  company: z.string().nullable(),
  status: LeadStatusSchema,
  requestCount: z.number().int().min(0),
  lastRequestAt: IsoDate,
  anonymised: z.boolean(),
});
export type CrmPersonLead = z.infer<typeof CrmPersonLeadSchema>;

export const CrmPersonSchema = z.strictObject({
  id: UuidSchema,
  siteId: UuidSchema,
  /**
   * CRM-5: the person's own name when staff entered one, otherwise the name of the most recent
   * live lead (null when there is neither).
   */
  displayName: z.string().nullable(),
  company: CrmCompanyRefSchema.nullable(),
  /** Most recent first (CRM-5: may be empty for a person entered by hand). */
  leads: z.array(CrmPersonLeadSchema),
  /** CRM-5 (ADR-032 D13): the person's own contact details (null: not entered). */
  firstName: z.string().nullable(),
  lastName: z.string().nullable(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  title: z.string().nullable(),
  description: z.string().nullable(),
  /** The person's own account owner (a staff user's id), or null. */
  ownerUserId: UuidSchema.nullable(),
  version: z.number().int().min(0),
  updatedAt: IsoDate,
});
export type CrmPerson = z.infer<typeof CrmPersonSchema>;

export const CrmCompanyPeopleResponseSchema = z.strictObject({
  people: z.array(CrmPersonSchema),
  /** crm:manage on the company's site. */
  canManage: z.boolean(),
});
export type CrmCompanyPeopleResponse = z.infer<typeof CrmCompanyPeopleResponseSchema>;

/**
 * Why a lead is suggested: for a company the typed company name or the e-mail domain matches;
 * CRM-5, for a person the e-mail address or the name matches the person's own details.
 */
export const CRM_SUGGESTION_REASONS = [
  "company_name",
  "email_domain",
  "same_email",
  "same_name",
] as const;

/** A live lead of the same site that may be linked (to a company, or as the same person). */
export const CrmLeadCandidateSchema = z.strictObject({
  id: UuidSchema,
  fullName: z.string(),
  email: z.string(),
  company: z.string().nullable(),
  lastRequestAt: IsoDate,
  reason: z.enum(CRM_SUGGESTION_REASONS).nullable(),
  /** The person the lead already belongs to, and that person's company. */
  person: z.strictObject({ id: UuidSchema, company: CrmCompanyRefSchema.nullable() }).nullable(),
});
export type CrmLeadCandidate = z.infer<typeof CrmLeadCandidateSchema>;

export const CrmLeadCandidatesResponseSchema = z.strictObject({
  items: z.array(CrmLeadCandidateSchema).max(CRM_CANDIDATES_MAX),
});
export type CrmLeadCandidatesResponse = z.infer<typeof CrmLeadCandidatesResponseSchema>;

/** Add a lead (and the person it belongs to) to a company. */
export const CrmAddPersonInputSchema = z.strictObject({
  leadId: UuidSchema,
  /** The lead's person works for another company: move it (otherwise 409 `other_company`). */
  confirmMove: z.boolean().optional(),
});
export type CrmAddPersonInput = z.input<typeof CrmAddPersonInputSchema>;

/** Move a person to another company of the site, or remove it from its company (null). */
export const CrmPersonCompanyInputSchema = z.strictObject({
  companyId: UuidSchema.nullable(),
  version: z.number().int().min(0),
});
export type CrmPersonCompanyInput = z.input<typeof CrmPersonCompanyInputSchema>;

/**
 * The same person as another lead of the site (`samePersonAsLeadId`), or a person of its own
 * again (null: the link is removed).
 */
export const CrmLeadPersonInputSchema = z.strictObject({
  samePersonAsLeadId: UuidSchema.nullable(),
});
export type CrmLeadPersonInput = z.input<typeof CrmLeadPersonInputSchema>;

export const CrmPersonResponseSchema = z.strictObject({ person: CrmPersonSchema.nullable() });
export type CrmPersonResponse = z.infer<typeof CrmPersonResponseSchema>;

/** The CRM side of a lead: its person (with the other leads and the company), if any. */
export const CrmLeadResponseSchema = z.strictObject({
  person: CrmPersonSchema.nullable(),
  /** crm:manage on the lead's site. */
  canManage: z.boolean(),
  /** The lead is anonymised: it is never linked again. */
  anonymised: z.boolean(),
});
export type CrmLeadResponse = z.infer<typeof CrmLeadResponseSchema>;

// --- CRM-2: history (ADR-032 D7) ---------------------------------------------------------------

export const CRM_ACTIVITY_KINDS = [
  "NOTE",
  "COMPANY_CREATED",
  "COMPANY_OWNER_CHANGED",
  "PERSON_COMPANY_CHANGED",
  "LEAD_PERSON_CHANGED",
  /** CRM-5: a person entered by hand; the person's own account owner changed. */
  "PERSON_CREATED",
  "PERSON_OWNER_CHANGED",
] as const;
export type CrmActivityKind = (typeof CRM_ACTIVITY_KINDS)[number];

const PersonRef = z.strictObject({ id: UuidSchema, displayName: z.string().nullable() });

export const CrmActivitySchema = z.strictObject({
  id: UuidSchema,
  kind: z.enum(CRM_ACTIVITY_KINDS),
  createdAt: IsoDate,
  actor: CrmStaffSchema,
  body: z.string().nullable(),
  person: PersonRef.nullable(),
  /** The lead whose person changed (LEAD_PERSON_CHANGED); its label is null when anonymised. */
  lead: z.strictObject({ id: UuidSchema, label: z.string().nullable() }).nullable(),
  fromCompany: CrmCompanyRefSchema.nullable(),
  toCompany: CrmCompanyRefSchema.nullable(),
  /** LEAD_PERSON_CHANGED: the person the lead left and joined (null: none). */
  fromPerson: PersonRef.nullable(),
  toPerson: PersonRef.nullable(),
  fromOwner: CrmStaffSchema.nullable(),
  toOwner: CrmStaffSchema.nullable(),
});
export type CrmActivity = z.infer<typeof CrmActivitySchema>;

export const CrmActivityListResponseSchema = z.strictObject({
  items: z.array(CrmActivitySchema).max(CRM_ACTIVITY_PAGE_SIZE),
  nextCursor: z.string().nullable(),
});
export type CrmActivityListResponse = z.infer<typeof CrmActivityListResponseSchema>;

/** A staff note on a company. */
export const CrmNoteInputSchema = z.strictObject({
  body: z.string().transform(clean).pipe(z.string().min(1).max(CRM_NOTE_MAX).regex(MULTI_LINE)),
});
export type CrmNoteInput = z.input<typeof CrmNoteInputSchema>;

// --- CRM-3: 360° views (ADR-032 D11) -----------------------------------------------------------
//
// Read-only views over the CRM-1/CRM-2 records and the lead core: no table of their own. A
// person's phone is the one typed into their most recent contact-form message; requests are the
// document requests and contact-form messages of their leads; notes and logged contacts are the
// lead history (DP-041). Every view needs `crm:read` and `lead:read` on the site and is audited
// with counts only. CRM-4 adds e-mail to the contact history (`CrmContactEntry.kind`).

/** CRM-3: the overview of the CRM (`/overview`). */
export const ADMIN_CRM_OVERVIEW_API = `${ADMIN_CRM_API}/overview`;

/** The cursor-paged list (pickers): people per answer. */
export const CRM_PEOPLE_PAGE_SIZE = 50;
/**
 * UX-SCALE-3 (DP-506): the sort choices of the numbered people list (`?page&pageSize&sort`).
 * `newest` is the cursor list's order (id, newest first).
 */
export const CRM_PEOPLE_SORTS = ["newest", "oldest", "updated_desc"] as const;
export type CrmPeopleSort = (typeof CRM_PEOPLE_SORTS)[number];
/** CRM-3: rows per section of a 360° view (leads, requests, contacts, notes). */
export const CRM_360_LIMIT = 100;
/** CRM-3: recently changed companies on the overview. */
export const CRM_OVERVIEW_RECENT = 5;

/** Filter `company` of the people list: with a company, without one, or one company's id. */
export const CrmPeopleCompanyFilterSchema = z.union([
  z.literal("any"),
  z.literal("none"),
  UuidSchema,
]);

const SiteKey = z.enum(["BV", "CORPORATE"]);

/** A person in the people list. */
export const CrmPersonSummarySchema = CrmPersonSchema.extend({
  siteKey: SiteKey,
  /** The account owner of the person's company (null: no company or no owner). */
  companyOwner: CrmCompanyOwnerSchema.nullable(),
  /** CRM-5: the person's own account owner, or null. */
  owner: CrmCompanyOwnerSchema.nullable(),
});
export type CrmPersonSummary = z.infer<typeof CrmPersonSummarySchema>;

export const CrmPeopleListResponseSchema = z.strictObject({
  items: z.array(CrmPersonSummarySchema).max(Math.max(...LIST_PAGE_SIZES)),
  /** The cursor list's next page (null in the numbered list, which answers `pagination`). */
  nextCursor: z.string().nullable(),
  /** UX-SCALE-3 (DP-506): with `page` / `pageSize`, the page answered and the total. */
  pagination: ListPaginationSchema.optional(),
  /** Sites the caller reads people of (crm:read and lead:read). */
  sites: z.array(CrmSiteSchema),
  /** CRM-5: of those, the sites where the caller may add and change people (crm:manage). */
  manageableSiteIds: z.array(UuidSchema),
});
export type CrmPeopleListResponse = z.infer<typeof CrmPeopleListResponseSchema>;

/** A document request of a lead, as the CRM shows it. */
export const CrmDocumentRequestSchema = z.strictObject({
  id: UuidSchema,
  createdAt: IsoDate,
  product: z.strictObject({ id: UuidSchema, code: z.string(), name: z.string() }),
  document: z.strictObject({ id: UuidSchema, title: z.string(), type: z.string() }),
});
export type CrmDocumentRequest = z.infer<typeof CrmDocumentRequestSchema>;

/** A lead with its requests, as the 360° views show it (identity null once anonymised). */
export const CrmLeadRecordSchema = z.strictObject({
  id: UuidSchema,
  person: PersonRef.nullable(),
  fullName: z.string().nullable(),
  email: z.string().nullable(),
  company: z.string().nullable(),
  country: z.string().nullable(),
  source: z.enum(["DOCUMENT_REQUEST", "CONTACT_FORM"]),
  status: LeadStatusSchema,
  assignedTo: CrmCompanyOwnerSchema.nullable(),
  requestCount: z.number().int().min(0),
  firstRequestAt: IsoDate,
  lastRequestAt: IsoDate,
  anonymised: z.boolean(),
  documentRequests: z.array(CrmDocumentRequestSchema).max(CRM_360_LIMIT),
  /** Contact-form messages of the lead (the text is in the contact history). */
  contactMessages: z
    .array(z.strictObject({ id: UuidSchema, createdAt: IsoDate, subject: z.string().nullable() }))
    .max(CRM_360_LIMIT),
});
export type CrmLeadRecord = z.infer<typeof CrmLeadRecordSchema>;

/**
 * One entry of a contact history: a contact-form message of the person (`FORM_MESSAGE`) or a
 * contact staff logged on a lead (`LOGGED_CONTACT`, DP-041). CRM-4 adds more kinds.
 */
export const CRM_CONTACT_KINDS = ["FORM_MESSAGE", "LOGGED_CONTACT"] as const;
export const CrmContactEntrySchema = z.strictObject({
  id: UuidSchema,
  kind: z.enum(CRM_CONTACT_KINDS),
  /** When the contact took place (message received, or the logged contact's time). */
  at: IsoDate,
  lead: z.strictObject({ id: UuidSchema, label: z.string().nullable() }),
  person: PersonRef.nullable(),
  /** LOGGED_CONTACT: who logged it; FORM_MESSAGE: null. */
  actor: CrmStaffSchema.nullable(),
  channel: z.enum(["EMAIL", "PHONE", "MEETING", "OTHER", "CONTACT_FORM"]),
  subject: z.string().nullable(),
  /** Message or summary; null once redacted (anonymised lead). */
  body: z.string().nullable(),
  phone: z.string().nullable(),
});
export type CrmContactEntry = z.infer<typeof CrmContactEntrySchema>;

/** A staff note written on a lead (DP-041), as the person's profile shows it. */
export const CrmLeadNoteSchema = z.strictObject({
  id: UuidSchema,
  createdAt: IsoDate,
  lead: z.strictObject({ id: UuidSchema, label: z.string().nullable() }),
  actor: CrmStaffSchema,
  /** Null once redacted (anonymised lead). */
  body: z.string().nullable(),
});
export type CrmLeadNote = z.infer<typeof CrmLeadNoteSchema>;

/** A sales step on a lead (DP-041: status or assignment), for a person's activities. */
export const CrmLeadEventSchema = z.strictObject({
  id: UuidSchema,
  kind: z.enum(["STATUS_CHANGED", "ASSIGNMENT_CHANGED"]),
  createdAt: IsoDate,
  lead: z.strictObject({ id: UuidSchema, label: z.string().nullable() }),
  actor: CrmStaffSchema,
  fromStatus: LeadStatusSchema.nullable(),
  toStatus: LeadStatusSchema.nullable(),
  fromAssignee: CrmStaffSchema.nullable(),
  toAssignee: CrmStaffSchema.nullable(),
});
export type CrmLeadEvent = z.infer<typeof CrmLeadEventSchema>;

/** The leads (with requests) of a company's people. */
export const CrmCompanyLeadsResponseSchema = z.strictObject({
  leads: z.array(CrmLeadRecordSchema).max(CRM_360_LIMIT),
  /** More leads exist than shown. */
  truncated: z.boolean(),
});
export type CrmCompanyLeadsResponse = z.infer<typeof CrmCompanyLeadsResponseSchema>;

/** The contact history of a company's people (newest first). */
export const CrmContactHistoryResponseSchema = z.strictObject({
  items: z.array(CrmContactEntrySchema).max(CRM_360_LIMIT),
  truncated: z.boolean(),
});
export type CrmContactHistoryResponse = z.infer<typeof CrmContactHistoryResponseSchema>;

/** A person's 360° profile. */
export const CrmPersonProfileResponseSchema = z.strictObject({
  person: CrmPersonSchema,
  siteKey: SiteKey,
  /** The person's company with its account owner, or null. */
  company: CrmCompanySummarySchema.nullable(),
  /**
   * The person's own e-mail and phone (CRM-5) when entered; otherwise the newest e-mail address of
   * a live lead and the newest phone typed into the contact form.
   */
  email: z.string().nullable(),
  phone: z.string().nullable(),
  /** CRM-5: the person's own account owner, and the staff who may own it (empty unless canManage). */
  owner: CrmCompanyOwnerSchema.nullable(),
  owners: z.array(CrmOwnerCandidateSchema),
  leads: z.array(CrmLeadRecordSchema).max(CRM_360_LIMIT),
  contacts: z.array(CrmContactEntrySchema).max(CRM_360_LIMIT),
  notes: z.array(CrmLeadNoteSchema).max(CRM_360_LIMIT),
  leadEvents: z.array(CrmLeadEventSchema).max(CRM_360_LIMIT),
  /** The CRM history of the person (company changes, lead links), newest first. */
  activities: z.array(CrmActivitySchema).max(CRM_ACTIVITY_PAGE_SIZE),
  /** crm:manage on the person's site. */
  canManage: z.boolean(),
});
export type CrmPersonProfileResponse = z.infer<typeof CrmPersonProfileResponseSchema>;

/** CRM-5: entries of the overview's recent activity. */
export const CRM_OVERVIEW_ACTIVITY = 10;
/** CRM-5: staff rows of the overview's distribution (most customers first). */
export const CRM_OVERVIEW_STAFF_MAX = 50;

/**
 * CRM-5 (DP-337): customers per staff member — the companies and people they own and the open
 * leads assigned to them (null without lead:read). Real counts only.
 */
export const CrmStaffLoadSchema = z.strictObject({
  staff: CrmCompanyOwnerSchema,
  companies: z.number().int().min(0),
  people: z.number().int().min(0).nullable(),
  openLeads: z.number().int().min(0).nullable(),
});
export type CrmStaffLoad = z.infer<typeof CrmStaffLoadSchema>;

/**
 * The CRM overview: real counts of the sites the caller reads, and recently changed companies.
 * CRM-5 (DP-337) makes it the dashboard: new and open leads, the latest activity of the sites
 * (the CRM-4 timeline entries of every company, person and lead) and customers per staff member.
 */
export const CrmOverviewResponseSchema = z.strictObject({
  sites: z.array(CrmSiteSchema),
  counts: z.strictObject({
    companies: z.number().int().min(0),
    myCompanies: z.number().int().min(0),
    companiesWithoutOwner: z.number().int().min(0),
    /** Null without lead:read (people are shown through their leads). */
    people: z.number().int().min(0).nullable(),
    peopleWithoutCompany: z.number().int().min(0).nullable(),
    /** CRM-5: leads with status NEW, and open leads (NEW, CONTACTED, QUALIFIED); null without lead:read. */
    newLeads: z.number().int().min(0).nullable(),
    openLeads: z.number().int().min(0).nullable(),
  }),
  recentCompanies: z.array(CrmCompanySummarySchema).max(CRM_OVERVIEW_RECENT),
  /** CRM-5: newest first; empty without lead:read. */
  recentActivity: z.array(z.lazy(() => CrmTimelineItemSchema)).max(CRM_OVERVIEW_ACTIVITY),
  /** CRM-5: staff who own companies or people, or hold open leads (most first). */
  staffLoad: z.array(CrmStaffLoadSchema).max(CRM_OVERVIEW_STAFF_MAX),
});
export type CrmOverviewResponse = z.infer<typeof CrmOverviewResponseSchema>;

// --- CRM-4: unified contact history (ADR-032 D12) ----------------------------------------------
//
// One timeline per company and per person, newest first, read from the existing records without
// copying them: the CRM history (notes, logged contacts, company, owner and relation changes),
// the lead history (DP-041 notes, contacts, status and assignment changes), contact-form messages
// (BV and Corporate) and document (PDF) requests. One event is shown once: a person added to a
// company with their lead (two CRM-2 history rows written together) is one entry. Reading needs
// `crm:read` and `lead:read` on the site; staff with `crm:manage` (and `lead:read`) log notes,
// calls, meetings and e-mails. E-mails are logged by hand: no mailbox is read (CRM-6).

export const CRM_TIMELINE_PAGE_SIZE = 30;
export const CRM_CONTACT_SUBJECT_MAX = 200;
export const CRM_EMAIL_BODY_MAX = 20000;
export const CRM_EMAIL_FROM_MAX = 320;
export const CRM_EMAIL_TO_MAX = 1000;

/** What an entry is (also the filter of the timeline, `type`, several separated by commas). */
export const CRM_TIMELINE_TYPES = [
  "CALL",
  "MEETING",
  "EMAIL",
  "OTHER_CONTACT",
  "NOTE",
  "FORM_MESSAGE",
  "DOCUMENT_REQUEST",
  /** DP-468 (ADR-039 D5): every successful PDF download, visitor (grant) or member. */
  "DOCUMENT_DOWNLOAD",
  "STATUS_CHANGE",
  "OWNER_CHANGE",
  "RELATION_CHANGE",
] as const;
export const CrmTimelineTypeSchema = z.enum(CRM_TIMELINE_TYPES);
export type CrmTimelineType = z.infer<typeof CrmTimelineTypeSchema>;

/**
 * Where an entry is stored: CRM history, lead history, contact form, document request, synchronised
 * e-mail, document download (DP-468).
 */
export const CRM_TIMELINE_SOURCES = [
  "crm",
  "lead",
  "form",
  "document",
  "mail",
  "download",
] as const;

/** DP-468: how a PDF left — a visitor's request grant or a signed-in member (DP-466). */
export const DOCUMENT_DOWNLOAD_CHANNELS = ["VISITOR", "MEMBER"] as const;
export const DocumentDownloadChannelSchema = z.enum(DOCUMENT_DOWNLOAD_CHANNELS);
export type DocumentDownloadChannel = z.infer<typeof DocumentDownloadChannelSchema>;

/**
 * The change an entry records (STATUS_CHANGE, OWNER_CHANGE, RELATION_CHANGE): a company was
 * created, its account owner or a lead's assignee changed, a lead's status changed, a person
 * joined, moved or left a company, a lead joined or left a person, or a person was added to a
 * company with their lead (`PERSON_ADDED`, the two CRM-2 rows of one change as one entry).
 */
export const CRM_TIMELINE_EVENTS = [
  "COMPANY_CREATED",
  "COMPANY_OWNER",
  "LEAD_ASSIGNEE",
  "LEAD_STATUS",
  "PERSON_COMPANY",
  "LEAD_PERSON",
  "PERSON_ADDED",
  /** CRM-5: a person entered by hand; a person's own account owner changed. */
  "PERSON_CREATED",
  "PERSON_OWNER",
  /**
   * DP-467 (ADR-039 D4): a member's lead linked by the system to the one person of the same site
   * with the member's verified e-mail address (or to a person created for it). No staff actor.
   */
  "LEAD_PERSON_AUTO",
] as const;

const LeadRef = z.strictObject({ id: UuidSchema, label: z.string().nullable() });

export const CrmTimelineItemSchema = z.strictObject({
  /** Unique within a timeline: `<source>:<id>`. */
  key: z.string(),
  source: z.enum(CRM_TIMELINE_SOURCES),
  id: UuidSchema,
  type: CrmTimelineTypeSchema,
  /** When it happened (a logged contact: when it took place). */
  at: IsoDate,
  siteKey: SiteKey,
  /** The company and person it concerns, the lead it came through (label null: anonymised). */
  company: CrmCompanyRefSchema.nullable(),
  person: PersonRef.nullable(),
  lead: LeadRef.nullable(),
  /** The staff member who wrote it; null for what a visitor sent through a website form. */
  actor: CrmStaffSchema.nullable(),
  /** Contact channel of a logged contact (the lead history's or the CRM's). */
  channel: LeadContactChannelSchema.nullable(),
  subject: z.string().nullable(),
  /** Note, summary, message or e-mail text; null when there is none or it was redacted. */
  body: z.string().nullable(),
  /** A logged e-mail: direction, sender and recipient as typed. */
  email: z
    .strictObject({
      direction: z.enum(["INBOUND", "OUTBOUND"]),
      from: z.string(),
      to: z.string(),
    })
    .nullable(),
  /** The phone typed into a contact-form message. */
  phone: z.string().nullable(),
  /** A document request or download: the document and its product. */
  document: z
    .strictObject({
      title: z.string(),
      type: z.string(),
      product: z.strictObject({ code: z.string(), name: z.string() }),
    })
    .nullable(),
  event: z.enum(CRM_TIMELINE_EVENTS).nullable(),
  fromStatus: LeadStatusSchema.nullable(),
  toStatus: LeadStatusSchema.nullable(),
  /** Account owner or lead assignee before and after (OWNER_CHANGE). */
  fromStaff: CrmStaffSchema.nullable(),
  toStaff: CrmStaffSchema.nullable(),
  fromCompany: CrmCompanyRefSchema.nullable(),
  toCompany: CrmCompanyRefSchema.nullable(),
  fromPerson: PersonRef.nullable(),
  toPerson: PersonRef.nullable(),
  /**
   * CRM-6 (ADR-032 D15): an e-mail synchronised from a connected mailbox (source `mail`, type
   * EMAIL), shown while the e-mail integration is on and the caller reads synchronised e-mail.
   * `email` carries direction, sender and recipients; `body` a short excerpt.
   */
  mail: z
    .strictObject({
      messageId: UuidSchema,
      threadKey: z.string(),
      attachmentCount: z.number().int().nonnegative(),
      /** A possible repeat of an e-mail logged by hand (both are kept). */
      possibleDuplicateOf: UuidSchema.nullable(),
      /** CRM R3: written and sent from the CRM (not only found by the sync, not logged by hand). */
      sentFromCrm: z.boolean().optional(),
    })
    .nullable()
    .optional(),
  /**
   * DP-468 (ADR-039 D5): a document download (source `download`, type DOCUMENT_DOWNLOAD): the
   * channel and the reference printed on that copy (the request reference of a visitor, the
   * member reference "M-…" of a member); null once the lead was anonymised.
   */
  download: z
    .strictObject({
      channel: DocumentDownloadChannelSchema,
      reference: z.string().max(20).nullable(),
      revisionNumber: z.number().int().min(1).nullable(),
    })
    .nullable()
    .optional(),
});
export type CrmTimelineItem = z.infer<typeof CrmTimelineItemSchema>;

export const CrmTimelineResponseSchema = z.strictObject({
  items: z.array(CrmTimelineItemSchema).max(CRM_TIMELINE_PAGE_SIZE),
  /** Older entries (`cursor`), or null on the last page. */
  nextCursor: z.string().nullable(),
  /** The filter that was applied (empty: every type). */
  types: z.array(CrmTimelineTypeSchema),
  /** crm:manage and lead:read on the site: the caller logs entries. */
  canManage: z.boolean(),
  /** Company timeline: its people (to name one on a new entry). Person timeline: empty. */
  people: z.array(PersonRef),
  /** Person timeline: the person's company (new entries name it too). Company timeline: null. */
  company: CrmCompanyRefSchema.nullable(),
});
export type CrmTimelineResponse = z.infer<typeof CrmTimelineResponseSchema>;

const EntryText = (max: number) =>
  z.string().transform(clean).pipe(z.string().min(1).max(max).regex(MULTI_LINE));
const OptionalEntryText = (max: number) => optional(z.string().max(max).regex(MULTI_LINE));
/** When the contact took place: not in the future (5 minutes of clock skew allowed). */
const OccurredAt = IsoDate.refine((v) => Date.parse(v) <= Date.now() + 5 * 60_000, {
  message: "not in the future",
}).refine((v) => Date.parse(v) >= Date.UTC(2000, 0, 1), { message: "too early" });
/** Company timeline only: the person of the company the entry is about (optional). */
const PersonId = z
  .union([UuidSchema, z.literal(""), z.null()])
  .optional()
  .transform((v) => (v ? v.toLowerCase() : null));

/**
 * A new timeline entry: a note, a phone call, a meeting, another contact or an e-mail logged by
 * hand. A call, meeting or other contact needs a subject or a summary; an e-mail its direction,
 * subject, sender and recipient (the message is optional).
 */
export const CrmTimelineEntryInputSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("NOTE"),
    body: EntryText(CRM_NOTE_MAX),
    personId: PersonId,
  }),
  z
    .strictObject({
      type: z.enum(["CALL", "MEETING", "OTHER_CONTACT"]),
      occurredAt: OccurredAt,
      subject: optional(z.string().max(CRM_CONTACT_SUBJECT_MAX).regex(SINGLE_LINE)),
      body: OptionalEntryText(CRM_NOTE_MAX),
      personId: PersonId,
    })
    .refine((v) => v.subject !== null || v.body !== null, {
      message: "subject or body is required",
      path: ["subject"],
    }),
  z.strictObject({
    type: z.literal("EMAIL"),
    direction: z.enum(["INBOUND", "OUTBOUND"]),
    occurredAt: OccurredAt,
    subject: requiredLine(CRM_CONTACT_SUBJECT_MAX),
    from: requiredLine(CRM_EMAIL_FROM_MAX),
    to: requiredLine(CRM_EMAIL_TO_MAX),
    body: OptionalEntryText(CRM_EMAIL_BODY_MAX),
    personId: PersonId,
  }),
]);
export type CrmTimelineEntryInput = z.input<typeof CrmTimelineEntryInputSchema>;
export type CrmTimelineEntry = z.output<typeof CrmTimelineEntryInputSchema>;

export const CrmTimelineEntryResponseSchema = z.strictObject({ id: UuidSchema });
export type CrmTimelineEntryResponse = z.infer<typeof CrmTimelineEntryResponseSchema>;

// --- CRM-5: people entered by hand, their details and owner (ADR-032 D13) ----------------------
//
// A person may now exist without a lead and without a company: staff enter first name, last
// name, e-mail, phone, job title and a description (all optional except a name). For a person
// with leads the same fields are the person's own details, shown in front of what the leads say;
// the lead rows never change. Duplicates are suggested, never merged: saving asks first when
// another person or lead of the site has the same e-mail, phone or name (409 `possible_duplicate`,
// `confirmDistinct` saves anyway). A lead joins a person by hand (`/people/:id/leads`).

/** Field limits (the same as the database columns and CHECKs). */
export const CRM_PERSON_LIMITS = {
  firstName: 100,
  lastName: 100,
  email: 254,
  phone: 40,
  title: 120,
  description: 2000,
} as const;

/** Possible duplicates per answer (people and leads each). */
export const CRM_MATCHES_MAX = 10;

const PersonFields = {
  firstName: optional(z.string().max(CRM_PERSON_LIMITS.firstName).regex(SINGLE_LINE)),
  lastName: optional(z.string().max(CRM_PERSON_LIMITS.lastName).regex(SINGLE_LINE)),
  email: optional(CrmEmailSchema),
  phone: optional(CrmPhoneSchema),
  title: optional(z.string().max(CRM_PERSON_LIMITS.title).regex(SINGLE_LINE)),
  description: optional(z.string().max(CRM_PERSON_LIMITS.description).regex(MULTI_LINE)),
  /** The person's account owner (crm:manage on the person's site), or null for none. */
  ownerUserId: z
    .union([UuidSchema, z.literal(""), z.null()])
    .optional()
    .transform((v) => (v ? v.toLowerCase() : null)),
};

/** The fields of a person staff edit (for the audit: names of changed fields only). */
export const CRM_PERSON_FIELDS = [
  "firstName",
  "lastName",
  "email",
  "phone",
  "title",
  "description",
  "ownerUserId",
] as const;
export type CrmPersonField = (typeof CRM_PERSON_FIELDS)[number];

const needsName = (v: { firstName: string | null; lastName: string | null }) =>
  v.firstName !== null || v.lastName !== null;

/** A new person, with or without a company of the same site. */
export const CrmPersonCreateInputSchema = z
  .strictObject({
    siteId: UuidSchema,
    ...PersonFields,
    companyId: z
      .union([UuidSchema, z.literal(""), z.null()])
      .optional()
      .transform((v) => (v ? v.toLowerCase() : null)),
    confirmDistinct: z.boolean().optional(),
  })
  .refine(needsName, { message: "a first or last name is required", path: ["firstName"] });
export type CrmPersonCreateInput = z.input<typeof CrmPersonCreateInputSchema>;

/**
 * Save a person's own details (every field: a save replaces them all). A person without leads
 * keeps a name (409 `name_required` otherwise). The company has its own route (`/company`).
 */
export const CrmPersonUpdateInputSchema = z.strictObject({
  version: z.number().int().min(0),
  ...PersonFields,
  confirmDistinct: z.boolean().optional(),
});
export type CrmPersonUpdateInput = z.input<typeof CrmPersonUpdateInputSchema>;

/** Why another record may be the same person. */
export const CRM_MATCH_REASONS = ["email", "phone", "name"] as const;
export type CrmMatchReason = (typeof CRM_MATCH_REASONS)[number];

/** A person of the site that may be the same human. */
export const CrmPersonMatchSchema = z.strictObject({
  id: UuidSchema,
  displayName: z.string().nullable(),
  email: z.string().nullable(),
  company: CrmCompanyRefSchema.nullable(),
  reasons: z.array(z.enum(CRM_MATCH_REASONS)).min(1),
});
export type CrmPersonMatch = z.infer<typeof CrmPersonMatchSchema>;

/** A live lead of the site without a person that may be the same human. */
export const CrmLeadMatchSchema = z.strictObject({
  id: UuidSchema,
  fullName: z.string(),
  email: z.string(),
  company: z.string().nullable(),
  lastRequestAt: IsoDate,
  reasons: z.array(z.enum(CRM_MATCH_REASONS)).min(1),
});
export type CrmLeadMatch = z.infer<typeof CrmLeadMatchSchema>;

/** Possible duplicates of the details typed (`/people/matches`). */
export const CrmPersonMatchesResponseSchema = z.strictObject({
  people: z.array(CrmPersonMatchSchema).max(CRM_MATCHES_MAX),
  leads: z.array(CrmLeadMatchSchema).max(CRM_MATCHES_MAX),
});
export type CrmPersonMatchesResponse = z.infer<typeof CrmPersonMatchesResponseSchema>;

/** A lead (web request) joins this person. */
export const CrmPersonLeadInputSchema = z.strictObject({
  leadId: UuidSchema,
  /** The lead belongs to another person: move it here (otherwise 409 `other_person`). */
  confirmMove: z.boolean().optional(),
});
export type CrmPersonLeadInput = z.input<typeof CrmPersonLeadInputSchema>;

/** The answer of a create: the new person. */
export const CrmPersonCreatedResponseSchema = z.strictObject({ person: CrmPersonSchema });
export type CrmPersonCreatedResponse = z.infer<typeof CrmPersonCreatedResponseSchema>;
