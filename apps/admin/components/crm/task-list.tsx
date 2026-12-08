/**
 * CRM R4 (DP-354, ADR-032 D19): tasks as a list — the Tasks screen, a profile's "Tasks" tab and
 * the agenda of the overview. Server component: every row links to the task, and its company and
 * person to their profiles. Overdue tasks are marked in words and colour, not by colour alone.
 */
import Link from "next/link";
import type { CrmTask } from "@dream/contracts";
import type { Translate } from "../../lib/i18n/types";
import { Icon } from "../icons";
import { cx, StatusPill, type PillTone } from "../ui";

export const TASK_TONE: Record<CrmTask["status"], PillTone> = {
  TODO: "neutral",
  IN_PROGRESS: "petrol",
  DONE: "success",
  CANCELLED: "neutral",
};

export const PRIORITY_TONE: Record<CrmTask["priority"], PillTone> = {
  LOW: "neutral",
  NORMAL: "neutral",
  HIGH: "danger",
};

/** "Company · Person" of a task, each a link to its profile. */
export function TaskAbout({ task, t }: { task: CrmTask; t: Translate }) {
  if (!task.company && !task.person) return null;
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-ink-3">
      {task.company ? (
        <Link
          key="company"
          href={`/crm/companies/${task.company.id}`}
          className="truncate text-petrol-strong underline-offset-2 hover:underline"
        >
          {task.company.name}
        </Link>
      ) : null}
      {task.company && task.person ? (
        <span key="dot" aria-hidden="true">
          ·
        </span>
      ) : null}
      {task.person ? (
        <Link
          key="person"
          href={`/crm/people/${task.person.id}`}
          className="truncate text-petrol-strong underline-offset-2 hover:underline"
        >
          {task.person.displayName ?? t("crm.timeline.unnamedPerson")}
        </Link>
      ) : null}
    </span>
  );
}

export function TaskList({
  tasks,
  t,
  date,
  empty,
  showOwner = true,
  showAbout = true,
  compact = false,
}: {
  tasks: readonly CrmTask[];
  t: Translate;
  date: Intl.DateTimeFormat;
  empty: string;
  showOwner?: boolean;
  showAbout?: boolean;
  /** UX-SCALE-2 (DP-505): a dashboard card — the title on at most two lines (the full title on
   * hover and on the task), no "overdue" pill (the red due line says it). */
  compact?: boolean;
}) {
  if (tasks.length === 0) {
    return (
      <p key="empty" className="text-sm text-ink-3">
        {empty}
      </p>
    );
  }
  return (
    <ul className="divide-y divide-line">
      {tasks.map((task) => {
        const closed = task.status === "DONE" || task.status === "CANCELLED";
        const when =
          task.status === "DONE" && task.completedAt
            ? t("crmTasks.list.completedOn", { date: date.format(new Date(task.completedAt)) })
            : task.status === "CANCELLED" && task.cancelledAt
              ? t("crmTasks.list.cancelledOn", { date: date.format(new Date(task.cancelledAt)) })
              : task.overdue
                ? t("crmTasks.list.overdueSince", { date: date.format(new Date(task.dueAt)) })
                : t("crmTasks.list.due", { date: date.format(new Date(task.dueAt)) });
        return (
          <li key={task.id} className="py-3 first:pt-0 last:pb-0">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 space-y-0.5">
                <Link
                  href={`/crm/tasks/${task.id}`}
                  className={cx(
                    "inline-flex items-center gap-1.5 font-medium text-ink underline-offset-2 hover:underline",
                    compact && "items-start",
                    task.status === "CANCELLED" && "line-through text-ink-3",
                  )}
                  title={compact ? task.title : undefined}
                >
                  <Icon
                    name={closed ? "check" : "list"}
                    size={14}
                    className={compact ? "mt-1 shrink-0" : undefined}
                  />
                  <span className={compact ? "line-clamp-2" : undefined}>{task.title}</span>
                </Link>
                <p
                  className={cx(
                    "text-sm tabular-nums",
                    task.overdue ? "font-medium text-danger" : "text-ink-2",
                  )}
                >
                  {task.overdue ? (
                    <Icon key="alert" name="alert" size={13} className="mr-1 inline" />
                  ) : null}
                  <span>{when}</span>
                </p>
                {showAbout ? <TaskAbout task={task} t={t} /> : null}
                {showOwner ? (
                  <p className="text-xs text-ink-3">
                    {t("crmMeetings.detail.ownerShort", { name: task.owner.displayName })}
                  </p>
                ) : null}
              </div>
              <span className="flex flex-wrap gap-1.5">
                {task.priority === "HIGH" ? (
                  <StatusPill key="priority" tone={PRIORITY_TONE.HIGH}>
                    {t("crmTasks.priorityLabel", { priority: t("crmTasks.priority.HIGH") })}
                  </StatusPill>
                ) : null}
                {task.overdue && !compact ? (
                  <StatusPill key="overdue" tone="amber">
                    {t("crmTasks.detail.overdue")}
                  </StatusPill>
                ) : null}
                <StatusPill tone={TASK_TONE[task.status]}>
                  {t(`crmTasks.status.${task.status}`)}
                </StatusPill>
              </span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
