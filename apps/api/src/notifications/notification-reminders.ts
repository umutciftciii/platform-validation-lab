/**
 * DP-404 (ADR-034): one round of the reminder worker — the database's
 * `notification_reminders_run()` (SECURITY DEFINER) under an advisory lock, so that two API
 * instances never run a round at the same time. Every reminder has its own event key, so even a
 * second round would make nothing twice; the lock only saves the work. Counts only.
 */
import type { PrismaClient } from "../generated/prisma/client.js";

/** pg advisory lock of the reminder round ("NOTIFY01" in ASCII). */
export const REMINDER_LOCK_KEY = 0x4e4f54494659_3031n;

export interface ReminderRound {
  made: number;
  settled: number;
}

/** One round; null when another instance holds the lock. */
export async function runNotificationReminders(
  prisma: PrismaClient,
): Promise<ReminderRound | null> {
  return prisma.$transaction(async (tx) => {
    const lock = await tx.$queryRaw<{ locked: boolean }[]>`
      SELECT pg_try_advisory_xact_lock(${REMINDER_LOCK_KEY}) AS locked`;
    if (!lock[0]?.locked) return null;
    const rows = await tx.$queryRaw<{ made: number; settled: number }[]>`
      SELECT made, settled FROM notification_reminders_run()`;
    return { made: Number(rows[0]?.made ?? 0), settled: Number(rows[0]?.settled ?? 0) };
  });
}
