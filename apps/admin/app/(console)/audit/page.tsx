import type { Metadata } from "next";
import Link from "next/link";
import { AuditListResponseSchema } from "@dream/contracts";
import { FIELD, PageHeader, SITE_SHORT } from "../../../components/catalog/parts";
import {
  buttonStyles,
  cx,
  EmptyState,
  ErrorState,
  Panel,
  StatusPill,
} from "../../../components/ui";
import { auditApiPath, auditQuery, readAuditFilters } from "../../../lib/audit-view";
import { ADMIN_TIME_ZONE } from "../../../lib/i18n/config";
import { dateTimeFormat } from "../../../lib/i18n/format";
import { getAdminLocale, getTranslator } from "../../../lib/i18n/server";
import { serverRead } from "../../../lib/server-api";
import { requireStaffSession } from "../../../lib/server-session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return { title: t("auditLog.page.title") };
}

const WHEN: Intl.DateTimeFormatOptions = {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  timeZone: ADMIN_TIME_ZONE,
};

const OUTCOMES = ["SUCCESS", "DENIED", "FAILURE"] as const;

/**
 * ADM-1 / DP-070 (roadmap A2): the audit log of the sites the viewer reads (`audit:read`), newest
 * first, filtered by site, outcome and event code; older pages by cursor. Read-only; the
 * protected stream and its chain check stay in the owner console.
 */
