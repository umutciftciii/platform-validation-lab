/**
 * CRM R1 (DP-351, ADR-032 D16): the "Meetings" tab of a company's or a person's profile — the
 * planned meetings ahead and the earlier ones (held or cancelled), with "Plan meeting" for staff
 * who may plan. A company's tab shows its own meetings and those with its people.
 */
import Link from "next/link";
import type { CrmMeeting } from "@dream/contracts";
import type { AdminLocale } from "../../lib/i18n/config";
import { ADMIN_TIME_ZONE } from "../../lib/i18n/config";
import { dateTimeFormat } from "../../lib/i18n/format";
import type { Translate } from "../../lib/i18n/types";
import { Icon } from "../icons";
import { buttonStyles, Panel } from "../ui";
import { MeetingList, type CalendarFormats } from "./calendar-view";

export function meetingFormats(locale: AdminLocale): CalendarFormats {
  return {
    time: dateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", timeZone: ADMIN_TIME_ZONE }),
    weekday: dateTimeFormat(locale, { weekday: "short", timeZone: ADMIN_TIME_ZONE }),
    dayNumber: dateTimeFormat(locale, { day: "numeric", timeZone: ADMIN_TIME_ZONE }),
    longDay: dateTimeFormat(locale, {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
      timeZone: ADMIN_TIME_ZONE,
    }),
    dateTime: dateTimeFormat(locale, {
      weekday: "short",
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: ADMIN_TIME_ZONE,
    }),
  };
}

/** The header action of a profile: plan a meeting (kept apart from logging a past contact). */
export function PlanMeetingLink({ href, t }: { href: string; t: Translate }) {
  return (
    <Link href={href} className={buttonStyles.primary}>
      <Icon name="calendar" size={16} />
      <span>{t("crmMeetings.profile.plan")}</span>
    </Link>
  );
}

export function ProfileMeetings({
  upcoming,
  earlier,
  failed,
  planHref,
  calendarHref,
  locale,
  t,
  now,
}: {
  upcoming: readonly CrmMeeting[];
  earlier: readonly CrmMeeting[];
  failed: boolean;
  planHref: string | null;
  calendarHref: string;
  locale: AdminLocale;
  t: Translate;
  /** The page's time (reminders due). */
  now: number;
}) {
  const f = meetingFormats(locale);
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
      <Panel
        title={t("crmMeetings.profile.upcoming")}
        action={
          planHref ? (
            <Link
              href={planHref}
              className="text-sm font-medium text-petrol-strong hover:underline"
            >
              {t("crmMeetings.profile.plan")}
            </Link>
          ) : undefined
        }
      >
        {failed ? (
          <p key="failed" role="alert" className="text-sm text-danger">
            {t("crmMeetings.calendar.loadError")}
          </p>
        ) : (
          <MeetingList
            key="list"
            meetings={upcoming}
            f={f}
            t={t}
            empty={t("crmMeetings.profile.upcomingEmpty")}
            now={now}
          />
        )}
      </Panel>
      <Panel
        title={t("crmMeetings.profile.earlier")}
        action={
          <Link
            href={calendarHref}
            className="text-sm font-medium text-petrol-strong hover:underline"
          >
            {t("crmMeetings.profile.calendarLink")}
          </Link>
        }
      >
        {failed ? null : (
          <MeetingList
            key="list"
            meetings={earlier}
            f={f}
            t={t}
            empty={t("crmMeetings.profile.earlierEmpty")}
            now={now}
          />
        )}
      </Panel>
    </div>
  );
}
