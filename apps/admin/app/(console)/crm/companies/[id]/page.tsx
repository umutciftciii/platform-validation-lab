import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import {
  ADMIN_CRM_COMPANIES_API,
  CrmActivityListResponseSchema,
  CrmCompanyDetailResponseSchema,
  CrmCompanyLeadsResponseSchema,
  CrmCompanyPeopleResponseSchema,
  CrmTimelineResponseSchema,
  CrmEmailThreadsResponseSchema,
  ADMIN_CRM_MEETINGS_API,
  ADMIN_CRM_TASKS_API,
  CrmMeetingListResponseSchema,
  CrmTaskListResponseSchema,
  LEAD_STATUSES,
  type CrmCompany,
} from "@dream/contracts";
import { PageHeader, SITE_SHORT } from "../../../../../components/catalog/parts";
import { CompanyForm } from "../../../../../components/crm/company-form";
import { CompanyHistory } from "../../../../../components/crm/company-history";
import { CompanyNoteForm } from "../../../../../components/crm/company-note-form";
import { CompanyPeople } from "../../../../../components/crm/company-people";
import { EmailThreads, SendEmailLink } from "../../../../../components/crm/email-parts";
import { QuickActivity } from "../../../../../components/crm/quick-activity";
import { PlanMeetingLink, ProfileMeetings } from "../../../../../components/crm/profile-meetings";
import {
  NewTaskLink,
  ProfileActions,
  ProfileTasks,
} from "../../../../../components/crm/profile-tasks";
import { Icon } from "../../../../../components/icons";
import { LeadRecords } from "../../../../../components/crm/lead-records";
import {
  readTimelineCursor,
  readTimelineType,
  Timeline,
} from "../../../../../components/crm/timeline";
import { TimelineEntryForm } from "../../../../../components/crm/timeline-entry-form";
import { readTab, ViewTabs } from "../../../../../components/crm/view-tabs";
import { EmptyState, ErrorState, Panel, StatusPill } from "../../../../../components/ui";
import { companyPlace, countryOptions, peopleListHref } from "../../../../../lib/crm-view";
import { ADMIN_TIME_ZONE } from "../../../../../lib/i18n/config";
import { dateTimeFormat } from "../../../../../lib/i18n/format";
import { getAdminLocale, getTranslator } from "../../../../../lib/i18n/server";
import type { Translate } from "../../../../../lib/i18n/types";
import { countryName, statusLabel } from "../../../../../lib/leads-view";
import { serverRead } from "../../../../../lib/server-api";
import { requireStaffSession } from "../../../../../lib/server-session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return { title: t("crm.detail.profile") };
}

const DATE_OPTIONS: Intl.DateTimeFormatOptions = {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: ADMIN_TIME_ZONE,
};

/**
 * One labelled value of the profile; "Not set" when empty. `stacked` keeps the label above the
 * value (narrow side panels).
 */
function Row({
  label,
  children,
  t,
  stacked = false,
}: {
  label: string;
  children: ReactNode;
  t: Translate;
  stacked?: boolean;
}) {
  const empty = children === null || children === undefined || children === "";
  return (
    <div
      className={
        stacked
          ? "grid grid-cols-1 gap-1 py-2.5"
          : "grid grid-cols-1 gap-1 py-2.5 sm:grid-cols-[11rem_minmax(0,1fr)] sm:gap-4"
      }
    >
      <dt className="text-sm text-ink-3">{label}</dt>
      <dd className="min-w-0 break-words text-sm text-ink">
        {empty ? (
          <span key="unset" className="text-ink-3">
            {t("crm.common.notSet")}
          </span>
        ) : (
          <span key="value" className="whitespace-pre-line">
            {children}
          </span>
        )}
      </dd>
    </div>
  );
}

// CRM-6: "emails" only while the e-mail integration is on for the user.
// CRM R1: "meetings" — planned meetings ahead and the earlier ones.
// CRM R4: "tasks" — open tasks and the completed and cancelled ones.
const TABS = [
  "overview",
  "people",
  "leads",
  "notes",
  "contacts",
  "meetings",
  "tasks",
  "activity",
  "emails",
] as const;
type Tab = (typeof TABS)[number];

/** A section that could not be loaded (403/404 show nothing: the page itself says why). */
function LoadFailed({ status, text }: { status: number; text: string }) {
  return status !== 403 && status !== 404 ? (
    <p role="alert" className="text-sm text-danger">
      {text}
    </p>
  ) : null;
}

