/**
 * CRM R1 (DP-351, ADR-032 D16): the CRM calendar's dates. Pure functions, unit-tested.
 *
 * - The admin shows every time in ADMIN_TIME_ZONE (Europe/Amsterdam); a calendar day is a day of
 *   that zone, and a week starts on Monday (ISO 8601).
 * - `zonedToUtc` turns a wall-clock time of the zone into an instant (the offset of that moment,
 *   so summer and winter time are both right); `dayKey` the other way round.
 * - ICS (RFC 5545): one VEVENT per meeting, times in UTC, text escaped and folded at 75 octets.
 */
import type { CrmMeeting } from "@dream/contracts";
import { ADMIN_TIME_ZONE } from "./i18n/config";

export const CALENDAR_VIEWS = ["month", "week", "day"] as const;
export type CalendarView = (typeof CALENDAR_VIEWS)[number];

/** A calendar day of the admin's zone, `YYYY-MM-DD`. */
export type DayKey = string;

const DAY_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;

const partsFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: ADMIN_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

function zoneParts(instant: Date): {
  y: number;
  m: number;
  d: number;
  h: number;
  min: number;
  s: number;
} {
  const p: Record<string, number> = {};
  for (const part of partsFormat.formatToParts(instant)) {
    if (part.type !== "literal") p[part.type] = Number(part.value);
  }
  return {
    y: p["year"]!,
    m: p["month"]!,
    d: p["day"]!,
    h: p["hour"]!,
    min: p["minute"]!,
    s: p["second"]!,
  };
}

/** The zone's offset from UTC at an instant, in minutes (Amsterdam: +60 or +120). */
function offsetMinutes(instant: Date): number {
  const z = zoneParts(instant);
  const asUtc = Date.UTC(z.y, z.m - 1, z.d, z.h, z.min, z.s);
  return Math.round((asUtc - Math.floor(instant.getTime() / 1000) * 1000) / 60_000);
}

/** The instant of a wall-clock time in the admin's zone. */
export function zonedToUtc(day: DayKey, hour = 0, minute = 0): Date {
  const m = DAY_KEY.exec(day);
  if (!m) throw new Error("invalid day");
  const guess = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), hour, minute);
  // Two passes settle the offset across a change of summer time.
  let instant = new Date(guess - offsetMinutes(new Date(guess)) * 60_000);
  instant = new Date(guess - offsetMinutes(instant) * 60_000);
  return instant;
}

/** The day (of the admin's zone) an instant falls on. */
export function dayKey(instant: Date): DayKey {
  const z = zoneParts(instant);
  return `${String(z.y).padStart(4, "0")}-${String(z.m).padStart(2, "0")}-${String(z.d).padStart(2, "0")}`;
}

/** Minutes after midnight (of the admin's zone) of an instant. */
export function minuteOfDay(instant: Date): number {
  const z = zoneParts(instant);
  return z.h * 60 + z.min;
}

