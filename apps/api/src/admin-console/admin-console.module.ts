import { Module } from "@nestjs/common";
import { IamModule } from "../iam/iam.module.js";
import { AdminConsoleController } from "./admin-console.controller.js";
import { AdminAuditService } from "./audit.service.js";
import { AdminOverviewService } from "./overview.service.js";
import { AdminSitesService } from "./sites.service.js";
import { AdminUiTextsService } from "./ui-texts.service.js";

// ADM-1: the console's Overview counts (DP-083), audit log (DP-070) and sites (DP-316). Reads
// through IAM's StaffAccess (site-scoped client, row-level-security contexts); writes nothing but
// the audit event of a customer-data count view.
@Module({
  imports: [IamModule],
  controllers: [AdminConsoleController],
  providers: [AdminOverviewService, AdminAuditService, AdminSitesService, AdminUiTextsService],
})
export class AdminConsoleModule {}
