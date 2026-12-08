import type { Metadata } from "next";
import Link from "next/link";
import {
  ADMIN_CRM_TASKS_API,
  CRM_TASK_PAGE_SIZE,
  CRM_TASK_PRIORITIES,
  CRM_TASK_SORTS,
  CRM_TASK_STATUSES,
  CRM_TASK_VIEWS,
  CrmTaskListResponseSchema,
  type CrmTaskView,
} from "@dream/contracts";
import { FIELD, PageHeader } from "../../../../components/catalog/parts";
import { TaskList } from "../../../../components/crm/task-list";
import { ViewTabs } from "../../../../components/crm/view-tabs";
import { Icon } from "../../../../components/icons";
import { ListPager } from "../../../../components/list-pager";
import { buttonStyles, cx, EmptyState, ErrorState, Panel } from "../../../../components/ui";
import { ADMIN_TIME_ZONE } from "../../../../lib/i18n/config";
import { dateTimeFormat } from "../../../../lib/i18n/format";
import { getAdminLocale, getTranslator } from "../../../../lib/i18n/server";
import { readChoice, readPage, readPageSize } from "../../../../lib/list-paging";
import { serverRead } from "../../../../lib/server-api";
import { requireStaffSession } from "../../../../lib/server-session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return { title: t("crmTasks.list.title") };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function one(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * CRM R4 (DP-354, ADR-032 D19): the Tasks screen — the lists "assigned to me", "today",
 * "upcoming", "overdue", "completed" and "all tasks" (each with its own address and, for the open
 * ones, a count), a search in title and description and filters by responsible staff member,
 * priority, status and site. Every row links to the task and to its company and person. Times
 * are Amsterdam time (the admin's zone).
 * UX-SCALE-3 (DP-506): every list is paged on the server (25 / 50 / 100 a page, total, sort, state
 * in the address) instead of stopping at 100 tasks.
 */
export default async function TasksPage({ searchParams }: PageProps<"/crm/tasks">) {
  const session = await requireStaffSession();
  const t = await getTranslator();
  const locale = await getAdminLocale();
  const query = await searchParams;
  const rawView = one(query["view"]);
  const view: CrmTaskView = (CRM_TASK_VIEWS as readonly string[]).includes(rawView ?? "")
    ? (rawView as CrmTaskView)
    : "mine";
  const q = (one(query["q"]) ?? "").slice(0, 100);
  const rawOwner = one(query["owner"]) ?? "";
  const owner = rawOwner === "me" ? session.user.id : UUID.test(rawOwner) ? rawOwner : "";
  const rawPriority = one(query["priority"]) ?? "";
  const priority = (CRM_TASK_PRIORITIES as readonly string[]).includes(rawPriority)
    ? rawPriority
    : "";
  const rawStatus = one(query["status"]) ?? "";
  const status = (CRM_TASK_STATUSES as readonly string[]).includes(rawStatus) ? rawStatus : "";
  const rawSite = one(query["site"]) ?? "";
  const site = UUID.test(rawSite) ? rawSite : "";
  const sort = readChoice(query, "sort", CRM_TASK_SORTS, "default");
  const pageNo = readPage(query);
  const pageSize = readPageSize(query);
  const apiQuery = new URLSearchParams({
    view,
    ...(q.trim() ? { q: q.trim() } : {}),
    ...(owner && view !== "mine" ? { ownerUserId: owner } : {}),
    ...(priority ? { priority } : {}),
    ...(status && view === "all" ? { status } : {}),
    ...(site ? { siteId: site } : {}),
    sort,
    page: String(pageNo),
    pageSize: String(pageSize),
  }).toString();
  const res = await serverRead(`${ADMIN_CRM_TASKS_API}?${apiQuery}`, CrmTaskListResponseSchema);
  const header = (canCreate: boolean) => (
    <PageHeader
      icon="list"
      title={t("crmTasks.list.title")}
      description={t("crmTasks.list.description")}
      actions={
        canCreate ? (
          <Link key="new" href="/crm/tasks/new" className={buttonStyles.primary}>
            <Icon name="plus" size={16} />
            <span>{t("crmTasks.list.new")}</span>
          </Link>
        ) : undefined
      }
    />
  );
  if (!res.ok) {
    return (
      <div className="space-y-8">
        {header(false)}
        <div className="rounded-2xl border border-dashed border-line-strong bg-surface">
          {res.status === 403 ? (
            <EmptyState icon="shield" title={t("crm.common.noAccess")}>
              {t("crmTasks.list.noAccessText")}
            </EmptyState>
          ) : (
            <ErrorState title={t("crmTasks.list.loadError")}>
              {t("crm.common.tryAgainLater")}
            </ErrorState>
          )}
        </div>
      </div>
    );
  }
  const { tasks, truncated, counts, sites, pagination } = res.data;
  const owners = [...new Map(sites.flatMap((s) => s.owners).map((o) => [o.id, o])).values()].sort(
    (a, b) => a.displayName.localeCompare(b.displayName),
  );
  const date = dateTimeFormat(locale, {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: ADMIN_TIME_ZONE,
  });
  const keep = (over: Record<string, string>) => {
    const p = new URLSearchParams({
      ...(view !== "mine" ? { view } : {}),
      ...(q ? { q } : {}),
      ...(rawOwner ? { owner: rawOwner } : {}),
      ...(priority ? { priority } : {}),
      ...(status ? { status } : {}),
      ...(site ? { site } : {}),
      ...(sort !== "default" ? { sort } : {}),
      ...(pageSize !== 25 ? { pageSize: String(pageSize) } : {}),
      ...over,
    });
    // The defaults stay out of the address; a view or filter change carries no page (page 1).
    if (p.get("pageSize") === "25") p.delete("pageSize");
    const s = p.toString();
    return s ? `/crm/tasks?${s}` : "/crm/tasks";
  };
  const filtered = Boolean(q || owner || priority || status || site);
  const countOf = (v: CrmTaskView) =>
    v === "mine" || v === "today" || v === "upcoming" || v === "overdue" ? counts[v] : undefined;
  return (
    <div className="space-y-6">
      {header(sites.some((s) => s.canManage))}
      <ViewTabs
        label={t("crmTasks.views.label")}
        active={view}
        href={(v) => keep({ view: v })}
        tabs={CRM_TASK_VIEWS.map((v) => ({
          key: v,
          label: t(`crmTasks.views.${v}`),
          count: countOf(v),
        }))}
      />
      <form
        method="get"
        action="/crm/tasks"
        aria-label={t("crmTasks.list.filterLabel")}
        className="flex flex-wrap items-end gap-3"
      >
        {view !== "mine" ? <input type="hidden" name="view" value={view} /> : null}
        {pageSize !== 25 ? <input type="hidden" name="pageSize" value={pageSize} /> : null}
        <label className="block min-w-0 flex-1 basis-56 text-sm">
          <span className="mb-1.5 block font-medium text-ink">{t("crmTasks.list.search")}</span>
          <input
            type="search"
            name="q"
            defaultValue={q}
            maxLength={100}
            placeholder={t("crmTasks.list.searchPlaceholder")}
            className={FIELD}
          />
        </label>
        {view !== "mine" ? (
          <label key="owner" className="block text-sm">
            <span className="mb-1.5 block font-medium text-ink">{t("crmTasks.list.owner")}</span>
            <select name="owner" defaultValue={rawOwner} className={cx(FIELD, "w-52")}>
              <option value="">{t("crmTasks.list.anyOwner")}</option>
              <option value="me">{t("crmTasks.list.mine")}</option>
              {owners.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.displayName}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label className="block text-sm">
          <span className="mb-1.5 block font-medium text-ink">{t("crmTasks.list.priority")}</span>
          <select name="priority" defaultValue={priority} className={cx(FIELD, "w-44")}>
            <option value="">{t("crmTasks.list.anyPriority")}</option>
            {CRM_TASK_PRIORITIES.map((p) => (
              <option key={p} value={p}>
                {t(`crmTasks.priority.${p}`)}
              </option>
            ))}
          </select>
        </label>
        {view === "all" ? (
          <label key="status" className="block text-sm">
            <span className="mb-1.5 block font-medium text-ink">{t("crmTasks.list.status")}</span>
            <select name="status" defaultValue={status} className={cx(FIELD, "w-44")}>
              <option value="">{t("crmTasks.list.anyStatus")}</option>
              {CRM_TASK_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {t(`crmTasks.status.${s}`)}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {sites.length > 1 ? (
          <label key="site" className="block text-sm">
            <span className="mb-1.5 block font-medium text-ink">{t("crmTasks.list.site")}</span>
            <select name="site" defaultValue={site} className={cx(FIELD, "w-52")}>
              <option value="">{t("crmTasks.list.anySite")}</option>
              {sites.map((s) => (
                <option key={s.site.id} value={s.site.id}>
                  {s.site.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label className="block text-sm">
          <span className="mb-1.5 block font-medium text-ink">{t("crmTasks.list.sort")}</span>
          <select name="sort" defaultValue={sort} className={cx(FIELD, "w-52")}>
            {CRM_TASK_SORTS.map((o) => (
              <option key={o} value={o}>
                {t(`crmTasks.list.sorts.${o}`)}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className={buttonStyles.secondary}>
          {t("crmTasks.list.apply")}
        </button>
        {filtered ? (
          <Link
            key="reset"
            href={view !== "mine" ? `/crm/tasks?view=${view}` : "/crm/tasks"}
            className="inline-flex h-10 items-center text-sm text-ink-3 underline-offset-2 hover:text-ink hover:underline"
          >
            {t("crmTasks.list.reset")}
          </Link>
        ) : null}
      </form>
      {truncated ? (
        <p role="status" className="text-sm text-amber-ink">
          {t("crmTasks.list.truncated", { n: CRM_TASK_PAGE_SIZE })}
        </p>
      ) : null}
      <Panel
        title={t(`crmTasks.views.${view}`)}
        description={pagination ? t("crmTasks.list.total", { count: pagination.total }) : undefined}
      >
        <TaskList
          tasks={tasks}
          t={t}
          date={date}
          empty={filtered ? t("crmTasks.list.emptyFiltered") : t("crmTasks.list.empty")}
          showOwner={view !== "mine"}
        />
        {pagination && pagination.total > 0 ? (
          <div className="-mx-5 mt-4 sm:-mx-6">
            <ListPager
              pagination={pagination}
              hrefFor={(page, size) =>
                keep({
                  pageSize: String(size),
                  ...(page > 1 ? { page: String(page) } : {}),
                })
              }
              t={t}
              label={t("crmTasks.list.pagerLabel")}
            />
          </div>
        ) : null}
      </Panel>
    </div>
  );
}
