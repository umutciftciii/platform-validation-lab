import { Module } from "@nestjs/common";
import { IamModule } from "../iam/iam.module.js";
import { AdminCrmController } from "./crm.controller.js";
import { Crm360Service } from "./crm-360.service.js";
import { CrmCompaniesService } from "./crm-companies.service.js";
import { CrmManualService } from "./crm-manual.service.js";
import { CrmPeopleService } from "./crm-people.service.js";
import { CrmTimelineService } from "./crm-timeline.service.js";

// CRM 360° (CRM-1, ADR-032): companies and account owners on top of the lead core. Core module
// "crm" (always on); data access through IAM (session database context, row-level security,
// audit). CRM-2 (CrmPeopleService) groups leads into people, links them to companies and keeps
// the CRM history; CRM-3 (Crm360Service) reads the 360° views; CRM-4 (CrmTimelineService) the
// unified contact history of companies and people, and contacts and e-mails logged by hand;
// CRM-5 (CrmManualService) people entered by hand, duplicate suggestions and their web requests.
@Module({
  imports: [IamModule],
  controllers: [AdminCrmController],
  providers: [
    CrmCompaniesService,
    CrmPeopleService,
    Crm360Service,
    CrmTimelineService,
    CrmManualService,
  ],
})
export class CrmModule {}
