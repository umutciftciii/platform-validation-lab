-- DP-404 (ADR-034): the central in-app notification center.
--
-- One table of notifications for every staff member, whatever module the event came from, and
-- one switch per category (e-mail, tasks, meetings, CRM / leads, system).
--
-- - Made by the database only. The API role (dp_app) cannot insert one: AFTER triggers on the
--   source records (SECURITY DEFINER) and the reminder function make them, so a notification
--   always stands for an event that really happened in the data. The same event never makes a
--   second notification for the same staff member (unique (user, event key), ON CONFLICT DO
--   NOTHING). A category the staff member switched off makes nothing (no row is kept to show
--   later).
-- - Ids, kinds, codes and times only: the title and description are composed when the
--   notification is read, from the record under the reader's own row-level security (DP-361:
--   notifications carry no customer text). A record the reader no longer sees reads as a plain
--   "no longer available" line.
-- - Every staff member reads and marks (read / unread) only their own notifications; nothing
--   else of a notification changes, and nothing deletes one (the reminder round settles a
--   reminder that is no longer due by marking it read).
-- - Event sources connected here: inbound e-mail of the current (new-mail) stream to the
--   mailbox's owner (never the history scan: the e-mail worker tells the stream through the
--   transaction setting dp.email_stream; an unknown stream makes nothing), a new lead to the staff
--   working the site's leads (not a bulk load of more than 20 in one statement), lead assignment, task and meeting responsibility, company and
--   person account owner changes (never to the staff member who made the change), mailbox and
--   calendar connection problems to their owner (one unread at a time), and the task / meeting
--   reminders made by `notification_reminders_run`, which the API's scheduled worker calls.
-- - CRM R4's reminders made at read time (CrmNotification) move here, read state kept, with the
--   event keys the reminder function uses (no reminder is made again); the old table is kept as
--   it is but no longer written (DP-405 removes it).
--
-- Retention: none is invented here (DP-406).
--
-- Tested in test/integration/notifications.int.test.ts and db-roles.int.test.ts.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'email_sync_store_read') THEN
    RAISE EXCEPTION 'DP-404: migration 20270108090000_dp_392_email_read_sync must be applied first';
  END IF;
END $$;

-- =============================================================================================
-- Part 1: tables (Prisma DDL)
-- =============================================================================================

-- CreateEnum
CREATE TYPE "NotificationCategory" AS ENUM ('EMAIL', 'TASKS', 'MEETINGS', 'CRM', 'SYSTEM');

-- CreateEnum
CREATE TYPE "NotificationType" AS ENUM ('EMAIL_RECEIVED', 'LEAD_CREATED', 'LEAD_ASSIGNED', 'TASK_ASSIGNED', 'TASK_REMINDER', 'TASK_OVERDUE', 'MEETING_ASSIGNED', 'MEETING_REMINDER', 'COMPANY_OWNER_ASSIGNED', 'PERSON_OWNER_ASSIGNED', 'MAILBOX_PROBLEM', 'CALENDAR_PROBLEM');

-- CreateTable
CREATE TABLE "Notification" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "userId" UUID NOT NULL,
    "siteId" UUID NOT NULL,
    "category" "NotificationCategory" NOT NULL,
    "type" "NotificationType" NOT NULL,
    "entityType" VARCHAR(32) NOT NULL,
    "entityId" UUID NOT NULL,
    "href" VARCHAR(500) NOT NULL,
    "data" JSONB NOT NULL DEFAULT '{}',
    "dedupeKey" VARCHAR(200) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "readAt" TIMESTAMPTZ(3),

    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NotificationPreference" (
    "userId" UUID NOT NULL,
    "category" "NotificationCategory" NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NotificationPreference_pkey" PRIMARY KEY ("userId","category")
);

-- CreateIndex
CREATE INDEX "Notification_userId_readAt_createdAt_idx" ON "Notification"("userId", "readAt", "createdAt");

-- CreateIndex
CREATE INDEX "Notification_userId_createdAt_idx" ON "Notification"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "Notification_userId_category_createdAt_idx" ON "Notification"("userId", "category", "createdAt");

-- CreateIndex
CREATE INDEX "Notification_siteId_idx" ON "Notification"("siteId");

-- CreateIndex
CREATE INDEX "Notification_entityType_entityId_idx" ON "Notification"("entityType", "entityId");

