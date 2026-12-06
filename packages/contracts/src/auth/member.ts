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
 * D10). Draft wording until the legal review (DP-465); a new wording gets a new version.
 *
 * DP-466 (ADR-039 D3): 2026-12-06 adds what a member's document download does — it is recorded in
 * the customer records (CRM) with the member's profile details and the file is watermarked for
 * the member. The text is the one source for every page that shows it and for the evidence hash
 * the API stores (`MemberNoticeAcknowledgement`); the site dictionaries repeat it (a test keeps
 * them equal). The evidence version names the language: `<version>.<locale>`, as the lead texts.
 */
export const MEMBER_PRIVACY_NOTICE_VERSION = "2026-12-06";

/** The legal review state of the member notice. Production needs APPROVED (DP-465, ADR-039 D3). */
export const MEMBER_PRIVACY_NOTICE_REVIEW: "DRAFT" | "APPROVED" = "DRAFT";

export const MEMBER_PRIVACY_NOTICE_TEXT: Readonly<Record<MemberLocale, string>> = {
  en: "We use your details to run your member account: to confirm your e-mail address, review your registration and give you access to documents. When you download a document, we record the download (document, time, your name, company, country and e-mail address) in our customer records, and the file is marked with your name, company and member reference. Our sales team may use these records to follow up on your interest. We do not use your details for marketing.",
  nl: "We gebruiken uw gegevens om uw ledenaccount te beheren: om uw e-mailadres te bevestigen, uw registratie te beoordelen en u toegang tot documenten te geven. Wanneer u een document downloadt, leggen we de download (document, tijdstip, uw naam, bedrijf, land en e-mailadres) vast in ons klantenbestand en wordt het bestand gemarkeerd met uw naam, bedrijf en ledenreferentie. Ons verkoopteam kan deze gegevens gebruiken om uw interesse op te volgen. We gebruiken uw gegevens niet voor marketing.",
};

/** The evidence version of the member notice in one language (`2026-12-06.en`). */
export function memberNoticeVersion(locale: MemberLocale): string {
  return `${MEMBER_PRIVACY_NOTICE_VERSION}.${locale}`;
}

/**
 * Whether the member notice may be relied on in this deployment: anywhere but production, or in
 * production once its legal review is approved (DP-465). Member downloads that write customer
 * records and the acknowledgement itself are closed otherwise (fail closed, ADR-039 D3).
 */
export function memberNoticePublishable(
  deployEnv: string,
  review: "DRAFT" | "APPROVED" = MEMBER_PRIVACY_NOTICE_REVIEW,
): boolean {
  return deployEnv !== "production" || review === "APPROVED";
}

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
  /**
   * DP-466: the language of the notice text the form showed (the page's language, which may differ
   * from the e-mail language `locale`). Absent: `locale`. With the current version, the
   * registration stores the acknowledgement evidence (ADR-039 D3).
   */
  privacyNoticeLocale: MemberLocaleSchema.optional(),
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
  /**
   * DP-466 (ADR-039): what a member download needs besides an ACTIVE membership — the current
   * member notice acknowledged once (its version) and a profile with name, company and country
   * (the customer record is written from it).
   */
  downloads: z.strictObject({
    /** Member downloads are offered in this deployment (production: after DP-465 approval). */
    open: z.boolean(),
    noticeVersion: z.string().max(20),
    noticeAcknowledged: z.boolean(),
    profileComplete: z.boolean(),
  }),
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

/**
 * DP-466 (ADR-039 D3): the member confirms the current member notice once (account page or the
 * document page). The version must be the current one and the language one of the member
 * languages; the API stores the evidence (version, language, SHA-256 of the text, time). A repeat
 * changes nothing (204 both times).
 */
export const MemberNoticeAcknowledgeRequestSchema = z.strictObject({
  version: z.string().trim().min(1).max(20),
  locale: MemberLocaleSchema,
  /** Where it was confirmed (evidence only). */
  source: z.enum(["DOCUMENT_PAGE", "ACCOUNT_PAGE"]),
});
export type MemberNoticeAcknowledgeRequest = z.infer<typeof MemberNoticeAcknowledgeRequestSchema>;

/**
 * DP-466: why an ACTIVE member's download was refused before anything was written — 409
 * CONFLICT_STATE with one of these details (the site sends the member to the account page).
 */
export const MEMBER_DOWNLOAD_NOTICE_REQUIRED = { path: "privacyNotice", rule: "required" } as const;
export const MEMBER_DOWNLOAD_PROFILE_INCOMPLETE = { path: "profile", rule: "incomplete" } as const;

/**
 * DP-468 (ADR-039 D6): one download operation. The site's download link carries a fresh key per
 * click (`?op=`) and forwards it in this header; a technical repeat of the same operation (same
 * key, same grant or member, same document) is delivered again without a second record.
 */
export const DOWNLOAD_OPERATION_HEADER = "x-dp-download-op";
export const DOWNLOAD_OPERATION_KEY_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;

/** Paths of the member API (relative to the API origin). */
export const MEMBER_AUTH_API = "/api/v1/auth/member";
