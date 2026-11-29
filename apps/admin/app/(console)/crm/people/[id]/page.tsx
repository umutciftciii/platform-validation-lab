import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import {
  ADMIN_CRM_PEOPLE_API,
  CrmPersonProfileResponseSchema,
  CrmTimelineResponseSchema,
  CrmEmailThreadsResponseSchema,
  ADMIN_CRM_MEETINGS_API,
  ADMIN_CRM_TASKS_API,
  CrmMeetingListResponseSchema,
  CrmTaskListResponseSchema,
  type CrmLeadEvent,
} from "@dream/contracts";
import { PageHeader, SITE_SHORT } from "../../../../../components/catalog/parts";
import { CompanyHistory } from "../../../../../components/crm/company-history";
import { EmailThreads, SendEmailLink } from "../../../../../components/crm/email-parts";
import { LeadRecords } from "../../../../../components/crm/lead-records";
import { PersonCompany } from "../../../../../components/crm/person-company";
import { PersonDetails } from "../../../../../components/crm/person-details";
import { PersonLeads } from "../../../../../components/crm/person-leads";
import { QuickActivity } from "../../../../../components/crm/quick-activity";
import { PlanMeetingLink, ProfileMeetings } from "../../../../../components/crm/profile-meetings";
import {
  NewTaskLink,
  ProfileActions,
  ProfileTasks,
} from "../../../../../components/crm/profile-tasks";
import {
  readTimelineCursor,
  readTimelineType,
  Timeline,
} from "../../../../../components/crm/timeline";
import { TimelineEntryForm } from "../../../../../components/crm/timeline-entry-form";
import { readTab, ViewTabs } from "../../../../../components/crm/view-tabs";
import { EmptyState, ErrorState, Panel, StatusPill } from "../../../../../components/ui";
import { companyPlace } from "../../../../../lib/crm-view";
import { ADMIN_TIME_ZONE } from "../../../../../lib/i18n/config";
import { dateTimeFormat } from "../../../../../lib/i18n/format";
import { getAdminLocale, getTranslator } from "../../../../../lib/i18n/server";
import type { Translate } from "../../../../../lib/i18n/types";
import { statusLabel } from "../../../../../lib/leads-view";
import { serverRead } from "../../../../../lib/server-api";
import { requireStaffSession } from "../../../../../lib/server-session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return { title: t("crm.person.title") };
}

const DATE_OPTIONS: Intl.DateTimeFormatOptions = {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: ADMIN_TIME_ZONE,
};

// CRM-6: "emails" only while the e-mail integration is on for the user.
// CRM R1: "meetings" — planned meetings ahead and the earlier ones.
// CRM R4: "tasks" — open tasks and the completed and cancelled ones.
const TABS = [
  "overview",
  "leads",
  "contacts",
  "meetings",
  "tasks",
  "notes",
  "activity",
  "emails",
] as const;
type Tab = (typeof TABS)[number];

function Row({ label, children, t }: { label: string; children: ReactNode; t: Translate }) {
  const empty = children === null || children === undefined || children === "";
  return (
    <div className="grid grid-cols-1 gap-1 py-2.5 sm:grid-cols-[11rem_minmax(0,1fr)] sm:gap-4">
      <dt className="text-sm text-ink-3">{label}</dt>
      <dd className="min-w-0 break-words text-sm text-ink">
        {empty ? (
          <span key="unset" className="text-ink-3">
            {t("crm.common.notSet")}
          </span>
        ) : (
          <span key="value">{children}</span>
        )}
      </dd>
    </div>
  );
}

function eventSentence(e: CrmLeadEvent, t: Translate): string {
  const name = e.actor.displayName;
  const lead = e.lead.label ?? t("crm.history.unnamedLead");
  if (e.kind === "STATUS_CHANGED") {
    return t("crm.person.statusChanged", {
      name,
      lead,
      status: e.toStatus ? statusLabel(e.toStatus, t) : "—",
    });
  }
  return e.toAssignee
    ? t("crm.person.assigned", { name, lead, assignee: e.toAssignee.displayName })
    : t("crm.person.unassigned", { name, lead });
}

/**
 * CRM-3 (ADR-032 D11): a person's 360° profile — name, e-mail and phone from their leads, their
 * company and its account owner, every lead with its requests, the contact history, the notes
 * staff wrote on the leads and the activities (sales steps, CRM changes). Tabs with their own
 * address; one audited read. Linking stays on the company page and the lead page (CRM-2).
 * CRM-4 (ADR-032 D12): the contact history is the unified timeline, with a short form to log a
 * note, call, meeting or e-mail on the person.
 * CRM-5 (ADR-032 D13): a person may be entered by hand (no lead, no company). Their own details
 * are edited in place, the company is linked, changed or removed here, web requests are linked or
 * separated here, and the quick add logs a note, call, meeting or e-mail from any tab.
 */
