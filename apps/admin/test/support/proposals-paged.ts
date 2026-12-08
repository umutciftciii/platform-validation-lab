// UX-SCALE-3 (DP-506): the company review list reads one page of proposals
// (`/proposals?siteId=…&sort=…&page=…&pageSize=…`). The render suites keep their whole-list
// fixtures (`/proposals?siteId=…`) and their product pages (`/products?siteId=…&sort=name…`);
// this answers the paged read from those fixtures the way the API does — searched (name or SKU),
// filtered (status, category), sorted, one page with the total, the status counts of the search
// and each row's category.

interface Row {
  productId: string;
  productCode: string;
  productName: string;
  status: string;
  updatedAt: string;
  [key: string]: unknown;
}
interface ProductItem {
  id: string;
  listing: { categoryName: string } | null;
}

const fold = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();

/** The fixture key and the paged answer for `path`, or null when `path` is not a paged read. */
export function proposalPagedRead(
  path: string,
  has: (key: string) => boolean,
  get: (key: string) => unknown,
): { key: string; value: unknown } | null {
  const m = /^(.*)\/proposals\?(.*)$/.exec(path);
  if (!m) return null;
  const q = new URLSearchParams(m[2]);
  if (!q.has("page") && !q.has("pageSize")) return null;
  const C = m[1]!;
  const siteId = q.get("siteId") ?? "";
  const key = `${C}/proposals?siteId=${siteId}`;
  if (!has(key)) return { key, value: undefined };
  const raw = get(key);
  if (typeof raw !== "object" || raw === null || !("proposals" in raw)) return { key, value: raw };
  const products = (category?: string): ProductItem[] | null => {
    const k = `${C}/products?siteId=${siteId}&sort=name&order=asc&page=1&pageSize=100${category ? `&categoryId=${category}` : ""}`;
    const v = get(k) as { items: ProductItem[] } | undefined;
    return v && typeof v === "object" && "items" in v ? v.items : null;
  };
  const categoryOf = new Map(
    (products() ?? []).map((p) => [p.id, p.listing?.categoryName ?? null]),
  );
  const category = q.get("category");
  const inCategory = category ? new Set((products(category) ?? []).map((p) => p.id)) : null;
  const needle = fold((q.get("q") ?? "").trim());
  const searched = (raw as { proposals: Row[] }).proposals.filter(
    (p) =>
      (!inCategory || inCategory.has(p.productId)) &&
      (!needle || fold(p.productName).includes(needle) || fold(p.productCode).includes(needle)),
  );
  const counts = { REVIEW_PENDING: 0, CHANGES_REQUESTED: 0, APPROVED: 0 } as Record<string, number>;
  for (const p of searched) counts[p.status] = (counts[p.status] ?? 0) + 1;
  const status = q.get("status");
  const rows = searched.filter((p) => !status || p.status === status);
  const sort = q.get("sort") ?? "code";
  if (sort === "name") rows.sort((a, b) => a.productName.localeCompare(b.productName));
  if (sort === "updated_desc") rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const pageSize = Number(q.get("pageSize") ?? 25);
  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
  const page = Math.min(Number(q.get("page") ?? 1), totalPages);
  return {
    key,
    value: {
      proposals: rows
        .slice((page - 1) * pageSize, page * pageSize)
        .map((p) => ({ ...p, categoryName: categoryOf.get(p.productId) ?? null })),
      counts,
      pagination: { page, pageSize, total: rows.length, totalPages },
    },
  };
}