/** `YYYY-MM-DDTHH:mm` in the admin's zone (the value of a `datetime-local` input). */
export function toLocalInput(instant: Date): string {
  const z = zoneParts(instant);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${dayKey(instant)}T${two(z.h)}:${two(z.min)}`;
}

/** The instant of a `datetime-local` value read as the admin's zone; null when malformed. */
export function fromLocalInput(value: string): Date | null {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!m) return null;
  const h = Number(m[2]);
  const min = Number(m[3]);
  if (h > 23 || min > 59 || !isDay(m[1]!)) return null;
  return zonedToUtc(m[1]!, h, min);
}

function isDay(raw: string): boolean {
  const m = DAY_KEY.exec(raw);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return (
    d.getUTCFullYear() === Number(m[1]) &&
    d.getUTCMonth() === Number(m[2]) - 1 &&
    d.getUTCDate() === Number(m[3]) &&
    Number(m[1]) >= 2000 &&
    Number(m[1]) <= 2200
  );
}

/** Adds whole days to a day (calendar arithmetic, no time zone involved). */
export function addDays(day: DayKey, n: number): DayKey {
  const m = DAY_KEY.exec(day)!;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + n));
  return d.toISOString().slice(0, 10);
}

/** Monday = 0 … Sunday = 6. */
export function weekday(day: DayKey): number {
  const m = DAY_KEY.exec(day)!;
  return (new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).getUTCDay() + 6) % 7;
}

export function readView(raw: unknown): CalendarView {
  return typeof raw === "string" && (CALENDAR_VIEWS as readonly string[]).includes(raw)
    ? (raw as CalendarView)
    : "month";
}

/** The `date` parameter, or today (of the admin's zone). */
export function readDay(raw: unknown, now: Date = new Date()): DayKey {
  return typeof raw === "string" && isDay(raw) ? raw : dayKey(now);
}

/**
 * The days a view shows: a month view the whole weeks (Monday to Sunday) around the month, a week
 * view Monday to Sunday, a day view the day. `from`/`to` are the instants of the first day's
 * midnight and the midnight after the last day.
 */
export function viewRange(
  view: CalendarView,
  day: DayKey,
): { days: DayKey[]; from: Date; to: Date; first: DayKey; last: DayKey } {
  let first: DayKey;
  let count: number;
  if (view === "day") {
    first = day;
    count = 1;
  } else if (view === "week") {
    first = addDays(day, -weekday(day));
    count = 7;
  } else {
    const monthStart = `${day.slice(0, 8)}01`;
    first = addDays(monthStart, -weekday(monthStart));
    const nextMonth = addDays(`${day.slice(0, 8)}28`, 4).slice(0, 8) + "01";
    const lastOfMonth = addDays(nextMonth, -1);
    const lastDay = addDays(lastOfMonth, 6 - weekday(lastOfMonth));
    count = (Date.parse(lastDay) - Date.parse(first)) / 86_400_000 + 1;
  }
  const days = Array.from({ length: count }, (_, i) => addDays(first, i));
  const last = days[days.length - 1]!;
  return { days, from: zonedToUtc(first), to: zonedToUtc(addDays(last, 1)), first, last };
}

/** The day the previous / next button of a view goes to. */
export function stepDay(view: CalendarView, day: DayKey, direction: -1 | 1): DayKey {
  if (view === "day") return addDays(day, direction);
  if (view === "week") return addDays(day, 7 * direction);
  const m = DAY_KEY.exec(day)!;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1 + direction, 1));
  return d.toISOString().slice(0, 10);
}

/** The days (of the admin's zone) a meeting covers, within `days`. */
export function meetingDays(
  meeting: { startsAt: string; endsAt: string },
  days: readonly DayKey[],
): DayKey[] {
  const start = dayKey(new Date(meeting.startsAt));
  // An end at midnight belongs to the day before.
  const end = dayKey(new Date(Date.parse(meeting.endsAt) - 1));
  return days.filter((d) => d >= start && d <= end);
}

/**
 * Meetings of the same list that overlap in time and share the responsible staff member or a
 * person (what the API calls a conflict): their ids. Planned meetings only.
 */
export function overlappingIds(meetings: readonly CrmMeeting[]): Set<string> {
  const planned = meetings.filter((m) => m.status === "PLANNED");
  const out = new Set<string>();
  for (let i = 0; i < planned.length; i++) {
    for (let j = i + 1; j < planned.length; j++) {
      const a = planned[i]!;
      const b = planned[j]!;
      if (a.site.id !== b.site.id) continue;
      if (!(
        Date.parse(a.startsAt) < Date.parse(b.endsAt) &&
        Date.parse(b.startsAt) < Date.parse(a.endsAt)
      )) {
        continue;
      }
      const sharedPerson = a.people.some((p) => b.people.some((q) => q.id === p.id));
      if (a.owner.id === b.owner.id || sharedPerson) {
        out.add(a.id);
        out.add(b.id);
      }
    }
  }
  return out;
}

// --- ICS (RFC 5545) --------------------------------------------------------------------------

function icsText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r?\n/g, "\\n");
}

function icsTime(iso: string): string {
  return new Date(iso)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
}

/** Folds a content line at 75 octets (UTF-8), continuation lines start with a space. */
function fold(line: string): string {
  const enc = new TextEncoder();
  const out: string[] = [];
  let current = "";
  let size = 0;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (size + n > (out.length ? 74 : 75)) {
      out.push(current);
      current = "";
      size = 0;
    }
    current += ch;
    size += n;
  }
  out.push(current);
  return out.join("\r\n ");
}

const ICS_STATUS: Record<CrmMeeting["status"], string> = {
  PLANNED: "CONFIRMED",
  COMPLETED: "CONFIRMED",
  CANCELLED: "CANCELLED",
};

/**
 * An iCalendar file of meetings. The UID is the meeting id (stable: importing the file again
 * updates the same events instead of adding new ones). No attendee addresses are written.
 */
export function meetingsIcs(meetings: readonly CrmMeeting[], opts: { now?: Date } = {}): string {
  const stamp = icsTime((opts.now ?? new Date()).toISOString());
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Dream Petroleum//CRM calendar//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
  ];
  for (const m of meetings) {
    const description = [
      m.description,
      m.company ? `${m.company.name}` : null,
      m.people.length ? m.people.map((p) => p.displayName ?? "—").join(", ") : null,
      m.onlineUrl,
    ]
      .filter((v): v is string => Boolean(v))
      .join("\n\n");
    lines.push(
      "BEGIN:VEVENT",
      `UID:${m.id}@crm.dreampetroleum`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${icsTime(m.startsAt)}`,
      `DTEND:${icsTime(m.endsAt)}`,
      `SUMMARY:${icsText(m.title)}`,
      `SEQUENCE:${m.version}`,
      `STATUS:${ICS_STATUS[m.status]}`,
    );
    if (description) lines.push(`DESCRIPTION:${icsText(description)}`);
    if (m.location) lines.push(`LOCATION:${icsText(m.location)}`);
    if (m.onlineUrl) lines.push(`URL:${icsText(m.onlineUrl)}`);
    if (m.reminderMinutes !== null && m.status === "PLANNED") {
      lines.push(
        "BEGIN:VALARM",
        "ACTION:DISPLAY",
        `DESCRIPTION:${icsText(m.title)}`,
        `TRIGGER:-PT${m.reminderMinutes}M`,
        "END:VALARM",
      );
    }
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}
