/**
 * CRM R1 (DP-351, ADR-032 D16): the CRM calendar's month, week and day views and the meeting list
 * used beside it and on company and person profiles. Server components: every move (previous,
 * next, another view, a day) is a link with its own address; days link to planning a meeting on
 * that day for staff who may plan.
 */
import Link from "next/link";
import type { CrmMeeting, CrmTask } from "@dream/contracts";
import { dayKey, meetingDays, type CalendarView, type DayKey } from "../../lib/crm-calendar";
import type { Translate } from "../../lib/i18n/types";
import { Icon } from "../icons";
import { cx, StatusPill, type PillTone } from "../ui";

export const MEETING_TONE: Record<CrmMeeting["status"], PillTone> = {
  PLANNED: "petrol",
  COMPLETED: "success",
  CANCELLED: "neutral",
};

export interface CalendarFormats {
  time: Intl.DateTimeFormat;
  weekday: Intl.DateTimeFormat;
  dayNumber: Intl.DateTimeFormat;
  longDay: Intl.DateTimeFormat;
  dateTime: Intl.DateTimeFormat;
}

/** Noon of a day: formatting it in the admin's zone always shows that day. */
const noon = (day: DayKey) => new Date(`${day}T12:00:00Z`);

function timeRange(m: CrmMeeting, f: CalendarFormats): string {
  return `${f.time.format(new Date(m.startsAt))}–${f.time.format(new Date(m.endsAt))}`;
}

function withWhom(m: CrmMeeting, t: Translate): string {
  const names = m.people.map((p) => p.displayName ?? t("crm.timeline.unnamedPerson"));
  return [m.company?.name, ...names].filter(Boolean).join(", ");
}

function Chip({
  m,
  f,
  conflict,
  t,
}: {
  m: CrmMeeting;
  f: CalendarFormats;
  conflict: boolean;
  t: Translate;
}) {
  return (
    <Link
      href={`/crm/calendar/${m.id}`}
      title={`${timeRange(m, f)} · ${m.title}${withWhom(m, t) ? ` · ${withWhom(m, t)}` : ""}`}
      className={cx(
        "block min-w-0 truncate whitespace-nowrap rounded-md px-1.5 py-0.5 text-xs leading-snug ring-1 ring-inset transition-colors",
        m.status === "PLANNED" &&
          "bg-petrol-soft text-petrol-strong ring-petrol/25 hover:bg-petrol/15",
        m.status === "COMPLETED" && "bg-success/10 text-ink-2 ring-success/25 hover:bg-success/15",
        m.status === "CANCELLED" &&
          "bg-surface-2 text-ink-3 line-through ring-line hover:bg-surface",
        conflict && "ring-2 ring-amber",
      )}
    >
      <span className="tabular-nums font-medium">{f.time.format(new Date(m.startsAt))}</span>{" "}
      <span>{m.title}</span>
      {conflict ? <span className="sr-only"> · {t("crmMeetings.calendar.conflict")}</span> : null}
    </Link>
  );
}

/**
 * CRM R4 (ADR-032 D19): a task on its due day — told apart from meetings by its shape (dashed
 * outline, list icon), its label ("Task") and its time ("due …"); overdue tasks in the warning
 * colour with the word, done tasks crossed out.
 */
function TaskChip({
  task,
  f,
  t,
  wide = false,
}: {
  task: CrmTask;
  f: CalendarFormats;
  t: Translate;
  wide?: boolean;
}) {
  const done = task.status === "DONE";
  const time = f.time.format(new Date(task.dueAt));
  return (
    <Link
      href={`/crm/tasks/${task.id}`}
      title={`${t("crmTasks.calendar.taskDue", { time })} · ${task.title}`}
      className={cx(
        "flex min-w-0 gap-1 rounded-md border border-dashed bg-surface px-1.5 py-0.5 text-xs leading-snug transition-colors hover:bg-surface-2",
        wide ? "flex-wrap items-start px-2.5 py-2 text-sm" : "items-center",
        task.overdue ? "border-amber text-amber-ink" : "border-line-strong text-ink-2",
        done && "text-ink-3 line-through",
      )}
    >
      <Icon name={done ? "check" : "list"} size={wide ? 14 : 12} className="shrink-0" />
      <span className="sr-only">{t("crmTasks.calendar.task")}: </span>
      <span className="shrink-0 tabular-nums font-medium">{time}</span>
      <span className={wide ? "min-w-0 basis-full break-words font-medium text-ink" : "truncate"}>
        {task.title}
      </span>
      {task.overdue ? (
        <span key="overdue" className="sr-only">
          {" "}
          · {t("crmTasks.detail.overdue")}
        </span>
      ) : null}
    </Link>
  );
}

