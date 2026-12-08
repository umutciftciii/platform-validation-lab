import type { Metadata } from "next";
import Link from "next/link";
import {
  CMS_LIST_STATUSES,
  CmsContextResponseSchema,
  CmsPageListResponseSchema,
  type CmsListStatus,
} from "@dream/contracts";
import { ContentTabs } from "../../../../components/cms/content-tabs";
import { LanguageTabs } from "../../../../components/cms/language-tabs";
import { pickCmsSite, publicationState } from "../../../../components/cms/parts";
import { FIELD, PageHeader, SiteSwitcher } from "../../../../components/catalog/parts";
import { Icon } from "../../../../components/icons";
import { ListPager } from "../../../../components/list-pager";
import {
  buttonStyles,
  cx,
  EmptyState,
  ErrorState,
  Panel,
  StatusPill,
} from "../../../../components/ui";
import { ADMIN_TIME_ZONE, INTL_LOCALE } from "../../../../lib/i18n/config";
import { dateTimeFormat } from "../../../../lib/i18n/format";
import { getAdminLocale, getTranslator } from "../../../../lib/i18n/server";
import {
  readChoice,
  readPage,
  readPageSize,
  readSearch,
  type ListPageSize,
} from "../../../../lib/list-paging";
import { serverRead } from "../../../../lib/server-api";
import { requireStaffSession } from "../../../../lib/server-session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return { title: t("content.pages.meta.news") };
}

const CMS = "/api/v1/admin/cms";
const DATE_OPTIONS: Intl.DateTimeFormatOptions = {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: ADMIN_TIME_ZONE,
};

/** UX-SCALE-3 (DP-506): the sorts of the article list (newest change first by default). */
const NEWS_SORTS = ["updated_desc", "updated_asc", "title"] as const;
type NewsSort = (typeof NEWS_SORTS)[number];

/** UX-SCALE-3 (DP-506): the list state kept in the address. */
interface ListState {
  q: string;
  status: CmsListStatus | undefined;
  sort: NewsSort;
  page: number;
  pageSize: ListPageSize;
}

function listHref(sp: string, locale: string | null, f: ListState): string {
  const q = new URLSearchParams({ site: sp });
  if (locale) q.set("locale", locale);
  if (f.q) q.set("q", f.q);
  if (f.status) q.set("status", f.status);
  if (f.sort !== "updated_desc") q.set("sort", f.sort);
  if (f.pageSize !== 25) q.set("pageSize", String(f.pageSize));
  if (f.page > 1) q.set("page", String(f.page));
  return `/content/news?${q.toString()}`;
}

/**
 * DP-020: the news articles of one site (TEMPLATE pages with the article template at
 * /news/<slug>). The same draft, preview and publication model as every CMS page.
 * UX-SCALE-3 (DP-506): one page of articles from the paged API (`type=article`): search,
 * publication filter, sort and pages on the server, state in the address.
 */