-- CreateIndex
CREATE UNIQUE INDEX "Notification_userId_dedupeKey_key" ON "Notification"("userId", "dedupeKey");

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NotificationPreference" ADD CONSTRAINT "NotificationPreference_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- =============================================================================================
-- Part 2: checks and guards
-- =============================================================================================

ALTER TABLE "Notification"
  ADD CONSTRAINT "Notification_href" CHECK ("href" ~ '^/[^/]' AND "href" !~ '[[:space:]]'),
  ADD CONSTRAINT "Notification_data" CHECK (jsonb_typeof("data") = 'object'),
  ADD CONSTRAINT "Notification_entity" CHECK ("entityType" IN
    ('task', 'meeting', 'lead', 'company', 'person', 'email', 'mailbox', 'calendar')),
  ADD CONSTRAINT "Notification_read_after_created"
    CHECK ("readAt" IS NULL OR "readAt" >= "createdAt");

-- The category of every type (the switch that governs it).
CREATE FUNCTION notification_category_of(t "NotificationType") RETURNS "NotificationCategory"
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, public, pg_temp AS $fn$
  SELECT (CASE t
    WHEN 'EMAIL_RECEIVED' THEN 'EMAIL'
    WHEN 'TASK_ASSIGNED' THEN 'TASKS'
    WHEN 'TASK_REMINDER' THEN 'TASKS'
    WHEN 'TASK_OVERDUE' THEN 'TASKS'
    WHEN 'MEETING_ASSIGNED' THEN 'MEETINGS'
    WHEN 'MEETING_REMINDER' THEN 'MEETINGS'
    WHEN 'LEAD_CREATED' THEN 'CRM'
    WHEN 'LEAD_ASSIGNED' THEN 'CRM'
    WHEN 'COMPANY_OWNER_ASSIGNED' THEN 'CRM'
    WHEN 'PERSON_OWNER_ASSIGNED' THEN 'CRM'
    ELSE 'SYSTEM'
  END)::"NotificationCategory"
$fn$;

ALTER TABLE "Notification"
  ADD CONSTRAINT "Notification_category" CHECK ("category" = notification_category_of("type"));

-- A moment as milliseconds (the event keys of reminders).
CREATE FUNCTION notification_ms(t timestamptz) RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, public, pg_temp AS $fn$
  SELECT floor(extract(epoch FROM t) * 1000)::bigint::text
$fn$;

-- Only the database makes a notification; its recipient marks it read (the database's time) or
-- unread, nothing else of it changes; the API role never deletes one (no privilege, and here).
CREATE FUNCTION notification_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $fn$
BEGIN
  IF current_user = 'dp_app' THEN
    IF TG_OP <> 'UPDATE' THEN
      RAISE EXCEPTION 'notifications: made and kept by the database only'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF (NEW."id", NEW."userId", NEW."siteId", NEW."category", NEW."type", NEW."entityType",
        NEW."entityId", NEW."href", NEW."data", NEW."dedupeKey", NEW."createdAt")
       IS DISTINCT FROM
       (OLD."id", OLD."userId", OLD."siteId", OLD."category", OLD."type", OLD."entityType",
        OLD."entityId", OLD."href", OLD."data", OLD."dedupeKey", OLD."createdAt") THEN
      RAISE EXCEPTION 'notifications: only marked read or unread'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW."createdAt" := now();
    NEW."readAt" := NULL;
    RETURN NEW;
  END IF;
  IF NEW."readAt" IS NOT NULL AND OLD."readAt" IS NULL THEN
    NEW."readAt" := GREATEST(now(), OLD."createdAt");
  ELSIF NEW."readAt" IS NOT NULL THEN
    NEW."readAt" := OLD."readAt";
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER "Notification_guard" BEFORE INSERT OR UPDATE OR DELETE ON "Notification"
  FOR EACH ROW EXECUTE FUNCTION notification_guard();

-- A switch is the staff member's own; the database stamps the time.
CREATE FUNCTION notification_preference_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $fn$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW."userId", NEW."category") IS DISTINCT FROM
                          (OLD."userId", OLD."category") THEN
    RAISE EXCEPTION 'notifications: a switch keeps its owner and category'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  NEW."updatedAt" := now();
  RETURN NEW;
END
$fn$;
CREATE TRIGGER "NotificationPreference_guard" BEFORE INSERT OR UPDATE ON "NotificationPreference"
  FOR EACH ROW EXECUTE FUNCTION notification_preference_guard();

