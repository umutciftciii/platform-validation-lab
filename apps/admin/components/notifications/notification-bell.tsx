"use client";
/**
 * DP-404 (ADR-034): the bell in the console's top bar — the unread count and a panel with the
 * newest notifications.
 *
 * - Asks the API every NOTIFICATION_POLL_SECONDS while the tab is visible, at once when the tab
 *   becomes visible again, on every navigation, and when another tab (or the notifications page
 *   in this tab) says the notifications changed. No push, no sound, nothing outside the console.
 * - Opening a notification marks it read and goes to its record; one can be marked read or
 *   unread in place, or all of them read (only those the panel has seen: a newer one stays
 *   unread). Every change is announced to the other tabs.
 * - The count is in words for screen readers (not by colour alone); on phones the panel takes
 *   the width of the screen.
 */
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  NOTIFICATION_POLL_SECONDS,
  type NotificationItem,
  type NotificationSummaryResponse,
} from "@dream/contracts";
import { ADMIN_TIME_ZONE } from "../../lib/i18n/config";
import {
  changed,
  fetchSummary,
  markRead,
  markUnread,
  onLocalChange,
  onOtherTabChange,
} from "../../lib/notifications-client";
import { useAdminLocale, useT } from "../i18n/locale-provider";
import { Icon } from "../icons";
import { buttonStyles, cx, Spinner } from "../ui";
import { notificationText } from "./notification-text";

