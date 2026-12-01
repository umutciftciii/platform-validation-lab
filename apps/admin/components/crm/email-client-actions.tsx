"use client";
/**
 * DP-391 (ADR-032 D24): the mail client's browser actions — "Refresh" (the page's data again,
 * no full reload) and marking an opened received e-mail read (once per message; the list is
 * refreshed only when something changed, so the unread mark disappears without a loop).
 * DP-392 (ADR-032 D25): per copy, with "Mark as unread" and the provider's outcome.
 */
import type { CrmEmailCopy } from "@dream/contracts";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  type ComponentProps,
  useEffect,
  useState,
  useSyncExternalStore,
  useTransition,
} from "react";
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
 * DP-401 / DP-414: which copy this tab last opened, and the copy the user asked to open from the
 * list. Opening is a navigation to a copy (another message, another copy, the same one again after
 * looking at a different one, or a click on its row in the list) — not a re-render:
 * `router.refresh()` after "Mark as unread", the Refresh button or any other data refresh keeps the
 * same copy open and must not read it again. DP-414: neither does reloading the page (F5) nor
 * coming back to it through the browser history — the same view is shown again, so a copy the user
 * marked unread stays unread. The state lives in this tab's JavaScript only: tabs never share it,
 * so one tab can neither read a copy for another nor stop another from reading it.
 */
export interface OpeningState {
  key: string | null;
  requested?: string | null;
  version?: number;
}

const opening: OpeningState = { key: null, requested: null, version: 0 };
const listeners = new Set<() => void>();

/** The copy key `messageId:mailboxId` (mailboxId empty when the list row has none). */
export function copyKey(messageId: string, mailboxId: string | null | undefined): string {
  return `${messageId}:${mailboxId ?? ""}`;
}

function sameCopy(requested: string, key: string): boolean {
  if (requested === key) return true;
  // A row without a mailbox (the summary had none) asks for whichever copy is then shown.
  return requested.endsWith(":") && key.startsWith(requested);
}

/**
 * DP-414: the user clicked a message in the list. That is an explicit opening, even for the
 * message already shown (it is read again), and it wakes the trackers so the shown one re-checks.
 */
export function requestOpening(key: string, state: OpeningState = opening): void {
  state.requested = key;
  state.version = (state.version ?? 0) + 1;
  if (state === opening) for (const l of listeners) l();
}

/**
 * DP-414: whether this document was loaded by reloading (F5) or by the browser's back / forward
 * buttons onto a page that already showed this copy (its `?m=` + `?mb=`, or the full message
 * page with `?mailboxId=`) — the same view again, not an opening.
 */
export function restoredView(
  key: string,
  entry: { type: string; name: string } | undefined = navigationEntry(),
): boolean {
  if (!entry || (entry.type !== "reload" && entry.type !== "back_forward")) return false;
  let url: URL;
  try {
    url = new URL(entry.name);
  } catch {
    return false;
  }
  const [messageId, mailboxId] = key.split(":");
  const page = /^\/crm\/email\/messages\/([^/]+)$/.exec(url.pathname);
  const shown = url.searchParams.get("m") ?? (page ? decodeURIComponent(page[1] ?? "") : null);
  if (!shown || shown !== messageId) return false;
  const box = url.searchParams.get("mb") ?? url.searchParams.get("mailboxId");
  return !box || box === mailboxId;
}

function navigationEntry(): { type: string; name: string } | undefined {
  if (typeof performance === "undefined" || typeof performance.getEntriesByType !== "function") {
    return undefined;
  }
  const entry = performance.getEntriesByType("navigation")[0] as
    { type: string; name: string } | undefined;
  return entry;
}

/**
 * DP-401 / DP-414: whether showing this copy is an opening that marks it read — only while it is
 * unread, and only:
 * - when the user asked for it from the list (even if it is the copy already shown), or
 * - the first time it is shown after another copy — except the first copy of a reloaded or
 *   history-restored page, which shows the same view again (DP-414).
 * Records the copy either way, so a later re-render of the same copy never reads it.
 */
export function openingMarksRead(
  key: string,
  unread: boolean,
  state: OpeningState = opening,
  restored: (key: string) => boolean = restoredView,
): boolean {
  if (state.requested && sameCopy(state.requested, key)) {
    state.requested = null;
    state.key = key;
    return unread;
  }
  if (state.key === key) return false;
  const first = state.key === null;
  state.key = key;
  if (first && restored(key)) return false;
  return unread;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Marks the shown copy of a received e-mail read when it is opened (DP-391; DP-392: that copy
 * only). Rendered for every received copy shown, read or not, so the opening is recorded even
 * when the copy is already read. DP-401: before, it was rendered only while the copy was unread;
 * "Mark as unread" refreshed the view, mounted it again with an empty guard and the copy was read
 * again at once (≈200 ms later). Now a re-render of the same copy never reads it again. DP-414:
 * nor does a reload; a click on its row in the list does (it re-checks through `requestOpening`).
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
  const version = useSyncExternalStore(
    subscribe,
    () => opening.version ?? 0,
    () => 0,
  );
  useEffect(() => {
    if (!openingMarksRead(copyKey(messageId, mailboxId), unread)) return;
    void markEmailRead(messageId, mailboxId).then((res) => {
      if (res.ok && res.data.outcome === "updated") router.refresh();
    });
  }, [messageId, mailboxId, unread, router, version]);
  return null;
}

/**
 * DP-414: a message row in the list. Clicking it opens the message — an explicit opening that
 * reads an unread copy even when it is the one already shown. A click that opens a new tab or
 * window (modifier keys, middle button) is not an opening in this tab.
 */
export function OpenMessageLink({
  messageId,
  mailboxId,
  ...props
}: ComponentProps<typeof Link> & { messageId: string; mailboxId: string | null }) {
  const { onClick } = props;
  return (
    <Link
      {...props}
      onClick={(e) => {
        onClick?.(e);
        if (
          e.defaultPrevented ||
          e.button !== 0 ||
          e.metaKey ||
          e.ctrlKey ||
          e.shiftKey ||
          e.altKey
        ) {
          return;
        }
        requestOpening(copyKey(messageId, mailboxId));
      }}
    />
  );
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
