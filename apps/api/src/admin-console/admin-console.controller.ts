/**
 * ADM-1: the console's read endpoints behind the admin prefix — Overview counts (DP-083), the
 * audit log (DP-070, A2) and the sites (DP-316, A3; NL-1: the language visibility switch). Each
 * service checks its own permission.
 */
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from "@nestjs/common";
import type {
  AdminOverviewResponse,
  AdminSiteLocaleVisibilityResponse,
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

  /** NL-1 (DP-431): show or hide a language of a site (site:manage, MFA step-up, audited). */
  @Post("sites/:siteId/locales/:locale/visibility")
  @HttpCode(200)
  setLocaleVisibility(
    @Ctx() ctx: RequestContext,
    @Param("siteId") siteId: string,
    @Param("locale") locale: string,
    @Body() body: unknown,
  ): Promise<AdminSiteLocaleVisibilityResponse> {
    return this.sitesService.setVisibility(ctx, siteId, locale, body);
  }
}
