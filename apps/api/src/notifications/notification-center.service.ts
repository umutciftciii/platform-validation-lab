/**
 * DP-404 (ADR-034): the notification center — the caller's own in-app notifications.
 *
 * - Every request runs in the caller's own database context (`staffData`): row-level security
 *   answers and changes the caller's notifications and switches only; the database never lets the
 *   API make or delete a notification (they are made by triggers on the source records and by
 *   `notification_reminders_run`).
 * - A notification holds ids, kinds, codes and times. The title and second line are read here
 *   from the record, in the same context, so the reader sees exactly what their access lets them
 *   see now; a record that is gone or hidden answers null (the console says "no longer
 *   available"). Leads and people are never named (no customer data in a notification).
 * - Marking read stamps the database's time; "all" marks only the notifications made up to the
 *   given moment (the list the caller saw). Reads are not audited (the bell asks every
 *   30 seconds); marking and switching are, with counts only.
 */
import { Inject, Injectable } from "@nestjs/common";
import {
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_PAGE_SIZE,
  NOTIFICATION_SUMMARY_MAX,
  NotificationCategorySchema,
  NotificationPreferencesInputSchema,
  NotificationReadInputSchema,
  NotificationStateSchema,
  NotificationUnreadInputSchema,
  type LeadSource,
  type NotificationCategory,
  type NotificationCountResponse,
  type NotificationItem,
  type NotificationListResponse,
  type NotificationPreferences,
  type NotificationPreferencesResponse,
  type NotificationSummaryResponse,
  type NotificationType,
} from "@dream/contracts";
import { ApiError, parseBody } from "../iam/http/api-error.js";
import type { RequestContext } from "../iam/http/request-context.js";
import { StaffAccessService, type StaffAccess } from "../iam/staff/access.js";

/** The caller's database context (row-level security as the session's staff member). */
type Tx = Parameters<Parameters<StaffAccess["staffData"]>[0]>[0];

/** The permission named in this module's audit events: a staff member's own notifications. */
const OWN = "notifications:own";

const ROW_SELECT = {
  id: true,
  siteId: true,
  category: true,
  type: true,
  entityType: true,
  entityId: true,
  href: true,
  data: true,
  createdAt: true,
  readAt: true,
} as const;

interface Row {
  id: string;
  siteId: string;
  category: NotificationCategory;
  type: NotificationType;
  entityType: string;
  entityId: string;
  href: string;
  data: unknown;
  createdAt: Date;
  readAt: Date | null;
}

const invalid = (path: string, rule = "invalid") =>
  new ApiError("VALIDATION_FAILED", [{ path, rule }]);

/** `before` cursor: `<createdAt ISO>_<id>`. */
export function encodeCursor(row: { createdAt: Date; id: string }): string {
  return `${row.createdAt.toISOString()}_${row.id}`;
}

export function decodeCursor(value: string): { createdAt: Date; id: string } {
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z)_([0-9a-f-]{36})$/i.exec(value);
  const at = m ? new Date(m[1]!) : null;
  if (!m || !at || Number.isNaN(at.getTime())) throw invalid("before");
  return { createdAt: at, id: m[2]!.toLowerCase() };
}

