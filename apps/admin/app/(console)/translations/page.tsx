import type { Metadata } from "next";
import {
  AI_API,
  AiOverviewResponseSchema,
  CatalogContextResponseSchema,
  CategoryTranslationListResponseSchema,
  CmsContextResponseSchema,
  TRANSLATION_REVIEW_API,
  TranslationReviewResponseSchema,
  type SiteLocale,
  type TranslationReviewResponse,
} from "@dream/contracts";
import { PageHeader } from "../../../components/catalog/parts";
import { Icon } from "../../../components/icons";
import { AiTranslationPanel } from "../../../components/translations/ai-translation-panel";
import { ReviewPanel } from "../../../components/translations/review-panel";
import { TranslationWorkspace } from "../../../components/translations/translation-workspace";
import { EmptyState, ErrorState } from "../../../components/ui";
import { getTranslator } from "../../../lib/i18n/server";
import { serverRead } from "../../../lib/server-api";
import { requireStaffSession } from "../../../lib/server-session";
import type { TranslationSite } from "../../../lib/translation-packages";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return { title: t("translationPackages.metaTitle") };
}

/** The languages a package can be exported for: enabled, not the default (ML-13a `env`). */
function targetsOf(locales: readonly SiteLocale[]) {
  return locales
    .filter((l) => l.enabled && !l.isDefault)
    .map((l) => ({ locale: l.locale, public: l.public }));
}

/**
 * ML-13b (DP-244): Admin > Translations. The sites come from the CMS context (`content:read`,
 * with their languages) and the catalogue context (`product:read`, `product:edit`); a site the
 * user reads only in the catalogue gets its languages from the category translations route (any
 * valid tag answers with the site's language list). The client part exports, checks and imports;
 * the API decides every permission and unit (ML-13a). NL-1 (DP-431): above them, the AI drafts
 * of each target language that wait for a human review. ML-ADMIN-C (DP-438): below those, the AI
 * translation of the missing texts (when AI is on and the user holds ai:invoke).
 */
export default async function TranslationsPage() {
  const session = await requireStaffSession();
  const t = await getTranslator();
  const [cms, catalog] = await Promise.all([
    serverRead("/api/v1/admin/cms/context", CmsContextResponseSchema),
    serverRead("/api/v1/admin/catalog/context", CatalogContextResponseSchema),
  ]);
  const header = (
    <PageHeader
      icon="translate"
      title={t("translationPackages.title")}
      description={t("translationPackages.description")}
    />
  );
  if (!cms.ok && !catalog.ok) {
    return (
      <div className="space-y-6 sm:space-y-8">
        {header}
        <ErrorState title={t("translationPackages.loadError")}>
          {t("translationPackages.tryAgain")}
        </ErrorState>
      </div>
    );
  }
  const cmsSites = cms.ok ? cms.data.sites : [];
  const catalogSites = catalog.ok ? catalog.data.sites : [];
  const ids = [...new Set([...cmsSites, ...catalogSites].map((s) => s.id))];
  const sites: TranslationSite[] = [];
  for (const id of ids) {
    const c = cmsSites.find((s) => s.id === id);
    const p = catalogSites.find((s) => s.id === id);
    let locales = c?.locales ?? [];
    if (!c && p) {
      const list = await serverRead(
        `/api/v1/admin/catalog/sites/${p.id}/categories/translations?locale=en`,
        CategoryTranslationListResponseSchema,
      );
      locales = list.ok ? list.data.locales : [];
    }
    const def = locales.find((l) => l.isDefault)?.locale ?? c?.locale;
    const base = c ?? p;
    if (!def || !base) continue;
    sites.push({
      id,
      key: base.key,
      name: base.name,
      sourceLocale: def,
      targets: targetsOf(locales),
      // ML-ADMIN-B (DP-437): interface texts with the site's content:read; legal texts with
      // legal_text:edit or :publish (the API decides again on export and import).
      read: {
        cms: Boolean(c),
        catalog: Boolean(p),
        ui: Boolean(c),
        legal: session.features?.legalTexts === true,
      },
    });
  }

  // NL-1 (DP-431): the AI drafts waiting for review, per site and target language.
  const reviews: { name: string; review: TranslationReviewResponse }[] = [];
  for (const site of sites) {
    for (const target of site.targets) {
      const q = new URLSearchParams({ siteId: site.id, locale: target.locale });
      const res = await serverRead(
        `${TRANSLATION_REVIEW_API}?${q}`,
        TranslationReviewResponseSchema,
      );
      if (res.ok && res.data.counts.pending + res.data.counts.reviewed > 0) {
        reviews.push({ name: site.name, review: res.data });
      }
    }
  }

  // ML-ADMIN-C (DP-438): AI translation of missing texts, when AI is on (the overview is a 404
  // while it is off) and the user may start AI operations (ai:invoke).
  const ai =
    sites.length > 0 ? await serverRead(`${AI_API}/overview`, AiOverviewResponseSchema) : null;
  const aiPanel =
    ai?.ok && ai.data.permissions.invoke ? (
      <AiTranslationPanel
        sites={sites}
        readiness={{ callsPossible: ai.data.callsPossible, blockers: ai.data.blockers }}
        userId={session.user.id}
      />
    ) : null;

  return (
    <div className="space-y-6 sm:space-y-8">
      {header}
      {reviews.map((r) => (
        <ReviewPanel
          key={`${r.review.siteId}-${r.review.locale}`}
          siteName={r.name}
          review={r.review}
        />
      ))}
      {aiPanel}
      <p className="flex items-start gap-2 rounded-xl bg-surface-2 px-4 py-3 text-sm text-ink-2 ring-1 ring-inset ring-line">
        <Icon name="shield" size={16} className="mt-0.5 shrink-0 text-ink-3" />
        <span>{t("translationPackages.rulesNote")}</span>
      </p>
      {sites.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-line-strong bg-surface">
          <EmptyState icon="shield" title={t("translationPackages.noAccessTitle")}>
            {t("translationPackages.noAccessText")}
          </EmptyState>
        </div>
      ) : (
        <TranslationWorkspace sites={sites} />
      )}
    </div>
  );
}
