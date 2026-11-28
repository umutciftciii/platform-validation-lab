/**
 * CRM R1 (DP-351, ADR-032 D16): meetings planned in the CRM and the CRM calendar.
 *
 * - A meeting is planned ahead: title, optional description, start and end, a place or an online
 *   link, the responsible staff member (crm:manage on the site), an optional reminder, and the
 *   company and/or people of one site it is with (at least one of them).
 * - Status: PLANNED → COMPLETED (with optional notes; the meeting then joins the contact history
 *   as a logged MEETING entry, in the same transaction) or PLANNED → CANCELLED (optional reason).
 *   A completed or cancelled meeting no longer changes. Meetings are never deleted.
 * - Planning is separate from the contact history: a planned meeting is not a history entry, so a
 *   future date is fine here (the history keeps refusing contacts in the future).
 * - Overlap: another PLANNED meeting of the same site at an overlapping time with the same
 *   responsible staff member or one of the same people is a conflict. Saving asks first (409,
 *   rule `meeting_conflict`) unless `allowConflict` is sent; `GET …/conflicts` names them.
 * - Read with crm:read and lead:read on the site, written with crm:manage and lead:read (as the
 *   contact history); the database checks the same again (row-level security, guard trigger).
 * - Optimistic concurrency with `version` (stale: 409, rule `stale`).
 */
import { z } from "zod";
import { UuidSchema } from "../auth/common.js";
import { ADMIN_CRM_API, CrmCompanyRefSchema, CrmSiteSchema, CrmStaffSchema } from "./crm.js";

const IsoDate = z.iso.datetime({ offset: true });

export const ADMIN_CRM_MEETINGS_API = `${ADMIN_CRM_API}/meetings`;

export const CRM_MEETING_STATUSES = ["PLANNED", "COMPLETED", "CANCELLED"] as const;
export const CrmMeetingStatusSchema = z.enum(CRM_MEETING_STATUSES);
export type CrmMeetingStatus = z.infer<typeof CrmMeetingStatusSchema>;

/** Field limits (the same as the database columns and CHECKs). */
export const CRM_MEETING_LIMITS = {
  title: 200,
  description: 4000,
  location: 300,
  onlineUrl: 500,
  notes: 4000,
  cancelReason: 500,
  /** People named on one meeting. */
  people: 20,
  /** Longest meeting, in minutes (14 days). */
  durationMinutes: 14 * 24 * 60,
} as const;

/** Reminder choices, in minutes before the start (null: no reminder). */
export const CRM_MEETING_REMINDERS = [5, 10, 15, 30, 60, 120, 1440, 2880] as const;

/** Longest calendar range one request reads (a month view with its leading and trailing days). */
export const CRM_CALENDAR_RANGE_DAYS = 45;
/** Meetings one calendar answer holds (beyond: `truncated`). */
export const CRM_CALENDAR_MAX = 500;
/** Upcoming meetings in the side list and on a profile. */
export const CRM_UPCOMING_MAX = 20;

const SINGLE_LINE = /^[^\p{Cc}\p{Cf}]*$/u;
const MULTI_LINE = /^(?:[^\p{Cc}\p{Cf}]|\n|\t)*$/u;
const clean = (v: string) => v.normalize("NFC").replace(/\r\n?/g, "\n").trim();

const requiredLine = (max: number) =>
  z.string().transform(clean).pipe(z.string().min(1).max(max).regex(SINGLE_LINE));

function optional(inner: z.ZodType<string, string>) {
  return z
    .union([z.string(), z.null()])
    .optional()
    .transform((v) => (v === undefined || v === null ? "" : clean(v)))
    .pipe(z.union([z.literal(""), inner]))
    .transform((v): string | null => (v === "" ? null : v));
}

