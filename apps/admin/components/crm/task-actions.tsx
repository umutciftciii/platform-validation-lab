"use client";
/**
 * CRM R4 (DP-354, ADR-032 D19): what can be done with a task — edit, start or set back to to do,
 * mark as done or cancel while it is open; reopen once it is done or cancelled. One click each
 * (nothing is lost: a closed task can be reopened); the page then shows the fresh task.
 */
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { CrmTask, CrmTaskStatus } from "@dream/contracts";
import { setTaskStatus } from "../../lib/crm-tasks-client";
import { FormMessage } from "../catalog/parts";
import { useT } from "../i18n/locale-provider";
import { Icon } from "../icons";
import { buttonStyles, Spinner } from "../ui";

export function TaskActions({ task }: { task: CrmTask }) {
  const t = useT();
  const router = useRouter();
  const [busy, setBusy] = useState<CrmTaskStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!task.canManage) {
    return <p className="text-sm text-ink-3">{t("crmTasks.detail.readOnly")}</p>;
  }

  async function go(status: CrmTaskStatus) {
    setBusy(status);
    setError(null);
    const res = await setTaskStatus(task.id, { version: task.version, status });
    setBusy(null);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    router.refresh();
  }

  const open = task.status === "TODO" || task.status === "IN_PROGRESS";
  const button = (status: CrmTaskStatus, label: string, primary = false) => (
    <button
      key={status}
      type="button"
      className={primary ? buttonStyles.primary : buttonStyles.secondary}
      disabled={busy !== null}
      onClick={() => void go(status)}
    >
      {busy === status ? <Spinner key="busy" /> : null}
      <span>{busy === status ? t("crmTasks.detail.busy") : label}</span>
    </button>
  );
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {open ? (
          <>
            <a key="edit" href={`/crm/tasks/${task.id}/edit`} className={buttonStyles.secondary}>
              <Icon name="edit" size={16} />
              <span>{t("crmTasks.detail.edit")}</span>
            </a>
            {button("DONE", t("crmTasks.detail.complete"), true)}
            {task.status === "TODO"
              ? button("IN_PROGRESS", t("crmTasks.detail.start"))
              : button("TODO", t("crmTasks.detail.pause"))}
            {button("CANCELLED", t("crmTasks.detail.cancelTask"))}
          </>
        ) : (
          button("TODO", t("crmTasks.detail.reopen"), true)
        )}
      </div>
      {error ? (
        <FormMessage key="error" kind="error">
          <span>{error}</span>
        </FormMessage>
      ) : null}
    </div>
  );
}
