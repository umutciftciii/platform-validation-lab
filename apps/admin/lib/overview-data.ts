/**
 * ADM-1 / DP-083: the Overview's reads, deduplicated per request (React `cache`), so the figures
 * strip and the sites panel stream in their own Suspense boundaries from one API call.
 */
import { cache } from "react";
import {
  ADMIN_AUDIT_API,
  ADMIN_OVERVIEW_API,
  AdminOverviewResponseSchema,
  AuditListResponseSchema,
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
