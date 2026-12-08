/**
 * DP-209: filters and notes of the admin SEO overview. Pure functions, unit-tested.
 * ML-12d (DP-243): labels and notes in the UI language (`t`); filter ids, kinds and the rules
 * behind each note are unchanged.
 */
import {
  SEO_OVERVIEW_FILTERS,
  SEO_OVERVIEW_SORTS,
  seoLocalePath,
  seoNeedsAttention,
  seoOverviewMatches,
  seoOverviewNotes,
  type SeoOverviewItem,
  type SeoOverviewSort,
  type SeoRedirectedReference,
} from "@dream/contracts";
import type { Translate } from "./i18n/types";

/**
 * ML-5: the overview lists the BV site's default language (English); its rows show the public
 * address the site renders (`/en/about-us`), stored paths stay unprefixed.
 */
export function seoPublicPath(path: string): string {
  return seoLocalePath("en", path);
}

/**
 * The overview's filters (`?filter=`); their labels are `seo.overview.filters.<id>`.
 * UX-SCALE-3 (DP-506): the API applies them (contracts `SEO_OVERVIEW_FILTERS`).
 */
export const SEO_FILTERS = SEO_OVERVIEW_FILTERS.map((id) => ({ id }));
export type SeoFilter = (typeof SEO_OVERVIEW_FILTERS)[number];

/** UX-SCALE-3 (DP-506): the sort choices of the paged list (`?sort=`, default `default`). */
export const SEO_SORTS = SEO_OVERVIEW_SORTS;
export type SeoSort = SeoOverviewSort;

export function seoFilterLabel(filter: SeoFilter, t: Translate): string {
  return t(`seo.overview.filters.${filter}`);
}

export function parseSeoFilter(value: string | string[] | undefined): SeoFilter {
  const v = Array.isArray(value) ? value[0] : value;
  return (SEO_OVERVIEW_FILTERS as readonly string[]).includes(v ?? "") ? (v as SeoFilter) : "all";
}

/** The notes of one row as codes (`seo.overview.notes.<code>`; the rules are in contracts). */
const seoNoteCodes = seoOverviewNotes;

/** Short, readable notes of one row (warnings, never errors). */
export function seoNotes(item: SeoOverviewItem, t: Translate): string[] {
  return seoNoteCodes(item).map((n) =>
    n === "canonical"
      ? t("seo.overview.notes.canonical", { path: seoPublicPath(item.canonicalPath ?? "") })
      : t(`seo.overview.notes.${n}`),
  );
}

/** A row needs attention for every note except a (valid) canonical pointing elsewhere. */
export function needsAttention(item: SeoOverviewItem): boolean {
  return seoNeedsAttention(item);
}

export function filterSeoItems(
  items: readonly SeoOverviewItem[],
  filter: SeoFilter,
): SeoOverviewItem[] {
  return items.filter((i) => seoOverviewMatches(i, filter));
}

/** Where a row is edited: the existing editors (no second SEO editor). */
export function seoEditHref(item: SeoOverviewItem, siteParam: string): string {
  return item.source === "cms"
    ? `/content/${item.id}#seo`
    : `/products/${item.id}?site=${siteParam}&tab=seo`;
}

export function seoKindLabel(kind: SeoOverviewItem["kind"], t: Translate): string {
  return t(`seo.overview.kind.${kind}`);
}

/** DP-215: the editor of a draft that points at a redirected address (canonical: its SEO panel). */
export function seoReferenceHref(ref: SeoRedirectedReference, siteParam: string): string {
  if (ref.source === "product") return `/products/${ref.itemId}?site=${siteParam}&tab=seo`;
  return ref.kind === "canonical" ? `/content/${ref.itemId}#seo` : `/content/${ref.itemId}`;
}
