import type { Metadata } from "next";
import {
  ADMIN_CRM_COMPANIES_API,
  ADMIN_CRM_OWNERS_API,
  CrmCompanyDetailResponseSchema,
  CrmOwnersResponseSchema,
  UuidSchema,
} from "@dream/contracts";
import { PageHeader } from "../../../../../components/catalog/parts";
import { PersonForm } from "../../../../../components/crm/person-form";
import { EmptyState, ErrorState, Panel } from "../../../../../components/ui";
import { getTranslator } from "../../../../../lib/i18n/server";
import { serverRead } from "../../../../../lib/server-api";
import { requireStaffSession } from "../../../../../lib/server-session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return { title: t("crm.manual.newTitle") };
}

/**
 * CRM-5 (ADR-032 D13, DP-341): a new person entered by hand on a site where the caller manages the
 * CRM — no web request and no company needed. Opened from a company (`?company=<id>`) the person
 * joins that company at once.
 */
export default async function NewPersonPage({ searchParams }: PageProps<"/crm/people/new">) {
  const session = await requireStaffSession();
  const t = await getTranslator();
  const query = await searchParams;
  const raw = typeof query["company"] === "string" ? query["company"] : "";
  const companyId = UuidSchema.safeParse(raw).success ? raw : null;
  const [res, companyRes] = await Promise.all([
    serverRead(ADMIN_CRM_OWNERS_API, CrmOwnersResponseSchema),
    companyId
      ? serverRead(
          `${ADMIN_CRM_COMPANIES_API}/${encodeURIComponent(companyId)}`,
          CrmCompanyDetailResponseSchema,
        )
      : Promise.resolve(null),
  ]);
  const company = companyRes?.ok && companyRes.data.canManage ? companyRes.data.company : null;
  const back = company
    ? { href: `/crm/companies/${company.id}?tab=people`, label: company.name }
    : { href: "/crm/people", label: t("crm.manual.back") };
  if (!res.ok || res.data.sites.length === 0) {
    return (
      <div className="space-y-8">
        <PageHeader icon="staff" title={t("crm.manual.newTitle")} back={back} />
        <div className="rounded-2xl border border-dashed border-line-strong bg-surface">
          {!res.ok && res.status !== 403 ? (
            <ErrorState title={t("crm.peopleList.loadError")}>
              {t("crm.common.tryAgainLater")}
            </ErrorState>
          ) : (
            <EmptyState icon="shield" title={t("crm.manual.noSites")}>
              {t("crm.manual.noSitesText")}
            </EmptyState>
          )}
        </div>
      </div>
    );
  }
  const { sites } = res.data;
  return (
    <div className="space-y-6 sm:space-y-8">
      <PageHeader
        icon="staff"
        title={t("crm.manual.newTitle")}
        description={t("crm.manual.newDescription")}
        back={back}
      />
      <Panel id="new-person" title={t("crm.manual.profile")} className="max-w-4xl">
        <PersonForm
          mode="create"
          sites={sites.map((s) => s.site)}
          ownersBySite={Object.fromEntries(sites.map((s) => [s.site.id, s.owners]))}
          viewerId={session.user.id}
          company={company ? { id: company.id, name: company.name, siteId: company.siteId } : null}
        />
      </Panel>
    </div>
  );
}
