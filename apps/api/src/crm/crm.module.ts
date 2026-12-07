import { Module } from "@nestjs/common";
import { IamModule } from "../iam/iam.module.js";
import { API_CONFIG, type ApiConfig } from "../iam/http/api-config.js";
import { AdminCrmCalendarController } from "./calendar/calendar.controller.js";
import { CalendarGateGuard } from "./calendar/calendar-gate.guard.js";
import { CalendarSyncService } from "./calendar/calendar-sync.service.js";
import { CrmCalendarService } from "./calendar/calendar.service.js";
import { loadCalendarConfig, type CalendarConfig } from "./calendar/config.js";
import {
  CALENDAR_ADAPTERS,
  CALENDAR_CONFIG,
  createCalendarAdapters,
} from "./calendar/providers/registry.js";
import { loadEmailConfigSafe, type EmailConfig } from "./email/config.js";
import { AdminCrmEmailController } from "./email/email.controller.js";
import { EmailGateGuard } from "./email/email-gate.guard.js";
import { OwnerEmailIntegrationsController } from "./email/email-integrations.controller.js";
import { EmailIntegrationsService } from "./email/email-integrations.service.js";
import { OwnerEmailSendPolicyController } from "./email/send-policy.controller.js";
import { OwnerEmailKeyringController } from "./email/email-keyring.controller.js";
import {
  EMAIL_KEYRING_STORE,
  EmailKeyringService,
  type KeyringStoreHandle,
} from "./email/email-keyring.service.js";
import { KeyringFileStore, KeyringStoreError, type StoredKey } from "./email/keyring-store.js";
import { EmailSendPolicyService } from "./email/send-policy.service.js";
import { EmailProviderClients } from "./email/provider-settings.js";
import { CrmEmailService } from "./email/email.service.js";
import { CrmEmailSendService } from "./email/email-send.service.js";
import { CrmEmailImapService } from "./email/email-imap.service.js";
import { EmailSyncService } from "./email/email-sync.service.js";
import { createMailAdapters, EMAIL_CONFIG, MAIL_ADAPTERS } from "./email/providers/registry.js";
import { AdminCrmController } from "./crm.controller.js";
import { Crm360Service } from "./crm-360.service.js";
import { CrmCompaniesService } from "./crm-companies.service.js";
import { CrmManualService } from "./crm-manual.service.js";
import { AdminCrmMeetingsController } from "./crm-meetings.controller.js";
import { CrmMeetingsService } from "./crm-meetings.service.js";
import { CrmPeopleService } from "./crm-people.service.js";
import { AdminCrmAgendaController, AdminCrmTasksController } from "./crm-tasks.controller.js";
import { CrmTasksService } from "./crm-tasks.service.js";
import { CrmTimelineService } from "./crm-timeline.service.js";

// CRM 360° (CRM-1, ADR-032): companies and account owners on top of the lead core. Core module
// "crm" (always on); data access through IAM (session database context, row-level security,
// audit). CRM-2 (CrmPeopleService) groups leads into people, links them to companies and keeps
// the CRM history; CRM-3 (Crm360Service) reads the 360° views; CRM-4 (CrmTimelineService) the
// unified contact history of companies and people, and contacts and e-mails logged by hand;
// CRM-5 (CrmManualService) people entered by hand, duplicate suggestions and their web requests.
// CRM-6 (ADR-032 D15): the optional e-mail integration (module "email_tracking", OFF by default,
// switched by the system owner): mailbox connections, the synchronisation worker, e-mail links.
// CRM R3 (DP-353, ADR-032 D18): CrmEmailSendService writes and sends e-mail from the owner's
// mailbox (same module and switch).
// EMAIL-SETUP E1 (DP-368, ADR-032 D20): the OAuth applications are managed by the system owner
// (EmailIntegrationsService, database over .env); the Inbox shows received mail matching no record.
// DP-391 (ADR-032 D24): EmailSendPolicyService — the platform's send policy (TEST / LIVE and the
// allowed recipients), managed by the system owner; applied to every send of every provider.
// CRM R1 (DP-351, ADR-032 D16): CrmMeetingsService plans meetings and reads the CRM calendar.
// CRM R2 (DP-352, ADR-032 D17): the optional calendar integration (module "calendar_sync", OFF by
// default): Google / Microsoft calendar connections and the worker writing meetings there.
// CRM R4 (DP-354, ADR-032 D19): CrmTasksService — follow-up tasks, in-app reminders (meetings'
// and tasks') and the agenda of the overview; core CRM (no module switch, no worker).
// EMAIL_CONFIG and CALENDAR_CONFIG are validated at start-up: with DP_EMAIL_TRANSPORT=off and
// DP_CALENDAR_TRANSPORT=off (the defaults) nothing is needed.
@Module({
  imports: [IamModule],
  controllers: [
    AdminCrmController,
    AdminCrmMeetingsController,
    AdminCrmTasksController,
    AdminCrmAgendaController,
    AdminCrmEmailController,
    OwnerEmailIntegrationsController,
    OwnerEmailSendPolicyController,
    OwnerEmailKeyringController,
    AdminCrmCalendarController,
  ],
  providers: [
    CrmCompaniesService,
    CrmPeopleService,
    Crm360Service,
    CrmTimelineService,
    CrmManualService,
    CrmMeetingsService,
    CrmTasksService,
    {
      // CRM-EMAIL-UX (ADR-032 D26): the protected key file (DP_EMAIL_KEYRING_DIR), read once at
      // start-up; a damaged file is reported on the panel and its keys are not used.
      provide: EMAIL_KEYRING_STORE,
      useFactory: (): KeyringStoreHandle => {
        const store = KeyringFileStore.fromEnv(process.env);
        let bootKeys: StoredKey[] = [];
        let bootProblem: KeyringStoreHandle["bootProblem"] = null;
        try {
          bootKeys = store.readSync();
        } catch (error) {
          bootProblem =
            error instanceof KeyringStoreError && error.code === "malformed"
              ? "malformed"
              : "unreadable";
        }
        return { store, bootKeys, bootProblem };
      },
    },
    {
      provide: EMAIL_CONFIG,
      inject: [API_CONFIG, EMAIL_KEYRING_STORE],
      useFactory: (api: ApiConfig, keys: KeyringStoreHandle) =>
        loadEmailConfigSafe(process.env, api.adminBaseUrl, keys.bootKeys),
    },
    {
      provide: MAIL_ADAPTERS,
      inject: [EMAIL_CONFIG],
      useFactory: (config: EmailConfig) => createMailAdapters(config),
    },
    // EMAIL-SETUP E1 (ADR-032 D20): the platform OAuth clients (database over environment) and
    // System administration → E-mail integrations (system owner).
    EmailProviderClients,
    EmailIntegrationsService,
    EmailSendPolicyService,
    EmailKeyringService,
    CrmEmailService,
    CrmEmailSendService,
    // EMAIL-SETUP E2 (ADR-032 D21): IMAP / SMTP mailboxes (settings form).
    CrmEmailImapService,
    EmailSyncService,
    EmailGateGuard,
    {
      provide: CALENDAR_CONFIG,
      inject: [API_CONFIG],
      useFactory: (api: ApiConfig) => loadCalendarConfig(process.env, api.adminBaseUrl),
    },
    {
      provide: CALENDAR_ADAPTERS,
      inject: [CALENDAR_CONFIG],
      useFactory: (config: CalendarConfig) => createCalendarAdapters(config),
    },
    CrmCalendarService,
    CalendarSyncService,
    CalendarGateGuard,
  ],
})
export class CrmModule {}
