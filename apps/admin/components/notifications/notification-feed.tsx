"use client";
/**
 * DP-404 (ADR-034): the notifications page's list — each notification with its kind, the
 * record's name as the reader sees it now, one line of detail and its time; unread ones marked in
 * words (not by colour alone). Mark one read or unread, or all read (only those made up to the
 * newest one shown: a newer one stays unread). After a change, and when another tab or the bell
 * says something changed, the page is read again.
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { NotificationItem } from "@dream/contracts";
import { ADMIN_TIME_ZONE } from "../../lib/i18n/config";
import {
  changed,
  markRead,
  markUnread,
  onLocalChange,
  onOtherTabChange,
} from "../../lib/notifications-client";
import { FormMessage } from "../catalog/parts";
import { useAdminLocale, useT } from "../i18n/locale-provider";
import { Icon } from "../icons";
import { buttonStyles, cx, Spinner, StatusPill } from "../ui";
import { notificationText } from "./notification-text";

export function NotificationFeed({
  notifications,
  unread,
}: {
  notifications: readonly NotificationItem[];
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
  const format = (iso: string) => date.format(new Date(iso));

  useEffect(() => {
    const offOther = onOtherTabChange(() => router.refresh());
    const offLocal = onLocalChange(() => router.refresh());
    return () => {
      offOther();
      offLocal();
    };
  }, [router]);

  async function run(key: string, call: () => Promise<{ ok: boolean }>) {
    setBusy(key);
    setError(null);
    const r = await call();
    setBusy(null);
    if (!r.ok) {
      setError(t("notifications.actions.failed"));
      return;
    }
    changed();
  }

  const newest = notifications[0];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-ink-2" role="status">
          {t("notifications.unreadCount", { count: unread })}
        </p>
        {unread > 0 && newest ? (
          <button
            key="all"
            type="button"
            className={buttonStyles.secondary}
            disabled={busy !== null}
            onClick={() => void run("all", () => markRead({ all: true, until: newest.createdAt }))}
          >
            {busy === "all" ? <Spinner key="busy" /> : <Icon key="icon" name="check" size={16} />}
            <span>{t("notifications.actions.markAll")}</span>
          </button>
        ) : null}
      </div>
      {error ? (
        <FormMessage key="error" kind="error">
          <span>{error}</span>
        </FormMessage>
      ) : null}
      {notifications.length === 0 ? (
        <div key="empty" className="rounded-xl border border-dashed border-line-strong p-4">
          <p className="text-sm font-medium text-ink">{t("notifications.page.empty")}</p>
          <p className="mt-1 text-sm text-ink-3">{t("notifications.page.emptyText")}</p>
        </div>
      ) : (
        <ul key="list" className="divide-y divide-line rounded-xl border border-line bg-surface">
          {notifications.map((n) => {
            const isUnread = n.readAt === null;
            const text = notificationText(n, t, format);
            return (
              <li
                key={n.id}
                className={cx(
                  "flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-start sm:justify-between sm:gap-3",
                  isUnread && "bg-petrol-soft/40",
                )}
              >
                <div className="min-w-0 space-y-0.5">
                  <p className="flex flex-wrap items-center gap-2 text-xs text-ink-3">
                    <StatusPill
                      tone={
                        n.type === "TASK_OVERDUE" || n.category === "SYSTEM" ? "amber" : "petrol"
                      }
                    >
                      {text.kind}
                    </StatusPill>
                    <span>{t(`notifications.categories.${n.category}`)}</span>
                    <span aria-hidden="true">·</span>
                    <time dateTime={n.createdAt} className="tabular-nums">
                      {format(n.createdAt)}
                    </time>
                    {isUnread ? (
                      <span key="unread" className="font-medium text-petrol-strong">
                        {t("notifications.state.unread")}
                      </span>
                    ) : (
                      <span key="read">{t("notifications.state.read")}</span>
                    )}
                  </p>
                  <Link
                    href={n.href}
                    onClick={() => {
                      if (isUnread) void run(n.id, () => markRead({ ids: [n.id] }));
                    }}
                    className={cx(
                      "block break-words underline-offset-2 hover:underline",
                      text.available ? "font-medium text-ink" : "text-ink-3",
                    )}
                  >
                    {text.title}
                  </Link>
                  {text.detail ? (
                    <p key="detail" className="text-sm text-ink-2">
                      {text.detail}
                    </p>
                  ) : null}
                </div>
                <button
                  type="button"
                  className="self-start text-sm font-medium text-petrol-strong underline-offset-2 hover:underline disabled:opacity-50"
                  disabled={busy !== null}
                  onClick={() =>
                    void run(n.id, () =>
                      isUnread ? markRead({ ids: [n.id] }) : markUnread({ ids: [n.id] }),
                    )
                  }
                >
                  {busy === n.id
                    ? t("notifications.actions.busy")
                    : isUnread
                      ? t("notifications.actions.markRead")
                      : t("notifications.actions.markUnread")}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