-- =============================================================================================
-- Part 3: making notifications (SECURITY DEFINER; never callable by the API role)
-- =============================================================================================

-- Makes one notification unless the recipient is not an active staff member, switched its
-- category off, or already has one for this event. True when one was made.
CREATE FUNCTION notification_emit(p_user uuid, p_site uuid, p_type "NotificationType",
                                  p_entity_type text, p_entity_id uuid, p_href text,
                                  p_data jsonb, p_key text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  cat "NotificationCategory" := notification_category_of(p_type);
BEGIN
  IF p_user IS NULL OR p_site IS NULL OR p_entity_id IS NULL THEN
    RETURN false;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "User" u
                 WHERE u."id" = p_user AND u."status" = 'ACTIVE' AND u."kind" = 'STAFF') THEN
    RETURN false;
  END IF;
  IF EXISTS (SELECT 1 FROM "NotificationPreference" p
             WHERE p."userId" = p_user AND p."category" = cat AND NOT p."enabled") THEN
    RETURN false;
  END IF;
  INSERT INTO "Notification" ("userId", "siteId", "category", "type", "entityType", "entityId",
                              "href", "data", "dedupeKey")
  VALUES (p_user, p_site, cat, p_type, p_entity_type, p_entity_id, p_href,
          COALESCE(p_data, '{}'::jsonb), p_key)
  ON CONFLICT ("userId", "dedupeKey") DO NOTHING;
  RETURN FOUND;
END
$fn$;

-- CRM R4 tasks: the responsible staff member when someone else makes them responsible (a new
-- task or a change of responsible) for an open task.
CREATE FUNCTION notification_on_task() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  actor uuid := CASE WHEN TG_OP = 'INSERT' THEN NEW."createdById" ELSE NEW."updatedById" END;
BEGIN
  IF NEW."status" IN ('TODO', 'IN_PROGRESS')
     AND (TG_OP = 'INSERT' OR NEW."ownerUserId" IS DISTINCT FROM OLD."ownerUserId")
     AND NEW."ownerUserId" IS DISTINCT FROM actor THEN
    PERFORM notification_emit(NEW."ownerUserId", NEW."siteId", 'TASK_ASSIGNED', 'task', NEW."id",
      '/crm/tasks/' || NEW."id", '{}'::jsonb,
      'task-assigned:' || NEW."id" || ':' || NEW."version");
  END IF;
  RETURN NULL;
END
$fn$;
CREATE TRIGGER "CrmTask_notify" AFTER INSERT OR UPDATE OF "ownerUserId" ON "CrmTask"
  FOR EACH ROW EXECUTE FUNCTION notification_on_task();

-- CRM R1 meetings: the responsible staff member of a planned meeting, as for tasks.
CREATE FUNCTION notification_on_meeting() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  actor uuid := CASE WHEN TG_OP = 'INSERT' THEN NEW."createdById" ELSE NEW."updatedById" END;
BEGIN
  IF NEW."status" = 'PLANNED'
     AND (TG_OP = 'INSERT' OR NEW."ownerUserId" IS DISTINCT FROM OLD."ownerUserId")
     AND NEW."ownerUserId" IS DISTINCT FROM actor THEN
    PERFORM notification_emit(NEW."ownerUserId", NEW."siteId", 'MEETING_ASSIGNED', 'meeting',
      NEW."id", '/crm/calendar/' || NEW."id", '{}'::jsonb,
      'meeting-assigned:' || NEW."id" || ':' || NEW."version");
  END IF;
  RETURN NULL;
END
$fn$;
CREATE TRIGGER "CrmMeeting_notify" AFTER INSERT OR UPDATE OF "ownerUserId" ON "CrmMeeting"
  FOR EACH ROW EXECUTE FUNCTION notification_on_meeting();

-- CRM-1 / CRM-2: the new account owner of a company or person (set by someone else).
CREATE FUNCTION notification_on_account_owner() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  actor uuid := CASE WHEN TG_OP = 'INSERT' THEN NEW."createdById" ELSE NEW."updatedById" END;
  kind text := CASE WHEN TG_TABLE_NAME = 'CrmCompany' THEN 'company' ELSE 'person' END;
