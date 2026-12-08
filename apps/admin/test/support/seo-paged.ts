// UX-SCALE-3 (DP-506): the SEO overview reads one page of rows
// (`/overview?filter=…&sort=…&page=…&pageSize=…[&q=…]`). The SEO suites keep their whole-list
// fixture (`/overview`); this answers the paged read from it the way the API does — searched
// (name, address or SEO title), counted per filter, filtered, sorted, one page with the total.
import {
  SEO_OVERVIEW_FILTERS,
  seoNeedsAttention,
  seoOverviewMatches,
  type SeoOverviewFilter,
  type SeoOverviewItem,
} from "@dream/contracts";

const fold = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase();
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The fixture key and the paged answer for `path`, or null when `path` is not a paged read. */
export function seoPagedRead(
  path: string,
  has: (key: string) => boolean,
  get: (key: string) => unknown,
): { key: string; value: unknown } | null {
  const m = /^(.*\/overview)\?(.*)$/.exec(path);
  if (!m) return null;
  const q = new URLSearchParams(m[2]);
  if (!q.has("page") && !q.has("pageSize")) return null;
  const key = m[1]!;
  if (!has(key)) return { key, value: undefined };
  const raw = get(key);
  if (typeof raw !== "object" || raw === null || !("items" in raw)) return { key, value: raw };
  const all = (raw as { items: SeoOverviewItem[] }).items;
  const needle = fold((q.get("q") ?? "").trim());
  const searched = needle
    ? all.filter((i) => [i.name, i.path, i.title ?? ""].some((v) => fold(v).includes(needle)))
    : all;
  const counts = {
    all: searched.length,
    attention: searched.filter(seoNeedsAttention).length,
    noindex: searched.filter((i) => i.noindex).length,
    pending: searched.filter((i) => i.pendingChanges || !i.live).length,
    products: searched.filter((i) => i.source === "product").length,
    pages: searched.filter((i) => i.source === "cms").length,
    inSitemap: searched.filter((i) => i.inSitemap).length,
  };
  const wanted = q.get("filter") ?? "all";
  const filter = (SEO_OVERVIEW_FILTERS as readonly string[]).includes(wanted)
    ? (wanted as SeoOverviewFilter)
    : "all";
  const rows = searched.filter((i) => seoOverviewMatches(i, filter));
  const sort = q.get("sort") ?? "default";
  rows.sort((x, y) => {
    const tail = cmp(x.source, y.source) || cmp(x.id, y.id);
    if (sort === "name") return cmp(fold(x.name), fold(y.name)) || cmp(x.path, y.path) || tail;
    if (sort === "path") return cmp(x.path, y.path) || tail;
    return cmp(x.source, y.source) || cmp(x.path, y.path) || cmp(x.name, y.name) || cmp(x.id, y.id);
  });
  const pageSize = Number(q.get("pageSize") ?? 25);
  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
  const page = Math.min(Math.max(1, Number(q.get("page") ?? 1)), totalPages);
  return {
    key,
    value: {
      ...raw,
      items: rows.slice((page - 1) * pageSize, page * pageSize),
      pagination: { page, pageSize, total: rows.length, totalPages },
      counts,
    },
  };
}
