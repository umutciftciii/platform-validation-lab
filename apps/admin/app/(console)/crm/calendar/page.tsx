import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import {
  ADMIN_CRM_CALENDAR_SYNC_API,
  ADMIN_CRM_MEETINGS_API,
  ADMIN_CRM_TASKS_API,
  CRM_TASK_STATUSES,
  CrmCalendarOverviewResponseSchema,
  CrmMeetingListResponseSchema,
  CrmTaskListResponseSchema,
  type CrmMeetingStatus,
} from "@dream/contracts";
import { FIELD, PageHeader } from "../../../../components/catalog/parts";
import {
  CalendarGrid,
  MeetingList,
  type CalendarFormats,
} from "../../../../components/crm/calendar-view";
import { ConnectCalendar, ConnectionList } from "../../../../components/crm/calendar-connections";
import { IcsButton } from "../../../../components/crm/meeting-actions";
import { Icon } from "../../../../components/icons";
import { buttonStyles, cx, EmptyState, ErrorState, Panel } from "../../../../components/ui";
import {
  CALENDAR_VIEWS,
  dayKey,
  overlappingIds,
  readDay,
  readView,
  stepDay,
  viewRange,
  type CalendarView,
  type DayKey,
} from "../../../../lib/crm-calendar";
import { ADMIN_TIME_ZONE } from "../../../../lib/i18n/config";
import { dateTimeFormat } from "../../../../lib/i18n/format";
import { getAdminLocale, getTranslator } from "../../../../lib/i18n/server";
import { serverRead } from "../../../../lib/server-api";
import { requireStaffSession } from "../../../../lib/server-session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return { title: t("crmMeetings.calendar.title") };
}

const STATUS_FILTERS = ["active", "all", "PLANNED", "COMPLETED", "CANCELLED"] as const;
type StatusFilter = (typeof STATUS_FILTERS)[number];
/** The default filter: what is planned and what took place (cancelled meetings hidden). */
const ACTIVE_STATUSES: readonly CrmMeetingStatus[] = ["PLANNED", "COMPLETED"];
/** CRM R4: what the calendar shows — meetings and tasks (default), or one of them. */
const SHOW = ["all", "meetings", "tasks"] as const;
type Show = (typeof SHOW)[number];

