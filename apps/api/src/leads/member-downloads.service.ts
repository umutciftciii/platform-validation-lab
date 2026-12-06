/**
 * DP-466 / DP-467 / DP-468 (ADR-039): the customer record of a signed-in member's download.
 *
 * Called by the public document route after the PDF was stamped for the member and BEFORE the bytes
 * leave (as the grant of a visitor download is counted first, ADR-016 D5): if recording fails, the
 * file is not sent. ONE transaction whose database context is the site plus the member's verified
 * e-mail (lead part) and the member session (member part, lead-data.ts):
 *
 *  1. a repeated operation (DP-468: the same download key of the site, already recorded for this
 *     membership and document) is delivered again without a second record; a key recorded for
 *     anyone else refuses the delivery;
 *  2. the lead of the site and the member's verified e-mail is created or updated with the
 *     profile details (one lead per site and e-mail: never a new lead per download);
 *  3. one MEMBER request (no form, no grant, no marketing consent; the evidence is the member
 *     notice version the member confirmed and the SHA-256 of its text) and its one download row
 *     (size and SHA-256 of the stamped bytes, the operation key);
 *  4. DP-467: the database links the lead to the member's CRM person when that is unambiguous
 *     (`crm_member_lead_autolink`); the outcome goes to the audit event, never personal data.
 *
 * No staff notification is queued for a member download (the request form of a visitor queues
 * one); the CRM timeline shows every download (DP-468).
 */
import { createHash } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { isFreeMailDomain } from "@dream/contracts";
import type { Db } from "../iam/db.js";
import { Clock } from "../iam/http/clock.js";
import type { RequestContext } from "../iam/http/request-context.js";
import type { MemberDocumentScope } from "../iam/member/member-access.js";
import type { MemberLeadAutolinkOutcome } from "../iam/lead-data.js";
import { PublicRateLimitService } from "../iam/public-rate-limit.js";
import type { PublicSite } from "../iam/public-site.js";
import { writeAudit } from "../iam/staff/audit-writer.js";
import { newRequestReference } from "./consent.js";

export interface MemberDownloadTarget {
  productId: string;
  documentId: string;
  revisionId: string;
  revisionNumber: number;
  policy: "LEAD_REQUIRED" | "MEMBERS_ONLY";
}

/** recorded: written now; repeat: the same operation was recorded before; foreign: refuse. */
export type MemberDownloadOutcome =
  { kind: "recorded"; crm: MemberLeadAutolinkOutcome } | { kind: "repeat" } | { kind: "foreign" };

function isUniqueViolation(e: unknown): boolean {
  return typeof e === "object" && e !== null && (e as { code?: unknown }).code === "P2002";
}

@Injectable()
export class MemberDownloadsService {
  constructor(
    @Inject(Clock) private readonly clock: Clock,
    @Inject(PublicRateLimitService) private readonly limits: PublicRateLimitService,
  ) {}

  async record(
    site: PublicSite,
    scope: MemberDocumentScope,
    target: MemberDownloadTarget,
    delivered: Buffer,
    ctx: RequestContext,
    operationKey: string | null,
  ): Promise<MemberDownloadOutcome> {
    const notice = scope.notice;
    if (!notice || !scope.profileComplete || !scope.company || !scope.country) {
      // The caller checks both first (409); a race with a profile change lands here.
      return { kind: "foreign" };
    }
    const company = scope.company;
    const country = scope.country;
    const now = this.clock.now();
    const sha256 = createHash("sha256").update(delivered).digest("hex");
    const ipPrefixHmac = this.limits.ipPrefixDigest(ctx);
    const fullName = scope.fullName.slice(0, 120).trim();
    const companyName = company.slice(0, 160).trim();

    const write = () =>
      site.leadData(
        { leadEmail: scope.email, memberSessionToken: scope.sessionToken },
        async (db, tools): Promise<MemberDownloadOutcome> => {
          if (operationKey) {
            const seen = await db.leadDocumentDownload.findFirst({
              where: { siteId: site.siteId, operationKey },
              select: { requestId: true, channel: true },
            });
            if (seen) {
              const request =
                seen.channel === "MEMBER"
                  ? await db.leadDocumentRequest.findFirst({
                      where: { id: seen.requestId, siteId: site.siteId },
                      select: { membershipId: true, documentId: true },
                    })
                  : null;
              return request?.membershipId === scope.membershipId &&
                request.documentId === target.documentId
                ? { kind: "repeat" }
                : { kind: "foreign" };
            }
          }
          const existing = await db.lead.findFirst({
            where: { siteId: site.siteId, email: scope.email },
            select: { id: true },
          });
          const details = {
            fullName,
            company: companyName,
            country,
            freeMailDomain: isFreeMailDomain(scope.email),
            lastRequestAt: now,
          };
          const lead = existing
            ? await db.lead.update({
                where: { id: existing.id },
                data: { ...details, requestCount: { increment: 1 } },
                select: { id: true },
              })
            : await db.lead.create({
                data: {
                  ...details,
                  siteId: site.siteId,
                  email: scope.email,
                  requestCount: 1,
                  firstRequestAt: now,
                },
                select: { id: true },
              });
          const request = await db.leadDocumentRequest.create({
            data: {
              reference: newRequestReference(),
              leadId: lead.id,
              siteId: site.siteId,
              productId: target.productId,
              documentId: target.documentId,
              revisionId: target.revisionId,
              fullName,
              company: companyName,
              country,
              privacyNoticeVersion: notice.version,
              privacyNoticeSha256: notice.sha256,
              marketingConsent: false,
              locale: notice.locale,
              ipPrefixHmac,
              requestId: ctx.requestId,
              createdAt: now,
              channel: "MEMBER",
              membershipId: scope.membershipId,
            },
            select: { id: true },
          });
          const download = await db.leadDocumentDownload.create({
            data: {
              requestId: request.id,
              grantId: null,
              siteId: site.siteId,
              byteSize: delivered.length,
              sha256,
              httpRequestId: ctx.requestId,
              deliveredAt: now,
              channel: "MEMBER",
              operationKey,
            },
            select: { id: true },
          });
          const crm = await tools.memberLeadAutolink(lead.id);
          await writeAudit(db as unknown as Db, {
            actorType: "SYSTEM",
            action: "catalog.document_member_download",
            resourceType: "product_document",
            resourceId: target.documentId,
            scopeType: "SITE",
            siteId: site.siteId,
            outcome: "SUCCESS",
            metadata: {
              membershipId: scope.membershipId,
              reference: scope.reference,
              policy: target.policy,
              revisionId: target.revisionId,
              revisionNumber: target.revisionNumber,
              requestId: request.id,
              downloadId: download.id,
              leadId: lead.id,
              newLead: !existing,
              crmLink: crm,
              privacyNoticeVersion: notice.version,
              sha256,
              ipPrefix: ctx.ipPrefix,
            },
            requestId: ctx.requestId,
          });
          return { kind: "recorded", crm };
        },
      );
    try {
      return await write();
    } catch (e) {
      // The member's first download twice at once (the lead), or the same operation key twice:
      // the second attempt sees the other one's rows.
      if (!isUniqueViolation(e)) throw e;
    }
    try {
      return await write();
    } catch (e) {
      // Still taken: the key belongs to a row this member cannot see.
      if (isUniqueViolation(e)) return { kind: "foreign" };
      throw e;
    }
  }
}
