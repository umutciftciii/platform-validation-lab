import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { ADMIN_CRM_TASKS_API, CrmTaskResponseSchema } from "@dream/contracts";
import { PageHeader, SITE_SHORT } from "../../../../../components/catalog/parts";
import { TaskActions } from "../../../../../components/crm/task-actions";
import { PRIORITY_TONE, TASK_TONE } from "../../../../../components/crm/task-list";
import { EmptyState, ErrorState, Panel, StatusPill } from "../../../../../components/ui";
import { ADMIN_TIME_ZONE } from "../../../../../lib/i18n/config";
import { dateTimeFormat } from "../../../../../lib/i18n/format";
import { getAdminLocale, getTranslator } from "../../../../../lib/i18n/server";
import { serverRead } from "../../../../../lib/server-api";
import { requireStaffSession } from "../../../../../lib/server-session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return { title: t("crmTasks.detail.title") };
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-1 py-2.5 sm:grid-cols-[11rem_minmax(0,1fr)] sm:gap-4">
      <dt className="text-sm text-ink-3">{label}</dt>
      <dd className="min-w-0 whitespace-pre-line break-words text-sm text-ink">{children}</dd>
    </div>
  );
}

function one(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * CRM R4 (DP-354, ADR-032 D19): one task — what, about which company and person (links to their
 * profiles), who is responsible, the start day, the due time (overdue marked), the priority and
 * the reminder; the actions (edit, start, done, cancel, reopen) for staff who may change it.
 */
export default async function TaskPage({ params, searchParams }: PageProps<"/crm/tasks/[id]">) {
  await requireStaffSession();
  const t = await getTranslator();
  const locale = await getAdminLocale();
  const { id } = await params;
  const query = await searchParams;
  const res = await serverRead(
    `${ADMIN_CRM_TASKS_API}/${encodeURIComponent(id)}`,
    CrmTaskResponseSchema,
  );
  const back = { href: "/crm/tasks", label: t("crmTasks.form.backToTasks") };
  if (!res.ok) {
    return (
      <div className="space-y-8">
        <PageHeader icon="list" title={t("crmTasks.detail.title")} back={back} />
        <div className="rounded-2xl border border-dashed border-line-strong bg-surface">
          {res.status === 404 ? (
            <EmptyState icon="list" title={t("crmTasks.detail.notFound")}>
              {t("crmTasks.detail.notFoundText")}
            </EmptyState>
          ) : res.status === 403 ? (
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
  const full = dateTimeFormat(locale, {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: ADMIN_TIME_ZONE,
    timeZoneName: "short",
  });
  const day = dateTimeFormat(locale, {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
  const stamp = dateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: ADMIN_TIME_ZONE,
  });
  const notSet = <span className="text-ink-3">{t("crm.common.notSet")}</span>;
  const closed = task.status === "DONE" || task.status === "CANCELLED";
  return (
    <div className="space-y-6">
      <PageHeader
        icon="list"
        title={task.title}
        back={back}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <StatusPill tone="neutral">{SITE_SHORT[task.site.key]}</StatusPill>
            <StatusPill tone={TASK_TONE[task.status]}>
              {t(`crmTasks.status.${task.status}`)}
            </StatusPill>
            <StatusPill tone={PRIORITY_TONE[task.priority]}>
              {t("crmTasks.priorityLabel", { priority: t(`crmTasks.priority.${task.priority}`) })}
            </StatusPill>
            {task.overdue ? (
              <StatusPill key="overdue" tone="amber">
                {t("crmTasks.detail.overdue")}
              </StatusPill>
            ) : null}
          </span>
        }
      />
      {one(query["saved"]) === "1" ? (
        <p role="status" className="text-sm text-success">
          {t("crmTasks.form.saved")}
        </p>
      ) : null}
      <TaskActions task={task} />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <Panel title={t("crmTasks.detail.title")}>
          <dl className="divide-y divide-line">
            <Row label={t("crmTasks.fields.dueAt")}>
              <span className={task.overdue ? "font-medium text-danger" : "tabular-nums"}>
                {full.format(new Date(task.dueAt))}
              </span>
            </Row>
            <Row label={t("crmTasks.fields.startsOn")}>
              {task.startsOn ? day.format(new Date(`${task.startsOn}T12:00:00Z`)) : notSet}
            </Row>
            <Row label={t("crmTasks.fields.companyId")}>
              {task.company ? (
                <Link
                  key="c"
                  href={`/crm/companies/${task.company.id}`}
                  className="text-petrol-strong underline-offset-2 hover:underline"
                >
                  {task.company.name}
                </Link>
              ) : (
                notSet
              )}
            </Row>
            <Row label={t("crmTasks.fields.personId")}>
              {task.person ? (
                <Link
                  key="p"
                  href={`/crm/people/${task.person.id}`}
                  className="text-petrol-strong underline-offset-2 hover:underline"
                >
                  {task.person.displayName ?? t("crm.timeline.unnamedPerson")}
                </Link>
              ) : (
                notSet
              )}
            </Row>
            <Row label={t("crmTasks.fields.ownerUserId")}>
              <span>{task.owner.displayName}</span>
              {task.owner.active ? null : (
                <span className="text-ink-3"> {t("crm.common.noLongerAccess")}</span>
              )}
            </Row>
            <Row label={t("crmTasks.fields.priority")}>
              {t(`crmTasks.priority.${task.priority}`)}
            </Row>
            <Row label={t("crmTasks.fields.remindAt")}>
              {task.remindAt ? full.format(new Date(task.remindAt)) : t("crmTasks.form.noReminder")}
            </Row>
            <Row label={t("crmTasks.fields.description")}>{task.description ?? notSet}</Row>
          </dl>
        </Panel>
        <Panel title={t("crmTasks.detail.record")}>
          <dl className="divide-y divide-line">
            <Row label={t("crmTasks.detail.createdBy")}>
              <span>{task.createdBy.displayName}</span>
              <span> · </span>
              <span className="tabular-nums">{stamp.format(new Date(task.createdAt))}</span>
            </Row>
            <Row label={t("crmTasks.detail.updatedBy")}>
              <span>{task.updatedBy.displayName}</span>
              <span> · </span>
              <span className="tabular-nums">{stamp.format(new Date(task.updatedAt))}</span>
            </Row>
            {task.completedAt ? (
              <Row key="done" label={t("crmTasks.status.DONE")}>
                <span className="tabular-nums">{stamp.format(new Date(task.completedAt))}</span>
              </Row>
            ) : null}
            {task.cancelledAt ? (
              <Row key="cancelled" label={t("crmTasks.status.CANCELLED")}>
                <span className="tabular-nums">{stamp.format(new Date(task.cancelledAt))}</span>
              </Row>
            ) : null}
          </dl>
          {closed ? (
            <p key="closed" className="mt-3 text-xs text-ink-3">
              {t("crmTasks.detail.closed", { status: t(`crmTasks.status.${task.status}`) })}
            </p>
          ) : null}
        </Panel>
      </div>
    </div>
  );
}
