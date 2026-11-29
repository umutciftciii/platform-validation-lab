/**
 * CRM R4 (DP-354, ADR-032 D19): follow-up tasks, in-app reminders and the CRM agenda.
 *
 * - A task is a piece of follow-up work on a company and/or a person of one site (at least one):
 *   title, optional description, the responsible staff member (crm:manage on the site), an
 *   optional start day, a due date and time, a priority (LOW / NORMAL / HIGH) and an optional
 *   reminder time (at or before the due time).
 * - Status: TODO ⇄ IN_PROGRESS while open; an open task is completed (DONE) or cancelled
 *   (CANCELLED); a DONE or CANCELLED task can be reopened (back to TODO). Only open tasks are
 *   edited. Tasks are never deleted and never join the contact history (they are not contacts).
 * - Overdue: open and the due time has passed (`overdue` is computed by the API at the moment of
 *   reading). "Today" is the calendar day of the admin's time zone (Europe/Amsterdam).
 * - Reminders are in-app notifications of the responsible staff member: a meeting's reminder
 *   (CRM R1 `reminderMinutes`), a task's reminder time and a task becoming overdue. They are made
 *   when the staff member reads them (`GET …/notifications`): one per (person, kind, subject,
 *   moment), so a reminder is never shown twice; a reminder whose task or meeting changed or
 *   closed before it was read disappears. No e-mail or SMS is sent.
 * - Read with crm:read and lead:read on the site (people are named through their leads, as the
 *   meetings), written with crm:manage and lead:read; the database checks the same again
 *   (row-level security, guard triggers). Optimistic concurrency with `version`.
 * - Audit events carry ids, counts and times only — never titles or descriptions.
 */
import { z } from "zod";
import { UuidSchema } from "../auth/common.js";
import { ADMIN_CRM_API, CrmCompanyRefSchema, CrmSiteSchema, CrmStaffSchema } from "./crm.js";
import { CrmMeetingSchema } from "./crm-meetings.js";

const IsoDate = z.iso.datetime({ offset: true });
/** A calendar day `YYYY-MM-DD`. */
const Day = z.iso.date();

export const ADMIN_CRM_TASKS_API = `${ADMIN_CRM_API}/tasks`;
export const ADMIN_CRM_NOTIFICATIONS_API = `${ADMIN_CRM_API}/notifications`;
export const ADMIN_CRM_AGENDA_API = `${ADMIN_CRM_API}/agenda`;

export const CRM_TASK_STATUSES = ["TODO", "IN_PROGRESS", "DONE", "CANCELLED"] as const;
export const CrmTaskStatusSchema = z.enum(CRM_TASK_STATUSES);
export type CrmTaskStatus = z.infer<typeof CrmTaskStatusSchema>;
/** Statuses of an open task. */
export const CRM_TASK_OPEN = ["TODO", "IN_PROGRESS"] as const satisfies readonly CrmTaskStatus[];

export const CRM_TASK_PRIORITIES = ["LOW", "NORMAL", "HIGH"] as const;
export const CrmTaskPrioritySchema = z.enum(CRM_TASK_PRIORITIES);
export type CrmTaskPriority = z.infer<typeof CrmTaskPrioritySchema>;

/** The lists of the Tasks screen (`view=`). */
export const CRM_TASK_VIEWS = ["mine", "today", "upcoming", "overdue", "done", "all"] as const;
export const CrmTaskViewSchema = z.enum(CRM_TASK_VIEWS);
export type CrmTaskView = z.infer<typeof CrmTaskViewSchema>;

/** Field limits (the same as the database columns and CHECKs). */
export const CRM_TASK_LIMITS = {
  title: 200,
  description: 4000,
  /** Search text of the list. */
  query: 100,
} as const;

