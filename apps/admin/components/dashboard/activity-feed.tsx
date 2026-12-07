/**
 * ADM-1: recent activity — the newest entries of the audit log the viewer reads (GET
 * /api/v1/admin/audit, DP-070). UI-1 (F-14): each entry reads as a sentence ("Sanne published a
 * page"); the event code itself is unchanged and stays the sentence's tooltip (and the audit log's
 * filter), and a code without a sentence shows as it is. A refusal or failure carries its outcome. No access, empty, error and loading
 * have their own states.
 */
import Link from "next/link";
import type { AuditEventItem } from "@dream/contracts";
import { relativeTime } from "../../lib/format";
import { auditPhrase } from "../../lib/i18n/audit-phrases";
import { getAdminLocale, getTranslator } from "../../lib/i18n/server";
import type { Translate } from "../../lib/i18n/types";
import { readRecentAudit } from "../../lib/overview-data";
import { SITE_SHORT } from "../catalog/parts";
import { Icon, type IconKey } from "../icons";
import { cx, EmptyState, ErrorState, Panel, Skeleton, StatusPill } from "../ui";

function kindOf(ev: AuditEventItem): { icon: IconKey; className: string } {
  if (ev.outcome !== "SUCCESS" || ev.action.startsWith("iam.") || ev.action.startsWith("auth."))
    return { icon: "shield", className: "bg-amber-soft text-amber-ink ring-amber/30" };
  if (/publish/.test(ev.action))
    return { icon: "publish", className: "bg-petrol-soft text-petrol-strong ring-petrol/25" };
  return { icon: "edit", className: "bg-surface-2 text-ink-2 ring-line-strong" };
}

export async function ActivityFeed({ now }: { now: Date }) {
  const [res, t, locale] = await Promise.all([
    readRecentAudit(),
    getTranslator(),
    getAdminLocale(),
  ]);
  const action =
    res.ok && res.data.items.length > 0 ? (
      <Link
        href="/audit"
        className="inline-flex items-center gap-1 text-sm font-medium text-petrol-strong hover:underline"
      >
        {t("dashboard.activity.open")}
        <Icon name="chevron" size={15} />
      </Link>
    ) : undefined;
  const siteName = new Map(res.ok ? res.data.sites.map((s) => [s.id, SITE_SHORT[s.key]]) : []);
  return (
    <Panel
      id="activity"
      title={t("dashboard.activity.title")}
      description={t("dashboard.activity.description")}
      footer={action}
      bodyClassName="pt-2"
    >
      {!res.ok ? (
        res.status === 403 ? (
          <EmptyState icon="shield" title={t("dashboard.activity.forbiddenTitle")}>
            {t("dashboard.activity.forbiddenText")}
          </EmptyState>
        ) : (
          <ErrorState title={t("dashboard.activity.errorTitle")}>
            {t("dashboard.activity.errorText")}
          </ErrorState>
        )
      ) : res.data.items.length === 0 ? (
        <EmptyState title={t("dashboard.activity.emptyTitle")}>
          {t("dashboard.activity.emptyText")}
        </EmptyState>
      ) : (
        <ol className="relative">
          {res.data.items.map((ev, i) => {
            const kind = kindOf(ev);
            const phrase = auditPhrase(ev.action, locale);
            const at = new Date(ev.occurredAt);
            const actor =
              ev.actor ??
              (ev.actorType === "USER"
                ? t("dashboard.activity.unknownActor")
                : t("dashboard.activity.system"));
            return (
              <li key={ev.id} className="relative flex gap-3.5 py-3">
                {i < res.data.items.length - 1 ? (
                  <span
                    aria-hidden="true"
                    className="absolute bottom-[-6px] left-[15px] top-[46px] w-px bg-line"
                  />
                ) : null}
                <span
                  className={cx(
                    "relative inline-flex size-8 shrink-0 items-center justify-center rounded-full ring-1 ring-inset",
                    kind.className,
                  )}
                >
                  <Icon name={kind.icon} size={15} />
                </span>
                <div className="min-w-0 flex-1 pt-1">
                  <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm text-ink-2">
                    <span className="font-medium text-ink">{actor}</span>
                    {phrase ? (
                      <span title={ev.action}>{phrase}</span>
                    ) : (
                      <code className="break-all font-mono text-xs text-ink-2">{ev.action}</code>
                    )}
                    {ev.outcome !== "SUCCESS" ? (
                      <StatusPill tone={ev.outcome === "DENIED" ? "amber" : "danger"}>
                        {t(`auditLog.outcome.${ev.outcome}`)}
                      </StatusPill>
                    ) : null}
                  </p>
                  <p className="mt-0.5 text-xs text-ink-3">
                    <time dateTime={at.toISOString()} className="tabular">
                      {relativeTime(at, now, locale)}
                    </time>
                    {" · "}
                    {ev.siteId
                      ? (siteName.get(ev.siteId) ?? t("auditLog.list.otherSite"))
                      : t("auditLog.list.platform")}
                  </p>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </Panel>
  );
}

export function ActivityFeedSkeleton({ t }: { t: Translate }) {
  return (
    <div
      className="space-y-3 rounded-2xl border border-line bg-surface p-6"
      aria-busy="true"
      aria-live="polite"
    >
      <span className="sr-only">{t("dashboard.activity.loading")}</span>
      <Skeleton className="h-5 w-40" />
      {Array.from({ length: 4 }, (_, i) => (
        <Skeleton key={i} className="h-10 w-full" />
      ))}
    </div>
  );
}
