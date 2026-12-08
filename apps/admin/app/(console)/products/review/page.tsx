import type { Metadata } from "next";
import { CatalogContextResponseSchema, ReviewQueueResponseSchema } from "@dream/contracts";
import Link from "next/link";
import { FIELD, PageHeader, pickSite, siteParam } from "../../../../components/catalog/parts";
import { Icon } from "../../../../components/icons";
import { ListPager } from "../../../../components/list-pager";
import { ReviewQueueList } from "../../../../components/catalog/review-queue";
import { buttonStyles, cx, EmptyState, ErrorState, Panel } from "../../../../components/ui";
import { getAdminLocale, getTranslator } from "../../../../lib/i18n/server";
import { readPage, readPageSize, readSearch, type ListPageSize } from "../../../../lib/list-paging";
import { serverRead } from "../../../../lib/server-api";
import { requireStaffSession } from "../../../../lib/server-session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return { title: t("catalog.list.review.title") };
}

/** UX-SCALE-3 (DP-506): the queue's address (search, page and page size; defaults left out). */
function queueHref(sp: string, s: { q: string; page: number; pageSize: ListPageSize }): string {
  const p = new URLSearchParams({ site: sp });
  if (s.q) p.set("q", s.q);
  if (s.page > 1) p.set("page", String(s.page));
  if (s.pageSize !== 25) p.set("pageSize", String(s.pageSize));
  return `/products/review?${p.toString()}`;
}

/**
 * The masters waiting for review, oldest submission first. UX-SCALE-3 (DP-506): one page from
 * the server (25 / 50 / 100) with search by SKU or name; the total stays the whole queue.
 */
export default async function ReviewQueuePage({ searchParams }: PageProps<"/products/review">) {
  await requireStaffSession();
  const t = await getTranslator();
  const locale = await getAdminLocale();
  const params = await searchParams;
  const context = await serverRead("/api/v1/admin/catalog/context", CatalogContextResponseSchema);
  if (!context.ok || context.data.sites.length === 0) {
    return (
      <div className="space-y-8">
        <PageHeader icon="inbox" title={t("catalog.list.review.title")} />
        <EmptyState icon="shield" title={t("catalog.list.noAccess.title")}>
          {t("catalog.list.noAccess.text")}
        </EmptyState>
      </div>
    );
  }
  const site = pickSite(
    context.data.sites,
    typeof params["site"] === "string" ? params["site"] : undefined,
  );
  const sp = siteParam(site);
  const state = { q: readSearch(params), page: readPage(params), pageSize: readPageSize(params) };
  const apiQuery = new URLSearchParams({
    page: String(state.page),
    pageSize: String(state.pageSize),
  });
  if (state.q) apiQuery.set("q", state.q);
  const queue = await serverRead(
    `/api/v1/admin/catalog/review-queue?${apiQuery.toString()}`,
    ReviewQueueResponseSchema,
  );
  const hrefFor = (s: Partial<typeof state>) => queueHref(sp, { ...state, ...s });
  const now = new Date();
  return (
    <div className="space-y-6 sm:space-y-8">
      <PageHeader
        icon="inbox"
        title={t("catalog.list.review.title")}
        back={{ href: `/products?site=${sp}`, label: t("catalog.list.review.back") }}
        description={t("catalog.list.review.description")}
      />
      <Panel
        id="queue"
        title={t("catalog.list.review.panelTitle")}
        description={
          queue.ok && state.q
            ? t("catalog.list.review.matching", {
                count: queue.data.pagination?.total ?? queue.data.items.length,
              })
            : queue.ok
              ? queue.data.canApprove
                ? t("catalog.list.review.inReview", { n: queue.data.total })
                : t("catalog.list.review.inReviewFollowOnly", { n: queue.data.total })
              : undefined
        }
        // i18n-ignore: CSS class list
        bodyClassName="px-0! pb-2! pt-3!"
      >
        {queue.ok && (queue.data.total > 0 || state.q) ? (
          <form
            method="get"
            action="/products/review"
            role="search"
            aria-label={t("catalog.list.review.searchLabel")}
            className="grid grid-cols-1 gap-3 border-b border-line px-5 pb-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:px-6"
          >
            <input type="hidden" name="site" value={sp} />
            {state.pageSize !== 25 ? (
              <input type="hidden" name="pageSize" value={state.pageSize} />
            ) : null}
            <label className="relative block">
              <span className="sr-only">{t("catalog.list.review.search")}</span>
              <Icon
                name="search"
                size={17}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-3"
              />
              <input
                type="search"
                name="q"
                defaultValue={state.q}
                maxLength={100}
                placeholder={t("catalog.list.review.searchPlaceholder")}
                className={cx(FIELD, "pl-9")}
              />
            </label>
            <div className="flex items-center gap-3">
              <button type="submit" className={cx(buttonStyles.primary, "shrink-0")}>
                {t("catalog.list.review.apply")}
              </button>
              {state.q ? (
                <Link
                  href={hrefFor({ q: "", page: 1 })}
                  className="whitespace-nowrap text-sm font-medium text-petrol-strong hover:underline"
                >
                  {t("catalog.list.review.clear")}
                </Link>
              ) : null}
            </div>
          </form>
        ) : null}
        {!queue.ok ? (
          <ErrorState title={t("catalog.list.review.error.title")}>
            {queue.status === 403
              ? t("catalog.list.review.error.forbidden")
              : t("catalog.list.review.error.retry")}
          </ErrorState>
        ) : queue.data.items.length === 0 && state.q ? (
          <p className="px-5 py-6 text-sm text-ink-3 sm:px-6">{t("catalog.list.review.noMatch")}</p>
        ) : queue.data.items.length === 0 ? (
          <EmptyState icon="inbox" title={t("catalog.list.review.empty.title")}>
            {t("catalog.list.review.empty.text")}
          </EmptyState>
        ) : (
          <>
            <ReviewQueueList items={queue.data.items} now={now} siteParam={sp} locale={locale} />
            {queue.data.pagination ? (
              <ListPager
                pagination={queue.data.pagination}
                hrefFor={(page, pageSize) => hrefFor({ page, pageSize })}
                t={t}
                label={t("catalog.list.review.pagerLabel")}
              />
            ) : null}
          </>
        )}
      </Panel>
    </div>
  );
}
