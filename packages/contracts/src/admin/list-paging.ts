/**
 * UX-SCALE-3 (DP-506): the shared shape of a server-paged admin list. The CMS page list
 * (UX-SCALE-1, DP-504) introduced it; every other paged list reuses the same page sizes, the same
 * `page` / `pageSize` query fields and the same `pagination` answer, so one admin pager
 * (`apps/admin/components/list-pager.tsx`) serves them all.
 *
 * - `pageSize` is one of 25 / 50 / 100 (default 25); anything else is a 400.
 * - `page` counts from 1; a page past the end answers the last page (never an empty page).
 * - `total` is the number of rows matching the search and filters; `totalPages` ≥ 1.
 */
import { z } from "zod";

export const LIST_PAGE_SIZES = [25, 50, 100] as const;
export const LIST_PAGE_SIZE_DEFAULT = 25;
/** The highest page number a list accepts (100 rows × 10 000 pages = one million rows). */
export const LIST_PAGE_MAX = 10_000;
/** The longest search text a list accepts. */
export const LIST_QUERY_MAX = 100;

/** `page` of a list query (from the address: a string). */
export const ListPageSchema = z.coerce.number().int().min(1).max(LIST_PAGE_MAX).default(1);
/** `pageSize` of a list query: 25, 50 or 100. */
export const ListPageSizeSchema = z.coerce
  .number()
  .int()
  .refine((n) => (LIST_PAGE_SIZES as readonly number[]).includes(n), "page_size")
  .default(LIST_PAGE_SIZE_DEFAULT);
/** `q` of a list query: trimmed, at most LIST_QUERY_MAX characters; empty means no search. */
export const ListSearchSchema = z.string().trim().max(LIST_QUERY_MAX).optional();

export const ListPaginationSchema = z.strictObject({
  /** The page answered (a page past the end answers the last one). */
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1),
  /** Rows matching the search and filters. */
  total: z.number().int().min(0),
  totalPages: z.number().int().min(1),
});
export type ListPagination = z.infer<typeof ListPaginationSchema>;

/**
 * The page to answer and its offset: `page` clamped to the last page of `total` rows.
 * Shared by the API services so every list clamps the same way.
 */
export function listWindow(
  total: number,
  page: number,
  pageSize: number,
): { pagination: ListPagination; skip: number } {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const answered = Math.min(Math.max(1, page), totalPages);
  return {
    pagination: { page: answered, pageSize, total, totalPages },
    skip: (answered - 1) * pageSize,
  };
}
