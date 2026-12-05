import type { Metadata } from "next";
import Link from "next/link";
import {
  ADMIN_MEMBERS_API,
  AdminMemberListResponseSchema,
  CUSTOMER_MEMBERSHIP_STATUSES,
} from "@dream/contracts";
import { FIELD, PageHeader, SITE_SHORT } from "../../../components/catalog/parts";
import { Icon } from "../../../components/icons";
import {
  buttonStyles,
  cx,
  EmptyState,
  ErrorState,
  Panel,
  StatusPill,
} from "../../../components/ui";
import { ADMIN_TIME_ZONE } from "../../../lib/i18n/config";
import { dateTimeFormat } from "../../../lib/i18n/format";
import { getAdminLocale, getTranslator } from "../../../lib/i18n/server";
import { countryName } from "../../../lib/leads-view";
import {
  hasMemberFilters,
  MEMBER_STATUS_TONE,
  memberListHref,
  memberListQuery,
  readMemberFilters,
} from "../../../lib/members-view";
import { serverRead } from "../../../lib/server-api";
import { requireStaffSession } from "../../../lib/server-session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return { title: t("members.title") };
}

const DATE_OPTIONS: Intl.DateTimeFormatOptions = {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: ADMIN_TIME_ZONE,
};

/**
 * DP-039 (ADR-037): customer memberships of the public sites. Customer data: the API answers only
 * with membership:read on the membership's site; every list read is audited. Staff accounts are
 * never listed here (Staff screen).
 */
