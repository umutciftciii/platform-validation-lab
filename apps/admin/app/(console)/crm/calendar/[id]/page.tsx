import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import {
  ADMIN_CRM_CALENDAR_SYNC_API,
  ADMIN_CRM_MEETINGS_API,
  CrmCalendarMeetingLinksResponseSchema,
  CrmMeetingResponseSchema,
  type CRM_MEETING_REMINDERS,
} from "@dream/contracts";
import { PageHeader, SITE_SHORT } from "../../../../../components/catalog/parts";
import { MEETING_TONE } from "../../../../../components/crm/calendar-view";
import { MeetingActions } from "../../../../../components/crm/meeting-actions";
import { MeetingCalendarSync } from "../../../../../components/crm/meeting-calendar-sync";
import { EmptyState, ErrorState, Panel, StatusPill } from "../../../../../components/ui";
import { ADMIN_TIME_ZONE } from "../../../../../lib/i18n/config";
import { dateTimeFormat } from "../../../../../lib/i18n/format";
import { getAdminLocale, getTranslator } from "../../../../../lib/i18n/server";
import { serverRead } from "../../../../../lib/server-api";
import { requireStaffSession } from "../../../../../lib/server-session";

type CrmMeetingReminder = (typeof CRM_MEETING_REMINDERS)[number];

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return { title: t("crmMeetings.detail.title") };
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-1 py-2.5 sm:grid-cols-[11rem_minmax(0,1fr)] sm:gap-4">
      <dt className="text-sm text-ink-3">{label}</dt>
      <dd className="min-w-0 whitespace-pre-line break-words text-sm text-ink">{children}</dd>
    </div>
  );
}

/**
 * CRM R1 (DP-351, ADR-032 D16): one meeting — when, where, with whom, who is responsible, the
 * reminder; for a planned one the actions (edit, mark as held, cancel); always the .ics download.
 * A held meeting links to its entry in the contact history.
 *
 * CRM R2 (ADR-032 D17): with the calendar integration on, the meeting's state in the responsible
 * staff member's external calendar (and the decisions on a conflict or a deleted event).
 */
