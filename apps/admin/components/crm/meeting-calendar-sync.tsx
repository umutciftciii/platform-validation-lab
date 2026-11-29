"use client";
/**
 * CRM R2 (ADR-032 D17): a meeting's state in external calendars on its page — per calendar the
 * state (in sync, waiting, failed, changed or deleted in the calendar, conflict), when it was last
 * written, the last error, whether anyone was invited, a link to the event (for the calendar's
 * owner) and the decisions the caller may take. Without a mapping it says why (no calendar
 * connected or chosen by the responsible staff member, or a final meeting).
 */
import { useState } from "react";
import type {
  CrmCalendarLink,
  CrmCalendarLinkAction,
  CrmCalendarLinkStatus,
  CrmCalendarMeetingLinksResponse,
} from "@dream/contracts";
import { calendarErrorText, decideCalendarLink } from "../../lib/crm-calendar-sync-client";
import { ADMIN_TIME_ZONE } from "../../lib/i18n/config";
import { dateTimeFormat } from "../../lib/i18n/format";
import { FormMessage } from "../catalog/parts";
import { useAdminLocale, useT } from "../i18n/locale-provider";
import { buttonStyles, Spinner, StatusPill, type PillTone } from "../ui";

export const LINK_TONE: Record<CrmCalendarLinkStatus, PillTone> = {
  PENDING: "neutral",
  SYNCED: "success",
  ERROR: "danger",
  CONFLICT: "danger",
  EXTERNAL_CHANGED: "amber",
  EXTERNAL_DELETED: "amber",
  CANCELLED: "neutral",
  REMOVED: "neutral",
};

export function MeetingCalendarSync({ initial }: { initial: CrmCalendarMeetingLinksResponse }) {
  const t = useT();
  const locale = useAdminLocale();
  const [data, setData] = useState(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const DATE = dateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: ADMIN_TIME_ZONE,
  });
  const when = (v: string | null) =>
    v ? DATE.format(new Date(v)) : t("crmCalendarSync.common.never");

  async function act(link: CrmCalendarLink, action: CrmCalendarLinkAction) {
    setBusy(`${link.id}:${action}`);
    setError(null);
    setDone(false);
    const res = await decideCalendarLink(link.id, action);
    setBusy(null);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    setData(res.data);
    setDone(true);
  }

  if (data.links.length === 0) {
    return (
      <p className="text-sm text-ink-3">
        {data.notSynced
          ? t(`crmCalendarSync.link.notSynced.${data.notSynced}`)
          : t("crmCalendarSync.link.status.PENDING")}
      </p>
    );
  }
  return (
    <div className="space-y-3">
      {data.notSynced ? (
        <p key="why" className="text-sm text-ink-3">
          {t(`crmCalendarSync.link.notSynced.${data.notSynced}`)}
        </p>
      ) : null}
      {done ? (
        <FormMessage key="done" kind="success">
          <span>{t("crmCalendarSync.link.done")}</span>
        </FormMessage>
      ) : null}
      {error ? (
        <FormMessage key="error" kind="error">
          <span>{error}</span>
        </FormMessage>
      ) : null}
      <ul className="space-y-3">
        {data.links.map((l) => (
          <li key={l.id} className="rounded-xl border border-line bg-surface p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-medium text-ink">
                {t(`crmCalendarSync.providers.${l.provider}`)}
                {l.calendarName ? (
                  <span key="cal" className="text-ink-3">
                    {" · "}
                    <span className="break-all">{l.calendarName}</span>
                  </span>
                ) : null}
              </p>
              <StatusPill tone={LINK_TONE[l.status]}>
                {t(`crmCalendarSync.link.status.${l.status}`)}
              </StatusPill>
            </div>
            <p className="mt-1.5 text-xs text-ink-2">
              {t(`crmCalendarSync.link.explain.${l.status}`)}
            </p>
            <dl className="mt-2 grid grid-cols-1 gap-x-6 gap-y-1 text-xs sm:grid-cols-2">
              <div className="flex gap-2">
                <dt className="text-ink-3">{t("crmCalendarSync.link.owner")}:</dt>
                <dd className="text-ink">{l.owner.displayName}</dd>
              </div>
              <div className="flex gap-2">
                <dt className="text-ink-3">{t("crmCalendarSync.link.lastSynced")}:</dt>
                <dd className="text-ink">{when(l.lastSyncedAt)}</dd>
              </div>
              {l.lastErrorCode ? (
                <div key="error" className="flex gap-2 sm:col-span-2">
                  <dt className="text-ink-3">{t("crmCalendarSync.link.error")}:</dt>
                  <dd className="text-danger">
                    {calendarErrorText(l.lastErrorCode, t)} ({when(l.lastErrorAt)})
                  </dd>
                </div>
              ) : null}
              {l.nextAttemptAt && (l.status === "ERROR" || l.status === "PENDING") ? (
                <div key="next" className="flex gap-2">
                  <dt className="text-ink-3">{t("crmCalendarSync.link.nextAttempt")}:</dt>
                  <dd className="text-ink">{when(l.nextAttemptAt)}</dd>
                </div>
              ) : null}
              <div className="flex gap-2 sm:col-span-2">
                <dd className="text-ink-3">
                  {l.invitesSent
                    ? t("crmCalendarSync.link.invited")
                    : t("crmCalendarSync.link.notInvited")}
                </dd>
              </div>
            </dl>
            {l.externalUrl || l.actions.length ? (
              <div key="actions" className="mt-3 flex flex-wrap items-center gap-2">
                {l.actions.map((a) => (
                  <button
                    key={a}
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void act(l, a)}
                    className={
                      a === "apply_crm" || a === "recreate"
                        ? buttonStyles.primary
                        : buttonStyles.secondary
                    }
                  >
                    {busy === `${l.id}:${a}` ? <Spinner size={14} /> : null}
                    <span>{t(`crmCalendarSync.link.actions.${a}`)}</span>
                  </button>
                ))}
                {l.externalUrl && /^https:\/\//.test(l.externalUrl) ? (
                  <a
                    key="open"
                    href={l.externalUrl}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="text-sm text-petrol-strong underline-offset-2 hover:underline"
                  >
                    {t("crmCalendarSync.link.open")}
                  </a>
                ) : null}
              </div>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
