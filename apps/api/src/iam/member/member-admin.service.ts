/**
 * Admin → Members (DP-039 / DP-040, ADR-037 D9): customer memberships of the public sites.
 *
 *  - Reading needs membership:read on the membership's site (customer data, ADR-017): the list and
 *    every detail view are audited with the grants behind the read.
 *  - Every change needs membership:manage there, a sensitive permission: without a fresh MFA
 *    step-up the answer is AUTH_STEP_UP_REQUIRED (the admin asks for the step-up and repeats).
 *  - Decisions: activate (PENDING_APPROVAL → ACTIVE), suspend (PENDING_APPROVAL or ACTIVE →
 *    SUSPENDED; reason required), reopen (SUSPENDED → ACTIVE; reason required). Optimistic
 *    concurrency on `version`; the database (customer_membership_guard) checks the transition
 *    graph again and stamps who decided and when.
 *  - Member documents: either every member-only document of the site, or single documents opened
 *    and withdrawn one by one (rows are revoked, never deleted).
 *  - A membership never touches staff roles: staff and customer permissions do not mix.
 * All membership rows are read and written in this admin session's database context
 * (member-data.ts): row-level security opens only the sites the database finds for the session.
 */
import { Inject, Injectable } from "@nestjs/common";
import {
  AdminMemberDecisionRequestSchema,
  AdminMemberDocumentGrantRequestSchema,
  AdminMemberDocumentScopeRequestSchema,
  AdminMemberListQuerySchema,
  type AdminMemberDetail,
  type AdminMemberDocumentOptionsResponse,
  type AdminMemberListItem,
  type AdminMemberListResponse,
  type CustomerMembershipStatus,
  type MemberDecision,
} from "@dream/contracts";
import type { Prisma } from "../../generated/prisma/client.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { ApiError, parseBody } from "../http/api-error.js";
import type { RequestContext } from "../http/request-context.js";
import { StaffAccessService, type StaffAccess } from "../staff/access.js";
import type { Target } from "../authorization.js";

export const MEMBERSHIP_READ = "membership:read";
export const MEMBERSHIP_MANAGE = "membership:manage";
export const MEMBERS_PAGE_SIZE = 25;

const STATUSES: readonly CustomerMembershipStatus[] = [
  "PENDING_VERIFICATION",
  "PENDING_APPROVAL",
  "ACTIVE",
  "SUSPENDED",
];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Which status a decision leads to, from which statuses. */
const DECISIONS: Readonly<
  Record<
    MemberDecision,
    { from: readonly CustomerMembershipStatus[]; to: CustomerMembershipStatus; reason: boolean }
  >
> = {
  activate: { from: ["PENDING_APPROVAL"], to: "ACTIVE", reason: false },
  suspend: { from: ["PENDING_APPROVAL", "ACTIVE"], to: "SUSPENDED", reason: true },
  reopen: { from: ["SUSPENDED"], to: "ACTIVE", reason: true },
};

const MEMBER_SELECT = {
  id: true,
  siteId: true,
  userId: true,
  status: true,
  company: true,
  jobTitle: true,
  phone: true,
  country: true,
  locale: true,
  allMemberDocuments: true,
  statusReason: true,
  verifiedAt: true,
  activatedAt: true,
  suspendedAt: true,
  decidedById: true,
  decidedAt: true,
  version: true,
  createdAt: true,
  user: { select: { email: true, displayName: true, lastLoginAt: true } },
} as const;

type MemberRow = Prisma.CustomerMembershipGetPayload<{ select: typeof MEMBER_SELECT }>;

const iso = (d: Date | null): string | null => d?.toISOString() ?? null;
const site = (siteId: string): Target => ({ scope: "site", siteId });

@Injectable()
export class MemberAdminService {
  constructor(
    @Inject(StaffAccessService) private readonly access: StaffAccessService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
  ) {}

  /** One transaction in this admin session's database context. */
  private data<T>(
    access: StaffAccess,
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    return access.memberData(fn);
  }

