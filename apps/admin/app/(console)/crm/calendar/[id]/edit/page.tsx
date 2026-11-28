import type { Metadata } from "next";
import {
  ADMIN_CRM_MEETINGS_API,
  CrmMeetingListResponseSchema,
  CrmMeetingResponseSchema,
} from "@dream/contracts";
import { PageHeader } from "../../../../../../components/catalog/parts";
import { MeetingForm } from "../../../../../../components/crm/meeting-form";
import { EmptyState, ErrorState, Panel } from "../../../../../../components/ui";
import { getTranslator } from "../../../../../../lib/i18n/server";
import { serverRead } from "../../../../../../lib/server-api";
import { requireStaffSession } from "../../../../../../lib/server-session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return { title: t("crmMeetings.form.titleEdit") };
}

/** CRM R1 (DP-351, ADR-032 D16): change a planned meeting (a final one shows why it cannot). */
export default async function EditMeetingPage({ params }: PageProps<"/crm/calendar/[id]/edit">) {
  const session = await requireStaffSession();
  const t = await getTranslator();
  const { id } = await params;
  const [res, sitesRes] = await Promise.all([
    serverRead(`${ADMIN_CRM_MEETINGS_API}/${encodeURIComponent(id)}`, CrmMeetingResponseSchema),
    serverRead(`${ADMIN_CRM_MEETINGS_API}?upcoming=1`, CrmMeetingListResponseSchema),
  ]);
  const back = {
    href: `/crm/calendar/${encodeURIComponent(id)}`,
    label: t("crmMeetings.form.backToMeeting"),
  };
  const header = <PageHeader icon="calendar" title={t("crmMeetings.form.titleEdit")} back={back} />;
  if (!res.ok || !sitesRes.ok) {
    const status = res.ok ? (sitesRes.ok ? 200 : sitesRes.status) : res.status;
    return (
      <div className="space-y-8">
        {header}
        <div className="rounded-2xl border border-dashed border-line-strong bg-surface">
          {status === 404 ? (
            <EmptyState icon="calendar" title={t("crmMeetings.detail.notFound")}>
              {t("crmMeetings.detail.notFoundText")}
            </EmptyState>
          ) : status === 403 ? (
            <EmptyState icon="shield" title={t("crm.common.noAccess")}>
              {t("crmMeetings.calendar.noAccessText")}
            </EmptyState>
          ) : (
            <ErrorState title={t("crmMeetings.calendar.loadError")}>
              {t("crm.common.tryAgainLater")}
            </ErrorState>
          )}
        </div>
      </div>
    );
  }
  const { meeting } = res.data;
  if (meeting.status !== "PLANNED" || !meeting.canManage) {
    return (
      <div className="space-y-8">
        {header}
        <div className="rounded-2xl border border-dashed border-line-strong bg-surface">
          <EmptyState icon="calendar" title={t("crmMeetings.detail.notEditable")}>
            {meeting.status !== "PLANNED"
              ? t("crmMeetings.detail.final", { status: t(`crmMeetings.status.${meeting.status}`) })
              : t("crmMeetings.detail.readOnly")}
          </EmptyState>
        </div>
      </div>
    );
  }
  return (
    <div className="space-y-6">
      {header}
      <Panel title={meeting.title}>
        <MeetingForm
          sites={sitesRes.data.sites}
          meeting={meeting}
          currentUserId={session.user.id}
        />
      </Panel>
    </div>
  );
}
