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
} from "@dream/contracts";
import { serverRead } from "./server-api";

export const OVERVIEW_ACTIVITY = 6;

export const readOverview = cache(() =>
  serverRead(ADMIN_OVERVIEW_API, AdminOverviewResponseSchema),
);

export const readRecentAudit = cache(() =>
  serverRead(`${ADMIN_AUDIT_API}?limit=${OVERVIEW_ACTIVITY}`, AuditListResponseSchema),
);
