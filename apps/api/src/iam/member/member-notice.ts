/**
 * DP-466 (ADR-039 D3): evidence that a member confirmed the member privacy notice.
 *
 * The notice text is the contracts' `MEMBER_PRIVACY_NOTICE_TEXT` of one language; a row of
 * "MemberNoticeAcknowledgement" stores its version (`<version>.<locale>`), language and the SHA-256
 * of that exact text. A member download needs a row of the CURRENT version (any language); the
 * member confirms it once — at registration, on the account page or on a document page — never
 * per download. Rows are read and written in a context where the membership is visible (member
 * or registration context; row-level security, migration 20270119090000).
 */
import {
  MEMBER_PRIVACY_NOTICE_TEXT,
  MEMBER_PRIVACY_NOTICE_VERSION,
  memberNoticeVersion,
  type MemberLocale,
} from "@dream/contracts";
import type { Prisma } from "../../generated/prisma/client.js";
import { evidenceSha256 } from "../../leads/consent.js";

export interface MemberNoticeEvidence {
  /** `2026-12-06.en`: the version and the language of the text the member confirmed. */
  version: string;
  locale: MemberLocale;
  sha256: string;
}

/**
 * DP-466: a member download writes the customer record from the profile, which needs a name, a
 * company and a country (the lead's required details).
 */
export function memberProfileComplete(
  displayName: string | null | undefined,
  m: { company: string | null; country: string | null },
): boolean {
  return Boolean(displayName?.trim() && m.company?.trim() && m.country);
}

/** The evidence of the current notice text in one language. */
export function memberNoticeEvidence(locale: MemberLocale): MemberNoticeEvidence {
  return {
    version: memberNoticeVersion(locale),
    locale,
    sha256: evidenceSha256(MEMBER_PRIVACY_NOTICE_TEXT[locale]),
  };
}

/** The member's confirmation of the current notice version (the latest, any language), or null. */
export async function currentNoticeAcknowledgement(
  tx: Prisma.TransactionClient,
  membershipId: string,
): Promise<MemberNoticeEvidence | null> {
  const row = await tx.memberNoticeAcknowledgement.findFirst({
    where: { membershipId, version: { startsWith: `${MEMBER_PRIVACY_NOTICE_VERSION}.` } },
    orderBy: { acknowledgedAt: "desc" },
    select: { version: true, locale: true, sha256: true },
  });
  if (!row) return null;
  return { version: row.version, locale: row.locale === "nl" ? "nl" : "en", sha256: row.sha256 };
}

/**
 * Stores the confirmation of the current notice in `locale` unless that version is already
 * stored (a repeat changes nothing). Returns whether a row was written.
 */
export async function recordNoticeAcknowledgement(
  tx: Prisma.TransactionClient,
  input: {
    membershipId: string;
    siteId: string;
    locale: MemberLocale;
    source: "REGISTRATION" | "DOCUMENT_PAGE" | "ACCOUNT_PAGE";
    requestId: string;
  },
): Promise<boolean> {
  const evidence = memberNoticeEvidence(input.locale);
  const existing = await tx.memberNoticeAcknowledgement.findUnique({
    where: {
      membershipId_version: { membershipId: input.membershipId, version: evidence.version },
    },
    select: { id: true },
  });
  if (existing) return false;
  await tx.memberNoticeAcknowledgement.create({
    data: {
      membershipId: input.membershipId,
      siteId: input.siteId,
      version: evidence.version,
      locale: evidence.locale,
      sha256: evidence.sha256,
      source: input.source,
      requestId: input.requestId,
    },
    select: { id: true },
  });
  return true;
}
