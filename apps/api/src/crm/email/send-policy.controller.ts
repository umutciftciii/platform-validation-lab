/**
 * DP-391 (ADR-032 D24): System administration → E-mail sending. Under the Owner Console's
 * prefix; every route answers 404 to anyone but the system owner. Not behind the module switch:
 * the owner prepares the policy before switching `email_tracking` on.
 *
 *   GET  /api/v1/admin/owner/email-send-policy                  mode and allowed recipients
 *   POST /api/v1/admin/owner/email-send-policy/mode             TEST ⇄ LIVE (step-up)
 *   POST /api/v1/admin/owner/email-send-policy/entries          add an address / @domain (step-up)
 *   POST /api/v1/admin/owner/email-send-policy/entries/remove   remove a saved entry (step-up)
 */
import { Body, Controller, Get, HttpCode, Inject, Post } from "@nestjs/common";
import type { EmailSendPolicyResponse } from "@dream/contracts";
import { Ctx, type RequestContext } from "../../iam/http/request-context.js";
import { EmailSendPolicyService } from "./send-policy.service.js";

@Controller("api/v1/admin/owner/email-send-policy")
export class OwnerEmailSendPolicyController {
  constructor(@Inject(EmailSendPolicyService) private readonly policy: EmailSendPolicyService) {}

  @Get()
  overview(@Ctx() ctx: RequestContext): Promise<EmailSendPolicyResponse> {
    return this.policy.overview(ctx);
  }

  @Post("mode")
  @HttpCode(200)
  setMode(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<EmailSendPolicyResponse> {
    return this.policy.setMode(ctx, body);
  }

  @Post("entries")
  @HttpCode(200)
  add(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<EmailSendPolicyResponse> {
    return this.policy.addEntry(ctx, body);
  }

  @Post("entries/remove")
  @HttpCode(200)
  remove(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<EmailSendPolicyResponse> {
    return this.policy.removeEntry(ctx, body);
  }
}