/** Tasks one list answer holds (beyond: `truncated`). */
export const CRM_TASK_PAGE_SIZE = 100;
/** Tasks with a due time in one calendar range (the calendar's range is CRM_CALENDAR_RANGE_DAYS). */
export const CRM_TASK_CALENDAR_MAX = 500;
/** Rows per section of the agenda (dashboard). */
export const CRM_AGENDA_ROWS = 5;
/** Upcoming meetings and reminders on the agenda: the next 7 days. */
export const CRM_AGENDA_DAYS = 7;
/** Notifications one answer holds (newest first). */
export const CRM_NOTIFICATION_MAX = 50;

const SINGLE_LINE = /^[^\p{Cc}\p{Cf}]*$/u;
const MULTI_LINE = /^(?:[^\p{Cc}\p{Cf}]|\n|\t)*$/u;
const clean = (v: string) => v.normalize("NFC").replace(/\r\n?/g, "\n").trim();

function optional(inner: z.ZodType<string, string>) {
  return z
    .union([z.string(), z.null()])
    .optional()
    .transform((v) => (v === undefined || v === null ? "" : clean(v)))
    .pipe(z.union([z.literal(""), inner]))
    .transform((v): string | null => (v === "" ? null : v));
}

const nullableId = z
  .union([UuidSchema, z.literal(""), z.null()])
  .optional()
  .transform((v) => (v ? v.toLowerCase() : null));

const Earliest = Date.UTC(2000, 0, 1);

const TaskFields = {
  title: z
    .string()
    .transform(clean)
    .pipe(z.string().min(1).max(CRM_TASK_LIMITS.title).regex(SINGLE_LINE)),
  description: optional(z.string().max(CRM_TASK_LIMITS.description).regex(MULTI_LINE)),
  companyId: nullableId,
  personId: nullableId,
  /** The responsible staff member (crm:manage on the site). */
  ownerUserId: UuidSchema.transform((v) => v.toLowerCase()),
  /** The day work starts (optional; on or before the due day). */
  startsOn: z
    .union([Day, z.literal(""), z.null()])
    .optional()
    .transform((v) => v || null),
  dueAt: IsoDate,
  priority: CrmTaskPrioritySchema.optional().default("NORMAL"),
  /** When the responsible staff member is reminded (at or before the due time), or none. */
  remindAt: z
    .union([IsoDate, z.literal(""), z.null()])
    .optional()
    .transform((v) => v || null),
};

type Checked = {
  companyId: string | null;
  personId: string | null;
  dueAt: string;
  remindAt: string | null;
  startsOn: string | null;
};

function checkTask<T extends z.ZodType<Checked>>(schema: T) {
  return schema
    .refine((v) => Date.parse(v.dueAt) >= Earliest, { message: "too early", path: ["dueAt"] })
    .refine((v) => v.remindAt === null || Date.parse(v.remindAt) <= Date.parse(v.dueAt), {
      message: "the reminder is after the due time",
      path: ["remindAt"],
    })
    .refine((v) => v.remindAt === null || Date.parse(v.remindAt) >= Earliest, {
      message: "too early",
      path: ["remindAt"],
    })
    .refine((v) => v.startsOn === null || v.startsOn >= "2000-01-01", {
      message: "too early",
      path: ["startsOn"],
    })
    .refine((v) => v.companyId !== null || v.personId !== null, {
      message: "a company or a person is required",
      path: ["companyId"],
    });
}

/** A new task (TODO, or IN_PROGRESS when work has started), on the site of its company / person. */
export const CrmTaskCreateInputSchema = checkTask(
  z.strictObject({
    siteId: UuidSchema.transform((v) => v.toLowerCase()),
    ...TaskFields,
    status: z.enum(CRM_TASK_OPEN).optional().default("TODO"),
  }),
);
export type CrmTaskCreateInput = z.input<typeof CrmTaskCreateInputSchema>;
export type CrmTaskCreate = z.output<typeof CrmTaskCreateInputSchema>;

