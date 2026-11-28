-- CRM R1 (DP-351, ADR-032 D16): meetings planned ahead and the CRM calendar.
--
-- A meeting is planned for a company and/or people of one site: title, description, start and
-- end, a place or an online link, the responsible staff member (crm:manage on the site) and an
-- optional reminder. It is not a contact-history entry, so it may lie in the future (the history
-- keeps refusing contacts in the future, CRM-4). Completing it writes the logged MEETING entry
-- ("CrmActivity" CONTACT) in the same transaction and links it; a completed or cancelled meeting
-- no longer changes. Meetings are never deleted; their people change only while PLANNED.
--
-- Same access as the contact history: staff read where they hold crm:read, write where they hold
-- crm:manage (row-level security); the guard stamps creator, editor, version and times.

-- =============================================================================================
-- Part 1: tables (Prisma DDL)
-- =============================================================================================

-- CreateEnum
CREATE TYPE "CrmMeetingStatus" AS ENUM ('PLANNED', 'COMPLETED', 'CANCELLED');

-- CreateTable
CREATE TABLE "CrmMeeting" (
    "id" UUID NOT NULL,
    "siteId" UUID NOT NULL,
    "companyId" UUID,
    "title" VARCHAR(200) NOT NULL,
    "description" VARCHAR(4000),
    "startsAt" TIMESTAMPTZ(3) NOT NULL,
    "endsAt" TIMESTAMPTZ(3) NOT NULL,
    "location" VARCHAR(300),
    "onlineUrl" VARCHAR(500),
    "ownerUserId" UUID NOT NULL,
    "reminderMinutes" INTEGER,
    "status" "CrmMeetingStatus" NOT NULL DEFAULT 'PLANNED',
    "notes" VARCHAR(4000),
    "cancelReason" VARCHAR(500),
    "completedAt" TIMESTAMPTZ(3),
    "cancelledAt" TIMESTAMPTZ(3),
    "activityId" UUID,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdById" UUID NOT NULL,
    "updatedById" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmMeeting_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmMeetingPerson" (
    "meetingId" UUID NOT NULL,
    "siteId" UUID NOT NULL,
    "personId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmMeetingPerson_pkey" PRIMARY KEY ("meetingId","personId")
);

-- CreateIndex
CREATE UNIQUE INDEX "CrmMeeting_activityId_key" ON "CrmMeeting"("activityId");

-- CreateIndex
CREATE INDEX "CrmMeeting_siteId_startsAt_idx" ON "CrmMeeting"("siteId", "startsAt");

-- CreateIndex
CREATE INDEX "CrmMeeting_siteId_ownerUserId_startsAt_idx" ON "CrmMeeting"("siteId", "ownerUserId", "startsAt");

-- CreateIndex
CREATE INDEX "CrmMeeting_companyId_siteId_idx" ON "CrmMeeting"("companyId", "siteId");

-- CreateIndex
CREATE INDEX "CrmMeeting_ownerUserId_idx" ON "CrmMeeting"("ownerUserId");

-- CreateIndex
CREATE INDEX "CrmMeeting_createdById_idx" ON "CrmMeeting"("createdById");

-- CreateIndex
CREATE INDEX "CrmMeeting_updatedById_idx" ON "CrmMeeting"("updatedById");

-- CreateIndex
CREATE UNIQUE INDEX "CrmMeeting_id_siteId_key" ON "CrmMeeting"("id", "siteId");

-- CreateIndex
CREATE INDEX "CrmMeetingPerson_meetingId_siteId_idx" ON "CrmMeetingPerson"("meetingId", "siteId");

-- CreateIndex
CREATE INDEX "CrmMeetingPerson_personId_siteId_idx" ON "CrmMeetingPerson"("personId", "siteId");

-- CreateIndex
CREATE INDEX "CrmMeetingPerson_siteId_idx" ON "CrmMeetingPerson"("siteId");