export default async function AuditPage({ searchParams }: PageProps<"/audit">) {
  await requireStaffSession();
  const [t, locale] = [await getTranslator(), await getAdminLocale()];
  const filters = readAuditFilters(await searchParams);
  const res = await serverRead(auditApiPath(filters), AuditListResponseSchema);
  const header = (
    <PageHeader
      icon="audit"
      title={t("auditLog.page.title")}
      description={t("auditLog.page.description")}
    />
  );
  if (!res.ok) {
    return (
      <div className="space-y-8">
        {header}
        <div className="rounded-2xl border border-dashed border-line-strong bg-surface">
          {res.status === 403 ? (
            <EmptyState icon="shield" title={t("auditLog.page.forbiddenTitle")}>
              {t("auditLog.page.forbiddenBody")}
            </EmptyState>
          ) : (
            <ErrorState title={t("auditLog.page.errorTitle")}>
              {t("auditLog.page.errorBody")}
            </ErrorState>
          )}
        </div>
      </div>
    );
  }
  const { items, nextBefore, sites, platform } = res.data;
  const siteName = new Map(sites.map((s) => [s.id, SITE_SHORT[s.key]]));
  const date = dateTimeFormat(locale, WHEN);
  const filtered = Boolean(filters.site || filters.outcome || filters.action);
  const actorOf = (ev: (typeof items)[number]) =>
    ev.actor ??
    (ev.actorType === "USER" ? t("auditLog.list.unknownActor") : t("auditLog.list.system"));
  const siteOf = (id: string | null) =>
    id ? (siteName.get(id) ?? t("auditLog.list.otherSite")) : t("auditLog.list.platform");
  const outcomePill = (o: (typeof OUTCOMES)[number]) => (
    <StatusPill tone={o === "SUCCESS" ? "success" : o === "DENIED" ? "amber" : "danger"}>
      {t(`auditLog.outcome.${o}`)}
    </StatusPill>
  );
  return (
    <div className="space-y-6 sm:space-y-8">
      {header}
      <Panel id="entries" title={t("auditLog.list.label")} bodyClassName="px-0! pb-2! pt-3!">
        <form
          method="get"
          action="/audit"
          role="search"
          aria-label={t("auditLog.filters.form")}
          className="grid grid-cols-1 items-end gap-3 border-b border-line px-5 pb-4 sm:grid-cols-2 sm:px-6 lg:grid-cols-[repeat(3,minmax(0,1fr))_auto]"
        >
          <label className="block space-y-1">
            <span className="text-xs font-medium text-ink-2">{t("auditLog.filters.site")}</span>
            <select name="site" defaultValue={filters.site} className={FIELD}>
              <option value="">{t("auditLog.filters.allSites")}</option>
              {sites.map((s) => (
                <option key={s.id} value={s.id}>
                  {SITE_SHORT[s.key]}
                </option>
              ))}
              {platform ? <option value="platform">{t("auditLog.filters.platform")}</option> : null}
            </select>
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-medium text-ink-2">{t("auditLog.filters.outcome")}</span>
            <select name="outcome" defaultValue={filters.outcome} className={FIELD}>
              <option value="">{t("auditLog.filters.anyOutcome")}</option>
              {OUTCOMES.map((o) => (
                <option key={o} value={o}>
                  {t(`auditLog.outcome.${o}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-medium text-ink-2">{t("auditLog.filters.action")}</span>
            <input
              name="action"
              defaultValue={filters.action}
              maxLength={100}
              placeholder={t("auditLog.filters.actionHint")}
              className={FIELD}
            />
          </label>
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={buttonStyles.secondary}>
              {t("auditLog.filters.apply")}
            </button>
            {filtered ? (
              <Link href="/audit" className={buttonStyles.ghost}>
                {t("auditLog.filters.reset")}
              </Link>
            ) : null}
          </div>
        </form>
        {items.length === 0 ? (
          <EmptyState icon="audit" title={t("auditLog.page.emptyTitle")}>
            {t("auditLog.page.emptyBody")}
          </EmptyState>
        ) : (
          <>
            {/* Phones: one card per entry. */}
            <ul className="divide-y divide-line md:hidden">
              {items.map((ev) => (
                <li key={ev.id} className="space-y-1 px-5 py-3">
                  <p className="flex flex-wrap items-center gap-2">
                    <code className="break-all font-mono text-xs text-ink">{ev.action}</code>
                    {outcomePill(ev.outcome)}
                  </p>
                  <p className="text-sm text-ink-2">{actorOf(ev)}</p>
                  <p className="text-xs text-ink-3">
                    <time dateTime={ev.occurredAt} className="tabular">
                      {date.format(new Date(ev.occurredAt))}
                    </time>
                    {" · "}
                    {siteOf(ev.siteId)}
                  </p>
                  <p className="break-all text-xs text-ink-3">
                    {ev.resourceType}
                    {ev.resourceId ? ` · ${ev.resourceId}` : ""}
                  </p>
                  {ev.reason ? <p className="text-xs text-ink-2">{ev.reason}</p> : null}
                </li>
              ))}
            </ul>
            {/* Wider screens: a table. */}
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full text-left text-sm">
                <caption className="sr-only">{t("auditLog.list.label")}</caption>
                <thead className="text-xs text-ink-3">
                  <tr className="border-b border-line">
                    <th scope="col" className="px-6 py-2 font-medium">
                      {t("auditLog.list.when")}
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      {t("auditLog.list.actor")}
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      {t("auditLog.list.event")}
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      {t("auditLog.list.resource")}
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      {t("auditLog.list.site")}
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      {t("auditLog.list.outcome")}
                    </th>
                    <th scope="col" className="px-6 py-2 font-medium">
                      {t("auditLog.list.reason")}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {items.map((ev) => (
                    <tr key={ev.id} className="align-top">
                      <td className="whitespace-nowrap px-6 py-2.5 text-xs text-ink-2">
                        <time dateTime={ev.occurredAt} className="tabular">
                          {date.format(new Date(ev.occurredAt))}
                        </time>
                      </td>
                      <td className="px-3 py-2.5 text-ink">{actorOf(ev)}</td>
                      <td className="px-3 py-2.5">
                        <code className="break-all font-mono text-xs text-ink">{ev.action}</code>
                      </td>
                      <td className="max-w-[16rem] break-all px-3 py-2.5 text-xs text-ink-3">
                        {ev.resourceType}
                        {ev.resourceId ? ` · ${ev.resourceId}` : ""}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-xs text-ink-2">
                        {siteOf(ev.siteId)}
                      </td>
                      <td className="px-3 py-2.5">{outcomePill(ev.outcome)}</td>
                      <td className="max-w-[20rem] break-words px-6 py-2.5 text-xs text-ink-2">
                        {ev.reason ?? ""}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        {nextBefore || filters.before ? (
          <nav
            aria-label={t("auditLog.list.label")}
            className="flex flex-wrap gap-2 border-t border-line px-5 pt-3 sm:px-6"
          >
            {filters.before ? (
              <Link href={`/audit${auditQuery(filters, false)}`} className={buttonStyles.ghost}>
                {t("auditLog.list.newest")}
              </Link>
            ) : null}
            {nextBefore ? (
              <Link
                href={`/audit${auditQuery({ ...filters, before: nextBefore })}`}
                className={cx(buttonStyles.secondary, "ml-auto")}
              >
                {t("auditLog.list.older")}
              </Link>
            ) : null}
          </nav>
        ) : null}
      </Panel>
    </div>
  );
}
