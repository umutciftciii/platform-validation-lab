/**
 * Content proposals (DP-171, ADR-022): research-drafted listing text for one product on one site
 * and the company's review of it. See contracts catalog-proposals.ts for the state machine; the
 * database enforces the same rules again (migration 20261202090000_dp_171_content_proposals).
 *
 * Authorization:
 *  - read proposals and their history: `product:read` of the proposal's site;
 *  - create / revise: `product:edit` of the site (the writer becomes an author of the revision);
 *    a revision may carry only the fields it changes (DP-191): the others keep their values;
 *  - approve / request changes: `product_proposal:review` of the site, and not an author of the
 *    revision (separation of duties, 403 with rule own_change, audited).
 *
 * This service never writes to a product, its listing or texts, specifications, images,
 * documents or publications. Every change names the version it was based on and writes its
 * history event and audit event in the same transaction. Each history event keeps the text of
 * the version it produced or decided on (DP-191), so earlier texts are never lost.
 */
import { createHash } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import {
  ApproveProposalRequestSchema,
  CreateProposalRequestSchema,
  listWindow,
  ProposalListQuerySchema,
  ProposalReviewDataSchema,
  proposalContentKey,
  ProposalStatusSchema,
  RequestProposalChangesRequestSchema,
  REVIEW_ITEM_KINDS,
  REVIEW_ONLY_PERMISSIONS,
  ReviseProposalRequestSchema,
  type ProposalContextResponse,
  type ProposalListResponse,
  type ProposalResponse,
  type ProposalStatus,
  type ReviewItemKind,
} from "@dream/contracts";
import { ApiError, parseBody } from "../iam/http/api-error.js";
import type { RequestContext } from "../iam/http/request-context.js";
import { StaffAccessService, type StaffAccess } from "../iam/staff/access.js";
import type { ActorMask } from "../iam/system-actor.js";
import { mapDbError, staleVersion } from "./errors.js";
import { uuidOr404 } from "./specs.service.js";
import { subtreeIds } from "./tree.js";
import { assertLocaleEnabled } from "../cms/site-locales.js";

const READ = "product:read";
const EDIT = "product:edit";
const REVIEW = "product_proposal:review";

type DecisionBlock = "no_permission" | "not_in_review" | "own_change";

interface UserRef {
  id: string;
  displayName: string | null;
}
// DP-111: through the request's actor mask, so the system owner reads "System".
const actorWith = (mask: ActorMask) => (u: UserRef) => mask(u.id, u.displayName ?? "Staff user");

const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const contentSha = (summary: string | null, description: string | null) =>
  sha256(proposalContentKey(summary, description));

const PRODUCT_SELECT = { select: { id: true, code: true, name: true } } as const;

/** UX-SCALE-3: the `where` of a proposal list read (built in parts). */
type ProposalWhere = NonNullable<
  NonNullable<
    Parameters<ReturnType<StaffAccess["db"]>["productContentProposal"]["count"]>[0]
  >["where"]
>;

/** DP-191: the text a history event keeps (the database checks it against contentSha256). */
const eventText = (summary: string | null, description: string | null) => ({
  textRecorded: true,
  summary,
  description,
});

const REVISE_FIELDS = [
  "summary",
  "description",
  "reviewData",
  "sourceRef",
  "sourceSha256",
] as const;

function itemCounts(reviewData: unknown): Record<ReviewItemKind, number> {
  const counts = Object.fromEntries(REVIEW_ITEM_KINDS.map((k) => [k, 0])) as Record<
    ReviewItemKind,
    number
  >;
  const parsed = ProposalReviewDataSchema.safeParse(reviewData);
  if (parsed.success) for (const i of parsed.data.items) counts[i.kind] += 1;
  return counts;
}

function decisionBlock(
  a: StaffAccess,
  p: { siteId: string; status: string; authorIds: string[] | null },
): DecisionBlock | null {
  if (!a.allows(REVIEW, { scope: "site", siteId: p.siteId })) return "no_permission";
  if (p.status !== "REVIEW_PENDING") return "not_in_review";
  if ((p.authorIds ?? []).includes(a.userId)) return "own_change";
  return null;
}

@Injectable()
export class ProposalsService {
  constructor(@Inject(StaffAccessService) private readonly access: StaffAccessService) {}

  // --- reading ---------------------------------------------------------------------------------