BEGIN
  IF NEW."ownerUserId" IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW."ownerUserId" IS DISTINCT FROM OLD."ownerUserId")
     AND NEW."ownerUserId" IS DISTINCT FROM actor THEN
    PERFORM notification_emit(NEW."ownerUserId", NEW."siteId",
      (CASE WHEN kind = 'company' THEN 'COMPANY_OWNER_ASSIGNED' ELSE 'PERSON_OWNER_ASSIGNED'
       END)::"NotificationType",
      kind, NEW."id",
      (CASE WHEN kind = 'company' THEN '/crm/companies/' ELSE '/crm/people/' END) || NEW."id",
      '{}'::jsonb, kind || '-owner:' || NEW."id" || ':' || NEW."version");
  END IF;
  RETURN NULL;
END
$fn$;
CREATE TRIGGER "CrmCompany_notify" AFTER INSERT OR UPDATE OF "ownerUserId" ON "CrmCompany"
  FOR EACH ROW EXECUTE FUNCTION notification_on_account_owner();
CREATE TRIGGER "CrmPerson_notify" AFTER INSERT OR UPDATE OF "ownerUserId" ON "CrmPerson"
  FOR EACH ROW EXECUTE FUNCTION notification_on_account_owner();

-- Leads (DP-041 / DP-221): a new lead to every active staff member who works the site's leads
-- (lead:manage, the rule of the lead workflow: they can open, assign and follow it up), its
-- assignee when someone else assigns it. The lead's source only — never the person's name, e-mail
-- or message (DP-128). New leads arrive one at a time from the public forms; one statement that
-- adds more than 20 leads is a bulk load (an import or a fixture), not news, and makes nothing.
CREATE FUNCTION notification_on_lead_added() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  actor uuid := public.leads_rls_staff_user_id();
  r record;
BEGIN
  IF (SELECT count(*) FROM added) > 20 THEN
    RETURN NULL;
  END IF;
  FOR r IN
    SELECT a."id", a."siteId", a."source", c.user_id
    FROM added a
    CROSS JOIN (
      SELECT DISTINCT ra."userId" AS user_id
      FROM "RoleAssignment" ra
      JOIN "User" u ON u."id" = ra."userId"
      WHERE ra."revokedAt" IS NULL AND (ra."expiresAt" IS NULL OR ra."expiresAt" > now())
        AND u."status" = 'ACTIVE' AND u."kind" = 'STAFF'
      UNION
      SELECT o."userId" FROM "SystemOwner" o
    ) c
    WHERE a."siteId" = ANY (public.leads_rls_user_lead_sites(c.user_id, 'lead:manage'))
      AND c.user_id IS DISTINCT FROM actor
  LOOP
    PERFORM notification_emit(r.user_id, r."siteId", 'LEAD_CREATED', 'lead', r."id",
      '/leads/' || r."id", jsonb_build_object('source', r."source"),
      'lead-created:' || r."id");
  END LOOP;
  RETURN NULL;
END
$fn$;
CREATE TRIGGER "Lead_notify_added" AFTER INSERT ON "Lead"
  REFERENCING NEW TABLE AS added
  FOR EACH STATEMENT EXECUTE FUNCTION notification_on_lead_added();

CREATE FUNCTION notification_on_lead_assigned() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  actor uuid := public.leads_rls_staff_user_id();
BEGIN
  IF NEW."assignedToId" IS NOT NULL
     AND NEW."assignedToId" IS DISTINCT FROM OLD."assignedToId"
     AND NEW."assignedToId" IS DISTINCT FROM actor THEN
    PERFORM notification_emit(NEW."assignedToId", NEW."siteId", 'LEAD_ASSIGNED', 'lead', NEW."id",
      '/leads/' || NEW."id", jsonb_build_object('source', NEW."source"),
      'lead-assigned:' || NEW."id" || ':' || notification_ms(COALESCE(NEW."assignedAt", now())));
  END IF;
  RETURN NULL;
END
$fn$;
CREATE TRIGGER "Lead_notify_assigned" AFTER UPDATE OF "assignedToId" ON "Lead"
  FOR EACH ROW EXECUTE FUNCTION notification_on_lead_assigned();

