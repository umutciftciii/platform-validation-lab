/**
 * CRM R2 (ADR-032 D17): every route of the calendar integration answers 404 while the system owner
 * keeps the module off, as if the area did not exist. A signed-out caller still gets 401 first;
 * a signed-in caller's refusal is audited as `calendar_sync.access_denied` (`module_off`).
 *
 * The guard is the first line only: `decide` refuses the module's permissions while it is off, and
 * the database answers no site for them (calendar_rls_user_sites) and no mapping, so nothing is
 * shown or written even by a request that passed the guard just before the switch-off.
 */
import { Inject, Injectable, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { CALENDAR_SYNC_MODULE } from "@dream/contracts";
import { ApiError } from "../../iam/http/api-error.js";
import type { RequestWithContext } from "../../iam/http/request-context.js";
import { PlatformModuleService } from "../../iam/platform-modules.js";
import { StaffAccessService } from "../../iam/staff/access.js";

@Injectable()
export class CalendarGateGuard implements CanActivate {
  constructor(
    @Inject(StaffAccessService) private readonly access: StaffAccessService,
    @Inject(PlatformModuleService) private readonly modules: PlatformModuleService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<RequestWithContext>();
    if (!req.dp) throw new Error("request context missing: security middleware not installed");
    const access = await this.access.begin(req.dp);
    if (await this.modules.isEnabled(CALENDAR_SYNC_MODULE)) return true;
    await access.denied("calendar:connect", { type: "crm_calendar", id: null }, "module_off");
    throw new ApiError("NOT_FOUND");
  }
}
