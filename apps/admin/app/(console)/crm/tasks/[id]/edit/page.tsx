import type { Metadata } from "next";
import {
  ADMIN_CRM_TASKS_API,
  CrmTaskListResponseSchema,
  CrmTaskResponseSchema,
} from "@dream/contracts";
import { PageHeader } from "../../../../../../components/catalog/parts";
import { TaskForm } from "../../../../../../components/crm/task-form";
import { EmptyState, ErrorState, Panel } from "../../../../../../components/ui";
import { getTranslator } from "../../../../../../lib/i18n/server";
import { serverRead } from "../../../../../../lib/server-api";
import { requireStaffSession } from "../../../../../../lib/server-session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return { title: t("crmTasks.form.titleEdit") };
}

/** CRM R4 (DP-354, ADR-032 D19): change an open task (a closed one says to reopen it first). */
export default async function EditTaskPage({ params }: PageProps<"/crm/tasks/[id]/edit">) {
  const session = await requireStaffSession();
  const t = await getTranslator();
  const { id } = await params;
  const [res, sitesRes] = await Promise.all([
    serverRead(`${ADMIN_CRM_TASKS_API}/${encodeURIComponent(id)}`, CrmTaskResponseSchema),
    serverRead(`${ADMIN_CRM_TASKS_API}?view=mine`, CrmTaskListResponseSchema),
  ]);
  const back = {
    href: `/crm/tasks/${encodeURIComponent(id)}`,
    label: t("crmTasks.form.backToTask"),
  };
  const header = <PageHeader icon="list" title={t("crmTasks.form.titleEdit")} back={back} />;
  if (!res.ok || !sitesRes.ok) {
    const status = res.ok ? (sitesRes.ok ? 200 : sitesRes.status) : res.status;
    return (
      <div className="space-y-8">
        {header}
        <div className="rounded-2xl border border-dashed border-line-strong bg-surface">
          {status === 404 ? (
            <EmptyState icon="list" title={t("crmTasks.detail.notFound")}>
              {t("crmTasks.detail.notFoundText")}
            </EmptyState>
          ) : status === 403 ? (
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
  const { task } = res.data;
  const open = task.status === "TODO" || task.status === "IN_PROGRESS";
  if (!open || !task.canManage) {
    return (
      <div className="space-y-8">
        {header}
        <div className="rounded-2xl border border-dashed border-line-strong bg-surface">
          <EmptyState icon="list" title={t("crmTasks.form.titleEdit")}>
            {!open ? t("crmTasks.detail.notEditable") : t("crmTasks.detail.readOnly")}
          </EmptyState>
        </div>
      </div>
    );
  }
  return (
    <div className="space-y-6">
      {header}
      <Panel title={task.title}>
        <TaskForm sites={sitesRes.data.sites} task={task} currentUserId={session.user.id} />
      </Panel>
    </div>
  );
}
