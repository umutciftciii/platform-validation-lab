/**
 * CRM R4 (DP-354, ADR-032 D19): tasks and in-app notifications from the browser, through the
 * admin's same-origin proxy. The API decides every change (crm:manage on the site, the
 * responsible staff member, a closed task); refusals map to readable messages that name the field
 * (`crmTasks.errors`).
 */
import {
  ADMIN_CRM_NOTIFICATIONS_API,
  ADMIN_CRM_TASKS_API,
  CRM_TASK_RULES,
  ErrorBodySchema,
  type CrmNotificationCountResponse,
  type CrmNotificationReadInput,
  type CrmTaskCreateInput,
  type CrmTaskResponse,
  type CrmTaskStatusInput,
  type CrmTaskUpdateInput,
} from "@dream/contracts";
import type { Translate } from "./i18n/types";
import { browserT, codeMessage } from "./staff-client";

/** Fields of the task form (errors point at them). */
export const TASK_FIELDS = [
  "siteId",
  "title",
  "description",
  "companyId",
  "personId",
  "ownerUserId",
  "startsOn",
  "dueAt",
  "priority",
  "remindAt",
  "status",
] as const;
export type TaskField = (typeof TASK_FIELDS)[number];
export type TaskRule = (typeof CRM_TASK_RULES)[number];

export type TaskCall<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; message: string; field: TaskField | null; rule: TaskRule | null };

/** The message of a refused task request, from the error envelope. */
export function taskErrorMessage(
  json: unknown,
  t: Translate,
): { message: string; field: TaskField | null; rule: TaskRule | null } {
  const parsed = ErrorBodySchema.safeParse(json);
  if (!parsed.success) return { message: t("crmTasks.errors.saveFailed"), field: null, rule: null };
  const { code, details } = parsed.data.error;
  const detail = details.find(
    (d): d is { path: string; rule: string } =>
      typeof d === "object" && d !== null && "path" in d && "rule" in d,
  );
  const path = detail ? (String(detail.path).split(".")[0] ?? "") : "";
  const field = (TASK_FIELDS as readonly string[]).includes(path) ? (path as TaskField) : null;
  const rule =
    detail && (CRM_TASK_RULES as readonly string[]).includes(detail.rule)
      ? (detail.rule as TaskRule)
      : null;
  if (rule) {
    if (rule === "not_here" && field === "companyId") {
      return { message: t("crmTasks.errors.companyNotHere"), field, rule };
    }
    return { message: t(`crmTasks.errors.${rule}`), field, rule };
  }
  if (code === "VALIDATION_FAILED" && field) {
    const key =
      field === "remindAt"
        ? "remindAt"
        : field === "companyId" && detail?.rule === "custom"
          ? "about"
          : null;
    return {
      message: key
        ? t(`crmTasks.errors.${key}`)
        : t("crmTasks.errors.invalidField", { field: t(`crmTasks.fields.${field}`) }),
      field,
      rule: null,
    };
  }
  return {
    message: codeMessage(code, t("crmTasks.errors.saveFailed"), t),
    field: null,
    rule: null,
  };
}

async function call<T>(method: "GET" | "POST", url: string, body?: unknown): Promise<TaskCall<T>> {
  const t = browserT();
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers:
        method === "POST"
          ? { "Content-Type": "application/json", Accept: "application/json" }
          : { Accept: "application/json" },
      ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    return { ok: false, status: 0, message: t("staff.api.unreachable"), field: null, rule: null };
  }
  const json: unknown = await res.json().catch(() => null);
  if (res.ok) return { ok: true, data: json as T };
  return { ok: false, status: res.status, ...taskErrorMessage(json, t) };
}

const enc = encodeURIComponent;

export const createTask = (body: CrmTaskCreateInput) =>
  call<CrmTaskResponse>("POST", ADMIN_CRM_TASKS_API, body);

export const updateTask = (id: string, body: CrmTaskUpdateInput) =>
  call<CrmTaskResponse>("POST", `${ADMIN_CRM_TASKS_API}/${enc(id)}`, body);

export const setTaskStatus = (id: string, body: CrmTaskStatusInput) =>
  call<CrmTaskResponse>("POST", `${ADMIN_CRM_TASKS_API}/${enc(id)}/status`, body);

export const markNotificationsRead = (body: CrmNotificationReadInput) =>
  call<CrmNotificationCountResponse>("POST", `${ADMIN_CRM_NOTIFICATIONS_API}/read`, body);

export const notificationCount = () =>
  call<CrmNotificationCountResponse>("GET", `${ADMIN_CRM_NOTIFICATIONS_API}/count`);