/** An open task's new fields (every field: a save replaces them all). */
export const CrmTaskUpdateInputSchema = checkTask(
  z.strictObject({ ...TaskFields, version: z.number().int().min(0) }),
);
export type CrmTaskUpdateInput = z.input<typeof CrmTaskUpdateInputSchema>;
export type CrmTaskUpdate = z.output<typeof CrmTaskUpdateInputSchema>;

/**
 * A status change: start or pause (TODO ⇄ IN_PROGRESS), complete (DONE), cancel (CANCELLED) or
 * reopen a completed or cancelled task (TODO).
 */
export const CrmTaskStatusInputSchema = z.strictObject({
  version: z.number().int().min(0),
  status: CrmTaskStatusSchema,
});
export type CrmTaskStatusInput = z.input<typeof CrmTaskStatusInputSchema>;

const PersonRef = z.strictObject({ id: UuidSchema, displayName: z.string().nullable() });

/** The responsible staff member; `active` false: no longer holds crm:manage there. */
export const CrmTaskOwnerSchema = CrmStaffSchema.extend({ active: z.boolean() });

export const CrmTaskSchema = z.strictObject({
  id: UuidSchema,
  site: CrmSiteSchema,
  title: z.string(),
  description: z.string().nullable(),
  status: CrmTaskStatusSchema,
  priority: CrmTaskPrioritySchema,
  owner: CrmTaskOwnerSchema,
  company: CrmCompanyRefSchema.nullable(),
  /** The person, when the caller may see them (a person whose leads were all anonymised has no name). */
  person: PersonRef.nullable(),
  startsOn: Day.nullable(),
  dueAt: IsoDate,
  remindAt: IsoDate.nullable(),
  /** Open and past its due time (at the moment of reading). */
  overdue: z.boolean(),
  completedAt: IsoDate.nullable(),
  cancelledAt: IsoDate.nullable(),
  createdBy: CrmStaffSchema,
  updatedBy: CrmStaffSchema,
  createdAt: IsoDate,
  updatedAt: IsoDate,
  version: z.number().int(),
  /** crm:manage and lead:read on the site: the caller changes it. */
  canManage: z.boolean(),
});
export type CrmTask = z.infer<typeof CrmTaskSchema>;

export const CrmTaskResponseSchema = z.strictObject({ task: CrmTaskSchema });
export type CrmTaskResponse = z.infer<typeof CrmTaskResponseSchema>;

/** Sites where the caller reads tasks; where they may plan, the staff who may be responsible. */
export const CrmTaskSitesSchema = z.array(
  z.strictObject({
    site: CrmSiteSchema,
    canManage: z.boolean(),
    owners: z.array(CrmStaffSchema),
  }),
);

/** A list (one of CRM_TASK_VIEWS with its filters), or the tasks due in a calendar range. */
export const CrmTaskListResponseSchema = z.strictObject({
  tasks: z.array(CrmTaskSchema).max(CRM_TASK_CALENDAR_MAX),
  /** More tasks matched than the answer holds. */
  truncated: z.boolean(),
  /** Open tasks per list (the tabs' counts; the same filters except the list itself). */
  counts: z.strictObject({
    mine: z.number().int().min(0),
    today: z.number().int().min(0),
    upcoming: z.number().int().min(0),
    overdue: z.number().int().min(0),
  }),
  sites: CrmTaskSitesSchema,
});
export type CrmTaskListResponse = z.infer<typeof CrmTaskListResponseSchema>;

// --- in-app notifications ---------------------------------------------------------------------

export const CRM_NOTIFICATION_KINDS = [
  "MEETING_REMINDER",
  "TASK_REMINDER",
  "TASK_OVERDUE",
] as const;
export const CrmNotificationKindSchema = z.enum(CRM_NOTIFICATION_KINDS);
export type CrmNotificationKind = z.infer<typeof CrmNotificationKindSchema>;

