import type { Metadata } from "next";
import Link from "next/link";
import {
  ADMIN_SITES_API,
  AdminSitesResponseSchema,
  type AdminSite,
  type SiteLocale,
} from "@dream/contracts";
import { PageHeader, SITE_SHORT } from "../../../components/catalog/parts";
import { languageLabel } from "../../../components/cms/site-languages";
import {
  AddLocaleForm,
  LocaleDefaultButton,
  LocaleEnabledButton,
  LocaleMoveButton,
} from "../../../components/sites/locale-actions";
import { LocaleCompleteness } from "../../../components/sites/locale-completeness";
import { LocaleVisibilityButton } from "../../../components/sites/locale-visibility";
import { EmptyState, ErrorState, Panel, StatusPill } from "../../../components/ui";
import type { AdminLocale } from "../../../lib/i18n/config";
import { getAdminLocale, getTranslator } from "../../../lib/i18n/server";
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
        <StatusPill tone="neutral">{t("sitesPage.locale.source")}</StatusPill>
      ) : null}
      {locale.publicDefault ? (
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

/** One language of a site: its name and state, and the changes the viewer may make. */
function LocaleRow({
  site,
  locale: l,
  canManage,
  ui,
  t,
}: {
  site: AdminSite;
  locale: SiteLocale;
  canManage: boolean;
  ui: AdminLocale;
  t: Translate;
}) {
  const siteName = SITE_SHORT[site.key];
  const order = site.locales.map((x) => x.locale);
  const hasUi = site.uiLocales.includes(l.locale);
  // A language the API did not count has no interface texts yet (shown as "–").
  const missing = site.uiMissing[l.locale] ?? Number.MAX_SAFE_INTEGER;
  const formsOpen = site.legalForms[l.locale] ?? false;
  const common = { siteId: site.id, siteName, locale: l.locale };
  const vars = { site: siteName, locale: l.locale.toUpperCase() };
  return (
    <li className="space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-28 text-ink">{languageLabel(l.locale, ui)}</span>
        <LocaleBadges locale={l} t={t} />
      </div>
      {canManage ? (
        <div className="flex flex-wrap items-center gap-1">
          <LocaleMoveButton {...common} order={order} direction="up" />
          <LocaleMoveButton {...common} order={order} direction="down" />
          {!l.isDefault && !l.publicDefault && !l.public ? (
            <LocaleEnabledButton {...common} enabled={l.enabled} />
          ) : null}
          {l.enabled && !l.isDefault && !l.publicDefault && (l.public || hasUi) ? (
            <LocaleVisibilityButton {...common} isPublic={l.public} />
          ) : null}
          {l.enabled && l.public && !l.publicDefault && hasUi ? (
            <LocaleDefaultButton {...common} />
          ) : null}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Link
          href={`/sites/${site.id}/ui-texts/${encodeURIComponent(l.locale)}`}
          className="font-medium text-petrol-strong hover:underline"
          aria-label={t("sitesPage.uiTexts.linkLabel", vars)}
        >
          {t("sitesPage.uiTexts.link")}
        </Link>
        {l.isDefault ? null : hasUi ? (
          <StatusPill tone="success">{t("sitesPage.uiTexts.complete")}</StatusPill>
        ) : (
          <StatusPill tone="amber">
            {t("sitesPage.uiTexts.missing", { count: missing >= 100000 ? "–" : missing })}
          </StatusPill>
        )}
      </div>
      {canManage && l.enabled && !l.public && !hasUi ? (
        <p className="text-xs text-ink-3">
          {t("sitesPage.visibility.noUi", { count: missing >= 100000 ? "–" : missing })}
        </p>
      ) : null}
      {l.enabled && !formsOpen ? (
        <p className="text-xs text-ink-3">{t("sitesPage.uiTexts.formsClosed")}</p>
      ) : null}
      {!l.isDefault ? <LocaleCompleteness {...common} /> : null}
    </li>
  );
}

/**
 * ADM-1 / DP-316 (roadmap A3): the sites, their domain and languages (`site:read`, platform
 * administrators). NL-1 (DP-431): with `site:manage` a non-default, enabled language can be made
 * public or hidden (step-up, audited); modules stay in the owner console.
 * ML-ADMIN-A (DP-436): with `site:manage` languages are added, opened for editing or switched off,
 * ordered and one public language is made the visitor default (each step-up, audited); the source
 * language (what translations are made from) is shown apart and is not switched here. Every
 * language but the source one shows its translation status on demand (`site:read`).
 */
export default async function SitesPage() {
  await requireStaffSession();
  const t = await getTranslator();
  const ui = await getAdminLocale();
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
              <dt className="text-ink-3">{t("sitesPage.site.sourceLanguage")}</dt>
              <dd>
                <span className="text-ink">{languageLabel(site.defaultLocale, ui)}</span>
                <p className="text-xs text-ink-3">{t("sitesPage.site.sourceHint")}</p>
              </dd>
              <dt className="text-ink-3">{t("sitesPage.site.visitorDefault")}</dt>
              <dd>
                <span className="text-ink">{languageLabel(site.publicDefaultLocale, ui)}</span>
                <p className="text-xs text-ink-3">{t("sitesPage.site.visitorDefaultHint")}</p>
              </dd>
              <dt className="text-ink-3">{t("sitesPage.site.languages")}</dt>
              <dd className="min-w-0">
                {site.locales.length ? (
                  <ul className="space-y-3">
                    {site.locales.map((l) => (
                      <LocaleRow
                        key={l.locale}
                        site={site}
                        locale={l}
                        canManage={res.data.canManage}
                        ui={ui}
                        t={t}
                      />
                    ))}
                  </ul>
                ) : (
                  <span className="text-ink-3">{t("sitesPage.site.noLanguages")}</span>
                )}
              </dd>
            </dl>
            {res.data.canManage ? (
              <div className="mt-5 border-t border-line pt-4">
                <h3 className="mb-2 text-sm font-semibold text-ink">{t("sitesPage.add.title")}</h3>
                <AddLocaleForm siteId={site.id} siteName={SITE_SHORT[site.key]} />
              </div>
            ) : null}
          </Panel>
        ))}
      </div>
    </div>
  );
}