function single(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

/** Connecting (and so reading) one's own mailbox (CRM-6, ADR-032 D15). */
const MAILBOX_CONNECT = "mailbox:connect";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The mailbox whose copy an e-mail notification is about (`data.mailboxId`), or null. */
function mailboxOf(data: unknown): string | null {
  const d = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  const v = str(d["mailboxId"]);
  return v && UUID.test(v) ? v.toLowerCase() : null;
}

function params(data: unknown): NotificationItem["params"] {
  const d = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  const source = str(d["source"]);
  const status = str(d["status"]);
  const at = str(d["at"]);
  const when = at ? new Date(at) : null;
  return {
    source:
      source === "CONTACT_FORM" || source === "DOCUMENT_REQUEST" ? (source as LeadSource) : null,
    status: status === "ERROR" || status === "REAUTH_REQUIRED" ? status : null,
    code: str(d["code"])?.slice(0, 64) ?? null,
    at: when && !Number.isNaN(when.getTime()) ? when.toISOString() : null,
  };
}

@Injectable()
export class NotificationCenterService {
  constructor(@Inject(StaffAccessService) private readonly access: StaffAccessService) {}

  private site(access: StaffAccess, siteId: string) {
    const s = access.sites.find((x) => x.id === siteId);
    return { id: siteId, key: s?.key ?? ("BV" as const), name: s?.name ?? "" };
  }

  private auditDb(access: StaffAccess) {
    return access.db({ siteIds: [], includePlatform: true });
  }

  /** Reads the records the rows are about, in the caller's context (null where hidden). */
  private async describe(
    access: StaffAccess,
    tx: Tx,
    rows: readonly Row[],
  ): Promise<NotificationItem[]> {
    const ids = (kind: string) => [
      ...new Set(rows.filter((r) => r.entityType === kind).map((r) => r.entityId)),
    ];
    const taskIds = ids("task");
    const meetingIds = ids("meeting");
    const companyIds = ids("company");
    // An e-mail's subject and sender are private content: read only through the copy in the
    // reader's own mailbox the notification names (not detached, the reader its owner, with
    // mailbox:connect on its site). The message's own read rule also admits staff with site
    // e-mail access to a CRM-linked message; that is not enough here.
    const connectSites = new Set(access.sitesWith(MAILBOX_CONNECT));
    const emailCopies = [
      ...new Map(
        rows
          .filter((r) => r.entityType === "email" && connectSites.has(r.siteId))
          .flatMap((r) => {
            const mailboxId = mailboxOf(r.data);
            return mailboxId
              ? [[`${mailboxId}:${r.entityId}`, { mailboxId, messageId: r.entityId }] as const]
              : [];
          }),
      ).values(),
    ];
    const mailboxIds = ids("mailbox");
    const calendarIds = ids("calendar");
    const [tasks, meetings, companies, emails, mailboxes, calendars] = await Promise.all([
      taskIds.length
        ? tx.crmTask.findMany({ where: { id: { in: taskIds } }, select: { id: true, title: true } })
        : [],
      meetingIds.length
        ? tx.crmMeeting.findMany({
            where: { id: { in: meetingIds } },
            select: { id: true, title: true },
          })
        : [],
      companyIds.length
        ? tx.crmCompany.findMany({
            where: { id: { in: companyIds } },
            select: { id: true, name: true },
          })
        : [],
      emailCopies.length
        ? tx.crmEmailMailboxMessage.findMany({
            where: {
              OR: emailCopies,
              detachedAt: null,
              siteId: { in: [...connectSites] },
              mailbox: { ownerUserId: access.userId },
            },
            select: {
              mailboxId: true,
              messageId: true,
              message: { select: { subject: true, fromName: true, fromAddress: true } },
            },
          })
        : [],
      mailboxIds.length
        ? tx.crmMailbox.findMany({
            where: { id: { in: mailboxIds }, ownerUserId: access.userId },
            select: { id: true, address: true },
          })
        : [],
      calendarIds.length
        ? tx.crmCalendarConnection.findMany({
            where: { id: { in: calendarIds } },
            select: { id: true, address: true },
          })
        : [],
    ]);
    const title = new Map<string, string>();
    const secondary = new Map<string, string>();
    for (const t of tasks) title.set(`task:${t.id}`, t.title);
    for (const m of meetings) title.set(`meeting:${m.id}`, m.title);
    for (const c of companies) title.set(`company:${c.id}`, c.name);
    for (const c of emails) {
      const key = `email:${c.messageId}@${c.mailboxId}`;
      title.set(key, c.message.subject);
      secondary.set(key, c.message.fromName?.trim() || c.message.fromAddress);
    }
    for (const m of mailboxes) title.set(`mailbox:${m.id}`, m.address);
    for (const c of calendars) title.set(`calendar:${c.id}`, c.address);
    return rows.map((r) => {
      const key =
        r.entityType === "email"
          ? `email:${r.entityId}@${mailboxOf(r.data) ?? ""}`
          : `${r.entityType}:${r.entityId}`;
      return {
        id: r.id,
        category: r.category,
        type: r.type,
        site: this.site(access, r.siteId),
        href: r.href,
        createdAt: r.createdAt.toISOString(),
        readAt: r.readAt?.toISOString() ?? null,
        title: title.get(key) ?? null,
        secondary: secondary.get(key) ?? null,
        params: params(r.data),
      };
    });
  }

  private unreadCount(tx: Tx, userId: string): Promise<number> {
    return tx.notification.count({ where: { userId, readAt: null } });
  }

  async list(
    ctx: RequestContext,
    query: { state?: unknown; category?: unknown; before?: unknown },
  ): Promise<NotificationListResponse> {
    const access = await this.access.begin(ctx);
    const stateRaw = single(query.state) ?? "all";
    const state = NotificationStateSchema.safeParse(stateRaw);
    if (!state.success) throw invalid("state");
    const categoryRaw = single(query.category);
    const category = categoryRaw ? NotificationCategorySchema.safeParse(categoryRaw) : null;
    if (category && !category.success) throw invalid("category");
    const beforeRaw = single(query.before);
    const before = beforeRaw ? decodeCursor(beforeRaw) : null;
    return access.staffData(async (tx) => {
      const where = {
        userId: access.userId,
        ...(state.data === "unread" ? { readAt: null } : {}),
        ...(state.data === "read" ? { readAt: { not: null } } : {}),
        ...(category?.success ? { category: category.data } : {}),
        ...(before
          ? {
              OR: [
                { createdAt: { lt: before.createdAt } },
                { createdAt: before.createdAt, id: { lt: before.id } },
              ],
            }
          : {}),
      };
      const [rows, unread] = await Promise.all([
        tx.notification.findMany({
          where,
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: NOTIFICATION_PAGE_SIZE + 1,
          select: ROW_SELECT,
        }) as Promise<Row[]>,
        this.unreadCount(tx, access.userId),
      ]);
      const page = rows.slice(0, NOTIFICATION_PAGE_SIZE);
      const last = page[page.length - 1];
      return {
        notifications: await this.describe(access, tx, page),
        unread,
        next: rows.length > NOTIFICATION_PAGE_SIZE && last ? encodeCursor(last) : null,
      };
    });
  }

  /** The bell: the unread count and the newest notifications. Not audited (polled). */
  async summary(ctx: RequestContext): Promise<NotificationSummaryResponse> {
    const access = await this.access.begin(ctx);
    return access.staffData(async (tx) => {
      const [rows, unread] = await Promise.all([
        tx.notification.findMany({
          where: { userId: access.userId },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: NOTIFICATION_SUMMARY_MAX,
          select: ROW_SELECT,
        }) as Promise<Row[]>,
        this.unreadCount(tx, access.userId),
      ]);
      return { unread, notifications: await this.describe(access, tx, rows) };
    });
  }

  async markRead(ctx: RequestContext, body: unknown): Promise<NotificationCountResponse> {
    const access = await this.access.begin(ctx);
    const input = parseBody(NotificationReadInputSchema, body);
    const ids = "ids" in input ? [...new Set(input.ids.map((i) => i.toLowerCase()))] : null;
    const until = "all" in input && input.until ? new Date(input.until) : null;
    const result = await access.staffData(async (tx) => {
      const res = await tx.notification.updateMany({
        where: {
          userId: access.userId,
          readAt: null,
          ...(ids ? { id: { in: ids } } : {}),
          ...(until ? { createdAt: { lte: until } } : {}),
        },
        // The database stamps its own time (notification_guard).
        data: { readAt: new Date() },
      });
      return { changed: res.count, unread: await this.unreadCount(tx, access.userId) };
    });
    await access.audit(this.auditDb(access), {
      action: "notifications.marked_read",
      resourceType: "notification",
      resourceId: ids?.length === 1 ? ids[0]! : null,
      siteId: null,
      permission: OWN,
      metadata: { changed: result.changed, all: ids === null },
    });
    return result;
  }

  async markUnread(ctx: RequestContext, body: unknown): Promise<NotificationCountResponse> {
    const access = await this.access.begin(ctx);
    const input = parseBody(NotificationUnreadInputSchema, body);
    const ids = [...new Set(input.ids.map((i) => i.toLowerCase()))];
    const result = await access.staffData(async (tx) => {
      const res = await tx.notification.updateMany({
        where: { userId: access.userId, readAt: { not: null }, id: { in: ids } },
        data: { readAt: null },
      });
      return { changed: res.count, unread: await this.unreadCount(tx, access.userId) };
    });
    await access.audit(this.auditDb(access), {
      action: "notifications.marked_unread",
      resourceType: "notification",
      resourceId: ids.length === 1 ? ids[0]! : null,
      siteId: null,
      permission: OWN,
      metadata: { changed: result.changed },
    });
    return result;
  }

  private async readPreferences(tx: Tx, userId: string): Promise<NotificationPreferences> {
    const rows = await tx.notificationPreference.findMany({
      where: { userId },
      select: { category: true, enabled: true },
    });
    const out = Object.fromEntries(NOTIFICATION_CATEGORIES.map((c) => [c, true])) as Record<
      NotificationCategory,
      boolean
    >;
    for (const r of rows) out[r.category] = r.enabled;
    return out;
  }

  async preferences(ctx: RequestContext): Promise<NotificationPreferencesResponse> {
    const access = await this.access.begin(ctx);
    const preferences = await access.staffData((tx) => this.readPreferences(tx, access.userId));
    return { preferences };
  }

  async setPreferences(
    ctx: RequestContext,
    body: unknown,
  ): Promise<NotificationPreferencesResponse> {
    const access = await this.access.begin(ctx);
    const input = parseBody(NotificationPreferencesInputSchema, body);
    const changes = Object.entries(input.preferences) as [NotificationCategory, boolean][];
    const preferences = await access.staffData(async (tx) => {
      for (const [category, enabled] of changes) {
        await tx.notificationPreference.upsert({
          where: { userId_category: { userId: access.userId, category } },
          create: { userId: access.userId, category, enabled },
          update: { enabled },
        });
      }
      return this.readPreferences(tx, access.userId);
    });
    await access.audit(this.auditDb(access), {
      action: "notifications.preferences_changed",
      resourceType: "notification_preference",
      resourceId: null,
      siteId: null,
      permission: OWN,
      metadata: { changes: Object.fromEntries(changes) },
    });
    return { preferences };
  }
}