  /**
   * DP-172: what the caller may do with proposals per site, and whether the console should show
   * only the company review (`reviewOnly`: no permission beyond reading products and reviewing
   * proposals). Never refused: a user without any of these gets empty rights.
   */
  async context(ctx: RequestContext): Promise<ProposalContextResponse> {
    const a = await this.access.begin(ctx);
    const held = a.heldAnywhere();
    const reviewOnly =
      held.has(REVIEW) && [...held].every((p) => REVIEW_ONLY_PERMISSIONS.includes(p));
    return {
      sites: a.sites.map((s) => {
        const t = { scope: "site" as const, siteId: s.id };
        return {
          id: s.id,
          key: s.key,
          name: s.name,
          canRead: a.allows(READ, t),
          canReview: a.allows(REVIEW, t),
          canRevise: a.allows(EDIT, t),
        };
      }),
      reviewOnly,
    };
  }

  async list(
    ctx: RequestContext,
    query: { siteId?: unknown; status?: unknown },
  ): Promise<ProposalListResponse> {
    const a = await this.access.begin(ctx);
    const readable = a.sitesWith(READ);
    let siteIds = readable;
    if (typeof query.siteId === "string" && query.siteId !== "") {
      const siteId = uuidOr404(query.siteId);
      await a.require(READ, { scope: "site", siteId }, { type: "product_proposal", id: null });
      siteIds = [siteId];
    } else if (readable.length === 0) {
      await a.require(READ, { scope: "platform" }, { type: "product_proposal", id: null });
    }
    let status: ProposalStatus | undefined;
    if (typeof query.status === "string" && query.status !== "") {
      const s = ProposalStatusSchema.safeParse(query.status);
      if (!s.success) throw new ApiError("VALIDATION_FAILED", [{ path: "status", rule: "enum" }]);
      status = s.data;
    }
    const db = a.db({ siteIds, includePlatform: false });
    const all = await db.productContentProposal.findMany({
      include: { product: PRODUCT_SELECT },
      orderBy: [{ product: { code: "asc" } }, { locale: "asc" }],
    });
    const counts = { REVIEW_PENDING: 0, CHANGES_REQUESTED: 0, APPROVED: 0 };
    for (const r of all) counts[r.status] += 1;
    const rows = status ? all.filter((r) => r.status === status) : all;
    return {
      proposals: rows.map((r) => ({
        id: r.id,
        siteId: r.siteId,
        productId: r.productId,
        productCode: r.product.code,
        productName: r.product.name,
        locale: r.locale,
        status: r.status,
        version: r.version,
        hasText: r.proposedSummary !== null || r.proposedDescription !== null,
        itemCounts: itemCounts(r.reviewData),
        updatedAt: r.updatedAt.toISOString(),
      })),
      counts,
    };
  }

