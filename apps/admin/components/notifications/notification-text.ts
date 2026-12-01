/**
 * DP-404 (ADR-034): how a notification reads — its kind, the record's name as the reader sees it
 * now (from the API), and one line of detail. Leads and people are never named (the API gives no
 * personal data); a record the reader no longer sees reads as "no longer available".
 */
import type { NotificationItem } from "@dream/contracts";
import type { Translate } from "../../lib/i18n/types";

export interface NotificationText {
  kind: string;
  title: string;
  /** False when the record is gone or hidden (the title is then the "no longer available" line). */
  available: boolean;
  detail: string | null;
}

export function notificationText(
  n: NotificationItem,
  t: Translate,
  formatDate: (iso: string) => string,
): NotificationText {
  const kind = t(`notifications.types.${n.type}`);
  const site = n.site.name;
  if (n.type === "LEAD_CREATED" || n.type === "LEAD_ASSIGNED") {
    const source = n.params.source
      ? t(`notifications.detail.leadSources.${n.params.source}`)
      : kind;
    return {
      kind,
      title: t("notifications.detail.lead", { source, site }),
      available: true,
      detail: null,
    };
  }
  if (n.type === "PERSON_OWNER_ASSIGNED") {
    return {
      kind,
      title: t("notifications.detail.person", { site }),
      available: true,
      detail: null,
    };
  }
  const available = n.title !== null;
  const title = n.title ?? t("notifications.detail.gone");
  let detail: string | null = site;
  if (n.type === "EMAIL_RECEIVED" && n.secondary) {
    detail = t("notifications.detail.from", { from: n.secondary });
  } else if (
    (n.type === "TASK_REMINDER" || n.type === "TASK_OVERDUE" || n.type === "MEETING_REMINDER") &&
    n.params.at
  ) {
    detail = t(`notifications.detail.at.${n.type}`, { date: formatDate(n.params.at) });
  } else if ((n.type === "MAILBOX_PROBLEM" || n.type === "CALENDAR_PROBLEM") && n.params.status) {
    detail = t(`notifications.detail.status.${n.params.status}`);
  }
  return { kind, title, available, detail };
}
