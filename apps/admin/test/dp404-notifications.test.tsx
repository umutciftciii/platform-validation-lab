// DP-404 (ADR-034): the notification center in the console — the bell (count in words, panel,
// links, mark all, phone layout), the notifications page (filters in the address, pages, read
// state in words, leads and people never named, a hidden record as "no longer available"), the
// settings (one switch per category, in-app only), TR/EN, the old CRM route, the user menu, and
// the tab-to-tab signal (BroadcastChannel, storage fallback). The API and the database decide
// every access.
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ADMIN_NOTIFICATIONS_API,
  ADMIN_NOTIFICATIONS_PREFERENCES_API,
  type NotificationItem,
  type NotificationListResponse,
  type NotificationSummaryResponse,
} from "@dream/contracts";
import { LocaleProvider } from "../components/i18n/locale-provider";
import type { AdminLocale } from "../lib/i18n/config";
import { createTranslator } from "../lib/i18n/translate";

const ui = vi.hoisted(() => ({ locale: "en" as AdminLocale, pathname: "/" }));
const reads = new Map<string, unknown>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (name === "dp-admin-locale" ? { value: ui.locale } : undefined),
    has: () => false,
  }),
  headers: async () => new Headers(),
}));
vi.mock("../lib/server-api", () => ({
  serverRead: async (p: string, schema: { parse(v: unknown): unknown }) => {
    if (!reads.has(p)) return { ok: false, status: 500, code: "INTERNAL" };
    return { ok: true, data: schema.parse(reads.get(p)) };
  },
}));
vi.mock("../lib/server-session", () => ({
  requireStaffSession: async () => ({ user: { id: ME }, features: { aiCenter: false } }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => undefined, refresh: () => undefined, replace: () => undefined }),
  usePathname: () => ui.pathname,
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  },
}));

const ME = "0190f3a0-0000-7000-8000-000000009100";
const BV = "0190f3a0-0000-7000-8000-000000000001";
const T1 = "0190f3a0-0000-7000-8000-000000000401";
const L1 = "0190f3a0-0000-7000-8000-000000000701";
const E1 = "0190f3a0-0000-7000-8000-000000000601";
const MB = "0190f3a0-0000-7000-8000-000000000801";
const SITE = { id: BV, key: "BV" as const, name: "Dream Petroleum BV" };

const n = (id: number, over: Partial<NotificationItem>): NotificationItem => ({
  id: `0190f3a0-0000-7000-8000-0000000009${String(id).padStart(2, "0")}`,
  category: "TASKS",
  type: "TASK_ASSIGNED",
  site: SITE,
  href: `/crm/tasks/${T1}`,
  createdAt: `2026-12-01T1${id}:00:00.000Z`,
  readAt: null,
  title: "Send the price list",
  secondary: null,
  params: { source: null, status: null, code: null, at: null },
  ...over,
});
const EMAIL = n(5, {
  category: "EMAIL",
  type: "EMAIL_RECEIVED",
  href: `/crm/email/messages/${E1}?mailboxId=${MB}`,
  title: "Fresh offer",
  secondary: "Partner 404",
});
const LEAD = n(4, {
  category: "CRM",
  type: "LEAD_CREATED",
  href: `/leads/${L1}`,
  title: null,
  params: { source: "CONTACT_FORM", status: null, code: null, at: null },
});
const OVERDUE = n(3, {
  type: "TASK_OVERDUE",
  readAt: "2026-12-01T13:30:00.000Z",
  params: { source: null, status: null, code: null, at: "2026-11-30T16:00:00.000Z" },
});
const GONE = n(2, { title: null });
const MAILBOX = n(1, {
  category: "SYSTEM",
  type: "MAILBOX_PROBLEM",
  href: "/crm/email/settings",
  title: "sales@dream.test",
  params: { source: null, status: "REAUTH_REQUIRED", code: "token_revoked", at: null },
});
const ALL = [EMAIL, LEAD, OVERDUE, GONE, MAILBOX];

