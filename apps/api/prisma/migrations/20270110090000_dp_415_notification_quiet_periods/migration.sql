-- DP-415 (ADR-034 D7, revised): a switched-off category stays quiet for its quiet time, even
-- after it is switched on again.
--
-- The scheduled reminder round (`notification_reminders_run`) looks at the data every time it
-- runs: a task reminder, an overdue task or a meeting reminder that is still due is made by the
-- first round that finds it. `notification_emit` checks only the switch as it is NOW, so a
-- reminder whose moment fell while its category was off was made after all by the first round
-- after the switch went back on (DP-411 localhost acceptance, B1: TASKS off 11:37:57, on
-- 11:42:13; the task was due 11:40:06; the overdue notification came at 11:42:45).
--
-- The fix keeps the quiet periods themselves: `NotificationQuietPeriod` has one row per period a
-- staff member's category was off (from, until; until is empty while it is still off), written
-- only by a trigger on `NotificationPreference` (the API role cannot touch it). The reminder
-- round makes a reminder only if its own moment (the reminder time, the due time, the meeting's
-- reminder time) lies outside every quiet period of that staff member and category. So:
-- - a reminder whose moment fell in a quiet period is never made, by any later round;
-- - a later, separate moment of the same task or meeting (a new due or reminder time after the
--   category is on again) is made as usual: the event keys already carry the moment;
-- - switching on and off many times keeps each period, and the first switch row (created off)
--   opens one; a row created on, or a change to the same value, opens or closes nothing.
-- Events that the triggers make at the moment they happen (assignments, leads, e-mail,
-- connection problems) were already right: their moment is "now", the switch as it is now.
--
-- Existing switches that are off now get an open quiet period from their last change (their
-- updatedAt). Quiet periods that already ended before this migration are not known; the bug made
-- their reminders in the first round after they ended, so nothing of them is still to come.
--
-- Nothing is deleted; existing notifications and their read state are untouched. Retention of
-- the periods goes with DP-406.
--
-- Tested in test/integration/leads.int.test.ts (DP-415) and db-roles.int.test.ts.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'notification_reminders_run') THEN
    RAISE EXCEPTION 'DP-415: migration 20270109090000_dp_404_notification_center must be applied first';
  END IF;
END $$;

-- CreateTable
CREATE TABLE "NotificationQuietPeriod" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "userId" UUID NOT NULL,
    "category" "NotificationCategory" NOT NULL,
    "startedAt" TIMESTAMPTZ(6) NOT NULL,
    "endedAt" TIMESTAMPTZ(6),

    CONSTRAINT "NotificationQuietPeriod_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "NotificationQuietPeriod_userId_category_startedAt_idx" ON "NotificationQuietPeriod"("userId", "category", "startedAt");

-- AddForeignKey
ALTER TABLE "NotificationQuietPeriod" ADD CONSTRAINT "NotificationQuietPeriod_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "NotificationQuietPeriod"
  ADD CONSTRAINT "NotificationQuietPeriod_order" CHECK ("endedAt" IS NULL OR "endedAt" >= "startedAt");

-- Existing switches that are off now: quiet since their last change.
INSERT INTO "NotificationQuietPeriod" ("userId", "category", "startedAt")
SELECT p."userId", p."category", p."updatedAt"
FROM "NotificationPreference" p
WHERE NOT p."enabled";

