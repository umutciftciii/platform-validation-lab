-- CRM-5 (ADR-032 D13): people entered by staff, without a company or a web request.
--
-- Until now a person held no personal data: name and e-mail came from their leads (D6). Staff
-- now create a person by hand (from a phone call, a business card, a meeting) and keep a
-- person's contact details up to date. The smallest change that does this: "CrmPerson" gets the
-- person's own contact details and an account owner, all optional, so every existing person is
-- valid as it is and keeps showing what its leads say. The lead rows never change: a person's
-- own details are shown in front of what the leads say, the leads keep theirs.
--
--   * first name, last name, e-mail (lower case), phone, job title, description;
--   * the person's account owner: a staff user with crm:manage on the site (as for companies,
--     checked by the guard through crm_rls_owner_ok);
--   * the history gets "person created" (a person entered by hand) and "account owner changed".
--
-- Additive: new nullable columns, checks that hold for every existing row (all new columns are
-- NULL), two indexes for the duplicate suggestions, and the CRM-2 guard and history functions of
-- "CrmPerson" replaced by versions that also check and record the owner. Row-level security,
-- privileges and policies are unchanged.

-- =============================================================================================
-- Part 1: columns
-- =============================================================================================
ALTER TABLE "CrmPerson"
  ADD COLUMN "firstName" VARCHAR(100),
  ADD COLUMN "lastName" VARCHAR(100),
  ADD COLUMN "email" VARCHAR(254),
  ADD COLUMN "phone" VARCHAR(40),
  ADD COLUMN "title" VARCHAR(120),
  ADD COLUMN "description" VARCHAR(2000),
  ADD COLUMN "ownerUserId" UUID;

ALTER TABLE "CrmPerson"
  ADD CONSTRAINT "CrmPerson_ownerUserId_fkey" FOREIGN KEY ("ownerUserId") REFERENCES "User"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "CrmPerson_siteId_email_idx" ON "CrmPerson"("siteId", "email");
CREATE INDEX "CrmPerson_siteId_phone_idx" ON "CrmPerson"("siteId", "phone");
CREATE INDEX "CrmPerson_ownerUserId_idx" ON "CrmPerson"("ownerUserId");

-- =============================================================================================
-- Part 2: consistency (CHECK) — the same rules as the API (and as the company's phone/e-mail)
-- =============================================================================================
ALTER TABLE "CrmPerson"
  ADD CONSTRAINT "CrmPerson_text"
    CHECK (("firstName" IS NULL OR ("firstName" = btrim("firstName") AND "firstName" <> ''))
           AND ("lastName" IS NULL OR ("lastName" = btrim("lastName") AND "lastName" <> ''))
           AND ("title" IS NULL OR ("title" = btrim("title") AND "title" <> ''))
           AND ("description" IS NULL
                OR ("description" = btrim("description") AND "description" <> ''))),
  ADD CONSTRAINT "CrmPerson_email"
    CHECK ("email" IS NULL OR ("email" = lower("email") AND "email" ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$')),
  ADD CONSTRAINT "CrmPerson_phone"
    CHECK ("phone" IS NULL OR "phone" ~ '^[+0-9(][0-9 ()./-]{2,39}$');

ALTER TABLE "CrmActivity"
  ADD CONSTRAINT "CrmActivity_person_created"
    CHECK ("kind"::text <> 'PERSON_CREATED' OR "personId" IS NOT NULL),
  ADD CONSTRAINT "CrmActivity_person_owner_change"
    CHECK ("kind"::text <> 'PERSON_OWNER_CHANGED'
           OR ("personId" IS NOT NULL AND "fromOwnerUserId" IS DISTINCT FROM "toOwnerUserId"));

-- =============================================================================================
-- Part 3: guard and history (triggers keep their names; the functions are replaced)
-- =============================================================================================

-- People: as CRM-2, plus the account owner (crm:manage on the person's site when set or changed).
CREATE OR REPLACE FUNCTION crm_person_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  actor uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'crm: a person is never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user = 'dp_app' THEN
    actor := public.leads_rls_staff_user_id();
    IF actor IS NULL
       OR NOT (NEW."siteId" = ANY (COALESCE(public.crm_rls_staff_manage_site_ids(), '{}'::uuid[]))) THEN
      RAISE EXCEPTION 'crm: people are changed by staff with crm:manage on the site only'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF actor IS NOT NULL THEN
      NEW."createdById" := actor;
    END IF;
    NEW."updatedById" := NEW."createdById";
    NEW."version" := 0;
    NEW."createdAt" := now();
    NEW."updatedAt" := NEW."createdAt";
    IF NEW."ownerUserId" IS NOT NULL
       AND NOT public.crm_rls_owner_ok(NEW."ownerUserId", NEW."siteId") THEN
      RAISE EXCEPTION 'crm: the account owner needs crm:manage on the person''s site'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSE
    IF NEW."id" IS DISTINCT FROM OLD."id" OR NEW."siteId" IS DISTINCT FROM OLD."siteId"
       OR NEW."createdById" IS DISTINCT FROM OLD."createdById"
       OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
      RAISE EXCEPTION 'crm: a person keeps its id, site and creator'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF actor IS NOT NULL THEN
      NEW."updatedById" := actor;
    END IF;
    NEW."version" := OLD."version" + 1;
    NEW."updatedAt" := GREATEST(now(), OLD."createdAt");
    IF NEW."ownerUserId" IS NOT NULL AND NEW."ownerUserId" IS DISTINCT FROM OLD."ownerUserId"
       AND NOT public.crm_rls_owner_ok(NEW."ownerUserId", NEW."siteId") THEN
      RAISE EXCEPTION 'crm: the account owner needs crm:manage on the person''s site'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;

-- History: a person entered by hand (created with a name), a change of company (as CRM-2) and a
-- change of the person's account owner. A person created for a lead (CRM-2) has no name of its
-- own and still writes only its company change, so the CRM-4 timeline merges as before.
CREATE OR REPLACE FUNCTION crm_person_log() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  actor uuid := COALESCE(public.leads_rls_staff_user_id(), NEW."updatedById");
  before uuid := CASE WHEN TG_OP = 'UPDATE' THEN OLD."companyId" END;
BEGIN
  IF TG_OP = 'INSERT' AND (NEW."firstName" IS NOT NULL OR NEW."lastName" IS NOT NULL) THEN
    INSERT INTO "CrmActivity" ("siteId", "kind", "personId", "actorUserId", "toOwnerUserId")
    VALUES (NEW."siteId", 'PERSON_CREATED', NEW."id", actor, NEW."ownerUserId");
  END IF;
  IF NEW."companyId" IS DISTINCT FROM before THEN
    INSERT INTO "CrmActivity" ("siteId", "kind", "personId", "actorUserId", "fromCompanyId",
                               "toCompanyId")
    VALUES (NEW."siteId", 'PERSON_COMPANY_CHANGED', NEW."id", actor, before, NEW."companyId");
  END IF;
  IF TG_OP = 'UPDATE' AND NEW."ownerUserId" IS DISTINCT FROM OLD."ownerUserId" THEN
    INSERT INTO "CrmActivity" ("siteId", "kind", "personId", "actorUserId", "fromOwnerUserId",
                               "toOwnerUserId")
    VALUES (NEW."siteId", 'PERSON_OWNER_CHANGED', NEW."id", actor, OLD."ownerUserId",
            NEW."ownerUserId");
  END IF;
  RETURN NULL;
END
$fn$;
