/**
 * CRM R2 (ADR-032 D17): a CRM meeting (as the claim reads it from the database) → the event the
 * calendar gets, and the idempotent key of a mapping.
 *
 * - Title, place and times as planned; the instants are absolute (UTC), so a meeting across a
 *   daylight-saving change keeps its real length; the display zone is the deployment's.
 * - The description: the meeting's own description, then the company, the people (names only),
 *   the online link, and a line saying the event comes from the CRM and is changed there.
 * - Attendees (addresses) only when invitations are on for this run: nobody is invited otherwise.
 * - Reminder: the meeting's, else the calendar's default.
 */
import type { EventBody } from "./providers/types.js";

/** What `calendar_sync_claim` answers as `meeting`. */
export interface ClaimedMeeting {
  id: string;
  version: number;
  status: "PLANNED" | "COMPLETED" | "CANCELLED";
  title: string;
  description: string | null;
  startsAt: string;
  endsAt: string;
  location: string | null;
  onlineUrl: string | null;
  reminderMinutes: number | null;
  company: string | null;
  people: { name: string | null; email?: string | null }[];
}

export class ClaimedMeetingError extends Error {
  override name = "ClaimedMeetingError";
}

const text = (v: unknown, max: number): string | null => {
  if (v === null || v === undefined) return null;
  if (typeof v !== "string" || v.length > max) throw new ClaimedMeetingError("meeting field");
  return v;
};
const instant = (v: unknown): string => {
  if (typeof v !== "string" || Number.isNaN(Date.parse(v))) {
    throw new ClaimedMeetingError("meeting time");
  }
  return v;
};

/** Checks the claim's meeting JSON (the database is trusted, its shape is not assumed). */
export function parseClaimedMeeting(raw: unknown): ClaimedMeeting {
  const o = (raw ?? {}) as Record<string, unknown>;
  const status = o["status"];
  const title = text(o["title"], 200);
  if (
    typeof o["id"] !== "string" ||
    !Number.isInteger(o["version"]) ||
    (status !== "PLANNED" && status !== "COMPLETED" && status !== "CANCELLED") ||
    !title ||
    !Array.isArray(o["people"])
  ) {
    throw new ClaimedMeetingError("meeting");
  }
  const reminder = o["reminderMinutes"];
  return {
    id: o["id"],
    version: o["version"] as number,
    status,
    title,
    description: text(o["description"], 4000),
    startsAt: instant(o["startsAt"]),
    endsAt: instant(o["endsAt"]),
    location: text(o["location"], 300),
    onlineUrl: text(o["onlineUrl"], 500),
    reminderMinutes: Number.isInteger(reminder) ? (reminder as number) : null,
    company: text(o["company"], 300),
    people: (o["people"] as unknown[]).map((p) => {
      const x = (p ?? {}) as Record<string, unknown>;
      return { name: text(x["name"], 300), email: text(x["email"], 254) };
    }),
  };
}

/** Characters of the description the providers get (Google allows 8 KB, Graph more). */
export const DESCRIPTION_MAX = 7000;

const ADDRESS = /^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$/;

export function buildEventBody(
  meeting: ClaimedMeeting,
  input: { linkId: string; timeZone: string; invite: boolean },
): EventBody {
  const lines: string[] = [];
  if (meeting.description) lines.push(meeting.description, "");
  if (meeting.company) lines.push(`Company: ${meeting.company}`);
  const names = meeting.people.map((p) => p.name).filter((n): n is string => !!n);
  if (names.length) lines.push(`Participants: ${names.join(", ")}`);
  if (meeting.onlineUrl) lines.push(`Online meeting: ${meeting.onlineUrl}`);
  if (lines.length && lines[lines.length - 1] !== "") lines.push("");
  lines.push(
    "Planned in the Dream Petroleum CRM. Change or cancel it there; changes made here are not copied back.",
  );
  const attendees = input.invite
    ? meeting.people
        .filter(
          (p): p is { name: string | null; email: string } => !!p.email && ADDRESS.test(p.email),
        )
        .map((p) => ({ email: p.email.toLowerCase(), name: p.name }))
        .filter((a, i, all) => all.findIndex((b) => b.email === a.email) === i)
    : [];
  return {
    title: meeting.title,
    description: lines.join("\n").slice(0, DESCRIPTION_MAX),
    startsAt: new Date(meeting.startsAt),
    endsAt: new Date(meeting.endsAt),
    timeZone: input.timeZone,
    location: meeting.location ?? (meeting.onlineUrl ? meeting.onlineUrl : null),
    reminderMinutes: meeting.reminderMinutes,
    attendees,
    meetingId: meeting.id,
    linkId: input.linkId,
  };
}

/**
 * The idempotent key of a mapping's event in one creation round: "dpcrm" + the mapping id's hex
 * digits (+ "g<round>" after an event deleted outside is created again). Base32hex, so it is a
 * valid Google event id and a stable Graph transactionId.
 */
export function eventKey(linkId: string, generation: number): string {
  const hex = linkId.replace(/-/g, "").toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(hex)) throw new Error("mapping id is not a uuid");
  return generation > 0 ? `dpcrm${hex}g${generation}` : `dpcrm${hex}`;
}