-- The quiet periods follow the switches (the database's time). SECURITY DEFINER: the API role
-- changes its own switch and has no privilege on the periods.
CREATE FUNCTION notification_on_switch() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
BEGIN
  IF NOT NEW."enabled" AND (TG_OP = 'INSERT' OR OLD."enabled") THEN
    INSERT INTO "NotificationQuietPeriod" ("userId", "category", "startedAt")
    VALUES (NEW."userId", NEW."category", now());
  ELSIF NEW."enabled" AND TG_OP = 'UPDATE' AND NOT OLD."enabled" THEN
    UPDATE "NotificationQuietPeriod" q
    SET "endedAt" = GREATEST(now(), q."startedAt")
    WHERE q."userId" = NEW."userId" AND q."category" = NEW."category" AND q."endedAt" IS NULL;
  END IF;
  RETURN NULL;
END
$fn$;
CREATE TRIGGER "NotificationPreference_quiet" AFTER INSERT OR UPDATE OF "enabled"
  ON "NotificationPreference"
  FOR EACH ROW EXECUTE FUNCTION notification_on_switch();

-- True when the staff member's category was switched off at that moment.
CREATE FUNCTION notification_quiet_at(p_user uuid, p_category "NotificationCategory",
                                      p_at timestamptz) RETURNS boolean
LANGUAGE sql STABLE
SET search_path = pg_catalog, public, pg_temp AS $fn$
  SELECT EXISTS (
    SELECT 1 FROM "NotificationQuietPeriod" q
    WHERE q."userId" = p_user AND q."category" = p_category
      AND q."startedAt" <= p_at AND (q."endedAt" IS NULL OR p_at < q."endedAt"))
$fn$;

-- The reminder round of DP-404, unchanged but for the quiet periods: a reminder whose moment
-- fell while its category was off is not made (now or later).
CREATE OR REPLACE FUNCTION notification_reminders_run(OUT made integer, OUT settled integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  r record;
  at timestamptz;
BEGIN
  made := 0;
  settled := 0;
  FOR r IN
    SELECT m."id", m."siteId", m."ownerUserId",
           m."startsAt" - make_interval(mins => m."reminderMinutes") AS at
    FROM "CrmMeeting" m
    WHERE m."status" = 'PLANNED' AND m."reminderMinutes" IS NOT NULL AND m."endsAt" > now()
      AND m."startsAt" - make_interval(mins => m."reminderMinutes") <= now()
      AND m."startsAt" - make_interval(mins => m."reminderMinutes") > now() - interval '30 days'
  LOOP
    -- Nested, not AND: SQL does not promise the order in which AND evaluates its sides.
    IF NOT notification_quiet_at(r."ownerUserId", 'MEETINGS', r.at) THEN
      IF notification_emit(r."ownerUserId", r."siteId", 'MEETING_REMINDER', 'meeting', r."id",
           '/crm/calendar/' || r."id", jsonb_build_object('at', r.at),
           'meeting-reminder:' || r."id" || ':' || notification_ms(r.at)) THEN
        made := made + 1;
      END IF;
    END IF;
  END LOOP;
  FOR r IN
    SELECT t."id", t."siteId", t."ownerUserId", t."dueAt", t."remindAt"
    FROM "CrmTask" t
    WHERE t."status" IN ('TODO', 'IN_PROGRESS')
      AND ((t."dueAt" <= now() AND t."dueAt" > now() - interval '30 days')
           OR (t."remindAt" <= now() AND t."dueAt" > now()
               AND t."remindAt" > now() - interval '30 days'))
  LOOP
    IF r."dueAt" <= now() THEN
      IF NOT notification_quiet_at(r."ownerUserId", 'TASKS', r."dueAt") THEN
        IF notification_emit(r."ownerUserId", r."siteId", 'TASK_OVERDUE', 'task', r."id",
             '/crm/tasks/' || r."id", jsonb_build_object('at', r."dueAt"),
             'task-overdue:' || r."id" || ':' || notification_ms(r."dueAt")) THEN
          made := made + 1;
        END IF;
      END IF;
    ELSE
      IF NOT notification_quiet_at(r."ownerUserId", 'TASKS', r."remindAt") THEN
        IF notification_emit(r."ownerUserId", r."siteId", 'TASK_REMINDER', 'task', r."id",
             '/crm/tasks/' || r."id", jsonb_build_object('at', r."remindAt"),
             'task-reminder:' || r."id" || ':' || notification_ms(r."remindAt")) THEN
          made := made + 1;
        END IF;
      END IF;
    END IF;
  END LOOP;
  -- Unread reminders that are no longer due: settled (marked read by the database).
  WITH gone AS (
    UPDATE "Notification" n
    SET "readAt" = now()
    WHERE n."readAt" IS NULL
      AND n."type" IN ('TASK_REMINDER', 'TASK_OVERDUE', 'MEETING_REMINDER')
      AND NOT EXISTS (
        SELECT 1 FROM "CrmTask" t
        WHERE n."entityType" = 'task' AND t."id" = n."entityId"
          AND t."status" IN ('TODO', 'IN_PROGRESS') AND t."ownerUserId" = n."userId"
          AND ((n."type" = 'TASK_OVERDUE'
                AND n."dedupeKey" = 'task-overdue:' || t."id" || ':' || notification_ms(t."dueAt"))
               OR (n."type" = 'TASK_REMINDER' AND t."dueAt" > now() AND t."remindAt" IS NOT NULL
                   AND n."dedupeKey" = 'task-reminder:' || t."id" || ':'
                                       || notification_ms(t."remindAt")))
        UNION ALL
        SELECT 1 FROM "CrmMeeting" m
        WHERE n."entityType" = 'meeting' AND n."type" = 'MEETING_REMINDER'
          AND m."id" = n."entityId" AND m."status" = 'PLANNED' AND m."ownerUserId" = n."userId"
          AND m."reminderMinutes" IS NOT NULL
          AND n."dedupeKey" = 'meeting-reminder:' || m."id" || ':'
              || notification_ms(m."startsAt" - make_interval(mins => m."reminderMinutes")))
    RETURNING 1
  )
  SELECT count(*)::integer INTO settled FROM gone;
END
$fn$;

-- Privileges: the periods are the database's own record (no API access at all).
-- dp_app got SELECT, INSERT, UPDATE and DELETE through the default privileges (ADR-012A).
REVOKE ALL ON TABLE "NotificationQuietPeriod" FROM dp_app;
ALTER TABLE "NotificationQuietPeriod" ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON FUNCTION notification_on_switch(),
  notification_quiet_at(uuid, "NotificationCategory", timestamptz) FROM PUBLIC;
