/**
 * DP-404 (ADR-034): the console's calls of the notification center and its tab-to-tab signal.
 *
 * - Same-origin requests through the admin proxy (GET, and POST with a JSON body and no query
 *   string: ADR-013 D4).
 * - `announceChange()` tells the console's other tabs that the caller's notifications changed
 *   (read, unread, all read, settings): a BroadcastChannel where the browser has one, a storage
 *   event otherwise. Every tab then asks the API again, so all of them show the same state; the
 *   timer (NOTIFICATION_POLL_SECONDS) catches up a tab that missed the signal.
 */
import {
  ADMIN_NOTIFICATIONS_PREFERENCES_API,
  ADMIN_NOTIFICATIONS_READ_API,
  ADMIN_NOTIFICATIONS_SUMMARY_API,
  ADMIN_NOTIFICATIONS_UNREAD_API,
  NOTIFICATION_CHANNEL,
  NotificationSummaryResponseSchema,
  type NotificationCountResponse,
  type NotificationPreferencesInput,
  type NotificationPreferencesResponse,
  type NotificationReadInput,
  type NotificationSummaryResponse,
  type NotificationUnreadInput,
} from "@dream/contracts";

export type NotificationCall<T> = { ok: true; data: T } | { ok: false; status: number };

async function call<T>(
  method: "GET" | "POST",
  url: string,
  body?: unknown,
): Promise<NotificationCall<T>> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers:
        method === "POST"
          ? { "Content-Type": "application/json", Accept: "application/json" }
          : { Accept: "application/json" },
      ...(method === "POST" ? { body: JSON.stringify(body ?? {}) } : {}),
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    return { ok: false, status: 0 };
  }
  if (!res.ok) return { ok: false, status: res.status };
  const json: unknown = await res.json().catch(() => null);
  return { ok: true, data: json as T };
}

export async function fetchSummary(): Promise<NotificationCall<NotificationSummaryResponse>> {
  const r = await call<unknown>("GET", ADMIN_NOTIFICATIONS_SUMMARY_API);
  if (!r.ok) return r;
  const parsed = NotificationSummaryResponseSchema.safeParse(r.data);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, status: 0 };
}

export const markRead = (body: NotificationReadInput) =>
  call<NotificationCountResponse>("POST", ADMIN_NOTIFICATIONS_READ_API, body);

export const markUnread = (body: NotificationUnreadInput) =>
  call<NotificationCountResponse>("POST", ADMIN_NOTIFICATIONS_UNREAD_API, body);

export const savePreferences = (body: NotificationPreferencesInput) =>
  call<NotificationPreferencesResponse>("POST", ADMIN_NOTIFICATIONS_PREFERENCES_API, body);

// --- tab to tab ---------------------------------------------------------------------------------

const STORAGE_KEY = `${NOTIFICATION_CHANNEL}:changed`;
let channel: BroadcastChannel | null | undefined;

function openChannel(): BroadcastChannel | null {
  if (channel !== undefined) return channel;
  channel =
    typeof window !== "undefined" && typeof window.BroadcastChannel === "function"
      ? new window.BroadcastChannel(NOTIFICATION_CHANNEL)
      : null;
  return channel;
}

/** Tells the other tabs of this browser that the caller's notifications changed. */
export function announceChange(): void {
  if (typeof window === "undefined") return;
  const ch = openChannel();
  if (ch) {
    ch.postMessage({ type: "changed", at: Date.now() });
    return;
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, String(Date.now()));
  } catch {
    // Storage refused (private mode): the timer catches the other tabs up.
  }
}

/** Calls `onChange` when another tab announces a change; returns the unsubscribe. */
export function onOtherTabChange(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  const ch = openChannel();
  if (ch) {
    const listener = () => onChange();
    ch.addEventListener("message", listener);
    return () => ch.removeEventListener("message", listener);
  }
  const listener = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY) onChange();
  };
  window.addEventListener("storage", listener);
  return () => window.removeEventListener("storage", listener);
}

/** Same-tab listeners (the bell and the page in one tab hear each other). */
const local = new Set<() => void>();

export function onLocalChange(onChange: () => void): () => void {
  local.add(onChange);
  return () => local.delete(onChange);
}

/** After a change in this tab: tell this tab's other parts and the other tabs. */
export function changed(): void {
  for (const fn of local) fn();
  announceChange();
}
