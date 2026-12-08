import type { Metadata } from "next";
import Link from "next/link";
import {
  ADMIN_CRM_AGENDA_API,
  ADMIN_CRM_OVERVIEW_API,
  CRM_AGENDA_ROWS,
  CrmAgendaResponseSchema,
  CrmOverviewResponseSchema,
  LEAD_STATUS_OPEN,
} from "@dream/contracts";
import { PageHeader, SITE_SHORT } from "../../../components/catalog/parts";
import { MeetingList } from "../../../components/crm/calendar-view";
import { ActivityRow, CardFooter, FigureTile } from "../../../components/crm/overview-cards";
import { meetingFormats } from "../../../components/crm/profile-meetings";
import { TaskList } from "../../../components/crm/task-list";
import { EmptyState, ErrorState, Panel, StatusPill } from "../../../components/ui";
import { companyPlace, crmListHref, peopleListHref } from "../../../lib/crm-view";
import { ADMIN_TIME_ZONE } from "../../../lib/i18n/config";
import { dateTimeFormat } from "../../../lib/i18n/format";
import { getAdminLocale, getTranslator } from "../../../lib/i18n/server";
import type { Translate } from "../../../lib/i18n/types";
import { serverRead } from "../../../lib/server-api";
import { requireStaffSession } from "../../../lib/server-session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return { title: t("crm.overview.title") };
}

const DATE_OPTIONS: Intl.DateTimeFormatOptions = {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: ADMIN_TIME_ZONE,
};
const TIME_OPTIONS: Intl.DateTimeFormatOptions = {
  ...DATE_OPTIONS,
  hour: "2-digit",
  minute: "2-digit",
};

/** CRM-5: a lead list address (the lead console's own filters). */
const leadsHref = (q: Record<string, string>) => `/leads?${new URLSearchParams(q).toString()}`;

/** UX-SCALE-2: staff rows shown before "Show N more". */
const STAFF_ROWS = 5;

/**
 * CRM-3 (ADR-032 D11): the CRM's start page — real counts of the sites the caller reads (each a
 * link to the filtered list) and the companies changed last.
 * CRM-5 (DP-337): the dashboard — also new and open leads, the latest activity of every company,
 * person and lead (the CRM-4 timeline entries) and customers per staff member, each count a link
 * to the filtered list. Real data only: no sample KPIs, charts or sales figures.
 * CRM R4 (DP-354, ADR-032 D19): the agenda — today's and upcoming meetings, the caller's open
 * tasks, overdue tasks, upcoming reminders and unread notifications, each count a link to the
 * filtered list (needs lead:read like the activity; otherwise not shown).
 * UX-SCALE-2 (DP-505): a compact dashboard, not a list — the figures on top as small tiles, then
 * cards of at most five rows (meetings of today and the next 7 days, overdue tasks, the caller's
 * tasks, the five companies changed last, the five busiest staff members) with their total and
 * "Show all" to the full list, and the latest activity on one or two lines per entry. The API
 * already reads only these few rows (CRM_AGENDA_ROWS, CRM_OVERVIEW_*): nothing is paged here.
 */
