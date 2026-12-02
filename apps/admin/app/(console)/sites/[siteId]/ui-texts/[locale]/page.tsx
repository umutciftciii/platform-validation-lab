import type { Metadata } from "next";
import Link from "next/link";
import { UiTextsResponseSchema, adminSiteUiTextsApi } from "@dream/contracts";
import { PageHeader, SITE_SHORT } from "../../../../../../components/catalog/parts";
import { languageLabel } from "../../../../../../components/cms/site-languages";
import { UiTextsEditor } from "../../../../../../components/sites/ui-texts-editor";
import { EmptyState, ErrorState, Panel, StatusPill } from "../../../../../../components/ui";
import { getAdminLocale, getTranslator } from "../../../../../../lib/i18n/server";
import { serverRead } from "../../../../../../lib/server-api";
import { requireStaffSession } from "../../../../../../lib/server-session";

type Params = Promise<{ siteId: string; locale: string }>;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return { title: t("sitesPage.uiTexts.link") };
}

/**
 * ML-ADMIN-B (DP-437 B10): Sites > Interface texts of one language. Reading needs `content:read`
 * on the site (or `site:read`); editing `site:manage` with a fresh MFA (the API decides). Export
 * and import of every text at once is a translation package (Translations, part "Interface").
 */
export default async function UiTextsPage({ params }: { params: Params }) {
  await requireStaffSession();
  const { siteId, locale } = await params;
  const t = await getTranslator();
  const ui = await getAdminLocale();
  const res = await serverRead(adminSiteUiTextsApi(siteId, locale), UiTextsResponseSchema);
  const back = { href: "/sites", label: t("uiTextsPage.page.back") };
  if (!res.ok) {
    return (
      <div className="space-y-8">
        <PageHeader icon="sites" title={t("sitesPage.uiTexts.link")} back={back} />
        <div className="rounded-2xl border border-dashed border-line-strong bg-surface">
          {res.status === 403 ? (
            <EmptyState icon="shield" title={t("uiTextsPage.page.forbiddenTitle")}>
              {t("uiTextsPage.page.forbiddenBody")}
            </EmptyState>
          ) : (
            <ErrorState title={t("uiTextsPage.page.errorTitle")}>
              {t("uiTextsPage.page.errorBody")}
            </ErrorState>
          )}
        </div>
      </div>
    );
  }
  const d = res.data;
  const siteName = SITE_SHORT[d.site.key as keyof typeof SITE_SHORT] ?? d.site.name;
  const totals = d.totals;
  return (
    <div className="space-y-6 sm:space-y-8">
      <PageHeader
        icon="sites"
        title={t("uiTextsPage.page.title", { site: siteName, locale: languageLabel(d.locale, ui) })}
        description={t("uiTextsPage.page.description")}
        back={back}
      />
      <Panel title={languageLabel(d.locale, ui)}>
        <div className="space-y-2 text-sm">
          {d.isSource ? (
            <p className="text-ink-3">{t("uiTextsPage.summary.source")}</p>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-ink">
                  {t("uiTextsPage.summary.percent", { percent: totals.percent })}
                </span>
                <StatusPill tone="neutral">
                  {t("uiTextsPage.summary.total", { count: totals.total })}
                </StatusPill>
                <StatusPill tone={totals.missing ? "amber" : "success"}>
                  {t("uiTextsPage.summary.missing", { count: totals.missing })}
                </StatusPill>
                <StatusPill tone={totals.outdated ? "amber" : "neutral"}>
                  {t("uiTextsPage.summary.outdated", { count: totals.outdated })}
                </StatusPill>
                <StatusPill tone="success">
                  {t("uiTextsPage.summary.current", { count: totals.current })}
                </StatusPill>
              </div>
              <div
                className="h-2 w-full max-w-md overflow-hidden rounded-full bg-surface-2"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={totals.percent}
                aria-label={t("uiTextsPage.summary.percent", { percent: totals.percent })}
              >
                <div className="h-full bg-petrol" style={{ width: `${totals.percent}%` }} />
              </div>
              <p className="text-ink-3">
                {totals.missing
                  ? t("uiTextsPage.summary.gateClosed")
                  : t("uiTextsPage.summary.gateOpen")}
              </p>
              {totals.formMissing ? (
                <p className="text-ink-3">
                  {t("uiTextsPage.summary.formMissing", { count: totals.formMissing })}
                </p>
              ) : null}
              <p className="text-ink-3">
                {d.legalFormsPublished
                  ? t("uiTextsPage.summary.legalOpen")
                  : t("uiTextsPage.summary.legalClosed")}
              </p>
              <Link
                href={`/translations?site=${d.site.id}&locale=${encodeURIComponent(d.locale)}`}
                className="inline-block font-medium text-petrol-strong hover:underline"
              >
                {t("uiTextsPage.summary.packages")}
              </Link>
            </>
          )}
        </div>
      </Panel>
      <Panel title={t("sitesPage.uiTexts.link")}>
        <UiTextsEditor
          siteId={d.site.id}
          locale={d.locale}
          isSource={d.isSource}
          canEdit={d.permissions.edit}
          initialRows={d.rows}
          initialTotals={totals}
        />
      </Panel>
    </div>
  );
}
