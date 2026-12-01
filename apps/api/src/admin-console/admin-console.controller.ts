/**
 * ADM-1: the console's read endpoints behind the admin prefix — Overview counts (DP-083), the
 * audit log (DP-070, A2) and the sites (DP-316, A3). Each service checks its own permission.
 */
import { Controller, Get, Inject, Query } from "@nestjs/common";
import type {
  AdminOverviewResponse,
  AdminSitesResponse,
  AuditListResponse,
} from "@dream/contracts";
import { Ctx, type RequestContext } from "../iam/http/request-context.js";
import { AdminAuditService } from "./audit.service.js";
import { AdminOverviewService } from "./overview.service.js";
import { AdminSitesService } from "./sites.service.js";

@Controller("api/v1/admin")
export class AdminConsoleController {
  constructor(
    @Inject(AdminOverviewService) private readonly overviewService: AdminOverviewService,
    @Inject(AdminAuditService) private readonly auditService: AdminAuditService,
    @Inject(AdminSitesService) private readonly sitesService: AdminSitesService,
  ) {}

  @Get("overview")
  overview(@Ctx() ctx: RequestContext): Promise<AdminOverviewResponse> {
    return this.overviewService.overview(ctx);
  }

  @Get("audit")
  audit(
    @Ctx() ctx: RequestContext,
    @Query() query: Record<string, unknown>,
  ): Promise<AuditListResponse> {
    return this.auditService.list(ctx, query);
  }

  @Get("sites")
  sites(@Ctx() ctx: RequestContext): Promise<AdminSitesResponse> {
    return this.sitesService.list(ctx);
  }
}
