/**
 * UX-SCALE (DP-504): URL state of a server-paged list — page and page size read from the address
 * (anything unexpected falls back to the default, never an error), and the page numbers a pager
 * shows (first, last and the pages around the current one, gaps as null).
 */
export const LIST_PAGE_SIZES = [25, 50, 100] as const;
export type ListPageSize = (typeof LIST_PAGE_SIZES)[number];
export const LIST_PAGE_SIZE_DEFAULT: ListPageSize = 25;
const PAGE_MAX = 10_000;

type Params = Record<string, string | string[] | undefined>;

const one = (params: Params, key: string): string | undefined => {
  const v = params[key];
  return typeof v === "string" ? v : undefined;
};

export function readPage(params: Params): number {
  const raw = one(params, "page");
  if (raw === undefined || !/^\d{1,5}$/.test(raw)) return 1;
  const n = Number(raw);
  return n >= 1 && n <= PAGE_MAX ? n : 1;
}

export function readPageSize(params: Params): ListPageSize {
  const n = Number(one(params, "pageSize"));
  return (LIST_PAGE_SIZES as readonly number[]).includes(n)
    ? (n as ListPageSize)
    : LIST_PAGE_SIZE_DEFAULT;
}

/** A value of a closed set from the address, or the fallback. */
export function readChoice<T extends string>(
  params: Params,
  key: string,
  allowed: readonly T[],
  fallback: T,
): T;
export function readChoice<T extends string>(
  params: Params,
  key: string,
  allowed: readonly T[],
): T | undefined;
export function readChoice<T extends string>(
  params: Params,
  key: string,
  allowed: readonly T[],
  fallback?: T,
): T | undefined {
  const v = one(params, key);
  return v !== undefined && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
}

/** A trimmed search text from the address (at most `max` characters), or "". */
export function readSearch(params: Params, key = "q", max = 100): string {
  return (one(params, key) ?? "").trim().slice(0, max);
}

/**
 * The page numbers of a pager: always the first and the last, `around` pages on each side of
 * the current one, null for a gap. `pageWindow(6, 20)` → [1, null, 5, 6, 7, null, 20].
 */
export function pageWindow(current: number, total: number, around = 1): (number | null)[] {
  const pages = new Set<number>([1, total]);
  for (let p = current - around; p <= current + around; p++) {
    if (p >= 1 && p <= total) pages.add(p);
  }
  const sorted = [...pages].sort((a, b) => a - b);
  const out: (number | null)[] = [];
  for (const p of sorted) {
    const prev = out[out.length - 1];
    if (typeof prev === "number" && p - prev === 2) out.push(p - 1);
    else if (typeof prev === "number" && p - prev > 2) out.push(null);
    out.push(p);
  }
  return out;
}