export default async function CrmOverviewPage() {
  await requireStaffSession();
  const t = await getTranslator();
  const locale = await getAdminLocale();
  const DATE = dateTimeFormat(locale, DATE_OPTIONS);
  const TIME = dateTimeFormat(locale, TIME_OPTIONS);
  const [res, agendaRes] = await Promise.all([
    serverRead(ADMIN_CRM_OVERVIEW_API, CrmOverviewResponseSchema),
    serverRead(ADMIN_CRM_AGENDA_API, CrmAgendaResponseSchema),
  ]);
  if (!res.ok) {
    return (
      <div className="space-y-8">
        <PageHeader icon="building" title={t("crm.overview.title")} />
        <div className="rounded-2xl border border-dashed border-line-strong bg-surface">
          {res.status === 403 ? (
            <EmptyState icon="shield" title={t("crm.common.noAccess")}>
              {t("crm.list.noAccessText")}
            </EmptyState>
          ) : (
            <ErrorState title={t("crm.overview.loadError")}>
              {t("crm.common.tryAgainLater")}
            </ErrorState>
          )}
        </div>
      </div>
    );
  }
  const { counts, recentCompanies, recentActivity, staffLoad } = res.data;
  const agenda = agendaRes.ok ? agendaRes.data : null;
  const links = agenda
    ? {
        today: `/crm/calendar?view=day&date=${agenda.today}`,
        upcoming: `/crm/calendar?view=week&date=${agenda.today}`,
        mine: "/crm/tasks",
        overdue: "/crm/tasks?view=overdue",
        notifications: "/notifications?state=unread",
      }
    : null;
  const f = meetingFormats(locale);
  const taskDate = dateTimeFormat(locale, {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: ADMIN_TIME_ZONE,
  });
  const now = new Date().getTime();
  const withPeople = counts.people !== null;
  const staffTop = staffLoad.slice(0, STAFF_ROWS);
  const staffRest = staffLoad.slice(STAFF_ROWS);
  return (
    <div className="space-y-6">
      <PageHeader
        icon="building"
        title={t("crm.overview.title")}
        description={t("crm.overview.compact.description")}
      />

      {agenda && links ? (
        <section key="agenda" aria-label={t("crm.overview.compact.agendaLabel")}>
          <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-3">
            {t("crm.overview.compact.agendaLabel")}
          </h2>
          <ul className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-6">
            <li key="today">
              <FigureTile
                href={links.today}
                icon="calendar"
                label={t("crmTasks.agenda.todayMeetings")}
                value={agenda.counts.todayMeetings}
              />
            </li>
            <li key="upcoming">
              <FigureTile
                href={links.upcoming}
                icon="calendar"
                label={t("crmTasks.agenda.upcomingMeetings")}
                hint={t("crmTasks.agenda.upcomingMeetingsHint")}
                value={agenda.counts.upcomingMeetings}
              />
            </li>
            <li key="mine">
              <FigureTile
                href={links.mine}
                icon="list"
                label={t("crmTasks.agenda.myTasks")}
                value={agenda.counts.myTasks}
              />
            </li>
            <li key="overdue">
              <FigureTile
                href={links.overdue}
                icon="alert"
                label={t("crmTasks.agenda.overdueTasks")}
                value={agenda.counts.overdueTasks}
                warn
              />
            </li>
            <li key="reminders">
              <FigureTile
                href={links.notifications}
                icon="bell"
                label={t("crmTasks.agenda.upcomingReminders")}
                hint={t("crmTasks.agenda.upcomingRemindersHint")}
                value={agenda.counts.upcomingReminders}
              />
            </li>
            <li key="unread">
              <FigureTile
                href={links.notifications}
                icon="inbox"
                label={t("crmTasks.agenda.unread")}
                value={agenda.counts.unreadNotifications}
              />
            </li>
          </ul>
        </section>
      ) : !agendaRes.ok && agendaRes.status !== 403 && agendaRes.status !== 404 ? (
        <p key="agenda-failed" role="alert" className="text-sm text-danger">
          {t("crmTasks.agenda.loadError")}
        </p>
      ) : null}

      <section aria-label={t("crm.overview.countsLabel")}>
        <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-3">
          {t("crm.overview.compact.recordsLabel")}
        </h2>
        <ul className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-7">
          <li key="companies">
            <FigureTile
              href={crmListHref({})}
              icon="building"
              label={t("crm.overview.companies")}
              value={counts.companies}
            />
          </li>
          {counts.people !== null ? (
            <li key="people">
              <FigureTile
                href={peopleListHref({})}
                icon="staff"
                label={t("crm.overview.people")}
                value={counts.people}
              />
            </li>
          ) : null}
          {counts.newLeads !== null ? (
            <li key="new-leads">
              <FigureTile
                href={leadsHref({ status: "NEW" })}
                icon="inbox"
                label={t("crm.overview.newLeads")}
                value={counts.newLeads}
              />
            </li>
          ) : null}
          {counts.openLeads !== null ? (
            <li key="open-leads">
              <FigureTile
                href={leadsHref({ status: LEAD_STATUS_OPEN })}
                icon="list"
                label={t("crm.overview.openLeads")}
                hint={t("crm.overview.openLeadsHint")}
                value={counts.openLeads}
              />
            </li>
          ) : null}
          <li key="no-owner">
            <FigureTile
              href={crmListHref({ owner: "none" })}
              icon="alert"
              label={t("crm.overview.companiesWithoutOwner")}
              value={counts.companiesWithoutOwner}
            />
          </li>
          <li key="mine">
            <FigureTile
              href={crmListHref({ owner: "me" })}
              icon="star"
              label={t("crm.overview.myCompanies")}
              value={counts.myCompanies}
            />
          </li>
          {counts.peopleWithoutCompany !== null ? (
            <li key="people-no-company">
              <FigureTile
                href={peopleListHref({ company: "none" })}
                icon="staff"
                label={t("crm.overview.peopleWithoutCompany")}
                value={counts.peopleWithoutCompany}
              />
            </li>
          ) : null}
        </ul>
      </section>

      {agenda && links ? (
        <div key="agenda-cards" className="grid grid-cols-1 items-start gap-6 lg:grid-cols-3">
          <Panel
            id="meetings"
            title={t("crm.overview.compact.meetings")}
            footer={
              <CardFooter
                total={t("crm.overview.compact.meetingsTotal", {
                  count: agenda.counts.todayMeetings + agenda.counts.upcomingMeetings,
                })}
                href={links.upcoming}
                t={t}
              />
            }
          >
            <MeetingList
              meetings={[...agenda.todayMeetings, ...agenda.upcomingMeetings].slice(
                0,
                CRM_AGENDA_ROWS,
              )}
              f={f}
              t={t}
              empty={t("crm.overview.compact.meetingsEmpty")}
              now={now}
              compact
            />
          </Panel>
          <Panel
            id="overdue-tasks"
            title={t("crmTasks.agenda.overdueTasks")}
            footer={
              <CardFooter
                total={t("crm.overview.compact.overdueTotal", {
                  count: agenda.counts.overdueTasks,
                })}
                href={links.overdue}
                t={t}
              />
            }
          >
            <TaskList
              tasks={agenda.overdueTasks}
              t={t}
              date={taskDate}
              empty={t("crmTasks.agenda.overdueEmpty")}
              compact
            />
          </Panel>
          <Panel
            id="my-tasks"
            title={t("crmTasks.agenda.myTasks")}
            footer={
              <CardFooter
                total={t("crm.overview.compact.myTasksTotal", { count: agenda.counts.myTasks })}
                href={links.mine}
                t={t}
              />
            }
          >
            <TaskList
              tasks={agenda.myTasks}
              t={t}
              date={taskDate}
              empty={t("crmTasks.agenda.myTasksEmpty")}
              showOwner={false}
              compact
            />
          </Panel>
        </div>
      ) : null}

      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        {withPeople ? (
          <Panel
            key="activity"
            id="activity"
            title={t("crm.overview.activity")}
            footer={
              recentActivity.length > 0 ? (
                <span className="tabular-nums">
                  {t("crm.overview.compact.activityShown", { count: recentActivity.length })}
                </span>
              ) : undefined
            }
          >
            {recentActivity.length === 0 ? (
              <p key="empty" className="text-sm text-ink-3">
                {t("crm.overview.activityEmpty")}
              </p>
            ) : (
              <ol key="list" className="divide-y divide-line">
                {recentActivity.map((e) => (
                  <ActivityRow key={`${e.siteKey}-${e.key}`} e={e} t={t} date={TIME} />
                ))}
              </ol>
            )}
          </Panel>
        ) : null}
        <div className="space-y-6">
          <Panel
            id="staff"
            title={t("crm.overview.staff")}
            bodyClassName="px-0! pb-2! pt-3!"
            footer={
              staffLoad.length > 0 ? (
                <span className="tabular-nums">
                  {t("crm.overview.compact.staffTotal", { count: staffLoad.length })}
                </span>
              ) : undefined
            }
          >
            {staffLoad.length === 0 ? (
              <p key="empty" className="px-5 pb-3 text-sm text-ink-3 sm:px-6">
                {t("crm.overview.staffEmpty")}
              </p>
            ) : (
              <div key="table">
                <StaffTable rows={staffTop} withPeople={withPeople} t={t} head />
                {staffRest.length > 0 ? (
                  <details className="group/staff">
                    <summary className="mx-5 mt-2 inline-flex cursor-pointer list-none items-center gap-1.5 text-sm font-medium text-petrol-strong hover:underline sm:mx-6 [&::-webkit-details-marker]:hidden">
                      {t("crm.overview.compact.staffMore", { count: staffRest.length })}
                    </summary>
                    <StaffTable rows={staffRest} withPeople={withPeople} t={t} />
                  </details>
                ) : null}
              </div>
            )}
          </Panel>
          <Panel
            id="recent"
            title={t("crm.overview.recent")}
            bodyClassName="px-0! pb-2! pt-3!"
            footer={
              <CardFooter
                total={t("crm.overview.compact.companiesTotal", { count: counts.companies })}
                href={crmListHref({})}
                t={t}
              />
            }
          >
            {recentCompanies.length === 0 ? (
              <EmptyState key="empty" icon="building" title={t("crm.list.empty")}>
                {t("crm.list.emptyText")}
              </EmptyState>
            ) : (
              <ul key="list" className="divide-y divide-line">
                {recentCompanies.map((c) => (
                  <li key={c.id}>
                    <Link
                      href={`/crm/companies/${c.id}`}
                      className="flex items-center justify-between gap-3 px-5 py-2.5 transition-colors hover:bg-surface-2 sm:px-6"
                    >
                      <span className="min-w-0">
                        <span className="block truncate font-medium text-ink">{c.name}</span>
                        <span className="block truncate text-xs text-ink-3">
                          {[
                            companyPlace(c, locale) || t("crm.common.notSet"),
                            c.owner ? c.owner.displayName : t("crm.common.noOwner"),
                          ].join(" · ")}
                        </span>
                      </span>
                      <span className="flex shrink-0 flex-col items-end gap-1 text-xs text-ink-3">
                        <StatusPill tone="neutral">{SITE_SHORT[c.siteKey]}</StatusPill>
                        <span className="tabular-nums">{DATE.format(new Date(c.updatedAt))}</span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      </div>
    </div>
  );
}

type StaffRow = {
  staff: { id: string; displayName: string; active: boolean };
  companies: number;
  people: number | null;
  openLeads: number | null;
};

function StaffTable({
  rows,
  withPeople,
  t,
  head = false,
}: {
  rows: readonly StaffRow[];
  withPeople: boolean;
  t: Translate;
  head?: boolean;
}) {
  return (
    <table className="w-full table-fixed text-sm">
      <thead className={head ? undefined : "sr-only"}>
        <tr className="border-b border-line text-left text-xs text-ink-3">
          <th scope="col" className="px-5 py-2 font-medium sm:px-6">
            {t("crm.overview.staffName")}
          </th>
          <th scope="col" className="w-20 px-2 py-2 text-right font-medium">
            {t("crm.overview.staffCompanies")}
          </th>
          {withPeople ? (
            <th key="people" scope="col" className="w-16 px-2 py-2 text-right font-medium">
              {t("crm.overview.staffPeople")}
            </th>
          ) : null}
          {withPeople ? (
            <th
              key="leads"
              scope="col"
              className="w-24 py-2 pl-2 pr-5 text-right font-medium sm:pr-6"
            >
              {t("crm.overview.staffOpenLeads")}
            </th>
          ) : null}
        </tr>
      </thead>
      <tbody className="divide-y divide-line">
        {rows.map((r) => (
          <tr key={r.staff.id}>
            <th scope="row" className="px-5 py-2 text-left font-medium text-ink sm:px-6">
              <span className={r.staff.active ? "block truncate" : "block truncate line-through"}>
                {r.staff.displayName}
              </span>
            </th>
            <td className="px-2 py-2 text-right tabular-nums">
              <Link
                href={crmListHref({ owner: r.staff.id })}
                aria-label={t("crm.overview.staffCompaniesOf", {
                  name: r.staff.displayName,
                  n: r.companies,
                })}
                className="text-petrol-strong underline-offset-2 hover:underline"
              >
                {r.companies}
              </Link>
            </td>
            {r.people !== null ? (
              <td key="people" className="px-2 py-2 text-right tabular-nums">
                <Link
                  href={peopleListHref({ personOwner: r.staff.id })}
                  aria-label={t("crm.overview.staffPeopleOf", {
                    name: r.staff.displayName,
                    n: r.people,
                  })}
                  className="text-petrol-strong underline-offset-2 hover:underline"
                >
                  {r.people}
                </Link>
              </td>
            ) : null}
            {r.openLeads !== null ? (
              <td key="leads" className="py-2 pl-2 pr-5 text-right tabular-nums sm:pr-6">
                <Link
                  href={leadsHref({ status: LEAD_STATUS_OPEN, assignee: r.staff.id })}
                  aria-label={t("crm.overview.staffLeadsOf", {
                    name: r.staff.displayName,
                    n: r.openLeads,
                  })}
                  className="text-petrol-strong underline-offset-2 hover:underline"
                >
                  {r.openLeads}
                </Link>
              </td>
            ) : null}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
