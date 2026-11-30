/**
 * DP-391 (ADR-032 D24): who CRM e-mail may be sent to — the platform's send policy, managed by
 * the system owner under System administration → E-mail sending.
 *
 * - TEST (the default, also when nothing was ever chosen): only the allowed addresses and
 *   `@domain`s receive mail: the entries saved here plus the deployment's
 *   DP_EMAIL_SEND_ALLOWLIST (kept for existing set-ups: a deployment configured through `.env`
 *   keeps its list). An empty list in TEST sends to nobody.
 * - LIVE: any valid address. Every other rule stays: the sending mailbox is the author's own,
 *   connected with sending granted, crm:manage on its site, one send per compose form, the
 *   provider's own limits. The environment list is not applied in LIVE.
 * - The API applies the policy to every send and retry before anything is recorded, the same way
 *   for Gmail, Microsoft 365 and IMAP / SMTP (no provider decides it).
 * - Every route answers 404 to anyone but the system owner; changes need the owner-only
 *   permission `email_integration:manage` with a fresh MFA step-up and a reason, and are written
 *   to the protected audit stream (`owner.email_send_*`: mode, versions, entry kind — never an
 *   address).
 */
import { z } from "zod";
// EMAIL_SEND_MODES / EmailSendModeSchema live in crm-email.ts (the e-mail page shows the mode).
import { CrmEmailTransportSchema, EmailSendModeSchema } from "./crm-email.js";

export const EMAIL_SEND_POLICY_API = "/api/v1/admin/owner/email-send-policy";

/** At most this many entries are saved in the platform's list (the environment's: 100). */
export const EMAIL_SEND_ALLOW_MAX = 500;

/** An address (`name@example.com`) or a whole domain (`@example.com`), lower case. */
export const EmailSendAllowEntrySchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .regex(
    /^(?:[^@\s<>"(),;:]+@|@)[^@\s<>"(),;:]+\.[^@\s<>"(),;:]+$/,
    "an address or an @domain entry",
  );

const IsoDate = z.iso.datetime({ offset: true });
const Reason = z.string().trim().min(3).max(300);

export const EmailSendAllowItemSchema = z.strictObject({
  entry: z.string(),
  /** database: saved here (may be removed here); environment: DP_EMAIL_SEND_ALLOWLIST. */
  source: z.enum(["database", "environment"]),
  createdAt: IsoDate.nullable(),
  createdBy: z.string().nullable(),
});
export type EmailSendAllowItem = z.infer<typeof EmailSendAllowItemSchema>;

export const EmailSendPolicyResponseSchema = z.strictObject({
  mode: EmailSendModeSchema,
  /** The stored policy's version (optimistic lock); null while nothing was ever chosen (TEST). */
  version: z.number().int().positive().nullable(),
  updatedAt: IsoDate.nullable(),
  updatedBy: z.string().nullable(),
  /** The allowed addresses and domains of TEST, the platform's first. */
  entries: z.array(EmailSendAllowItemSchema),
  /** Where provider calls go in this deployment (off / fake / live). */
  transport: CrmEmailTransportSchema,
});
export type EmailSendPolicyResponse = z.infer<typeof EmailSendPolicyResponseSchema>;

/** `POST …/email-send-policy/mode` (step-up): TEST ⇄ LIVE. */
export const EmailSendModeInputSchema = z.strictObject({
  mode: EmailSendModeSchema,
  /** The version the owner saw (null: nothing stored yet). */
  version: z.number().int().positive().nullable(),
  reason: Reason,
});
export type EmailSendModeInput = z.input<typeof EmailSendModeInputSchema>;

/** `POST …/email-send-policy/entries` (step-up): add to the list. */
export const EmailSendAllowAddInputSchema = z.strictObject({
  entry: EmailSendAllowEntrySchema,
  reason: Reason,
});
export type EmailSendAllowAddInput = z.input<typeof EmailSendAllowAddInputSchema>;

/** `POST …/email-send-policy/entries/remove` (step-up): remove a saved entry. */
export const EmailSendAllowRemoveInputSchema = z.strictObject({
  entry: EmailSendAllowEntrySchema,
  reason: Reason,
});
export type EmailSendAllowRemoveInput = z.input<typeof EmailSendAllowRemoveInputSchema>;
