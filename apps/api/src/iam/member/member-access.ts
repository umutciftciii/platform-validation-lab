/**
 * What a signed-in member may open on the site (DP-040, ADR-037 D8). The catalogue asks here
 * before it hands out a MEMBERS_ONLY document; nothing else decides member access.
 *
 * A member document opens only when ALL of these hold:
 *  - a valid member session of this site app (sessions.ts: customer, live, same security version,
 *    user ACTIVE);
 *  - the member's membership on this site is ACTIVE (pending or suspended: nothing opens);
 *  - the membership opens every member document of the site (`allMemberDocuments`) or a live
 *    (not revoked) access row names the document.
 * Rows are read in the member's own database context (member-data.ts): the database itself shows
 * only that member's membership and access rows.
 */
import { Inject, Injectable } from "@nestjs/common";
import { PrismaService } from "../../prisma/prisma.service.js";
import type { RequestContext } from "../http/request-context.js";
import { inMemberContext } from "../member-data.js";
import { writeAudit } from "../staff/audit-writer.js";
import { MemberSessionService } from "./sessions.js";

export interface MemberDocumentScope {
  membershipId: string;
  userId: string;
  /** Watermark recipient: "<name> (<company>)" or the name alone. */
  recipientLabel: string;
  /** Watermark reference of the membership ("M-" + 8 hex characters). */
  reference: string;
  all: boolean;
  documentIds: readonly string[];
}

export function memberReference(membershipId: string): string {
  return `M-${membershipId.replace(/-/g, "").slice(0, 8).toUpperCase()}`;
}

@Injectable()
export class MemberAccessService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(MemberSessionService) private readonly sessions: MemberSessionService,
  ) {}

  /**
   * The documents the member of this request may open on `siteId`: "no_session" without a valid
   * member session, "inactive" while the membership is not ACTIVE (pending or suspended).
   */
  async scope(
    ctx: RequestContext,
    siteId: string,
  ): Promise<MemberDocumentScope | "no_session" | "inactive"> {
    const session = await this.sessions.find(ctx, siteId);
    if (!session) return "no_session";
    return inMemberContext(
      this.prisma,
      { kind: "member", sessionToken: session.token },
      async (tx) => {
        const m = await tx.customerMembership.findUnique({
          where: { userId_siteId: { userId: session.userId, siteId } },
          select: { id: true, status: true, company: true, allMemberDocuments: true },
        });
        if (!m || m.status !== "ACTIVE") return "inactive" as const;
        const rows = m.allMemberDocuments
          ? []
          : await tx.memberDocumentAccess.findMany({
              where: { membershipId: m.id, revokedAt: null },
              select: { documentId: true },
            });
        const name = session.user.displayName?.trim() || session.user.email;
        return {
          membershipId: m.id,
          userId: session.userId,
          recipientLabel: m.company ? `${name} (${m.company})` : name,
          reference: memberReference(m.id),
          all: m.allMemberDocuments,
          documentIds: rows.map((r) => r.documentId),
        };
      },
    );
  }

  /**
   * DP-464 (ADR-038): whether the member of this request holds an ACTIVE membership on `siteId`
   * (members-only specification values). False without a valid member session, while the
   * membership waits or is suspended, and for any other site. Read in the member context
   * (RLS: the session's own membership only).
   */
  async isActive(ctx: RequestContext, siteId: string): Promise<boolean> {
    const session = await this.sessions.find(ctx, siteId);
    if (!session) return false;
    return inMemberContext(
      this.prisma,
      { kind: "member", sessionToken: session.token },
      async (tx) => {
        const m = await tx.customerMembership.findUnique({
          where: { userId_siteId: { userId: session.userId, siteId } },
          select: { status: true },
        });
        return m?.status === "ACTIVE";
      },
    );
  }

  /** Whether the scope opens one document. */
  static opens(scope: MemberDocumentScope, documentId: string): boolean {
    return scope.all || scope.documentIds.includes(documentId);
  }

  /** The audit record of a member download (after the bytes were stamped). */
  async recordDownload(
    ctx: RequestContext,
    siteId: string,
    scope: MemberDocumentScope,
    download: { documentId: string; revisionId: string; revisionNumber: number },
  ): Promise<void> {
    await writeAudit(this.prisma, {
      actorType: "SYSTEM",
      action: "catalog.document_member_download",
      resourceType: "product_document",
      resourceId: download.documentId,
      scopeType: "SITE",
      siteId,
      outcome: "SUCCESS",
      metadata: {
        membershipId: scope.membershipId,
        reference: scope.reference,
        revisionId: download.revisionId,
        revisionNumber: download.revisionNumber,
        ipPrefix: ctx.ipPrefix,
      },
      requestId: ctx.requestId,
    });
  }
}
