"use client";
/**
 * CRM R3 (DP-353, ADR-032 D18): the author's sends — state (sending, sent, failed), attempts,
 * the reason of a failure, the warning when no answer came (the e-mail may have left), and
 * "Send again" for a failed one (the same send, never a second e-mail).
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { CrmEmailOutbound } from "@dream/contracts";
import { retrySend } from "../../lib/crm-email-client";
import { ADMIN_TIME_ZONE } from "../../lib/i18n/config";
import { dateTimeFormat } from "../../lib/i18n/format";
import { FormMessage } from "../catalog/parts";
import { useAdminLocale, useT } from "../i18n/locale-provider";
import { buttonStyles, Spinner, StatusPill, type PillTone } from "../ui";
import { sendErrorText } from "./email-compose";
import { messageHref } from "./email-parts";

const TONE: Record<CrmEmailOutbound["status"], PillTone> = {
  SENDING: "amber",
  SENT: "success",
  FAILED: "danger",
};

export function OutboxList({ items }: { items: readonly CrmEmailOutbound[] }) {
  const t = useT();
  const locale = useAdminLocale();
  const router = useRouter();
  const DATE = dateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: ADMIN_TIME_ZONE,
  });
  const [pending, setPending] = useState<string | null>(null);
  const [note, setNote] = useState<{ id: string; kind: "error" | "success"; text: string } | null>(
    null,
  );

  async function retry(o: CrmEmailOutbound) {
    setPending(o.id);
    setNote(null);
    const res = await retrySend(o.id);
    setPending(null);
    if (!res.ok) {
      setNote({ id: o.id, kind: "error", text: res.message });
      return;
    }
    setNote(
      res.data.outbound.status === "SENT"
        ? { id: o.id, kind: "success", text: t("crmEmail.outbox.retried") }
        : {
            id: o.id,
            kind: "error",
            text: `${t("crmEmail.outbox.retryFailed")} ${sendErrorText(res.data.outbound.lastErrorCode, t)}`,
          },
    );
    router.refresh();
  }

  if (items.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-line-strong p-4">
        <p className="text-sm font-medium text-ink">{t("crmEmail.outbox.empty")}</p>
      </div>
    );
  }
  return (
    <ul className="space-y-3">
      {items.map((o) => (
        <li key={o.id} className="rounded-xl border border-line bg-surface p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="break-words text-sm font-semibold text-ink">
                {o.subject || t("crmEmail.message.noSubject")}
              </p>
              <p className="mt-0.5 break-all text-xs text-ink-3">
                {t("crmEmail.outbox.to", { value: [...o.to, ...o.cc].join(", ") })}
              </p>
              <p className="mt-0.5 text-xs text-ink-3">
                <span>{o.mailbox.address}</span>
                <span>{" · "}</span>
                <time dateTime={o.lastAttemptAt ?? o.createdAt}>
                  {DATE.format(new Date(o.sentAt ?? o.lastAttemptAt ?? o.createdAt))}
                </time>
                <span>{" · "}</span>
                <span>{t("crmEmail.outbox.attempts", { count: o.attempts })}</span>
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <StatusPill tone={TONE[o.status]}>
                {t(`crmEmail.outbox.status.${o.status}`)}
              </StatusPill>
              {o.status === "SENT" && o.messageId ? (
                <Link key="open" href={messageHref(o.messageId)} className={buttonStyles.ghost}>
                  {t("crmEmail.outbox.open")}
                </Link>
              ) : null}
              {o.retryable ? (
                <button
                  key="retry"
                  type="button"
                  disabled={pending !== null}
                  onClick={() => void retry(o)}
                  className={buttonStyles.secondary}
                >
                  {pending === o.id ? <Spinner size={14} /> : null}
                  <span>
                    {pending === o.id ? t("crmEmail.outbox.retrying") : t("crmEmail.outbox.retry")}
                  </span>
                </button>
              ) : null}
            </div>
          </div>
          {o.status === "FAILED" ? (
            <p key="reason" className="mt-2 text-xs text-danger">
              {sendErrorText(o.lastErrorCode, t)}
            </p>
          ) : null}
          {o.outcomeUncertain ? (
            <p
              key="uncertain"
              className="mt-2 rounded-lg bg-amber-soft px-3 py-2 text-xs text-ink ring-1 ring-inset ring-amber/30"
            >
              {t("crmEmail.outbox.uncertain")}
            </p>
          ) : null}
          {note?.id === o.id ? (
            <div key="note" className="mt-2">
              <FormMessage kind={note.kind}>
                <span>{note.text}</span>
              </FormMessage>
            </div>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
