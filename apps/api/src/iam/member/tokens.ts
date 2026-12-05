/**
 * Single-use tokens of the member flows (DP-039, ADR-037): e-mail verification and password
 * reset. Same rules as the staff tokens (credentials.ts): 256 random bits, only the SHA-256
 * stored, bound to the user's security version, one live token per user and purpose, five
 * failures invalidate it. Member tokens additionally carry the site and its app (database CHECK
 * and trigger): a link of one site never works on another.
 */
import type { CredentialTokenPurpose } from "../../generated/prisma/client.js";
import { generateToken, hashToken, isWellFormedToken } from "../auth/tokens.js";
import type { Db } from "../db.js";
import type { SiteApp } from "./sessions.js";

export type MemberTokenPurpose = Extract<
  CredentialTokenPurpose,
  "EMAIL_VERIFICATION" | "PASSWORD_RESET"
>;

export const MEMBER_TOKEN_TTL_MINUTES: Readonly<Record<MemberTokenPurpose, number>> = {
  EMAIL_VERIFICATION: 24 * 60,
  PASSWORD_RESET: 30,
};

export async function issueMemberToken(
  db: Db,
  input: {
    userId: string;
    purpose: MemberTokenPurpose;
    securityVersion: number;
    app: SiteApp;
    siteId: string;
    now: Date;
  },
): Promise<{ token: string; id: string; expiresAt: Date }> {
  await db.userCredentialToken.updateMany({
    where: { userId: input.userId, purpose: input.purpose, consumedAt: null, invalidatedAt: null },
    data: { invalidatedAt: input.now },
  });
  const token = generateToken();
  const expiresAt = new Date(
    input.now.getTime() + MEMBER_TOKEN_TTL_MINUTES[input.purpose] * 60_000,
  );
  const row = await db.userCredentialToken.create({
    data: {
      userId: input.userId,
      purpose: input.purpose,
      tokenHash: hashToken(token),
      securityVersion: input.securityVersion,
      app: input.app,
      siteId: input.siteId,
      expiresAt,
      createdAt: input.now,
      createdByType: "SYSTEM",
      createdByUserId: null,
    },
    select: { id: true },
  });
  return { token, id: row.id, expiresAt };
}

export interface LiveMemberToken {
  id: string;
  user: {
    id: string;
    email: string;
    emailNormalized: string;
    displayName: string | null;
    status: "PENDING" | "ACTIVE" | "SUSPENDED" | "DEACTIVATED";
    emailVerifiedAt: Date | null;
    securityVersion: number;
  };
}

/** The token if it is live for `purpose` on this site and app; null otherwise (one answer). */
export async function findLiveMemberToken(
  db: Db,
  raw: string,
  purpose: MemberTokenPurpose,
  app: SiteApp,
  siteId: string,
  now: Date,
): Promise<LiveMemberToken | null> {
  if (!isWellFormedToken(raw)) return null;
  const row = await db.userCredentialToken.findUnique({
    where: { tokenHash: hashToken(raw) },
    select: {
      id: true,
      purpose: true,
      app: true,
      siteId: true,
      expiresAt: true,
      consumedAt: true,
      invalidatedAt: true,
      securityVersion: true,
      user: {
        select: {
          id: true,
          email: true,
          emailNormalized: true,
          displayName: true,
          kind: true,
          status: true,
          emailVerifiedAt: true,
          securityVersion: true,
        },
      },
    },
  });
  if (
    !row ||
    row.purpose !== purpose ||
    row.app !== app ||
    row.siteId !== siteId ||
    row.consumedAt !== null ||
    row.invalidatedAt !== null ||
    row.expiresAt.getTime() <= now.getTime() ||
    row.securityVersion !== row.user.securityVersion ||
    row.user.kind !== "CUSTOMER" ||
    row.user.status === "DEACTIVATED" ||
    row.user.status === "SUSPENDED"
  ) {
    return null;
  }
  return { id: row.id, user: row.user };
}

/** Links carry the token in the fragment: it never reaches a server log or a Referer header. */
export function memberLink(
  siteBaseUrl: string,
  locale: string,
  page: "verify" | "reset",
  token: string,
): string {
  return `${siteBaseUrl.replace(/\/+$/, "")}/${locale}/account/${page}#t=${token}`;
}
