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
 *   POST   /api/v1/admin/crm/email/messages/:id/person          EMAIL-SETUP E1: a new person from it
 *   GET    /api/v1/admin/crm/companies/:id/emails               a company's conversations
 *   GET    /api/v1/admin/crm/people/:id/emails                  a person's conversations
 *   CRM R3 (ADR-032 D18):
 *   GET    /api/v1/admin/crm/email/folders/:folder?cursor=&mailboxId=   inbox | sent (own mailboxes)
 *   GET    /api/v1/admin/crm/email/compose?personId=|companyId=|replyTo=[&all=1]|siteId=
 *   POST   /api/v1/admin/crm/email/send                         { clientKey, mailboxId, to, … }
 *   GET    /api/v1/admin/crm/email/outbox                       the caller's sends
 *   POST   /api/v1/admin/crm/email/outbox/:id/retry             send a failed one again
 *   EMAIL-SETUP E2 (ADR-032 D21), IMAP / SMTP mailboxes:
 *   POST   /api/v1/admin/crm/email/imap/discover                { siteId, address } → settings
 *   POST   /api/v1/admin/crm/email/imap/test                    settings → IMAP / SMTP check
 *   POST   /api/v1/admin/crm/email/imap/connect                 settings → mailbox (checked first)
 *   DP-391 (ADR-032 D24):
 *   POST   /api/v1/admin/crm/email/messages/:id/read            opened: the caller's copies are read
 *   ADR-032 D27 (P0 CRM EMAIL PRIVACY):
 *   POST   /api/v1/admin/crm/email/mailboxes/:id/scope          { scope, version } personal | shared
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
import {
  CrmEmailFolderSchema,
  type CrmEmailCallbackResponse,
  type CrmEmailComposeResponse,
  type CrmEmailFolderResponse,
  type CrmImapConnectResponse,
  type CrmImapDiscoverResponse,
  type CrmImapTestResponse,
  type CrmEmailOutboxResponse,
  type CrmEmailSendResponse,
  type CrmEmailConnectResponse,
  type CrmEmailLinksResponse,
  type CrmEmailMessageResponse,
  type CrmEmailReadResponse,
  type CrmEmailOverviewResponse,
  type CrmEmailPersonCreatedResponse,
  type CrmEmailReviewResponse,
  type CrmEmailThreadsResponse,
  type CrmMailboxResponse,
} from "@dream/contracts";
import { ApiError } from "../../iam/http/api-error.js";
import { Ctx, type RequestContext } from "../../iam/http/request-context.js";
import { EmailGateGuard } from "./email-gate.guard.js";
import { CrmEmailImapService } from "./email-imap.service.js";
import { CrmEmailSendService } from "./email-send.service.js";
import { CrmEmailService } from "./email.service.js";

const single = (v: unknown): string | undefined =>
  typeof v === "string" && v !== "" ? v : undefined;

@Controller("api/v1/admin/crm")
@UseGuards(EmailGateGuard)
export class AdminCrmEmailController {
  constructor(
    @Inject(CrmEmailService) private readonly email: CrmEmailService,
    @Inject(CrmEmailSendService) private readonly sending: CrmEmailSendService,
    @Inject(CrmEmailImapService) private readonly imap: CrmEmailImapService,
  ) {}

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

  @Post("email/imap/discover")
  @HttpCode(200)
  imapDiscover(
    @Ctx() ctx: RequestContext,
    @Body() body: unknown,
  ): Promise<CrmImapDiscoverResponse> {
    return this.imap.discover(ctx, body);
  }

  @Post("email/imap/test")
  @HttpCode(200)
  imapTest(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<CrmImapTestResponse> {
    return this.imap.test(ctx, body);
  }

  @Post("email/imap/connect")
  @HttpCode(200)
  imapConnect(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<CrmImapConnectResponse> {
    return this.imap.connect(ctx, body);
  }

  @Post("email/mailboxes/:id/disconnect")
  @HttpCode(200)
  disconnect(@Ctx() ctx: RequestContext, @Param("id") id: string): Promise<CrmMailboxResponse> {
    return this.email.disconnect(ctx, id);
  }

  /** ADR-032 D27: personal or shared (email_admin:manage on the mailbox's site, step-up). */
  @Post("email/mailboxes/:id/scope")
  @HttpCode(200)
  setScope(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ): Promise<CrmMailboxResponse> {
    return this.email.setScope(ctx, id, body);
  }

  @Get("email/review")
  review(
    @Ctx() ctx: RequestContext,
    @Query() query: Record<string, unknown>,
  ): Promise<CrmEmailReviewResponse> {
    return this.email.review(ctx, single(query["cursor"]));
  }

  @Get("email/folders/:folder")
  folder(
    @Ctx() ctx: RequestContext,
    @Param("folder") folder: string,
    @Query() query: Record<string, unknown>,
  ): Promise<CrmEmailFolderResponse> {
    const parsed = CrmEmailFolderSchema.safeParse(folder);
    if (!parsed.success) throw new ApiError("NOT_FOUND");
    return this.email.folder(ctx, parsed.data, {
      cursor: single(query["cursor"]),
      mailboxId: single(query["mailboxId"]),
    });
  }

  @Get("email/compose")
  compose(
    @Ctx() ctx: RequestContext,
    @Query() query: Record<string, unknown>,
  ): Promise<CrmEmailComposeResponse> {
    return this.sending.compose(ctx, {
      personId: single(query["personId"]),
      companyId: single(query["companyId"]),
      replyTo: single(query["replyTo"]),
      all: single(query["all"]),
      siteId: single(query["siteId"]),
      mailboxId: single(query["mailboxId"]),
    });
  }

  @Post("email/send")
  @HttpCode(200)
  send(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<CrmEmailSendResponse> {
    return this.sending.send(ctx, body);
  }

  @Get("email/outbox")
  outbox(
    @Ctx() ctx: RequestContext,
    @Query() query: Record<string, unknown>,
  ): Promise<CrmEmailOutboxResponse> {
    // UX-SCALE-3 (DP-506): paged with page / pageSize; without them the newest sends as before.
    const paged = "page" in query || "pageSize" in query;
    return this.sending.outbox(ctx, paged ? query : null);
  }

  @Post("email/outbox/:id/retry")
  @HttpCode(200)
  retry(@Ctx() ctx: RequestContext, @Param("id") id: string): Promise<CrmEmailSendResponse> {
    return this.sending.retry(ctx, id);
  }

  @Get("email/messages/:id")
  message(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
    @Query() query: Record<string, unknown>,
  ): Promise<CrmEmailMessageResponse> {
    return this.email.message(ctx, id, { mailboxId: single(query["mailboxId"]) });
  }

  @Post("email/messages/:id/read")
  @HttpCode(200)
  markRead(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ): Promise<CrmEmailReadResponse> {
    return this.email.markRead(ctx, id, body);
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

  @Post("email/messages/:id/person")
  @HttpCode(200)
  createPerson(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ): Promise<CrmEmailPersonCreatedResponse> {
    return this.email.createPerson(ctx, id, body);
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
