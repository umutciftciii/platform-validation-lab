import type { Metadata } from "next";
import Link from "next/link";
import {
  ADMIN_CRM_AGENDA_API,
  ADMIN_CRM_OVERVIEW_API,
  CrmAgendaResponseSchema,
  CrmOverviewResponseSchema,
  LEAD_STATUS_OPEN,
} from "@dream/contracts";
import { PageHeader, SITE_SHORT } from "../../../components/catalog/parts";
import { Agenda } from "../../../components/crm/agenda";
import { TimelineEntry } from "../../../components/crm/timeline";
import { Icon, type IconKey } from "../../../components/icons";
import { EmptyState, ErrorState, Panel, StatusPill } from "../../../components/ui";
import { companyPlace, crmListHref, peopleListHref } from "../../../lib/crm-view";
import { ADMIN_TIME_ZONE } from "../../../lib/i18n/config";
import { dateTimeFormat } from "../../../lib/i18n/format";
import { getAdminLocale, getTranslator } from "../../../lib/i18n/server";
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

function Count({
  href,
  icon,
  label,
  value,
  hint,
}: {
  href: string;
  icon: IconKey;
  label: string;
  value: number;
  hint?: string;
}) {
  return (
    <Link
      href={href}
      className="group flex items-center gap-4 rounded-2xl border border-line bg-surface p-4 shadow-panel transition-colors hover:border-petrol/40 hover:bg-surface-2"
    >
      <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-petrol-soft text-petrol-strong ring-1 ring-inset ring-petrol/25">
        <Icon name={icon} size={19} />
      </span>
      <span className="min-w-0">
        <span className="block text-2xl font-semibold tabular-nums text-ink">{value}</span>
        <span className="block text-sm text-ink-3 group-hover:text-ink-2">{label}</span>
        {hint ? <span className="block text-xs text-ink-3">{hint}</span> : null}
      </span>
    </Link>
  );
}

