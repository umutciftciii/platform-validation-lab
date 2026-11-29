/**
 * CRM R4 (ADR-032 D19): calendar days of the admin's time zone (Europe/Amsterdam, as every admin
 * date). "Today", "due today" and a task's start day are days of that zone, summer and winter
 * time included (the day boundaries come from the lead export's DST-aware `dayStart`).
 */
import { dayEnd, dayStart } from "../leads/lead-export-csv.js";

export const CRM_TIME_ZONE = "Europe/Amsterdam";

const DAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: CRM_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** The day (`YYYY-MM-DD`, Amsterdam) an instant falls on. */
export function crmDay(instant: Date): string {
  return DAY.format(instant);
}

/** [start, end) of an Amsterdam day. */
export function crmDayRange(day: string): { from: Date; to: Date } {
  return { from: dayStart(day), to: dayEnd(day) };
}
