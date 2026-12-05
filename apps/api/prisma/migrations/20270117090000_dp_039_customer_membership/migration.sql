-- DP-039 / DP-040 (ADR-037): customer membership of a public site and member document access.
--
-- Runs as dp_owner (ADR-012A). Additive: one enum, two tables with their functions, trigger
-- guards, privileges and row-level security; the only existing object changed is the CmsPage
-- path CHECK, which reserves `account` (Part 6). No existing column, row, function or policy
-- changes.
--
-- A customer is a "User" of kind CUSTOMER (F1-001; the kind is immutable, so a registration can
-- never become a staff account). Its relation to a site is a "CustomerMembership" row, kept apart
-- from the staff "Membership" table and its role assignments: member access is derived from this
-- row alone (status ACTIVE) and from the documents staff opened to it ("MemberDocumentAccess").
--
-- What the database enforces from here on (the API checks the same first):
--   - three contexts open rows for dp_app, each transaction-local (set_config(..., true) + the
--     transaction's time stamp, the DP-103 pattern):
--       staff   the raw admin session token (DP-103 setter leads_rls_set_staff_context): sites
--               where the session's user holds membership:read (read) or membership:manage
--               (status decisions, document access); the system owner everywhere (God Mode);
--       member  the raw site session token (members_rls_set_member_context): the session's own
--               membership on the session's own site, and the access rows of that membership;
--       public  the site of the proxy key plus a normalised e-mail (members_rls_set_public_context):
--               the membership of that customer on that site (registration, verification,
--               password reset); never an access row;
--     without a context dp_app sees and writes no row (fail closed);
--   - the status machine: PENDING_VERIFICATION -> PENDING_APPROVAL (public/member context, only
--     once the user's e-mail is verified) -> ACTIVE <-> SUSPENDED (staff); PENDING_APPROVAL ->
--     SUSPENDED (staff refusal). Decision columns (who, when, activation, suspension) are written
--     by the trigger; staff never change the member's profile, members never change a status
--     decision or the document access;
--   - a membership belongs to a CUSTOMER user; id, user, site and creation time never change;
--     nothing is deleted (dp_app has no DELETE, the triggers refuse it for every role);
--   - a document is opened only while it is an ACTIVE MEMBERS_ONLY document; an access row is
--     revoked once and otherwise never changes; grantor and revoker are the session's user.
-- Tested in test/integration/members.int.test.ts and db-roles.int.test.ts.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dp_app') THEN
    RAISE EXCEPTION 'DP-039: database roles missing; run infra/docker/stack.sh db-roles <dev|prod> --yes first (dp-roles.sql)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'leads_rls_staff_user_id')
     OR NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'leads_rls_set_staff_context') THEN
    RAISE EXCEPTION 'DP-039: migrations 20261123090000_dp_103 and 20261124090000_dp_041 must be applied first';
  END IF;
END $$;

-- =============================================================================================
-- Part 1: enum and tables (follows `prisma migrate diff`)
-- =============================================================================================
-- CreateEnum
CREATE TYPE "CustomerMembershipStatus" AS ENUM ('PENDING_VERIFICATION', 'PENDING_APPROVAL', 'ACTIVE', 'SUSPENDED');

-- CreateTable
CREATE TABLE "CustomerMembership" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "siteId" UUID NOT NULL,
    "status" "CustomerMembershipStatus" NOT NULL DEFAULT 'PENDING_VERIFICATION',
    "company" VARCHAR(200),
    "jobTitle" VARCHAR(120),
    "phone" VARCHAR(40),
    "country" CHAR(2),
    "locale" VARCHAR(35) NOT NULL DEFAULT 'en',
    "allMemberDocuments" BOOLEAN NOT NULL DEFAULT false,
    "statusReason" VARCHAR(500),
    "verifiedAt" TIMESTAMPTZ(3),
    "activatedAt" TIMESTAMPTZ(3),
    "suspendedAt" TIMESTAMPTZ(3),
    "decidedById" UUID,
    "decidedAt" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CustomerMembership_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MemberDocumentAccess" (
    "id" UUID NOT NULL,
    "siteId" UUID NOT NULL,
    "membershipId" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "grantedById" UUID NOT NULL,
    "grantedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMPTZ(3),
    "revokedById" UUID,

    CONSTRAINT "MemberDocumentAccess_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CustomerMembership_siteId_status_createdAt_idx" ON "CustomerMembership"("siteId", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CustomerMembership_userId_siteId_key" ON "CustomerMembership"("userId", "siteId");

-- CreateIndex
CREATE UNIQUE INDEX "CustomerMembership_id_siteId_key" ON "CustomerMembership"("id", "siteId");

-- CreateIndex
CREATE INDEX "MemberDocumentAccess_siteId_documentId_idx" ON "MemberDocumentAccess"("siteId", "documentId");

-- CreateIndex
CREATE INDEX "MemberDocumentAccess_documentId_idx" ON "MemberDocumentAccess"("documentId");

-- CreateIndex
CREATE UNIQUE INDEX "MemberDocumentAccess_live_key" ON "MemberDocumentAccess"("membershipId", "documentId") WHERE ("revokedAt" IS NULL);

-- AddForeignKey
ALTER TABLE "CustomerMembership" ADD CONSTRAINT "CustomerMembership_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerMembership" ADD CONSTRAINT "CustomerMembership_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerMembership" ADD CONSTRAINT "CustomerMembership_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MemberDocumentAccess" ADD CONSTRAINT "MemberDocumentAccess_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MemberDocumentAccess" ADD CONSTRAINT "MemberDocumentAccess_membershipId_siteId_fkey" FOREIGN KEY ("membershipId", "siteId") REFERENCES "CustomerMembership"("id", "siteId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MemberDocumentAccess" ADD CONSTRAINT "MemberDocumentAccess_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "ProductDocument"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MemberDocumentAccess" ADD CONSTRAINT "MemberDocumentAccess_grantedById_fkey" FOREIGN KEY ("grantedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MemberDocumentAccess" ADD CONSTRAINT "MemberDocumentAccess_revokedById_fkey" FOREIGN KEY ("revokedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- =============================================================================================
-- Part 2: consistency (CHECK)
-- =============================================================================================
ALTER TABLE "CustomerMembership"
  ADD CONSTRAINT "CustomerMembership_profile_check" CHECK (
    ("company" IS NULL OR (btrim("company") = "company" AND "company" <> ''))
    AND ("jobTitle" IS NULL OR (btrim("jobTitle") = "jobTitle" AND "jobTitle" <> ''))
    AND ("phone" IS NULL OR "phone" ~ '^\+?[0-9][0-9 ().-]{3,38}$')
    AND ("country" IS NULL OR "country" ~ '^[A-Z]{2}$')
    AND "locale" IN ('en', 'nl')
    AND ("statusReason" IS NULL OR (btrim("statusReason") = "statusReason" AND "statusReason" <> ''))
  ),
  -- The status and its time stamps agree.
  ADD CONSTRAINT "CustomerMembership_status_check" CHECK (
    (("status" = 'PENDING_VERIFICATION') = ("verifiedAt" IS NULL))
    AND ("status" <> 'ACTIVE' OR ("activatedAt" IS NOT NULL AND "suspendedAt" IS NULL))
    AND ("status" <> 'SUSPENDED' OR "suspendedAt" IS NOT NULL)
    AND ("status" IN ('ACTIVE', 'SUSPENDED') OR ("activatedAt" IS NULL AND "suspendedAt" IS NULL))
    AND (("decidedById" IS NULL) = ("decidedAt" IS NULL))
    AND "version" >= 0
  );

ALTER TABLE "MemberDocumentAccess"
  ADD CONSTRAINT "MemberDocumentAccess_revocation_check" CHECK (
    ("revokedAt" IS NULL) = ("revokedById" IS NULL)
    AND ("revokedAt" IS NULL OR "revokedAt" >= "grantedAt")
  );

-- =============================================================================================
-- Part 3: the request contexts
-- =============================================================================================

-- Whether the member/public context was set in THIS transaction.
CREATE FUNCTION members_rls_context_live() RETURNS boolean LANGUAGE sql STABLE
SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT COALESCE(current_setting('dp.member_ctx_at', true), '') = now()::text
$fn$;

-- Member: the raw site session token from the member cookie (never the stored hash: dp_app can
-- read "Session"."tokenHash"). Clears the staff and public parts, so one transaction holds one
-- kind of context. No SET clause on the setters (it would scope the GUC changes to the call).
CREATE FUNCTION members_rls_set_member_context(session_token text) RETURNS void
LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM pg_catalog.set_config('dp.lead_staff_session', '', true);
  PERFORM pg_catalog.set_config('dp.member_session', COALESCE(session_token, ''), true);
  PERFORM pg_catalog.set_config('dp.member_public_site', '', true);
  PERFORM pg_catalog.set_config('dp.member_public_email', '', true);
  PERFORM pg_catalog.set_config('dp.member_ctx_at', pg_catalog.now()::text, true);
END
$fn$;

-- Public: the site of the proxy key and the normalised e-mail of the form or of a token's user.
CREATE FUNCTION members_rls_set_public_context(site_id uuid, email text) RETURNS void
LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM pg_catalog.set_config('dp.lead_staff_session', '', true);
  PERFORM pg_catalog.set_config('dp.member_session', '', true);
  PERFORM pg_catalog.set_config('dp.member_public_site', COALESCE(site_id::text, ''), true);
  PERFORM pg_catalog.set_config('dp.member_public_email', COALESCE(email, ''), true);
  PERFORM pg_catalog.set_config('dp.member_ctx_at', pg_catalog.now()::text, true);
END
$fn$;

-- No member or public answer inside a staff context (defence in depth: the staff setter of
-- DP-103 does not know the member parts).
CREATE FUNCTION members_rls_no_staff_context() RETURNS boolean LANGUAGE sql STABLE
SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT COALESCE(current_setting('dp.lead_staff_session', true), '') = ''
$fn$;

-- The live member session of the context: its user and site, or nothing. Session and User have
-- no row-level security (ADR-013 D16); SECURITY INVOKER.
CREATE FUNCTION members_rls_member_session() RETURNS TABLE (user_id uuid, site_id uuid)
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  token text := current_setting('dp.member_session', true);
BEGIN
  IF NOT public.members_rls_context_live() OR NOT public.members_rls_no_staff_context()
     OR token IS NULL OR token !~ '^[A-Za-z0-9_-]{43}$' THEN
    RETURN;
  END IF;
  RETURN QUERY
  SELECT s."userId", s."siteId"
  FROM "Session" s JOIN "User" u ON u."id" = s."userId"
  WHERE s."tokenHash" = encode(sha256(convert_to(token, 'UTF8')), 'hex')
    AND s."kind" = 'CUSTOMER' AND s."app" IN ('WEB_BV', 'WEB_CORPORATE')
    AND s."siteId" IS NOT NULL AND s."revokedAt" IS NULL
    AND s."idleExpiresAt" > now() AND s."absoluteExpiresAt" > now()
    AND s."securityVersion" = u."securityVersion"
    AND u."status" = 'ACTIVE' AND u."kind" = 'CUSTOMER';
END
$fn$;

CREATE FUNCTION members_rls_member_user_id() RETURNS uuid LANGUAGE sql STABLE
SET search_path = pg_catalog, public, pg_temp AS $fn$
  SELECT user_id FROM public.members_rls_member_session() LIMIT 1
$fn$;

CREATE FUNCTION members_rls_member_site_id() RETURNS uuid LANGUAGE sql STABLE
SET search_path = pg_catalog, public, pg_temp AS $fn$
  SELECT site_id FROM public.members_rls_member_session() LIMIT 1
$fn$;

CREATE FUNCTION members_rls_public_site_id() RETURNS uuid LANGUAGE plpgsql STABLE
SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
  v text := current_setting('dp.member_public_site', true);
BEGIN
  IF NOT public.members_rls_context_live() OR NOT public.members_rls_no_staff_context()
     OR v IS NULL OR v !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN NULL;
  END IF;
  RETURN v::uuid;
END
$fn$;

-- The CUSTOMER user of the context's e-mail (any status: registration and verification work on
-- PENDING users), or NULL.
CREATE FUNCTION members_rls_public_user_id() RETURNS uuid LANGUAGE plpgsql STABLE
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  v text := current_setting('dp.member_public_email', true);
  uid uuid;
BEGIN
  IF public.members_rls_public_site_id() IS NULL
     OR v IS NULL OR length(v) NOT BETWEEN 3 AND 320 OR position('@' IN v) = 0 THEN
    RETURN NULL;
  END IF;
  SELECT u."id" INTO uid FROM "User" u WHERE u."emailNormalized" = v AND u."kind" = 'CUSTOMER';
  RETURN uid;
END
$fn$;

-- The sites where an ACTIVE staff user holds membership:read or membership:manage (decide() for
-- a core permission): the system owner everywhere (God Mode, ADR-018, explicit branch); otherwise
-- an active platform role, or a site role with an ACTIVE staff membership there. SECURITY DEFINER
-- (owner dp_owner): it reads the IAM tables whatever role evaluates the policy; it touches no
-- customer table and returns only site ids. Internal (no EXECUTE for dp_app).
-- The step-up of the sensitive membership:manage is a property of the session, checked by the API
-- (decide); the database holds the permission itself.
CREATE FUNCTION members_rls_user_sites(uid uuid, permission text) RETURNS uuid[]
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
BEGIN
  IF uid IS NULL OR permission IS NULL
     OR permission NOT IN ('membership:read', 'membership:manage') THEN
    RETURN '{}'::uuid[];
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "User" u
                 WHERE u."id" = uid AND u."status" = 'ACTIVE' AND u."kind" = 'STAFF') THEN
    RETURN '{}'::uuid[];
  END IF;
  IF EXISTS (SELECT 1 FROM "SystemOwner" o WHERE o."userId" = uid) THEN
    RETURN ARRAY(SELECT st."id" FROM "Site" st ORDER BY st."id");
  END IF;
  RETURN ARRAY(
    SELECT st."id" FROM "Site" st
    WHERE EXISTS (
      SELECT 1
      FROM "RoleAssignment" ra
      JOIN "Role" r ON r."id" = ra."roleId"
      JOIN "RolePermission" rp ON rp."roleId" = r."id"
      JOIN "Permission" p ON p."id" = rp."permissionId"
      WHERE ra."userId" = uid
        AND ra."revokedAt" IS NULL
        AND (ra."expiresAt" IS NULL OR ra."expiresAt" > now())
        AND p."key" = permission AND p."audience" = 'STAFF'
        AND r."audience" = 'STAFF' AND r."scopeType" = ra."scopeType" AND r."key" <> 'system_owner'
        AND ((ra."scopeType" = 'PLATFORM' AND ra."siteId" IS NULL)
             OR (ra."scopeType" = 'SITE' AND ra."siteId" = st."id"
                 AND EXISTS (SELECT 1 FROM "Membership" m
                             WHERE m."userId" = uid AND m."siteId" = st."id"
                               AND m."status" = 'ACTIVE'))))
    ORDER BY st."id");
END
$fn$;

-- The sites where the staff session's user reads customer memberships (membership:read).
CREATE FUNCTION members_rls_staff_read_site_ids() RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
  SELECT public.members_rls_user_sites(public.leads_rls_staff_user_id(), 'membership:read')
$fn$;

-- The sites where the staff session's user decides memberships and document access.
CREATE FUNCTION members_rls_staff_manage_site_ids() RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
  SELECT public.members_rls_user_sites(public.leads_rls_staff_user_id(), 'membership:manage')
$fn$;

REVOKE ALL ON FUNCTION members_rls_context_live(), members_rls_set_member_context(text),
  members_rls_set_public_context(uuid, text), members_rls_no_staff_context(),
  members_rls_member_session(), members_rls_member_user_id(), members_rls_member_site_id(),
  members_rls_public_site_id(), members_rls_public_user_id(), members_rls_user_sites(uuid, text),
  members_rls_staff_read_site_ids(), members_rls_staff_manage_site_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION members_rls_context_live(), members_rls_set_member_context(text),
  members_rls_set_public_context(uuid, text), members_rls_no_staff_context(),
  members_rls_member_session(), members_rls_member_user_id(), members_rls_member_site_id(),
  members_rls_public_site_id(), members_rls_public_user_id(),
  members_rls_staff_read_site_ids(), members_rls_staff_manage_site_ids() TO dp_app;

-- =============================================================================================
-- Part 4: guards (triggers)
-- =============================================================================================
-- Runs as the caller. For dp_app the context decides which columns may change: staff decide the
-- status and document access, the member (or the public verification) keeps the profile and
-- confirms the e-mail. Other roles (dp_owner: migrations, fixtures) skip the context rules but
-- keep the status machine, the immutable columns and the bookkeeping.
CREATE FUNCTION customer_membership_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  actor uuid;
  app boolean := current_user = 'dp_app';
  stamp timestamptz := now();
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'members: a customer membership is never deleted'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF app THEN
    actor := public.leads_rls_staff_user_id();
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM "User" u WHERE u."id" = NEW."userId" AND u."kind" = 'CUSTOMER') THEN
      RAISE EXCEPTION 'members: a customer membership belongs to a customer account'
        USING ERRCODE = 'check_violation';
    END IF;
    IF app AND (actor IS NOT NULL OR NEW."status" <> 'PENDING_VERIFICATION'
                OR NEW."allMemberDocuments" OR NEW."statusReason" IS NOT NULL
                OR NEW."decidedById" IS NOT NULL OR NEW."verifiedAt" IS NOT NULL
                OR NEW."activatedAt" IS NOT NULL OR NEW."suspendedAt" IS NOT NULL) THEN
      RAISE EXCEPTION 'members: a membership starts as a pending registration'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    NEW."version" := 0;
    NEW."createdAt" := stamp;
    NEW."updatedAt" := stamp;
    IF app THEN
      NEW."decidedById" := NULL;
      NEW."decidedAt" := NULL;
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE
  IF NEW."id" IS DISTINCT FROM OLD."id" OR NEW."userId" IS DISTINCT FROM OLD."userId"
     OR NEW."siteId" IS DISTINCT FROM OLD."siteId" OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION 'members: a membership keeps its id, account, site and creation time'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF NEW."status" IS DISTINCT FROM OLD."status" AND NOT (
       (OLD."status" = 'PENDING_VERIFICATION' AND NEW."status" = 'PENDING_APPROVAL')
    OR (OLD."status" = 'PENDING_APPROVAL' AND NEW."status" IN ('ACTIVE', 'SUSPENDED'))
    OR (OLD."status" = 'ACTIVE' AND NEW."status" = 'SUSPENDED')
    OR (OLD."status" = 'SUSPENDED' AND NEW."status" = 'ACTIVE')) THEN
    RAISE EXCEPTION 'members: status % cannot become %', OLD."status", NEW."status"
      USING ERRCODE = 'check_violation';
  END IF;

  IF app AND actor IS NOT NULL THEN
    -- Staff: status decisions and document access only; never the member's profile.
    IF NEW."company" IS DISTINCT FROM OLD."company" OR NEW."jobTitle" IS DISTINCT FROM OLD."jobTitle"
       OR NEW."phone" IS DISTINCT FROM OLD."phone" OR NEW."country" IS DISTINCT FROM OLD."country"
       OR NEW."locale" IS DISTINCT FROM OLD."locale" OR NEW."verifiedAt" IS DISTINCT FROM OLD."verifiedAt"
       OR (OLD."status" = 'PENDING_VERIFICATION' AND NEW."status" <> OLD."status") THEN
      RAISE EXCEPTION 'members: staff decide the status, the member keeps the profile'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSIF app THEN
    -- Member or public context: the profile, and the confirmation of a verified e-mail.
    IF NEW."allMemberDocuments" IS DISTINCT FROM OLD."allMemberDocuments"
       OR NEW."statusReason" IS DISTINCT FROM OLD."statusReason"
       OR NEW."activatedAt" IS DISTINCT FROM OLD."activatedAt"
       OR NEW."suspendedAt" IS DISTINCT FROM OLD."suspendedAt"
       OR NEW."decidedById" IS DISTINCT FROM OLD."decidedById"
       OR NEW."decidedAt" IS DISTINCT FROM OLD."decidedAt"
       OR (NEW."status" IS DISTINCT FROM OLD."status" AND NEW."status" <> 'PENDING_APPROVAL') THEN
      RAISE EXCEPTION 'members: only staff decide a membership'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;

  IF NEW."status" IS DISTINCT FROM OLD."status" THEN
    IF NEW."status" = 'PENDING_APPROVAL' THEN
      IF NOT EXISTS (SELECT 1 FROM "User" u WHERE u."id" = NEW."userId"
                     AND u."emailVerifiedAt" IS NOT NULL AND u."status" = 'ACTIVE') THEN
        RAISE EXCEPTION 'members: the e-mail address is not verified'
          USING ERRCODE = 'check_violation';
      END IF;
      NEW."verifiedAt" := stamp;
    ELSE
      IF app THEN
        NEW."decidedById" := actor;
        NEW."decidedAt" := stamp;
      END IF;
      IF NEW."status" = 'ACTIVE' THEN
        NEW."activatedAt" := COALESCE(OLD."activatedAt", stamp);
        NEW."suspendedAt" := NULL;
      ELSE
        NEW."activatedAt" := OLD."activatedAt";
        NEW."suspendedAt" := stamp;
      END IF;
    END IF;
  ELSIF app AND actor IS NOT NULL AND (NEW."allMemberDocuments" IS DISTINCT FROM OLD."allMemberDocuments"
                                      OR NEW."statusReason" IS DISTINCT FROM OLD."statusReason") THEN
    NEW."decidedById" := actor;
    NEW."decidedAt" := stamp;
    NEW."activatedAt" := OLD."activatedAt";
    NEW."suspendedAt" := OLD."suspendedAt";
  ELSIF app THEN
    NEW."decidedById" := OLD."decidedById";
    NEW."decidedAt" := OLD."decidedAt";
    NEW."activatedAt" := OLD."activatedAt";
    NEW."suspendedAt" := OLD."suspendedAt";
  END IF;
  NEW."version" := OLD."version" + 1;
  NEW."updatedAt" := GREATEST(stamp, OLD."createdAt");
  RETURN NEW;
END
$fn$;
CREATE TRIGGER "CustomerMembership_guard" BEFORE INSERT OR UPDATE OR DELETE ON "CustomerMembership"
  FOR EACH ROW EXECUTE FUNCTION customer_membership_guard();

-- Document access: granted and revoked by staff with membership:manage (dp_app); the grantor and
-- revoker are the session's user. Only an ACTIVE MEMBERS_ONLY document can be opened.
CREATE FUNCTION member_document_access_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  actor uuid;
  app boolean := current_user = 'dp_app';
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'members: document access is revoked, never deleted'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF app THEN
    actor := public.leads_rls_staff_user_id();
    IF actor IS NULL THEN
      RAISE EXCEPTION 'members: document access is changed by staff only'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM "ProductDocument" d WHERE d."id" = NEW."documentId"
                   AND d."accessPolicy" = 'MEMBERS_ONLY' AND d."status" = 'ACTIVE') THEN
      RAISE EXCEPTION 'members: only an active members-only document can be opened to a member'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."revokedAt" IS NOT NULL OR NEW."revokedById" IS NOT NULL THEN
      RAISE EXCEPTION 'members: a new access row is live' USING ERRCODE = 'check_violation';
    END IF;
    IF app THEN
      NEW."grantedById" := actor;
    END IF;
    NEW."grantedAt" := now();
    RETURN NEW;
  END IF;
  IF NEW."id" IS DISTINCT FROM OLD."id" OR NEW."siteId" IS DISTINCT FROM OLD."siteId"
     OR NEW."membershipId" IS DISTINCT FROM OLD."membershipId"
     OR NEW."documentId" IS DISTINCT FROM OLD."documentId"
     OR NEW."grantedById" IS DISTINCT FROM OLD."grantedById"
     OR NEW."grantedAt" IS DISTINCT FROM OLD."grantedAt"
     OR OLD."revokedAt" IS NOT NULL OR NEW."revokedAt" IS NULL THEN
    RAISE EXCEPTION 'members: an access row is only revoked, once'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  NEW."revokedAt" := GREATEST(now(), OLD."grantedAt");
  IF app THEN
    NEW."revokedById" := actor;
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER "MemberDocumentAccess_guard" BEFORE INSERT OR UPDATE OR DELETE ON "MemberDocumentAccess"
  FOR EACH ROW EXECUTE FUNCTION member_document_access_guard();

-- =============================================================================================
-- Part 5: privileges and policies
-- =============================================================================================
-- dp_app got SELECT, INSERT, UPDATE and DELETE through the default privileges (ADR-012A); nothing
-- here is deleted.
REVOKE DELETE ON TABLE "CustomerMembership", "MemberDocumentAccess" FROM dp_app;

-- Deny by default. `(SELECT f())` makes each context function an InitPlan (once per statement).
ALTER TABLE "CustomerMembership" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "MemberDocumentAccess" ENABLE ROW LEVEL SECURITY;

-- CustomerMembership: staff -------------------------------------------------------------------
CREATE POLICY customer_membership_staff_read ON "CustomerMembership" FOR SELECT TO dp_app
  USING ("siteId" = ANY (COALESCE((SELECT members_rls_staff_read_site_ids()), '{}'::uuid[])));
CREATE POLICY customer_membership_staff_update ON "CustomerMembership" FOR UPDATE TO dp_app
  USING ("siteId" = ANY (COALESCE((SELECT members_rls_staff_manage_site_ids()), '{}'::uuid[])))
  WITH CHECK ("siteId" = ANY (COALESCE((SELECT members_rls_staff_manage_site_ids()), '{}'::uuid[])));

-- CustomerMembership: the member's own row on the session's site ------------------------------
CREATE POLICY customer_membership_member_read ON "CustomerMembership" FOR SELECT TO dp_app
  USING ("userId" = (SELECT members_rls_member_user_id())
         AND "siteId" = (SELECT members_rls_member_site_id()));
CREATE POLICY customer_membership_member_update ON "CustomerMembership" FOR UPDATE TO dp_app
  USING ("userId" = (SELECT members_rls_member_user_id())
         AND "siteId" = (SELECT members_rls_member_site_id()))
  WITH CHECK ("userId" = (SELECT members_rls_member_user_id())
              AND "siteId" = (SELECT members_rls_member_site_id()));

-- CustomerMembership: registration, verification, password reset (site + e-mail) --------------
CREATE POLICY customer_membership_public_read ON "CustomerMembership" FOR SELECT TO dp_app
  USING ("siteId" = (SELECT members_rls_public_site_id())
         AND "userId" = (SELECT members_rls_public_user_id()));
CREATE POLICY customer_membership_public_insert ON "CustomerMembership" FOR INSERT TO dp_app
  WITH CHECK ("siteId" = (SELECT members_rls_public_site_id())
              AND "userId" = (SELECT members_rls_public_user_id())
              AND "status" = 'PENDING_VERIFICATION');
CREATE POLICY customer_membership_public_update ON "CustomerMembership" FOR UPDATE TO dp_app
  USING ("siteId" = (SELECT members_rls_public_site_id())
         AND "userId" = (SELECT members_rls_public_user_id())
         AND "status" = 'PENDING_VERIFICATION')
  WITH CHECK ("siteId" = (SELECT members_rls_public_site_id())
              AND "userId" = (SELECT members_rls_public_user_id())
              AND "status" = 'PENDING_APPROVAL');

-- MemberDocumentAccess ------------------------------------------------------------------------
CREATE POLICY member_document_access_staff_read ON "MemberDocumentAccess" FOR SELECT TO dp_app
  USING ("siteId" = ANY (COALESCE((SELECT members_rls_staff_read_site_ids()), '{}'::uuid[])));
CREATE POLICY member_document_access_staff_insert ON "MemberDocumentAccess" FOR INSERT TO dp_app
  WITH CHECK ("siteId" = ANY (COALESCE((SELECT members_rls_staff_manage_site_ids()), '{}'::uuid[])));
CREATE POLICY member_document_access_staff_update ON "MemberDocumentAccess" FOR UPDATE TO dp_app
  USING ("siteId" = ANY (COALESCE((SELECT members_rls_staff_manage_site_ids()), '{}'::uuid[])))
  WITH CHECK ("siteId" = ANY (COALESCE((SELECT members_rls_staff_manage_site_ids()), '{}'::uuid[])));
CREATE POLICY member_document_access_member_read ON "MemberDocumentAccess" FOR SELECT TO dp_app
  USING ("siteId" = (SELECT members_rls_member_site_id())
         AND EXISTS (SELECT 1 FROM "CustomerMembership" m
                     WHERE m."id" = "MemberDocumentAccess"."membershipId"
                       AND m."userId" = (SELECT members_rls_member_user_id())));

-- =============================================================================================
-- Part 6: `/<locale>/account` is the member area of the public sites (an app route, like
-- `/products`): reserved for CMS pages as well (contracts CMS_RESERVED_SLUGS is the same list).
-- A CMS page already at /account would be shadowed: the migration stops instead of hiding it.
-- =============================================================================================
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "CmsPage" WHERE split_part("path", '/', 2) = 'account') THEN
    RAISE EXCEPTION 'DP-039: a CMS page uses the reserved path /account; move it before this migration';
  END IF;
