-- CRM R4 (DP-354, ADR-032 D19): follow-up tasks and in-app reminders.
--
-- A task is follow-up work on a company and/or a person of one site (at least one): title,
-- description, the responsible staff member (crm:manage on the site), an optional start day, a
-- due date and time, a priority and an optional reminder time (at or before the due time).
-- TODO ⇄ IN_PROGRESS while open; an open task is completed (DONE) or cancelled (CANCELLED); a
-- closed task can only be reopened (back to TODO), nothing else of it changes. Tasks are not
-- contacts: they never join the contact history. Never deleted.
--
-- An in-app reminder ("CrmNotification") belongs to one staff member: the responsible one of a
-- planned meeting with a reminder (CRM R1), of an open task with a reminder time, or of an open
-- task past its due time. It is made when that staff member reads their notifications, holds ids
-- and times only (the title is read from the task or meeting, under their own row-level
-- security), and exists once per (staff member, kind, subject, moment): a reminder is never shown
-- twice. The guard accepts a reminder only when it is due for that staff member now; an unread
-- reminder whose subject changed or closed may be removed, a read one stays as it is.
--
-- Same access as the meetings: staff read tasks where they hold crm:read, write where they hold
-- crm:manage (row-level security); the guards stamp creator, editor, version and times. Every
-- staff member reads and marks only their own reminders. No SECURITY DEFINER function.
--
-- Retention: none is invented here (DP-340 decides, as for meetings: DP-355; for tasks DP-361).
--
-- Tested in test/integration/leads.int.test.ts (CRM R4 block) and db-roles.int.test.ts.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'crm_meeting_guard') THEN
    RAISE EXCEPTION 'CRM R4: migration 20261230090000_crm_r1_meetings must be applied first';
  END IF;
END $$;

-- =============================================================================================
-- Part 1: tables (Prisma DDL)
-- =============================================================================================

-- CreateEnum
CREATE TYPE "CrmTaskStatus" AS ENUM ('TODO', 'IN_PROGRESS', 'DONE', 'CANCELLED');

-- CreateEnum
CREATE TYPE "CrmTaskPriority" AS ENUM ('LOW', 'NORMAL', 'HIGH');

-- CreateEnum
CREATE TYPE "CrmNotificationKind" AS ENUM ('MEETING_REMINDER', 'TASK_REMINDER', 'TASK_OVERDUE');

