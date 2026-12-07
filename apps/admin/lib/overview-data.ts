/**
 * ADM-1 / DP-083: the Overview's reads, deduplicated per request (React `cache`), so the figures
 * strip and the sites panel stream in their own Suspense boundaries from one API call.
 */
import { cache } from "react";
import {
  ADMIN_AUDIT_API,
  ADMIN_CRM_MEETINGS_API,
  ADMIN_OVERVIEW_API,
  AdminOverviewResponseSchema,
  type AdminScreenId,
  AuditListResponseSchema,
  CatalogContextResponseSchema,
  CmsContextResponseSchema,
  CrmMeetingListResponseSchema,
  ReviewQueueResponseSchema,
} from "@dream/contracts";
import { serverRead } from "./server-api";

export const OVERVIEW_ACTIVITY = 6;

export const readOverview = cache(() =>
  serverRead(ADMIN_OVERVIEW_API, AdminOverviewResponseSchema),
);

export const readRecentAudit = cache(() =>
  serverRead(`${ADMIN_AUDIT_API}?limit=${OVERVIEW_ACTIVITY}`, AuditListResponseSchema),
);

/** UI-1: the review queue, read once per request by the masthead summary and the review panel. */
export const readReviewQueue = cache(() =>
  serverRead("/api/v1/admin/catalog/review-queue", ReviewQueueResponseSchema),
);

/**
 * DP-489 (UI-1a staging acceptance): what the viewer may create, from the same answers the
 * screens use to show their own "new" buttons: a page (content:edit on a site, CMS context
 * `canEdit`), a product (the catalogue context's `canEditMaster`) and a meeting (a site of the
 * meetings list the viewer `canManage`). Only the screens the session opens are asked; an error
 * or a refusal counts as "may not" (deny by default). Presentation only: the API still decides.
 */
export interface CreateCapabilities {
  content: boolean;
  products: boolean;
  meeting: boolean;
}

const readCmsContext = cache(() =>
  serverRead("/api/v1/admin/cms/context", CmsContextResponseSchema),
);
const readCatalogContext = cache(() =>
  serverRead("/api/v1/admin/catalog/context", CatalogContextResponseSchema),
);
const readMeetingSites = cache(() =>
  serverRead(`${ADMIN_CRM_MEETINGS_API}?upcoming=1`, CrmMeetingListResponseSchema),
);

export async function readCreateCapabilities(
  screens: readonly AdminScreenId[] | undefined,
): Promise<CreateCapabilities> {
  const opens = (s: AdminScreenId) => !screens || screens.includes(s);
  const [cms, catalog, meetings] = await Promise.all([
    opens("content") ? readCmsContext() : null,
    opens("products") ? readCatalogContext() : null,
    opens("crm") ? readMeetingSites() : null,
  ]);
  return {
    content: cms?.ok === true && cms.data.sites.some((s) => s.canEdit),
    products: catalog?.ok === true && catalog.data.canEditMaster,
    meeting: meetings?.ok === true && meetings.data.sites.some((s) => s.canManage),
  };
}
