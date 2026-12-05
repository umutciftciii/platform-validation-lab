import type { Metadata } from "next";
import Link from "next/link";
import { ADMIN_MEMBERS_API, AdminMemberDetailSchema } from "@dream/contracts";
import { PageHeader, SITE_SHORT } from "../../../../components/catalog/parts";
import { MemberDecisions, MemberDocuments } from "../../../../components/members/member-manage";
import { EmptyState, ErrorState, Panel, StatusPill } from "../../../../components/ui";
import { ADMIN_TIME_ZONE } from "../../../../lib/i18n/config";
import { dateTimeFormat } from "../../../../lib/i18n/format";
import { getAdminLocale, getTranslator } from "../../../../lib/i18n/server";
import { countryName, STATUS_TONE, statusLabel } from "../../../../lib/leads-view";
import { MEMBER_STATUS_TONE } from "../../../../lib/members-view";
import { serverRead } from "../../../../lib/server-api";
import { requireStaffSession } from "../../../../lib/server-session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return { title: t("members.title") };
}

const DATE_OPTIONS: Intl.DateTimeFormatOptions = {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: ADMIN_TIME_ZONE,
};

/**
 * DP-039 / DP-040 (ADR-037): one membership — profile, status history, decisions (activate,
 * suspend, reopen; membership:manage with a fresh step-up), member document access, and the CRM
 * people and leads of the same site and address (only with crm:read / lead:read there). Reading
 * it is audited (member.viewed).
 */
