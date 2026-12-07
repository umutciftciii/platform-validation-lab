/**
 * The current staff session as the API reports it. UI-1 (F-15): second factor, idle sign-out,
 * session end and sensitive actions as small boxes; the recovery-code note stays.
 */
import type { ReactNode } from "react";
import type { StaffSessionResponse } from "@dream/contracts";
import { formatClock, relativeTime } from "../../lib/format";
import { ADMIN_TIME_ZONE, type AdminLocale } from "../../lib/i18n/config";
import type { Translate } from "../../lib/i18n/types";
import { Icon } from "../icons";
import { IconTile, Panel, StatusPill } from "../ui";

/** Real data: the current staff session as the API reports it. Not sample data. */
export function SessionCard({
  session,
  now,
  t,
  locale,
}: {
  session: StaffSessionResponse;
  now: Date;
  t: Translate;
  locale: AdminLocale;
}) {
  const idle = new Date(session.idleExpiresAt);
  const absolute = new Date(session.absoluteExpiresAt);
  const stepUp = session.stepUpValidUntil ? new Date(session.stepUpValidUntil) : null;
  const stepUpFresh = stepUp !== null && stepUp.getTime() > now.getTime();

  const boxes: { label: string; value: ReactNode }[] = [
    {
      label: t("dashboard.session.idle"),
      value: <time dateTime={idle.toISOString()}>{relativeTime(idle, now, locale)}</time>,
    },
    {
      label: t("dashboard.session.endsAt"),
      value: (
        <time dateTime={absolute.toISOString()}>
          {formatClock(absolute, ADMIN_TIME_ZONE, locale)}
        </time>
      ),
    },
  ];

  return (
    <Panel id="session" title={t("dashboard.session.title")} bodyClassName="pt-3">
      <dl className="grid grid-cols-2 gap-2 text-sm">
        <div className="col-span-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg bg-surface-2 px-3 py-2.5">
          <IconTile icon="shield" size="sm" tone={session.mfaVerifiedAt ? "success" : "amber"} />
          <dt className="text-ink-2">{t("dashboard.session.secondFactor")}</dt>
          <dd className="ml-auto">
            {session.mfaVerifiedAt ? (
              <StatusPill tone="success">{t("dashboard.session.authenticator")}</StatusPill>
            ) : (
              <StatusPill tone="amber">{t("dashboard.session.recoveryCode")}</StatusPill>
            )}
          </dd>
        </div>
        {boxes.map((b) => (
          <div key={b.label} className="min-w-0 rounded-lg bg-surface-2 px-3 py-2.5">
            <dt className="text-xs leading-snug text-ink-3">{b.label}</dt>
            <dd className="tabular mt-1 font-semibold text-ink">{b.value}</dd>
          </div>
        ))}
        <div className="col-span-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg bg-surface-2 px-3 py-2.5">
          <IconTile icon="key" size="sm" tone={stepUpFresh ? "petrol" : "neutral"} />
          <dt className="text-ink-2">{t("dashboard.session.sensitive")}</dt>
          <dd className="ml-auto text-right text-ink">
            {stepUpFresh ? (
              <span className="tabular">
                {t("dashboard.session.confirmedUntil", {
                  time: formatClock(stepUp, ADMIN_TIME_ZONE, locale),
                })}
              </span>
            ) : (
              <span className="text-ink-3">{t("dashboard.session.askForCode")}</span>
            )}
          </dd>
        </div>
      </dl>
      {session.mfaVerifiedAt ? null : (
        <p className="mt-3 flex gap-2 rounded-lg bg-amber-soft px-3 py-2.5 text-xs text-amber-ink">
          <Icon name="alert" size={15} className="mt-px shrink-0" />
          {t("dashboard.session.recoveryNote")}
        </p>
      )}
    </Panel>
  );
}