  /** The permission on the site, a stale step-up as AUTH_STEP_UP_REQUIRED (sensitive). */
  private async requireManage(access: StaffAccess, siteId: string, id: string): Promise<void> {
    const refusal = access.refusal(MEMBERSHIP_MANAGE, site(siteId));
    if (refusal === null) return;
    await access.denied(
      MEMBERSHIP_MANAGE,
      { type: "customer_membership", id },
      refusal,
      site(siteId),
    );
    throw new ApiError(refusal === "mfa_required" ? "AUTH_STEP_UP_REQUIRED" : "FORBIDDEN");
  }

  /** The membership if the caller may read it (404 otherwise: an IDOR looks like an unknown id). */
  private async readable(access: StaffAccess, rawId: string): Promise<MemberRow> {
    if (!UUID.test(rawId)) throw new ApiError("NOT_FOUND");
    const id = rawId.toLowerCase();
    const row = await this.data(access, (tx) =>
      tx.customerMembership.findUnique({ where: { id }, select: MEMBER_SELECT }),
    );
    if (!row || !access.allows(MEMBERSHIP_READ, site(row.siteId))) {
      await access.denied(MEMBERSHIP_READ, { type: "customer_membership", id }, "not_found");
      throw new ApiError("NOT_FOUND");
    }
    return row;
  }

  private item(row: MemberRow, keyOf: Map<string, "BV" | "CORPORATE">): AdminMemberListItem {
    return {
      id: row.id,
      siteId: row.siteId,
      siteKey: keyOf.get(row.siteId) ?? "BV",
      email: row.user.email,
      displayName: row.user.displayName,
      company: row.company,
      country: row.country,
      status: row.status,
      createdAt: row.createdAt.toISOString(),
      verifiedAt: iso(row.verifiedAt),
      lastLoginAt: iso(row.user.lastLoginAt),
    };
  }