export default async function PersonPage({ params, searchParams }: PageProps<"/crm/people/[id]">) {
  const session = await requireStaffSession();
  const emailOn = session.features?.emailTracking === true;
  const tabs = TABS.filter((k) => k !== "emails" || emailOn);
  const t = await getTranslator();
  const locale = await getAdminLocale();
  const DATE = dateTimeFormat(locale, DATE_OPTIONS);
  const { id } = await params;
  const query = await searchParams;
  const tab: Tab = readTab(query["tab"], tabs);
  // CRM-4: the contact history's type filter and page (read with the profile).
  const timelineType = readTimelineType(query["type"]);
  const timelineCursor = readTimelineCursor(query["tl"]);
  const timelineQuery = new URLSearchParams({
    ...(timelineType ? { type: timelineType } : {}),
    ...(timelineCursor ? { cursor: timelineCursor } : {}),
  }).toString();
  const path = `${ADMIN_CRM_PEOPLE_API}/${encodeURIComponent(id)}`;
  const meetingsQuery = (mode: "upcoming" | "past") =>
    `${ADMIN_CRM_MEETINGS_API}?${new URLSearchParams({ [mode]: "1", personId: id }).toString()}`;
  const [res, timelineRes, emailsRes, upcomingRes, pastRes, tasksRes] = await Promise.all([
    serverRead(path, CrmPersonProfileResponseSchema),
    tab === "contacts"
      ? serverRead(
          `${path}/timeline${timelineQuery ? `?${timelineQuery}` : ""}`,
          CrmTimelineResponseSchema,
        )
      : Promise.resolve(null),
    tab === "emails"
      ? serverRead(`${path}/emails`, CrmEmailThreadsResponseSchema)
      : Promise.resolve(null),
    tab === "meetings"
      ? serverRead(meetingsQuery("upcoming"), CrmMeetingListResponseSchema)
      : Promise.resolve(null),
    tab === "meetings"
      ? serverRead(meetingsQuery("past"), CrmMeetingListResponseSchema)
      : Promise.resolve(null),
    tab === "tasks"
      ? serverRead(
          `${ADMIN_CRM_TASKS_API}?${new URLSearchParams({ view: "all", personId: id }).toString()}`,
          CrmTaskListResponseSchema,
        )
      : Promise.resolve(null),
  ]);
  const back = { href: "/crm/people", label: t("crm.person.back") };
  if (!res.ok) {
    return (
      <div className="space-y-8">
        <PageHeader icon="staff" title={t("crm.person.title")} back={back} />
        <div className="rounded-2xl border border-dashed border-line-strong bg-surface">
          {res.status === 404 ? (
            <EmptyState icon="staff" title={t("crm.person.notFound")}>
              {t("crm.person.notFoundTextManual")}
            </EmptyState>
          ) : res.status === 403 ? (
            <EmptyState icon="shield" title={t("crm.common.noAccess")}>
              {t("crm.peopleList.noAccessText")}
            </EmptyState>
          ) : (
            <ErrorState title={t("crm.person.loadError")}>
              {t("crm.common.tryAgainLater")}
            </ErrorState>
          )}
        </div>
      </div>
    );
  }
  const p = res.data;
  const name = p.person.displayName ?? t("crm.people.anonymisedPerson");
  const emails = p.person.leads.filter((l) => !l.anonymised && l.email).map((l) => l.email);
  const own = Boolean(
    p.person.firstName ||
    p.person.lastName ||
    p.person.email ||
    p.person.phone ||
    p.person.title ||
    p.person.description,
  );
  const href = (key: Tab) =>
    key === "overview" ? `/crm/people/${p.person.id}` : `/crm/people/${p.person.id}?tab=${key}`;
  return (
    <div className="space-y-6">
      <PageHeader
        icon="staff"
        title={name}
        back={back}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <StatusPill tone="neutral">{SITE_SHORT[p.siteKey]}</StatusPill>
            {p.company ? (
              <Link
                key="company"
                href={`/crm/companies/${p.company.id}`}
                className="text-petrol-strong underline-offset-2 hover:underline"
              >
                {p.company.name}
              </Link>
            ) : (
              <span key="no-company" className="text-ink-3">
                {t("crm.leadPanel.noCompany")}
              </span>
            )}
          </span>
        }
        actions={
          p.canManage ? (
            <ProfileActions key="actions" t={t}>
              <NewTaskLink key="task" href={`/crm/tasks/new?personId=${p.person.id}`} t={t} />
              <PlanMeetingLink
                key="plan"
                href={`/crm/calendar/new?personId=${p.person.id}`}
                t={t}
              />
              {emailOn ? (
                <SendEmailLink
                  key="email"
                  href={`/crm/email/compose?personId=${p.person.id}`}
                  t={t}
                />
              ) : null}
            </ProfileActions>
          ) : undefined
        }
      />
      {p.canManage ? (
        <QuickActivity
          key="quick"
          target={{ kind: "person", id: p.person.id }}
          companyName={p.person.company?.name ?? null}
        />
      ) : null}
      <ViewTabs
        label={t("crm.person.tabsLabel")}
        active={tab}
        href={href}
        tabs={[
          { key: "overview", label: t("crm.person.tabs.overview") },
          { key: "leads", label: t("crm.person.tabs.leads"), count: p.leads.length },
          { key: "contacts", label: t("crm.person.tabs.contacts") },
          { key: "meetings", label: t("crmMeetings.profile.tab") },
          { key: "tasks", label: t("crmTasks.profile.tab") },
          { key: "notes", label: t("crm.person.tabs.notes"), count: p.notes.length },
          {
            key: "activity",
            label: t("crm.person.tabs.activity"),
            count: p.leadEvents.length + p.activities.length,
          },
          ...(emailOn ? [{ key: "emails" as const, label: t("crmEmail.profile.tab") }] : []),
        ]}
      />
      {tab === "overview" ? (
        <div key="overview" className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Panel id="contact" title={t("crm.person.contact")}>
            <PersonDetails
              person={p.person}
              canManage={p.canManage}
              owners={p.owners}
              owner={p.owner}
              note={own ? t("crm.person.ownDetails") : t("crm.person.fromLeads")}
              rows={[
                { label: t("crm.person.name"), value: p.person.displayName },
                {
                  label: t("crm.person.email"),
                  value: p.email ? (
                    <a
                      href={`mailto:${p.email}`}
                      className="break-all text-petrol-strong underline-offset-2 hover:underline"
                    >
                      {p.email}
                    </a>
                  ) : null,
                },
                ...(emails.filter((e) => e !== p.email).length > 0
                  ? [
                      {
                        label: t("crm.person.otherEmails"),
                        value: (
                          <span className="break-all">
                            {emails.filter((e) => e !== p.email).join(", ")}
                          </span>
                        ),
                      },
                    ]
                  : []),
                {
                  label: t("crm.person.phone"),
                  value: p.phone ? (
                    <a
                      href={`tel:${p.phone.replace(/[^+0-9]/g, "")}`}
                      className="text-petrol-strong underline-offset-2 hover:underline"
                    >
                      {p.phone}
                    </a>
                  ) : null,
                },
                { label: t("crm.person.jobTitle"), value: p.person.title },
                {
                  label: t("crm.person.owner"),
                  value: p.owner ? (
                    <span className={p.owner.active ? undefined : "line-through"}>
                      {p.owner.displayName}
                    </span>
                  ) : (
                    <span className="text-ink-3">{t("crm.person.noOwner")}</span>
                  ),
                },
                { label: t("crm.person.about"), value: p.person.description },
              ]}
            />
          </Panel>
          <Panel id="company" title={t("crm.person.company")}>
            {p.company ? (
              <dl key="company" className="divide-y divide-line">
                <Row label={t("crm.form.name")} t={t}>
                  <Link
                    href={`/crm/companies/${p.company.id}`}
                    className="text-petrol-strong underline-offset-2 hover:underline"
                  >
                    {p.company.name}
                  </Link>
                </Row>
                <Row label={t("crm.person.place")} t={t}>
                  {companyPlace(p.company, locale)}
                </Row>
                <Row label={t("crm.form.owner")} t={t}>
                  {p.company.owner ? (
                    <span className={p.company.owner.active ? undefined : "line-through"}>
                      {p.company.owner.displayName}
                    </span>
                  ) : (
                    <span className="text-ink-3">{t("crm.common.noOwner")}</span>
                  )}
                </Row>
              </dl>
            ) : null}
            <div className={p.company ? "mt-4" : undefined}>
              <PersonCompany
                personId={p.person.id}
                siteId={p.person.siteId}
                version={p.person.version}
                company={p.company ? { id: p.company.id, name: p.company.name } : null}
                hideName={Boolean(p.company)}
                canManage={p.canManage}
              />
            </div>
          </Panel>
          <Panel
            id="lead-summary"
            title={t("crm.person.leadSummary")}
            description={t("crm.person.leadSummaryDescription")}
            className="lg:col-span-2"
          >
            <PersonLeads personId={p.person.id} leads={p.person.leads} canManage={p.canManage} />
          </Panel>
        </div>
      ) : null}
      {tab === "leads" ? (
        <Panel
          key="leads"
          id="leads"
          title={t("crm.person.tabs.leads")}
          description={t("crm.person.leadsDescription")}
        >
          <LeadRecords leads={p.leads} t={t} date={DATE} showPerson={false} />
        </Panel>
      ) : null}
      {tab === "contacts" ? (
        <Panel
          key="contacts"
          id="contacts"
          title={t("crm.person.tabs.contacts")}
          description={t("crm.timeline.personDescription")}
        >
          {timelineRes?.ok ? (
            <div key="timeline" className="space-y-6">
              {timelineRes.data.canManage ? (
                <div key="form" className="rounded-xl border border-line bg-surface-2/50 p-4">
                  <TimelineEntryForm
                    target={{ kind: "person", id: p.person.id }}
                    companyName={timelineRes.data.company?.name ?? null}
                  />
                </div>
              ) : (
                <p key="read-only" className="text-xs text-ink-3">
                  {t("crm.timeline.readOnly")}
                </p>
              )}
              <Timeline
                data={timelineRes.data}
                base={`/crm/people/${p.person.id}`}
                type={timelineType}
                cursor={timelineCursor}
                t={t}
                date={DATE}
                showPerson={false}
              />
            </div>
          ) : timelineRes && timelineRes.status !== 403 && timelineRes.status !== 404 ? (
            <p key="failed" role="alert" className="text-sm text-danger">
              {t("crm.timeline.loadError")}
            </p>
          ) : null}
        </Panel>
      ) : null}
      {tab === "notes" ? (
        <Panel
          key="notes"
          id="notes"
          title={t("crm.person.tabs.notes")}
          description={t("crm.person.notesDescription")}
        >
          {p.notes.length === 0 ? (
            <p key="empty" className="text-sm text-ink-3">
              {t("crm.person.noNotes")}
            </p>
          ) : (
            <ol key="list" className="space-y-4">
              {p.notes.map((n) => (
                <li key={n.id} className="border-l-2 border-line pl-4">
                  <p className="text-sm text-ink">
                    {t("crm.person.noteBy", {
                      name: n.actor.displayName,
                      lead: n.lead.label ?? t("crm.history.unnamedLead"),
                    })}
                  </p>
                  <p className="mt-0.5 text-xs text-ink-3">
                    <time dateTime={n.createdAt}>{DATE.format(new Date(n.createdAt))}</time>
                  </p>
                  {n.body ? (
                    <p className="mt-2 whitespace-pre-line break-words rounded-lg bg-surface-2 px-3 py-2 text-sm text-ink">
                      {n.body}
                    </p>
                  ) : (
                    <p className="mt-1 text-xs text-ink-3">{t("crm.contacts.noText")}</p>
                  )}
                </li>
              ))}
            </ol>
          )}
          <p className="mt-4 text-xs text-ink-3">{t("crm.person.notesHint")}</p>
        </Panel>
      ) : null}
      {tab === "meetings" ? (
        <ProfileMeetings
          key="meetings"
          upcoming={upcomingRes?.ok ? upcomingRes.data.meetings : []}
          earlier={pastRes?.ok ? pastRes.data.meetings : []}
          failed={!upcomingRes?.ok || !pastRes?.ok}
          planHref={p.canManage ? `/crm/calendar/new?personId=${p.person.id}` : null}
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
          newHref={p.canManage ? `/crm/tasks/new?personId=${p.person.id}` : null}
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
            <p key="failed" role="alert" className="text-sm text-danger">
              {t("crmEmail.page.loadFailed")}
            </p>
          ) : null}
        </Panel>
      ) : null}
      {tab === "activity" ? (
        <div key="activity" className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Panel
            id="sales"
            title={t("crm.person.salesSteps")}
            description={t("crm.person.salesStepsDescription")}
          >
            {p.leadEvents.length === 0 ? (
              <p key="empty" className="text-sm text-ink-3">
                {t("crm.history.empty")}
              </p>
            ) : (
              <ol key="list" className="space-y-4">
                {p.leadEvents.map((e) => (
                  <li key={e.id} className="border-l-2 border-line pl-4">
                    <p className="break-words text-sm text-ink">{eventSentence(e, t)}</p>
                    <p className="mt-0.5 text-xs text-ink-3">
                      <time dateTime={e.createdAt}>{DATE.format(new Date(e.createdAt))}</time>
                    </p>
                  </li>
                ))}
              </ol>
            )}
          </Panel>
          <Panel
            id="crm-history"
            title={t("crm.person.crmHistory")}
            description={t("crm.person.crmHistoryDescription")}
          >
            <CompanyHistory items={p.activities} companyId={null} t={t} date={DATE} />
          </Panel>
        </div>
      ) : null}
    </div>
  );
}
