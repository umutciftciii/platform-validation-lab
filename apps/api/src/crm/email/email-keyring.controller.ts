/**
 * CRM-EMAIL-UX (ADR-032 D26): CRM → E-mail → Settings → Encryption. Under the Owner Console's
 * prefix; every route answers 404 to anyone but the system owner. Not behind the module switch:
 * the owner sets the keyring up before switching `email_tracking` on.
 *
 *   GET  /api/v1/admin/owner/email-keyring             state (versions, sources, store, records)
 *   POST /api/v1/admin/owner/email-keyring/verify      check that it really works (no change)
 *   POST /api/v1/admin/owner/email-keyring/setup       first key (step-up)
 *   POST /api/v1/admin/owner/email-keyring/rotate      new version + re-encryption (step-up)
 *   POST /api/v1/admin/owner/email-keyring/reencrypt   resume a re-encryption (step-up)
 *   POST /api/v1/admin/owner/email-keyring/rollback    withdraw the rotated version (step-up)
 */
import { Body, Controller, Get, HttpCode, Inject, Post } from "@nestjs/common";
import type {
  EmailKeyringChangeResponse,
  EmailKeyringStatus,
  EmailKeyringVerifyResponse,
} from "@dream/contracts";
import { Ctx, type RequestContext } from "../../iam/http/request-context.js";
import { EmailKeyringService } from "./email-keyring.service.js";

@Controller("api/v1/admin/owner/email-keyring")
export class OwnerEmailKeyringController {
  constructor(@Inject(EmailKeyringService) private readonly keyring: EmailKeyringService) {}

  @Get()
  status(@Ctx() ctx: RequestContext): Promise<EmailKeyringStatus> {
    return this.keyring.get(ctx);
  }

  @Post("verify")
  @HttpCode(200)
  verify(@Ctx() ctx: RequestContext): Promise<EmailKeyringVerifyResponse> {
    return this.keyring.verify(ctx);
  }

  @Post("setup")
  @HttpCode(200)
  setUp(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<EmailKeyringChangeResponse> {
    return this.keyring.setUp(ctx, body);
  }

  @Post("rotate")
  @HttpCode(200)
  rotate(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<EmailKeyringChangeResponse> {
    return this.keyring.rotate(ctx, body);
  }

  @Post("reencrypt")
  @HttpCode(200)
  reencrypt(
    @Ctx() ctx: RequestContext,
    @Body() body: unknown,
  ): Promise<EmailKeyringChangeResponse> {
    return this.keyring.reencrypt(ctx, body);
  }

  @Post("rollback")
  @HttpCode(200)
  rollBack(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<EmailKeyringChangeResponse> {
    return this.keyring.rollBack(ctx, body);
  }
}