  async list(ctx: RequestContext, rawQuery: unknown): Promise<AdminMemberListResponse> {
    const query = parseBody(AdminMemberListQuerySchema, rawQuery);
    const access = await this.access.begin(ctx);
    const readable = access.sitesWith(MEMBERSHIP_READ);
    if (readable.length === 0) {
      await access.denied(MEMBERSHIP_READ, { type: "customer_membership", id: null }, "no_grant");
      throw new ApiError("FORBIDDEN");
    }
    if (query.siteId && !readable.includes(query.siteId)) {
      await access.require(MEMBERSHIP_READ, site(query.siteId), {
        type: "customer_membership",
        id: null,
      });
    }
    const siteIds = query.siteId ? [query.siteId] : readable;
    const q = query.q?.trim();
    const base: Prisma.CustomerMembershipWhereInput = {
      siteId: { in: siteIds },
      ...(q
        ? {
            OR: [
              { company: { contains: q, mode: "insensitive" } },
              { user: { emailNormalized: { contains: q.toLowerCase() } } },
              { user: { displayName: { contains: q, mode: "insensitive" } } },
            ],
          }
        : {}),
    };
    const where = query.status ? { ...base, status: query.status } : base;
    const page = query.page ?? 1;
    const { rows, total, grouped } = await this.data(access, async (tx) => ({
      rows: await tx.customerMembership.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (page - 1) * MEMBERS_PAGE_SIZE,
        take: MEMBERS_PAGE_SIZE,
        select: MEMBER_SELECT,
      }),
      total: await tx.customerMembership.count({ where }),
      grouped: await tx.customerMembership.groupBy({
        by: ["status"],
        where: base,
        _count: { _all: true },
      }),
    }));
    const counts = Object.fromEntries(STATUSES.map((s) => [s, 0])) as Record<
      CustomerMembershipStatus,
      number
    >;
    for (const g of grouped) counts[g.status] = g._count._all;
    const keyOf = new Map(access.sites.map((s) => [s.id, s.key]));
    await access.audit(access.db({ siteIds, includePlatform: siteIds.length > 1 }), {
      action: "member.list_viewed",
      resourceType: "customer_membership",
      resourceId: null,
      siteId: siteIds.length === 1 ? (siteIds[0] as string) : null,
      permission: MEMBERSHIP_READ,
      metadata: {
        siteIds,
        count: rows.length,
        status: query.status ?? null,
        searched: Boolean(q),
        page,
        accessAssignmentIds: access.grantRefs(MEMBERSHIP_READ, siteIds),
      },
    });
    return {
      items: rows.map((r) => this.item(r, keyOf)),
      total,
      page,
      pageSize: MEMBERS_PAGE_SIZE,
      counts,
      sites: access.sites
        .filter((s) => readable.includes(s.id))
        .map((s) => ({ id: s.id, key: s.key, name: s.name })),
      canManage: readable.some((id) => this.mayManage(access, id)),
    };
  }

  /** Whether the caller holds membership:manage on the site (a stale step-up still counts). */
  private mayManage(access: StaffAccess, siteId: string): boolean {
    const r = access.refusal(MEMBERSHIP_MANAGE, site(siteId));
    return r === null || r === "mfa_required";
  }

  async detail(ctx: RequestContext, id: string): Promise<AdminMemberDetail> {
    const access = await this.access.begin(ctx);
    const row = await this.readable(access, id);
    const out = await this.compose(access, row);
    await access.audit(access.db({ siteIds: [row.siteId], includePlatform: false }), {
      action: "member.viewed",
      resourceType: "customer_membership",
      resourceId: row.id,
      siteId: row.siteId,
      permission: MEMBERSHIP_READ,
      metadata: {
        documents: out.documents.length,
        crmPanel: out.crm !== null,
        leadPanel: out.leads !== null,
        accessAssignmentIds: access.grantRefs(MEMBERSHIP_READ, [row.siteId]),
      },
    });
    return out;
  }

  private async compose(access: StaffAccess, row: MemberRow): Promise<AdminMemberDetail> {
    const target = site(row.siteId);
    const email = row.user.email.toLowerCase();
    const grants = await this.data(access, (tx) =>
      tx.memberDocumentAccess.findMany({
        where: { membershipId: row.id, revokedAt: null },
        orderBy: { grantedAt: "asc" },
        select: {
          id: true,
          documentId: true,
          grantedAt: true,
          grantedById: true,
          document: {
            select: {
              title: true,
              type: true,
              language: true,
              status: true,
              accessPolicy: true,
              product: { select: { name: true } },
            },
          },
        },
      }),
    );
    const names = await access.staffNames(
      [row.decidedById, ...grants.map((g) => g.grantedById)].filter((x): x is string => !!x),
    );
    // Related records of the same site, read-only and only with their own read permission.
    const scope = { siteIds: [row.siteId], includePlatform: false };
    // The scoped client refuses a to-one relation into a site-bound model (CrmPerson.company):
    // people and their companies are two reads of the same site.
    const crm = access.allows("crm:read", target)
      ? {
          people: await access.crmData(scope, async (db) => {
            const people = await db.crmPerson.findMany({
              where: { siteId: row.siteId, email },
              take: 20,
              orderBy: { createdAt: "asc" },
              select: { id: true, firstName: true, lastName: true, companyId: true },
            });
            const companyIds = [
              ...new Set(people.map((p) => p.companyId).filter((x): x is string => !!x)),
            ];
            const companies = companyIds.length
              ? await db.crmCompany.findMany({
                  where: { siteId: row.siteId, id: { in: companyIds } },
                  select: { id: true, name: true },
                })
              : [];
            const companyName = new Map(companies.map((c) => [c.id, c.name]));
            return people.map((p) => ({
              id: p.id,
              name: [p.firstName, p.lastName].filter(Boolean).join(" ") || email,
              companyId: p.companyId,
              companyName: (p.companyId && companyName.get(p.companyId)) ?? null,
            }));
          }),
        }
      : null;
    const leads = access.allows("lead:read", target)
      ? {
          items: (
            await access.leadData(scope, (db) =>
              db.lead.findMany({
                where: { siteId: row.siteId, email },
                take: 20,
                orderBy: { lastRequestAt: "desc" },
                select: { id: true, status: true, lastRequestAt: true },
              }),
            )
          ).map((l) => ({
            id: l.id,
            status: l.status,
            lastRequestAt: l.lastRequestAt.toISOString(),
          })),
        }
      : null;
    const manage = this.mayManage(access, row.siteId);
    return {
      id: row.id,
      siteId: row.siteId,
      siteKey: access.sites.find((s) => s.id === row.siteId)?.key ?? "BV",
      userId: row.userId,
      email: row.user.email,
      displayName: row.user.displayName,
      company: row.company,
      jobTitle: row.jobTitle,
      phone: row.phone,
      country: row.country,
      locale: row.locale === "nl" ? "nl" : "en",
      status: row.status,
      statusReason: row.statusReason,
      allMemberDocuments: row.allMemberDocuments,
      createdAt: row.createdAt.toISOString(),
      verifiedAt: iso(row.verifiedAt),
      activatedAt: iso(row.activatedAt),
      suspendedAt: iso(row.suspendedAt),
      decidedAt: iso(row.decidedAt),
      decidedBy: row.decidedById ? (names.get(row.decidedById) ?? null) : null,
      lastLoginAt: iso(row.user.lastLoginAt),
      version: row.version,
      documents: grants.map((g) => ({
        id: g.id,
        documentId: g.documentId,
        title: g.document.title,
        type: g.document.type,
        language: g.document.language,
        productName: g.document.product.name,
        effective: g.document.status === "ACTIVE" && g.document.accessPolicy === "MEMBERS_ONLY",
        grantedAt: g.grantedAt.toISOString(),
        grantedBy: names.get(g.grantedById) ?? null,
      })),
      crm,
      leads,
      actions: {
        activate: manage && DECISIONS.activate.from.includes(row.status),
        suspend: manage && DECISIONS.suspend.from.includes(row.status),
        reopen: manage && DECISIONS.reopen.from.includes(row.status),
        manageDocuments: manage && row.status !== "PENDING_VERIFICATION",
      },
    };
  }

  async decide(
    ctx: RequestContext,
    id: string,
    decision: MemberDecision,
    body: unknown,
  ): Promise<AdminMemberDetail> {
    const req = parseBody(AdminMemberDecisionRequestSchema, body);
    const rule = DECISIONS[decision];
    const access = await this.access.begin(ctx);
    const row = await this.readable(access, id);
    await this.requireManage(access, row.siteId, row.id);
    const reason = req.reason?.trim() || null;
    if (rule.reason && !reason) {
      throw new ApiError("VALIDATION_FAILED", [{ path: "reason", rule: "required" }]);
    }
    if (!rule.from.includes(row.status)) {
      throw new ApiError("CONFLICT_STATE", [{ path: "status", rule: "transition" }]);
    }
    await this.data(access, async (tx) => {
      const { count } = await tx.customerMembership.updateMany({
        where: { id: row.id, version: req.version, status: { in: [...rule.from] } },
        data: { status: rule.to, statusReason: reason },
      });
      if (count !== 1) throw new ApiError("CONFLICT_STATE", [{ path: "version", rule: "stale" }]);
      await access.audit(tx, {
        action: `member.${decision === "activate" ? "activated" : decision === "suspend" ? "suspended" : "reopened"}`,
        resourceType: "customer_membership",
        resourceId: row.id,
        siteId: row.siteId,
        permission: MEMBERSHIP_MANAGE,
        metadata: { from: row.status, to: rule.to, reasonGiven: Boolean(reason) },
      });
    });
    return this.compose(access, await this.readable(access, row.id));
  }

  async setDocumentScope(
    ctx: RequestContext,
    id: string,
    body: unknown,
  ): Promise<AdminMemberDetail> {
    const req = parseBody(AdminMemberDocumentScopeRequestSchema, body);
    const access = await this.access.begin(ctx);
    const row = await this.readable(access, id);
    await this.requireManage(access, row.siteId, row.id);
    if (row.status === "PENDING_VERIFICATION") {
      throw new ApiError("CONFLICT_STATE", [{ path: "status", rule: "unverified" }]);
    }
    if (row.allMemberDocuments !== req.allMemberDocuments) {
      await this.data(access, async (tx) => {
        const { count } = await tx.customerMembership.updateMany({
          where: { id: row.id, version: req.version },
          data: { allMemberDocuments: req.allMemberDocuments },
        });
        if (count !== 1) {
          throw new ApiError("CONFLICT_STATE", [{ path: "version", rule: "stale" }]);
        }
        await access.audit(tx, {
          action: "member.document_scope_changed",
          resourceType: "customer_membership",
          resourceId: row.id,
          siteId: row.siteId,
          permission: MEMBERSHIP_MANAGE,
          metadata: { allMemberDocuments: req.allMemberDocuments },
        });
      });
    }
    return this.compose(access, await this.readable(access, row.id));
  }

  async grantDocument(ctx: RequestContext, id: string, body: unknown): Promise<AdminMemberDetail> {
    const req = parseBody(AdminMemberDocumentGrantRequestSchema, body);
    const access = await this.access.begin(ctx);
    const row = await this.readable(access, id);
    await this.requireManage(access, row.siteId, row.id);
    if (row.status === "PENDING_VERIFICATION") {
      throw new ApiError("CONFLICT_STATE", [{ path: "status", rule: "unverified" }]);
    }
    const documentId = req.documentId.toLowerCase();
    const doc = await this.prisma.productDocument.findUnique({
      where: { id: documentId },
      select: { id: true, status: true, accessPolicy: true },
    });
    if (!doc || doc.status !== "ACTIVE" || doc.accessPolicy !== "MEMBERS_ONLY") {
      throw new ApiError("VALIDATION_FAILED", [{ path: "documentId", rule: "not_members_only" }]);
    }
    await this.data(access, async (tx) => {
      const live = await tx.memberDocumentAccess.findFirst({
        where: { membershipId: row.id, documentId, revokedAt: null },
        select: { id: true },
      });
      if (live) return;
      const created = await tx.memberDocumentAccess.create({
        data: { siteId: row.siteId, membershipId: row.id, documentId, grantedById: access.userId },
        select: { id: true },
      });
      await access.audit(tx, {
        action: "member.document_granted",
        resourceType: "customer_membership",
        resourceId: row.id,
        siteId: row.siteId,
        permission: MEMBERSHIP_MANAGE,
        metadata: { documentId, accessId: created.id },
      });
    });
    return this.compose(access, await this.readable(access, row.id));
  }

  async revokeDocument(
    ctx: RequestContext,
    id: string,
    rawAccessId: string,
  ): Promise<AdminMemberDetail> {
    if (!UUID.test(rawAccessId)) throw new ApiError("NOT_FOUND");
    const accessId = rawAccessId.toLowerCase();
    const access = await this.access.begin(ctx);
    const row = await this.readable(access, id);
    await this.requireManage(access, row.siteId, row.id);
    await this.data(access, async (tx) => {
      const found = await tx.memberDocumentAccess.findFirst({
        where: { id: accessId, membershipId: row.id },
        select: { id: true, documentId: true, revokedAt: true },
      });
      if (!found) throw new ApiError("NOT_FOUND");
      if (found.revokedAt) return;
      await tx.memberDocumentAccess.updateMany({
        where: { id: found.id, revokedAt: null },
        data: { revokedAt: new Date(), revokedById: access.userId },
      });
      await access.audit(tx, {
        action: "member.document_revoked",
        resourceType: "customer_membership",
        resourceId: row.id,
        siteId: row.siteId,
        permission: MEMBERSHIP_MANAGE,
        metadata: { documentId: found.documentId, accessId: found.id },
      });
    });
    return this.compose(access, await this.readable(access, row.id));
  }

  /** ACTIVE member-only documents a member of the membership's site can be given (the picker). */
  async documentOptions(
    ctx: RequestContext,
    id: string,
  ): Promise<AdminMemberDocumentOptionsResponse> {
    const access = await this.access.begin(ctx);
    const row = await this.readable(access, id);
    await this.requireManage(access, row.siteId, row.id);
    const docs = await this.prisma.productDocument.findMany({
      where: { status: "ACTIVE", accessPolicy: "MEMBERS_ONLY" },
      orderBy: [{ title: "asc" }],
      take: 500,
      select: {
        id: true,
        title: true,
        type: true,
        language: true,
        product: { select: { name: true } },
        sites: { where: { siteId: row.siteId }, select: { siteId: true } },
      },
    });
    return {
      items: docs.map((d) => ({
        id: d.id,
        title: d.title,
        type: d.type,
        language: d.language,
        productName: d.product.name,
        shownOnSite: d.sites.length > 0,
      })),
    };
  }
}
