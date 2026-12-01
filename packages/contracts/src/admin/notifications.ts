/**
 * DP-404 (ADR-034): the central in-app notification center of the admin console.
 *
 * - Every staff member has their own notifications, whatever module the event came from: new
 *   inbound e-mail (of the new-mail stream, to the mailbox's owner), new leads (to the staff
 *   reading the site's leads), lead assignment, task and meeting responsibility, company and
 *   person account owner changes, task and meeting reminders (a scheduled worker) and mailbox /
 *   calendar connection problems.
 * - The database makes them (never the API on request), once per event and staff member. A
 *   notification holds ids, kinds, codes and times only; the title and the second line are read
 *   from the record when the list is answered, under the reader's own row-level security
 *   (`title` / `secondary` null: the record is gone or no longer visible to them).
 * - Each staff member switches categories off and on (`NotificationPreferences`); an event of a
 *   switched-off category makes nothing. In-app only: no e-mail, SMS or browser push.
 * - The console asks for the summary on a timer (`NOTIFICATION_POLL_SECONDS`, only while the tab
 *   is visible, at once when it becomes visible) and tells its other tabs about a change, so a
 *   notification read in one tab reads as read in the others.
 * - State-changing requests are POSTs with a JSON body and no query string (ADR-013 D4).
 */
import { z } from "zod";
import { UuidSchema } from "../auth/common.js";
import { LeadSourceSchema } from "../leads.js";
import { CrmSiteSchema } from "./crm.js";

const IsoDate = z.iso.datetime({ offset: true });

export const ADMIN_NOTIFICATIONS_API = "/api/v1/admin/notifications";
export const ADMIN_NOTIFICATIONS_SUMMARY_API = `${ADMIN_NOTIFICATIONS_API}/summary`;
export const ADMIN_NOTIFICATIONS_READ_API = `${ADMIN_NOTIFICATIONS_API}/read`;
export const ADMIN_NOTIFICATIONS_UNREAD_API = `${ADMIN_NOTIFICATIONS_API}/unread`;
export const ADMIN_NOTIFICATIONS_PREFERENCES_API = `${ADMIN_NOTIFICATIONS_API}/preferences`;

/** Notifications of one list page (newest first). */
export const NOTIFICATION_PAGE_SIZE = 30;
/** Notifications of the bell's panel (newest first). */
export const NOTIFICATION_SUMMARY_MAX = 8;
/** How often an open, visible console tab asks for the summary. */
export const NOTIFICATION_POLL_SECONDS = 30;
/** The console's tab-to-tab channel (BroadcastChannel name and the storage-event fallback key). */
export const NOTIFICATION_CHANNEL = "dp-admin-notifications";

export const NOTIFICATION_CATEGORIES = ["EMAIL", "TASKS", "MEETINGS", "CRM", "SYSTEM"] as const;
export const NotificationCategorySchema = z.enum(NOTIFICATION_CATEGORIES);
export type NotificationCategory = z.infer<typeof NotificationCategorySchema>;

export const NOTIFICATION_TYPES = [
  "EMAIL_RECEIVED",
  "LEAD_CREATED",
  "LEAD_ASSIGNED",
  "TASK_ASSIGNED",
  "TASK_REMINDER",
  "TASK_OVERDUE",
  "MEETING_ASSIGNED",
  "MEETING_REMINDER",
  "COMPANY_OWNER_ASSIGNED",
  "PERSON_OWNER_ASSIGNED",
  "MAILBOX_PROBLEM",
  "CALENDAR_PROBLEM",
] as const;
export const NotificationTypeSchema = z.enum(NOTIFICATION_TYPES);
export type NotificationType = z.infer<typeof NotificationTypeSchema>;

/** The category (the switch) of every type; the database holds the same rule. */
export const NOTIFICATION_CATEGORY_OF: Readonly<Record<NotificationType, NotificationCategory>> = {
  EMAIL_RECEIVED: "EMAIL",
  LEAD_CREATED: "CRM",
  LEAD_ASSIGNED: "CRM",
  TASK_ASSIGNED: "TASKS",
  TASK_REMINDER: "TASKS",
  TASK_OVERDUE: "TASKS",
  MEETING_ASSIGNED: "MEETINGS",
  MEETING_REMINDER: "MEETINGS",
  COMPANY_OWNER_ASSIGNED: "CRM",
  PERSON_OWNER_ASSIGNED: "CRM",
  MAILBOX_PROBLEM: "SYSTEM",
  CALENDAR_PROBLEM: "SYSTEM",
};

