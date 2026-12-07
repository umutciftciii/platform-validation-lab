/**
 * ADM-1 / DP-083: each site on its own — the figures of GET /api/v1/admin/overview per site, only
 * the blocks the viewer reads there (BV and Corporate are never mixed). The strip above shows the
 * empty and error states; this panel then shows nothing. UI-1 (F-13): each site is a header (icon
 * tile, name, domain) over small boxes, one per figure; every figure of before is kept.
 */
import type { OverviewSite } from "@dream/contracts";
import { formatNumber } from "../../lib/format";
import { getAdminLocale, getTranslator } from "../../lib/i18n/server";
import type { Translate } from "../../lib/i18n/types";
import { readOverview } from "../../lib/overview-data";
import { SITE_SHORT } from "../catalog/parts";
import { IconTile, Panel, Skeleton } from "../ui";

export async function SiteStatusPanel() {
  const [res, t, locale] = await Promise.all([readOverview(), getTranslator(), getAdminLocale()]);
  if (!res.ok || res.data.sites.length === 0) return null;
  const n = (v: number) => formatNumber(v, locale);
  const rows = (s: OverviewSite): [string, string][] => [
    ...(s.content
      ? ([
          [
            t("dashboard.sites.pages"),
            t("dashboard.sites.pagesValue", {
              published: n(s.content.pagesPublished),
              total: n(s.content.pages),
            }),
          ],
          [
            t("dashboard.sites.news"),
            t("dashboard.sites.newsValue", {
              published: n(s.content.newsPublished),
              total: n(s.content.news),
            }),
          ],
        ] as [string, string][])
      : []),
    ...(s.products
      ? ([
          [
            t("dashboard.sites.products"),
            t("dashboard.sites.productsValue", {
              published: n(s.products.published),
              listed: n(s.products.listed),
            }),
          ],
        ] as [string, string][])
      : []),
    ...(s.leads
      ? ([
          [
            t("dashboard.sites.leads"),
            t("dashboard.sites.leadsValue", { open: n(s.leads.open), new: n(s.leads.new) }),
          ],
        ] as [string, string][])
      : []),
    ...(s.crm
      ? ([
          [t("dashboard.sites.customers"), n(s.crm.companies)],
          [
            t("dashboard.sites.tasks"),
            t("dashboard.sites.tasksValue", {
              open: n(s.crm.openTasks),
              overdue: n(s.crm.overdueTasks),
            }),
          ],
        ] as [string, string][])
      : []),
  ];
  return (
    <Panel
      id="sites"
      title={t("dashboard.sites.title")}
      description={t("dashboard.sites.description")}
      bodyClassName="pt-1"
    >
      <ul className="space-y-4 [&>li+li]:border-t [&>li+li]:border-line [&>li+li]:pt-4">
        {res.data.sites.map((site) => (
          <li key={site.id}>
            <div className="flex items-center gap-3">
              <IconTile icon="sites" size="sm" />
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-ink">{SITE_SHORT[site.key]}</p>
                {site.primaryDomain ? (
                  <p className="truncate text-xs text-ink-3">{site.primaryDomain}</p>
                ) : null}
              </div>
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-2">
              {rows(site).map(([label, value]) => (
                <div key={label} className="min-w-0 rounded-lg bg-surface-2 px-3 py-2.5">
                  <dt className="type-eyebrow truncate text-ink-3">{label}</dt>
                  <dd className="tabular mt-1 text-xs leading-snug text-ink">{value}</dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

export function SiteStatusSkeleton({ t }: { t: Translate }) {
  return (
    <div
      className="space-y-3 rounded-2xl border border-line bg-surface p-6"
      aria-busy="true"
      aria-live="polite"
    >
      <span className="sr-only">{t("dashboard.sites.loading")}</span>
      <Skeleton className="h-5 w-24" />
      {Array.from({ length: 2 }, (_, i) => (
        <Skeleton key={i} className="h-20 w-full" />
      ))}
    </div>
  );
}