  /**
   * UX-SCALE-3 (DP-506): one page of the proposals of the readable sites (or of one site) —
   * searched (product name or SKU), filtered (status, category with its sub-categories, language)
   * and sorted in the database, with the total and the status counts of the search. Only the rows
   * of the page are read with their review data; each row carries its category on the site.
   * Same authorization as list.
   */
  async listPaged(ctx: RequestContext, rawQuery: unknown): Promise<ProposalListResponse> {
    const a = await this.access.begin(ctx);
    const query = parseBody(ProposalListQuerySchema, rawQuery);
    const readable = a.sitesWith(READ);
    let siteIds = readable;
    if (query.siteId) {
      await a.require(
        READ,
        { scope: "site", siteId: query.siteId },
        { type: "product_proposal", id: null },
      );
      siteIds = [query.siteId];
    } else if (readable.length === 0) {
      await a.require(READ, { scope: "platform" }, { type: "product_proposal", id: null });
    }
    const db = a.db({ siteIds, includePlatform: false });
    const empty = { REVIEW_PENDING: 0, CHANGES_REQUESTED: 0, APPROVED: 0 };
    const and: ProposalWhere[] = [{ siteId: { in: siteIds } }];
    if (query.category) {
      // The category and its sub-categories (the product list's category filter does the same).
      const nodes = await db.productCategory.findMany({
        where: { siteId: { in: siteIds } },
        select: { id: true, parentId: true },
      });
      if (!nodes.some((n) => n.id === query.category)) {
        return {
          proposals: [],
          counts: empty,
          pagination: listWindow(0, 1, query.pageSize).pagination,
        };
      }
      const categoryIds = subtreeIds(nodes, query.category);
      and.push({
        product: {
          listings: { some: { siteId: { in: siteIds }, categoryId: { in: categoryIds } } },
        },
      });
    }
    const q = query.q?.replace(/\s+/g, " ");
    if (q) {
      and.push({
        product: {
          OR: [
            { name: { contains: q, mode: "insensitive" } },
            { code: { contains: q, mode: "insensitive" } },
          ],
        },
      });
    }
    if (query.locale) and.push({ locale: query.locale });
    const where: ProposalWhere = { AND: and };
    const filtered: ProposalWhere = query.status
      ? { AND: [...and, { status: query.status }] }
      : where;
    const [byStatus, total] = await Promise.all([
      db.productContentProposal.groupBy({
        by: ["status"],
        where,
        _count: { _all: true },
        orderBy: { status: "asc" },
      }) as Promise<Array<{ status: keyof typeof empty; _count: { _all: number } }>>,
      db.productContentProposal.count({ where: filtered }),
    ]);
    const counts = { ...empty };
    for (const r of byStatus) counts[r.status] = r._count._all;
    const win = listWindow(total, query.page, query.pageSize);
    const orderBy =
      query.sort === "name"
        ? [
            { product: { name: "asc" as const } },
            { locale: "asc" as const },
            { id: "asc" as const },
          ]
        : query.sort === "updated_desc"
          ? [{ updatedAt: "desc" as const }, { id: "desc" as const }]
          : [
              { product: { code: "asc" as const } },
              { locale: "asc" as const },
              { id: "asc" as const },
            ];
    const ids = (
      await db.productContentProposal.findMany({
        where: filtered,
        orderBy,
        skip: win.skip,
        take: query.pageSize,
        select: { id: true },
      })
    ).map((r) => r.id);
    const found = new Map(
      (
        await db.productContentProposal.findMany({
          where: { id: { in: ids } },
          include: { product: PRODUCT_SELECT },
        })
      ).map((r) => [r.id, r]),
    );
    const rows = ids.flatMap((id) => {
      const r = found.get(id);
      return r ? [r] : [];
    });
    const listings = rows.length
      ? await db.productSiteListing.findMany({
          where: {
            siteId: { in: [...new Set(rows.map((r) => r.siteId))] },
            productId: { in: [...new Set(rows.map((r) => r.productId))] },
          },
          select: { siteId: true, productId: true, categoryId: true },
        })
      : [];
    const names = new Map(
      (listings.length
        ? await db.productCategory.findMany({
            where: { id: { in: [...new Set(listings.map((l) => l.categoryId))] } },
            select: { id: true, name: true },
          })
        : []
      ).map((c) => [c.id, c.name]),
    );
    const categoryOf = (siteId: string, productId: string) => {
      const l = listings.find((x) => x.siteId === siteId && x.productId === productId);
      return l ? (names.get(l.categoryId) ?? null) : null;
    };
    return {
      proposals: rows.map((r) => ({
        id: r.id,
        siteId: r.siteId,
        productId: r.productId,
        productCode: r.product.code,
        productName: r.product.name,
        locale: r.locale,
        status: r.status,
        version: r.version,
        hasText: r.proposedSummary !== null || r.proposedDescription !== null,
        itemCounts: itemCounts(r.reviewData),
        updatedAt: r.updatedAt.toISOString(),
        categoryName: categoryOf(r.siteId, r.productId),
      })),
      counts,
      pagination: win.pagination,
    };
  }

  async get(ctx: RequestContext, rawId: string): Promise<ProposalResponse> {
    const a = await this.access.begin(ctx);
    return this.read(a, uuidOr404(rawId));
  }

