/**
 * Customer membership contracts of the public sites (DP-039 / DP-040, ADR-037).
 *
 * The site's own server forwards these requests to `/api/v1/auth/member/*` with the site's proxy
 * key; the member session lives in `__Host-dp_member_session` (Lax). Single-use tokens (e-mail
 * verification, password reset) travel in the URL fragment of the e-mailed link and then in a
 * JSON body only, never in a path or query. Requests that could reveal whether an address is
 * registered (register, resend, forgot) always answer 202 with the same body.
 */
import { z } from "zod";
import { CredentialTokenSchema, EmailSchema, PasswordSchema, UuidSchema } from "./common.js";
import { DocumentTypeSchema } from "../admin/catalog-documents.js";

const IsoDate = z.iso.datetime({ offset: true });

/** Languages a member registers in and gets e-mails in (the BV site's public languages). */
export const MEMBER_LOCALES = ["en", "nl"] as const;
export const MemberLocaleSchema = z.enum(MEMBER_LOCALES);
export type MemberLocale = z.infer<typeof MemberLocaleSchema>;

export const CUSTOMER_MEMBERSHIP_STATUSES = [
  "PENDING_VERIFICATION",
  "PENDING_APPROVAL",
  "ACTIVE",
  "SUSPENDED",
] as const;
export const CustomerMembershipStatusSchema = z.enum(CUSTOMER_MEMBERSHIP_STATUSES);
export type CustomerMembershipStatus = z.infer<typeof CustomerMembershipStatusSchema>;

/** Empty strings become null; otherwise trimmed. */
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => (v ? v : null));

export const MemberProfileFieldsSchema = z.strictObject({
  displayName: z.string().trim().min(1).max(200),
  company: optionalText(200),
  jobTitle: optionalText(120),
  phone: z
    .string()
    .trim()
    .max(40)
    .nullable()
    .optional()
    .transform((v) => (v ? v : null))
    .refine((v) => v === null || /^\+?[0-9][0-9 ().-]{3,38}$/.test(v), { message: "phone" }),
  country: z
    .string()
    .trim()
    .toUpperCase()
    .nullable()
    .optional()
    .transform((v) => (v ? v : null))
    .refine((v) => v === null || /^[A-Z]{2}$/.test(v), { message: "country" }),
  locale: MemberLocaleSchema,
});
export type MemberProfileFields = z.infer<typeof MemberProfileFieldsSchema>;

/**
 * The version of the member privacy notice the registration form shows (the site's texts, ADR-037
 * D10). Draft wording until the legal review (backlog); a new wording gets a new version.
 */
export const MEMBER_PRIVACY_NOTICE_VERSION = "2026-12-05";

/**
 * Registration. The privacy notice of the site must be confirmed (`privacyNoticeAccepted`); its
 * version is recorded with the registration (audit). The password policy (15+ characters without
 * MFA, breached list) is checked by the API: 422 AUTH_PASSWORD_POLICY.
 */
export const MemberRegisterRequestSchema = MemberProfileFieldsSchema.extend({
  email: EmailSchema,
  password: PasswordSchema,
  privacyNoticeAccepted: z.literal(true),
  privacyNoticeVersion: z.string().trim().min(1).max(40),
});
export type MemberRegisterRequest = z.infer<typeof MemberRegisterRequestSchema>;

/** The answer of register, resend and forgot: the same whatever the address is. */
export const MemberAcceptedResponseSchema = z.strictObject({ accepted: z.literal(true) });
export type MemberAcceptedResponse = z.infer<typeof MemberAcceptedResponseSchema>;

export const MemberEmailRequestSchema = z.strictObject({
  email: EmailSchema,
  locale: MemberLocaleSchema,
});
export type MemberEmailRequest = z.infer<typeof MemberEmailRequestSchema>;

export const MemberTokenRequestSchema = z.strictObject({ token: CredentialTokenSchema });
export type MemberTokenRequest = z.infer<typeof MemberTokenRequestSchema>;

export const MemberLoginRequestSchema = z.strictObject({
  email: EmailSchema,
  password: PasswordSchema,
});
export type MemberLoginRequest = z.infer<typeof MemberLoginRequestSchema>;

/**
 * A correct password of an address whose e-mail is not verified yet answers 409 CONFLICT_STATE
 * with this detail (only after the password was right, so it reveals nothing to a guesser).
 */
export const MEMBER_UNVERIFIED_DETAIL = { path: "email", rule: "unverified" } as const;

export const MemberPasswordResetRequestSchema = z.strictObject({
  token: CredentialTokenSchema,
  password: PasswordSchema,
});
export type MemberPasswordResetRequest = z.infer<typeof MemberPasswordResetRequestSchema>;

export const MemberPasswordChangeRequestSchema = z.strictObject({
  currentPassword: PasswordSchema,
  newPassword: PasswordSchema,
});
export type MemberPasswordChangeRequest = z.infer<typeof MemberPasswordChangeRequestSchema>;

export const MemberProfileUpdateRequestSchema = MemberProfileFieldsSchema;
export type MemberProfileUpdateRequest = z.infer<typeof MemberProfileUpdateRequestSchema>;

/** The signed-in member on this site (`GET /api/v1/auth/member/session`). */
export const MemberSessionResponseSchema = z.strictObject({
  member: z.strictObject({
    email: z.string().max(320),
    displayName: z.string().max(200).nullable(),
    company: z.string().max(200).nullable(),
    jobTitle: z.string().max(120).nullable(),
    phone: z.string().max(40).nullable(),
    country: z.string().length(2).nullable(),
    locale: MemberLocaleSchema,
    status: CustomerMembershipStatusSchema,
    memberSince: IsoDate,
    activatedAt: IsoDate.nullable(),
  }),
  /** Member-only content is open (status ACTIVE). */
  access: z.boolean(),
});
export type MemberSessionResponse = z.infer<typeof MemberSessionResponseSchema>;

/** A member-only document opened to the signed-in member (`GET .../member/documents`). */
export const MemberDocumentSchema = z.strictObject({
  id: UuidSchema,
  type: DocumentTypeSchema,
  title: z.string().max(200),
  language: z.string().max(35),
  productSlug: z.string().max(200),
  productName: z.string().max(300),
  revisionNumber: z.number().int().min(1),
  byteSize: z.number().int().min(0),
  updatedAt: IsoDate,
});
export type MemberDocument = z.infer<typeof MemberDocumentSchema>;

export const MemberDocumentListResponseSchema = z.strictObject({
  items: z.array(MemberDocumentSchema).max(500),
});
export type MemberDocumentListResponse = z.infer<typeof MemberDocumentListResponseSchema>;

/** Paths of the member API (relative to the API origin). */
export const MEMBER_AUTH_API = "/api/v1/auth/member";