/** The same rule as the "CrmMeeting_online_url" CHECK: an absolute http(s) URL, no spaces. */
export const CrmMeetingUrlSchema = z
  .string()
  .max(CRM_MEETING_LIMITS.onlineUrl)
  .regex(/^https?:\/\/[^\s/?#@]+[^\s]*$/i);

const Earliest = Date.UTC(2000, 0, 1);

const MeetingFields = {
  title: requiredLine(CRM_MEETING_LIMITS.title),
  description: optional(z.string().max(CRM_MEETING_LIMITS.description).regex(MULTI_LINE)),
  startsAt: IsoDate,
  endsAt: IsoDate,
  location: optional(z.string().max(CRM_MEETING_LIMITS.location).regex(SINGLE_LINE)),
  onlineUrl: optional(CrmMeetingUrlSchema),
  /** The responsible staff member (crm:manage on the site). */
  ownerUserId: UuidSchema.transform((v) => v.toLowerCase()),
  reminderMinutes: z
    .union([z.literal(CRM_MEETING_REMINDERS), z.null()])
    .optional()
    .transform((v) => v ?? null),
  companyId: z
    .union([UuidSchema, z.literal(""), z.null()])
    .optional()
    .transform((v) => (v ? v.toLowerCase() : null)),
  personIds: z
    .array(UuidSchema)
    .max(CRM_MEETING_LIMITS.people)
    .optional()
    .transform((v) => [...new Set((v ?? []).map((id) => id.toLowerCase()))]),
  /** Save although another planned meeting overlaps (after the warning). */
  allowConflict: z.boolean().optional().default(false),
};

type Times = { startsAt: string; endsAt: string };
type With = { companyId: string | null; personIds: string[] };

function checkTimes<T extends z.ZodType<Times & With>>(schema: T) {
  return schema
    .refine((v) => Date.parse(v.startsAt) >= Earliest, {
      message: "too early",
      path: ["startsAt"],
    })
    .refine((v) => Date.parse(v.endsAt) > Date.parse(v.startsAt), {
      message: "ends before it starts",
      path: ["endsAt"],
    })
    .refine(
      (v) =>
        Date.parse(v.endsAt) - Date.parse(v.startsAt) <=
        CRM_MEETING_LIMITS.durationMinutes * 60_000,
      { message: "too long", path: ["endsAt"] },
    )
    .refine((v) => v.companyId !== null || v.personIds.length > 0, {
      message: "a company or a person is required",
      path: ["companyId"],
    });
}

/** A new meeting (always PLANNED), on the site of its company and people. */
export const CrmMeetingCreateInputSchema = checkTimes(
  z.strictObject({ siteId: UuidSchema.transform((v) => v.toLowerCase()), ...MeetingFields }),
);
export type CrmMeetingCreateInput = z.input<typeof CrmMeetingCreateInputSchema>;
export type CrmMeetingCreate = z.output<typeof CrmMeetingCreateInputSchema>;

/** A planned meeting's new fields (every field: a save replaces them all). */
export const CrmMeetingUpdateInputSchema = checkTimes(
  z.strictObject({ ...MeetingFields, version: z.number().int().min(0) }),
);
export type CrmMeetingUpdateInput = z.input<typeof CrmMeetingUpdateInputSchema>;
export type CrmMeetingUpdate = z.output<typeof CrmMeetingUpdateInputSchema>;

/** Marks a planned meeting as held; the notes go into the contact history with it. */
export const CrmMeetingCompleteInputSchema = z.strictObject({
  version: z.number().int().min(0),
  notes: optional(z.string().max(CRM_MEETING_LIMITS.notes).regex(MULTI_LINE)),
});
export type CrmMeetingCompleteInput = z.input<typeof CrmMeetingCompleteInputSchema>;

export const CrmMeetingCancelInputSchema = z.strictObject({
  version: z.number().int().min(0),
  reason: optional(z.string().max(CRM_MEETING_LIMITS.cancelReason).regex(SINGLE_LINE)),
});
export type CrmMeetingCancelInput = z.input<typeof CrmMeetingCancelInputSchema>;

const PersonRef = z.strictObject({ id: UuidSchema, displayName: z.string().nullable() });

/** The responsible staff member; `active` false: no longer holds crm:manage there. */
export const CrmMeetingOwnerSchema = CrmStaffSchema.extend({ active: z.boolean() });

export const CrmMeetingSchema = z.strictObject({
  id: UuidSchema,
  site: CrmSiteSchema,
  title: z.string(),
  description: z.string().nullable(),
  startsAt: IsoDate,
  endsAt: IsoDate,
  location: z.string().nullable(),
  onlineUrl: z.string().nullable(),
  status: CrmMeetingStatusSchema,
  owner: CrmMeetingOwnerSchema,
  company: CrmCompanyRefSchema.nullable(),
  /** People the caller may see (a person whose leads were all anonymised has no name). */
  people: z.array(PersonRef),
  reminderMinutes: z.number().int().nullable(),
  /** When the reminder is due (start minus the reminder), or null. */
  remindAt: IsoDate.nullable(),
  /** The outcome notes of a completed meeting. */
  notes: z.string().nullable(),
  cancelReason: z.string().nullable(),
  completedAt: IsoDate.nullable(),
  cancelledAt: IsoDate.nullable(),
  /** The contact-history entry written on completion. */
  activityId: UuidSchema.nullable(),
  createdBy: CrmStaffSchema,
  createdAt: IsoDate,
  updatedAt: IsoDate,
  version: z.number().int(),
  /** crm:manage and lead:read on the site: the caller changes it (while PLANNED). */
  canManage: z.boolean(),
});
export type CrmMeeting = z.infer<typeof CrmMeetingSchema>;

export const CrmMeetingResponseSchema = z.strictObject({ meeting: CrmMeetingSchema });
export type CrmMeetingResponse = z.infer<typeof CrmMeetingResponseSchema>;

/** Meetings of a time range (calendar), or upcoming meetings (`upcoming=1`). */
export const CrmMeetingListResponseSchema = z.strictObject({
  meetings: z.array(CrmMeetingSchema).max(CRM_CALENDAR_MAX),
  /** More meetings matched than the answer holds. */
  truncated: z.boolean(),
  /** Sites where the caller plans meetings, with the staff who may be responsible there. */
  sites: z.array(
    z.strictObject({
      site: CrmSiteSchema,
      canManage: z.boolean(),
      owners: z.array(CrmStaffSchema),
    }),
  ),
});
export type CrmMeetingListResponse = z.infer<typeof CrmMeetingListResponseSchema>;

/** Planned meetings overlapping a time (same site, same staff member or one of the same people). */
export const CrmMeetingConflictsResponseSchema = z.strictObject({
  conflicts: z.array(
    z.strictObject({
      id: UuidSchema,
      title: z.string(),
      startsAt: IsoDate,
      endsAt: IsoDate,
      owner: CrmStaffSchema,
      /** Why it overlaps: the same responsible staff member, the same people (ids). */
      sameOwner: z.boolean(),
      people: z.array(PersonRef),
    }),
  ),
});
export type CrmMeetingConflictsResponse = z.infer<typeof CrmMeetingConflictsResponseSchema>;

/** The API rules of the meeting routes. */
export const CRM_MEETING_RULES = [
  "meeting_conflict",
  "meeting_final",
  "owner_not_eligible",
  "not_here",
  "stale",
  "db_guard",
] as const;
