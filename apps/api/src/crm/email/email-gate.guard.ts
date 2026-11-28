/**
 * CRM-6 (ADR-032 D15): every route of the e-mail integration answers 404 while the system owner
 * keeps the module off, as if the area did not exist. A signed-out caller still gets 401 first;
 * a signed-in caller's refusal is audited as `email_tracking.access_denied` (`module_off`).
 *
 * The guard is the first line only: `decide` refuses every permission of the module while it is
 * off (authorization.ts), and the database answers no site for them (email_rls_user_sites), so
 * nothing is shown or stored even by a request that passed the guard just before the switch-off.
 */
import { Inject, Injectable, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { EMAIL_TRACKING_MODULE } from "@dream/contracts";
import { ApiError } from "../../iam/http/api-error.js";
import type { RequestWithContext } from "../../iam/http/request-context.js";
import { PlatformModuleService } from "../../iam/platform-modules.js";
import { StaffAccessService } from "../../iam/staff/access.js";

@Injectable()
export class EmailGateGuard implements CanActivate {
  constructor(
    @Inject(StaffAccessService) private readonly access: StaffAccessService,
    @Inject(PlatformModuleService) private readonly modules: PlatformModuleService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<RequestWithContext>();
    if (!req.dp) throw new Error("request context missing: security middleware not installed");
    const access = await this.access.begin(req.dp);
    if (await this.modules.isEnabled(EMAIL_TRACKING_MODULE)) return true;
    await access.denied("email:read", { type: "crm_email", id: null }, "module_off");
    throw new ApiError("NOT_FOUND");
  }
}