export default async function NewsListPage({ searchParams }: PageProps<"/content/news">) {
  await requireStaffSession();
  const params = await searchParams;
  const t = await getTranslator();
  const uiLocale = await getAdminLocale();
  const DATE = dateTimeFormat(uiLocale, DATE_OPTIONS);
  const context = await serverRead(`${CMS}/context`, CmsContextResponseSchema);
  if (!context.ok || context.data.sites.length === 0) {
    return (
      <div className="space-y-8">
        <PageHeader icon="content" title={t("content.pages.news.title")} />
        <div className="rounded-2xl border border-dashed border-line-strong bg-surface">
          <EmptyState icon="shield" title={t("content.pages.shared.noAccessTitle")}>
            {t("content.pages.shared.noAccessBody")}
          </EmptyState>
        </div>
      </div>
    );
  }
  const { sites } = context.data;
  const site = pickCmsSite(sites, typeof params["site"] === "string" ? params["site"] : undefined);
  const sp = site.key.toLowerCase();
  // ML-2 (DP-074): the articles of one language (default: the site's default language).
  const defaultLocale = site.locales.find((l) => l.isDefault)?.locale ?? site.locale;
  const wanted = typeof params["locale"] === "string" ? params["locale"] : defaultLocale;
  const locale = site.locales.some((l) => l.locale === wanted) ? wanted : defaultLocale;
  const isDefault = locale === defaultLocale;
  const state: ListState = {
    q: readSearch(params),
    status: readChoice(params, "status", CMS_LIST_STATUSES),
    sort: readChoice(params, "sort", NEWS_SORTS, "updated_desc"),
    page: readPage(params),
    pageSize: readPageSize(params),
  };
  const filtered = Boolean(state.q || state.status);
  const localeParam = isDefault ? null : locale;
  const hrefFor = (f: Partial<ListState>) => listHref(sp, localeParam, { ...state, ...f });
  const apiQuery = new URLSearchParams({
    type: "article",
    sort: state.sort,
    page: String(state.page),
    pageSize: String(state.pageSize),
  });
  if (!isDefault) apiQuery.set("locale", locale);
  if (state.q) apiQuery.set("q", state.q);
  if (state.status) apiQuery.set("status", state.status);
  const list = await serverRead(
    `${CMS}/sites/${site.id}/pages?${apiQuery.toString()}`,
    CmsPageListResponseSchema,
  );
  const articles = list.ok ? list.data.items : [];
  const pagination = list.ok ? list.data.pagination : undefined;
  const total = pagination?.total ?? articles.length;
  const newHref = `/content/news/new?site=${sp}`;
  // DP-153: the heading of the site's news list is a designed page (bv.news-index; COM-3:
  // corporate.news-index on the corporate site); the paged API answers it as `newsIndex`.
  const heading = list.ok ? (list.data.newsIndex ?? undefined) : undefined;

  return (
    <div className="space-y-6 sm:space-y-8">
      <PageHeader
        icon="content"
        title={t("content.pages.news.contentTitle")}
        description={t("content.pages.news.description")}
        actions={
          site.canEdit ? (
            <Link href={newHref} className={buttonStyles.primary}>
              <Icon name="plus" size={17} />
              {t("content.pages.news.newArticle")}
            </Link>
          ) : null
        }
      />

      <ContentTabs current="news" siteParam={sp} t={t} />

      <LanguageTabs
        site={site}
        current={locale}
        hrefFor={(l) => `/content/news?site=${sp}&locale=${l}`}
        t={t}
        locale={uiLocale}
      />

      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <SiteSwitcher
          sites={sites}
          current={site.id}
          hrefFor={(s) => `/content/news?site=${s.key.toLowerCase()}`}
        />
        <p className="text-sm text-ink-3">
          {site.canEdit
            ? t("content.pages.news.canEdit", { locale: site.locale })
            : t("content.pages.shared.readOnly")}
        </p>
      </div>

      {list.ok ? (
        <p className="text-sm text-ink-2">
          {heading ? (
            <span key="heading">
              {t("content.pages.news.headingBefore")}
              <Link
                href={`/content/${heading.id}?site=${sp}`}
                className="font-medium text-ink underline underline-offset-4"
              >
                {t("content.pages.news.headingLink")}
              </Link>
              {t("content.pages.news.headingAfter", {
                state: publicationState(heading, t).label.toLocaleLowerCase(INTL_LOCALE[uiLocale]),
              })}
            </span>
          ) : (
            <span key="missing">
              {t("content.pages.news.missingBefore")}
              <Link
                href={`/content?site=${sp}`}
                className="font-medium text-ink underline underline-offset-4"
              >
                {t("content.pages.news.missingLink")}
              </Link>
              {t("content.pages.news.missingAfter")}
            </span>
          )}
        </p>
      ) : null}

      <Panel
        id="news-articles"
        title={t("content.pages.news.panelTitle")}
        description={
          list.ok
            ? filtered
              ? t("content.pages.news.countFiltered", { count: total })
              : t("content.pages.news.count", { count: total })
            : undefined
        }
        bodyClassName="px-0! pb-3! pt-3!"
      >
        <form
          method="get"
          action="/content/news"
          role="search"
          aria-label={t("content.pages.news.filters.label")}
          className="grid grid-cols-1 gap-3 border-b border-line px-5 pb-4 sm:grid-cols-2 sm:px-6 lg:grid-cols-[minmax(0,2fr)_repeat(2,minmax(0,1fr))_auto]"
        >
          <input type="hidden" name="site" value={sp} />
          {localeParam ? <input type="hidden" name="locale" value={localeParam} /> : null}
          {state.pageSize !== 25 ? (
            <input type="hidden" name="pageSize" value={state.pageSize} />
          ) : null}
          <label className="relative block sm:col-span-2 lg:col-span-1">
            <span className="sr-only">{t("content.pages.news.filters.search")}</span>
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
              placeholder={t("content.pages.news.filters.searchPlaceholder")}
              className={cx(FIELD, "pl-9")}
            />
          </label>
          <label>
            <span className="sr-only">{t("content.pages.news.filters.status")}</span>
            <select name="status" defaultValue={state.status ?? ""} className={FIELD}>
              <option value="">{t("content.pages.news.filters.statusAll")}</option>
              <option value="draft">{t("content.pages.news.filters.statusDraft")}</option>
              <option value="published">{t("content.pages.news.filters.statusPublished")}</option>
              <option value="unpublished">
                {t("content.pages.news.filters.statusUnpublished")}
              </option>
            </select>
          </label>
          <label>
            <span className="sr-only">{t("content.pages.news.filters.sort")}</span>
            <select name="sort" defaultValue={state.sort} className={FIELD}>
              <option value="updated_desc">
                {t("content.pages.news.filters.sortUpdatedDesc")}
              </option>
              <option value="updated_asc">{t("content.pages.news.filters.sortUpdatedAsc")}</option>
              <option value="title">{t("content.pages.news.filters.sortTitle")}</option>
            </select>
          </label>
          <div className="flex items-center gap-3">
            <button type="submit" className={cx(buttonStyles.primary, "shrink-0")}>
              {t("content.pages.news.filters.apply")}
            </button>
            {filtered ? (
              <Link
                href={hrefFor({ q: "", status: undefined, page: 1 })}
                className="whitespace-nowrap text-sm font-medium text-petrol-strong hover:underline"
              >
                {t("content.pages.news.filters.clear")}
              </Link>
            ) : null}
          </div>
        </form>
        {!list.ok ? (
          <ErrorState title={t("content.pages.news.loadError")}>
            {list.status === 403
              ? t("content.pages.shared.forbidden")
              : t("content.pages.shared.tryAgain")}
          </ErrorState>
        ) : articles.length === 0 && filtered ? (
          <EmptyState icon="search" title={t("content.pages.news.noMatchTitle")}>
            {t("content.pages.news.noMatchBody")}
          </EmptyState>
        ) : articles.length === 0 ? (
          <EmptyState
            icon="content"
            title={t("content.pages.news.emptyTitle")}
            {...(site.canEdit
              ? { action: { href: newHref, label: t("content.pages.news.newArticle") } }
              : {})}
          >
            {site.canEdit ? t("content.pages.news.emptyEdit") : t("content.pages.news.emptyRead")}
          </EmptyState>
        ) : (
          <ul
            className="divide-y divide-line"
            aria-label={t("content.pages.news.listLabel", { site: site.name })}
          >
            {articles.map((p) => {
              const state = publicationState(p, t);
              return (
                <li
                  key={p.id}
                  className="group relative transition-colors hover:bg-surface-2/70 focus-within:bg-surface-2/70"
                >
                  <div className="grid grid-cols-1 gap-x-4 gap-y-2 px-5 py-3.5 sm:px-6 md:grid-cols-[minmax(0,2.4fr)_auto_minmax(0,1.2fr)] md:items-center">
                    <div className="min-w-0">
                      <Link
                        href={`/content/${p.id}?site=${sp}`}
                        className="block after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:rounded-sm focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-petrol"
                      >
                        <span className="block truncate font-medium text-ink group-hover:text-petrol-strong">
                          {p.title}
                        </span>
                        <span className="block truncate font-mono text-xs text-ink-3">
                          {p.path}
                        </span>
                      </Link>
                    </div>
                    <div>
                      <StatusPill tone={state.tone}>{state.label}</StatusPill>
                    </div>
                    <p className="tabular text-sm text-ink-2 md:text-right">
                      {DATE.format(new Date(p.updatedAt))}
                      <span className="block text-xs text-ink-3">{p.updatedBy.name}</span>
                    </p>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {pagination && pagination.total > 0 ? (
          <ListPager
            pagination={pagination}
            hrefFor={(page, pageSize) => hrefFor({ page, pageSize })}
            t={t}
            label={t("content.pages.news.pagerLabel")}
          />
        ) : null}
      </Panel>
    </div>
  );
}
