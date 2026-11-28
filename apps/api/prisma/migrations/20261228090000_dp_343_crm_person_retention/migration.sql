-- DP-343 (ADR-032 D13, owner decision 2026-11-28): the lead retention and the erasure on request
-- (DP-096) also clear the own contact details of a CRM person (CRM-5).
--
-- Why a migration: the existing anonymisation runs as the least-privilege role dp_lead_retention
-- (retention.ts, one code path), and that role has no right on the CRM tables. This migration
-- gives it exactly what clearing a person needs and nothing else:
--
--   * read "CrmPerson" and "CrmPersonLead" (to find a person by its own e-mail address and to see
--     whether all of a person's leads are anonymised);
--   * clear the six own-detail columns of "CrmPerson" (first name, last name, e-mail, phone, job
--     title, description) — to NULL only, enforced by the guard; id, site, company, account
--     owner, creator and every link stay as they are, so references and history stay valid;
--   * no INSERT, no DELETE, nothing on "CrmActivity" or "CrmCompany".
--
-- No column, table, check or index changes; the existing rows are not touched. The CRM-5 guard and
-- history functions of "CrmPerson" are replaced by versions with one retention branch each (the
-- dp_app behaviour is unchanged). Reversible by code rollback only (ADR-010).
-- Tested in test/integration/leads.int.test.ts (DP-343) and db-roles.int.test.ts.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dp_lead_retention') THEN
    RAISE EXCEPTION 'DP-343: database role dp_lead_retention missing; run infra/docker/stack.sh db-roles <dev|prod> --yes first (dp-roles.sql)';
  END IF;
END $$;

-- =============================================================================================
-- Part 1: guard and history (triggers keep their names; the functions are replaced)
-- =============================================================================================

-- People: as CRM-5, plus retention, which may only clear the person's own details.
CREATE OR REPLACE FUNCTION crm_person_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  actor uuid;
  own_cols text[] := ARRAY['firstName', 'lastName', 'email', 'phone', 'title', 'description',
                           'version', 'updatedAt'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'crm: a person is never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user = 'dp_lead_retention' THEN
    IF TG_OP <> 'UPDATE'
       OR (to_jsonb(NEW) - own_cols) IS DISTINCT FROM (to_jsonb(OLD) - own_cols) THEN
      RAISE EXCEPTION 'crm: retention may only clear a person''s own details'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW."firstName" IS NOT NULL OR NEW."lastName" IS NOT NULL OR NEW."email" IS NOT NULL
       OR NEW."phone" IS NOT NULL OR NEW."title" IS NOT NULL OR NEW."description" IS NOT NULL THEN
      RAISE EXCEPTION 'crm: retention clears a person''s own details, it never writes them'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    NEW."version" := OLD."version" + 1;
    NEW."updatedAt" := GREATEST(now(), OLD."createdAt");
    RETURN NEW;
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

-- History: as CRM-5. Clearing a person's own details (retention) changes neither its company nor
-- its owner, so it writes no history (and needs no staff context: returns first).
CREATE OR REPLACE FUNCTION crm_person_log() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  actor uuid;
  before uuid := CASE WHEN TG_OP = 'UPDATE' THEN OLD."companyId" END;
BEGIN
  IF current_user = 'dp_lead_retention' THEN
    RETURN NULL;
  END IF;
  actor := COALESCE(public.leads_rls_staff_user_id(), NEW."updatedById");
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

-- =============================================================================================
-- Part 2: privileges and policies for dp_lead_retention (DP-096 / DP-103 pattern)
-- =============================================================================================
GRANT SELECT ON TABLE "CrmPerson", "CrmPersonLead" TO dp_lead_retention;
GRANT UPDATE ("firstName", "lastName", "email", "phone", "title", "description")
  ON TABLE "CrmPerson" TO dp_lead_retention;

CREATE POLICY crm_person_retention_read ON "CrmPerson" FOR SELECT TO dp_lead_retention
  USING (true);
CREATE POLICY crm_person_retention_update ON "CrmPerson" FOR UPDATE TO dp_lead_retention
  USING (true) WITH CHECK (true);
CREATE POLICY crm_person_lead_retention_read ON "CrmPersonLead" FOR SELECT TO dp_lead_retention
  USING (true);