export function NotificationBell({
  initial = null,
}: {
  /** A first summary (tests); the bell asks the API itself otherwise. */
  initial?: NotificationSummaryResponse | null;
}) {
  const t = useT();
  const locale = useAdminLocale();
  const router = useRouter();
  const pathname = usePathname();
  const [summary, setSummary] = useState<NotificationSummaryResponse | null>(initial);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  // One bell per console page: a fixed id (no useId, so the shell's other ids stay as they were).
  const panelId = "notification-panel";
  const date = new Intl.DateTimeFormat(locale === "tr" ? "tr-TR" : "en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: ADMIN_TIME_ZONE,
  });
  const format = (iso: string) => date.format(new Date(iso));

  const apply = useCallback((r: Awaited<ReturnType<typeof fetchSummary>>) => {
    if (r.ok) {
      setSummary(r.data);
      setFailed(false);
    } else if (r.status !== 401) {
      setFailed(true);
    }
  }, []);

  /** Asks the API (not while the tab is hidden); the answer is applied when it arrives. */
  const refresh = useCallback((): Promise<void> => {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      return Promise.resolve();
    }
    return fetchSummary().then(apply);
  }, [apply]);

  // Poll while visible; catch up when the tab comes back; hear the other tabs and this tab's page.
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), NOTIFICATION_POLL_SECONDS * 1_000);
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    const offOther = onOtherTabChange(() => void refresh());
    const offLocal = onLocalChange(() => void refresh());
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      offOther();
      offLocal();
    };
  }, [refresh]);

  // A navigation may have changed something (e.g. a task was assigned): ask again.
  useEffect(() => {
    void refresh();
  }, [pathname, refresh]);

  useEffect(() => {
    if (!open) return;
    function onPointer(e: PointerEvent) {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setOpen(false);
        buttonRef.current?.focus();
      }
    }
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const unread = summary?.unread ?? 0;
  const items = summary?.notifications ?? [];

  async function after(ok: boolean) {
    setBusy(null);
    if (!ok) {
      setFailed(true);
      return;
    }
    changed();
    await refresh();
    if (pathname.startsWith("/notifications")) router.refresh();
  }

  async function toggle(n: NotificationItem) {
    setBusy(n.id);
    const r =
      n.readAt === null ? await markRead({ ids: [n.id] }) : await markUnread({ ids: [n.id] });
    await after(r.ok);
  }

  async function readAll() {
    const newest = items[0];
    if (!newest) return;
    setBusy("all");
    const r = await markRead({ all: true, until: newest.createdAt });
    await after(r.ok);
  }

  function openOne(n: NotificationItem) {
    setOpen(false);
    if (n.readAt === null) {
      void markRead({ ids: [n.id] }).then((r) => {
        if (r.ok) changed();
      });
    }
  }

  const label =
    unread > 0
      ? t("notifications.bell.openUnread", { count: unread })
      : t("notifications.bell.open");

  return (
    <div ref={rootRef} className="relative" data-notification-bell="">
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        aria-haspopup="dialog"
        onClick={() => setOpen((v) => !v)}
        className={cx(buttonStyles.icon, "relative")}
        data-testid="notification-bell"
      >
        <Icon name="bell" />
        <span className="sr-only">{label}</span>
        {unread > 0 ? (
          <span
            key="badge"
            aria-hidden="true"
            className="absolute -right-0.5 -top-0.5 inline-flex min-w-[18px] items-center justify-center rounded-full bg-petrol px-1 text-[11px] font-semibold leading-[18px] tabular-nums text-petrol-ink ring-2 ring-bg"
          >
            {unread > 99 ? "99+" : unread}
          </span>
        ) : null}
      </button>
      <span className="sr-only" role="status" aria-live="polite">
        {unread > 0 ? t("notifications.unreadCount", { count: unread }) : ""}
      </span>

      <div
        id={panelId}
        role="dialog"
        aria-label={t("notifications.bell.title")}
        hidden={!open}
        className="fixed inset-x-2 top-16 z-40 flex max-h-[calc(100dvh-5rem)] flex-col rounded-xl border border-line bg-surface-raised shadow-raised sm:absolute sm:inset-x-auto sm:right-0 sm:top-[calc(100%+8px)] sm:max-h-[32rem] sm:w-[24rem]"
      >
        <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
          <p className="text-sm font-semibold text-ink">{t("notifications.bell.title")}</p>
          {unread > 0 ? (
            <button
              key="all"
              type="button"
              onClick={() => void readAll()}
              disabled={busy !== null}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-petrol-strong underline-offset-2 hover:underline disabled:opacity-50"
            >
              {busy === "all" ? <Spinner key="spin" /> : <Icon key="icon" name="check" size={14} />}
              {t("notifications.actions.markAll")}
            </button>
          ) : null}
        </div>
        {failed ? (
          <p
            key="failed"
            role="alert"
            className="border-b border-line px-4 py-2 text-xs text-danger"
          >
            {t("notifications.bell.failed")}
          </p>
        ) : null}
        {items.length === 0 ? (
          <div key="empty" className="px-4 py-6 text-center">
            <p className="text-sm font-medium text-ink">{t("notifications.bell.empty")}</p>
            <p className="mt-1 text-xs text-ink-3">{t("notifications.bell.emptyText")}</p>
          </div>
        ) : (
          <ul key="list" className="min-h-0 flex-1 divide-y divide-line overflow-y-auto">
            {items.map((n) => {
              const text = notificationText(n, t, format);
              const isUnread = n.readAt === null;
              return (
                <li
                  key={n.id}
                  className={cx("flex gap-2 px-4 py-3", isUnread && "bg-petrol-soft/40")}
                >
                  <Link href={n.href} onClick={() => openOne(n)} className="group min-w-0 flex-1">
                    <span className="flex items-center gap-2 text-xs text-ink-3">
                      {isUnread ? (
                        <span
                          key="dot"
                          aria-hidden="true"
                          className="h-2 w-2 shrink-0 rounded-full bg-petrol"
                        />
                      ) : null}
                      <span className="font-medium text-ink-2">{text.kind}</span>
                      <span aria-hidden="true">·</span>
                      <time dateTime={n.createdAt} className="tabular-nums">
                        {format(n.createdAt)}
                      </time>
                      <span className="sr-only">
                        {isUnread ? t("notifications.state.unread") : t("notifications.state.read")}
                      </span>
                    </span>
                    <span
                      className={cx(
                        "mt-0.5 block truncate text-sm group-hover:underline",
                        text.available ? "font-medium text-ink" : "text-ink-3",
                      )}
                    >
                      {text.title}
                    </span>
                    {text.detail ? (
                      <span key="detail" className="block truncate text-xs text-ink-3">
                        {text.detail}
                      </span>
                    ) : null}
                  </Link>
                  <button
                    type="button"
                    onClick={() => void toggle(n)}
                    disabled={busy !== null}
                    className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink disabled:opacity-50"
                    title={
                      isUnread
                        ? t("notifications.actions.markRead")
                        : t("notifications.actions.markUnread")
                    }
                  >
                    {busy === n.id ? (
                      <Spinner key="spin" />
                    ) : (
                      <Icon key="icon" name={isUnread ? "check" : "mail"} size={16} />
                    )}
                    <span className="sr-only">
                      {isUnread
                        ? t("notifications.actions.markRead")
                        : t("notifications.actions.markUnread")}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <div className="flex items-center justify-between gap-3 border-t border-line px-4 py-2.5 text-sm">
          <Link
            href="/notifications"
            onClick={() => setOpen(false)}
            className="font-medium text-petrol-strong underline-offset-2 hover:underline"
          >
            {t("notifications.bell.viewAll")}
          </Link>
          <Link
            href="/notifications/settings"
            onClick={() => setOpen(false)}
            className="inline-flex items-center gap-1.5 text-ink-3 hover:text-ink"
          >
            <Icon name="settings" size={15} />
            {t("notifications.bell.settings")}
          </Link>
        </div>
      </div>
    </div>
  );
}
