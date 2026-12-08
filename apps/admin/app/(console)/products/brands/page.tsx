import type { Metadata } from "next";
import Link from "next/link";
import {
  CatalogContextResponseSchema,
  GLOBAL_BRAND_LIST_SORTS,
  GLOBAL_BRAND_LIST_STATES,
  GlobalBrandListResponseSchema,
  type GlobalBrandListSort,
  type GlobalBrandListState,
} from "@dream/contracts";
import { GlobalCatalogManager } from "../../../../components/catalog/global-catalog";
import { NoticeProvider } from "../../../../components/catalog/notices";
import { FIELD, PageHeader } from "../../../../components/catalog/parts";
import { Icon } from "../../../../components/icons";
import { ListPager } from "../../../../components/list-pager";
import { buttonStyles, cx, EmptyState, ErrorState, Panel } from "../../../../components/ui";
import {
  readChoice,
  readPage,
  readPageSize,
  readSearch,
  type ListPageSize,
} from "../../../../lib/list-paging";
import { serverRead } from "../../../../lib/server-api";
import { requireStaffSession } from "../../../../lib/server-session";
import { getTranslator } from "../../../../lib/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return { title: t("catalog.xrefs.brandsPage.title") };
}

/** UX-SCALE-3 (DP-506): the list state kept in the address. */
interface ListState {
  q: string;
  state: GlobalBrandListState;
  sort: GlobalBrandListSort;
  page: number;
  pageSize: ListPageSize;
}

function listHref(f: ListState): string {
  const q = new URLSearchParams();
  if (f.q) q.set("q", f.q);
  if (f.state !== "all") q.set("state", f.state);
  if (f.sort !== "name") q.set("sort", f.sort);
  if (f.pageSize !== 25) q.set("pageSize", String(f.pageSize));
  if (f.page > 1) q.set("page", String(f.page));
  const s = q.toString();
  return s ? `/products/brands?${s}` : "/products/brands";
}

/**
 * PM-6 (DP-036): the global brands. UX-SCALE-3 (DP-506): one page of brands from the server —
 * search on name and manufacturer, state filter, sort, 25 / 50 / 100 a page, state in the address
 * (the list used to stop silently at 50 brands).
 */
