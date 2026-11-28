/**
 * CRM R1 (DP-351, ADR-032 D16): meetings and the CRM calendar. The admin proxy forwards GET and
 * POST only, so a change is a POST to the meeting (`/:id`), and completing or cancelling a POST to
 * `/:id/complete` or `/:id/cancel`. No delete route: meetings are never deleted.
 */
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from "@nestjs/common";
import type {
  CrmMeetingConflictsResponse,
  CrmMeetingListResponse,
  CrmMeetingResponse,
} from "@dream/contracts";
import { Ctx, type RequestContext } from "../iam/http/request-context.js";
import { CrmMeetingsService } from "./crm-meetings.service.js";

function single(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

@Controller("api/v1/admin/crm/meetings")
export class AdminCrmMeetingsController {
  constructor(@Inject(CrmMeetingsService) private readonly meetings: CrmMeetingsService) {}

  @Get()
  list(
    @Ctx() ctx: RequestContext,
    @Query() query: Record<string, unknown>,
  ): Promise<CrmMeetingListResponse> {
    return this.meetings.list(ctx, {
      from: single(query["from"]),
      to: single(query["to"]),
      upcoming: single(query["upcoming"]),
      past: single(query["past"]),
      status: single(query["status"]),
      ownerUserId: single(query["ownerUserId"]),
      companyId: single(query["companyId"]),
      personId: single(query["personId"]),
      siteId: single(query["siteId"]),
    });
  }

  // Declared before `:id` so that `conflicts` is not read as an id.
  @Get("conflicts")
  conflicts(
    @Ctx() ctx: RequestContext,
    @Query() query: Record<string, unknown>,
  ): Promise<CrmMeetingConflictsResponse> {
    return this.meetings.conflicts(ctx, {
      siteId: single(query["siteId"]),
      startsAt: single(query["startsAt"]),
      endsAt: single(query["endsAt"]),
      ownerUserId: single(query["ownerUserId"]),
      personIds: single(query["personIds"]),
      exceptId: single(query["exceptId"]),
    });
  }

  @Get(":id")
  one(@Ctx() ctx: RequestContext, @Param("id") id: string): Promise<CrmMeetingResponse> {
    return this.meetings.one(ctx, id);
  }

  @Post()
  @HttpCode(201)
  create(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<CrmMeetingResponse> {
    return this.meetings.create(ctx, body);
  }

  /** Saves a planned meeting's fields (optimistic concurrency with `version`). */
  @Post(":id")
  @HttpCode(200)
  update(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ): Promise<CrmMeetingResponse> {
    return this.meetings.update(ctx, id, body);
  }

  @Post(":id/complete")
  @HttpCode(200)
  complete(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ): Promise<CrmMeetingResponse> {
    return this.meetings.complete(ctx, id, body);
  }

  @Post(":id/cancel")
  @HttpCode(200)
  cancel(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ): Promise<CrmMeetingResponse> {
    return this.meetings.cancel(ctx, id, body);
  }
}
