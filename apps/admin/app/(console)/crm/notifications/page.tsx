import type { Metadata } from "next";
import { ADMIN_CRM_NOTIFICATIONS_API, CrmNotificationListResponseSchema } from "@dream/contracts";
import { PageHeader } from "../../../../components/catalog/parts";
import { NotificationList } from "../../../../components/crm/notification-list";
import { EmptyState, ErrorState, Panel } from "../../../../components/ui";
import { getTranslator } from "../../../../lib/i18n/server";
import { serverRead } from "../../../../lib/server-api";
import { requireStaffSession } from "../../../../lib/server-session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return { title: t("crmTasks.notifications.title") };
}

/**
 * CRM R4 (DP-354, ADR-032 D19): the caller's in-app reminders (their meetings' and tasks'),
 * made when this page (or the CRM section bar) reads them — never twice for the same moment.
 */
export default async function NotificationsPage() {
  await requireStaffSession();
  const t = await getTranslator();
  const res = await serverRead(ADMIN_CRM_NOTIFICATIONS_API, CrmNotificationListResponseSchema);
  const header = (
    <PageHeader
      icon="bell"
      title={t("crmTasks.notifications.title")}
      description={t("crmTasks.notifications.description")}
    />
  );
  if (!res.ok) {
    return (
      <div className="space-y-8">
        {header}
        <div className="rounded-2xl border border-dashed border-line-strong bg-surface">
          {res.status === 403 ? (
            <EmptyState icon="shield" title={t("crm.common.noAccess")}>
              {t("crmTasks.list.noAccessText")}
            </EmptyState>
          ) : (
            <ErrorState title={t("crmTasks.notifications.loadError")}>
              {t("crm.common.tryAgainLater")}
            </ErrorState>
          )}
        </div>
      </div>
    );
  }
  return (
    <div className="space-y-6">
      {header}
      <Panel title={t("crmTasks.notifications.title")}>
        <NotificationList notifications={res.data.notifications} unread={res.data.unread} />
      </Panel>
    </div>
  );
}
