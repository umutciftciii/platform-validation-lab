// UX-SCALE-1 (DP-504): the server-paged content list — the shared pager (common.pagination) and
// the content list's search, filters, empty result and folded existing pages. New English texts
// only, no change to an existing one.
export const UXS1_ADDED_KEYS = [
  "common.pagination.range",
  "common.pagination.perPage",
  "common.pagination.perPageOption.one",
  "common.pagination.perPageOption.other",
  "common.pagination.previous",
  "common.pagination.next",
  "common.pagination.page",
  "common.pagination.pageOf",
  "content.pages.list.countFiltered.one",
  "content.pages.list.countFiltered.other",
  "content.pages.list.filters.label",
  "content.pages.list.filters.search",
  "content.pages.list.filters.searchPlaceholder",
  "content.pages.list.filters.kind",
  "content.pages.list.filters.kindAll",
  "content.pages.list.filters.status",
  "content.pages.list.filters.statusAll",
  "content.pages.list.filters.statusDraft",
  "content.pages.list.filters.statusPublished",
  "content.pages.list.filters.statusUnpublished",
  "content.pages.list.filters.sort",
  "content.pages.list.filters.sortPath",
  "content.pages.list.filters.sortTitle",
  "content.pages.list.filters.sortUpdatedDesc",
  "content.pages.list.filters.sortUpdatedAsc",
  "content.pages.list.filters.apply",
  "content.pages.list.filters.clear",
  "content.pages.list.noMatchTitle",
  "content.pages.list.noMatchBody",
  "content.pages.list.pagerLabel",
  "content.pages.list.routesShow.one",
  "content.pages.list.routesShow.other",
] as const;
const UXS1_ADDED: ReadonlySet<string> = new Set(UXS1_ADDED_KEYS);
export const uxs1Added = (k: string): boolean => UXS1_ADDED.has(k);
