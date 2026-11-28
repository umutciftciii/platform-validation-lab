import { Module } from "@nestjs/common";
import { IamModule } from "../iam/iam.module.js";
import { API_CONFIG, type ApiConfig } from "../iam/http/api-config.js";
import { loadEmailConfig, type EmailConfig } from "./email/config.js";
import { AdminCrmEmailController } from "./email/email.controller.js";
import { EmailGateGuard } from "./email/email-gate.guard.js";
import { CrmEmailService } from "./email/email.service.js";
import { EmailSyncService } from "./email/email-sync.service.js";
import { createMailAdapters, EMAIL_CONFIG, MAIL_ADAPTERS } from "./email/providers/registry.js";
import { AdminCrmController } from "./crm.controller.js";
import { Crm360Service } from "./crm-360.service.js";
import { CrmCompaniesService } from "./crm-companies.service.js";
import { CrmManualService } from "./crm-manual.service.js";
import { AdminCrmMeetingsController } from "./crm-meetings.controller.js";
import { CrmMeetingsService } from "./crm-meetings.service.js";
import { CrmPeopleService } from "./crm-people.service.js";
import { CrmTimelineService } from "./crm-timeline.service.js";

// CRM 360° (CRM-1, ADR-032): companies and account owners on top of the lead core. Core module
// "crm" (always on); data access through IAM (session database context, row-level security,
// audit). CRM-2 (CrmPeopleService) groups leads into people, links them to companies and keeps
// the CRM history; CRM-3 (Crm360Service) reads the 360° views; CRM-4 (CrmTimelineService) the
// unified contact history of companies and people, and contacts and e-mails logged by hand;
// CRM-5 (CrmManualService) people entered by hand, duplicate suggestions and their web requests.
// CRM-6 (ADR-032 D15): the optional e-mail integration (module "email_tracking", OFF by default,
// switched by the system owner): mailbox connections, the synchronisation worker, e-mail links.
// CRM R1 (DP-351, ADR-032 D16): CrmMeetingsService plans meetings and reads the CRM calendar.
// EMAIL_CONFIG is validated at start-up: with DP_EMAIL_TRANSPORT=off (default) nothing is needed.
@Module({
  imports: [IamModule],
  controllers: [AdminCrmController, AdminCrmMeetingsController, AdminCrmEmailController],
  providers: [
    CrmCompaniesService,
    CrmPeopleService,
    Crm360Service,
    CrmTimelineService,
    CrmManualService,
    CrmMeetingsService,
    {
      provide: EMAIL_CONFIG,
      inject: [API_CONFIG],
      useFactory: (api: ApiConfig) => loadEmailConfig(process.env, api.adminBaseUrl),
    },
    {
      provide: MAIL_ADAPTERS,
      inject: [EMAIL_CONFIG],
      useFactory: (config: EmailConfig) => createMailAdapters(config),
    },
    CrmEmailService,
    EmailSyncService,
    EmailGateGuard,
  ],
})
export class CrmModule {}
