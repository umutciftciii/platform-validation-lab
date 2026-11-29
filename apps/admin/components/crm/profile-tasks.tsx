/**
 * CRM R4 (DP-354, ADR-032 D19): the "Tasks" tab of a company's or a person's profile — the open
 * tasks (soonest due first, overdue marked) and the completed and cancelled ones — and the
 * profile's action bar, where creating a task, planning a meeting and sending an e-mail are three
 * separate actions (logging a past activity stays in its own block below the header).
 * A company's tab shows its own tasks and those of its people.
 */
import Link from "next/link";
import type { ReactNode } from "react";
import type { CrmTask } from "@dream/contracts";
import type { AdminLocale } from "../../lib/i18n/config";
import { ADMIN_TIME_ZONE } from "../../lib/i18n/config";
import { dateTimeFormat } from "../../lib/i18n/format";
import type { Translate } from "../../lib/i18n/types";
import { Icon } from "../icons";
import { buttonStyles, Panel } from "../ui";
import { TaskList } from "./task-list";

/** The header action of a profile: create a task (apart from meetings and logged contacts). */
export function NewTaskLink({ href, t }: { href: string; t: Translate }) {
  return (
    <Link href={href} className={buttonStyles.secondary}>
      <Icon name="list" size={16} />
      <span>{t("crmTasks.actions.newTask")}</span>
    </Link>
  );
}

/** The profile's actions as one labelled group (each action its own button). */
export function ProfileActions({ t, children }: { t: Translate; children: ReactNode }) {
  return (
    <span role="group" aria-label={t("crmTasks.actions.label")} className="flex flex-wrap gap-2">
      {children}
    </span>
  );
}

export function ProfileTasks({
  tasks,
  failed,
  newHref,
  listHref,
  locale,
  t,
}: {
  tasks: readonly CrmTask[];
  failed: boolean;
  newHref: string | null;
  listHref: string;
  locale: AdminLocale;
  t: Translate;
}) {
  const date = dateTimeFormat(locale, {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: ADMIN_TIME_ZONE,
  });
  const open = tasks
    .filter((x) => x.status === "TODO" || x.status === "IN_PROGRESS")
    .sort((a, b) => a.dueAt.localeCompare(b.dueAt));
  const closed = tasks.filter((x) => x.status === "DONE" || x.status === "CANCELLED");
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
      <Panel
        title={t("crmTasks.profile.open")}
        action={
          newHref ? (
            <Link href={newHref} className="text-sm font-medium text-petrol-strong hover:underline">
              {t("crmTasks.profile.new")}
            </Link>
          ) : undefined
        }
      >
        {failed ? (
          <p key="failed" role="alert" className="text-sm text-danger">
            {t("crmTasks.list.loadError")}
          </p>
        ) : (
          <TaskList
            key="list"
            tasks={open}
            t={t}
            date={date}
            empty={t("crmTasks.profile.openEmpty")}
          />
        )}
      </Panel>
      <Panel
        title={t("crmTasks.profile.closed")}
        action={
          <Link href={listHref} className="text-sm font-medium text-petrol-strong hover:underline">
            {t("crmTasks.profile.listLink")}
          </Link>
        }
      >
        {failed ? null : (
          <TaskList
            key="list"
            tasks={closed}
            t={t}
            date={date}
            empty={t("crmTasks.profile.closedEmpty")}
          />
        )}
      </Panel>
    </div>
  );
}