const { NotificationBell } = await import("../components/notifications/notification-bell");
const { notificationText } = await import("../components/notifications/notification-text");
const { default: NotificationsPage } = await import("../app/(console)/notifications/page");
const { default: SettingsPage } = await import("../app/(console)/notifications/settings/page");
const { default: OldCrmPage } = await import("../app/(console)/crm/notifications/page");
const { UserMenu } = await import("../components/shell/user-menu");
const { AppShell } = await import("../components/shell/app-shell");
const { breadcrumbLabel } = await import("../lib/navigation");

function html(node: ReactElement, locale: AdminLocale = ui.locale): string {
  return renderToStaticMarkup(<LocaleProvider locale={locale}>{node}</LocaleProvider>);
}
const page = async (p: Promise<ReactElement>, locale: AdminLocale = "en") => {
  ui.locale = locale;
  return html(await p, locale);
};
const search = (q: Record<string, string> = {}) =>
  ({ params: Promise.resolve({}), searchParams: Promise.resolve(q) }) as never;

afterEach(() => {
  reads.clear();
  ui.locale = "en";
  ui.pathname = "/";
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("DP-404 the bell", () => {
  const SUMMARY: NotificationSummaryResponse = { unread: 4, notifications: ALL };

  it("shows the unread count in words and as a badge; the panel lists the newest with links", () => {
    const out = html(<NotificationBell initial={SUMMARY} />);
    expect(out).toContain("Notifications, 4 unread");
    expect(out).toMatch(/aria-hidden="true"[^>]*>4<\/span>/);
    for (const text of [
      "New e-mail",
      "Fresh offer",
      "From Partner 404",
      "New lead",
      "Contact form · Dream Petroleum BV",
      "Task overdue",
      "No longer available to you.",
      "Mailbox needs attention",
      "Access was withdrawn: connect it again.",
      "Mark all as read",
      "View all",
    ]) {
      expect(out, text).toContain(text);
    }
    expect(out).toContain(`href="/crm/email/messages/${E1}?mailboxId=${MB}"`);
    expect(out).toContain(`href="/leads/${L1}"`);
    expect(out).toContain('href="/notifications"');
    expect(out).toContain('href="/notifications/settings"');
    expect(out).toContain('aria-haspopup="dialog"');
    // Phones: the panel takes the screen's width; from sm on it hangs under the bell.
    expect(out).toContain("fixed inset-x-2");
    expect(out).toContain("sm:absolute");
    // Read state in words for screen readers, not by colour alone.
    expect(out).toContain(">Unread<");
    expect(out).toContain(">Read<");
  });

  it("caps the badge, says nothing is unread when nothing is, and speaks Turkish", () => {
    expect(html(<NotificationBell initial={{ unread: 250, notifications: ALL }} />)).toContain(
      ">99+<",
    );
    const none = html(<NotificationBell initial={{ unread: 0, notifications: [] }} />);
    expect(none).toContain(">Notifications<");
    expect(none).toContain("No notifications yet.");
    expect(none).not.toContain("Mark all as read");
    const tr = html(<NotificationBell initial={SUMMARY} />, "tr");
    for (const text of [
      "Bildirimler, 4 okunmamış",
      "Yeni e-posta",
      "Gönderen: Partner 404",
      "İletişim formu · Dream Petroleum BV",
      "Tümünü okundu işaretle",
      "Tümünü gör",
    ]) {
      expect(tr, text).toContain(text);
    }
  });
});

describe("DP-404 the notifications page", () => {
  const LIST: NotificationListResponse = { notifications: ALL, unread: 4, next: "c1" };

  it("lists every notification with its kind, category, state and record; filters in the address", async () => {
    reads.set(ADMIN_NOTIFICATIONS_API, LIST);
    const out = await page(NotificationsPage(search()));
    for (const text of [
      "Notifications",
      "no e-mail, SMS or browser push is sent",
      "4 unread",
      "Mark all as read",
      "Mark as read",
      "Mark as unread",
      "Was due",
      "CRM and leads",
      "Older notifications",
      "Notification settings",
    ]) {
      expect(out, text).toContain(text);
    }
    expect(out).toContain('href="/notifications?state=unread"');
    expect(out).toContain('href="/notifications?category=EMAIL"');
    expect(out).toContain('href="/notifications?before=c1"');
    expect(out).toMatch(/aria-current="page"[^>]*>All</);
    // Leads are never named: the source and the site only.
    expect(out).toContain("Contact form · Dream Petroleum BV");
  });

  it("keeps the filters together, pages back to the newest, and speaks Turkish", async () => {
    reads.set(`${ADMIN_NOTIFICATIONS_API}?state=unread&category=TASKS&before=c1`, {
      notifications: [GONE],
      unread: 4,
      next: null,
    });
    const out = await page(
      NotificationsPage(search({ state: "unread", category: "TASKS", before: "c1" })),
    );
    expect(out).toContain('href="/notifications?state=unread&amp;category=TASKS"');
    expect(out).toContain('href="/notifications?state=read&amp;category=TASKS"');
    expect(out).toContain('href="/notifications?state=unread"');
    expect(out).toContain("Back to the newest");
    expect(out).not.toContain("Older notifications");
    reads.set(`${ADMIN_NOTIFICATIONS_API}?state=read`, {
      notifications: [],
      unread: 0,
      next: null,
    });
    expect(await page(NotificationsPage(search({ state: "read" })))).toContain(
      "No notifications here.",
    );
    reads.set(ADMIN_NOTIFICATIONS_API, LIST);
    const tr = await page(NotificationsPage(search()), "tr");
    for (const text of [
      "Bildirimler",
      "Okunmamış",
      "Okunmuş",
      "CRM ve lead&#x27;ler",
      "Daha eski bildirimler",
    ]) {
      expect(tr, text).toContain(text);
    }
    // An unknown filter is ignored (the API is asked for all).
    expect(await page(NotificationsPage(search({ state: "maybe", category: "SMS" })))).toContain(
      "4 unread",
    );
  });

  it("says when the list cannot be read", async () => {
    expect(await page(NotificationsPage(search()))).toContain(
      "The notifications could not be loaded",
    );
  });
});

describe("DP-404 the settings", () => {
  it("one switch per category with its meaning, in-app only", async () => {
    reads.set(ADMIN_NOTIFICATIONS_PREFERENCES_API, {
      preferences: { EMAIL: true, TASKS: false, MEETINGS: true, CRM: true, SYSTEM: true },
    });
    const out = await page(SettingsPage());
    expect(out.match(/role="switch"/g)).toHaveLength(5);
    expect(out).toMatch(/id="notification-category-TASKS"[^>]*aria-checked="false"/);
    expect(out).not.toMatch(/id="notification-category-TASKS"[^>]* checked=""/);
    expect(out).toMatch(/id="notification-category-EMAIL"[^>]* checked=""/);
    for (const text of [
      "Notification settings",
      "no e-mail, SMS or browser push is sent",
      "new mail only, never the history scan",
      "Problems with the mailboxes and calendars you connected.",
      "Save settings",
    ]) {
      expect(out, text).toContain(text);
    }
    const tr = await page(SettingsPage(), "tr");
    expect(tr).toContain("Bildirim ayarları");
    expect(tr).toContain("Ayarları kaydet");
    reads.clear();
    expect(await page(SettingsPage())).toContain("Your notification settings could not be loaded");
  });
});

describe("DP-404 texts, the old route and the user menu", () => {
  const t = createTranslator("en");
  const f = (iso: string) => iso.slice(0, 10);

  it("reads every type; leads and people never by name; a hidden record as no longer available", () => {
    expect(notificationText(LEAD, t, f)).toMatchObject({
      kind: "New lead",
      title: "Contact form · Dream Petroleum BV",
    });
    expect(
      notificationText(n(6, { type: "PERSON_OWNER_ASSIGNED", category: "CRM", title: "x" }), t, f)
        .title,
    ).toBe("A contact person · Dream Petroleum BV");
    expect(notificationText(GONE, t, f)).toMatchObject({
      title: "No longer available to you.",
      available: false,
    });
    expect(notificationText(OVERDUE, t, f).detail).toBe("Was due 2026-11-30");
    expect(notificationText(EMAIL, t, f).detail).toBe("From Partner 404");
    expect(notificationText(MAILBOX, t, f).detail).toBe("Access was withdrawn: connect it again.");
    expect(notificationText(n(7, {}), t, f).detail).toBe("Dream Petroleum BV");
  });

  it("sends the CRM's old notifications page to the center", () => {
    expect(() => OldCrmPage()).toThrow("NEXT_REDIRECT /notifications");
  });

  it("links the notification settings from the account menu", () => {
    const out = html(<UserMenu user={{ name: "Mira", email: "mira@dream.test" }} />);
    expect(out).toContain('href="/notifications/settings"');
    expect(out).toContain("Notification settings");
  });
});

describe("DP-404 tab to tab", () => {
  const settle = () => new Promise((r) => setTimeout(r, 50));

  it("a change in one tab reaches the other tabs (BroadcastChannel)", async () => {
    vi.stubGlobal("window", { BroadcastChannel: globalThis.BroadcastChannel });
    const tabA = await import("../lib/notifications-client");
    vi.resetModules();
    const tabB = await import("../lib/notifications-client");
    let heardB = 0;
    let heardA = 0;
    const offB = tabB.onOtherTabChange(() => heardB++);
    const offA = tabA.onOtherTabChange(() => heardA++);
    let local = 0;
    const offLocal = tabA.onLocalChange(() => local++);
    tabA.changed();
    await settle();
    expect(local).toBe(1);
    expect(heardB).toBe(1);
    // A tab does not hear its own signal.
    expect(heardA).toBe(0);
    offA();
    offB();
    offLocal();
  });

  it("falls back to the storage event without BroadcastChannel", async () => {
    const listeners: ((e: { key: string }) => void)[] = [];
    const store = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: { setItem: (k: string, v: string) => store.set(k, v) },
      addEventListener: (_: string, fn: (e: { key: string }) => void) => listeners.push(fn),
      removeEventListener: () => undefined,
    });
    const tab = await import("../lib/notifications-client");
    let heard = 0;
    tab.onOtherTabChange(() => heard++);
    tab.announceChange();
    const [key] = [...store.keys()];
    expect(key).toBe("dp-admin-notifications:changed");
    // The browser fires "storage" in the other tabs; here we hand it over.
    for (const fn of listeners) fn({ key: key! });
    for (const fn of listeners) fn({ key: "unrelated" });
    expect(heard).toBe(1);
  });
});