export default async function GlobalBrandsPage({ searchParams }: PageProps<"/products/brands">) {
  await requireStaffSession();
  const params = await searchParams;
  const t = await getTranslator();
  const context = await serverRead("/api/v1/admin/catalog/context", CatalogContextResponseSchema);
  if (!context.ok || context.data.sites.length === 0) {
    return (
      <div className="space-y-8">
        <PageHeader icon="list" title={t("catalog.xrefs.brandsPage.title")} />
        <EmptyState icon="shield" title={t("catalog.xrefs.brandsPage.noAccessTitle")}>
          {t("catalog.xrefs.brandsPage.noAccessText")}
        </EmptyState>
      </div>
    );
  }
  const state: ListState = {
    q: readSearch(params),
    state: readChoice(params, "state", GLOBAL_BRAND_LIST_STATES, "all"),
    sort: readChoice(params, "sort", GLOBAL_BRAND_LIST_SORTS, "name"),
    page: readPage(params),
    pageSize: readPageSize(params),
  };
  const filtered = Boolean(state.q || state.state !== "all");
  const hrefFor = (f: Partial<ListState>) => listHref({ ...state, ...f });
  const apiQuery = new URLSearchParams({
    state: state.state,
    sort: state.sort,
    page: String(state.page),
    pageSize: String(state.pageSize),
  });
  if (state.q) apiQuery.set("q", state.q);
  const list = await serverRead(
    `/api/v1/admin/catalog/global-brands?${apiQuery.toString()}`,
    GlobalBrandListResponseSchema,
  );
  const pagination = list.ok ? list.data.pagination : undefined;
  const total = pagination?.total ?? (list.ok ? list.data.items.length : 0);
  const counts = list.ok ? list.data.counts : undefined;
  return (
    <NoticeProvider>
      <div className="space-y-6 sm:space-y-8">
        <PageHeader
          icon="list"
          title={t("catalog.xrefs.brandsPage.title")}
          back={{ href: "/products", label: t("catalog.xrefs.brandsPage.back") }}
          description={t("catalog.xrefs.brandsPage.description")}
        />
        <Panel
          id="brands"
          title={t("catalog.xrefs.brandsPage.panelTitle")}
          description={t("catalog.xrefs.brandsPage.panelDescription")}
          bodyClassName="px-0! pb-3! pt-3!"
        >
          <form
            method="get"
            action="/products/brands"
            role="search"
            aria-label={t("catalog.xrefs.brandsPage.filtersLabel")}
            className="grid grid-cols-1 gap-3 border-b border-line px-5 pb-4 sm:grid-cols-2 sm:px-6 lg:grid-cols-[minmax(0,2fr)_repeat(2,minmax(0,1fr))_auto]"
          >
            {state.pageSize !== 25 ? (
              <input type="hidden" name="pageSize" value={state.pageSize} />
            ) : null}
            <label className="relative block sm:col-span-2 lg:col-span-1">
              <span className="sr-only">{t("catalog.xrefs.brandsPage.search")}</span>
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
                placeholder={t("catalog.xrefs.brands.filterPlaceholder")}
                className={cx(FIELD, "pl-9")}
              />
            </label>
            <label>
              <span className="sr-only">{t("catalog.xrefs.brandsPage.state")}</span>
              <select name="state" defaultValue={state.state} className={FIELD}>
                <option value="all">{t("catalog.xrefs.brandsPage.stateAll")}</option>
                <option value="active">{t("catalog.xrefs.brandsPage.stateActive")}</option>
                <option value="archived">{t("catalog.xrefs.brandsPage.stateArchived")}</option>
              </select>
            </label>
            <label>
              <span className="sr-only">{t("catalog.xrefs.brandsPage.sort")}</span>
              <select name="sort" defaultValue={state.sort} className={FIELD}>
                <option value="name">{t("catalog.xrefs.brandsPage.sortName")}</option>
                <option value="updated_desc">{t("catalog.xrefs.brandsPage.sortUpdated")}</option>
                <option value="products_desc">{t("catalog.xrefs.brandsPage.sortProducts")}</option>
              </select>
            </label>
            <div className="flex items-center gap-3">
              <button type="submit" className={cx(buttonStyles.primary, "shrink-0")}>
                {t("catalog.xrefs.brandsPage.apply")}
              </button>
              {filtered ? (
                <Link
                  href={hrefFor({ q: "", state: "all", page: 1 })}
                  className="whitespace-nowrap text-sm font-medium text-petrol-strong hover:underline"
                >
                  {t("catalog.xrefs.brandsPage.clear")}
                </Link>
              ) : null}
            </div>
          </form>
          <div className="px-5 pt-4 sm:px-6">
            {list.ok ? (
              <GlobalCatalogManager
                key={list.data.items.map((b) => `${b.id}:${b.version}`).join(",")}
                brands={list.data.items}
                canEdit={list.data.canEdit}
                summary={
                  (filtered
                    ? t("catalog.xrefs.brandsPage.countFiltered", { count: total })
                    : t("catalog.xrefs.brands.count", { count: total })) +
                  (counts
                    ? ` · ${t("catalog.xrefs.brandsPage.stateCounts", {
                        active: counts.active,
                        archived: counts.archived,
                      })}`
                    : "")
                }
                filtered={filtered}
              />
            ) : (
              <ErrorState title={t("catalog.xrefs.brandsPage.loadError")}>
                {t("catalog.xrefs.brandsPage.tryAgain")}
              </ErrorState>
            )}
          </div>
          {pagination && pagination.total > 0 ? (
            <div className="mt-4">
              <ListPager
                pagination={pagination}
                hrefFor={(page, pageSize) => hrefFor({ page, pageSize })}
                t={t}
                label={t("catalog.xrefs.brandsPage.pagerLabel")}
              />
            </div>
          ) : null}
        </Panel>
      </div>
    </NoticeProvider>
  );
}