  private async read(a: StaffAccess, id: string): Promise<ProposalResponse> {
    const readable = a.sitesWith(READ);
    const db = a.db({ siteIds: readable, includePlatform: false });
    const p = await db.productContentProposal.findUnique({
      where: { id },
      include: {
        product: PRODUCT_SELECT,
        decidedBy: { select: { id: true, displayName: true } },
        events: {
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          include: { actor: { select: { id: true, displayName: true } } },
        },
      },
    });
    if (!p) {
      // Outside every readable site: answer like an unknown id, but record the attempt.
      if (readable.length === 0) {
        await a.require(READ, { scope: "platform" }, { type: "product_proposal", id });
      }
      throw new ApiError("NOT_FOUND");
    }
    const authorIds = p.authorIds ?? [];
    const names = await a.staffNames(authorIds);
    const mask = await a.actorMask();
    const actor = actorWith(mask);
    const block = decisionBlock(a, p);
    return {
      proposal: {
        id: p.id,
        siteId: p.siteId,
        productId: p.productId,
        productCode: p.product.code,
        productName: p.product.name,
        locale: p.locale,
        summary: p.proposedSummary,
        description: p.proposedDescription,
        reviewData: ProposalReviewDataSchema.parse(p.reviewData),
        sourceRef: p.sourceRef,
        sourceSha256: p.sourceSha256,
        status: p.status,
        version: p.version,
        authors: authorIds.map((uid) => mask(uid, names.get(uid) ?? "Staff user")),
        decidedAt: p.decidedAt ? p.decidedAt.toISOString() : null,
        decidedBy: p.decidedBy ? actor(p.decidedBy) : null,
        createdAt: p.createdAt.toISOString(),
        updatedAt: p.updatedAt.toISOString(),
      },
      events: p.events.map((e) => ({
        id: e.id,
        action: e.action,
        proposalVersion: e.proposalVersion,
        actor: actor(e.actor),
        comment: e.comment,
        contentSha256: e.contentSha256,
        textRecorded: e.textRecorded,
        summary: e.textRecorded ? e.summary : null,
        description: e.textRecorded ? e.description : null,
        createdAt: e.createdAt.toISOString(),
      })),
      canRevise: a.allows(EDIT, { scope: "site", siteId: p.siteId }),
      canDecide: block === null,
      decisionBlocked: block,
    };
  }

  // --- writing ---------------------------------------------------------------------------------

  async create(ctx: RequestContext, rawSiteId: string, body: unknown): Promise<ProposalResponse> {
    const a = await this.access.begin(ctx);
    const siteId = uuidOr404(rawSiteId);
    await a.require(EDIT, { scope: "site", siteId }, { type: "product_proposal", id: null });
    const req = parseBody(CreateProposalRequestSchema, body);
    const db = a.db({ siteIds: [siteId], includePlatform: false });
    // ML-8a: proposals in every enabled language of the site (409 locale:not_enabled otherwise).
    await assertLocaleEnabled(db, siteId, req.locale);
    const listing = await db.productSiteListing.findUnique({
      where: { productId_siteId: { productId: req.productId, siteId } },
      select: { id: true },
    });
    if (!listing) {
      throw new ApiError("CONFLICT_STATE", [{ path: "productId", rule: "listing_missing" }]);
    }
    let id = "";
    try {
      await db.$transaction(async (tx) => {
        const created = await tx.productContentProposal.create({
          data: {
            productId: req.productId,
            siteId,
            locale: req.locale,
            proposedSummary: req.summary,
            proposedDescription: req.description,
            reviewData: req.reviewData,
            sourceRef: req.sourceRef,
            sourceSha256: req.sourceSha256,
            authorIds: [a.userId],
            createdById: a.userId,
          },
          select: { id: true },
        });
        id = created.id;
        await tx.productContentProposalEvent.create({
          data: {
            proposalId: id,
            siteId,
            action: "CREATED",
            proposalVersion: 1,
            actorUserId: a.userId,
            comment: null,
            contentSha256: contentSha(req.summary, req.description),
            ...eventText(req.summary, req.description),
          },
        });
        await a.audit(tx, {
          action: "catalog.proposal_created",
          resourceType: "product_proposal",
          resourceId: id,
          siteId,
          permission: EDIT,
          metadata: { productId: req.productId, locale: req.locale, sourceRef: req.sourceRef },
        });
      });
    } catch (e) {
      mapDbError(e);
    }
    return this.read(a, id);
  }