export default async function MeetingPage({
  params,
  searchParams,
}: PageProps<"/crm/calendar/[id]">) {
  const session = await requireStaffSession();
  const t = await getTranslator();
  const locale = await getAdminLocale();
  const { id } = await params;
  const query = await searchParams;
  const [res, syncRes] = await Promise.all([
    serverRead(`${ADMIN_CRM_MEETINGS_API}/${encodeURIComponent(id)}`, CrmMeetingResponseSchema),
    session.features?.calendarSync === true
      ? serverRead(
          `${ADMIN_CRM_CALENDAR_SYNC_API}/meetings/${encodeURIComponent(id)}`,
          CrmCalendarMeetingLinksResponseSchema,
        )
      : Promise.resolve(null),
  ]);
  const back = { href: "/crm/calendar", label: t("crmMeetings.form.backToCalendar") };
  if (!res.ok) {
    return (
      <div className="space-y-8">
        <PageHeader icon="calendar" title={t("crmMeetings.detail.title")} back={back} />
        <div className="rounded-2xl border border-dashed border-line-strong bg-surface">
          {res.status === 404 ? (
            <EmptyState icon="calendar" title={t("crmMeetings.detail.notFound")}>
              {t("crmMeetings.detail.notFoundText")}
            </EmptyState>
          ) : res.status === 403 ? (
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
  const { meeting: m } = res.data;
  const full = dateTimeFormat(locale, {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: ADMIN_TIME_ZONE,
    timeZoneName: "short",
  });
  const time = dateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: ADMIN_TIME_ZONE,
  });
  const stamp = dateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: ADMIN_TIME_ZONE,
  });
  const sameDay =
    new Date(m.startsAt).toLocaleDateString("en-CA", { timeZone: ADMIN_TIME_ZONE }) ===
    new Date(m.endsAt).toLocaleDateString("en-CA", { timeZone: ADMIN_TIME_ZONE });
  const notSet = <span className="text-ink-3">{t("crm.common.notSet")}</span>;
  const historyHref = m.company
    ? `/crm/companies/${m.company.id}?tab=contacts&type=MEETING`
    : m.people[0]
      ? `/crm/people/${m.people[0].id}?tab=contacts&type=MEETING`
      : null;
  return (
    <div className="space-y-6">
      <PageHeader
        icon="calendar"
        title={m.title}
        back={back}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <StatusPill tone="neutral">{SITE_SHORT[m.site.key]}</StatusPill>
            <StatusPill tone={MEETING_TONE[m.status]}>
              {t(`crmMeetings.status.${m.status}`)}
            </StatusPill>
            <span className="tabular-nums">{full.format(new Date(m.startsAt))}</span>
          </span>
        }
      />
      {one(query["saved"]) === "1" ? (
        <p role="status" className="text-sm text-success">
          {t("crmMeetings.form.saved")}
        </p>
      ) : null}
      <MeetingActions meeting={m} />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <Panel title={t("crmMeetings.detail.title")}>
          <dl className="divide-y divide-line">
            <Row label={t("crmMeetings.detail.when")}>
              <span className="tabular-nums">
                {full.format(new Date(m.startsAt))} –{" "}
                {sameDay ? time.format(new Date(m.endsAt)) : full.format(new Date(m.endsAt))}
              </span>
            </Row>
            <Row label={t("crmMeetings.fields.location")}>{m.location ?? notSet}</Row>
            <Row label={t("crmMeetings.fields.onlineUrl")}>
              {m.onlineUrl ? (
                <a
                  key="url"
                  href={m.onlineUrl}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="break-all text-petrol-strong underline-offset-2 hover:underline"
                >
                  {m.onlineUrl}
                </a>
              ) : (
                notSet
              )}
            </Row>
            <Row label={t("crmMeetings.fields.companyId")}>
              {m.company ? (
                <Link
                  key="c"
                  href={`/crm/companies/${m.company.id}`}
                  className="text-petrol-strong underline-offset-2 hover:underline"
                >
                  {m.company.name}
                </Link>
              ) : (
                notSet
              )}
            </Row>
            <Row label={t("crmMeetings.fields.personIds")}>
              {m.people.length ? (
                <span key="p" className="flex flex-wrap gap-x-3 gap-y-1">
                  {m.people.map((p) => (
                    <Link
                      key={p.id}
                      href={`/crm/people/${p.id}`}
                      className="text-petrol-strong underline-offset-2 hover:underline"
                    >
                      {p.displayName ?? t("crm.timeline.unnamedPerson")}
                    </Link>
                  ))}
                </span>
              ) : (
                notSet
              )}
            </Row>
            <Row label={t("crmMeetings.fields.ownerUserId")}>
              {m.owner.displayName}
              {m.owner.active ? null : (
                <span className="text-ink-3"> {t("crm.common.noLongerAccess")}</span>
              )}
            </Row>
            <Row label={t("crmMeetings.fields.reminderMinutes")}>
              {m.reminderMinutes === null
                ? t("crmMeetings.reminder.none")
                : t(`crmMeetings.reminder.r${m.reminderMinutes as CrmMeetingReminder}`)}
            </Row>
            <Row label={t("crmMeetings.fields.description")}>{m.description ?? notSet}</Row>
          </dl>
        </Panel>
        <Panel title={t("crmMeetings.detail.record")}>
          <dl className="divide-y divide-line">
            <Row label={t("crmMeetings.detail.createdBy")}>
              {m.createdBy.displayName} ·{" "}
              <span className="tabular-nums">{stamp.format(new Date(m.createdAt))}</span>
            </Row>
            {m.status === "COMPLETED" ? (
              <>
                <Row key="completedAt" label={t("crmMeetings.detail.completedAt")}>
                  <span className="tabular-nums">{stamp.format(new Date(m.completedAt!))}</span>
                </Row>
                <Row key="notes" label={t("crmMeetings.fields.notes")}>
                  {m.notes ?? notSet}
                </Row>
                {historyHref ? (
                  <Row key="history" label={t("crmMeetings.detail.history")}>
                    <Link
                      href={historyHref}
                      className="text-petrol-strong underline-offset-2 hover:underline"
                    >
                      {t("crmMeetings.detail.historyLink")}
                    </Link>
                  </Row>
                ) : null}
              </>
            ) : null}
            {m.status === "CANCELLED" ? (
              <>
                <Row key="cancelledAt" label={t("crmMeetings.detail.cancelledAt")}>
                  <span className="tabular-nums">{stamp.format(new Date(m.cancelledAt!))}</span>
                </Row>
                <Row key="reason" label={t("crmMeetings.fields.reason")}>
                  {m.cancelReason ?? notSet}
                </Row>
              </>
            ) : null}
          </dl>
          {m.status !== "PLANNED" ? (
            <p className="mt-3 text-xs text-ink-3">
              {t("crmMeetings.detail.final", { status: t(`crmMeetings.status.${m.status}`) })}
            </p>
          ) : null}
        </Panel>
      </div>
      {syncRes ? (
        <Panel key="external" id="external" title={t("crmCalendarSync.link.title")}>
          {syncRes.ok ? (
            <MeetingCalendarSync key="links" initial={syncRes.data} />
          ) : (
            <p key="failed" role="alert" className="text-sm text-danger">
              {t("crmCalendarSync.link.loadFailed")}
            </p>
          )}
        </Panel>
      ) : null}
    </div>
  );
}

function one(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}
