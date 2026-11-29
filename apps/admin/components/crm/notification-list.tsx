"use client";
/**
 * CRM R4 (DP-354, ADR-032 D19): the caller's in-app reminders — upcoming meetings, task reminders
 * and overdue tasks, newest first; unread ones are marked (in words, not by colour alone) and can
 * be marked as read one by one or all at once. Each links to its meeting or task and to the
 * company and person. Nothing is sent outside the admin console.
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { CrmNotification } from "@dream/contracts";
import { markNotificationsRead } from "../../lib/crm-tasks-client";
import { ADMIN_TIME_ZONE } from "../../lib/i18n/config";
import { FormMessage } from "../catalog/parts";
import { useAdminLocale, useT } from "../i18n/locale-provider";
import { Icon } from "../icons";
import { buttonStyles, cx, Spinner, StatusPill } from "../ui";

export function NotificationList({
  notifications,
  unread,
}: {
  notifications: readonly CrmNotification[];
  unread: number;
}) {
  const t = useT();
  const locale = useAdminLocale();
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const date = new Intl.DateTimeFormat(locale === "tr" ? "tr-TR" : "en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: ADMIN_TIME_ZONE,
  });

  async function mark(key: string, ids: string[] | null) {
    setBusy(key);
    setError(null);
    const res = await markNotificationsRead(ids ? { ids } : { all: true });
    setBusy(null);
    if (!res.ok) {
      setError(t("crmTasks.notifications.failed"));
      return;
    }
    router.refresh();
  }

  if (notifications.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-line-strong p-4">
        <p className="text-sm font-medium text-ink">{t("crmTasks.notifications.empty")}</p>
        <p className="mt-1 text-sm text-ink-3">{t("crmTasks.notifications.emptyText")}</p>
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-ink-2" role="status">
          {t("crmTasks.notifications.unread", { count: unread })}
        </p>
        {unread > 0 ? (
          <button
            key="all"
            type="button"
            className={buttonStyles.secondary}
            disabled={busy !== null}
            onClick={() => void mark("all", null)}
          >
            {busy === "all" ? <Spinner key="busy" /> : <Icon key="icon" name="check" size={16} />}
            <span>{t("crmTasks.notifications.markAll")}</span>
          </button>
        ) : null}
      </div>
      {error ? (
        <FormMessage key="error" kind="error">
          <span>{error}</span>
        </FormMessage>
      ) : null}
      <ul className="divide-y divide-line rounded-xl border border-line bg-surface">
        {notifications.map((n) => {
          const isUnread = n.readAt === null;
          const subject = n.meeting
            ? { href: `/crm/calendar/${n.meeting.id}`, title: n.meeting.title }
            : n.task
              ? { href: `/crm/tasks/${n.task.id}`, title: n.task.title }
              : null;
          const when = n.meeting
            ? t("crmTasks.notifications.meetingAt", {
                date: date.format(new Date(n.meeting.startsAt)),
              })
            : n.task
              ? t("crmTasks.notifications.taskDue", { date: date.format(new Date(n.task.dueAt)) })
              : t("crmTasks.notifications.dueAt", { date: date.format(new Date(n.dueAt)) });
          return (
            <li
              key={n.id}
              className={cx(
                "flex flex-wrap items-start justify-between gap-3 px-4 py-3",
                isUnread && "bg-petrol-soft/40",
              )}
            >
              <div className="min-w-0 space-y-0.5">
                <p className="flex flex-wrap items-center gap-2 text-xs text-ink-3">
                  <StatusPill tone={n.kind === "TASK_OVERDUE" ? "amber" : "petrol"}>
                    {t(`crmTasks.notifications.kinds.${n.kind}`)}
                  </StatusPill>
                  {isUnread ? (
                    <span key="unread" className="font-medium text-petrol-strong">
                      {t("crmTasks.notifications.unread", { count: 1 })}
                    </span>
                  ) : (
                    <span key="read">{t("crmTasks.notifications.read")}</span>
                  )}
                </p>
                {subject ? (
                  <Link
                    key="subject"
                    href={subject.href}
                    className="block font-medium text-ink underline-offset-2 hover:underline"
                  >
                    {subject.title}
                  </Link>
                ) : (
                  <p key="gone" className="text-sm text-ink-3">
                    {t("crmTasks.notifications.gone")}
                  </p>
                )}
                <p className="text-sm tabular-nums text-ink-2">{when}</p>
                {n.company || n.person ? (
                  <p key="about" className="flex flex-wrap gap-x-2 text-xs">
                    {n.company ? (
                      <Link
                        key="c"
                        href={`/crm/companies/${n.company.id}`}
                        className="text-petrol-strong underline-offset-2 hover:underline"
                      >
                        {n.company.name}
                      </Link>
                    ) : null}
                    {n.person ? (
                      <Link
                        key="p"
                        href={`/crm/people/${n.person.id}`}
                        className="text-petrol-strong underline-offset-2 hover:underline"
                      >
                        {n.person.displayName ?? t("crm.timeline.unnamedPerson")}
                      </Link>
                    ) : null}
                  </p>
                ) : null}
              </div>
              {isUnread ? (
                <button
                  key="mark"
                  type="button"
                  className="text-sm font-medium text-petrol-strong underline-offset-2 hover:underline disabled:opacity-50"
                  disabled={busy !== null}
                  onClick={() => void mark(n.id, [n.id])}
                >
                  {busy === n.id
                    ? t("crmTasks.notifications.busy")
                    : t("crmTasks.notifications.markRead")}
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
