/**
 * CRM R4 (DP-354, ADR-032 D19): the agenda of the CRM overview — real counts, each a link to the
 * filtered list (today's meetings, the next 7 days, the caller's open tasks, overdue tasks,
 * upcoming reminders, unread notifications), and the first rows of each. No sample data: an
 * empty section says so.
 */
import Link from "next/link";
import type { ReactNode } from "react";
import type { CrmAgendaResponse } from "@dream/contracts";
import type { AdminLocale } from "../../lib/i18n/config";
import { ADMIN_TIME_ZONE } from "../../lib/i18n/config";
import { dateTimeFormat } from "../../lib/i18n/format";
import type { Translate } from "../../lib/i18n/types";
import { Icon, type IconKey } from "../icons";
import { cx, Panel } from "../ui";
import { MeetingList } from "./calendar-view";
import { meetingFormats } from "./profile-meetings";
import { TaskList } from "./task-list";

function Counter({
  href,
  icon,
  label,
  value,
  hint,
  warn = false,
}: {
  href: string;
  icon: IconKey;
  label: string;
  value: number;
  hint?: string;
  warn?: boolean;
}) {
  return (
    <Link
      href={href}
      className="group flex items-center gap-3 rounded-2xl border border-line bg-surface p-3.5 shadow-panel transition-colors hover:border-petrol/40 hover:bg-surface-2"
    >
      <span
        className={cx(
          "inline-flex size-9 shrink-0 items-center justify-center rounded-xl ring-1 ring-inset",
          warn && value > 0
            ? "bg-amber-soft text-amber-ink ring-amber/30"
            : "bg-petrol-soft text-petrol-strong ring-petrol/25",
        )}
      >
        <Icon name={icon} size={17} />
      </span>
      <span className="min-w-0">
        <span className="block text-xl font-semibold tabular-nums text-ink">{value}</span>
        <span className="block text-sm text-ink-3 group-hover:text-ink-2">{label}</span>
        {hint ? <span className="block text-xs text-ink-3">{hint}</span> : null}
      </span>
    </Link>
  );
}

function More({ href, t }: { href: string; t: Translate }): ReactNode {
  return (
    <Link href={href} className="text-sm font-medium text-petrol-strong hover:underline">
      {t("crmTasks.agenda.showAll")}
    </Link>
  );
}

export function Agenda({
  data,
  locale,
  t,
  now,
}: {
  data: CrmAgendaResponse;
  locale: AdminLocale;
  t: Translate;
  /** The page's time (reminders due in the meeting lists). */
  now: number;
}) {
  const f = meetingFormats(locale);
  const date = dateTimeFormat(locale, {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: ADMIN_TIME_ZONE,
  });
  const { counts } = data;
  const links = {
    today: `/crm/calendar?view=day&date=${data.today}`,
    upcoming: `/crm/calendar?view=week&date=${data.today}`,
    mine: "/crm/tasks",
    overdue: "/crm/tasks?view=overdue",
    notifications: "/notifications?state=unread",
  };
  return (
    <section aria-label={t("crmTasks.agenda.label")} className="space-y-6">
      <ul className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6">
        <li key="today">
          <Counter
            href={links.today}
            icon="calendar"
            label={t("crmTasks.agenda.todayMeetings")}
            value={counts.todayMeetings}
          />
        </li>
        <li key="upcoming">
          <Counter
            href={links.upcoming}
            icon="calendar"
            label={t("crmTasks.agenda.upcomingMeetings")}
            hint={t("crmTasks.agenda.upcomingMeetingsHint")}
            value={counts.upcomingMeetings}
          />
        </li>
        <li key="mine">
          <Counter
            href={links.mine}
            icon="list"
            label={t("crmTasks.agenda.myTasks")}
            value={counts.myTasks}
          />
        </li>
        <li key="overdue">
          <Counter
            href={links.overdue}
            icon="alert"
            label={t("crmTasks.agenda.overdueTasks")}
            value={counts.overdueTasks}
            warn
          />
        </li>
        <li key="reminders">
          <Counter
            href={links.notifications}
            icon="bell"
            label={t("crmTasks.agenda.upcomingReminders")}
            hint={t("crmTasks.agenda.upcomingRemindersHint")}
            value={counts.upcomingReminders}
          />
        </li>
        <li key="unread">
          <Counter
            href={links.notifications}
            icon="inbox"
            label={t("crmTasks.agenda.unread")}
            value={counts.unreadNotifications}
          />
        </li>
      </ul>
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-2">
        <Panel
          id="today-meetings"
          title={t("crmTasks.agenda.todayMeetings")}
          action={<More href={links.today} t={t} />}
        >
          <MeetingList
            meetings={data.todayMeetings}
            f={f}
            t={t}
            empty={t("crmTasks.agenda.todayEmpty")}
            now={now}
          />
        </Panel>
        <Panel
          id="upcoming-meetings"
          title={t("crmTasks.agenda.upcomingMeetings")}
          action={<More href={links.upcoming} t={t} />}
        >
          <MeetingList
            meetings={data.upcomingMeetings}
            f={f}
            t={t}
            empty={t("crmTasks.agenda.upcomingEmpty")}
            now={now}
          />
        </Panel>
        <Panel
          id="my-tasks"
          title={t("crmTasks.agenda.myTasks")}
          action={<More href={links.mine} t={t} />}
        >
          <TaskList
            tasks={data.myTasks}
            t={t}
            date={date}
            empty={t("crmTasks.agenda.myTasksEmpty")}
            showOwner={false}
          />
        </Panel>
        <Panel
          id="overdue-tasks"
          title={t("crmTasks.agenda.overdueTasks")}
          action={<More href={links.overdue} t={t} />}
        >
          <TaskList
            tasks={data.overdueTasks}
            t={t}
            date={date}
            empty={t("crmTasks.agenda.overdueEmpty")}
          />
        </Panel>
        <Panel
          id="reminders"
          title={t("crmTasks.agenda.upcomingReminders")}
          action={<More href={links.notifications} t={t} />}
        >
          {data.upcomingReminders.length === 0 ? (
            <p key="empty" className="text-sm text-ink-3">
              {t("crmTasks.agenda.remindersEmpty")}
            </p>
          ) : (
            <ul key="list" className="divide-y divide-line">
              {data.upcomingReminders.map((r) => (
                <li key={`${r.kind}-${r.id}`} className="py-3 first:pt-0 last:pb-0">
                  <Link
                    href={
                      r.kind === "MEETING_REMINDER" ? `/crm/calendar/${r.id}` : `/crm/tasks/${r.id}`
                    }
                    className="inline-flex items-center gap-1.5 font-medium text-ink underline-offset-2 hover:underline"
                  >
                    <Icon name={r.kind === "MEETING_REMINDER" ? "calendar" : "list"} size={14} />
                    <span>{r.title}</span>
                  </Link>
                  <p className="text-sm tabular-nums text-ink-2">
                    {t("crmTasks.agenda.remindAt", { date: date.format(new Date(r.remindAt)) })}
                  </p>
                  <p className="text-xs tabular-nums text-ink-3">
                    {r.kind === "MEETING_REMINDER"
                      ? t("crmTasks.agenda.reminderMeeting", { date: date.format(new Date(r.at)) })
                      : t("crmTasks.agenda.reminderTask", { date: date.format(new Date(r.at)) })}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </section>
  );
}
