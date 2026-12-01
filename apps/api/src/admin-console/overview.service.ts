/**
 * ADM-1 / DP-083: the console Overview's real counts, per site and per module, only where the
 * viewer holds the module's read permission. Nothing is summed across sites here: BV and Corporate
 * stay apart (the console adds up only the sites it shows). Counts only, no names: the customer
 * data blocks (leads, CRM) are read in their row-level-security context (ADR-017, DP-103) and the
 * view of those counts is audited like the CRM overview.
 */
import { Inject, Injectable } from "@nestjs/common";
import {
  CMS_ARTICLE_TEMPLATE,
  LEAD_OPEN_STATUSES,
  type AdminOverviewResponse,
  type OverviewSite,
} from "@dream/contracts";
import { Clock } from "../iam/http/clock.js";
import type { RequestContext } from "../iam/http/request-context.js";
import { StaffAccessService, type StaffAccess } from "../iam/staff/access.js";

export const CONTENT_READ = "content:read";
export const PRODUCT_READ = "product:read";
export const LEAD_READ = "lead:read";
export const CRM_READ = "crm:read";

const OPEN_TASK = ["TODO", "IN_PROGRESS"] as const;

type Counts = Omit<OverviewSite, "id" | "key" | "name" | "primaryDomain">;

@Injectable()
export class AdminOverviewService {
  constructor(
    @Inject(StaffAccessService) private readonly access: StaffAccessService,
    @Inject(Clock) private readonly clock: Clock,
  ) {}

  async overview(ctx: RequestContext): Promise<AdminOverviewResponse> {
    const access = await this.access.begin(ctx);
    const now = this.clock.now();
    const contentSites = access.sitesWith(CONTENT_READ);
    const productSites = access.sitesWith(PRODUCT_READ);
    const leadSites = access.sitesWith(LEAD_READ);
    const crmSites = access.sitesWith(CRM_READ);
    const shown = access.sites.filter((s) =>
      [contentSites, productSites, leadSites, crmSites].some((list) => list.includes(s.id)),
    );
    const counts = new Map<string, Counts>(
      shown.map((s) => [s.id, { content: null, products: null, leads: null, crm: null }]),
    );
    await Promise.all([
      this.content(access, contentSites, counts),
      this.products(access, productSites, counts),
      this.leads(access, leadSites, counts),
      this.crm(access, crmSites, counts, now),
    ]);
    const details = shown.length
      ? await access.db({ siteIds: shown.map((s) => s.id), includePlatform: false }).site.findMany({
          where: { id: { in: shown.map((s) => s.id) } },
          select: { id: true, primaryDomain: true },
        })
      : [];
    const domain = new Map(details.map((d) => [d.id, d.primaryDomain]));
    if (leadSites.length || crmSites.length) {
      const customerSites = [...new Set([...leadSites, ...crmSites])];
      await access.audit(
        access.db({ siteIds: customerSites, includePlatform: customerSites.length > 1 }),
        {
          action: "admin.overview_viewed",
          resourceType: "admin_overview",
          resourceId: null,
          siteId: customerSites.length === 1 ? (customerSites[0] as string) : null,
          permission: leadSites.length ? LEAD_READ : CRM_READ,
          metadata: {
            siteIds: customerSites,
            leads: leadSites,
            crm: crmSites,
            accessAssignmentIds: [
              ...new Set([
                ...access.grantRefs(LEAD_READ, leadSites),
                ...access.grantRefs(CRM_READ, crmSites),
              ]),
            ],
          },
        },
      );
    }
    return {
      generatedAt: now.toISOString(),
      sites: [...shown]
        .sort((a, b) => a.key.localeCompare(b.key))
        .map((s) => ({
          id: s.id,
          key: s.key,
          name: s.name,
          primaryDomain: domain.get(s.id) ?? "",
          ...(counts.get(s.id) as Counts),
        })),
    };
  }