export function CalendarGrid({
  view,
  days,
  focus,
  meetings,
  tasks = [],
  conflicts,
  f,
  t,
  planHref,
  today,
}: {
  view: CalendarView;
  days: readonly DayKey[];
  /** The day the view is about (its month is the month of a month view). */
  focus: DayKey;
  meetings: readonly CrmMeeting[];
  /** CRM R4: tasks due in the range, shown on their due day. */
  tasks?: readonly CrmTask[];
  conflicts: ReadonlySet<string>;
  f: CalendarFormats;
  t: Translate;
  /** Planning on a day (null: the caller may not plan). */
  planHref: ((day: DayKey) => string) | null;
  /** Today (of the admin's zone), marked in the grid. */
  today: DayKey;
}) {
  const byDay = new Map<DayKey, CrmMeeting[]>();
  for (const m of meetings) {
    for (const d of meetingDays(m, days)) byDay.set(d, [...(byDay.get(d) ?? []), m]);
  }
  const tasksByDay = new Map<DayKey, CrmTask[]>();
  for (const task of tasks) {
    const d = dayKey(new Date(task.dueAt));
    tasksByDay.set(d, [...(tasksByDay.get(d) ?? []), task]);
  }
  const header = days.slice(0, 7);

  if (view === "month") {
    const month = focus.slice(0, 7);
    return (
      <div className="overflow-hidden rounded-2xl border border-line bg-surface">
        <div className="grid grid-cols-7 border-b border-line bg-surface-2 text-xs font-medium text-ink-3">
          {header.map((d) => (
            <div key={d} className="px-2 py-2 text-center">
              {f.weekday.format(noon(d))}
            </div>
          ))}
        </div>
        <ol className="grid grid-cols-7">
          {days.map((d) => {
            const list = byDay.get(d) ?? [];
            const dayTasks = tasksByDay.get(d) ?? [];
            const shownTasks = dayTasks.slice(0, Math.max(0, 3 - Math.min(list.length, 3)) || 1);
            const hidden = Math.max(0, list.length - 3) + (dayTasks.length - shownTasks.length);
            const outside = d.slice(0, 7) !== month;
            return (
              <li
                key={d}
                aria-label={f.longDay.format(noon(d))}
                className={cx(
                  "min-w-0 min-h-24 border-b border-r border-line p-1.5 sm:min-h-28 [&:nth-child(7n)]:border-r-0",
                  outside && "bg-surface-2/60",
                )}
              >
                <div className="mb-1 flex items-center justify-between gap-1">
                  <Link
                    href={`/crm/calendar?view=day&date=${d}`}
                    className={cx(
                      "inline-flex size-7 items-center justify-center rounded-full text-xs tabular-nums",
                      d === today
                        ? "bg-petrol font-semibold text-petrol-ink"
                        : outside
                          ? "text-ink-3"
                          : "text-ink-2 hover:bg-surface-2",
                    )}
                  >
                    {f.dayNumber.format(noon(d))}
                  </Link>
                  {planHref ? (
                    <Link
                      href={planHref(d)}
                      aria-label={t("crmMeetings.calendar.planOn", {
                        day: f.longDay.format(noon(d)),
                      })}
                      className="inline-flex size-6 items-center justify-center rounded-md text-ink-3 opacity-60 hover:bg-surface-2 hover:text-ink hover:opacity-100"
                    >
                      <Icon name="plus" size={13} />
                    </Link>
                  ) : null}
                </div>
                <ul className="space-y-1">
                  {list.slice(0, 3).map((m) => (
                    <li key={m.id}>
                      <Chip m={m} f={f} conflict={conflicts.has(m.id)} t={t} />
                    </li>
                  ))}
                  {shownTasks.map((task) => (
                    <li key={`task-${task.id}`}>
                      <TaskChip task={task} f={f} t={t} />
                    </li>
                  ))}
                  {hidden > 0 ? (
                    <li key="more">
                      <Link
                        href={`/crm/calendar?view=day&date=${d}`}
                        className="block px-1.5 text-xs text-ink-3 hover:text-ink"
                      >
                        {t("crmMeetings.calendar.more", { n: hidden })}
                      </Link>
                    </li>
                  ) : null}
                </ul>
              </li>
            );
          })}
        </ol>
      </div>
    );
  }

  // Week and day: one column per day, meetings in time order with their times.
  return (
    <div className="overflow-x-auto rounded-2xl border border-line bg-surface">
      <ol
        className={cx(
          "grid min-w-[42rem]",
          view === "week" ? "grid-cols-7" : "grid-cols-1 min-w-0",
        )}
      >
        {days.map((d) => {
          const list = (byDay.get(d) ?? []).sort(
            (a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt),
          );
          const dayTasks = (tasksByDay.get(d) ?? []).sort(
            (a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt),
          );
          return (
            <li
              key={d}
              aria-label={f.longDay.format(noon(d))}
              className="min-h-64 border-r border-line last:border-r-0"
            >
              <div
                className={cx(
                  "flex items-center justify-between gap-2 border-b border-line px-3 py-2",
                  d === today ? "bg-petrol-soft" : "bg-surface-2",
                )}
              >
                <Link
                  href={`/crm/calendar?view=day&date=${d}`}
                  className="text-sm font-medium text-ink hover:underline"
                >
                  {view === "day"
                    ? f.longDay.format(noon(d))
                    : `${f.weekday.format(noon(d))} ${f.dayNumber.format(noon(d))}`}
                </Link>
                {planHref ? (
                  <Link
                    href={planHref(d)}
                    aria-label={t("crmMeetings.calendar.planOn", {
                      day: f.longDay.format(noon(d)),
                    })}
                    className="inline-flex size-7 items-center justify-center rounded-md text-ink-3 hover:bg-surface hover:text-ink"
                  >
                    <Icon name="plus" size={14} />
                  </Link>
                ) : null}
              </div>
              {list.length ? (
                <ul className="space-y-2 p-2">
                  {list.map((m) => (
                    <li key={m.id}>
                      <Link
                        href={`/crm/calendar/${m.id}`}
                        className={cx(
                          "block rounded-lg px-2.5 py-2 text-sm ring-1 ring-inset transition-colors",
                          m.status === "PLANNED" &&
                            "bg-petrol-soft ring-petrol/25 hover:bg-petrol/15",
                          m.status === "COMPLETED" && "bg-success/10 ring-success/25",
                          m.status === "CANCELLED" && "bg-surface-2 text-ink-3 ring-line",
                          conflicts.has(m.id) && "ring-2 ring-amber",
                        )}
                      >
                        <span className="block tabular-nums text-xs text-ink-3">
                          {timeRange(m, f)}
                        </span>
                        <span
                          className={cx(
                            "block font-medium text-ink",
                            m.status === "CANCELLED" && "line-through text-ink-3",
                          )}
                        >
                          {m.title}
                        </span>
                        {withWhom(m, t) ? (
                          <span className="block truncate text-xs text-ink-2">
                            {withWhom(m, t)}
                          </span>
                        ) : null}
                        {conflicts.has(m.id) ? (
                          <span className="mt-1 inline-flex items-center gap-1 text-xs text-amber-ink">
                            <Icon name="alert" size={12} />
                            {t("crmMeetings.calendar.conflict")}
                          </span>
                        ) : null}
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : view === "day" && dayTasks.length === 0 ? (
                <p key="none" className="p-4 text-sm text-ink-3">
                  {t("crmMeetings.calendar.noMeetingsDay")}
                </p>
              ) : null}
              {dayTasks.length ? (
                <ul key="tasks" className="space-y-2 px-2 pb-2">
                  {dayTasks.map((task) => (
                    <li key={task.id}>
                      <TaskChip task={task} f={f} t={t} wide />
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** Meetings as a list (upcoming beside the calendar, a profile's meetings). */
export function MeetingList({
  meetings,
  f,
  t,
  empty,
  now,
  showWith = true,
  compact = false,
}: {
  meetings: readonly CrmMeeting[];
  f: CalendarFormats;
  t: Translate;
  empty: string;
  /** The page's time (reminders due). */
  now: number;
  showWith?: boolean;
  /** UX-SCALE-2 (DP-505): a dashboard card — the title on at most two lines (full on hover). */
  compact?: boolean;
}) {
  if (meetings.length === 0) {
    return (
      <p key="empty" className="text-sm text-ink-3">
        {empty}
      </p>
    );
  }
  return (
    <ul className="divide-y divide-line">
      {meetings.map((m) => {
        const due =
          m.status === "PLANNED" &&
          m.remindAt !== null &&
          Date.parse(m.remindAt) <= now &&
          Date.parse(m.startsAt) > now;
        return (
          <li key={m.id} className="py-3 first:pt-0 last:pb-0">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <Link
                  href={`/crm/calendar/${m.id}`}
                  className={cx(
                    "font-medium text-ink underline-offset-2 hover:underline",
                    compact && "line-clamp-2",
                    m.status === "CANCELLED" && "line-through text-ink-3",
                  )}
                  title={compact ? m.title : undefined}
                >
                  {m.title}
                </Link>
                <p className="text-sm text-ink-2">
                  <span className="tabular-nums">{f.dateTime.format(new Date(m.startsAt))}</span>
                  {" – "}
                  <span className="tabular-nums">{f.time.format(new Date(m.endsAt))}</span>
                </p>
                {showWith && withWhom(m, t) ? (
                  <p className="truncate text-xs text-ink-3">{withWhom(m, t)}</p>
                ) : null}
                <p className="text-xs text-ink-3">
                  {t("crmMeetings.detail.ownerShort", { name: m.owner.displayName })}
                </p>
              </div>
              <span className="flex flex-wrap gap-1.5">
                {due ? (
                  <StatusPill key="due" tone="amber">
                    {t("crmMeetings.calendar.reminderDue")}
                  </StatusPill>
                ) : null}
                <StatusPill tone={MEETING_TONE[m.status]}>
                  {t(`crmMeetings.status.${m.status}`)}
                </StatusPill>
              </span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