-- E-mail (CRM-6, EMAIL-SETUP E3): a new inbound copy of a mailbox to its owner, only when the
-- current (new-mail) stream stored it — the e-mail worker sets dp.email_stream for the
-- transaction; the history scan ('history') and any other writer (unset) make nothing — and only
-- for mail sent in the last 3 days (a renumbered IMAP folder read again never floods).
CREATE FUNCTION notification_on_mailbox_message() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  owner uuid;
BEGIN
  IF NEW."direction" <> 'INBOUND'
     OR COALESCE(current_setting('dp.email_stream', true), '') <> 'current' THEN
    RETURN NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "CrmEmailMessage" e
                 WHERE e."id" = NEW."messageId" AND e."sentAt" > now() - interval '3 days') THEN
    RETURN NULL;
  END IF;
  SELECT mb."ownerUserId" INTO owner FROM "CrmMailbox" mb WHERE mb."id" = NEW."mailboxId";
  PERFORM notification_emit(owner, NEW."siteId", 'EMAIL_RECEIVED', 'email', NEW."messageId",
    '/crm/email/messages/' || NEW."messageId" || '?mailboxId=' || NEW."mailboxId",
    jsonb_build_object('mailboxId', NEW."mailboxId"),
    'email:' || NEW."mailboxId" || ':' || NEW."messageId");
  RETURN NULL;
END
$fn$;
CREATE TRIGGER "CrmEmailMailboxMessage_notify" AFTER INSERT ON "CrmEmailMailboxMessage"
  FOR EACH ROW EXECUTE FUNCTION notification_on_mailbox_message();

-- Connection problems: a mailbox or calendar going to ERROR or REAUTH_REQUIRED, to its owner, one
-- unread at a time (a connection that keeps failing does not pile up notices). The owner losing
-- access to the site (owner_no_access) is not their problem to fix and makes nothing.
CREATE FUNCTION notification_on_connection() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  kind text := CASE WHEN TG_TABLE_NAME = 'CrmMailbox' THEN 'mailbox' ELSE 'calendar' END;
BEGIN
  IF NEW."status"::text NOT IN ('ERROR', 'REAUTH_REQUIRED')
     OR NEW."status"::text = OLD."status"::text
     OR NEW."lastErrorCode" IS NOT DISTINCT FROM 'owner_no_access' THEN
    RETURN NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM "Notification" n
             WHERE n."userId" = NEW."ownerUserId" AND n."entityType" = kind
               AND n."entityId" = NEW."id" AND n."readAt" IS NULL) THEN
    RETURN NULL;
  END IF;
  PERFORM notification_emit(NEW."ownerUserId", NEW."siteId",
    (CASE WHEN kind = 'mailbox' THEN 'MAILBOX_PROBLEM' ELSE 'CALENDAR_PROBLEM' END)::"NotificationType",
    kind, NEW."id",
    CASE WHEN kind = 'mailbox' THEN '/crm/email/settings' ELSE '/crm/calendar' END,
    jsonb_build_object('status', NEW."status"::text, 'code', NEW."lastErrorCode"),
    kind || ':' || NEW."id" || ':' || NEW."status"::text || ':'
      || notification_ms(COALESCE(NEW."lastErrorAt", now())));
  RETURN NULL;
END
$fn$;
CREATE TRIGGER "CrmMailbox_notify" AFTER UPDATE OF "status" ON "CrmMailbox"
  FOR EACH ROW EXECUTE FUNCTION notification_on_connection();
CREATE TRIGGER "CrmCalendarConnection_notify" AFTER UPDATE OF "status" ON "CrmCalendarConnection"
  FOR EACH ROW EXECUTE FUNCTION notification_on_connection();

-- Reminders (CRM R1 / R4), called by the API's scheduled worker (and safe to call at any time:
-- each reminder exists once by its event key). Makes the due ones — a planned, not yet ended
-- meeting whose reminder time has come; an open task whose reminder time has come and that is not
-- yet due; an open task past its due time (which replaces the reminder) — looking back 30 days at
-- most (an older reminder is no longer news; the task lists still show it), and settles the
-- unread ones that are no longer due (the task closed, moved or changed hands; the meeting
-- changed): the database marks them read, so they stay as history but no longer ask for
-- attention. Nothing is deleted. Answers how many were made and settled.
CREATE FUNCTION notification_reminders_run(OUT made integer, OUT settled integer)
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
    IF notification_emit(r."ownerUserId", r."siteId", 'MEETING_REMINDER', 'meeting', r."id",
         '/crm/calendar/' || r."id", jsonb_build_object('at', r.at),
         'meeting-reminder:' || r."id" || ':' || notification_ms(r.at)) THEN
      made := made + 1;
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
      IF notification_emit(r."ownerUserId", r."siteId", 'TASK_OVERDUE', 'task', r."id",
           '/crm/tasks/' || r."id", jsonb_build_object('at', r."dueAt"),
           'task-overdue:' || r."id" || ':' || notification_ms(r."dueAt")) THEN
        made := made + 1;
      END IF;
    ELSE
      IF notification_emit(r."ownerUserId", r."siteId", 'TASK_REMINDER', 'task', r."id",
           '/crm/tasks/' || r."id", jsonb_build_object('at', r."remindAt"),
           'task-reminder:' || r."id" || ':' || notification_ms(r."remindAt")) THEN
        made := made + 1;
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

