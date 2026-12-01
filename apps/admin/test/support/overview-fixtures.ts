// ADM-1 (DP-083, DP-070): fixtures of GET /api/v1/admin/overview and GET /api/v1/admin/audit for
// the Overview's renders. Counts and events are fictitious; ids are fixture UUIDs.
import type { AdminOverviewResponse, AuditListResponse, OverviewSite } from "@dream/contracts";

export const OVERVIEW_PATH = "/api/v1/admin/overview";
export const RECENT_AUDIT_PATH = "/api/v1/admin/audit?limit=6";

export const BV_ID = "0190f2a1-0000-7000-8000-0000000000b1";
export const COM_ID = "0190f2a1-0000-7000-8000-0000000000c1";
export const OTHER_SITE_ID = "0190f2a1-0000-7000-8000-0000000000d1";
const USER = "0190f2a1-0000-7000-8000-000000000901";

export const BV_SITE: OverviewSite = {
  id: BV_ID,
  key: "BV",
  name: "Dream Petroleum BV",
  primaryDomain: "dreampetroleumbv.com",
  content: { pages: 31, pagesPublished: 24, news: 12, newsPublished: 9 },
  products: { listed: 72, published: 68 },
  leads: { new: 3, open: 11 },
  crm: { companies: 1240, openTasks: 7, overdueTasks: 2, myOpenTasks: 3 },
};

export const COM_SITE: OverviewSite = {
  id: COM_ID,
  key: "CORPORATE",
  name: "Dream Petroleum",
  primaryDomain: "dreampetroleum.com",
  content: { pages: 33, pagesPublished: 33, news: 20, newsPublished: 20 },
  products: null,
  leads: { new: 0, open: 2 },
  crm: null,
};

export const overview = (...sites: OverviewSite[]): AdminOverviewResponse => ({
  generatedAt: "2026-11-24T13:30:00.000Z",
  sites,
});

/** A product editor of BV: only the catalogue block. */
export const PRODUCTS_ONLY: OverviewSite = {
  ...BV_SITE,
  content: null,
  leads: null,
  crm: { companies: 0, openTasks: 0, overdueTasks: 0, myOpenTasks: 0 },
};

const event = (
  n: number,
  over: Partial<AuditListResponse["items"][number]>,
): AuditListResponse["items"][number] => ({
  id: `0190f2a1-0000-7000-8000-0000000007${String(n).padStart(2, "0")}`,
  occurredAt: new Date(Date.parse("2026-11-24T13:30:00.000Z") - n * 37 * 60_000).toISOString(),
  actorType: "USER",
  actor: "Jonas Peters",
  action: "cms.page_published",
  resourceType: "cms_page",
  resourceId: `0190f2a1-0000-7000-8000-0000000008${String(n).padStart(2, "0")}`,
  siteId: BV_ID,
  outcome: "SUCCESS",
  reason: null,
  ...over,
});

/** Every kind of entry: publication, edit, access (iam), refusal, failure, system, platform. */
export const AUDIT_ITEMS: AuditListResponse["items"] = [
  event(1, {}),
  event(2, { action: "catalog.product_updated", resourceType: "product", siteId: COM_ID }),
  event(3, { action: "iam.role_assigned", resourceType: "role_assignment", siteId: null }),
  event(4, { action: "cms.page_published", outcome: "DENIED", reason: "not_allowed" }),
  event(5, { action: "seo.redirect_imported", outcome: "FAILURE", reason: "dry_run_failed" }),
  event(6, { actorType: "SYSTEM", actor: null, action: "notifications.reminders_run" }),
  event(7, { actor: null, action: "crm.company_updated", siteId: OTHER_SITE_ID }),
];

export const auditPage = (
  items: AuditListResponse["items"] = AUDIT_ITEMS,
  over: Partial<AuditListResponse> = {},
): AuditListResponse => ({
  items,
  nextBefore: null,
  sites: [
    { id: BV_ID, key: "BV", name: "Dream Petroleum BV" },
    { id: COM_ID, key: "CORPORATE", name: "Dream Petroleum" },
  ],
  platform: true,
  ...over,
});

export const ACTOR_ID = USER;
