import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageHeader } from "../../../../../components/catalog/parts";
import { CalendarCallback } from "../../../../../components/crm/calendar-callback";
import { getTranslator } from "../../../../../lib/i18n/server";
import { requireStaffSession } from "../../../../../lib/server-session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return { title: t("crmCalendarSync.callback.title"), referrer: "no-referrer" };
}

/**
 * CRM R2 (ADR-032 D17): where Google and Microsoft send the browser back after the consent (the
 * registered redirect URI). The page posts `state` and `code` to the API once and removes them
 * from the address bar at once; the API exchanges the code (PKCE) and connects the calendar.
 */
export default async function CalendarCallbackPage() {
  const session = await requireStaffSession();
  if (session.features?.calendarSync !== true) notFound();
  const t = await getTranslator();
  return (
    <div className="space-y-6">
      <PageHeader
        icon="calendar"
        title={t("crmCalendarSync.callback.title")}
        back={{ href: "/crm/calendar", label: t("crmCalendarSync.callback.back") }}
      />
      <CalendarCallback />
    </div>
  );
}