  private async content(access: StaffAccess, siteIds: string[], out: Map<string, Counts>) {
    if (!siteIds.length) return;
    const db = access.db({ siteIds, includePlatform: false });
    // The scoped client refuses to-one filters into site-bound models (no existence oracle), so
    // the published pages are read from their publications first, then counted by kind.
    const article = { kind: "TEMPLATE" as const, templateKey: CMS_ARTICLE_TEMPLATE };
    const page = {
      kind: { in: ["DESIGN" as const, "TEMPLATE" as const] },
      NOT: { templateKey: CMS_ARTICLE_TEMPLATE },
    };
    for (const siteId of siteIds) {
      const published = (
        await db.cmsPagePublication.findMany({
          where: { siteId, status: "PUBLISHED" },
          select: { pageId: true },
        })
      ).map((r) => r.pageId);
      const live = { id: { in: published } };
      const [pages, pagesPublished, news, newsPublished] = await Promise.all([
        db.cmsPage.count({ where: { siteId, ...page } }),
        db.cmsPage.count({ where: { siteId, ...page, ...live } }),
        db.cmsPage.count({ where: { siteId, ...article } }),
        db.cmsPage.count({ where: { siteId, ...article, ...live } }),
      ]);
      set(out, siteId, { content: { pages, pagesPublished, news, newsPublished } });
    }
  }

  private async products(access: StaffAccess, siteIds: string[], out: Map<string, Counts>) {
    if (!siteIds.length) return;
    const db = access.db({ siteIds, includePlatform: false });
    const active = { product: { is: { status: { not: "ARCHIVED" as const } } } };
    for (const siteId of siteIds) {
      const [listed, published] = await Promise.all([
        db.productSiteListing.count({ where: { siteId, ...active } }),
        // A visible listing with a published publication: what the public catalogue shows.
        db.productSiteListing.count({
          where: {
            siteId,
            visibility: "VISIBLE",
            publications: { some: { status: "PUBLISHED" } },
            ...active,
          },
        }),
      ]);
      set(out, siteId, { products: { listed, published } });
    }
  }

  private async leads(access: StaffAccess, siteIds: string[], out: Map<string, Counts>) {
    if (!siteIds.length) return;
    const rows = await access.leadData({ siteIds, includePlatform: false }, async (db) => {
      const result: [string, number, number][] = [];
      for (const siteId of siteIds) {
        const [fresh, open] = await Promise.all([
          db.lead.count({ where: { siteId, status: "NEW" } }),
          db.lead.count({ where: { siteId, status: { in: [...LEAD_OPEN_STATUSES] } } }),
        ]);
        result.push([siteId, fresh, open]);
      }
      return result;
    });
    for (const [siteId, fresh, open] of rows) set(out, siteId, { leads: { new: fresh, open } });
  }

  private async crm(access: StaffAccess, siteIds: string[], out: Map<string, Counts>, now: Date) {
    if (!siteIds.length) return;
    const rows = await access.crmData({ siteIds, includePlatform: false }, async (db) => {
      const result: [string, Counts["crm"]][] = [];
      for (const siteId of siteIds) {
        const open = { siteId, status: { in: [...OPEN_TASK] } };
        const [companies, openTasks, overdueTasks, myOpenTasks] = await Promise.all([
          db.crmCompany.count({ where: { siteId } }),
          db.crmTask.count({ where: open }),
          db.crmTask.count({ where: { ...open, dueAt: { lt: now } } }),
          db.crmTask.count({ where: { ...open, ownerUserId: access.userId } }),
        ]);
        result.push([siteId, { companies, openTasks, overdueTasks, myOpenTasks }]);
      }
      return result;
    });
    for (const [siteId, crm] of rows) set(out, siteId, { crm });
  }
}

function set(out: Map<string, Counts>, siteId: string, part: Partial<Counts>): void {
  const row = out.get(siteId);
  if (row) out.set(siteId, { ...row, ...part });
}
