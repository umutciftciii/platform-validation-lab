"use client";
/**
 * DP-391 (ADR-032 D24): the mail client's browser actions — "Refresh" (the page's data again,
 * no full reload) and marking an opened received e-mail read (once per message; the list is
 * refreshed only when something changed, so the unread mark disappears without a loop).
 * DP-392 (ADR-032 D25): per copy, with "Mark as unread" and the provider's outcome.
 */
import type { CrmEmailCopy } from "@dream/contracts";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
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
 * DP-401: which copy this page session last opened. Opening is a navigation to a copy (another
 * message, another copy, or the same one again after looking at a different one, or a new page
 * load) — not a re-render: `router.refresh()` after "Mark as unread", the Refresh button or any
 * other data refresh keeps the same copy open and must not read it again.
 */
const lastOpened: { key: string | null } = { key: null };

/**
 * DP-401: whether showing this copy is an opening that marks it read: true only the first time
 * the copy is shown after another one (or after the page loaded) and only while it is unread.
 * Records the copy either way, so a later re-render of the same copy never reads it.
 */
export function openingMarksRead(
  key: string,
  unread: boolean,
  state: { key: string | null } = lastOpened,
): boolean {
  if (state.key === key) return false;
  state.key = key;
  return unread;
}

/**
 * Marks the shown copy of a received e-mail read when it is opened (DP-391; DP-392: that copy
 * only). Rendered for every received copy shown, read or not, so the opening is recorded even
 * when the copy is already read. DP-401: before, it was rendered only while the copy was unread;
 * "Mark as unread" refreshed the view, mounted it again with an empty guard and the copy was read
 * again at once (≈200 ms later). Now a re-render of the same copy never reads it again.
 */
export function MarkRead({
  messageId,
  mailboxId,
  unread,
}: {
  messageId: string;
  mailboxId: string;
  unread: boolean;
}) {
  const router = useRouter();
  useEffect(() => {
    if (!openingMarksRead(`${messageId}:${mailboxId}`, unread)) return;
    void markEmailRead(messageId, mailboxId).then((res) => {
      if (res.ok && res.data.outcome === "updated") router.refresh();
    });
  }, [messageId, mailboxId, unread, router]);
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