  async revise(ctx: RequestContext, rawId: string, body: unknown): Promise<ProposalResponse> {
    const a = await this.access.begin(ctx);
    const id = uuidOr404(rawId);
    const current = await this.locate(a, id);
    await a.require(
      EDIT,
      { scope: "site", siteId: current.siteId },
      { type: "product_proposal", id },
    );
    const req = parseBody(ReviseProposalRequestSchema, body);
    if (current.version !== req.version) throw staleVersion();
    const db = a.db({ siteIds: [current.siteId], includePlatform: false });
    const authors = current.authorIds ?? [];
    // DP-191: a field that is left out keeps its value (`undefined` is not `null`). The version
    // guard below makes sure the kept values are those of the version the editor saw.
    const summary = req.summary === undefined ? current.proposedSummary : req.summary;
    const description =
      req.description === undefined ? current.proposedDescription : req.description;
    const sourceRef = req.sourceRef ?? current.sourceRef;
    try {
      await db.$transaction(async (tx) => {
        await tx.productContentProposalEvent.create({
          data: {
            proposalId: id,
            siteId: current.siteId,
            action: "REVISED",
            proposalVersion: req.version + 1,
            actorUserId: a.userId,
            comment: req.comment,
            contentSha256: contentSha(summary, description),
            ...eventText(summary, description),
          },
        });
        const res = await tx.productContentProposal.updateMany({
          where: { id, version: req.version },
          data: {
            proposedSummary: summary,
            proposedDescription: description,
            // Left out: unchanged (Prisma skips undefined fields).
            reviewData: req.reviewData,
            sourceRef: req.sourceRef,
            sourceSha256: req.sourceSha256,
            status: "REVIEW_PENDING",
            version: { increment: 1 },
            authorIds: authors.includes(a.userId) ? authors : [...authors, a.userId],
            decidedAt: null,
            decidedById: null,
          },
        });
        if (res.count !== 1) throw staleVersion();
        await a.audit(tx, {
          action: "catalog.proposal_revised",
          resourceType: "product_proposal",
          resourceId: id,
          siteId: current.siteId,
          permission: EDIT,
          metadata: {
            version: req.version + 1,
            sourceRef,
            // Which fields this revision sent; the others kept their values.
            fields: REVISE_FIELDS.filter((f) => req[f] !== undefined),
          },
        });
      });
    } catch (e) {
      mapDbError(e);
    }
    return this.read(a, id);
  }

  /** Approve or request changes: same permission and separation-of-duties rule. */
  async decide(
    ctx: RequestContext,
    rawId: string,
    body: unknown,
    decision: "APPROVED" | "CHANGES_REQUESTED",
  ): Promise<ProposalResponse> {
    const a = await this.access.begin(ctx);
    const id = uuidOr404(rawId);
    const current = await this.locate(a, id);
    await a.require(
      REVIEW,
      { scope: "site", siteId: current.siteId },
      { type: "product_proposal", id },
    );
    const { version, comment } =
      decision === "APPROVED"
        ? parseBody(ApproveProposalRequestSchema, body)
        : parseBody(RequestProposalChangesRequestSchema, body);
    if (current.version !== version) throw staleVersion();
    const block = decisionBlock(a, current);
    if (block === "own_change") {
      await a.denied(REVIEW, { type: "product_proposal", id }, "separation_of_duties", {
        scope: "site",
        siteId: current.siteId,
      });
      throw new ApiError("FORBIDDEN", [{ path: "(root)", rule: "own_change" }]);
    }
    if (block) throw new ApiError("CONFLICT_STATE", [{ path: "status", rule: block }]);
    const db = a.db({ siteIds: [current.siteId], includePlatform: false });
    try {
      await db.$transaction(async (tx) => {
        // The event first: its trigger checks separation of duties against the proposal as it is.
        await tx.productContentProposalEvent.create({
          data: {
            proposalId: id,
            siteId: current.siteId,
            action: decision,
            proposalVersion: version + 1,
            actorUserId: a.userId,
            comment,
            contentSha256: contentSha(current.proposedSummary, current.proposedDescription),
            ...eventText(current.proposedSummary, current.proposedDescription),
          },
        });
        const res = await tx.productContentProposal.updateMany({
          where: { id, version, status: "REVIEW_PENDING" },
          data: {
            status: decision,
            version: { increment: 1 },
            decidedAt: new Date(),
            decidedById: a.userId,
          },
        });
        if (res.count !== 1) throw staleVersion();
        await a.audit(tx, {
          action:
            decision === "APPROVED"
              ? "catalog.proposal_approved"
              : "catalog.proposal_changes_requested",
          resourceType: "product_proposal",
          resourceId: id,
          siteId: current.siteId,
          permission: REVIEW,
          metadata: { version: version + 1, productId: current.productId },
        });
      });
    } catch (e) {
      mapDbError(e);
    }
    return this.read(a, id);
  }

  /** The proposal as it is, if the caller may read its site; otherwise 404 like an unknown id. */
  private async locate(a: StaffAccess, id: string) {
    const readable = a.sitesWith(READ);
    const p = await a
      .db({ siteIds: readable, includePlatform: false })
      .productContentProposal.findUnique({
        where: { id },
        select: {
          siteId: true,
          productId: true,
          status: true,
          version: true,
          authorIds: true,
          proposedSummary: true,
          proposedDescription: true,
          sourceRef: true,
        },
      });
    if (!p) throw new ApiError("NOT_FOUND");
    return p;
  }
}
