/**
 * CRM R4 (DP-354, ADR-032 D19): follow-up tasks, in-app reminders and the CRM agenda. The admin
 * proxy forwards GET and POST only, so a change is a POST to the task (`/:id`) and a status
 * change a POST to `/:id/status`. No delete route: tasks are never deleted.
 */
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from "@nestjs/common";
import type {
  CrmAgendaResponse,
  CrmNotificationCountResponse,
  CrmNotificationListResponse,
  CrmTaskListResponse,
  CrmTaskResponse,
} from "@dream/contracts";
import { Ctx, type RequestContext } from "../iam/http/request-context.js";
import { CrmTasksService } from "./crm-tasks.service.js";

function single(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

@Controller("api/v1/admin/crm/tasks")
export class AdminCrmTasksController {
  constructor(@Inject(CrmTasksService) private readonly tasks: CrmTasksService) {}

  @Get()
  list(
    @Ctx() ctx: RequestContext,
    @Query() query: Record<string, unknown>,
  ): Promise<CrmTaskListResponse> {
    return this.tasks.list(ctx, {
      view: single(query["view"]),
      q: single(query["q"]),
      from: single(query["from"]),
      to: single(query["to"]),
      status: single(query["status"]),
      priority: single(query["priority"]),
      ownerUserId: single(query["ownerUserId"]),
      companyId: single(query["companyId"]),
      personId: single(query["personId"]),
      siteId: single(query["siteId"]),
    });
  }

  @Get(":id")
  one(@Ctx() ctx: RequestContext, @Param("id") id: string): Promise<CrmTaskResponse> {
    return this.tasks.one(ctx, id);
  }

  @Post()
  @HttpCode(201)
  create(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<CrmTaskResponse> {
    return this.tasks.create(ctx, body);
  }

  /** Saves an open task's fields (optimistic concurrency with `version`). */
  @Post(":id")
  @HttpCode(200)
  update(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ): Promise<CrmTaskResponse> {
    return this.tasks.update(ctx, id, body);
  }

  /** Start, pause, complete, cancel or reopen. */
  @Post(":id/status")
  @HttpCode(200)
  status(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ): Promise<CrmTaskResponse> {
    return this.tasks.setStatus(ctx, id, body);
  }
}

@Controller("api/v1/admin/crm/notifications")
export class AdminCrmNotificationsController {
  constructor(@Inject(CrmTasksService) private readonly tasks: CrmTasksService) {}

  @Get()
  list(@Ctx() ctx: RequestContext): Promise<CrmNotificationListResponse> {
    return this.tasks.notifications(ctx);
  }

  @Get("count")
  count(@Ctx() ctx: RequestContext): Promise<CrmNotificationCountResponse> {
    return this.tasks.unreadCount(ctx);
  }

  /** Marks the caller's notifications as read (`{ ids }` or `{ all: true }`). */
  @Post("read")
  @HttpCode(200)
  read(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<CrmNotificationCountResponse> {
    return this.tasks.markRead(ctx, body);
  }
}

@Controller("api/v1/admin/crm/agenda")
export class AdminCrmAgendaController {
  constructor(@Inject(CrmTasksService) private readonly tasks: CrmTasksService) {}

  @Get()
  agenda(@Ctx() ctx: RequestContext): Promise<CrmAgendaResponse> {
    return this.tasks.agenda(ctx);
  }
}