/** The list filter: all, unread only, read only. */
export const NOTIFICATION_STATES = ["all", "unread", "read"] as const;
export const NotificationStateSchema = z.enum(NOTIFICATION_STATES);
export type NotificationState = z.infer<typeof NotificationStateSchema>;

export const NotificationItemSchema = z.strictObject({
  id: UuidSchema,
  category: NotificationCategorySchema,
  type: NotificationTypeSchema,
  site: CrmSiteSchema,
  /** Where the console opens it (a console path). */
  href: z.string().startsWith("/").max(500),
  createdAt: IsoDate,
  readAt: IsoDate.nullable(),
  /**
   * The record's own name as the reader sees it now: the task's or meeting's title, the
   * company's name, the e-mail's subject, the mailbox's or calendar's address. Null when the
   * record is gone or not visible to the reader, and for leads and people (no personal data).
   */
  title: z.string().nullable(),
  /** The e-mail's sender (name or address), or null. */
  secondary: z.string().nullable(),
  /** Non-personal details. */
  params: z.strictObject({
    /** A lead's source. */
    source: LeadSourceSchema.nullable(),
    /** A connection's status (ERROR / REAUTH_REQUIRED). */
    status: z.enum(["ERROR", "REAUTH_REQUIRED"]).nullable(),
    /** A connection's error code. */
    code: z.string().max(64).nullable(),
    /** The moment a reminder is about (reminder time, due time, meeting reminder time). */
    at: IsoDate.nullable(),
  }),
});
export type NotificationItem = z.infer<typeof NotificationItemSchema>;

export const NotificationListResponseSchema = z.strictObject({
  notifications: z.array(NotificationItemSchema).max(NOTIFICATION_PAGE_SIZE),
  /** The caller's unread notifications (all categories). */
  unread: z.number().int().min(0),
  /** The `before` cursor of the next page, or null on the last page. */
  next: z.string().nullable(),
});
export type NotificationListResponse = z.infer<typeof NotificationListResponseSchema>;

export const NotificationSummaryResponseSchema = z.strictObject({
  unread: z.number().int().min(0),
  notifications: z.array(NotificationItemSchema).max(NOTIFICATION_SUMMARY_MAX),
});
export type NotificationSummaryResponse = z.infer<typeof NotificationSummaryResponseSchema>;

/**
 * Marks the caller's notifications as read: the given ones, or all of them made up to `until`
 * (the moment the caller's list was answered: one that arrived since then stays unread).
 */
export const NotificationReadInputSchema = z.union([
  z.strictObject({ ids: z.array(UuidSchema).min(1).max(100) }),
  z.strictObject({ all: z.literal(true), until: IsoDate.optional() }),
]);
export type NotificationReadInput = z.input<typeof NotificationReadInputSchema>;

/** Marks the given notifications of the caller as unread again. */
export const NotificationUnreadInputSchema = z.strictObject({
  ids: z.array(UuidSchema).min(1).max(100),
});
export type NotificationUnreadInput = z.input<typeof NotificationUnreadInputSchema>;

export const NotificationCountResponseSchema = z.strictObject({
  unread: z.number().int().min(0),
  /** How many the request changed. */
  changed: z.number().int().min(0),
});
export type NotificationCountResponse = z.infer<typeof NotificationCountResponseSchema>;

export const NotificationPreferencesSchema = z.strictObject({
  EMAIL: z.boolean(),
  TASKS: z.boolean(),
  MEETINGS: z.boolean(),
  CRM: z.boolean(),
  SYSTEM: z.boolean(),
});
export type NotificationPreferences = z.infer<typeof NotificationPreferencesSchema>;

export const NotificationPreferencesResponseSchema = z.strictObject({
  preferences: NotificationPreferencesSchema,
});
export type NotificationPreferencesResponse = z.infer<typeof NotificationPreferencesResponseSchema>;

/** Changes some of the caller's switches (the others stay as they are). */
export const NotificationPreferencesInputSchema = z.strictObject({
  preferences: NotificationPreferencesSchema.partial().refine(
    (p) => Object.keys(p).length > 0,
    "at least one category",
  ),
});
export type NotificationPreferencesInput = z.input<typeof NotificationPreferencesInputSchema>;
