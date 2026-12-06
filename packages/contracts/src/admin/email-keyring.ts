/**
 * CRM-EMAIL-UX (ADR-032 D26): the e-mail keyring (DP_EMAIL_ENC_KEYS), set up and rotated by the
 * system owner under CRM → E-mail → Settings → Encryption.
 *
 * - The keys live in DP_EMAIL_ENC_KEYS and/or the API's protected key file
 *   (DP_EMAIL_KEYRING_DIR, a dedicated volume). Never in the database, never in an answer: the
 *   panel gets versions, where each comes from and a short fingerprint (a hash, to compare with
 *   the owner's own copy of an imported key) — never a key.
 * - Set-up only when no key exists anywhere (an existing key is never replaced) and no encrypted
 *   record is waiting for a lost key. Rotation adds a new version (the old ones keep decrypting)
 *   and re-encrypts every record; a rotation can be rolled back (its version is withdrawn — kept,
 *   still decrypting — and the records go back to the previous version). Nothing deletes a key.
 * - Every route answers 404 to anyone but the system owner; set-up, rotation, re-encryption and
 *   roll-back need `email_integration:manage` with a fresh MFA step-up and a reason, and go to the
 *   protected audit stream (versions and counts only).
 */
import { z } from "zod";
import { CrmEmailTransportSchema } from "./crm-email.js";

const IsoDate = z.iso.datetime({ offset: true });

export const EMAIL_KEYRING_API = "/api/v1/admin/owner/email-keyring";

export const EmailKeyringStateSchema = z.enum([
  "ready",
  "missing",
  "invalid",
  "conflict",
  "reused",
]);
export type EmailKeyringState = z.infer<typeof EmailKeyringStateSchema>;

export const EmailKeyringSourceSchema = z.enum(["environment", "file", "both", "none"]);

export const EmailKeyringVersionSchema = z.strictObject({
  version: z.number().int().positive(),
  source: z.enum(["environment", "file", "both"]),
  /** A short hash of the key ("xxxx-xxxx-xxxx"), never the key. */
  fingerprint: z.string().regex(/^[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}$/),
  current: z.boolean(),
  /** A rolled-back rotation: no longer used to encrypt, still decrypts. */
  withdrawn: z.boolean(),
  addedAt: IsoDate.nullable(),
  origin: z.enum(["generated", "imported"]).nullable(),
  /** Encrypted records using this version. */
  records: z.number().int().nonnegative(),
});
export type EmailKeyringVersion = z.infer<typeof EmailKeyringVersionSchema>;

export const EmailKeyringStatusSchema = z.strictObject({
  state: EmailKeyringStateSchema,
  source: EmailKeyringSourceSchema,
  current: z.number().int().positive().nullable(),
  versions: z.array(EmailKeyringVersionSchema),
  /** The protected key file (DP_EMAIL_KEYRING_DIR). */
  store: z.strictObject({
    configured: z.boolean(),
    writable: z.boolean(),
    present: z.boolean(),
    problem: z.enum(["unreadable", "malformed"]).nullable(),
  }),
  records: z.strictObject({
    total: z.number().int().nonnegative(),
    /** Records under a version that is not the current one (re-encryption pending). */
    notCurrent: z.number().int().nonnegative(),
    /** Records under a version no key exists for (they cannot be read). */
    unknownVersion: z.number().int().nonnegative(),
  }),
  transport: CrmEmailTransportSchema,
  /**
   * The API started without a usable keyring while the integration was on: the new key works for
   * storing secrets at once, but connecting and synchronising need the API restarted once.
   */
  restartRequired: z.boolean(),
  canSetUp: z.boolean(),
  canRotate: z.boolean(),
  /** The current version came from a rotation in the key file and may be rolled back. */
  canRollBack: z.boolean(),
});
export type EmailKeyringStatus = z.infer<typeof EmailKeyringStatusSchema>;

const Reason = z.string().trim().min(3).max(300);
/** 32 random bytes, base64url (43 characters; padding tolerated). */
const ImportedKey = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_-]{43}={0,1}$/, "a base64url 32-byte key");

/** `POST …/email-keyring/setup` and `…/rotate`: a key made on the server, or the owner's own. */
export const EmailKeyringKeyInputSchema = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("generate"), reason: Reason }),
  z.strictObject({ mode: z.literal("import"), key: ImportedKey, reason: Reason }),
]);
export type EmailKeyringKeyInput = z.input<typeof EmailKeyringKeyInputSchema>;

/** `POST …/email-keyring/reencrypt`: resume an interrupted re-encryption. */
export const EmailKeyringReasonInputSchema = z.strictObject({ reason: Reason });

/** `POST …/email-keyring/rollback`: withdraw the current (rotated) version. */
export const EmailKeyringRollbackInputSchema = z.strictObject({
  version: z.number().int().positive(),
  reason: Reason,
});

export const EmailKeyringRewriteSchema = z.strictObject({
  /** Records now under the target version. */
  rewritten: z.number().int().nonnegative(),
  alreadyCurrent: z.number().int().nonnegative(),
  /** Changed by the synchronisation meanwhile (already under the new version; checked again). */
  changedMeanwhile: z.number().int().nonnegative(),
  /** Could not be decrypted (left as they were). */
  failed: z.number().int().nonnegative(),
});
export type EmailKeyringRewrite = z.infer<typeof EmailKeyringRewriteSchema>;

export const EmailKeyringChangeResponseSchema = z.strictObject({
  status: EmailKeyringStatusSchema,
  /** The re-encryption of a rotation, resumption or roll-back (null for a set-up). */
  rewrite: EmailKeyringRewriteSchema.nullable(),
  /** The new key's fingerprint (set-up / rotation), to compare with the owner's own copy. */
  fingerprint: z.string().nullable(),
});
export type EmailKeyringChangeResponse = z.infer<typeof EmailKeyringChangeResponseSchema>;

export const EMAIL_KEYRING_CHECKS = ["store", "keyring", "roundtrip", "records"] as const;

/** `POST …/email-keyring/verify`: proves the keyring works — nothing is changed. */
export const EmailKeyringVerifyResponseSchema = z.strictObject({
  checkedAt: IsoDate,
  ok: z.boolean(),
  checks: z.array(
    z.strictObject({
      check: z.enum(EMAIL_KEYRING_CHECKS),
      outcome: z.enum(["pass", "warn", "fail", "skipped"]),
      code: z.string().regex(/^[a-z0-9_]{1,64}$/),
    }),
  ),
  records: z.array(
    z.strictObject({
      kind: z.enum(["mailbox", "oauth_state", "provider_secret"]),
      total: z.number().int().nonnegative(),
      readable: z.number().int().nonnegative(),
    }),
  ),
});
export type EmailKeyringVerifyResponse = z.infer<typeof EmailKeyringVerifyResponseSchema>;
