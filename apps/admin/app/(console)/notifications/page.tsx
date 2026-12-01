import type { Metadata } from "next";
import Link from "next/link";
import {
  ADMIN_NOTIFICATIONS_API,
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_STATES,
  NotificationListResponseSchema,
  type NotificationCategory,
  type NotificationState,
} from "@dream/contracts";
import { PageHeader } from "../../../components/catalog/parts";
import { ViewTabs } from "../../../components/crm/view-tabs";
import { Icon } from "../../../components/icons";
import { NotificationFeed } from "../../../components/notifications/notification-feed";
import { buttonStyles, cx, ErrorState, Panel } from "../../../components/ui";
import { getTranslator } from "../../../lib/i18n/server";
import { serverRead } from "../../../lib/server-api";
import { requireStaffSession } from "../../../lib/server-session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return { title: t("notifications.page.title") };
}

function one(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

/**
 * DP-404 (ADR-034): all of the caller's notifications, newest first — filters read / unread and
 * category in the address (so each view has its own link), pages of NOTIFICATION_PAGE_SIZE with an
 * "older" cursor. Every staff member sees their own notifications only (the API and the database).
 */
export default async function NotificationsPage({ searchParams }: PageProps<"/notifications">) {
  await requireStaffSession();
  const t = await getTranslator();
  const params = await searchParams;
  const stateRaw = one(params["state"]);
  const state: NotificationState = (NOTIFICATION_STATES as readonly string[]).includes(
    stateRaw ?? "",
  )
    ? (stateRaw as NotificationState)
    : "all";
  const categoryRaw = one(params["category"]);
  const category = (NOTIFICATION_CATEGORIES as readonly string[]).includes(categoryRaw ?? "")
    ? (categoryRaw as NotificationCategory)
    : null;
  const before = one(params["before"]);
  const href = (next: { state?: NotificationState; category?: NotificationCategory | null }) => {
    const q = new URLSearchParams();
    const s = next.state ?? state;
    const c = next.category === undefined ? category : next.category;
    if (s !== "all") q.set("state", s);
    if (c) q.set("category", c);
    const qs = q.toString();
    return qs ? `/notifications?${qs}` : "/notifications";
  };
  const api = new URLSearchParams();
  if (state !== "all") api.set("state", state);
  if (category) api.set("category", category);
  if (before) api.set("before", before);
  const res = await serverRead(
    `${ADMIN_NOTIFICATIONS_API}${api.toString() ? `?${api.toString()}` : ""}`,
    NotificationListResponseSchema,
  );
  const header = (
    <PageHeader
      icon="bell"
      title={t("notifications.page.title")}
      description={t("notifications.page.description")}
      actions={
        <Link href="/notifications/settings" className={buttonStyles.secondary}>
          <Icon name="settings" size={16} />
          <span>{t("notifications.page.settings")}</span>
        </Link>
      }
    />
  );
  if (!res.ok) {
    return (
      <div className="space-y-8">
        {header}
        <div className="rounded-2xl border border-dashed border-line-strong bg-surface">
          <ErrorState title={t("notifications.page.loadError")}>
            {t("crm.common.tryAgainLater")}
          </ErrorState>
        </div>
      </div>
    );
  }
  const data = res.data;
  return (
    <div className="space-y-6">
      {header}
      <ViewTabs
        label={t("notifications.filters.state")}
        active={state}
        href={(key) => href({ state: key })}
        tabs={NOTIFICATION_STATES.map((key) => ({
          key,
          label: t(`notifications.filters.states.${key}`),
          ...(key === "unread" ? { count: data.unread } : {}),
        }))}
      />
      <nav aria-label={t("notifications.filters.category")} className="flex flex-wrap gap-2">
        {[null, ...NOTIFICATION_CATEGORIES].map((c) => {
          const selected = c === category;
          return (
            <Link
              key={c ?? "all"}
              href={href({ category: c })}
              scroll={false}
              aria-current={selected ? "page" : undefined}
              className={cx(
                "inline-flex h-8 items-center rounded-full border px-3 text-sm transition-colors",
                selected
                  ? "border-petrol bg-petrol-soft text-ink"
                  : "border-line text-ink-3 hover:border-line-strong hover:text-ink",
              )}
            >
              {c ? t(`notifications.categories.${c}`) : t("notifications.filters.allCategories")}
            </Link>
          );
        })}
      </nav>
      <Panel title={t("notifications.page.title")}>
        <NotificationFeed notifications={data.notifications} unread={data.unread} />
        {data.next || before ? (
          <div key="pages" className="mt-4 flex flex-wrap justify-between gap-3 text-sm">
            {before ? (
              <Link
                key="newest"
                href={href({})}
                className="font-medium text-petrol-strong hover:underline"
              >
                {t("notifications.page.newest")}
              </Link>
            ) : (
              <span key="spacer" />
            )}
            {data.next ? (
              <Link
                key="older"
                href={`${href({})}${href({}).includes("?") ? "&" : "?"}before=${encodeURIComponent(data.next)}`}
                className="font-medium text-petrol-strong hover:underline"
              >
                {t("notifications.page.older")}
              </Link>
            ) : null}
          </div>
        ) : null}
      </Panel>
    </div>
  );
}
