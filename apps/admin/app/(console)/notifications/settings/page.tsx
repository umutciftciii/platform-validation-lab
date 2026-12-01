import type { Metadata } from "next";
import {
  ADMIN_NOTIFICATIONS_PREFERENCES_API,
  NotificationPreferencesResponseSchema,
} from "@dream/contracts";
import { PageHeader } from "../../../../components/catalog/parts";
import { NotificationSettingsForm } from "../../../../components/notifications/notification-settings";
import { ErrorState, Panel } from "../../../../components/ui";
import { getTranslator } from "../../../../lib/i18n/server";
import { serverRead } from "../../../../lib/server-api";
import { requireStaffSession } from "../../../../lib/server-session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return { title: t("notifications.settings.title") };
}

/**
 * DP-404 (ADR-034): the caller's own notification switches, one per category. In-app only: the
 * page says so, and nothing here sends e-mail, SMS or browser push.
 */
export default async function NotificationSettingsPage() {
  await requireStaffSession();
  const t = await getTranslator();
  const res = await serverRead(
    ADMIN_NOTIFICATIONS_PREFERENCES_API,
    NotificationPreferencesResponseSchema,
  );
  const header = (
    <PageHeader
      icon="settings"
      title={t("notifications.settings.title")}
      description={t("notifications.settings.description")}
      back={{ href: "/notifications", label: t("notifications.page.title") }}
    />
  );
  return (
    <div className="space-y-6">
      {header}
      {res.ok ? (
        <Panel key="form" title={t("notifications.settings.legend")}>
          <NotificationSettingsForm preferences={res.data.preferences} />
        </Panel>
      ) : (
        <div key="error" className="rounded-2xl border border-dashed border-line-strong bg-surface">
          <ErrorState title={t("notifications.settings.loadError")}>
            {t("crm.common.tryAgainLater")}
          </ErrorState>
        </div>
      )}
    </div>
  );
}
