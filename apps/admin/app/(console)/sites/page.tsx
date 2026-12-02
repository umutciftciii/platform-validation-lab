import type { Metadata } from "next";
import { ADMIN_SITES_API, AdminSitesResponseSchema, type SiteLocale } from "@dream/contracts";
import { PageHeader, SITE_SHORT } from "../../../components/catalog/parts";
import { LocaleVisibilityButton } from "../../../components/sites/locale-visibility";
import { EmptyState, ErrorState, Panel, StatusPill } from "../../../components/ui";
import { getTranslator } from "../../../lib/i18n/server";
import type { Translate } from "../../../lib/i18n/types";
import { serverRead } from "../../../lib/server-api";
import { requireStaffSession } from "../../../lib/server-session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return { title: t("sitesPage.page.title") };
}

function LocaleBadges({ locale, t }: { locale: SiteLocale; t: Translate }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {locale.isDefault ? (
        <StatusPill tone="petrol">{t("sitesPage.locale.default")}</StatusPill>
      ) : null}
      {!locale.enabled ? (
        <StatusPill tone="neutral">{t("sitesPage.locale.disabled")}</StatusPill>
      ) : locale.public ? (
        <StatusPill tone="success">{t("sitesPage.locale.public")}</StatusPill>
      ) : (
        <StatusPill tone="amber">{t("sitesPage.locale.notPublic")}</StatusPill>
      )}
    </span>
  );
}

/**
 * ADM-1 / DP-316 (roadmap A3): the sites, their domain and languages (`site:read`, platform
 * administrators). NL-1 (DP-431): with `site:manage` a non-default, enabled language can be made
 * public or hidden (step-up, audited); modules stay in the owner console.
 */
export default async function SitesPage() {
  await requireStaffSession();
  const t = await getTranslator();
  const res = await serverRead(ADMIN_SITES_API, AdminSitesResponseSchema);
  const header = (
    <PageHeader
      icon="sites"
      title={t("sitesPage.page.title")}
      description={t("sitesPage.page.description")}
    />
  );
  if (!res.ok || res.data.sites.length === 0) {
    return (
      <div className="space-y-8">
        {header}
        <div className="rounded-2xl border border-dashed border-line-strong bg-surface">
          {res.ok ? (
            <EmptyState icon="sites" title={t("sitesPage.page.emptyTitle")} />
          ) : res.status === 403 ? (
            <EmptyState icon="shield" title={t("sitesPage.page.forbiddenTitle")}>
              {t("sitesPage.page.forbiddenBody")}
            </EmptyState>
          ) : (
            <ErrorState title={t("sitesPage.page.errorTitle")}>
              {t("sitesPage.page.errorBody")}
            </ErrorState>
          )}
        </div>
      </div>
    );
  }
  return (
    <div className="space-y-6 sm:space-y-8">
      {header}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {res.data.sites.map((site) => (
          <Panel key={site.id} id={`site-${site.key.toLowerCase()}`} title={SITE_SHORT[site.key]}>
            <dl className="grid grid-cols-1 gap-x-4 gap-y-3 text-sm sm:grid-cols-[auto_minmax(0,1fr)]">
              <dt className="text-ink-3">{t("sitesPage.site.key")}</dt>
              <dd>
                <code className="font-mono text-xs text-ink">{site.key}</code>
              </dd>
              <dt className="text-ink-3">{t("sitesPage.site.domain")}</dt>
              <dd className="min-w-0">
                <a
                  href={`https://${site.primaryDomain}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="break-all font-medium text-petrol-strong hover:underline"
                  aria-label={t("sitesPage.site.open", { domain: site.primaryDomain })}
                >
                  {site.primaryDomain}
                </a>
              </dd>
              <dt className="text-ink-3">{t("sitesPage.site.defaultLanguage")}</dt>
              <dd>
                <code className="font-mono text-xs text-ink">{site.defaultLocale}</code>
              </dd>
              <dt className="text-ink-3">{t("sitesPage.site.languages")}</dt>
              <dd>
                {site.locales.length ? (
                  <ul className="space-y-1.5">
                    {site.locales.map((l) => (
                      <li key={l.locale} className="flex flex-wrap items-center gap-2">
                        <code className="w-14 font-mono text-xs text-ink">{l.locale}</code>
                        <LocaleBadges locale={l} t={t} />
                        {res.data.canManage && l.enabled && !l.isDefault ? (
                          <LocaleVisibilityButton
                            siteId={site.id}
                            siteName={SITE_SHORT[site.key]}
                            locale={l.locale}
                            isPublic={l.public}
                          />
                        ) : null}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <span className="text-ink-3">{t("sitesPage.site.noLanguages")}</span>
                )}
              </dd>
            </dl>
          </Panel>
        ))}
      </div>
    </div>
  );
}
