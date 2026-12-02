/**
 * ML-ADMIN-A (DP-436): the content completeness of one language of a site.
 *
 * Nothing new is modelled: the units are exactly those an ML-13 package of the language holds
 * (`exportCms` + `exportCatalog`, so the inventory a translator gets and the one the admin counts
 * never differ), the outdated states come from the existing translation states (CMS: the source
 * revision a translation was made from, `translationsOf`; catalogue: the stored source hashes,
 * `localeView`), and the review counts from the NL-1 review marks. Read only.
 *
 * A unit is
 *  - `missing` when the language has no text for it;
 *  - `outdated` when it has one but the entity's translation state says the source changed after
 *    it was made (the whole entity: a CMS group, a listing's texts or its SEO texts, a category, a
 *    specification name, an image alt text);
 *  - `current` otherwise.
 * `reviewPending` / `reviewed` count the AI-draft marks of units that exist (any state).
 */
import type {
  CompletenessCounts,
  CompletenessKind,
  SiteLocale,
  TranslationUnit,
} from "@dream/contracts";
import { localeView, loadProductTextRows } from "../catalog/translation-state.js";
import type { CmsDb } from "../cms/cms-content.js";
import { translationsOf } from "../cms/translations.js";
import { exportCatalog } from "./catalog-part.js";
import { exportCms, type CmsEnv } from "./cms-part.js";

export const COMPLETENESS_KINDS: readonly CompletenessKind[] = [
  "cms",
  "listing",
  "category",
  "spec",
  "image",
];

const SEO_FIELD = /^seo\./;

export interface CompletenessInput {
  siteId: string;
  siteKey?: CmsEnv["siteKey"];
  locales: SiteLocale[];
  sourceLocale: string;
  locale: string;
  keepsOldAddress: boolean;
}

export interface Completeness {
  totals: CompletenessCounts;
  kinds: { kind: CompletenessKind; counts: CompletenessCounts }[];
  percent: number;
}

const zero = (): CompletenessCounts => ({
  total: 0,
  current: 0,
  outdated: 0,
  missing: 0,
  reviewPending: 0,
  reviewed: 0,
});

/** Pure: the counts of `units` given the outdated entities and the review marks. */
export function countCompleteness(
  units: readonly Pick<TranslationUnit, "key" | "kind" | "current">[],
  outdated: ReadonlySet<string>,
  marks: ReadonlyMap<string, boolean>,
): Completeness {
  const byKind = new Map<CompletenessKind, CompletenessCounts>(
    COMPLETENESS_KINDS.map((k) => [k, zero()]),
  );
  const totals = zero();
  for (const u of units) {
    const c = byKind.get(u.kind);
    if (!c) continue;
    const [, entity = "", field = ""] = u.key.split(":");
    const scope =
      u.kind === "listing" ? `${entity}:${SEO_FIELD.test(field) ? "seo" : "texts"}` : entity;
    const state =
      u.current === null ? "missing" : outdated.has(`${u.kind}:${scope}`) ? "outdated" : "current";
    for (const t of [c, totals]) {
      t.total += 1;
      t[state] += 1;
    }
    const reviewed = marks.get(u.key);
    if (reviewed !== undefined && u.current !== null) {
      for (const t of [c, totals]) t[reviewed ? "reviewed" : "reviewPending"] += 1;
    }
  }
  return {
    totals,
    kinds: COMPLETENESS_KINDS.map((kind) => ({ kind, counts: byKind.get(kind)! })),
    percent: totals.total === 0 ? 100 : Math.floor((totals.current / totals.total) * 100),
  };
}

/** The completeness of `input.locale` on its site, read through `db` (platform rows included). */
export async function completenessOf(db: CmsDb, input: CompletenessInput): Promise<Completeness> {
  const env: CmsEnv = {
    siteId: input.siteId,
    site: { locale: input.sourceLocale, locales: input.locales },
    defaultLocale: input.sourceLocale,
    targetLocale: input.locale,
    keepsOldAddress: input.keepsOldAddress,
    siteKey: input.siteKey,
  };
  const cms = await exportCms(db, env);
  const catalog = await exportCatalog(db, env);
  const units = [...cms.units, ...catalog];
  const outdated = new Set<string>();

  // CMS: a group whose page in the language was made from an older source revision.
  const groups = cms.pages.filter((p) => p.targetPageId !== null).map((p) => p.groupId);
  if (groups.length) {
    const states = await translationsOf(
      db,
      { id: input.siteId, locale: input.sourceLocale, locales: input.locales },
      groups,
    );
    for (const [groupId, list] of states) {
      if (list.some((t) => t.locale === input.locale && t.outdated)) outdated.add(`cms:${groupId}`);
    }
  }

  // Catalogue: the translation states of every product listed on the site.
  if (catalog.length) {
    const listings = await db.productSiteListing.findMany({
      where: { siteId: input.siteId },
      select: { id: true, productId: true },
    });
    for (const l of listings) {
      const rows = await loadProductTextRows(db, l.productId, input.siteId, input.locales);
      if (!rows) continue;
      const v = localeView(rows, input.locale);
      if (v.listing?.state === "OUTDATED") outdated.add(`listing:${l.id}:texts`);
      if (v.listing?.seoState === "OUTDATED") outdated.add(`listing:${l.id}:seo`);
      if (v.category?.state === "OUTDATED" && rows.category) {
        outdated.add(`category:${rows.category.id}`);
      }
      for (const s of v.specs) if (s.state === "OUTDATED") outdated.add(`spec:${s.definitionId}`);
      for (const i of v.images) if (i.state === "OUTDATED") outdated.add(`image:${i.id}`);
    }
  }

  const marks = new Map<string, boolean>();
  const rows = await db.translationReviewMark.findMany({
    where: { siteId: input.siteId, locale: input.locale },
    select: { unitKey: true, reviewedAt: true },
  });
  for (const m of rows) marks.set(m.unitKey, m.reviewedAt !== null);
  return countCompleteness(units, outdated, marks);
}