function one(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * CRM R1 (DP-351, ADR-032 D16): the CRM calendar — month, week and day views of the planned,
 * held and cancelled meetings of the sites the user reads, filtered by status and responsible
 * staff member; the upcoming meetings beside it; overlaps marked. Staff who may plan start a
 * meeting from here (a day's "+" or "Plan meeting"); the shown range downloads as an .ics file.
 * Times are Amsterdam time (the admin's zone).
 *
 * CRM R4 (DP-354, ADR-032 D19): tasks appear on their due day beside the meetings, told apart by
 * shape, icon and label (open and done; cancelled ones only with "All, with cancelled"); a task
 * links to its page and from there to its company and person. Tasks are never written to
 * external calendars (CRM R2 stays meetings only) nor into the .ics export.
 *
 * CRM R2 (ADR-032 D17): with the calendar integration on, the "External calendars" panel below
 * connects one's own Google / Microsoft calendar, chooses the target calendar and shows each
 * connection's state, last successful sync and last error. The calendar above never depends on it.
 */
export default async function CalendarPage({ searchParams }: PageProps<"/crm/calendar">) {
  const session = await requireStaffSession();
  const t = await getTranslator();
  const locale = await getAdminLocale();
  const query = await searchParams;
  const view: CalendarView = readView(one(query["view"]));
  const day: DayKey = readDay(one(query["date"]));
  const rawStatus = one(query["status"]);
  const status: StatusFilter = (STATUS_FILTERS as readonly string[]).includes(rawStatus ?? "")
    ? (rawStatus as StatusFilter)
    : "active";
  const rawOwner = one(query["owner"]) ?? "";
  const owner =
    rawOwner === "me" ? session.user.id : /^[0-9a-f-]{36}$/i.test(rawOwner) ? rawOwner : "";
  const rawShow = one(query["show"]);
  const show: Show = (SHOW as readonly string[]).includes(rawShow ?? "")
    ? (rawShow as Show)
    : "all";
  const range = viewRange(view, day);
  const statusParam =
    status === "all" ? "" : status === "active" ? ACTIVE_STATUSES.join(",") : status;
  const listQuery = new URLSearchParams({
    from: range.from.toISOString(),
    to: range.to.toISOString(),
    ...(statusParam ? { status: statusParam } : {}),
    ...(owner ? { ownerUserId: owner } : {}),
  }).toString();
  const taskStatus =
    status === "all"
      ? ""
      : status === "CANCELLED"
        ? "CANCELLED"
        : CRM_TASK_STATUSES.filter((x) => x !== "CANCELLED").join(",");
  const taskQuery = new URLSearchParams({
    from: range.from.toISOString(),
    to: range.to.toISOString(),
    ...(taskStatus ? { status: taskStatus } : {}),
    ...(owner ? { ownerUserId: owner } : {}),
  }).toString();
  const [res, upcomingRes, syncRes, tasksRes] = await Promise.all([
    serverRead(`${ADMIN_CRM_MEETINGS_API}?${listQuery}`, CrmMeetingListResponseSchema),
    serverRead(
      `${ADMIN_CRM_MEETINGS_API}?${new URLSearchParams({ upcoming: "1", ...(owner ? { ownerUserId: owner } : {}) }).toString()}`,
      CrmMeetingListResponseSchema,
    ),
    // Only while the owner keeps the integration on (the API answers 404 otherwise) and for
    // staff who connect or manage calendars (403 otherwise: the panel is not shown).
    session.features?.calendarSync === true
      ? serverRead(ADMIN_CRM_CALENDAR_SYNC_API, CrmCalendarOverviewResponseSchema)
      : Promise.resolve(null),
    // CRM R4: tasks due in the range (not while only meetings are shown, nor for held-only).
    show !== "meetings" && status !== "COMPLETED" && status !== "PLANNED"
      ? serverRead(`${ADMIN_CRM_TASKS_API}?${taskQuery}`, CrmTaskListResponseSchema)
      : Promise.resolve(null),
  ]);

  const header = (actions?: ReactNode) => (
    <PageHeader
      icon="calendar"
      title={t("crmMeetings.calendar.title")}
      description={t("crmMeetings.calendar.description")}
      actions={actions}
    />
  );
  // CRM R2: the external calendars panel; shown also to staff who manage the site's connections
  // without reading the CRM (calendar_admin:manage, e.g. a site admin: the meetings answer 403).
  const external =
    syncRes && (syncRes.ok || (syncRes.status !== 403 && syncRes.status !== 404)) ? (
      <Panel
        key="external"
        id="external"
        title={t("crmCalendarSync.panel.title")}
        description={t("crmCalendarSync.panel.description")}
      >
        {syncRes.ok ? (
          <div key="ok" className="space-y-4">
            <p className="rounded-xl border border-line bg-surface-2/60 px-4 py-3 text-sm text-ink-2">
              {t(`crmCalendarSync.transport.${syncRes.data.transport}`)}{" "}
              {syncRes.data.transport !== "off"
                ? syncRes.data.syncIntervalSeconds > 0
                  ? t("crmCalendarSync.transport.interval", {
                      minutes: String(
                        Math.max(1, Math.round(syncRes.data.syncIntervalSeconds / 60)),
                      ),
                    })
                  : t("crmCalendarSync.transport.noWorker")
                : null}
            </p>
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
              {syncRes.data.sites.some((s) => s.canConnect) ? (
                <section key="connect" aria-label={t("crmCalendarSync.connect.title")}>
                  <h3 className="mb-3 text-sm font-semibold text-ink">
                    {t("crmCalendarSync.connect.title")}
                  </h3>
                  <ConnectCalendar overview={syncRes.data} />
                </section>
              ) : null}
              <section aria-label={t("crmCalendarSync.connections.title")}>
                <h3 className="mb-3 text-sm font-semibold text-ink">
                  {t("crmCalendarSync.connections.title")}
                </h3>
                <ConnectionList
                  connections={syncRes.data.connections}
                  invitesAllowed={syncRes.data.invitesAllowed}
                />
              </section>
            </div>
          </div>
        ) : (
          <p key="failed" role="alert" className="text-sm text-danger">
            {t("crmCalendarSync.panel.loadFailed")}
          </p>
        )}
      </Panel>
    ) : null;
  if (!res.ok) {
    return (
      <div className="space-y-8">
        {header()}
        <div className="rounded-2xl border border-dashed border-line-strong bg-surface">
          {res.status === 403 ? (
            <EmptyState icon="shield" title={t("crm.common.noAccess")}>
              {t("crmMeetings.calendar.noAccessText")}
            </EmptyState>
          ) : (
            <ErrorState title={t("crmMeetings.calendar.loadError")}>
              {t("crm.common.tryAgainLater")}
            </ErrorState>
          )}
        </div>
        {external}
      </div>
    );
  }
  const { truncated, sites } = res.data;
  const meetings = show === "tasks" ? [] : res.data.meetings;
  const tasks = tasksRes?.ok ? tasksRes.data.tasks : [];
  const canPlan = sites.some((s) => s.canManage);
  const owners = [...new Map(sites.flatMap((s) => s.owners).map((o) => [o.id, o])).values()].sort(
    (a, b) => a.displayName.localeCompare(b.displayName),
  );
  const conflicts = overlappingIds(meetings);
  const now = new Date().getTime();

  const f: CalendarFormats = {
    time: dateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", timeZone: ADMIN_TIME_ZONE }),
    weekday: dateTimeFormat(locale, { weekday: "short", timeZone: ADMIN_TIME_ZONE }),
    dayNumber: dateTimeFormat(locale, { day: "numeric", timeZone: ADMIN_TIME_ZONE }),
    longDay: dateTimeFormat(locale, {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
      timeZone: ADMIN_TIME_ZONE,
    }),
    dateTime: dateTimeFormat(locale, {
      weekday: "short",
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: ADMIN_TIME_ZONE,
    }),
  };
  const monthTitle = dateTimeFormat(locale, {
    month: "long",
    year: "numeric",
    timeZone: ADMIN_TIME_ZONE,
  });
  const shortDay = dateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    timeZone: ADMIN_TIME_ZONE,
  });
  const noon = (d: DayKey) => new Date(`${d}T12:00:00Z`);
  const heading =
    view === "month"
      ? monthTitle.format(noon(day))
      : view === "week"
        ? `${shortDay.format(noon(range.first))} – ${f.longDay.format(noon(range.last))}`
        : f.longDay.format(noon(day));

  const keep = (over: Record<string, string>) => {
    const p = new URLSearchParams({
      view,
      date: day,
      ...(status !== "active" ? { status } : {}),
      ...(rawOwner ? { owner: rawOwner } : {}),
      ...(show !== "all" ? { show } : {}),
      ...over,
    });
    return `/crm/calendar?${p.toString()}`;
  };
  const planHref = canPlan ? (d: DayKey) => `/crm/calendar/new?date=${d}` : null;

  return (
    <div className="space-y-6">
      {header(
        canPlan ? (
          <Link key="plan" href="/crm/calendar/new" className={buttonStyles.primary}>
            <Icon name="plus" size={16} />
            <span>{t("crmMeetings.calendar.plan")}</span>
          </Link>
        ) : undefined,
      )}

      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href={keep({ date: stepDay(view, day, -1) })}
            className={buttonStyles.secondary}
            aria-label={t("crmMeetings.calendar.previous")}
          >
            <span aria-hidden="true">‹</span>
          </Link>
          <Link href={keep({ date: readDay(undefined) })} className={buttonStyles.secondary}>
            {t("crmMeetings.calendar.today")}
          </Link>
          <Link
            href={keep({ date: stepDay(view, day, 1) })}
            className={buttonStyles.secondary}
            aria-label={t("crmMeetings.calendar.next")}
          >
            <span aria-hidden="true">›</span>
          </Link>
          <h2 className="ml-1 text-lg font-semibold text-ink first-letter:uppercase">{heading}</h2>
        </div>
        <div
          role="group"
          aria-label={t("crmMeetings.calendar.viewLabel")}
          className="inline-flex gap-1 self-start rounded-xl bg-surface-2 p-1"
        >
          {CALENDAR_VIEWS.map((v) => (
            <Link
              key={v}
              href={keep({ view: v })}
              aria-current={v === view ? "page" : undefined}
              className={cx(
                "inline-flex h-9 items-center rounded-lg px-3 text-sm font-medium transition-colors",
                v === view
                  ? "bg-surface text-ink shadow-sm ring-1 ring-line-strong"
                  : "text-ink-2 hover:text-ink",
              )}
            >
              {t(`crmMeetings.calendar.views.${v}`)}
            </Link>
          ))}
        </div>
      </div>

      <form
        method="get"
        action="/crm/calendar"
        aria-label={t("crmMeetings.calendar.filterLabel")}
        className="flex flex-wrap items-end gap-3"
      >
        <input type="hidden" name="view" value={view} />
        <input type="hidden" name="date" value={day} />
        <label className="block text-sm">
          <span className="mb-1.5 block font-medium text-ink">{t("crmTasks.calendar.show")}</span>
          <select name="show" defaultValue={show} className={cx(FIELD, "w-56")}>
            <option value="all">{t("crmTasks.calendar.showAll")}</option>
            <option value="meetings">{t("crmTasks.calendar.showMeetings")}</option>
            <option value="tasks">{t("crmTasks.calendar.showTasks")}</option>
          </select>
        </label>
        <label className="block text-sm">
          <span className="mb-1.5 block font-medium text-ink">
            {t("crmMeetings.calendar.status")}
          </span>
          <select name="status" defaultValue={status} className={cx(FIELD, "w-52")}>
            {STATUS_FILTERS.map((s) => (
              <option key={s} value={s}>
                {s === "active" || s === "all"
                  ? t(`crmMeetings.calendar.statusFilter.${s}`)
                  : t(`crmMeetings.status.${s}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-sm">
          <span className="mb-1.5 block font-medium text-ink">
            {t("crmMeetings.calendar.owner")}
          </span>
          <select name="owner" defaultValue={rawOwner} className={cx(FIELD, "w-60")}>
            <option value="">{t("crmMeetings.calendar.anyOwner")}</option>
            <option value="me">{t("crmMeetings.calendar.mine")}</option>
            {owners.map((o) => (
              <option key={o.id} value={o.id}>
                {o.displayName}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className={buttonStyles.secondary}>
          {t("crmMeetings.calendar.apply")}
        </button>
        <IcsButton
          meetings={meetings}
          filename={`crm-calendar-${range.first}-${range.last}.ics`}
          label={t("crmMeetings.calendar.exportIcs")}
        />
      </form>

      {truncated ? (
        <p role="status" className="text-sm text-amber-ink">
          {t("crmMeetings.calendar.truncated")}
        </p>
      ) : null}
      {tasksRes?.ok && tasksRes.data.truncated ? (
        <p key="tasks-truncated" role="status" className="text-sm text-amber-ink">
          {t("crmTasks.calendar.tasksTruncated")}
        </p>
      ) : null}
      {tasksRes && !tasksRes.ok && tasksRes.status !== 403 && tasksRes.status !== 404 ? (
        <p key="tasks-failed" role="alert" className="text-sm text-danger">
          {t("crmTasks.calendar.tasksFailed")}
        </p>
      ) : null}
      <p
        aria-label={t("crmTasks.calendar.legend")}
        className="flex flex-wrap items-center gap-4 text-xs text-ink-3"
      >
        <span className="inline-flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="inline-block h-3 w-5 rounded bg-petrol-soft ring-1 ring-inset ring-petrol/25"
          />
          <span>{t("crmTasks.calendar.legendMeeting")}</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="inline-block h-3 w-5 rounded border border-dashed border-line-strong bg-surface"
          />
          <span>{t("crmTasks.calendar.legendTask")}</span>
        </span>
      </p>
      {conflicts.size ? (
        <p role="status" className="inline-flex items-center gap-2 text-sm text-amber-ink">
          <Icon name="alert" size={15} />
          {t("crmMeetings.calendar.conflicts", { n: conflicts.size })}
        </p>
      ) : null}

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <CalendarGrid
          view={view}
          days={range.days}
          focus={day}
          meetings={meetings}
          tasks={tasks}
          conflicts={conflicts}
          f={f}
          t={t}
          planHref={planHref}
          today={dayKey(new Date(now))}
        />
        <Panel title={t("crmMeetings.calendar.upcoming")}>
          {upcomingRes.ok ? (
            <MeetingList
              key="upcoming"
              meetings={upcomingRes.data.meetings}
              f={f}
              t={t}
              empty={t("crmMeetings.calendar.upcomingEmpty")}
              now={now}
            />
          ) : (
            <p key="failed" role="alert" className="text-sm text-danger">
              {t("crmMeetings.calendar.loadError")}
            </p>
          )}
        </Panel>
      </div>
      {meetings.length === 0 && tasks.length === 0 ? (
        <p className="text-sm text-ink-3">{t("crmMeetings.calendar.empty")}</p>
      ) : null}
      {external ? <div key="external">{external}</div> : null}
    </div>
  );
}