-- CreateTable
CREATE TABLE "CrmTask" (
    "id" UUID NOT NULL,
    "siteId" UUID NOT NULL,
    "companyId" UUID,
    "personId" UUID,
    "title" VARCHAR(200) NOT NULL,
    "description" VARCHAR(4000),
    "ownerUserId" UUID NOT NULL,
    "startsOn" DATE,
    "dueAt" TIMESTAMPTZ(3) NOT NULL,
    "priority" "CrmTaskPriority" NOT NULL DEFAULT 'NORMAL',
    "remindAt" TIMESTAMPTZ(3),
    "status" "CrmTaskStatus" NOT NULL DEFAULT 'TODO',
    "completedAt" TIMESTAMPTZ(3),
    "cancelledAt" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdById" UUID NOT NULL,
    "updatedById" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmTask_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmNotification" (
    "id" UUID NOT NULL,
    "siteId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "kind" "CrmNotificationKind" NOT NULL,
    "meetingId" UUID,
    "taskId" UUID,
    "dueAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "readAt" TIMESTAMPTZ(3),

    CONSTRAINT "CrmNotification_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CrmTask_siteId_status_dueAt_idx" ON "CrmTask"("siteId", "status", "dueAt");

-- CreateIndex
CREATE INDEX "CrmTask_siteId_ownerUserId_status_dueAt_idx" ON "CrmTask"("siteId", "ownerUserId", "status", "dueAt");

-- CreateIndex
CREATE INDEX "CrmTask_companyId_siteId_idx" ON "CrmTask"("companyId", "siteId");

-- CreateIndex
CREATE INDEX "CrmTask_personId_siteId_idx" ON "CrmTask"("personId", "siteId");

-- CreateIndex
CREATE INDEX "CrmTask_ownerUserId_idx" ON "CrmTask"("ownerUserId");

-- CreateIndex
CREATE INDEX "CrmTask_createdById_idx" ON "CrmTask"("createdById");

-- CreateIndex
CREATE INDEX "CrmTask_updatedById_idx" ON "CrmTask"("updatedById");

-- CreateIndex
CREATE UNIQUE INDEX "CrmTask_id_siteId_key" ON "CrmTask"("id", "siteId");

-- CreateIndex
CREATE INDEX "CrmNotification_userId_readAt_createdAt_idx" ON "CrmNotification"("userId", "readAt", "createdAt");

-- CreateIndex
CREATE INDEX "CrmNotification_meetingId_siteId_idx" ON "CrmNotification"("meetingId", "siteId");

-- CreateIndex
CREATE INDEX "CrmNotification_taskId_siteId_idx" ON "CrmNotification"("taskId", "siteId");

-- CreateIndex
CREATE INDEX "CrmNotification_siteId_idx" ON "CrmNotification"("siteId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmNotification_userId_kind_meetingId_dueAt_key" ON "CrmNotification"("userId", "kind", "meetingId", "dueAt");

-- CreateIndex
CREATE UNIQUE INDEX "CrmNotification_userId_kind_taskId_dueAt_key" ON "CrmNotification"("userId", "kind", "taskId", "dueAt");

-- AddForeignKey
ALTER TABLE "CrmTask" ADD CONSTRAINT "CrmTask_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmTask" ADD CONSTRAINT "CrmTask_companyId_siteId_fkey" FOREIGN KEY ("companyId", "siteId") REFERENCES "CrmCompany"("id", "siteId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmTask" ADD CONSTRAINT "CrmTask_personId_siteId_fkey" FOREIGN KEY ("personId", "siteId") REFERENCES "CrmPerson"("id", "siteId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmTask" ADD CONSTRAINT "CrmTask_ownerUserId_fkey" FOREIGN KEY ("ownerUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmTask" ADD CONSTRAINT "CrmTask_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmTask" ADD CONSTRAINT "CrmTask_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmNotification" ADD CONSTRAINT "CrmNotification_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmNotification" ADD CONSTRAINT "CrmNotification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmNotification" ADD CONSTRAINT "CrmNotification_meetingId_siteId_fkey" FOREIGN KEY ("meetingId", "siteId") REFERENCES "CrmMeeting"("id", "siteId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmNotification" ADD CONSTRAINT "CrmNotification_taskId_siteId_fkey" FOREIGN KEY ("taskId", "siteId") REFERENCES "CrmTask"("id", "siteId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- =============================================================================================
-- Part 2: checks (the same rules as the contract, crm-tasks.ts)
-- =============================================================================================
ALTER TABLE "CrmTask"
  ADD CONSTRAINT "CrmTask_title"
    CHECK ("title" = btrim("title") AND "title" <> ''),
  ADD CONSTRAINT "CrmTask_description"
    CHECK ("description" IS NULL OR ("description" = btrim("description") AND "description" <> '')),
  ADD CONSTRAINT "CrmTask_with"
    CHECK ("companyId" IS NOT NULL OR "personId" IS NOT NULL),
  ADD CONSTRAINT "CrmTask_times"
    CHECK ("dueAt" >= TIMESTAMPTZ '2000-01-01 00:00:00+00'
           AND ("remindAt" IS NULL
                OR ("remindAt" <= "dueAt" AND "remindAt" >= TIMESTAMPTZ '2000-01-01 00:00:00+00'))
           AND ("startsOn" IS NULL OR "startsOn" >= DATE '2000-01-01')),
  ADD CONSTRAINT "CrmTask_status"
    CHECK ((("status" = 'DONE') = ("completedAt" IS NOT NULL))
           AND (("status" = 'CANCELLED') = ("cancelledAt" IS NOT NULL))),
  ADD CONSTRAINT "CrmTask_version" CHECK ("version" >= 0);

ALTER TABLE "CrmNotification"
  ADD CONSTRAINT "CrmNotification_subject"
    CHECK (("kind" = 'MEETING_REMINDER' AND "meetingId" IS NOT NULL AND "taskId" IS NULL)
           OR ("kind" IN ('TASK_REMINDER', 'TASK_OVERDUE')
               AND "taskId" IS NOT NULL AND "meetingId" IS NULL));

-- =============================================================================================
-- Part 3: guards (triggers)
-- =============================================================================================
-- Runs as the caller. For dp_app (the API) the session's user must hold crm:manage on the site
-- and becomes the creator / last editor. The database writes the version and the times, checks a
-- new responsible staff member and the status rules: a new task is open; an open task becomes any
-- status (DONE stamps completedAt, CANCELLED cancelledAt); a closed task is only reopened (TODO),
-- with nothing else changed. Other roles (dp_owner: migrations, fixtures) name the creator.
CREATE FUNCTION crm_task_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  actor uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'crm: a task is never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user = 'dp_app' THEN
    actor := public.leads_rls_staff_user_id();
    IF actor IS NULL
       OR NOT (NEW."siteId" = ANY (COALESCE(public.crm_rls_staff_manage_site_ids(), '{}'::uuid[]))) THEN
      RAISE EXCEPTION 'crm: tasks are written by staff with crm:manage on the site only'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" NOT IN ('TODO', 'IN_PROGRESS') THEN
      RAISE EXCEPTION 'crm: a new task is open' USING ERRCODE = 'check_violation';
    END IF;
    IF actor IS NOT NULL THEN
      NEW."createdById" := actor;
    END IF;
    NEW."updatedById" := NEW."createdById";
    NEW."version" := 0;
    NEW."completedAt" := NULL;
    NEW."cancelledAt" := NULL;
    NEW."createdAt" := now();
    NEW."updatedAt" := NEW."createdAt";
    IF NOT public.crm_rls_owner_ok(NEW."ownerUserId", NEW."siteId") THEN
      RAISE EXCEPTION 'crm: the responsible staff member needs crm:manage on the task''s site'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."id" IS DISTINCT FROM OLD."id" OR NEW."siteId" IS DISTINCT FROM OLD."siteId"
     OR NEW."createdById" IS DISTINCT FROM OLD."createdById"
     OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION 'crm: a task keeps its id, site and creator'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD."status" IN ('DONE', 'CANCELLED') THEN
    IF NEW."status" <> 'TODO'
       OR (NEW."title", NEW."description", NEW."companyId", NEW."personId", NEW."ownerUserId",
           NEW."startsOn", NEW."dueAt", NEW."priority", NEW."remindAt")
          IS DISTINCT FROM
          (OLD."title", OLD."description", OLD."companyId", OLD."personId", OLD."ownerUserId",
           OLD."startsOn", OLD."dueAt", OLD."priority", OLD."remindAt") THEN
      RAISE EXCEPTION 'crm: a % task is only reopened', OLD."status"
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  IF NEW."status" = 'DONE' THEN
    NEW."completedAt" := CASE WHEN OLD."status" = 'DONE' THEN OLD."completedAt" ELSE now() END;
    NEW."cancelledAt" := NULL;
  ELSIF NEW."status" = 'CANCELLED' THEN
    NEW."cancelledAt" := CASE WHEN OLD."status" = 'CANCELLED' THEN OLD."cancelledAt" ELSE now() END;
    NEW."completedAt" := NULL;
  ELSE
    NEW."completedAt" := NULL;
    NEW."cancelledAt" := NULL;
  END IF;
  IF actor IS NOT NULL THEN
    NEW."updatedById" := actor;
  END IF;
  NEW."version" := OLD."version" + 1;
  NEW."updatedAt" := GREATEST(now(), OLD."createdAt");
  IF NEW."ownerUserId" IS DISTINCT FROM OLD."ownerUserId"
     AND NOT public.crm_rls_owner_ok(NEW."ownerUserId", NEW."siteId") THEN
    RAISE EXCEPTION 'crm: the responsible staff member needs crm:manage on the task''s site'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER "CrmTask_guard" BEFORE INSERT OR UPDATE OR DELETE ON "CrmTask"
  FOR EACH ROW EXECUTE FUNCTION crm_task_guard();

-- A reminder is made only when it is due for its staff member now (the subject read under the
-- caller's own row-level security): a planned meeting they are responsible for whose reminder
-- time has come, an open task of theirs whose reminder time has come, an open task of theirs past
-- its due time. Marking it read stamps the time and changes nothing else; a read reminder stays;
-- only an unread one may be removed (its subject changed or closed before it was read).
CREATE FUNCTION crm_notification_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $fn$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."readAt" IS NOT NULL THEN
      RAISE EXCEPTION 'crm: a read reminder is kept' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (NEW."id", NEW."siteId", NEW."userId", NEW."kind", NEW."meetingId", NEW."taskId",
        NEW."dueAt", NEW."createdAt")
       IS DISTINCT FROM
       (OLD."id", OLD."siteId", OLD."userId", OLD."kind", OLD."meetingId", OLD."taskId",
        OLD."dueAt", OLD."createdAt")
       OR OLD."readAt" IS NOT NULL OR NEW."readAt" IS NULL THEN
      RAISE EXCEPTION 'crm: a reminder is only marked as read, once'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    NEW."readAt" := GREATEST(now(), OLD."createdAt");
    RETURN NEW;
  END IF;
  IF current_user = 'dp_app' AND NEW."userId" IS DISTINCT FROM public.leads_rls_staff_user_id() THEN
    RAISE EXCEPTION 'crm: a staff member makes their own reminders only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW."dueAt" > now() THEN
    RAISE EXCEPTION 'crm: a reminder is made when it is due' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."kind" = 'MEETING_REMINDER' THEN
    IF NOT EXISTS (SELECT 1 FROM "CrmMeeting" m
                   WHERE m."id" = NEW."meetingId" AND m."siteId" = NEW."siteId"
                     AND m."status" = 'PLANNED' AND m."ownerUserId" = NEW."userId"
                     AND m."reminderMinutes" IS NOT NULL
                     AND m."startsAt" - make_interval(mins => m."reminderMinutes") = NEW."dueAt") THEN
      RAISE EXCEPTION 'crm: no reminder is due for this meeting'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW."kind" = 'TASK_REMINDER' THEN
    IF NOT EXISTS (SELECT 1 FROM "CrmTask" t
                   WHERE t."id" = NEW."taskId" AND t."siteId" = NEW."siteId"
                     AND t."status" IN ('TODO', 'IN_PROGRESS') AND t."ownerUserId" = NEW."userId"
                     AND t."remindAt" = NEW."dueAt") THEN
      RAISE EXCEPTION 'crm: no reminder is due for this task' USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    IF NOT EXISTS (SELECT 1 FROM "CrmTask" t
                   WHERE t."id" = NEW."taskId" AND t."siteId" = NEW."siteId"
                     AND t."status" IN ('TODO', 'IN_PROGRESS') AND t."ownerUserId" = NEW."userId"
                     AND t."dueAt" = NEW."dueAt" AND t."dueAt" < now()) THEN
      RAISE EXCEPTION 'crm: this task is not overdue' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  NEW."createdAt" := now();
  NEW."readAt" := NULL;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER "CrmNotification_guard" BEFORE INSERT OR UPDATE OR DELETE ON "CrmNotification"
  FOR EACH ROW EXECUTE FUNCTION crm_notification_guard();

-- =============================================================================================
-- Part 4: privileges and policies
-- =============================================================================================
-- dp_app got SELECT, INSERT, UPDATE and DELETE through the default privileges (ADR-012A): a task
-- is never deleted.
REVOKE DELETE ON TABLE "CrmTask" FROM dp_app;

-- Deny by default; staff read where they hold crm:read, write where they hold crm:manage.
ALTER TABLE "CrmTask" ENABLE ROW LEVEL SECURITY;
CREATE POLICY crm_task_staff_read ON "CrmTask" FOR SELECT TO dp_app
  USING ("siteId" = ANY (COALESCE((SELECT crm_rls_staff_read_site_ids()), '{}'::uuid[])));
CREATE POLICY crm_task_staff_insert ON "CrmTask" FOR INSERT TO dp_app
  WITH CHECK ("siteId" = ANY (COALESCE((SELECT crm_rls_staff_manage_site_ids()), '{}'::uuid[])));
CREATE POLICY crm_task_staff_update ON "CrmTask" FOR UPDATE TO dp_app
  USING ("siteId" = ANY (COALESCE((SELECT crm_rls_staff_manage_site_ids()), '{}'::uuid[])))
  WITH CHECK ("siteId" = ANY (COALESCE((SELECT crm_rls_staff_manage_site_ids()), '{}'::uuid[])));

-- Every staff member sees, makes, marks and removes only their own reminders, on sites whose CRM
-- they read.
ALTER TABLE "CrmNotification" ENABLE ROW LEVEL SECURITY;
CREATE POLICY crm_notification_own ON "CrmNotification" FOR ALL TO dp_app
  USING ("userId" = (SELECT leads_rls_staff_user_id())
         AND "siteId" = ANY (COALESCE((SELECT crm_rls_staff_read_site_ids()), '{}'::uuid[])))
  WITH CHECK ("userId" = (SELECT leads_rls_staff_user_id())
              AND "siteId" = ANY (COALESCE((SELECT crm_rls_staff_read_site_ids()), '{}'::uuid[])));