-- The e-mail worker's stream mark (see notification_on_mailbox_message): a transaction setting,
-- nothing else. Kept as a function so that the API never builds SQL for it.
CREATE FUNCTION notification_email_stream(p_stream text) RETURNS void
LANGUAGE sql VOLATILE
SET search_path = pg_catalog, public, pg_temp AS $fn$
  SELECT set_config('dp.email_stream',
                    CASE WHEN p_stream IN ('current', 'history') THEN p_stream ELSE '' END, true);
$fn$;

-- =============================================================================================
-- Part 4: CRM R4 reminders move here (read state kept; CrmNotification no longer written)
-- =============================================================================================

-- The guard would stamp the moved rows with the migration's time: it is off for this copy only.
ALTER TABLE "Notification" DISABLE TRIGGER "Notification_guard";
INSERT INTO "Notification" ("userId", "siteId", "category", "type", "entityType", "entityId",
                            "href", "data", "dedupeKey", "createdAt", "readAt")
SELECT c."userId", c."siteId",
       notification_category_of(c."kind"::text::"NotificationType"),
       c."kind"::text::"NotificationType",
       CASE WHEN c."kind" = 'MEETING_REMINDER' THEN 'meeting' ELSE 'task' END,
       COALESCE(c."meetingId", c."taskId"),
       CASE WHEN c."kind" = 'MEETING_REMINDER' THEN '/crm/calendar/' || c."meetingId"
            ELSE '/crm/tasks/' || c."taskId" END,
       jsonb_build_object('at', c."dueAt"),
       CASE c."kind"
         WHEN 'MEETING_REMINDER' THEN 'meeting-reminder:' || c."meetingId"
         WHEN 'TASK_REMINDER' THEN 'task-reminder:' || c."taskId"
         ELSE 'task-overdue:' || c."taskId"
       END || ':' || notification_ms(c."dueAt"),
       c."createdAt", c."readAt"
FROM "CrmNotification" c
ORDER BY c."createdAt"
ON CONFLICT ("userId", "dedupeKey") DO NOTHING;

ALTER TABLE "Notification" ENABLE TRIGGER "Notification_guard";

REVOKE INSERT, UPDATE, DELETE ON TABLE "CrmNotification" FROM dp_app;

-- =============================================================================================
-- Part 5: privileges and policies
-- =============================================================================================
-- dp_app got SELECT, INSERT, UPDATE and DELETE through the default privileges (ADR-012A).
REVOKE INSERT, DELETE ON TABLE "Notification" FROM dp_app;
REVOKE DELETE ON TABLE "NotificationPreference" FROM dp_app;

-- Every staff member reads and marks only their own notifications and switches.
ALTER TABLE "Notification" ENABLE ROW LEVEL SECURITY;
CREATE POLICY notification_own_read ON "Notification" FOR SELECT TO dp_app
  USING ("userId" = (SELECT leads_rls_staff_user_id()));
CREATE POLICY notification_own_mark ON "Notification" FOR UPDATE TO dp_app
  USING ("userId" = (SELECT leads_rls_staff_user_id()))
  WITH CHECK ("userId" = (SELECT leads_rls_staff_user_id()));

ALTER TABLE "NotificationPreference" ENABLE ROW LEVEL SECURITY;
CREATE POLICY notification_preference_own ON "NotificationPreference" FOR ALL TO dp_app
  USING ("userId" = (SELECT leads_rls_staff_user_id()))
  WITH CHECK ("userId" = (SELECT leads_rls_staff_user_id()));

REVOKE ALL ON FUNCTION notification_emit(uuid, uuid, "NotificationType", text, uuid, text, jsonb,
  text), notification_on_task(), notification_on_meeting(), notification_on_account_owner(),
  notification_on_lead_added(), notification_on_lead_assigned(),
  notification_on_mailbox_message(), notification_on_connection(),
  notification_reminders_run(), notification_email_stream(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION notification_reminders_run(), notification_email_stream(text) TO dp_app;
