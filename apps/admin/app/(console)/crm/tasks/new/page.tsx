import type { Metadata } from "next";
import {
  ADMIN_CRM_COMPANIES_API,
  ADMIN_CRM_PEOPLE_API,
  ADMIN_CRM_TASKS_API,
  CrmCompanyDetailResponseSchema,
  CrmPersonProfileResponseSchema,
  CrmTaskListResponseSchema,
} from "@dream/contracts";
import { PageHeader } from "../../../../../components/catalog/parts";
import { TaskForm, type TaskFormInitial } from "../../../../../components/crm/task-form";
import { EmptyState, ErrorState, Panel } from "../../../../../components/ui";
import { getTranslator } from "../../../../../lib/i18n/server";
import { serverRead } from "../../../../../lib/server-api";
import { requireStaffSession } from "../../../../../lib/server-session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return { title: t("crmTasks.form.titleNew") };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/**
 * CRM R4 (DP-354, ADR-032 D19): create a task. Opened from the Tasks screen or from a company's
 * or person's profile (`companyId` / `personId`: that company or person is filled in, on its
 * site; a person's company comes with them).
 */
export default async function NewTaskPage({ searchParams }: PageProps<"/crm/tasks/new">) {
  const session = await requireStaffSession();
  const t = await getTranslator();
  const query = await searchParams;
  const companyId = one(query["companyId"]);
  const personId = one(query["personId"]);
  const [sitesRes, companyRes, personRes] = await Promise.all([
    serverRead(`${ADMIN_CRM_TASKS_API}?view=mine`, CrmTaskListResponseSchema),
    companyId && UUID.test(companyId)
      ? serverRead(`${ADMIN_CRM_COMPANIES_API}/${companyId}`, CrmCompanyDetailResponseSchema)
      : Promise.resolve(null),
    personId && UUID.test(personId)
      ? serverRead(`${ADMIN_CRM_PEOPLE_API}/${personId}`, CrmPersonProfileResponseSchema)
      : Promise.resolve(null),
  ]);
  const back = companyRes?.ok
    ? {
        href: `/crm/companies/${companyRes.data.company.id}?tab=tasks`,
        label: t("crmTasks.form.backToCompany"),
      }
    : personRes?.ok
      ? {
          href: `/crm/people/${personRes.data.person.id}?tab=tasks`,
          label: t("crmTasks.form.backToPerson"),
        }
      : { href: "/crm/tasks", label: t("crmTasks.form.backToTasks") };
  const header = (
    <PageHeader
      icon="list"
      title={t("crmTasks.form.titleNew")}
      description={t("crmTasks.form.intro")}
      back={back}
    />
  );
  if (!sitesRes.ok) {
    return (
      <div className="space-y-8">
        {header}
        <div className="rounded-2xl border border-dashed border-line-strong bg-surface">
          {sitesRes.status === 403 ? (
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
  const initial: TaskFormInitial = {};
  if (companyRes?.ok) {
    initial.siteId = companyRes.data.company.siteId;
    initial.company = { id: companyRes.data.company.id, name: companyRes.data.company.name };
  }
  if (personRes?.ok) {
    const p = personRes.data.person;
    initial.siteId = p.siteId;
    initial.person = { id: p.id, displayName: p.displayName };
    if (!initial.company && p.company) initial.company = { id: p.company.id, name: p.company.name };
  }
  return (
    <div className="space-y-6">
      {header}
      <Panel title={t("crmTasks.form.titleNew")}>
        <TaskForm sites={sitesRes.data.sites} initial={initial} currentUserId={session.user.id} />
      </Panel>
    </div>
  );
}