/**
 * CRM-3 (ADR-032 D11): the CRM's start page — real counts of the sites the caller reads (each a
 * link to the filtered list) and the companies changed last.
 * CRM-5 (DP-337): the dashboard — also new and open leads, the latest activity of every company,
 * person and lead (the CRM-4 timeline entries) and customers per staff member, each count a link
 * to the filtered list. Real data only: no sample KPIs, charts or sales figures.
 * CRM R4 (DP-354, ADR-032 D19): the agenda on top — today's and upcoming meetings, the caller's
 * open tasks, overdue tasks, upcoming reminders and unread notifications, each count a link to
 * the filtered list (needs lead:read like the activity; otherwise not shown).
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
  return (
    <div className="space-y-6 sm:space-y-8">
      <PageHeader
        icon="building"
        title={t("crm.overview.title")}
        description={t("crm.overview.dashboardDescription")}
      />
      {agendaRes.ok ? (
        <Agenda
          key="agenda"
          data={agendaRes.data}
          locale={locale}
          t={t}
          now={new Date().getTime()}
        />
      ) : agendaRes.status !== 403 && agendaRes.status !== 404 ? (
        <p key="agenda-failed" role="alert" className="text-sm text-danger">
          {t("crmTasks.agenda.loadError")}
        </p>
      ) : null}
      <section aria-label={t("crm.overview.countsLabel")}>
        <ul className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 xl:grid-cols-4">
          <li key="companies">
            <Count
              href={crmListHref({})}
              icon="building"
              label={t("crm.overview.companies")}
              value={counts.companies}
            />
          </li>
          {counts.people !== null ? (
            <li key="people">
              <Count
                href={peopleListHref({})}
                icon="staff"
                label={t("crm.overview.people")}
                value={counts.people}
              />
            </li>
          ) : null}
          {counts.newLeads !== null ? (
            <li key="new-leads">
              <Count
                href={leadsHref({ status: "NEW" })}
                icon="inbox"
                label={t("crm.overview.newLeads")}
                value={counts.newLeads}
              />
            </li>
          ) : null}
          {counts.openLeads !== null ? (
            <li key="open-leads">
              <Count
                href={leadsHref({ status: LEAD_STATUS_OPEN })}
                icon="list"
                label={t("crm.overview.openLeads")}
                hint={t("crm.overview.openLeadsHint")}
                value={counts.openLeads}
              />
            </li>
          ) : null}
          <li key="no-owner">
            <Count
              href={crmListHref({ owner: "none" })}
              icon="alert"
              label={t("crm.overview.companiesWithoutOwner")}
              value={counts.companiesWithoutOwner}
            />
          </li>
          <li key="mine">
            <Count
              href={crmListHref({ owner: "me" })}
              icon="star"
              label={t("crm.overview.myCompanies")}
              value={counts.myCompanies}
            />
          </li>
          {counts.peopleWithoutCompany !== null ? (
            <li key="people-no-company">
              <Count
                href={peopleListHref({ company: "none" })}
                icon="staff"
                label={t("crm.overview.peopleWithoutCompany")}
                value={counts.peopleWithoutCompany}
              />
            </li>
          ) : null}
        </ul>
      </section>
      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        {counts.people !== null ? (
          <Panel
            key="activity"
            id="activity"
            title={t("crm.overview.activity")}
            description={t("crm.overview.activityDescription")}
          >
            {recentActivity.length === 0 ? (
              <p key="empty" className="text-sm text-ink-3">
                {t("crm.overview.activityEmpty")}
              </p>
            ) : (
              <ol key="list" className="space-y-4">
                {recentActivity.map((e) => (
                  <TimelineEntry
                    key={`${e.siteKey}-${e.key}`}
                    e={e}
                    t={t}
                    date={TIME}
                    showPerson
                    showCompany
                  />
                ))}
              </ol>
            )}
          </Panel>
        ) : null}
        <Panel
          id="staff"
          title={t("crm.overview.staff")}
          description={t("crm.overview.staffDescription")}
          bodyClassName="px-0! pb-2! pt-3!"
        >
          {staffLoad.length === 0 ? (
            <p key="empty" className="px-5 pb-3 text-sm text-ink-3 sm:px-6">
              {t("crm.overview.staffEmpty")}
            </p>
          ) : (
            <table key="table" className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs text-ink-3">
                  <th scope="col" className="px-5 py-2 font-medium sm:px-6">
                    {t("crm.overview.staffName")}
                  </th>
                  <th scope="col" className="px-2 py-2 text-right font-medium">
                    {t("crm.overview.staffCompanies")}
                  </th>
                  {counts.people !== null ? (
                    <th key="people" scope="col" className="px-2 py-2 text-right font-medium">
                      {t("crm.overview.staffPeople")}
                    </th>
                  ) : null}
                  {counts.people !== null ? (
                    <th
                      key="leads"
                      scope="col"
                      className="py-2 pl-2 pr-5 text-right font-medium sm:pr-6"
                    >
                      {t("crm.overview.staffOpenLeads")}
                    </th>
                  ) : null}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {staffLoad.map((r) => (
                  <tr key={r.staff.id}>
                    <th
                      scope="row"
                      className="max-w-0 px-5 py-2.5 text-left font-medium text-ink sm:px-6"
                    >
                      <span
                        className={
                          r.staff.active ? "block truncate" : "block truncate line-through"
                        }
                      >
                        {r.staff.displayName}
                      </span>
                    </th>
                    <td className="px-2 py-2.5 text-right tabular-nums">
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
                      <td key="people" className="px-2 py-2.5 text-right tabular-nums">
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
                      <td key="leads" className="py-2.5 pl-2 pr-5 text-right tabular-nums sm:pr-6">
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
          )}
        </Panel>
      </div>
      <Panel
        id="recent"
        title={t("crm.overview.recent")}
        description={t("crm.overview.recentDescription")}
        bodyClassName="px-0! pb-2! pt-3!"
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
                  className="grid grid-cols-1 gap-1 px-5 py-3 transition-colors hover:bg-surface-2 sm:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_auto] sm:items-center sm:gap-4 sm:px-6"
                >
                  <span className="min-w-0">
                    <span className="block truncate font-medium text-ink">{c.name}</span>
                    <span className="block truncate text-sm text-ink-3">
                      {companyPlace(c, locale) || t("crm.common.notSet")}
                    </span>
                  </span>
                  <span className="min-w-0 truncate text-sm text-ink-2">
                    {c.owner ? (
                      <span key="owner" className={c.owner.active ? undefined : "line-through"}>
                        {c.owner.displayName}
                      </span>
                    ) : (
                      <span key="none" className="text-ink-3">
                        {t("crm.common.noOwner")}
                      </span>
                    )}
                  </span>
                  <span className="flex flex-wrap items-center gap-2 text-sm text-ink-3 sm:justify-end">
                    <StatusPill tone="neutral">{SITE_SHORT[c.siteKey]}</StatusPill>
                    <span className="tabular-nums">
                      {t("crm.list.updated", { date: DATE.format(new Date(c.updatedAt)) })}
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}
