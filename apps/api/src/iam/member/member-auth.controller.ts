/**
 * Routes of customer membership on the public sites (DP-039, ADR-037). Only a site proxy key
 * reaches `/api/v1/auth/member/*` (security middleware); the site of the key is the member's site.
 * Request bodies are validated with the `@dream/contracts` schemas inside the service.
 */
import { Body, Controller, Get, HttpCode, Inject, Patch, Post, Res } from "@nestjs/common";
import type { ServerResponse } from "node:http";
import type { MemberAcceptedResponse, MemberSessionResponse } from "@dream/contracts";
import { Ctx, type RequestContext } from "../http/request-context.js";
import { MemberAuthService, type MemberResult } from "./member-auth.service.js";

function withCookies<T>(res: ServerResponse, result: MemberResult<T>): T {
  if (result.setCookies.length) res.setHeader("Set-Cookie", result.setCookies);
  return result.body;
}

@Controller("api/v1/auth/member")
export class MemberAuthController {
  constructor(@Inject(MemberAuthService) private readonly auth: MemberAuthService) {}

  @Post("register")
  @HttpCode(202)
  register(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<MemberAcceptedResponse> {
    return this.auth.register(ctx, body);
  }

  @Post("verify")
  @HttpCode(204)
  verify(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<void> {
    return this.auth.verify(ctx, body);
  }

  @Post("verify/resend")
  @HttpCode(202)
  resend(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<MemberAcceptedResponse> {
    return this.auth.resendVerification(ctx, body);
  }

  @Post("login")
  @HttpCode(200)
  async login(
    @Ctx() ctx: RequestContext,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<MemberSessionResponse> {
    return withCookies(res, await this.auth.login(ctx, body));
  }

  @Post("logout")
  @HttpCode(204)
  async logout(
    @Ctx() ctx: RequestContext,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<void> {
    withCookies(res, await this.auth.logout(ctx));
  }

  @Get("session")
  session(@Ctx() ctx: RequestContext): Promise<MemberSessionResponse> {
    return this.auth.session(ctx);
  }

  /** DP-466 (ADR-039 D3): confirm the current member notice once. */
  @Post("privacy-notice")
  @HttpCode(204)
  acknowledgeNotice(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<void> {
    return this.auth.acknowledgeNotice(ctx, body);
  }

  @Patch("profile")
  profile(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<MemberSessionResponse> {
    return this.auth.updateProfile(ctx, body);
  }

  @Post("password/change")
  @HttpCode(204)
  async changePassword(
    @Ctx() ctx: RequestContext,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<void> {
    withCookies(res, await this.auth.changePassword(ctx, body));
  }

  @Post("password/forgot")
  @HttpCode(202)
  forgot(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<MemberAcceptedResponse> {
    return this.auth.forgotPassword(ctx, body);
  }

  @Post("password/reset")
  @HttpCode(204)
  reset(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<void> {
    return this.auth.resetPassword(ctx, body);
  }
}