export default async function MemberPage({ params }: PageProps<"/members/[id]">) {
  await requireStaffSession();
  const t = await getTranslator();
  const locale = await getAdminLocale();
  const DATE = dateTimeFormat(locale, DATE_OPTIONS);
  const { id } = await params;
  const back = { href: "/members", label: t("members.detail.back") };
  const res = await serverRead(
    `${ADMIN_MEMBERS_API}/${encodeURIComponent(id)}`,
    AdminMemberDetailSchema,
  );
  if (!res.ok) {
    return (
      <div className="space-y-8">
        <PageHeader icon="key" title={t("members.title")} back={back} />
        <div className="rounded-2xl border border-dashed border-line-strong bg-surface">
          {res.status === 404 || res.status === 403 ? (
            <EmptyState icon="key" title={t("members.detail.notFound")}>
              {t("members.detail.notFoundText")}
            </EmptyState>
          ) : (
            <ErrorState title={t("members.loadError")}>{t("members.tryAgainLater")}</ErrorState>
          )}
        </div>
      </div>
    );
  }
  const m = res.data;
  const when = (iso: string | null) =>
    iso ? DATE.format(new Date(iso)) : t("members.detail.none");
  const canDecide = m.actions.activate || m.actions.suspend || m.actions.reopen;
  return (
    <div className="space-y-6 sm:space-y-8">
      <PageHeader
        icon="key"
        title={m.displayName ?? m.email}
        back={back}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <StatusPill tone={MEMBER_STATUS_TONE[m.status]}>
              {t(`members.status.${m.status}`)}
            </StatusPill>
            <StatusPill tone="neutral">{SITE_SHORT[m.siteKey]}</StatusPill>
          </span>
        }
      />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <div className="space-y-6">
          <Panel
            id="decisions"
            title={t("members.detail.decisions")}
            description={t("members.detail.decisionsText")}
          >
            {m.statusReason ? (
              <p className="mb-4 rounded-lg bg-surface-2 px-3 py-2 text-sm text-ink-2">
                <span className="font-medium text-ink">{t("members.detail.reason")}: </span>
                {m.statusReason}
              </p>
            ) : null}
            {canDecide ? (
              <MemberDecisions id={m.id} version={m.version} actions={m.actions} />
            ) : (
              <p className="text-sm text-ink-3">{t("members.detail.readOnly")}</p>
            )}
          </Panel>
          <Panel
            id="member-documents"
            title={t("members.documents.title")}
            description={t("members.documents.text")}
          >
            <MemberDocuments
              id={m.id}
              version={m.version}
              allMemberDocuments={m.allMemberDocuments}
              documents={m.documents.map((d) => ({
                ...d,
                grantedAtLabel: DATE.format(new Date(d.grantedAt)),
              }))}
              canManage={m.actions.manageDocuments}
            />
          </Panel>
        </div>
        <div className="space-y-6">
          <Panel id="profile" title={t("members.detail.profile")}>
            <dl className="grid grid-cols-1 gap-4 text-sm sm:grid-cols-2 lg:grid-cols-1">
              {[
                [t("members.detail.email"), m.email],
                [t("members.detail.name"), m.displayName ?? t("members.detail.none")],
                [t("members.detail.company"), m.company ?? t("members.detail.none")],
                [t("members.detail.jobTitle"), m.jobTitle ?? t("members.detail.none")],
                [t("members.detail.phone"), m.phone ?? t("members.detail.none")],
                [
                  t("members.detail.country"),
                  m.country ? countryName(m.country, locale) : t("members.detail.none"),
                ],
                // i18n-ignore: language names are shown as they name themselves
                [t("members.detail.language"), m.locale === "nl" ? "Nederlands" : "English"],
              ].map(([k, v]) => (
                <div key={k} className="min-w-0">
                  <dt className="text-ink-3">{k}</dt>
                  <dd className="mt-0.5 break-words text-ink">{v}</dd>
                </div>
              ))}
            </dl>
          </Panel>
          <Panel id="timeline" title={t("members.detail.timeline")}>
            <dl className="grid grid-cols-1 gap-3 text-sm">
              {[
                [t("members.detail.registered"), when(m.createdAt)],
                [t("members.detail.verified"), when(m.verifiedAt)],
                [t("members.detail.activated"), when(m.activatedAt)],
                [t("members.detail.suspended"), when(m.suspendedAt)],
                [
                  t("members.detail.decided"),
                  m.decidedAt
                    ? t("members.detail.decidedBy", {
                        date: DATE.format(new Date(m.decidedAt)),
                        name: m.decidedBy ?? "—",
                      })
                    : t("members.detail.none"),
                ],
                [t("members.detail.lastLogin"), when(m.lastLoginAt)],
              ].map(([k, v]) => (
                <div key={k} className="flex flex-wrap justify-between gap-x-4">
                  <dt className="text-ink-3">{k}</dt>
                  <dd className="tabular-nums text-ink">{v}</dd>
                </div>
              ))}
            </dl>
          </Panel>
          {m.crm ? (
            <Panel
              id="crm"
              title={t("members.detail.crm")}
              description={t("members.detail.crmText")}
            >
              {m.crm.people.length === 0 ? (
                <p className="text-sm text-ink-3">{t("members.detail.crmEmpty")}</p>
              ) : (
                <ul className="space-y-2 text-sm">
                  {m.crm.people.map((p) => (
                    <li key={p.id} className="flex flex-wrap justify-between gap-x-3">
                      <Link
                        href={`/crm/people/${p.id}`}
                        className="font-medium text-petrol-strong hover:underline"
                      >
                        {p.name}
                      </Link>
                      {p.companyId ? (
                        <Link
                          href={`/crm/companies/${p.companyId}`}
                          className="text-ink-2 hover:underline"
                        >
                          {p.companyName ?? "—"}
                        </Link>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          ) : null}
          {m.leads ? (
            <Panel
              id="leads"
              title={t("members.detail.leads")}
              description={t("members.detail.leadsText")}
            >
              {m.leads.items.length === 0 ? (
                <p className="text-sm text-ink-3">{t("members.detail.leadsEmpty")}</p>
              ) : (
                <ul className="space-y-2 text-sm">
                  {m.leads.items.map((l) => (
                    <li key={l.id} className="flex flex-wrap items-center justify-between gap-x-3">
                      <Link href={`/leads/${l.id}`} className="text-petrol-strong hover:underline">
                        {t("members.detail.leadRequested", {
                          date: DATE.format(new Date(l.lastRequestAt)),
                        })}
                      </Link>
                      {l.status in STATUS_TONE ? (
                        <StatusPill tone={STATUS_TONE[l.status as keyof typeof STATUS_TONE]}>
                          {statusLabel(l.status as keyof typeof STATUS_TONE, t)}
                        </StatusPill>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          ) : null}
        </div>
      </div>
    </div>
  );
}