export default async function MembersPage({ searchParams }: PageProps<"/members">) {
  await requireStaffSession();
  const t = await getTranslator();
  const locale = await getAdminLocale();
  const DATE = dateTimeFormat(locale, DATE_OPTIONS);
  const filters = readMemberFilters(await searchParams);
  const list = await serverRead(
    `${ADMIN_MEMBERS_API}${memberListQuery(filters)}`,
    AdminMemberListResponseSchema,
  );
  if (!list.ok) {
    return (
      <div className="space-y-8">
        <PageHeader icon="key" title={t("members.title")} />
        <div className="rounded-2xl border border-dashed border-line-strong bg-surface">
          {list.status === 403 ? (
            <EmptyState icon="shield" title={t("members.noAccess")}>
              {t("members.noAccessText")}
            </EmptyState>
          ) : (
            <ErrorState title={t("members.loadError")}>{t("members.tryAgainLater")}</ErrorState>
          )}
        </div>
      </div>
    );
  }
  const { items, total, page, pageSize, counts, sites } = list.data;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const filtered = hasMemberFilters(filters);
  return (
    <div className="space-y-6 sm:space-y-8">
      <PageHeader icon="key" title={t("members.title")} description={t("members.description")} />
      <nav aria-label={t("members.list.statusFilter")} className="flex flex-wrap gap-2">
        {CUSTOMER_MEMBERSHIP_STATUSES.map((s) => (
          <Link
            key={s}
            href={memberListHref({ ...filters, status: filters.status === s ? "" : s, page: 1 })}
            aria-current={filters.status === s ? "true" : undefined}
            className={cx(
              "inline-flex items-center gap-2 rounded-full border px-3 py-1 text-sm transition-colors",
              filters.status === s
                ? "border-petrol bg-petrol-soft text-petrol-strong"
                : "border-line text-ink-2 hover:bg-surface-2",
            )}
          >
            {t(`members.status.${s}`)}
            <span className="tabular-nums text-ink-3">{counts[s] ?? 0}</span>
          </Link>
        ))}
      </nav>
      <Panel
        id="members"
        title={t("members.title")}
        description={t("members.list.shown", { count: total })}
        bodyClassName="px-0! pb-2! pt-3!"
      >
        <form
          method="get"
          action="/members"
          role="search"
          aria-label={t("members.list.searchLabel")}
          className="border-b border-line px-5 pb-4 sm:px-6"
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,2fr)_repeat(2,minmax(0,1fr))_auto]">
            <label className="relative block">
              <span className="sr-only">{t("members.list.searchLabel")}</span>
              <Icon
                name="search"
                size={17}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-3"
              />
              <input
                type="search"
                name="q"
                defaultValue={filters.q}
                maxLength={200}
                placeholder={t("members.list.searchPlaceholder")}
                className={cx(FIELD, "pl-9")}
              />
            </label>
            <label>
              <span className="sr-only">{t("members.list.site")}</span>
              <select name="site" defaultValue={filters.site} className={FIELD}>
                <option value="">{t("members.list.allSites")}</option>
                {sites.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span className="sr-only">{t("members.list.statusFilter")}</span>
              <select name="status" defaultValue={filters.status} className={FIELD}>
                <option value="">{t("members.list.anyStatus")}</option>
                {CUSTOMER_MEMBERSHIP_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {t(`members.status.${s}`)}
                  </option>
                ))}
              </select>
            </label>
            <button type="submit" className={buttonStyles.primary}>
              {t("members.list.apply")}
            </button>
          </div>
          {filtered ? (
            <Link href="/members" className={cx(buttonStyles.ghost, "mt-3")}>
              {t("members.list.clear")}
            </Link>
          ) : null}
        </form>
        {items.length === 0 ? (
          <EmptyState
            icon="key"
            title={filtered ? t("members.list.noMatches") : t("members.list.empty")}
          >
            {filtered ? t("members.list.noMatchesText") : t("members.list.emptyText")}
          </EmptyState>
        ) : (
          <ul className="divide-y divide-line">
            {items.map((m) => (
              <li key={m.id}>
                <Link
                  href={`/members/${m.id}`}
                  className="grid grid-cols-1 gap-1 px-5 py-3.5 transition-colors hover:bg-surface-2 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1.2fr)] sm:items-center sm:gap-4 sm:px-6"
                >
                  <span className="min-w-0">
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="truncate font-medium text-ink">
                        {m.displayName ?? m.email}
                      </span>
                      <StatusPill tone={MEMBER_STATUS_TONE[m.status]}>
                        {t(`members.status.${m.status}`)}
                      </StatusPill>
                    </span>
                    <span className="block truncate text-sm text-ink-3">{m.email}</span>
                  </span>
                  <span className="min-w-0 text-sm text-ink-2">
                    <span className="block truncate">{m.company ?? "—"}</span>
                    <span className="block truncate text-ink-3">
                      {m.country ? countryName(m.country, locale) : ""}
                    </span>
                  </span>
                  <span className="flex flex-wrap items-center gap-2 text-sm text-ink-3 sm:justify-end">
                    <StatusPill tone="neutral">{SITE_SHORT[m.siteKey]}</StatusPill>
                    <span className="tabular-nums">
                      {t("members.list.registered", { date: DATE.format(new Date(m.createdAt)) })}
                    </span>
                    <span className="tabular-nums">
                      {m.lastLoginAt
                        ? t("members.list.lastLogin", {
                            date: DATE.format(new Date(m.lastLoginAt)),
                          })
                        : t("members.list.neverSignedIn")}
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        {pages > 1 ? (
          <div className="flex items-center justify-between gap-3 border-t border-line px-5 pt-3 sm:px-6">
            {page > 1 ? (
              <Link
                href={memberListHref({ ...filters, page: page - 1 })}
                className={buttonStyles.secondary}
              >
                {t("members.list.previous")}
              </Link>
            ) : (
              <span />
            )}
            <span className="text-sm text-ink-3">{t("members.list.page", { page, pages })}</span>
            {page < pages ? (
              <Link
                href={memberListHref({ ...filters, page: page + 1 })}
                className={buttonStyles.secondary}
              >
                {t("members.list.next")}
              </Link>
            ) : (
              <span />
            )}
          </div>
        ) : null}
      </Panel>
    </div>
  );
}
