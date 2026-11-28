import type { Metadata } from "next";
import {
  ADMIN_CRM_COMPANIES_API,
  ADMIN_CRM_MEETINGS_API,
  ADMIN_CRM_PEOPLE_API,
  CrmCompanyDetailResponseSchema,
  CrmMeetingListResponseSchema,
  CrmPersonProfileResponseSchema,
} from "@dream/contracts";
import { PageHeader } from "../../../../../components/catalog/parts";
import { MeetingForm, type MeetingFormInitial } from "../../../../../components/crm/meeting-form";
import { EmptyState, ErrorState, Panel } from "../../../../../components/ui";
import { readDay } from "../../../../../lib/crm-calendar";
import { getTranslator } from "../../../../../lib/i18n/server";
import { serverRead } from "../../../../../lib/server-api";
import { requireStaffSession } from "../../../../../lib/server-session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return { title: t("crmMeetings.form.titleNew") };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/**
 * CRM R1 (DP-351, ADR-032 D16): plan a meeting. Opened from the calendar (optionally on a day) or
 * from a company's or person's profile (`companyId` / `personId`: that company or person is filled
 * in, on its site). Planning is separate from logging a past contact in the contact history.
 */
export default async function NewMeetingPage({ searchParams }: PageProps<"/crm/calendar/new">) {
  const session = await requireStaffSession();
  const t = await getTranslator();
  const query = await searchParams;
  const companyId = one(query["companyId"]);
  const personId = one(query["personId"]);
  const rawDate = one(query["date"]);
  const [sitesRes, companyRes, personRes] = await Promise.all([
    serverRead(`${ADMIN_CRM_MEETINGS_API}?upcoming=1`, CrmMeetingListResponseSchema),
    companyId && UUID.test(companyId)
      ? serverRead(`${ADMIN_CRM_COMPANIES_API}/${companyId}`, CrmCompanyDetailResponseSchema)
      : Promise.resolve(null),
    personId && UUID.test(personId)
      ? serverRead(`${ADMIN_CRM_PEOPLE_API}/${personId}`, CrmPersonProfileResponseSchema)
      : Promise.resolve(null),
  ]);
  const back = companyRes?.ok
    ? {
        href: `/crm/companies/${companyRes.data.company.id}?tab=meetings`,
        label: t("crmMeetings.form.backToCompany"),
      }
    : personRes?.ok
      ? {
          href: `/crm/people/${personRes.data.person.id}?tab=meetings`,
          label: t("crmMeetings.form.backToPerson"),
        }
      : { href: "/crm/calendar", label: t("crmMeetings.form.backToCalendar") };
  const header = (
    <PageHeader
      icon="calendar"
      title={t("crmMeetings.form.titleNew")}
      description={t("crmMeetings.form.intro")}
      back={back}
    />
  );
  if (!sitesRes.ok) {
    return (
      <div className="space-y-8">
        {header}
        <div className="rounded-2xl border border-dashed border-line-strong bg-surface">
          {sitesRes.status === 403 ? (
            <EmptyState icon="shield" title={t("crm.common.noAccess")}>
              {t("crmMeetings.calendar.noAccessText")}
            </EmptyState>
          ) : (
            <ErrorState title={t("crmMeetings.calendar.loadError")}>
              {t("crm.common.tryAgainLater")}
            </ErrorState>
          )}
        </div>
      </div>
    );
  }
  const initial: MeetingFormInitial = {};
  if (rawDate) initial.day = readDay(rawDate);
  if (companyRes?.ok) {
    initial.siteId = companyRes.data.company.siteId;
    initial.company = { id: companyRes.data.company.id, name: companyRes.data.company.name };
  }
  if (personRes?.ok) {
    initial.siteId = personRes.data.person.siteId;
    initial.people = [
      { id: personRes.data.person.id, displayName: personRes.data.person.displayName },
    ];
  }
  return (
    <div className="space-y-6">
      {header}
      <Panel title={t("crmMeetings.form.titleNew")}>
        <MeetingForm
          sites={sitesRes.data.sites}
          initial={initial}
          currentUserId={session.user.id}
        />
      </Panel>
    </div>
  );
}
