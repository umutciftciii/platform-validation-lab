/**
 * EMAIL-SETUP E1 (DP-368, ADR-032 D20): System administration → E-mail integrations. Under the
 * Owner Console's prefix; every route answers 404 to anyone but the system owner. Not behind the
 * module switch: the owner prepares the set-up before switching `email_tracking` on. The admin
 * proxy forwards GET, POST and DELETE only (removal is a POST with its reason).
 *
 *   GET  /api/v1/admin/owner/email-integrations                     state of both providers
 *   POST /api/v1/admin/owner/email-integrations/:provider           save (step-up)
 *   POST /api/v1/admin/owner/email-integrations/:provider/remove    back to the environment (step-up)
 *   POST /api/v1/admin/owner/email-integrations/:provider/diagnose  check the set-up
 */
import { Body, Controller, Get, HttpCode, Inject, Param, Post } from "@nestjs/common";
import type {
  EmailIntegrationChangeResponse,
  EmailIntegrationDiagnosis,
  EmailIntegrationsResponse,
} from "@dream/contracts";
import { Ctx, type RequestContext } from "../../iam/http/request-context.js";
import { EmailIntegrationsService } from "./email-integrations.service.js";

@Controller("api/v1/admin/owner/email-integrations")
export class OwnerEmailIntegrationsController {
  constructor(
    @Inject(EmailIntegrationsService) private readonly integrations: EmailIntegrationsService,
  ) {}

  @Get()
  overview(@Ctx() ctx: RequestContext): Promise<EmailIntegrationsResponse> {
    return this.integrations.overview(ctx);
  }

  @Post(":provider")
  @HttpCode(200)
  save(
    @Ctx() ctx: RequestContext,
    @Param("provider") provider: string,
    @Body() body: unknown,
  ): Promise<EmailIntegrationChangeResponse> {
    return this.integrations.save(ctx, provider, body);
  }

  @Post(":provider/remove")
  @HttpCode(200)
  remove(
    @Ctx() ctx: RequestContext,
    @Param("provider") provider: string,
    @Body() body: unknown,
  ): Promise<EmailIntegrationChangeResponse> {
    return this.integrations.remove(ctx, provider, body);
  }

  @Post(":provider/diagnose")
  @HttpCode(200)
  diagnose(
    @Ctx() ctx: RequestContext,
    @Param("provider") provider: string,
  ): Promise<EmailIntegrationDiagnosis> {
    return this.integrations.diagnose(ctx, provider);
  }
}