END $$;
ALTER TABLE "CmsPage" DROP CONSTRAINT "CmsPage_template_path";
ALTER TABLE "CmsPage"
  ADD CONSTRAINT "CmsPage_template_path" CHECK (
    "kind" <> 'TEMPLATE' OR (
      "templateKey" = 'standard'
      AND "path" <> '/'
      AND split_part("path", '/', 2) !~ '^[a-z]{2}$'
      AND split_part("path", '/', 2) NOT IN (
        'account', 'api', 'cms-media', 'cookies', 'demo', 'lead-form', 'news', 'preview', 'privacy',
        'product-documents', 'product-images', 'products', 'robots', 'search', 'sitemap'
      )
    ) OR (
      "templateKey" = 'article'
      AND "path" ~ '^/news/[a-z0-9]+(-[a-z0-9]+)*$'
    )
  );

-- =============================================================================================
-- Rollback (as dp_migrator; only before any membership exists, else export the rows first):
-- restore "CmsPage_template_path" of migration 20270115090000_dp_016_cms_media (without 'account');
-- DROP TABLE "MemberDocumentAccess"; DROP TABLE "CustomerMembership";
-- DROP FUNCTION member_document_access_guard(), customer_membership_guard(),
--   members_rls_staff_manage_site_ids(), members_rls_staff_read_site_ids(),
--   members_rls_user_sites(uuid, text), members_rls_public_user_id(), members_rls_public_site_id(),
--   members_rls_member_site_id(), members_rls_member_user_id(), members_rls_member_session(),
--   members_rls_no_staff_context(), members_rls_set_public_context(uuid, text),
--   members_rls_set_member_context(text), members_rls_context_live();
-- DROP TYPE "CustomerMembershipStatus";
-- =============================================================================================
