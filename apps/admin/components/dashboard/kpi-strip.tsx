/**
 * ADM-1 / DP-083: the figures strip — live counts from GET /api/v1/admin/overview, added up over
 * the sites the viewer reads, each reading with its per-site share (BV and Corporate stay
 * visible apart). A module the viewer cannot read on any site says "No access", never 0.
 */
import Link from "next/link";
import type { ReactNode } from "react";
import type { OverviewSite } from "@dream/contracts";
import { formatNumber } from "../../lib/format";
import type { AdminLocale } from "../../lib/i18n/config";
import { getAdminLocale, getTranslator } from "../../lib/i18n/server";
import type { Translate } from "../../lib/i18n/types";
import { readOverview } from "../../lib/overview-data";
import { SITE_SHORT } from "../catalog/parts";
import { cx, EmptyState, ErrorState, Skeleton } from "../ui";

type Block = "leads" | "crm" | "products" | "content";

interface Reading {
  id: "leads" | "customers" | "tasks" | "products" | "content";
  href: string;
  block: Block;
  value: (s: OverviewSite) => number;
  hint: (sum: (f: (s: OverviewSite) => number) => number) => string;
  attention?: (sum: (f: (s: OverviewSite) => number) => number) => boolean;
}

function readings(t: Translate, locale: AdminLocale): Reading[] {
  const n = (v: number) => formatNumber(v, locale);
  return [
    {
      id: "leads",
      href: "/leads",
      block: "leads",
      value: (s) => s.leads?.open ?? 0,
      hint: (sum) => t("dashboard.kpi.leads.hint", { count: n(sum((s) => s.leads?.new ?? 0)) }),
      attention: (sum) => sum((s) => s.leads?.new ?? 0) > 0,
    },
    {
      id: "customers",
      href: "/crm/companies",
      block: "crm",
      value: (s) => s.crm?.companies ?? 0,
      hint: () => t("dashboard.kpi.customers.hint"),
    },
    {
      id: "tasks",
      href: "/crm/tasks",
      block: "crm",
      value: (s) => s.crm?.openTasks ?? 0,
      hint: (sum) =>
        t("dashboard.kpi.tasks.hint", {
          overdue: n(sum((s) => s.crm?.overdueTasks ?? 0)),
          mine: n(sum((s) => s.crm?.myOpenTasks ?? 0)),
        }),
      attention: (sum) => sum((s) => s.crm?.overdueTasks ?? 0) > 0,
    },
    {
      id: "products",
      href: "/products",
      block: "products",
      value: (s) => s.products?.published ?? 0,
      hint: (sum) =>
        t("dashboard.kpi.products.hint", { listed: n(sum((s) => s.products?.listed ?? 0)) }),
    },
    {
      id: "content",
      href: "/content",
      block: "content",
      value: (s) => s.content?.pagesPublished ?? 0,
      hint: (sum) =>
        t("dashboard.kpi.content.hint", {
          pages: n(sum((s) => s.content?.pages ?? 0)),
          news: n(sum((s) => s.content?.newsPublished ?? 0)),
        }),
    },
  ];
}

function Frame({ t, children }: { t: Translate; children: ReactNode }) {
  return (
    <section
      aria-labelledby="kpi-title"
      className="overflow-hidden rounded-2xl border border-line bg-surface shadow-panel"
    >
      <div className="flex flex-wrap items-baseline gap-x-2 border-b border-line px-5 py-3 sm:px-6">
        <h2 id="kpi-title" className="text-sm font-semibold text-ink">
          {t("dashboard.kpi.title")}
        </h2>
        <span className="text-xs text-ink-3">{t("dashboard.kpi.description")}</span>
      </div>
      {children}
    </section>
  );
}

export async function KpiStrip() {
  const [res, t, locale] = await Promise.all([readOverview(), getTranslator(), getAdminLocale()]);
  if (!res.ok) {
    return (
      <Frame t={t}>
        <ErrorState title={t("dashboard.kpi.errorTitle")}>
          {t("dashboard.kpi.errorText")}
        </ErrorState>
      </Frame>
    );
  }
  const { sites } = res.data;
  if (sites.length === 0) {
    return (
      <Frame t={t}>
        <EmptyState icon="shield" title={t("dashboard.kpi.emptyTitle")}>
          {t("dashboard.kpi.emptyText")}
        </EmptyState>
      </Frame>
    );
  }
  return (
    <Frame t={t}>
      <dl className="grid grid-cols-1 gap-px bg-line min-[420px]:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
        {readings(t, locale).map((r) => {
          const readable = sites.filter((s) => s[r.block] !== null);
          const sum = (f: (s: OverviewSite) => number) =>
            readable.reduce((total, s) => total + f(s), 0);
          const label = t(`dashboard.kpi.${r.id}.label`);
          if (!readable.length) {
            return (
              <div key={r.id} className="flex min-w-0 flex-col bg-surface px-4 py-4 sm:px-6">
                <dt className="type-eyebrow text-ink-3">{label}</dt>
                <dd className="mt-2 text-sm text-ink-3">{t("dashboard.kpi.noAccess")}</dd>
              </div>
            );
          }
          const attention = r.attention?.(sum) ?? false;
          return (
            <div key={r.id} className="relative flex min-w-0 flex-col bg-surface">
              {attention ? (
                <span aria-hidden="true" className="absolute inset-x-0 top-0 h-[3px] bg-amber" />
              ) : null}
              <Link
                href={r.href}
                className="group flex min-w-0 flex-1 flex-col px-4 py-4 hover:bg-surface-2/60 sm:px-6"
              >
                <dt
                  className={cx(
                    "type-eyebrow leading-snug",
                    attention ? "text-amber-ink" : "text-ink-3",
                  )}
                >
                  {label}
                </dt>
                <dd className="mt-2 flex min-w-0 flex-col">
                  <span className="type-display tabular text-[2rem] font-semibold text-ink">
                    {formatNumber(sum(r.value), locale)}
                  </span>
                  <span className="mt-1 text-xs text-ink-2">{r.hint(sum)}</span>
                  <span className="mt-2 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-ink-3">
                    {readable.map((s) => (
                      <span key={s.id} className="tabular">
                        {t("dashboard.kpi.bySite", {
                          site: SITE_SHORT[s.key],
                          count: formatNumber(r.value(s), locale),
                        })}
                      </span>
                    ))}
                  </span>
                </dd>
              </Link>
            </div>
          );
        })}
      </dl>
    </Frame>
  );
}

export function KpiStripSkeleton({ t }: { t: Translate }) {
  return (
    <Frame t={t}>
      <div
        className="grid grid-cols-1 gap-px bg-line min-[420px]:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5"
        aria-busy="true"
        aria-live="polite"
      >
        <span className="sr-only">{t("dashboard.kpi.loading")}</span>
        {Array.from({ length: 5 }, (_, i) => (
          <div key={i} className="space-y-3 bg-surface px-4 py-4 sm:px-6">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-8 w-16" />
            <Skeleton className="h-3 w-32" />
          </div>
        ))}
      </div>
    </Frame>
  );
}
