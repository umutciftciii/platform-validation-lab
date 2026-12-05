import { Module } from "@nestjs/common";
import { NotificationsModule } from "../../notifications/notifications.module.js";
import { IamModule } from "../iam.module.js";
import { MemberAdminController } from "./member-admin.controller.js";
import { MemberAdminService } from "./member-admin.service.js";
import { MemberAuthController } from "./member-auth.controller.js";
import { MemberAuthService } from "./member-auth.service.js";
import { MemberAccessService } from "./member-access.js";
import { MemberSessionService } from "./sessions.js";

// DP-039/DP-040 (ADR-037): customer membership of the public sites — registration, verification,
// sign-in, password reset and profile for members; the admin Members screen for staff. Customer
// accounts never get staff roles: membership lives in "CustomerMembership", not in the staff
// role tables. MemberAccessService is exported for the catalogue's member-only documents.
@Module({
  imports: [IamModule, NotificationsModule],
  controllers: [MemberAuthController, MemberAdminController],
  providers: [MemberSessionService, MemberAuthService, MemberAdminService, MemberAccessService],
  exports: [MemberSessionService, MemberAccessService],
})
export class MembersModule {}
