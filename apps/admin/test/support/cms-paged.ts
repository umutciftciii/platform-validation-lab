// UX-SCALE-1 (DP-504): the content list reads one page of the list (`?type=page&…`). The
// render suites keep their whole-list fixtures (`/sites/:id/pages`); this answers the paged read
// from such a fixture the way the API does — news articles left out, searched, filtered,
// sorted, one page with the total, and the registry entries already in the CMS.
// UX-SCALE-3 (DP-506): the news list (`type=article`) as well, with its heading page.
import { CMS_ARTICLE_TEMPLATE, CMS_NEWS_INDEX_KEYS, CMS_SITE_REGISTRY } from "@dream/contracts";

interface Item {
  kind: string;
  templateKey: string;
  path: string | null;
  title: string;
  updatedAt: string;
  publication: { status: string } | null;
}
interface List {
  site: { key: string };
  items: Item[];
}

/** The fixture key and the paged answer for `path`, or null when `path` is not a paged read. */
export function pagedRead(
  path: string,
  get: (key: string) => unknown,
): { key: string; value: unknown } | null {
  const m = /^(.*\/sites\/[^/]+\/pages)\?(.*)$/.exec(path);
  if (!m) return null;
  const q = new URLSearchParams(m[2]);
  const type = q.get("type");
  if (!type) return null;
  const locale = q.get("locale");
  const key = `${m[1]}${locale ? `?locale=${locale}` : ""}`;
  const raw = get(key);
  if (raw === undefined || typeof raw !== "object" || raw === null || !("items" in raw)) {
    return { key, value: raw };
  }
  const list = raw as List;
  const isArticle = (p: Item) => p.kind === "TEMPLATE" && p.templateKey === CMS_ARTICLE_TEMPLATE;
  const text = (q.get("q") ?? "").toLowerCase();
  const kind = q.get("kind");
  const status = q.get("status");
  const rows = list.items.filter(
    (p) =>
      (type === "article" ? isArticle(p) : !isArticle(p)) &&
      (!text || p.title.toLowerCase().includes(text) || (p.path ?? "").includes(text)) &&
      (!kind || p.kind === kind) &&
      (!status ||
        (status === "draft"
          ? p.publication === null
          : p.publication?.status === status.toUpperCase())),
  );
  const sort = q.get("sort") ?? "path";
  if (sort === "title") rows.sort((a, b) => a.title.localeCompare(b.title));
  if (sort === "updated_desc") rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  if (sort === "updated_asc") rows.sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
  const pageSize = Number(q.get("pageSize") ?? 25);
  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
  const page = Math.min(Number(q.get("page") ?? 1), totalPages);
  const value: Record<string, unknown> = {
    ...list,
    items: rows.slice((page - 1) * pageSize, page * pageSize),
    pagination: { page, pageSize, total: rows.length, totalPages },
  };
  if (type === "page" && !locale) {
    const imported = new Set(
      list.items.filter((p) => p.kind !== "TEMPLATE").map((p) => p.templateKey),
    );
    const paths = new Set(list.items.map((p) => p.path));
    value["registryCovered"] = CMS_SITE_REGISTRY.filter(
      (e) =>
        e.site === list.site.key &&
        (imported.has(e.key) || (e.kind === "TEMPLATE" && paths.has(e.path))),
    ).map((e) => e.key);
  }
  if (type === "article") {
    // UX-SCALE-3 (DP-506): the news list heading page comes with the article list.
    const headingKey = CMS_NEWS_INDEX_KEYS[list.site.key as keyof typeof CMS_NEWS_INDEX_KEYS];
    value["newsIndex"] =
      list.items.find((p) => p.kind !== "TEMPLATE" && p.templateKey === headingKey) ?? null;
  }
  return { key, value };
}
