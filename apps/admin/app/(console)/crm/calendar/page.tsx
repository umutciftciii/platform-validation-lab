import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import {
  ADMIN_CRM_MEETINGS_API,
  CrmMeetingListResponseSchema,
  type CrmMeetingStatus,
} from "@dream/contracts";
import { FIELD, PageHeader } from "../../../../components/catalog/parts";
import {
  CalendarGrid,
  MeetingList,
  type CalendarFormats,
} from "../../../../components/crm/calendar-view";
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

function one(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * CRM R1 (DP-351, ADR-032 D16): the CRM calendar — month, week and day views of the planned,
 * held and cancelled meetings of the sites the user reads, filtered by status and responsible
 * staff member; the upcoming meetings beside it; overlaps marked. Staff who may plan start a
 * meeting from here (a day's "+" or "Plan meeting"); the shown range downloads as an .ics file.
 * Times are Amsterdam time (the admin's zone).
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
  const range = viewRange(view, day);
  const statusParam =
    status === "all" ? "" : status === "active" ? ACTIVE_STATUSES.join(",") : status;
  const listQuery = new URLSearchParams({
    from: range.from.toISOString(),
    to: range.to.toISOString(),
    ...(statusParam ? { status: statusParam } : {}),
    ...(owner ? { ownerUserId: owner } : {}),
  }).toString();
  const [res, upcomingRes] = await Promise.all([
    serverRead(`${ADMIN_CRM_MEETINGS_API}?${listQuery}`, CrmMeetingListResponseSchema),
    serverRead(
      `${ADMIN_CRM_MEETINGS_API}?${new URLSearchParams({ upcoming: "1", ...(owner ? { ownerUserId: owner } : {}) }).toString()}`,
      CrmMeetingListResponseSchema,
    ),
  ]);

  const header = (actions?: ReactNode) => (
    <PageHeader
      icon="calendar"
      title={t("crmMeetings.calendar.title")}
      description={t("crmMeetings.calendar.description")}
      actions={actions}
    />
  );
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
      </div>
    );
  }
  const { meetings, truncated, sites } = res.data;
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
      {meetings.length === 0 ? (
        <p className="text-sm text-ink-3">{t("crmMeetings.calendar.empty")}</p>
      ) : null}
    </div>
  );
}
