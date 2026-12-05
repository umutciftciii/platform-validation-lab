/**
 * Admin → Members (DP-039 / DP-040, ADR-037 D9) under /api/v1/admin/members (admin proxy key
 * only). Every handler authorises inside MemberAdminService.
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
} from "@nestjs/common";
import type {
  AdminMemberDetail,
  AdminMemberDocumentOptionsResponse,
  AdminMemberListResponse,
} from "@dream/contracts";
import { Ctx, type RequestContext } from "../http/request-context.js";
import { MemberAdminService } from "./member-admin.service.js";

@Controller("api/v1/admin/members")
export class MemberAdminController {
  constructor(@Inject(MemberAdminService) private readonly members: MemberAdminService) {}

  @Get()
  list(
    @Ctx() ctx: RequestContext,
    @Query() query: Record<string, unknown>,
  ): Promise<AdminMemberListResponse> {
    return this.members.list(ctx, query);
  }

  @Get(":id")
  detail(@Ctx() ctx: RequestContext, @Param("id") id: string): Promise<AdminMemberDetail> {
    return this.members.detail(ctx, id);
  }

  @Post(":id/activate")
  @HttpCode(200)
  activate(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ): Promise<AdminMemberDetail> {
    return this.members.decide(ctx, id, "activate", body);
  }

  @Post(":id/suspend")
  @HttpCode(200)
  suspend(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ): Promise<AdminMemberDetail> {
    return this.members.decide(ctx, id, "suspend", body);
  }

  @Post(":id/reopen")
  @HttpCode(200)
  reopen(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ): Promise<AdminMemberDetail> {
    return this.members.decide(ctx, id, "reopen", body);
  }

  // POST, not PUT: the admin console's same-origin proxy passes GET, POST and DELETE only.
  @Post(":id/document-scope")
  @HttpCode(200)
  documentScope(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ): Promise<AdminMemberDetail> {
    return this.members.setDocumentScope(ctx, id, body);
  }

  @Get(":id/document-options")
  documentOptions(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
  ): Promise<AdminMemberDocumentOptionsResponse> {
    return this.members.documentOptions(ctx, id);
  }

  @Post(":id/documents")
  @HttpCode(200)
  grant(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ): Promise<AdminMemberDetail> {
    return this.members.grantDocument(ctx, id, body);
  }

  @Delete(":id/documents/:accessId")
  revoke(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
    @Param("accessId") accessId: string,
  ): Promise<AdminMemberDetail> {
    return this.members.revokeDocument(ctx, id, accessId);
  }
}