-- AddForeignKey
ALTER TABLE "CrmMeeting" ADD CONSTRAINT "CrmMeeting_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmMeeting" ADD CONSTRAINT "CrmMeeting_companyId_siteId_fkey" FOREIGN KEY ("companyId", "siteId") REFERENCES "CrmCompany"("id", "siteId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmMeeting" ADD CONSTRAINT "CrmMeeting_ownerUserId_fkey" FOREIGN KEY ("ownerUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmMeeting" ADD CONSTRAINT "CrmMeeting_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmMeeting" ADD CONSTRAINT "CrmMeeting_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmMeeting" ADD CONSTRAINT "CrmMeeting_activityId_fkey" FOREIGN KEY ("activityId") REFERENCES "CrmActivity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmMeetingPerson" ADD CONSTRAINT "CrmMeetingPerson_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmMeetingPerson" ADD CONSTRAINT "CrmMeetingPerson_meetingId_siteId_fkey" FOREIGN KEY ("meetingId", "siteId") REFERENCES "CrmMeeting"("id", "siteId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmMeetingPerson" ADD CONSTRAINT "CrmMeetingPerson_personId_siteId_fkey" FOREIGN KEY ("personId", "siteId") REFERENCES "CrmPerson"("id", "siteId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- =============================================================================================
-- Part 2: checks (the same rules as the contract, crm-meetings.ts)
-- =============================================================================================
ALTER TABLE "CrmMeeting"
  ADD CONSTRAINT "CrmMeeting_title"
    CHECK ("title" = btrim("title") AND "title" <> ''),
  ADD CONSTRAINT "CrmMeeting_texts"
    CHECK (("description" IS NULL OR ("description" = btrim("description") AND "description" <> ''))
           AND ("location" IS NULL OR ("location" = btrim("location") AND "location" <> ''))
           AND ("notes" IS NULL OR ("notes" = btrim("notes") AND "notes" <> ''))
           AND ("cancelReason" IS NULL
                OR ("cancelReason" = btrim("cancelReason") AND "cancelReason" <> ''))),
  ADD CONSTRAINT "CrmMeeting_online_url"
    CHECK ("onlineUrl" IS NULL OR "onlineUrl" ~* '^https?://[^[:space:]/?#@]+[^[:space:]]*$'),
  ADD CONSTRAINT "CrmMeeting_times"
    CHECK ("startsAt" >= TIMESTAMPTZ '2000-01-01 00:00:00+00'
           AND "endsAt" > "startsAt"
           AND "endsAt" - "startsAt" <= interval '14 days'),
  ADD CONSTRAINT "CrmMeeting_reminder"
    CHECK ("reminderMinutes" IS NULL
           OR "reminderMinutes" IN (5, 10, 15, 30, 60, 120, 1440, 2880)),
  ADD CONSTRAINT "CrmMeeting_status"
    CHECK ((("status" = 'COMPLETED') = ("completedAt" IS NOT NULL AND "activityId" IS NOT NULL))
           AND (("status" = 'CANCELLED') = ("cancelledAt" IS NOT NULL))
           AND ("status" = 'COMPLETED' OR ("notes" IS NULL AND "activityId" IS NULL
                                           AND "completedAt" IS NULL))
           AND ("status" = 'CANCELLED' OR "cancelReason" IS NULL)),
  ADD CONSTRAINT "CrmMeeting_version" CHECK ("version" >= 0);

-- =============================================================================================
-- Part 3: guards (triggers)
-- =============================================================================================
-- Runs as the caller. For dp_app (the API) the session's user must hold crm:manage on the site
-- and becomes the creator / last editor. The database writes the version and the times, checks a
-- new responsible staff member, allows PLANNED → COMPLETED / CANCELLED only and keeps a final
-- meeting as it is. Other roles (dp_owner: migrations, fixtures) name the creator themselves.
CREATE FUNCTION crm_meeting_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  actor uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'crm: a meeting is never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user = 'dp_app' THEN
    actor := public.leads_rls_staff_user_id();
    IF actor IS NULL
       OR NOT (NEW."siteId" = ANY (COALESCE(public.crm_rls_staff_manage_site_ids(), '{}'::uuid[]))) THEN
      RAISE EXCEPTION 'crm: meetings are planned by staff with crm:manage on the site only'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'PLANNED' THEN
      RAISE EXCEPTION 'crm: a new meeting is PLANNED' USING ERRCODE = 'check_violation';
    END IF;
    IF actor IS NOT NULL THEN
      NEW."createdById" := actor;
    END IF;
    NEW."updatedById" := NEW."createdById";
    NEW."version" := 0;
    NEW."createdAt" := now();
    NEW."updatedAt" := NEW."createdAt";
    IF NOT public.crm_rls_owner_ok(NEW."ownerUserId", NEW."siteId") THEN
      RAISE EXCEPTION 'crm: the responsible staff member needs crm:manage on the meeting''s site'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."id" IS DISTINCT FROM OLD."id" OR NEW."siteId" IS DISTINCT FROM OLD."siteId"
     OR NEW."createdById" IS DISTINCT FROM OLD."createdById"
     OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION 'crm: a meeting keeps its id, site and creator'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD."status" <> 'PLANNED' THEN
    RAISE EXCEPTION 'crm: a % meeting is final', OLD."status"
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW."status" = 'COMPLETED' THEN
    -- The logged MEETING entry of the same site, written in the same transaction.
    IF NOT EXISTS (SELECT 1 FROM "CrmActivity" a
                   WHERE a."id" = NEW."activityId" AND a."siteId" = NEW."siteId"
                     AND a."kind"::text = 'CONTACT' AND a."contactChannel"::text = 'MEETING') THEN
      RAISE EXCEPTION 'crm: a completed meeting names its logged meeting entry of the same site'
        USING ERRCODE = 'check_violation';
    END IF;
    NEW."completedAt" := now();
  ELSIF NEW."status" = 'CANCELLED' THEN
    NEW."cancelledAt" := now();
  END IF;
  IF actor IS NOT NULL THEN
    NEW."updatedById" := actor;
  END IF;
  NEW."version" := OLD."version" + 1;
  NEW."updatedAt" := GREATEST(now(), OLD."createdAt");
  IF NEW."ownerUserId" IS DISTINCT FROM OLD."ownerUserId"
     AND NOT public.crm_rls_owner_ok(NEW."ownerUserId", NEW."siteId") THEN
    RAISE EXCEPTION 'crm: the responsible staff member needs crm:manage on the meeting''s site'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER "CrmMeeting_guard" BEFORE INSERT OR UPDATE OR DELETE ON "CrmMeeting"
  FOR EACH ROW EXECUTE FUNCTION crm_meeting_guard();

-- The people of a meeting: added or removed (never changed) while it is PLANNED, by staff with
-- crm:manage on the site; the composite keys keep the meeting and the person on one site.
CREATE FUNCTION crm_meeting_person_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  row_site uuid;
  row_meeting uuid;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'crm: a meeting''s person is added or removed, never changed'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'DELETE' THEN
    row_site := OLD."siteId";
    row_meeting := OLD."meetingId";
  ELSE
    row_site := NEW."siteId";
    row_meeting := NEW."meetingId";
  END IF;
  IF current_user = 'dp_app'
     AND (public.leads_rls_staff_user_id() IS NULL
          OR NOT (row_site = ANY (COALESCE(public.crm_rls_staff_manage_site_ids(), '{}'::uuid[])))) THEN
    RAISE EXCEPTION 'crm: meetings are planned by staff with crm:manage on the site only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "CrmMeeting" m
                 WHERE m."id" = row_meeting AND m."siteId" = row_site
                   AND m."status" = 'PLANNED') THEN
    RAISE EXCEPTION 'crm: the people of a completed or cancelled meeting no longer change'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  NEW."createdAt" := now();
  RETURN NEW;
END
$fn$;
CREATE TRIGGER "CrmMeetingPerson_guard" BEFORE INSERT OR UPDATE OR DELETE ON "CrmMeetingPerson"
  FOR EACH ROW EXECUTE FUNCTION crm_meeting_person_guard();

-- =============================================================================================
-- Part 4: privileges and policies
-- =============================================================================================
-- dp_app got SELECT, INSERT, UPDATE and DELETE through the default privileges (ADR-012A): a
-- meeting is never deleted; a meeting's person is never updated (removed and added instead).
REVOKE DELETE ON TABLE "CrmMeeting" FROM dp_app;
REVOKE UPDATE ON TABLE "CrmMeetingPerson" FROM dp_app;

-- Deny by default; staff read where they hold crm:read, write where they hold crm:manage.
ALTER TABLE "CrmMeeting" ENABLE ROW LEVEL SECURITY;
CREATE POLICY crm_meeting_staff_read ON "CrmMeeting" FOR SELECT TO dp_app
  USING ("siteId" = ANY (COALESCE((SELECT crm_rls_staff_read_site_ids()), '{}'::uuid[])));
CREATE POLICY crm_meeting_staff_insert ON "CrmMeeting" FOR INSERT TO dp_app
  WITH CHECK ("siteId" = ANY (COALESCE((SELECT crm_rls_staff_manage_site_ids()), '{}'::uuid[])));
CREATE POLICY crm_meeting_staff_update ON "CrmMeeting" FOR UPDATE TO dp_app
  USING ("siteId" = ANY (COALESCE((SELECT crm_rls_staff_manage_site_ids()), '{}'::uuid[])))
  WITH CHECK ("siteId" = ANY (COALESCE((SELECT crm_rls_staff_manage_site_ids()), '{}'::uuid[])));

ALTER TABLE "CrmMeetingPerson" ENABLE ROW LEVEL SECURITY;
CREATE POLICY crm_meeting_person_staff_read ON "CrmMeetingPerson" FOR SELECT TO dp_app
  USING ("siteId" = ANY (COALESCE((SELECT crm_rls_staff_read_site_ids()), '{}'::uuid[])));
CREATE POLICY crm_meeting_person_staff_insert ON "CrmMeetingPerson" FOR INSERT TO dp_app
  WITH CHECK ("siteId" = ANY (COALESCE((SELECT crm_rls_staff_manage_site_ids()), '{}'::uuid[])));
CREATE POLICY crm_meeting_person_staff_delete ON "CrmMeetingPerson" FOR DELETE TO dp_app
  USING ("siteId" = ANY (COALESCE((SELECT crm_rls_staff_manage_site_ids()), '{}'::uuid[])));
