/**
 * ADM-1: the console's read endpoints behind the admin prefix — Overview counts (DP-083), the
 * audit log (DP-070, A2) and the sites (DP-316, A3; NL-1: the language visibility switch;
 * ML-ADMIN-A: language management and completeness). Each
 * service checks its own permission.
 */
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from "@nestjs/common";
import type {
  AdminOverviewResponse,
  AdminSiteChangeResponse,
  AdminSiteLocaleCompletenessResponse,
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

  /** ML-ADMIN-A (DP-436): add a language to a site (site:manage, MFA step-up, audited). */
  @Post("sites/:siteId/locales")
  @HttpCode(200)
  addLocale(
    @Ctx() ctx: RequestContext,
    @Param("siteId") siteId: string,
    @Body() body: unknown,
  ): Promise<AdminSiteChangeResponse> {
    return this.sitesService.addLocale(ctx, siteId, body);
  }

  /** ML-ADMIN-A (DP-436): open or close a language for editing. */
  @Post("sites/:siteId/locales/:locale/enabled")
  @HttpCode(200)
  setLocaleEnabled(
    @Ctx() ctx: RequestContext,
    @Param("siteId") siteId: string,
    @Param("locale") locale: string,
    @Body() body: unknown,
  ): Promise<AdminSiteChangeResponse> {
    return this.sitesService.setEnabled(ctx, siteId, locale, body);
  }

  /** ML-ADMIN-A (DP-436): the language a visitor gets at `/`. */
  @Post("sites/:siteId/default-locale")
  @HttpCode(200)
  setDefaultLocale(
    @Ctx() ctx: RequestContext,
    @Param("siteId") siteId: string,
    @Body() body: unknown,
  ): Promise<AdminSiteChangeResponse> {
    return this.sitesService.setDefault(ctx, siteId, body);
  }

  /** ML-ADMIN-A (DP-436): the order of the site's language lists. */
  @Post("sites/:siteId/locale-order")
  @HttpCode(200)
  setLocaleOrder(
    @Ctx() ctx: RequestContext,
    @Param("siteId") siteId: string,
    @Body() body: unknown,
  ): Promise<AdminSiteChangeResponse> {
    return this.sitesService.setOrder(ctx, siteId, body);
  }

  /** ML-ADMIN-A (DP-436): how complete a language's content is (site:read). */
  @Get("sites/:siteId/locales/:locale/completeness")
  localeCompleteness(
    @Ctx() ctx: RequestContext,
    @Param("siteId") siteId: string,
    @Param("locale") locale: string,
  ): Promise<AdminSiteLocaleCompletenessResponse> {
    return this.sitesService.completeness(ctx, siteId, locale);
  }
}