export const CrmNotificationSchema = z.strictObject({
  id: UuidSchema,
  kind: CrmNotificationKindSchema,
  site: CrmSiteSchema,
  /** The moment it is about: the meeting's reminder time, the task's reminder or due time. */
  dueAt: IsoDate,
  createdAt: IsoDate,
  readAt: IsoDate.nullable(),
  /** The meeting (MEETING_REMINDER) or the task (the other kinds), as it is now. */
  meeting: z
    .strictObject({ id: UuidSchema, title: z.string(), startsAt: IsoDate, endsAt: IsoDate })
    .nullable(),
  task: z.strictObject({ id: UuidSchema, title: z.string(), dueAt: IsoDate }).nullable(),
  company: CrmCompanyRefSchema.nullable(),
  person: PersonRef.nullable(),
});
export type CrmNotification = z.infer<typeof CrmNotificationSchema>;

export const CrmNotificationListResponseSchema = z.strictObject({
  notifications: z.array(CrmNotificationSchema).max(CRM_NOTIFICATION_MAX),
  unread: z.number().int().min(0),
});
export type CrmNotificationListResponse = z.infer<typeof CrmNotificationListResponseSchema>;

export const CrmNotificationCountResponseSchema = z.strictObject({
  unread: z.number().int().min(0),
});
export type CrmNotificationCountResponse = z.infer<typeof CrmNotificationCountResponseSchema>;

/** Marks notifications of the caller as read: the given ones, or all (`all: true`). */
export const CrmNotificationReadInputSchema = z.union([
  z.strictObject({ ids: z.array(UuidSchema).min(1).max(CRM_NOTIFICATION_MAX) }),
  z.strictObject({ all: z.literal(true) }),
]);
export type CrmNotificationReadInput = z.input<typeof CrmNotificationReadInputSchema>;

// --- the agenda (CRM overview) ----------------------------------------------------------------

/** A reminder still ahead: a planned meeting's or an open task's, of the caller. */
export const CrmUpcomingReminderSchema = z.strictObject({
  kind: z.enum(["MEETING_REMINDER", "TASK_REMINDER"]),
  remindAt: IsoDate,
  id: UuidSchema,
  title: z.string(),
  /** The meeting's start or the task's due time. */
  at: IsoDate,
});
export type CrmUpcomingReminder = z.infer<typeof CrmUpcomingReminderSchema>;

export const CrmAgendaResponseSchema = z.strictObject({
  /** Today's meetings (planned and held) of the sites the caller reads, in time order. */
  todayMeetings: z.array(CrmMeetingSchema).max(CRM_AGENDA_ROWS),
  /** Planned meetings after today, the next CRM_AGENDA_DAYS days. */
  upcomingMeetings: z.array(CrmMeetingSchema).max(CRM_AGENDA_ROWS),
  /** The caller's open tasks, soonest due first. */
  myTasks: z.array(CrmTaskSchema).max(CRM_AGENDA_ROWS),
  /** Overdue tasks of the sites the caller reads, longest overdue first. */
  overdueTasks: z.array(CrmTaskSchema).max(CRM_AGENDA_ROWS),
  /** The caller's reminders of the next CRM_AGENDA_DAYS days. */
  upcomingReminders: z.array(CrmUpcomingReminderSchema).max(CRM_AGENDA_ROWS),
  counts: z.strictObject({
    todayMeetings: z.number().int().min(0),
    upcomingMeetings: z.number().int().min(0),
    myTasks: z.number().int().min(0),
    overdueTasks: z.number().int().min(0),
    upcomingReminders: z.number().int().min(0),
    unreadNotifications: z.number().int().min(0),
  }),
  /** Today (the admin's zone), `YYYY-MM-DD`. */
  today: Day,
});
export type CrmAgendaResponse = z.infer<typeof CrmAgendaResponseSchema>;

/** The API rules of the task routes. */
export const CRM_TASK_RULES = [
  "task_final",
  "task_transition",
  "owner_not_eligible",
  "not_here",
  "stale",
  "starts_after_due",
  "db_guard",
] as const;
