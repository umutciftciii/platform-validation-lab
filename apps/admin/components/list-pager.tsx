/**
 * UX-SCALE (DP-504): the pager of a server-paged list — the rows shown and the total, the page
 * size (25 / 50 / 100) and the pages (previous, numbers, next). Plain links: the page state lives
 * in the address, so a list works without JavaScript and keeps its place on reload and back.
 * Narrow screens show "page x of y" with previous and next instead of the numbers.
 */
import Link from "next/link";
import type { Translate } from "../lib/i18n/types";
import { LIST_PAGE_SIZES, pageWindow, type ListPageSize } from "../lib/list-paging";
import { Icon } from "./icons";
import { cx } from "./ui";

export interface ListPagination {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

const CELL =
  "inline-flex h-9 min-w-9 items-center justify-center rounded-lg px-2.5 text-sm tabular-nums transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-petrol";
const LINK = cx(
  CELL,
  "border border-line bg-surface text-ink-2 hover:border-ink-3 hover:bg-surface-2",
);
const CURRENT = cx(CELL, "border border-petrol bg-petrol-soft font-semibold text-petrol-strong");
const OFF = cx(CELL, "border border-line bg-surface text-ink-3 opacity-50");

export function ListPager({
  pagination,
  hrefFor,
  t,
  label,
}: {
  pagination: ListPagination;
  /** The address of `page` with `pageSize` and every other filter of the list kept. */
  hrefFor: (page: number, pageSize: ListPageSize) => string;
  t: Translate;
  /** Accessible name of the navigation ("Pages of the CMS page list"). */
  label: string;
}) {
  const { page, pageSize, total, totalPages } = pagination;
  const size = pageSize as ListPageSize;
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  return (
    <nav
      aria-label={label}
      className="flex flex-col gap-3 border-t border-line px-5 pt-3 text-sm sm:px-6 lg:flex-row lg:items-center lg:justify-between"
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="tabular text-ink-3">
          {t("common.pagination.range", { from, to, total })}
        </span>
        <span className="inline-flex items-center gap-1.5 text-ink-3">
          <span>{t("common.pagination.perPage")}</span>
          {LIST_PAGE_SIZES.map((n) =>
            n === size ? (
              <span key={n} className={CURRENT} aria-current="true">
                {n}
              </span>
            ) : (
              <Link
                key={n}
                href={hrefFor(1, n)}
                className={LINK}
                aria-label={t("common.pagination.perPageOption", { count: n })}
              >
                {n}
              </Link>
            ),
          )}
        </span>
      </div>
      {totalPages > 1 ? (
        <div className="flex items-center gap-1.5">
          {page > 1 ? (
            <Link
              href={hrefFor(page - 1, size)}
              className={LINK}
              rel="prev"
              aria-label={t("common.pagination.previous")}
            >
              <Icon name="chevron" size={16} className="rotate-180" />
            </Link>
          ) : (
            <span className={OFF} aria-hidden="true">
              <Icon name="chevron" size={16} className="rotate-180" />
            </span>
          )}
          <span className="px-1 tabular text-ink-2 sm:hidden">
            {t("common.pagination.pageOf", { page, pages: totalPages })}
          </span>
          <ol className="hidden items-center gap-1.5 sm:flex">
            {pageWindow(page, totalPages).map((p, i) =>
              p === null ? (
                <li key={`gap-${i}`} aria-hidden="true" className="px-1 text-ink-3">
                  …
                </li>
              ) : (
                <li key={p}>
                  {p === page ? (
                    <span
                      className={CURRENT}
                      aria-current="page"
                      aria-label={t("common.pagination.page", { page: p })}
                    >
                      {p}
                    </span>
                  ) : (
                    <Link
                      href={hrefFor(p, size)}
                      className={LINK}
                      aria-label={t("common.pagination.page", { page: p })}
                    >
                      {p}
                    </Link>
                  )}
                </li>
              ),
            )}
          </ol>
          {page < totalPages ? (
            <Link
              href={hrefFor(page + 1, size)}
              className={LINK}
              rel="next"
              aria-label={t("common.pagination.next")}
            >
              <Icon name="chevron" size={16} />
            </Link>
          ) : (
            <span className={OFF} aria-hidden="true">
              <Icon name="chevron" size={16} />
            </span>
          )}
        </div>
      ) : null}
    </nav>
  );
}
