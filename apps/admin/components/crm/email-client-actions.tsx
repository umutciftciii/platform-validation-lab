"use client";
/**
 * DP-391 (ADR-032 D24): the mail client's browser actions — "Refresh" (the page's data again,
 * no full reload) and marking an opened received e-mail read (once per message; the list is
 * refreshed only when something changed, so the unread mark disappears without a loop).
 * DP-392 (ADR-032 D25): per copy, with "Mark as unread" and the provider's outcome.
 */
import type { CrmEmailCopy } from "@dream/contracts";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { markEmailRead } from "../../lib/crm-email-client";
import { useT } from "../i18n/locale-provider";
import { Icon } from "../icons";
import { buttonStyles, cx, Spinner } from "../ui";
import { errorCodeText } from "./email-mailboxes";

export function RefreshButton() {
  const t = useT();
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      onClick={() => start(() => router.refresh())}
      disabled={pending}
      aria-busy={pending || undefined}
      className={buttonStyles.secondary}
    >
      {pending ? <Spinner size={14} /> : <Icon name="refresh" size={16} />}
      <span>{pending ? t("crmEmail.client.refreshing") : t("crmEmail.client.refresh")}</span>
    </button>
  );
}

/**
 * Marks the shown copy of a received e-mail read for its owner (rendered only when that copy may
 * be unread). DP-392: the copy in `mailboxId` only; the list is refreshed when something changed.
 */
export function MarkRead({ messageId, mailboxId }: { messageId: string; mailboxId: string }) {
  const router = useRouter();
  const done = useRef<string | null>(null);
  useEffect(() => {
    const key = `${messageId}:${mailboxId}`;
    if (done.current === key) return;
    done.current = key;
    void markEmailRead(messageId, mailboxId).then((res) => {
      if (res.ok && res.data.outcome === "updated") router.refresh();
    });
  }, [messageId, mailboxId, router]);
  return null;
}

/**
 * DP-392 (ADR-032 D25): the read state of one copy — "Mark as unread" / "Mark as read" — and what
 * became of the last change at the provider (waiting, failed, not permitted, not addressable).
 */
export function ReadState({ messageId, copy }: { messageId: string; copy: CrmEmailCopy }) {
  const t = useT();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState(false);
  if (copy.direction !== "INBOUND" || copy.read === null) return null;
  const toggle = () =>
    start(async () => {
      setError(false);
      const res = await markEmailRead(messageId, copy.mailboxId, !copy.read);
      if (!res.ok) {
        setError(true);
        return;
      }
      router.refresh();
    });
  const sync = copy.readSync;
  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        onClick={toggle}
        disabled={pending}
        aria-busy={pending || undefined}
        className={buttonStyles.secondary}
      >
        {pending ? <Spinner size={14} /> : null}
        <span>
          {pending
            ? t("crmEmail.message.marking")
            : copy.read
              ? t("crmEmail.message.markUnread")
              : t("crmEmail.message.markRead")}
        </span>
      </button>
      {sync ? (
        <p
          key="sync"
          role="status"
          className={cx("text-xs", sync === "PENDING" ? "text-ink-3" : "text-amber-ink")}
        >
          {sync === "FAILED"
            ? t("crmEmail.message.readSync.FAILED", {
                reason: errorCodeText(copy.readSyncError ?? "other", t),
              })
            : t(`crmEmail.message.readSync.${sync}`)}
        </p>
      ) : null}
      {error ? (
        <p key="error" role="alert" className="text-xs text-danger">
          {t("crmEmail.message.readFailed")}
        </p>
      ) : null}
    </div>
  );
}
