/**
 * UX-SCALE-3 (DP-506): the address state of the server-paged media library
 * (`/content/media?site&kind&q&sort&page&pageSize`). Pure, shared by the page (server) and the
 * library (client), which builds its filter, search and pager links from it.
 */
import { CMS_MEDIA_LIST_SORTS, type CmsMediaListSort } from "@dream/contracts";
import { readChoice, readPage, readPageSize, readSearch, type ListPageSize } from "./list-paging";

export const MEDIA_KINDS = ["image", "animation"] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];

export interface MediaListState {
  kind: MediaKind | "";
  q: string;
  sort: CmsMediaListSort;
  page: number;
  pageSize: ListPageSize;
}

type Params = Record<string, string | string[] | undefined>;

export function readMediaList(params: Params): MediaListState {
  return {
    kind: readChoice(params, "kind", MEDIA_KINDS) ?? "",
    q: readSearch(params),
    sort: readChoice(params, "sort", CMS_MEDIA_LIST_SORTS, "newest"),
    page: readPage(params),
    pageSize: readPageSize(params),
  };
}

/** The library's address for `state` (defaults left out). */
export function mediaListHref(siteParam: string, state: MediaListState): string {
  const p = new URLSearchParams({ site: siteParam });
  if (state.kind) p.set("kind", state.kind);
  if (state.q) p.set("q", state.q);
  if (state.sort !== "newest") p.set("sort", state.sort);
  if (state.page > 1) p.set("page", String(state.page));
  if (state.pageSize !== 25) p.set("pageSize", String(state.pageSize));
  return `/content/media?${p.toString()}`;
}

/** The API query of `state` (always paged). */
export function mediaListApiQuery(state: MediaListState): string {
  const p = new URLSearchParams({
    sort: state.sort,
    page: String(state.page),
    pageSize: String(state.pageSize),
  });
  if (state.kind) p.set("kind", state.kind);
  if (state.q) p.set("q", state.q);
  return p.toString();
}
