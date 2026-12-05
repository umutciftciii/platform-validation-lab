/**
 * Admin contracts of customer memberships (DP-039 / DP-040, ADR-037): list, detail, status
 * decisions and member document access. Reading needs membership:read on the membership's site;
 * every change needs membership:manage there (a sensitive permission: fresh MFA step-up). Customer
 * data stays inside its site (ADR-017).
 */
import { z } from "zod";
import { UuidSchema } from "../auth/common.js";
import { CustomerMembershipStatusSchema, MemberLocaleSchema } from "../auth/member.js";

const IsoDate = z.iso.datetime({ offset: true });

export const ADMIN_MEMBERS_API = "/api/v1/admin/members";

export const AdminMemberListQuerySchema = z.strictObject({
  siteId: UuidSchema.optional(),
  status: CustomerMembershipStatusSchema.optional(),
  /** Matches e-mail, name or company (case-insensitive, contains). */
  q: z.string().trim().max(200).optional(),
  page: z.coerce.number().int().min(1).max(10_000).optional(),
});
export type AdminMemberListQuery = z.infer<typeof AdminMemberListQuerySchema>;

export const AdminMemberListItemSchema = z.strictObject({
  id: UuidSchema,
  siteId: UuidSchema,
  siteKey: z.enum(["BV", "CORPORATE"]),
  email: z.string().max(320),
  displayName: z.string().max(200).nullable(),
  company: z.string().max(200).nullable(),
  country: z.string().length(2).nullable(),
  status: CustomerMembershipStatusSchema,
  createdAt: IsoDate,
  verifiedAt: IsoDate.nullable(),
  lastLoginAt: IsoDate.nullable(),
});
export type AdminMemberListItem = z.infer<typeof AdminMemberListItemSchema>;

export const AdminMemberListResponseSchema = z.strictObject({
  items: z.array(AdminMemberListItemSchema).max(100),
  total: z.number().int().min(0),
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1),
  /** Status counts over the sites the caller may read (filters other than status applied). */
  counts: z.record(CustomerMembershipStatusSchema, z.number().int().min(0)),
  /** Sites the caller may read memberships on (filter options). */
  sites: z.array(
    z.strictObject({ id: UuidSchema, key: z.enum(["BV", "CORPORATE"]), name: z.string() }),
  ),
  /** Whether the caller may decide memberships on at least one of those sites. */
  canManage: z.boolean(),
});
export type AdminMemberListResponse = z.infer<typeof AdminMemberListResponseSchema>;

export const AdminMemberDocumentAccessSchema = z.strictObject({
  id: UuidSchema,
  documentId: UuidSchema,
  title: z.string().max(200),
  type: z.enum(["TDS", "SDS", "COA", "OTHER"]),
  language: z.string().max(35),
  productName: z.string().max(300),
  /** The document is still an ACTIVE MEMBERS_ONLY document (else the row grants nothing). */
  effective: z.boolean(),
  grantedAt: IsoDate,
  grantedBy: z.string().max(200).nullable(),
});
export type AdminMemberDocumentAccess = z.infer<typeof AdminMemberDocumentAccessSchema>;

export const AdminMemberDetailSchema = z.strictObject({
  id: UuidSchema,
  siteId: UuidSchema,
  siteKey: z.enum(["BV", "CORPORATE"]),
  userId: UuidSchema,
  email: z.string().max(320),
  displayName: z.string().max(200).nullable(),
  company: z.string().max(200).nullable(),
  jobTitle: z.string().max(120).nullable(),
  phone: z.string().max(40).nullable(),
  country: z.string().length(2).nullable(),
  locale: MemberLocaleSchema,
  status: CustomerMembershipStatusSchema,
  statusReason: z.string().max(500).nullable(),
  allMemberDocuments: z.boolean(),
  createdAt: IsoDate,
  verifiedAt: IsoDate.nullable(),
  activatedAt: IsoDate.nullable(),
  suspendedAt: IsoDate.nullable(),
  decidedAt: IsoDate.nullable(),
  decidedBy: z.string().max(200).nullable(),
  lastLoginAt: IsoDate.nullable(),
  version: z.number().int().min(0),
  documents: z.array(AdminMemberDocumentAccessSchema).max(500),
  /**
   * CRM records of the same site with this e-mail address (people and their companies). `null`:
   * the caller does not hold crm:read on the site (the panel is hidden, nothing is revealed).
   */
  crm: z
    .strictObject({
      people: z
        .array(
          z.strictObject({
            id: UuidSchema,
            name: z.string().max(300),
            companyId: UuidSchema.nullable(),
            companyName: z.string().max(200).nullable(),
          }),
        )
        .max(20),
    })
    .nullable(),
  /** Leads of the same site with this e-mail address; `null` without lead:read on the site. */
  leads: z
    .strictObject({
      items: z
        .array(
          z.strictObject({
            id: UuidSchema,
            status: z.string().max(40),
            lastRequestAt: IsoDate,
          }),
        )
        .max(20),
    })
    .nullable(),
  /** What the caller may do now (membership:manage on the site and the status allows it). */
  actions: z.strictObject({
    activate: z.boolean(),
    suspend: z.boolean(),
    reopen: z.boolean(),
    manageDocuments: z.boolean(),
  }),
});
export type AdminMemberDetail = z.infer<typeof AdminMemberDetailSchema>;

export const MEMBER_DECISIONS = ["activate", "suspend", "reopen"] as const;
export type MemberDecision = (typeof MEMBER_DECISIONS)[number];

/** activate: reason optional; suspend and reopen: reason required (audited, shown to staff). */
export const AdminMemberDecisionRequestSchema = z.strictObject({
  reason: z.string().trim().max(500).optional(),
  /** Optimistic concurrency: the version the decision was made on. */
  version: z.number().int().min(0),
});
export type AdminMemberDecisionRequest = z.infer<typeof AdminMemberDecisionRequestSchema>;

export const AdminMemberDocumentScopeRequestSchema = z.strictObject({
  allMemberDocuments: z.boolean(),
  version: z.number().int().min(0),
});
export type AdminMemberDocumentScopeRequest = z.infer<typeof AdminMemberDocumentScopeRequestSchema>;

export const AdminMemberDocumentGrantRequestSchema = z.strictObject({ documentId: UuidSchema });
export type AdminMemberDocumentGrantRequest = z.infer<typeof AdminMemberDocumentGrantRequestSchema>;

/** Member-only documents of a site that can be opened to members (the picker). */
export const AdminMemberDocumentOptionsResponseSchema = z.strictObject({
  items: z
    .array(
      z.strictObject({
        id: UuidSchema,
        title: z.string().max(200),
        type: z.enum(["TDS", "SDS", "COA", "OTHER"]),
        language: z.string().max(35),
        productName: z.string().max(300),
        /** Shown on this site (pinned by its publisher). */
        shownOnSite: z.boolean(),
      }),
    )
    .max(500),
});
export type AdminMemberDocumentOptionsResponse = z.infer<
  typeof AdminMemberDocumentOptionsResponseSchema
>;