function OwnerName({ company, t }: { company: CrmCompany; t: Translate }) {
  if (!company.owner) return <span className="text-ink-3">{t("crm.common.noOwner")}</span>;
  return company.owner.active ? (
    <span key="active">{company.owner.displayName}</span>
  ) : (
    <span key="inactive">
      <span className="line-through">{company.owner.displayName}</span>{" "}
      <span className="text-ink-3">{t("crm.common.noLongerAccess")}</span>
    </span>
  );
}

/**
 * CRM-1 (ADR-032): a company's profile, contact details, notes and account owner; the editor for
 * staff with crm:manage on its site. CRM-2 adds its people (from their leads) and its history with
 * staff notes. CRM-3 (ADR-032 D11) turns it into the 360° view: tabs with their own address
 * (overview, people, leads and requests, notes, contact history, recent activity); each tab reads
 * only its own data (audited by the API). CRM-4 (ADR-032 D12): the contact history is the unified
 * timeline, with a short form to log a note, call, meeting or e-mail.
 */
export default async function CompanyPage({
  params,
  searchParams,
}: PageProps<"/crm/companies/[id]">) {
  const session = await requireStaffSession();
  const emailOn = session.features?.emailTracking === true;
  const tabs = TABS.filter((k) => k !== "emails" || emailOn);
  const t = await getTranslator();
  const locale = await getAdminLocale();
  const DATE = dateTimeFormat(locale, DATE_OPTIONS);
  const { id } = await params;
  const query = await searchParams;
  const tab: Tab = readTab(query["tab"], tabs);
  const historyParam = query["history"];
  const historyCursor = typeof historyParam === "string" ? historyParam.slice(0, 40) : "";
  // CRM-4: the contact history's type filter and page.
  const timelineType = readTimelineType(query["type"]);
  const timelineCursor = readTimelineCursor(query["tl"]);
  const timelineQuery = new URLSearchParams({
    ...(timelineType ? { type: timelineType } : {}),
    ...(timelineCursor ? { cursor: timelineCursor } : {}),
  }).toString();
  const base = `${ADMIN_CRM_COMPANIES_API}/${encodeURIComponent(id)}`;
  const empty = Promise.resolve(null);
  const meetingsQuery = (mode: "upcoming" | "past") =>
    `${ADMIN_CRM_MEETINGS_API}?${new URLSearchParams({ [mode]: "1", companyId: id }).toString()}`;
  const [
    res,
    peopleRes,
    leadsRes,
    contactsRes,
    historyRes,
    emailsRes,
    upcomingRes,
    pastRes,
    tasksRes,
  ] = await Promise.all([
    serverRead(base, CrmCompanyDetailResponseSchema),
    tab === "people" ? serverRead(`${base}/people`, CrmCompanyPeopleResponseSchema) : empty,
    tab === "leads" ? serverRead(`${base}/leads`, CrmCompanyLeadsResponseSchema) : empty,
    tab === "contacts"
      ? serverRead(
          `${base}/timeline${timelineQuery ? `?${timelineQuery}` : ""}`,
          CrmTimelineResponseSchema,
        )
      : empty,
    tab === "notes"
      ? serverRead(`${base}/activities?kind=NOTE`, CrmActivityListResponseSchema)
      : tab === "activity"
        ? serverRead(
            `${base}/activities${historyCursor ? `?cursor=${encodeURIComponent(historyCursor)}` : ""}`,
            CrmActivityListResponseSchema,
          )
        : empty,
    tab === "emails" ? serverRead(`${base}/emails`, CrmEmailThreadsResponseSchema) : empty,
    tab === "meetings"
      ? serverRead(meetingsQuery("upcoming"), CrmMeetingListResponseSchema)
      : empty,
    tab === "meetings" ? serverRead(meetingsQuery("past"), CrmMeetingListResponseSchema) : empty,
    tab === "tasks"
      ? serverRead(
          `${ADMIN_CRM_TASKS_API}?${new URLSearchParams({ view: "all", companyId: id }).toString()}`,
          CrmTaskListResponseSchema,
        )
      : empty,
  ]);
  const back = { href: "/crm/companies", label: t("crm.detail.back") };
  if (!res.ok) {
    return (
      <div className="space-y-8">
        <PageHeader icon="building" title={t("crm.detail.profile")} back={back} />
        <div className="rounded-2xl border border-dashed border-line-strong bg-surface">
          {res.status === 404 ? (
            <EmptyState icon="building" title={t("crm.detail.notFound")}>
              {t("crm.detail.notFoundText")}
            </EmptyState>
          ) : res.status === 403 ? (
            <EmptyState icon="shield" title={t("crm.common.noAccess")}>
              {t("crm.list.noAccessText")}
            </EmptyState>
          ) : (
            <ErrorState title={t("crm.detail.loadError")}>
              {t("crm.common.tryAgainLater")}
            </ErrorState>
          )}
        </div>
      </div>
    );
  }
  const { company, canManage, owners } = res.data;
  const self = `/crm/companies/${company.id}`;
  const href = (key: Tab) => (key === "overview" ? self : `${self}?tab=${key}`);
  return (
    <div className="space-y-6">
      <PageHeader
        icon="building"
        title={company.name}
        back={back}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <StatusPill tone="neutral">{SITE_SHORT[company.siteKey]}</StatusPill>
            <span>{companyPlace(company, locale)}</span>
            <span className="text-ink-3">
              {company.owner ? (
                <span key="owner">
                  {t("crm.detail.ownerShort", { name: company.owner.displayName })}
                </span>
              ) : (
                <span key="none">{t("crm.common.noOwner")}</span>
              )}
            </span>
          </span>
        }
        actions={
          canManage ? (
            <ProfileActions key="actions" t={t}>
              <NewTaskLink key="task" href={`/crm/tasks/new?companyId=${company.id}`} t={t} />
              <PlanMeetingLink
                key="plan"
                href={`/crm/calendar/new?companyId=${company.id}`}
                t={t}
              />
              {emailOn ? (
                <SendEmailLink
                  key="email"
                  href={`/crm/email/compose?companyId=${company.id}`}
                  t={t}
                />
              ) : null}
            </ProfileActions>
          ) : undefined
        }
      />
      {canManage ? (
        <QuickActivity key="quick" target={{ kind: "company", id: company.id }} />
      ) : null}
      <ViewTabs
        label={t("crm.detail.tabsLabel")}
        active={tab}
        href={href}
        tabs={tabs.map((key) => ({
          key,
          label:
            key === "emails"
              ? t("crmEmail.profile.tab")
              : key === "meetings"
                ? t("crmMeetings.profile.tab")
                : key === "tasks"
                  ? t("crmTasks.profile.tab")
                  : t(`crm.detail.tabs.${key}`),
        }))}
      />
      {tab === "overview" ? (
        <div key="overview" className="space-y-6">
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
            <div className="space-y-6">
              <Panel id="profile" title={t("crm.detail.profile")}>
                <dl className="divide-y divide-line">
                  <Row label={t("crm.form.name")} t={t}>
                    {company.name}
                  </Row>
                  <Row label={t("crm.form.registrationId")} t={t}>
                    {company.registrationId}
                  </Row>
                  <Row label={t("crm.form.country")} t={t}>
                    {company.country ? countryName(company.country, locale) : null}
                  </Row>
                  <Row label={t("crm.form.city")} t={t}>
                    {company.city}
                  </Row>
                  <Row label={t("crm.form.address")} t={t}>
                    {company.address}
                  </Row>
                  <Row label={t("crm.form.description")} t={t}>
                    {company.description}
                  </Row>
                </dl>
              </Panel>
              <Panel id="contact" title={t("crm.detail.contact")}>
                <dl className="divide-y divide-line">
                  <Row label={t("crm.form.website")} t={t}>
                    {company.website ? (
                      <a
                        href={company.website}
                        target="_blank"
                        rel="noopener noreferrer nofollow"
                        className="text-petrol-strong underline-offset-2 hover:underline"
                      >
                        {company.website}
                      </a>
                    ) : null}
                  </Row>
                  <Row label={t("crm.form.phone")} t={t}>
                    {company.phone}
                  </Row>
                  <Row label={t("crm.form.email")} t={t}>
                    {company.email}
                  </Row>
                </dl>
              </Panel>
            </div>
            <div className="space-y-6">
              <Panel id="account" title={t("crm.detail.account")}>
                <dl className="divide-y divide-line">
                  <Row label={t("crm.form.owner")} t={t} stacked>
                    <OwnerName company={company} t={t} />
                  </Row>
                </dl>
                <p className="mt-3 text-xs text-ink-3">
                  {t("crm.detail.created", {
                    date: DATE.format(new Date(company.createdAt)),
                    name: company.createdBy.displayName,
                  })}
                </p>
                <p className="mt-1 text-xs text-ink-3">
                  {t("crm.detail.changed", {
                    date: DATE.format(new Date(company.updatedAt)),
                    name: company.updatedBy.displayName,
                  })}
                </p>
                <p className="mt-1 text-xs text-ink-3">
                  {t("crm.detail.version", { n: company.version })}
                </p>
              </Panel>
              <Panel
                id="internal-notes"
                title={t("crm.form.internalNotes")}
                description={t("crm.form.internalNotesHint")}
              >
                <p className="whitespace-pre-line break-words text-sm text-ink">
                  {company.internalNotes ?? t("crm.common.notSet")}
                </p>
              </Panel>
            </div>
          </div>
          {canManage ? (
            <Panel
              key="edit"
              id="edit"
              title={t("crm.detail.edit")}
              description={t("crm.detail.editDescription")}
            >
              <CompanyForm
                mode="edit"
                company={company}
                owners={owners}
                countries={countryOptions(locale)}
              />
            </Panel>
          ) : (
            <p key="read-only" className="text-sm text-ink-3">
              {t("crm.detail.readOnly")}
            </p>
          )}
        </div>
      ) : null}
      {tab === "people" ? (
        <Panel
          key="people"
          id="people"
          title={t("crm.people.title")}
          description={t("crm.people.description")}
          action={
            <Link
              href={peopleListHref({ company: company.id })}
              className="text-sm text-petrol-strong underline-offset-2 hover:underline"
            >
              {t("crm.detail.peopleInList")}
            </Link>
          }
        >
          {peopleRes?.ok ? (
            <CompanyPeople
              key="people"
              companyId={company.id}
              people={peopleRes.data.people}
              canManage={peopleRes.data.canManage}
              dates={Object.fromEntries(
                peopleRes.data.people.flatMap((p) =>
                  p.leads.map((l) => [
                    l.id,
                    t("crm.people.lastRequest", { date: DATE.format(new Date(l.lastRequestAt)) }),
                  ]),
                ),
              )}
              statusLabels={Object.fromEntries(LEAD_STATUSES.map((s) => [s, statusLabel(s, t)]))}
            />
          ) : peopleRes ? (
            <LoadFailed key="failed" status={peopleRes.status} text={t("crm.people.loadError")} />
          ) : null}
          {peopleRes?.ok && peopleRes.data.canManage ? (
            <p key="new-person" className="mt-4 border-t border-line pt-4 text-sm">
              <Link
                href={`/crm/people/new?company=${company.id}`}
                className="inline-flex items-center gap-1.5 font-medium text-petrol-strong underline-offset-2 hover:underline"
              >
                <Icon name="plus" size={15} />
                {t("crm.manual.quick.addPerson")}
              </Link>
            </p>
          ) : null}
        </Panel>
      ) : null}
      {tab === "leads" ? (
        <Panel
          key="leads"
          id="leads"
          title={t("crm.detail.tabs.leads")}
          description={t("crm.leads.description")}
        >
          {leadsRes?.ok ? (
            <div key="leads" className="space-y-3">
              <LeadRecords leads={leadsRes.data.leads} t={t} date={DATE} showPerson />
              {leadsRes.data.truncated ? (
                <p key="more" className="text-xs text-ink-3">
                  {t("crm.leads.truncated")}
                </p>
              ) : null}
            </div>
          ) : leadsRes ? (
            <LoadFailed key="failed" status={leadsRes.status} text={t("crm.leads.loadError")} />
          ) : null}
        </Panel>
      ) : null}
      {tab === "notes" ? (
        <Panel
          key="notes"
          id="notes"
          title={t("crm.detail.tabs.notes")}
          description={t("crm.detail.notesDescription")}
        >
          <div className="space-y-6">
            <div key="internal" className="rounded-xl border border-line p-4">
              <p className="text-sm font-medium text-ink">{t("crm.form.internalNotes")}</p>
              <p className="mt-1 whitespace-pre-line break-words text-sm text-ink-2">
                {company.internalNotes ?? t("crm.common.notSet")}
              </p>
            </div>
            {canManage ? (
              <div key="note" className="rounded-xl border border-line bg-surface-2/50 p-4">
                <CompanyNoteForm companyId={company.id} />
              </div>
            ) : null}
            {historyRes?.ok ? (
              <div key="list" className="space-y-3">
                <CompanyHistory
                  items={historyRes.data.items}
                  companyId={company.id}
                  t={t}
                  date={DATE}
                />
                {historyRes.data.nextCursor ? (
                  <p key="more" className="text-xs text-ink-3">
                    {t("crm.detail.olderNotes")}{" "}
                    <Link
                      href={`${self}?tab=activity`}
                      className="text-petrol-strong underline-offset-2 hover:underline"
                    >
                      {t("crm.detail.tabs.activity")}
                    </Link>
                  </p>
                ) : null}
              </div>
            ) : historyRes ? (
              <LoadFailed
                key="failed"
                status={historyRes.status}
                text={t("crm.history.loadError")}
              />
            ) : null}
          </div>
        </Panel>
      ) : null}
      {tab === "contacts" ? (
        <Panel
          key="contacts"
          id="contacts"
          title={t("crm.detail.tabs.contacts")}
          description={t("crm.timeline.description")}
        >
          {contactsRes?.ok ? (
            <div key="timeline" className="space-y-6">
              {contactsRes.data.canManage ? (
                <div key="form" className="rounded-xl border border-line bg-surface-2/50 p-4">
                  <TimelineEntryForm
                    target={{ kind: "company", id: company.id }}
                    people={contactsRes.data.people}
                  />
                </div>
              ) : (
                <p key="read-only" className="text-xs text-ink-3">
                  {t("crm.timeline.readOnly")}
                </p>
              )}
              <Timeline
                data={contactsRes.data}
                base={self}
                type={timelineType}
                cursor={timelineCursor}
                t={t}
                date={DATE}
                showPerson
              />
            </div>
          ) : contactsRes ? (
            <LoadFailed
              key="failed"
              status={contactsRes.status}
              text={t("crm.timeline.loadError")}
            />
          ) : null}
        </Panel>
      ) : null}
      {tab === "meetings" ? (
        <ProfileMeetings
          key="meetings"
          upcoming={upcomingRes?.ok ? upcomingRes.data.meetings : []}
          earlier={pastRes?.ok ? pastRes.data.meetings : []}
          failed={!upcomingRes?.ok || !pastRes?.ok}
          planHref={canManage ? `/crm/calendar/new?companyId=${company.id}` : null}
          calendarHref="/crm/calendar"
          locale={locale}
          t={t}
          now={new Date().getTime()}
        />
      ) : null}
      {tab === "tasks" ? (
        <ProfileTasks
          key="tasks"
          tasks={tasksRes?.ok ? tasksRes.data.tasks : []}
          failed={!tasksRes?.ok}
          newHref={canManage ? `/crm/tasks/new?companyId=${company.id}` : null}
          listHref="/crm/tasks?view=all"
          locale={locale}
          t={t}
        />
      ) : null}
      {tab === "emails" ? (
        <Panel key="emails" id="emails" title={t("crmEmail.profile.tab")}>
          {emailsRes?.ok ? (
            <EmailThreads key="threads" data={emailsRes.data} t={t} date={DATE} />
          ) : emailsRes ? (
            <LoadFailed
              key="failed"
              status={emailsRes.status}
              text={t("crmEmail.page.loadFailed")}
            />
          ) : null}
        </Panel>
      ) : null}
      {tab === "activity" ? (
        <Panel
          key="history"
          id="history"
          title={t("crm.history.title")}
          description={t("crm.history.description")}
        >
          {historyRes?.ok ? (
            <div key="history" className="space-y-6">
              <CompanyHistory
                items={historyRes.data.items}
                companyId={company.id}
                t={t}
                date={DATE}
              />
              {historyCursor || historyRes.data.nextCursor ? (
                <div key="pages" className="flex flex-wrap gap-2">
                  {historyCursor ? (
                    <Link
                      key="newest"
                      href={`${self}?tab=activity`}
                      className="text-sm text-petrol-strong underline-offset-2 hover:underline"
                    >
                      {t("crm.history.newest")}
                    </Link>
                  ) : null}
                  {historyRes.data.nextCursor ? (
                    <Link
                      key="older"
                      href={`${self}?tab=activity&history=${encodeURIComponent(
                        historyRes.data.nextCursor,
                      )}`}
                      className="text-sm text-petrol-strong underline-offset-2 hover:underline"
                    >
                      {t("crm.history.older")}
                    </Link>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : historyRes ? (
            <LoadFailed key="failed" status={historyRes.status} text={t("crm.history.loadError")} />
          ) : null}
        </Panel>
      ) : null}
    </div>
  );
}