describe("DP-416 the breadcrumb names the notification pages", () => {
  const crumb = (pathname: string, locale: AdminLocale) => {
    ui.pathname = pathname;
    const out = html(
      <AppShell user={{ name: "Mira", email: "mira@dream.test" }} environmentLabel="Test">
        <p>page</p>
      </AppShell>,
      locale,
    );
    const nav =
      /<nav aria-label="(?:Breadcrumb|Konum)"[^>]*>([\s\S]*?)<\/nav>/.exec(out)?.[1] ?? "";
    return nav
      .replace(/<svg[\s\S]*?<\/svg>/g, "")
      .replace(/<[^>]+>/g, "|")
      .split("|")
      .filter(Boolean);
  };

  it.each([
    ["/notifications", "tr", ["Yönetim", "Bildirimler"]],
    ["/notifications", "en", ["Admin", "Notifications"]],
    ["/notifications/settings", "tr", ["Yönetim", "Bildirim ayarları"]],
    ["/notifications/settings", "en", ["Admin", "Notification settings"]],
  ] as const)("%s (%s) → %j", (pathname, locale, expected) => {
    expect(crumb(pathname, locale)).toEqual(expected);
  });

  it("never repeats the console's name; navigation items keep their own name", () => {
    expect(breadcrumbLabel("/notifications")).toBe("notifications.page.title");
    expect(breadcrumbLabel("/notifications/settings")).toBe("notifications.settings.title");
    expect(breadcrumbLabel("/staff")).toBe("nav.items.staff.label");
    // A page that is neither: the console's name once.
    expect(breadcrumbLabel("/unknown-page")).toBeNull();
    expect(crumb("/unknown-page", "tr")).toEqual(["Yönetim"]);
    expect(crumb("/unknown-page", "en")).toEqual(["Admin"]);
  });
});
