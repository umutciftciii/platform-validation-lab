/**
 * The only way into the customer membership tables for the API (DP-039, ADR-037).
 *
 * "CustomerMembership" and "MemberDocumentAccess" have row-level security for dp_app (migration
 * 20270117090000_dp_039_customer_membership): without a context of the current transaction they
 * show no row. `inMemberContext` opens ONE interactive transaction, sets the context with
 * `set_config(..., true)` (transaction-local, so nothing leaks to the next user of the pooled
 * connection) and hands the callback the transaction client:
 *
 *  - staff: the raw admin session token (the DP-103 setter). The database finds the sites where
 *    the session's user holds membership:read / membership:manage, or is the system owner.
 *  - member: the raw member session token. The database checks the session (site app, customer,
 *    live, same security version) and opens only that member's row on the session's site.
 *  - public: the site of the proxy key and a normalised e-mail. Opens that customer's membership
 *    on that site (registration, verification, password reset), never an access row.
 *
 * Any membership query outside `inMemberContext` sees nothing (fail closed); the integration
 * tests cover every caller.
 */
import type { Prisma, PrismaClient } from "../generated/prisma/client.js";

export type MemberDataContext =
  | { kind: "staff"; sessionToken: string }
  | { kind: "member"; sessionToken: string }
  | { kind: "public"; siteId: string; email: string };

export async function setMemberContext(
  tx: Prisma.TransactionClient,
  context: MemberDataContext,
): Promise<void> {
  if (context.kind === "staff") {
    await tx.$executeRaw`SELECT leads_rls_set_staff_context(${context.sessionToken})`;
  } else if (context.kind === "member") {
    await tx.$executeRaw`SELECT members_rls_set_member_context(${context.sessionToken})`;
  } else {
    await tx.$executeRaw`SELECT members_rls_set_public_context(${context.siteId}::uuid,
      ${context.email})`;
  }
}

export async function inMemberContext<T>(
  prisma: PrismaClient,
  context: MemberDataContext,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await setMemberContext(tx, context);
    return fn(tx);
  });
}
