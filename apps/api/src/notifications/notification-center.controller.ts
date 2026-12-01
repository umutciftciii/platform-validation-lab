/**
 * DP-404 (ADR-034): the caller's notification center. The admin proxy forwards the console's
 * GET and POST requests; a change is a POST with a JSON body and no query string (ADR-013 D4).
 */
import { Body, Controller, Get, HttpCode, Inject, Post, Query } from "@nestjs/common";
import type {
  NotificationCountResponse,
  NotificationListResponse,
  NotificationPreferencesResponse,
  NotificationSummaryResponse,
} from "@dream/contracts";
import { Ctx, type RequestContext } from "../iam/http/request-context.js";
import { NotificationCenterService } from "./notification-center.service.js";

@Controller("api/v1/admin/notifications")
export class AdminNotificationsController {
  constructor(
    @Inject(NotificationCenterService) private readonly center: NotificationCenterService,
  ) {}

  /** The caller's notifications, newest first (`state`, `category`, `before` cursor). */
  @Get()
  list(
    @Ctx() ctx: RequestContext,
    @Query() query: Record<string, unknown>,
  ): Promise<NotificationListResponse> {
    return this.center.list(ctx, {
      state: query["state"],
      category: query["category"],
      before: query["before"],
    });
  }

  /** The bell: unread count and the newest notifications. */
  @Get("summary")
  summary(@Ctx() ctx: RequestContext): Promise<NotificationSummaryResponse> {
    return this.center.summary(ctx);
  }

  /** `{ ids }` or `{ all: true, until? }`. */
  @Post("read")
  @HttpCode(200)
  read(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<NotificationCountResponse> {
    return this.center.markRead(ctx, body);
  }

  /** `{ ids }`. */
  @Post("unread")
  @HttpCode(200)
  unread(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<NotificationCountResponse> {
    return this.center.markUnread(ctx, body);
  }

  @Get("preferences")
  preferences(@Ctx() ctx: RequestContext): Promise<NotificationPreferencesResponse> {
    return this.center.preferences(ctx);
  }

  /** `{ preferences: { EMAIL?: boolean, … } }`. */
  @Post("preferences")
  @HttpCode(200)
  setPreferences(
    @Ctx() ctx: RequestContext,
    @Body() body: unknown,
  ): Promise<NotificationPreferencesResponse> {
    return this.center.setPreferences(ctx, body);
  }
}
