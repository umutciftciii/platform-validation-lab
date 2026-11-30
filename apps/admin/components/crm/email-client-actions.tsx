"use client";
/**
 * DP-391 (ADR-032 D24): the mail client's two browser actions — "Refresh" (the page's data again,
 * no full reload) and marking an opened received e-mail read (once per message; the list is
 * refreshed only when something changed, so the unread mark disappears without a loop).
 */
import { useRouter } from "next/navigation";
import { useEffect, useRef, useTransition } from "react";
import { markEmailRead } from "../../lib/crm-email-client";
import { useT } from "../i18n/locale-provider";
import { Icon } from "../icons";
import { buttonStyles, Spinner } from "../ui";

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

/** Marks the shown received e-mail read for its owner (rendered only when it may be unread). */
export function MarkRead({ messageId }: { messageId: string }) {
  const router = useRouter();
  const done = useRef<string | null>(null);
  useEffect(() => {
    if (done.current === messageId) return;
    done.current = messageId;
    void markEmailRead(messageId).then((res) => {
      if (res.ok && res.data.updated > 0) router.refresh();
    });
  }, [messageId, router]);
  return null;
}
