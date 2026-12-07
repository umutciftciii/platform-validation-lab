/**
 * ADM-1 / DP-083, UI-1 (F-08): the figures strip — live counts from GET /api/v1/admin/overview, added up over
 * the sites the viewer reads, each reading with its per-site share (BV and Corporate stay
 * visible apart). A module the viewer cannot read on any site says "No access", never 0.
 * UI-1: each reading is its own card (icon tile, figure, hint, BV/Corporate share bar); a reading
 * that needs attention keeps its amber top bar.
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
import type { IconKey } from "../icons";
import { cx, EmptyState, ErrorState, IconTile, ShareBar, Skeleton } from "../ui";

type Block = "leads" | "crm" | "products" | "content";

interface Reading {
  id: "leads" | "customers" | "tasks" | "products" | "content";
  href: string;
  icon: IconKey;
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
      icon: "inbox",
      href: "/leads",
      block: "leads",
      value: (s) => s.leads?.open ?? 0,
      hint: (sum) => t("dashboard.kpi.leads.hint", { count: n(sum((s) => s.leads?.new ?? 0)) }),
      attention: (sum) => sum((s) => s.leads?.new ?? 0) > 0,
    },
    {
      id: "customers",
      icon: "building",
      href: "/crm/companies",
      block: "crm",
      value: (s) => s.crm?.companies ?? 0,
      hint: () => t("dashboard.kpi.customers.hint"),
    },
    {
      id: "tasks",
      icon: "check",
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
      icon: "products",
      href: "/products",
      block: "products",
      value: (s) => s.products?.published ?? 0,
      hint: (sum) =>
        t("dashboard.kpi.products.hint", { listed: n(sum((s) => s.products?.listed ?? 0)) }),
    },
    {
      id: "content",
      icon: "content",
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

const GRID =
  "grid grid-cols-1 gap-4 min-[420px]:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 sm:gap-5";

function Frame({ t, children }: { t: Translate; children: ReactNode }) {
  return (
    <section aria-labelledby="kpi-title">
      <div className="mb-3 flex flex-wrap items-baseline gap-x-2">
        <h2 id="kpi-title" className="type-section-title text-ink">
          {t("dashboard.kpi.title")}
        </h2>
        <span className="text-xs text-ink-3">{t("dashboard.kpi.description")}</span>
      </div>
      {children}
    </section>
  );
}

const CARD =
  "relative flex min-w-0 flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-panel";

/** The empty and error states keep one card under the title. */
function StateCard({ children }: { children: ReactNode }) {
  return <div className="rounded-2xl border border-line bg-surface shadow-panel">{children}</div>;
}

export async function KpiStrip() {
  const [res, t, locale] = await Promise.all([readOverview(), getTranslator(), getAdminLocale()]);
  if (!res.ok) {
    return (
      <Frame t={t}>
        <StateCard>
          <ErrorState title={t("dashboard.kpi.errorTitle")}>
            {t("dashboard.kpi.errorText")}
          </ErrorState>
        </StateCard>
      </Frame>
    );
  }
  const { sites } = res.data;
  if (sites.length === 0) {
    return (
      <Frame t={t}>
        <StateCard>
          <EmptyState icon="shield" title={t("dashboard.kpi.emptyTitle")}>
            {t("dashboard.kpi.emptyText")}
          </EmptyState>
        </StateCard>
      </Frame>
    );
  }
  return (
    <Frame t={t}>
      <dl className={GRID}>
        {readings(t, locale).map((r) => {
          const readable = sites.filter((s) => s[r.block] !== null);
          const sum = (f: (s: OverviewSite) => number) =>
            readable.reduce((total, s) => total + f(s), 0);
          const label = t(`dashboard.kpi.${r.id}.label`);
          if (!readable.length) {
            return (
              <div key={r.id} className={cx(CARD, "p-5")}>
                <IconTile
                  icon={r.icon}
                  tone="neutral"
                  className="absolute right-5 top-5 opacity-60"
                />
                <dt className="type-eyebrow pr-12 text-ink-3">{label}</dt>
                <dd className="mt-3 text-sm text-ink-3">{t("dashboard.kpi.noAccess")}</dd>
              </div>
            );
          }
          const attention = r.attention?.(sum) ?? false;
          const parts = readable.map((s) => {
            const value = r.value(s);
            return {
              name: SITE_SHORT[s.key],
              value,
              display: t("dashboard.kpi.bySite", {
                site: SITE_SHORT[s.key],
                count: formatNumber(value, locale),
              }),
            };
          });
          return (
            <div
              key={r.id}
              className={cx(
                CARD,
                "transition-[box-shadow,transform] duration-150 hover:-translate-y-0.5 hover:shadow-hover motion-reduce:transition-none motion-reduce:hover:translate-y-0",
              )}
            >
              {attention ? (
                <span aria-hidden="true" className="absolute inset-x-0 top-0 h-[3px] bg-amber" />
              ) : null}
              <Link
                href={r.href}
                className="group relative flex min-w-0 flex-1 flex-col p-5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-petrol"
              >
                <IconTile
                  icon={r.icon}
                  tone={attention ? "amber" : "petrol"}
                  className="absolute right-5 top-5"
                />
                <dt
                  className={cx(
                    "type-eyebrow pr-12 leading-snug",
                    attention ? "text-amber-ink" : "text-ink-3",
                  )}
                >
                  {label}
                </dt>
                <dd className="mt-3 flex min-w-0 flex-1 flex-col">
                  <span className="type-stat text-ink">{formatNumber(sum(r.value), locale)}</span>
                  <span className="mt-1 text-xs text-ink-2">{r.hint(sum)}</span>
                  <div className="mt-auto pt-4">
                    <ShareBar
                      parts={parts}
                      label={t("dashboard.kpi.shareLabel", {
                        parts: parts.map((p) => p.display).join(", "),
                      })}
                    />
                  </div>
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
      <div className={GRID} aria-busy="true" aria-live="polite">
        <span className="sr-only">{t("dashboard.kpi.loading")}</span>
        {Array.from({ length: 5 }, (_, i) => (
          <div key={i} className={cx(CARD, "space-y-3 p-5")}>
            <div className="flex items-start justify-between">
              <Skeleton className="h-3 w-24" />
              <Skeleton className="size-10 rounded-lg" />
            </div>
            <Skeleton className="h-8 w-16" />
            <Skeleton className="h-3 w-32" />
            <Skeleton className="h-1.5 w-full" />
          </div>
        ))}
      </div>
    </Frame>
  );
}
