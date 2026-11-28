/**
 * CRM-6 (ADR-032 D15) routes of the e-mail integration. All behind EmailGateGuard (404 while the
 * module is off). The admin proxy forwards GET, POST and DELETE only.
 *
 *   GET    /api/v1/admin/crm/email                              overview (providers, mailboxes)
 *   POST   /api/v1/admin/crm/email/connect                      { siteId, provider } → consent URL
 *   POST   /api/v1/admin/crm/email/callback                     { state, code | error }
 *   POST   /api/v1/admin/crm/email/mailboxes/:id/disconnect
 *   GET    /api/v1/admin/crm/email/review?cursor=               the caller's unlinked messages
 *   GET    /api/v1/admin/crm/email/messages/:id                 one message, links, conversation
 *   POST   /api/v1/admin/crm/email/messages/:id/links           { personId } | { companyId }
 *   DELETE /api/v1/admin/crm/email/messages/:id/links/:linkId
 *   GET    /api/v1/admin/crm/companies/:id/emails               a company's conversations
 *   GET    /api/v1/admin/crm/people/:id/emails                  a person's conversations
 */
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import type {
  CrmEmailCallbackResponse,
  CrmEmailConnectResponse,
  CrmEmailLinksResponse,
  CrmEmailMessageResponse,
  CrmEmailOverviewResponse,
  CrmEmailReviewResponse,
  CrmEmailThreadsResponse,
  CrmMailboxResponse,
} from "@dream/contracts";
import { Ctx, type RequestContext } from "../../iam/http/request-context.js";
import { EmailGateGuard } from "./email-gate.guard.js";
import { CrmEmailService } from "./email.service.js";

const single = (v: unknown): string | undefined =>
  typeof v === "string" && v !== "" ? v : undefined;

@Controller("api/v1/admin/crm")
@UseGuards(EmailGateGuard)
export class AdminCrmEmailController {
  constructor(@Inject(CrmEmailService) private readonly email: CrmEmailService) {}

  @Get("email")
  overview(@Ctx() ctx: RequestContext): Promise<CrmEmailOverviewResponse> {
    return this.email.overview(ctx);
  }

  @Post("email/connect")
  @HttpCode(200)
  connect(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<CrmEmailConnectResponse> {
    return this.email.connect(ctx, body);
  }

  @Post("email/callback")
  @HttpCode(200)
  callback(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<CrmEmailCallbackResponse> {
    return this.email.callback(ctx, body);
  }

  @Post("email/mailboxes/:id/disconnect")
  @HttpCode(200)
  disconnect(@Ctx() ctx: RequestContext, @Param("id") id: string): Promise<CrmMailboxResponse> {
    return this.email.disconnect(ctx, id);
  }

  @Get("email/review")
  review(
    @Ctx() ctx: RequestContext,
    @Query() query: Record<string, unknown>,
  ): Promise<CrmEmailReviewResponse> {
    return this.email.review(ctx, single(query["cursor"]));
  }

  @Get("email/messages/:id")
  message(@Ctx() ctx: RequestContext, @Param("id") id: string): Promise<CrmEmailMessageResponse> {
    return this.email.message(ctx, id);
  }

  @Post("email/messages/:id/links")
  @HttpCode(200)
  addLink(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ): Promise<CrmEmailLinksResponse> {
    return this.email.addLink(ctx, id, body);
  }

  @Delete("email/messages/:id/links/:linkId")
  @HttpCode(200)
  removeLink(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
    @Param("linkId") linkId: string,
  ): Promise<CrmEmailLinksResponse> {
    return this.email.removeLink(ctx, id, linkId);
  }

  @Get("companies/:id/emails")
  companyThreads(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
  ): Promise<CrmEmailThreadsResponse> {
    return this.email.companyThreads(ctx, id);
  }

  @Get("people/:id/emails")
  personThreads(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
  ): Promise<CrmEmailThreadsResponse> {
    return this.email.personThreads(ctx, id);
  }
}
