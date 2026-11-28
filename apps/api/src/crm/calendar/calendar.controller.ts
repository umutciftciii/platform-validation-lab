/**
 * CRM R2 (ADR-032 D17) routes of the calendar integration. All behind CalendarGateGuard (404 while
 * the module is off). The admin proxy forwards GET and POST.
 *
 *   GET  /api/v1/admin/crm/calendar-sync                               overview
 *   POST /api/v1/admin/crm/calendar-sync/connect                       { siteId, provider }
 *   POST /api/v1/admin/crm/calendar-sync/callback                      { state, code | error }
 *   GET  /api/v1/admin/crm/calendar-sync/connections/:id/calendars     the account's calendars
 *   POST /api/v1/admin/crm/calendar-sync/connections/:id/settings      { calendarId, inviteAttendees, version }
 *   POST /api/v1/admin/crm/calendar-sync/connections/:id/disconnect
 *   GET  /api/v1/admin/crm/calendar-sync/meetings/:id                  a meeting's mappings
 *   POST /api/v1/admin/crm/calendar-sync/links/:id/decision            { action }
 */
import { Body, Controller, Get, HttpCode, Inject, Param, Post, UseGuards } from "@nestjs/common";
import type {
  CrmCalendarCallbackResponse,
  CrmCalendarConnectResponse,
  CrmCalendarConnectionResponse,
  CrmCalendarListResponse,
  CrmCalendarMeetingLinksResponse,
  CrmCalendarOverviewResponse,
  CrmCalendarSettingsResponse,
} from "@dream/contracts";
import { Ctx, type RequestContext } from "../../iam/http/request-context.js";
import { CalendarGateGuard } from "./calendar-gate.guard.js";
import { CrmCalendarService } from "./calendar.service.js";

@Controller("api/v1/admin/crm/calendar-sync")
@UseGuards(CalendarGateGuard)
export class AdminCrmCalendarController {
  constructor(@Inject(CrmCalendarService) private readonly calendar: CrmCalendarService) {}

  @Get()
  overview(@Ctx() ctx: RequestContext): Promise<CrmCalendarOverviewResponse> {
    return this.calendar.overview(ctx);
  }

  @Post("connect")
  @HttpCode(200)
  connect(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<CrmCalendarConnectResponse> {
    return this.calendar.connect(ctx, body);
  }

  @Post("callback")
  @HttpCode(200)
  callback(
    @Ctx() ctx: RequestContext,
    @Body() body: unknown,
  ): Promise<CrmCalendarCallbackResponse> {
    return this.calendar.callback(ctx, body);
  }

  @Get("connections/:id/calendars")
  calendars(@Ctx() ctx: RequestContext, @Param("id") id: string): Promise<CrmCalendarListResponse> {
    return this.calendar.calendars(ctx, id);
  }

  @Post("connections/:id/settings")
  @HttpCode(200)
  settings(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ): Promise<CrmCalendarSettingsResponse> {
    return this.calendar.settings(ctx, id, body);
  }

  @Post("connections/:id/disconnect")
  @HttpCode(200)
  disconnect(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
  ): Promise<CrmCalendarConnectionResponse> {
    return this.calendar.disconnect(ctx, id);
  }

  @Get("meetings/:id")
  meetingLinks(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
  ): Promise<CrmCalendarMeetingLinksResponse> {
    return this.calendar.meetingLinks(ctx, id);
  }

  @Post("links/:id/decision")
  @HttpCode(200)
  decide(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ): Promise<CrmCalendarMeetingLinksResponse> {
    return this.calendar.decide(ctx, id, body);
  }
}
