-- CRM R2 (DP-352, ADR-032 D17): the optional external calendar integration, OFF by default.
--
-- Runs as dp_owner (ADR-012A). Additive: one catalogue row and its platform switch (OFF), three
-- tables, checks, functions, one trigger on "CrmMeeting" (AFTER, it never changes the meeting)
-- and policies; no existing column, row or function changes except the customer-data list.
--
--   1. "FeatureModule" row "calendar_sync" (optional, platform-wide like the e-mail integration)
--      and its "PlatformModuleState" row, OFF. Only the system owner switches it (Owner Console).
--   2. Tables: "CrmCalendarConnection" (a staff member's connected Google / Microsoft calendar
--      account on a site; encrypted tokens; the chosen target calendar), "CrmCalendarOAuthState"
--      (a consent in progress: hashed state, encrypted PKCE verifier, 10 minutes, used once) and
--      "CrmCalendarEventLink" (the lasting mapping of a meeting to the event written for it in one
--      calendar: provider id, etag, the meeting version written, state, retry times).
--   3. Who may do what (calendar_rls_user_sites): the module's two permissions (calendar:connect,
--      calendar_admin:manage) answer NO site while the module is off.
--      - A connection is seen by its owner (calendar:connect on its site) and by the site's
--        connection managers (calendar_admin:manage: status only). Nobody reads the tokens.
--      - A mapping's state is seen with the meeting (crm:read on the site) while the module is on.
--   4. Queue: the AFTER trigger on "CrmMeeting" maps every planned meeting to the chosen calendar
--      of its responsible staff member's connection on that site (one row per meeting, connection
--      and calendar: never a second event), marks a changed meeting due, and asks for the event's
--      removal when the meeting is cancelled or gets another responsible staff member. It runs in
--      the meeting's transaction and only writes mappings, so a failed sync never loses a meeting.
--   5. Every other write is a SECURITY DEFINER function: OAuth start/take, connect, settings,
--      disconnect, the staff's decisions on a mapping (staff session), and the worker's claim /
--      tokens / done / fail (no session; each holds the module switch). The worker writes CRM →
--      calendar only; reading the event back only detects a change or deletion made outside.
--   6. Retention: none is invented (DP-340 decides). Disconnecting keeps the mappings (REMOVED)
--      and leaves the events in the external calendar (the tokens are gone).
--
-- Tested in test/integration/leads.int.test.ts (CRM R2 block) and db-roles.int.test.ts.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'platform_module_hold_enabled') THEN
    RAISE EXCEPTION 'CRM R2: migration 20261216090000_dp_287_platform_module_gate must be applied first';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'crm_meeting_guard') THEN
    RAISE EXCEPTION 'CRM R2: migration 20261230090000_crm_r1_meetings must be applied first';
  END IF;
END $$;

-- =============================================================================================
-- Part 1: the module and its switch (OFF)
-- =============================================================================================

INSERT INTO "FeatureModule" ("id", "key", "name", "description", "isCore", "createdAt", "updatedAt")
VALUES (gen_random_uuid(), 'calendar_sync', 'Calendar integration',
        'CRM meetings written to connected Google and Microsoft Outlook calendars (optional; switched platform-wide by the system owner)',
        false, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT ("key") DO NOTHING;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "FeatureModule" WHERE "key" = 'calendar_sync' AND "isCore") THEN
    RAISE EXCEPTION 'CRM R2: module "calendar_sync" exists as a core module';
  END IF;
  IF EXISTS (SELECT 1 FROM "ModuleConfiguration" c JOIN "FeatureModule" f ON f."id" = c."moduleId"
             WHERE f."key" = 'calendar_sync') THEN
    RAISE EXCEPTION 'CRM R2: module "calendar_sync" has per-site rows; it is switched platform-wide';
  END IF;
END $$;

INSERT INTO "PlatformModuleState" ("moduleKey", "enabled", "reason")
VALUES ('calendar_sync', false, 'CRM R2: off by default (ADR-032 D17)');

-- The catalogue's customer-data resources (kept equal to src/iam/catalog.ts by a unit test):
-- connecting a calendar copies meetings with customers to a provider, so calendar:connect is a
-- customer-data permission.
CREATE OR REPLACE FUNCTION iam_customer_data_resources() RETURNS text[] LANGUAGE sql IMMUTABLE AS $fn$
  SELECT ARRAY['calendar', 'crm', 'email', 'lead', 'mailbox', 'membership']
$fn$;

-- =============================================================================================
-- Part 2: tables (Prisma DDL)
-- =============================================================================================

-- CreateEnum
CREATE TYPE "CrmCalendarProvider" AS ENUM ('GOOGLE', 'MICROSOFT');

-- CreateEnum
CREATE TYPE "CrmCalendarConnectionStatus" AS ENUM ('CONNECTED', 'ERROR', 'REAUTH_REQUIRED', 'DISCONNECTED');

-- CreateEnum
CREATE TYPE "CrmCalendarLinkStatus" AS ENUM ('PENDING', 'SYNCED', 'ERROR', 'CONFLICT', 'EXTERNAL_CHANGED', 'EXTERNAL_DELETED', 'CANCELLED', 'REMOVED');

-- CreateTable
CREATE TABLE "CrmCalendarConnection" (
    "id" UUID NOT NULL,
    "siteId" UUID NOT NULL,
    "provider" "CrmCalendarProvider" NOT NULL,
    "address" VARCHAR(254) NOT NULL,
    "ownerUserId" UUID NOT NULL,
    "status" "CrmCalendarConnectionStatus" NOT NULL DEFAULT 'CONNECTED',
    "tokenCiphertext" TEXT,
    "calendarId" VARCHAR(1024),
    "calendarName" VARCHAR(300),
    "inviteAttendees" BOOLEAN NOT NULL DEFAULT false,
    "lastSyncAt" TIMESTAMPTZ(3),
    "lastSuccessAt" TIMESTAMPTZ(3),
    "lastErrorCode" VARCHAR(64),
    "lastErrorAt" TIMESTAMPTZ(3),
    "connectedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "disconnectedAt" TIMESTAMPTZ(3),
    "disconnectedById" UUID,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmCalendarConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmCalendarOAuthState" (
    "id" UUID NOT NULL,
    "stateHash" CHAR(64) NOT NULL,
    "userId" UUID NOT NULL,
    "siteId" UUID NOT NULL,
    "provider" "CrmCalendarProvider" NOT NULL,
    "verifierCiphertext" TEXT NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "usedAt" TIMESTAMPTZ(3),
    "connectionId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmCalendarOAuthState_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmCalendarEventLink" (
    "id" UUID NOT NULL,
    "siteId" UUID NOT NULL,
    "meetingId" UUID NOT NULL,
    "connectionId" UUID NOT NULL,
    "calendarId" VARCHAR(1024) NOT NULL,
    "status" "CrmCalendarLinkStatus" NOT NULL DEFAULT 'PENDING',
    "generation" INTEGER NOT NULL DEFAULT 0,
    "externalEventId" VARCHAR(1024),
    "externalEtag" VARCHAR(300),
    "externalUrl" VARCHAR(2000),
    "wantedVersion" INTEGER NOT NULL DEFAULT 0,
    "syncedVersion" INTEGER,
    "removal" VARCHAR(32),
    "decision" VARCHAR(32),
    "invitesSent" BOOLEAN NOT NULL DEFAULT false,
    "lastSyncedAt" TIMESTAMPTZ(3),
    "lastErrorCode" VARCHAR(64),
    "lastErrorAt" TIMESTAMPTZ(3),
    "failures" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMPTZ(3),
    "nextCheckAt" TIMESTAMPTZ(3),
    "leaseToken" UUID,
    "leaseUntil" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmCalendarEventLink_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CrmCalendarConnection_siteId_ownerUserId_idx" ON "CrmCalendarConnection"("siteId", "ownerUserId");

-- CreateIndex
CREATE INDEX "CrmCalendarConnection_ownerUserId_idx" ON "CrmCalendarConnection"("ownerUserId");

-- CreateIndex
CREATE INDEX "CrmCalendarConnection_disconnectedById_idx" ON "CrmCalendarConnection"("disconnectedById");

-- CreateIndex
CREATE UNIQUE INDEX "CrmCalendarConnection_id_siteId_key" ON "CrmCalendarConnection"("id", "siteId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmCalendarOAuthState_stateHash_key" ON "CrmCalendarOAuthState"("stateHash");

-- CreateIndex
CREATE INDEX "CrmCalendarOAuthState_userId_idx" ON "CrmCalendarOAuthState"("userId");

-- CreateIndex
CREATE INDEX "CrmCalendarOAuthState_expiresAt_idx" ON "CrmCalendarOAuthState"("expiresAt");

-- CreateIndex
CREATE INDEX "CrmCalendarEventLink_meetingId_siteId_idx" ON "CrmCalendarEventLink"("meetingId", "siteId");

-- CreateIndex
CREATE INDEX "CrmCalendarEventLink_connectionId_siteId_idx" ON "CrmCalendarEventLink"("connectionId", "siteId");

-- CreateIndex
CREATE INDEX "CrmCalendarEventLink_siteId_idx" ON "CrmCalendarEventLink"("siteId");

-- CreateIndex
CREATE INDEX "CrmCalendarEventLink_nextAttemptAt_idx" ON "CrmCalendarEventLink"("nextAttemptAt");

-- CreateIndex
CREATE INDEX "CrmCalendarEventLink_nextCheckAt_idx" ON "CrmCalendarEventLink"("nextCheckAt");

-- CreateIndex
CREATE UNIQUE INDEX "CrmCalendarEventLink_meetingId_connectionId_calendarId_key" ON "CrmCalendarEventLink"("meetingId", "connectionId", "calendarId");

-- AddForeignKey
ALTER TABLE "CrmCalendarConnection" ADD CONSTRAINT "CrmCalendarConnection_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmCalendarConnection" ADD CONSTRAINT "CrmCalendarConnection_ownerUserId_fkey" FOREIGN KEY ("ownerUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmCalendarConnection" ADD CONSTRAINT "CrmCalendarConnection_disconnectedById_fkey" FOREIGN KEY ("disconnectedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmCalendarOAuthState" ADD CONSTRAINT "CrmCalendarOAuthState_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmCalendarEventLink" ADD CONSTRAINT "CrmCalendarEventLink_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmCalendarEventLink" ADD CONSTRAINT "CrmCalendarEventLink_meetingId_siteId_fkey" FOREIGN KEY ("meetingId", "siteId") REFERENCES "CrmMeeting"("id", "siteId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmCalendarEventLink" ADD CONSTRAINT "CrmCalendarEventLink_connectionId_siteId_fkey" FOREIGN KEY ("connectionId", "siteId") REFERENCES "CrmCalendarConnection"("id", "siteId") ON DELETE RESTRICT ON UPDATE CASCADE;


-- =============================================================================================
-- Part 3: checks
-- =============================================================================================

ALTER TABLE "CrmCalendarConnection"
  ADD CONSTRAINT "CrmCalendarConnection_address" CHECK ("address" = lower("address") AND "address" ~ '^[^@\s]+@[^@\s]+$'),
  ADD CONSTRAINT "CrmCalendarConnection_tokens" CHECK (("status" = 'DISCONNECTED') = ("tokenCiphertext" IS NULL)),
  ADD CONSTRAINT "CrmCalendarConnection_disconnected" CHECK (("status" = 'DISCONNECTED') = ("disconnectedAt" IS NOT NULL)),
  ADD CONSTRAINT "CrmCalendarConnection_calendar" CHECK (("calendarId" IS NULL) = ("calendarName" IS NULL)
                                                        AND ("calendarId" IS NULL OR "calendarId" <> '')),
  ADD CONSTRAINT "CrmCalendarConnection_version" CHECK ("version" >= 0),
  ADD CONSTRAINT "CrmCalendarConnection_error" CHECK ("lastErrorCode" IS NULL OR "lastErrorCode" ~ '^[a-z0-9_]{1,64}$');

ALTER TABLE "CrmCalendarOAuthState"
  ADD CONSTRAINT "CrmCalendarOAuthState_hash" CHECK ("stateHash" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "CrmCalendarOAuthState_expiry" CHECK ("expiresAt" > "createdAt");

ALTER TABLE "CrmCalendarEventLink"
  ADD CONSTRAINT "CrmCalendarEventLink_calendar" CHECK ("calendarId" <> ''),
  ADD CONSTRAINT "CrmCalendarEventLink_counts" CHECK ("failures" >= 0 AND "generation" >= 0 AND "wantedVersion" >= 0
                                                     AND ("syncedVersion" IS NULL OR "syncedVersion" >= 0)),
  ADD CONSTRAINT "CrmCalendarEventLink_removal" CHECK ("removal" IS NULL OR "removal" IN ('meeting_cancelled', 'owner_changed', 'calendar_changed', 'disconnected')),
  ADD CONSTRAINT "CrmCalendarEventLink_decision" CHECK ("decision" IS NULL OR "decision" IN ('apply_crm', 'keep_external', 'recreate')),
  ADD CONSTRAINT "CrmCalendarEventLink_error" CHECK ("lastErrorCode" IS NULL OR "lastErrorCode" ~ '^[a-z0-9_]{1,64}$'),
  -- A final mapping is not due any more and names why it ended.
  ADD CONSTRAINT "CrmCalendarEventLink_final" CHECK (
    "status" NOT IN ('CANCELLED', 'REMOVED') OR ("nextAttemptAt" IS NULL AND "nextCheckAt" IS NULL
                                                AND "removal" IS NOT NULL AND "decision" IS NULL));

-- =============================================================================================
-- Part 4: who may do what (SECURITY DEFINER; ids and booleans only)
-- =============================================================================================

-- The sites where `uid` holds one of the module's permissions; none while the module is off.
-- Same rule as email_rls_user_sites (CRM-6): an ACTIVE staff user, the system owner on every
-- site, else a live role assignment (platform-wide, or on a site with an ACTIVE membership).
CREATE FUNCTION calendar_rls_user_sites(uid uuid, permission text) RETURNS uuid[]
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
BEGIN
  IF uid IS NULL OR permission IS NULL
     OR permission NOT IN ('calendar:connect', 'calendar_admin:manage') THEN
    RETURN '{}'::uuid[];
  END IF;
  IF NOT public.platform_module_enabled('calendar_sync') THEN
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

-- The same for the session's user.
CREATE FUNCTION calendar_rls_staff_sites(permission text) RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
  SELECT public.calendar_rls_user_sites(public.leads_rls_staff_user_id(), permission)
$fn$;

-- Whether the module is on (one boolean; the mapping policy shows nothing while it is off).
CREATE FUNCTION calendar_rls_module_on() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
  SELECT public.platform_module_enabled('calendar_sync')
$fn$;

REVOKE ALL ON FUNCTION calendar_rls_user_sites(uuid, text), calendar_rls_staff_sites(text),
  calendar_rls_module_on() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION calendar_rls_staff_sites(text), calendar_rls_module_on() TO dp_app;

-- =============================================================================================
-- Part 5: the queue (AFTER trigger on "CrmMeeting"; writes mappings only)
-- =============================================================================================

-- Maps a planned meeting to the chosen calendar of a connection (one row per meeting, connection
-- and calendar). A mapping that was removed for another responsible staff member or another
-- calendar lives again, in a new event id round (the old event was removed or is being removed).
-- Answers the number of mappings added or brought back.
CREATE FUNCTION calendar_link_upsert(p_site uuid, p_meeting uuid, p_connection uuid,
                                     p_calendar text, p_version integer)
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  n integer;
BEGIN
  INSERT INTO "CrmCalendarEventLink" ("id", "siteId", "meetingId", "connectionId", "calendarId",
                                      "wantedVersion", "nextAttemptAt")
  VALUES (gen_random_uuid(), p_site, p_meeting, p_connection, p_calendar, p_version, now())
  ON CONFLICT ("meetingId", "connectionId", "calendarId") DO UPDATE SET
    "status" = CASE WHEN "CrmCalendarEventLink"."status" = 'REMOVED' THEN 'PENDING'::"CrmCalendarLinkStatus"
                    ELSE "CrmCalendarEventLink"."status" END,
    "generation" = CASE WHEN "CrmCalendarEventLink"."status" = 'REMOVED'
                        THEN "CrmCalendarEventLink"."generation" + 1
                        ELSE "CrmCalendarEventLink"."generation" END,
    "externalEventId" = CASE WHEN "CrmCalendarEventLink"."status" = 'REMOVED' THEN NULL
                             ELSE "CrmCalendarEventLink"."externalEventId" END,
    "externalEtag" = CASE WHEN "CrmCalendarEventLink"."status" = 'REMOVED' THEN NULL
                          ELSE "CrmCalendarEventLink"."externalEtag" END,
    "externalUrl" = CASE WHEN "CrmCalendarEventLink"."status" = 'REMOVED' THEN NULL
                         ELSE "CrmCalendarEventLink"."externalUrl" END,
    "removal" = NULL, "decision" = NULL, "syncedVersion" = NULL, "failures" = 0,
    "wantedVersion" = EXCLUDED."wantedVersion", "nextAttemptAt" = now(), "nextCheckAt" = NULL,
    "updatedAt" = now()
  WHERE "CrmCalendarEventLink"."removal" IN ('owner_changed', 'calendar_changed');
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$fn$;

-- Keeps the meeting's mappings in step with it, in the meeting's transaction:
--   - cancelled, or another responsible staff member: the live mappings on other connections (or
--     all of them, when cancelled) are due for removal of their event;
--   - changed while PLANNED: the live mappings want the new version and are due now (a mapping
--     waiting for a staff decision keeps waiting: CONFLICT, EXTERNAL_DELETED; a mapping whose
--     event was changed outside becomes a CONFLICT);
--   - PLANNED: a mapping is added for the chosen calendar of the responsible staff member's live
--     connection on the meeting's site, unless it exists.
-- Completing a meeting changes nothing in the calendar (the event stays as it was planned).
CREATE FUNCTION crm_calendar_meeting_queue() RETURNS trigger LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  c record;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."version" = OLD."version" THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    UPDATE "CrmCalendarEventLink" l SET
      "removal" = CASE WHEN NEW."status" = 'CANCELLED' THEN 'meeting_cancelled' ELSE 'owner_changed' END,
      "decision" = NULL, "nextAttemptAt" = now(), "failures" = 0, "updatedAt" = now()
    FROM "CrmCalendarConnection" cx
    WHERE l."meetingId" = NEW."id" AND cx."id" = l."connectionId"
      AND l."status" NOT IN ('CANCELLED', 'REMOVED') AND l."removal" IS NULL
      AND (NEW."status" = 'CANCELLED' OR cx."ownerUserId" <> NEW."ownerUserId");
    IF NEW."status" = 'PLANNED' THEN
      UPDATE "CrmCalendarEventLink" l SET "wantedVersion" = NEW."version",
        "nextAttemptAt" = CASE WHEN l."status" IN ('CONFLICT', 'EXTERNAL_DELETED') THEN l."nextAttemptAt"
                               ELSE now() END,
        "status" = CASE WHEN l."status" = 'EXTERNAL_CHANGED' THEN 'CONFLICT'::"CrmCalendarLinkStatus"
                        ELSE l."status" END,
        "updatedAt" = now()
      WHERE l."meetingId" = NEW."id" AND l."status" NOT IN ('CANCELLED', 'REMOVED')
        AND l."removal" IS NULL;
    END IF;
  END IF;
  IF NEW."status" = 'PLANNED' THEN
    FOR c IN
      SELECT cx."id", cx."calendarId" FROM "CrmCalendarConnection" cx
      WHERE cx."siteId" = NEW."siteId" AND cx."ownerUserId" = NEW."ownerUserId"
        AND cx."status" <> 'DISCONNECTED' AND cx."calendarId" IS NOT NULL
    LOOP
      PERFORM public.calendar_link_upsert(NEW."siteId", NEW."id", c."id", c."calendarId",
                                          NEW."version");
    END LOOP;
  END IF;
  RETURN NULL;
END
$fn$;

REVOKE ALL ON FUNCTION calendar_link_upsert(uuid, uuid, uuid, text, integer),
  crm_calendar_meeting_queue() FROM PUBLIC;

CREATE TRIGGER "CrmMeeting_calendar_queue" AFTER INSERT OR UPDATE ON "CrmMeeting"
  FOR EACH ROW EXECUTE FUNCTION crm_calendar_meeting_queue();

-- =============================================================================================
-- Part 6: connecting a calendar (staff session; SECURITY DEFINER)
-- =============================================================================================

-- Starts a consent for the session's user on a site where they connect calendars: stores the
-- state's hash and the encrypted PKCE verifier for 10 minutes; at most 5 open ones per user.
CREATE FUNCTION calendar_oauth_start(p_id uuid, p_state_hash text, p_site uuid,
                                     p_provider "CrmCalendarProvider", p_verifier text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  uid uuid := public.leads_rls_staff_user_id();
BEGIN
  IF uid IS NULL OR p_site IS NULL
     OR NOT (p_site = ANY (public.calendar_rls_user_sites(uid, 'calendar:connect'))) THEN
    RETURN false;
  END IF;
  IF (SELECT count(*) FROM "CrmCalendarOAuthState" s
      WHERE s."userId" = uid AND s."usedAt" IS NULL AND s."expiresAt" > now()) >= 5 THEN
    RETURN false;
  END IF;
  INSERT INTO "CrmCalendarOAuthState" ("id", "stateHash", "userId", "siteId", "provider",
                                       "verifierCiphertext", "expiresAt")
  VALUES (p_id, p_state_hash, uid, p_site, p_provider, p_verifier, now() + interval '10 minutes');
  RETURN true;
END
$fn$;

-- Takes (uses up) an open consent of the session's user. Nothing for an unknown, expired, used or
-- someone else's state.
CREATE FUNCTION calendar_oauth_take(p_state_hash text)
RETURNS TABLE (state_id uuid, site_id uuid, provider "CrmCalendarProvider", verifier text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  uid uuid := public.leads_rls_staff_user_id();
BEGIN
  IF uid IS NULL THEN RETURN; END IF;
  RETURN QUERY
  UPDATE "CrmCalendarOAuthState" s SET "usedAt" = now()
  WHERE s."stateHash" = p_state_hash AND s."userId" = uid AND s."usedAt" IS NULL
    AND s."expiresAt" > now()
    AND s."siteId" = ANY (public.calendar_rls_user_sites(uid, 'calendar:connect'))
  RETURNING s."id", s."siteId", s."provider", s."verifierCiphertext";
END
$fn$;

-- Finishes a consent taken in the last 10 minutes by the session's user. One live connection per
-- staff member and site (their meetings go to exactly one calendar). Outcomes:
--   'connected'   a new connection (the target calendar is chosen next);
--   'reconnected' the user's own connection of that provider and address gets new tokens (a live
--                 one keeps its calendar and mappings, which resume; a disconnected one comes
--                 back without a calendar, chosen again);
--   'exists'      the user has another live connection on the site (disconnect it first);
--   'taken'       another staff member's live connection of the site has that account;
--   'refused'     state, access or module.
CREATE FUNCTION calendar_connection_connect(p_state uuid, p_new_id uuid, p_address text, p_ciphertext text)
RETURNS TABLE (connection_id uuid, outcome text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  uid uuid := public.leads_rls_staff_user_id();
  st "CrmCalendarOAuthState"%ROWTYPE;
  existing "CrmCalendarConnection"%ROWTYPE;
  addr text := lower(btrim(p_address));
BEGIN
  SELECT * INTO st FROM "CrmCalendarOAuthState" s
  WHERE s."id" = p_state AND s."userId" = uid AND s."usedAt" IS NOT NULL
    AND s."usedAt" > now() - interval '10 minutes' AND s."connectionId" IS NULL
  FOR UPDATE;
  IF NOT FOUND OR uid IS NULL OR p_ciphertext IS NULL OR addr !~ '^[^@\s]+@[^@\s]+$'
     OR NOT (st."siteId" = ANY (public.calendar_rls_user_sites(uid, 'calendar:connect'))) THEN
    RETURN QUERY SELECT NULL::uuid, 'refused'::text;
    RETURN;
  END IF;
  -- Serialised per site (the one-per-user and the per-account rule are checked together).
  PERFORM pg_advisory_xact_lock(352, hashtext(st."siteId"::text));
  IF EXISTS (SELECT 1 FROM "CrmCalendarConnection" c
             WHERE c."siteId" = st."siteId" AND c."provider" = st."provider" AND c."address" = addr
               AND c."status" <> 'DISCONNECTED' AND c."ownerUserId" <> uid) THEN
    RETURN QUERY SELECT NULL::uuid, 'taken'::text;
    RETURN;
  END IF;
  SELECT * INTO existing FROM "CrmCalendarConnection" c
  WHERE c."siteId" = st."siteId" AND c."ownerUserId" = uid AND c."status" <> 'DISCONNECTED'
  FOR UPDATE;
  IF FOUND THEN
    IF existing."provider" <> st."provider" OR existing."address" <> addr THEN
      RETURN QUERY SELECT NULL::uuid, 'exists'::text;
      RETURN;
    END IF;
    UPDATE "CrmCalendarConnection" c SET "status" = 'CONNECTED', "tokenCiphertext" = p_ciphertext,
      "lastErrorCode" = NULL, "lastErrorAt" = NULL, "version" = c."version" + 1, "updatedAt" = now()
    WHERE c."id" = existing."id";
    -- Mappings that failed while the grant was refused are due again.
    UPDATE "CrmCalendarEventLink" l SET "nextAttemptAt" = now(), "updatedAt" = now()
    WHERE l."connectionId" = existing."id" AND l."nextAttemptAt" IS NOT NULL
      AND l."status" NOT IN ('CANCELLED', 'REMOVED');
    UPDATE "CrmCalendarOAuthState" SET "connectionId" = existing."id" WHERE "id" = st."id";
    RETURN QUERY SELECT existing."id", 'reconnected'::text;
    RETURN;
  END IF;
  SELECT * INTO existing FROM "CrmCalendarConnection" c
  WHERE c."siteId" = st."siteId" AND c."ownerUserId" = uid AND c."provider" = st."provider"
    AND c."address" = addr
  ORDER BY c."disconnectedAt" DESC NULLS FIRST LIMIT 1
  FOR UPDATE;
  IF FOUND THEN
    UPDATE "CrmCalendarConnection" c SET "status" = 'CONNECTED', "tokenCiphertext" = p_ciphertext,
      "calendarId" = NULL, "calendarName" = NULL, "inviteAttendees" = false,
      "lastErrorCode" = NULL, "lastErrorAt" = NULL, "connectedAt" = now(), "disconnectedAt" = NULL,
      "disconnectedById" = NULL, "version" = c."version" + 1, "updatedAt" = now()
    WHERE c."id" = existing."id";
    UPDATE "CrmCalendarOAuthState" SET "connectionId" = existing."id" WHERE "id" = st."id";
    RETURN QUERY SELECT existing."id", 'reconnected'::text;
    RETURN;
  END IF;
  INSERT INTO "CrmCalendarConnection" ("id", "siteId", "provider", "address", "ownerUserId",
                                       "status", "tokenCiphertext")
  VALUES (p_new_id, st."siteId", st."provider", addr, uid, 'CONNECTED', p_ciphertext);
  UPDATE "CrmCalendarOAuthState" SET "connectionId" = p_new_id WHERE "id" = st."id";
  RETURN QUERY SELECT p_new_id, 'connected'::text;
END
$fn$;

-- The encrypted tokens of the session's user's own live connection (to read its calendar list).
CREATE FUNCTION calendar_connection_secret(p_connection uuid)
RETURNS TABLE (site_id uuid, provider "CrmCalendarProvider", address text, owner_user_id uuid,
               token_ciphertext text)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  uid uuid := public.leads_rls_staff_user_id();
BEGIN
  IF uid IS NULL THEN RETURN; END IF;
  RETURN QUERY
  SELECT c."siteId", c."provider", c."address"::text, c."ownerUserId", c."tokenCiphertext"
  FROM "CrmCalendarConnection" c
  WHERE c."id" = p_connection AND c."ownerUserId" = uid AND c."status" <> 'DISCONNECTED'
    AND c."siteId" = ANY (public.calendar_rls_user_sites(uid, 'calendar:connect'));
END
$fn$;

-- Stores refreshed tokens of the session's user's own live connection.
CREATE FUNCTION calendar_connection_tokens(p_connection uuid, p_ciphertext text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  uid uuid := public.leads_rls_staff_user_id();
BEGIN
  IF uid IS NULL OR p_ciphertext IS NULL THEN RETURN false; END IF;
  UPDATE "CrmCalendarConnection" c SET "tokenCiphertext" = p_ciphertext, "updatedAt" = now()
  WHERE c."id" = p_connection AND c."ownerUserId" = uid AND c."status" <> 'DISCONNECTED'
    AND c."siteId" = ANY (public.calendar_rls_user_sites(uid, 'calendar:connect'));
  RETURN FOUND;
END
$fn$;

-- Marks the session's user's own connection as needing a new consent (the provider refused the
-- grant while the calendars were listed).
CREATE FUNCTION calendar_connection_reauth(p_connection uuid, p_code text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  uid uuid := public.leads_rls_staff_user_id();
BEGIN
  IF uid IS NULL THEN RETURN false; END IF;
  UPDATE "CrmCalendarConnection" c SET "status" = 'REAUTH_REQUIRED',
    "lastErrorCode" = CASE WHEN p_code ~ '^[a-z0-9_]{1,64}$' THEN p_code ELSE 'invalid_grant' END,
    "lastErrorAt" = now(), "version" = c."version" + 1, "updatedAt" = now()
  WHERE c."id" = p_connection AND c."ownerUserId" = uid AND c."status" IN ('CONNECTED', 'ERROR')
    AND c."siteId" = ANY (public.calendar_rls_user_sites(uid, 'calendar:connect'));
  RETURN FOUND;
END
$fn$;

-- The owner chooses the target calendar and the invitation setting (version-checked):
--   - another calendar: the live mappings of the old one are due for removal of their events,
--     and the owner's planned meetings on the site that have not ended get a mapping to the new
--     one (queued: their count is answered);
--   - the same calendar, another invitation setting: the live mappings are written again.
-- Outcomes: 'ok', 'stale' (version), 'refused' (not the owner's live connection, module, access).
CREATE FUNCTION calendar_connection_settings(p_connection uuid, p_version integer,
                                             p_calendar_id text, p_calendar_name text,
                                             p_invite boolean)
RETURNS TABLE (outcome text, queued integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  uid uuid := public.leads_rls_staff_user_id();
  c "CrmCalendarConnection"%ROWTYPE;
  m record;
  n integer := 0;
  name text := left(btrim(COALESCE(p_calendar_name, '')), 300);
BEGIN
  IF uid IS NULL OR p_calendar_id IS NULL OR p_calendar_id = '' OR char_length(p_calendar_id) > 1024 THEN
    RETURN QUERY SELECT 'refused'::text, 0;
    RETURN;
  END IF;
  SELECT * INTO c FROM "CrmCalendarConnection" x
  WHERE x."id" = p_connection AND x."ownerUserId" = uid AND x."status" <> 'DISCONNECTED'
    AND x."siteId" = ANY (public.calendar_rls_user_sites(uid, 'calendar:connect'))
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'refused'::text, 0;
    RETURN;
  END IF;
  IF c."version" <> p_version THEN
    RETURN QUERY SELECT 'stale'::text, 0;
    RETURN;
  END IF;
  IF name = '' THEN name := left(p_calendar_id, 300); END IF;
  UPDATE "CrmCalendarConnection" x SET "calendarId" = p_calendar_id, "calendarName" = name,
    "inviteAttendees" = COALESCE(p_invite, false), "version" = x."version" + 1, "updatedAt" = now()
  WHERE x."id" = c."id";
  IF c."calendarId" IS DISTINCT FROM p_calendar_id THEN
    UPDATE "CrmCalendarEventLink" l SET "removal" = 'calendar_changed', "decision" = NULL,
      "nextAttemptAt" = now(), "failures" = 0, "updatedAt" = now()
    WHERE l."connectionId" = c."id" AND l."calendarId" <> p_calendar_id
      AND l."status" NOT IN ('CANCELLED', 'REMOVED') AND l."removal" IS NULL;
    FOR m IN
      SELECT mt."id", mt."version" FROM "CrmMeeting" mt
      WHERE mt."siteId" = c."siteId" AND mt."ownerUserId" = uid AND mt."status" = 'PLANNED'
        AND mt."endsAt" > now()
      ORDER BY mt."startsAt", mt."id"
    LOOP
      n := n + public.calendar_link_upsert(c."siteId", m."id", c."id", p_calendar_id, m."version");
    END LOOP;
  ELSIF c."inviteAttendees" IS DISTINCT FROM COALESCE(p_invite, false) THEN
    UPDATE "CrmCalendarEventLink" l SET "syncedVersion" = NULL,
      "nextAttemptAt" = CASE WHEN l."status" IN ('CONFLICT', 'EXTERNAL_DELETED') THEN l."nextAttemptAt"
                             ELSE now() END,
      "updatedAt" = now()
    WHERE l."connectionId" = c."id" AND l."status" NOT IN ('CANCELLED', 'REMOVED')
      AND l."removal" IS NULL;
  END IF;
  RETURN QUERY SELECT 'ok'::text, n;
END
$fn$;

-- Disconnects a connection: its owner (calendar:connect) or a connection manager of its site. The
-- tokens are removed here and handed back once (still encrypted) so the API can revoke the grant
-- at the provider. The mappings end (REMOVED); the events stay in the external calendar.
CREATE FUNCTION calendar_connection_disconnect(p_connection uuid)
RETURNS TABLE (site_id uuid, provider "CrmCalendarProvider", address text, owner_user_id uuid,
               token_ciphertext text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  uid uuid := public.leads_rls_staff_user_id();
  c "CrmCalendarConnection"%ROWTYPE;
BEGIN
  IF uid IS NULL THEN RETURN; END IF;
  SELECT * INTO c FROM "CrmCalendarConnection" x
  WHERE x."id" = p_connection AND x."status" <> 'DISCONNECTED' FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  IF NOT ((c."ownerUserId" = uid AND c."siteId" = ANY (public.calendar_rls_user_sites(uid, 'calendar:connect')))
          OR c."siteId" = ANY (public.calendar_rls_user_sites(uid, 'calendar_admin:manage'))) THEN
    RETURN;
  END IF;
  UPDATE "CrmCalendarConnection" x SET "status" = 'DISCONNECTED', "tokenCiphertext" = NULL,
    "disconnectedAt" = now(), "disconnectedById" = uid, "version" = x."version" + 1,
    "updatedAt" = now()
  WHERE x."id" = c."id";
  UPDATE "CrmCalendarEventLink" l SET "status" = 'REMOVED',
    "removal" = COALESCE(l."removal", 'disconnected'), "decision" = NULL, "nextAttemptAt" = NULL,
    "nextCheckAt" = NULL, "leaseToken" = NULL, "leaseUntil" = NULL, "updatedAt" = now()
  WHERE l."connectionId" = c."id" AND l."status" NOT IN ('CANCELLED', 'REMOVED');
  RETURN QUERY SELECT c."siteId", c."provider", c."address"::text, c."ownerUserId", c."tokenCiphertext";
END
$fn$;

-- Counts of the mappings of the given connections' current calendars, for the connections the
-- session's user sees (owner or manager). Counts only.
CREATE FUNCTION calendar_connection_counts(p_ids uuid[])
RETURNS TABLE (connection_id uuid, synced integer, pending integer, attention integer)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
  SELECT c."id",
         count(l."id") FILTER (WHERE l."status" = 'SYNCED')::int,
         count(l."id") FILTER (WHERE l."status" IN ('PENDING', 'ERROR') AND l."removal" IS NULL)::int,
         count(l."id") FILTER (WHERE l."status" IN ('CONFLICT', 'EXTERNAL_CHANGED', 'EXTERNAL_DELETED')
                                 OR (l."status" = 'ERROR' AND l."failures" >= 3))::int
  FROM "CrmCalendarConnection" c
  LEFT JOIN "CrmCalendarEventLink" l ON l."connectionId" = c."id" AND l."calendarId" = c."calendarId"
  WHERE c."id" = ANY (COALESCE(p_ids, '{}'::uuid[]))
    AND ((c."ownerUserId" = public.leads_rls_staff_user_id()
          AND c."siteId" = ANY (public.calendar_rls_staff_sites('calendar:connect')))
         OR c."siteId" = ANY (public.calendar_rls_staff_sites('calendar_admin:manage')))
  GROUP BY c."id"
$fn$;

-- A staff decision on one mapping (the connection's owner, or crm:manage on the meeting's site):
--   retry          ERROR / PENDING → due now;
--   apply_crm      CONFLICT / EXTERNAL_CHANGED → the CRM version overwrites the event;
--   keep_external  CONFLICT / EXTERNAL_CHANGED → the calendar's version is accepted as it is;
--   recreate       EXTERNAL_DELETED of a planned meeting → created again (a new event id).
-- Outcomes: 'ok', 'not_available' (not in that state), 'refused' (access, module).
CREATE FUNCTION calendar_link_decide(p_link uuid, p_action text)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  uid uuid := public.leads_rls_staff_user_id();
  l "CrmCalendarEventLink"%ROWTYPE;
  c "CrmCalendarConnection"%ROWTYPE;
  meeting_status text;
BEGIN
  IF uid IS NULL OR NOT public.platform_module_enabled('calendar_sync') THEN RETURN 'refused'; END IF;
  SELECT * INTO l FROM "CrmCalendarEventLink" x WHERE x."id" = p_link FOR UPDATE;
  IF NOT FOUND THEN RETURN 'refused'; END IF;
  SELECT * INTO c FROM "CrmCalendarConnection" x WHERE x."id" = l."connectionId";
  IF NOT ((c."ownerUserId" = uid AND c."siteId" = ANY (public.calendar_rls_user_sites(uid, 'calendar:connect')))
          OR l."siteId" = ANY (COALESCE(public.crm_rls_staff_manage_site_ids(), '{}'::uuid[]))) THEN
    RETURN 'refused';
  END IF;
  IF c."status" = 'DISCONNECTED' OR l."removal" IS NOT NULL
     OR l."status" IN ('CANCELLED', 'REMOVED') THEN
    RETURN 'not_available';
  END IF;
  SELECT m."status"::text INTO meeting_status FROM "CrmMeeting" m WHERE m."id" = l."meetingId";
  IF p_action = 'retry' AND l."status" IN ('ERROR', 'PENDING') THEN
    UPDATE "CrmCalendarEventLink" x SET "nextAttemptAt" = now(), "updatedAt" = now()
    WHERE x."id" = l."id";
  ELSIF p_action IN ('apply_crm', 'keep_external') AND l."status" IN ('CONFLICT', 'EXTERNAL_CHANGED') THEN
    UPDATE "CrmCalendarEventLink" x SET "decision" = p_action, "nextAttemptAt" = now(),
      "failures" = 0, "updatedAt" = now()
    WHERE x."id" = l."id";
  ELSIF p_action = 'recreate' AND l."status" = 'EXTERNAL_DELETED' AND meeting_status = 'PLANNED' THEN
    UPDATE "CrmCalendarEventLink" x SET "decision" = 'recreate', "generation" = x."generation" + 1,
      "externalEventId" = NULL, "externalEtag" = NULL, "externalUrl" = NULL, "syncedVersion" = NULL,
      "nextAttemptAt" = now(), "failures" = 0, "updatedAt" = now()
    WHERE x."id" = l."id";
  ELSE
    RETURN 'not_available';
  END IF;
  RETURN 'ok';
END
$fn$;

-- The mappings of one meeting, for readers of the meeting (crm:read on its site) while the module
-- is on: state, provider, the responsible connection's owner and calendar name, times and reason
-- codes. The event's web address only for the connection's owner (`mine`). No token, no address.
CREATE FUNCTION calendar_meeting_links(p_meeting uuid)
RETURNS TABLE (link_id uuid, status text, provider "CrmCalendarProvider", owner_user_id uuid,
               mine boolean, calendar_name text, external_url text, invites_sent boolean,
               last_synced_at timestamptz, last_error_code text, last_error_at timestamptz,
               next_attempt_at timestamptz, updated_at timestamptz, connection_status text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
  SELECT l."id", l."status"::text, c."provider", c."ownerUserId",
         c."ownerUserId" = public.leads_rls_staff_user_id(),
         CASE WHEN l."calendarId" = c."calendarId" THEN c."calendarName"::text END,
         CASE WHEN c."ownerUserId" = public.leads_rls_staff_user_id() THEN l."externalUrl"::text END,
         l."invitesSent", l."lastSyncedAt", l."lastErrorCode"::text, l."lastErrorAt",
         l."nextAttemptAt", l."updatedAt", c."status"::text
  FROM "CrmCalendarEventLink" l
  JOIN "CrmCalendarConnection" c ON c."id" = l."connectionId"
  WHERE l."meetingId" = p_meeting AND public.platform_module_enabled('calendar_sync')
    AND l."siteId" = ANY (COALESCE(public.crm_rls_staff_read_site_ids(), '{}'::uuid[]))
  ORDER BY (l."status" IN ('CANCELLED', 'REMOVED')), l."updatedAt" DESC, l."id"
$fn$;

-- Whether the meeting's responsible staff member can have it written to a calendar: 'ready'
-- (a live connection with a chosen calendar), 'no_calendar', 'no_connection'; nothing when the
-- session's user does not read the meeting or the module is off. One word, no data.
CREATE FUNCTION calendar_meeting_target(p_meeting uuid)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
  SELECT CASE
    WHEN c."id" IS NULL THEN 'no_connection'
    WHEN c."calendarId" IS NULL THEN 'no_calendar'
    ELSE 'ready' END
  FROM "CrmMeeting" m
  LEFT JOIN "CrmCalendarConnection" c ON c."siteId" = m."siteId" AND c."ownerUserId" = m."ownerUserId"
    AND c."status" <> 'DISCONNECTED'
  WHERE m."id" = p_meeting AND public.platform_module_enabled('calendar_sync')
    AND m."siteId" = ANY (COALESCE(public.crm_rls_staff_read_site_ids(), '{}'::uuid[]))
  LIMIT 1
$fn$;

-- =============================================================================================
-- Part 7: the synchronisation worker (no session; SECURITY DEFINER; holds the module switch)
-- =============================================================================================

-- Claims the mapping that is due longest, for `p_lease_seconds`: a write (nextAttemptAt due) or a
-- read-back check of a written event of a meeting that has not ended (nextCheckAt due). At most
-- one mapping per connection at a time (token refresh stays serial). Nothing while the module is
-- off. A connection whose owner no longer connects calendars on its site is not used (ERROR
-- owner_no_access; its mappings wait an hour). Answers the mapping, its connection (encrypted
-- tokens) and the meeting as it is now (`meeting`, JSON); the people's addresses only when
-- `p_invites` (the deployment allows invitations) and the owner switched invitations on.
CREATE FUNCTION calendar_sync_claim(p_lease_seconds integer, p_invites boolean)
RETURNS TABLE (link_id uuid, lease_token uuid, kind text, site_id uuid, connection_id uuid,
               provider "CrmCalendarProvider", address text, owner_user_id uuid,
               token_ciphertext text, calendar_id text, link_status text, generation integer,
               external_event_id text, external_etag text, synced_version integer, removal text,
               decision text, invites_sent boolean, invite boolean, meeting jsonb)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  l "CrmCalendarEventLink"%ROWTYPE;
  c "CrmCalendarConnection"%ROWTYPE;
  lease uuid := gen_random_uuid();
  is_write boolean;
  m jsonb;
  inv boolean;
BEGIN
  IF NOT public.platform_module_hold_enabled('calendar_sync') THEN RETURN; END IF;
  LOOP
    SELECT x.* INTO l FROM "CrmCalendarEventLink" x
    JOIN "CrmCalendarConnection" cx ON cx."id" = x."connectionId"
    JOIN "CrmMeeting" mx ON mx."id" = x."meetingId"
    WHERE cx."status" IN ('CONNECTED', 'ERROR')
      AND (x."leaseUntil" IS NULL OR x."leaseUntil" < now())
      AND ((x."nextAttemptAt" IS NOT NULL AND x."nextAttemptAt" <= now())
           OR (x."status" IN ('SYNCED', 'EXTERNAL_CHANGED') AND x."nextCheckAt" IS NOT NULL
               AND x."nextCheckAt" <= now() AND mx."endsAt" > now()))
      AND NOT EXISTS (SELECT 1 FROM "CrmCalendarEventLink" o
                      WHERE o."connectionId" = x."connectionId" AND o."id" <> x."id"
                        AND o."leaseUntil" > now())
    ORDER BY COALESCE(x."nextAttemptAt", x."nextCheckAt"), x."id"
    LIMIT 1 FOR UPDATE OF x SKIP LOCKED;
    IF NOT FOUND THEN RETURN; END IF;
    SELECT * INTO c FROM "CrmCalendarConnection" cx WHERE cx."id" = l."connectionId" FOR UPDATE;
    IF c."siteId" = ANY (public.calendar_rls_user_sites(c."ownerUserId", 'calendar:connect')) THEN
      EXIT;
    END IF;
    UPDATE "CrmCalendarConnection" cx SET "status" = 'ERROR', "lastErrorCode" = 'owner_no_access',
      "lastErrorAt" = now(), "updatedAt" = now()
    WHERE cx."id" = c."id";
    UPDATE "CrmCalendarEventLink" x SET
      "nextAttemptAt" = CASE WHEN x."nextAttemptAt" IS NULL THEN NULL ELSE now() + interval '1 hour' END,
      "nextCheckAt" = CASE WHEN x."nextCheckAt" IS NULL THEN NULL ELSE now() + interval '1 hour' END,
      "updatedAt" = now()
    WHERE x."connectionId" = c."id" AND x."status" NOT IN ('CANCELLED', 'REMOVED')
      AND (x."nextAttemptAt" <= now() OR x."nextCheckAt" <= now());
  END LOOP;
  is_write := l."nextAttemptAt" IS NOT NULL AND l."nextAttemptAt" <= now();
  inv := COALESCE(p_invites, false) AND c."inviteAttendees";
  SELECT jsonb_build_object(
    'id', mt."id", 'version', mt."version", 'status', mt."status"::text, 'title', mt."title",
    'description', mt."description", 'startsAt', to_jsonb(mt."startsAt"),
    'endsAt', to_jsonb(mt."endsAt"), 'location', mt."location", 'onlineUrl', mt."onlineUrl",
    'ownerUserId', mt."ownerUserId", 'reminderMinutes', mt."reminderMinutes",
    'company', (SELECT co."name" FROM "CrmCompany" co WHERE co."id" = mt."companyId"),
    'people', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'name', COALESCE(NULLIF(btrim(concat_ws(' ', p."firstName", p."lastName")), ''),
                                (SELECT ld."fullName" FROM "CrmPersonLead" pl
                                 JOIN "Lead" ld ON ld."id" = pl."leadId"
                                 WHERE pl."personId" = p."id" AND ld."anonymisedAt" IS NULL
                                 ORDER BY ld."createdAt" DESC LIMIT 1)),
               'email', CASE WHEN inv THEN COALESCE(p."email",
                                (SELECT lower(ld."email") FROM "CrmPersonLead" pl
                                 JOIN "Lead" ld ON ld."id" = pl."leadId"
                                 WHERE pl."personId" = p."id" AND ld."anonymisedAt" IS NULL
                                 ORDER BY ld."createdAt" DESC LIMIT 1)) END)
             ORDER BY mp."createdAt", p."id")
      FROM "CrmMeetingPerson" mp JOIN "CrmPerson" p ON p."id" = mp."personId"
      WHERE mp."meetingId" = mt."id"), '[]'::jsonb))
  INTO m
  FROM "CrmMeeting" mt WHERE mt."id" = l."meetingId";
  UPDATE "CrmCalendarEventLink" x SET "leaseToken" = lease,
    "leaseUntil" = now() + make_interval(secs => GREATEST(30, LEAST(p_lease_seconds, 3600)))
  WHERE x."id" = l."id";
  UPDATE "CrmCalendarConnection" cx SET "lastSyncAt" = now() WHERE cx."id" = c."id";
  RETURN QUERY SELECT l."id", lease, CASE WHEN is_write THEN 'write' ELSE 'check' END, l."siteId",
    c."id", c."provider", c."address"::text, c."ownerUserId", c."tokenCiphertext",
    l."calendarId"::text, l."status"::text, l."generation", l."externalEventId"::text,
    l."externalEtag"::text, l."syncedVersion", l."removal"::text, l."decision"::text,
    l."invitesSent", inv, m;
END
$fn$;

-- Stores refreshed tokens of the connection of a claimed mapping (the lease must still be valid).
CREATE FUNCTION calendar_sync_tokens(p_link uuid, p_lease uuid, p_ciphertext text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
BEGIN
  IF p_ciphertext IS NULL OR NOT public.platform_module_hold_enabled('calendar_sync') THEN
    RETURN false;
  END IF;
  UPDATE "CrmCalendarConnection" c SET "tokenCiphertext" = p_ciphertext, "updatedAt" = now()
  FROM "CrmCalendarEventLink" l
  WHERE l."id" = p_link AND l."leaseToken" = p_lease AND l."leaseUntil" > now()
    AND c."id" = l."connectionId" AND c."status" IN ('CONNECTED', 'ERROR');
  RETURN FOUND;
END
$fn$;

-- Ends a claimed run of a mapping with its outcome (`p_result`, JSON):
--   { "status": SYNCED|CONFLICT|EXTERNAL_CHANGED|EXTERNAL_DELETED|CANCELLED|REMOVED,
--     "eventId", "etag", "url" (present keys replace the stored ones; null clears),
--     "syncedVersion" (the meeting version written), "invitesSent", "checkSeconds" }
-- Due again at once when the meeting changed (or was cancelled) while it was written; a written
-- event is read back after `checkSeconds`. The connection's last success is stamped.
CREATE FUNCTION calendar_sync_done(p_link uuid, p_lease uuid, p_result jsonb)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  l "CrmCalendarEventLink"%ROWTYPE;
  st "CrmCalendarLinkStatus";
  synced integer;
  check_s integer := GREATEST(60, LEAST(COALESCE((p_result->>'checkSeconds')::int, 21600), 604800));
  final boolean;
BEGIN
  IF NOT public.platform_module_hold_enabled('calendar_sync') THEN RETURN false; END IF;
  SELECT * INTO l FROM "CrmCalendarEventLink" x
  WHERE x."id" = p_link AND x."leaseToken" = p_lease AND x."leaseUntil" > now() FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  st := (p_result->>'status')::"CrmCalendarLinkStatus";
  final := st IN ('CANCELLED', 'REMOVED');
  synced := CASE WHEN p_result ? 'syncedVersion' THEN (p_result->>'syncedVersion')::int
                 ELSE l."syncedVersion" END;
  UPDATE "CrmCalendarEventLink" x SET
    "status" = st,
    "externalEventId" = CASE WHEN p_result ? 'eventId' THEN p_result->>'eventId' ELSE x."externalEventId" END,
    "externalEtag" = CASE WHEN p_result ? 'etag' THEN p_result->>'etag' ELSE x."externalEtag" END,
    "externalUrl" = CASE WHEN p_result ? 'url' THEN p_result->>'url' ELSE x."externalUrl" END,
    "syncedVersion" = synced,
    "invitesSent" = COALESCE((p_result->>'invitesSent')::boolean, x."invitesSent"),
    "removal" = CASE WHEN final THEN COALESCE(x."removal", 'meeting_cancelled') ELSE x."removal" END,
    "decision" = NULL, "failures" = 0, "lastErrorCode" = NULL, "lastErrorAt" = NULL,
    "lastSyncedAt" = now(), "leaseToken" = NULL, "leaseUntil" = NULL,
    "nextAttemptAt" = CASE
      WHEN final THEN NULL
      WHEN x."removal" IS NOT NULL THEN now()
      WHEN st = 'SYNCED' AND x."wantedVersion" > COALESCE(synced, -1) THEN now()
      ELSE NULL END,
    "nextCheckAt" = CASE WHEN st IN ('SYNCED', 'EXTERNAL_CHANGED') AND x."removal" IS NULL
                         THEN now() + make_interval(secs => check_s) ELSE NULL END,
    "updatedAt" = now()
  WHERE x."id" = l."id";
  UPDATE "CrmCalendarConnection" c SET "status" = 'CONNECTED', "lastSuccessAt" = now(),
    "lastErrorCode" = NULL, "lastErrorAt" = NULL, "updatedAt" = now()
  WHERE c."id" = l."connectionId" AND c."status" IN ('CONNECTED', 'ERROR');
  RETURN true;
END
$fn$;

-- Ends a claimed run with a failure (`p_code`: a reason code). A refused grant (`p_reauth`) sets
-- the connection to REAUTH_REQUIRED (every mapping of it waits; the mapping keeps its state);
-- otherwise a write becomes ERROR, retried after `p_retry_seconds` doubled per failure in a row
-- (at most 6 hours), and a failed read-back check is tried again later without a state change.
CREATE FUNCTION calendar_sync_fail(p_link uuid, p_lease uuid, p_code text, p_reauth boolean,
                                   p_retry_seconds integer, p_check boolean)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  l "CrmCalendarEventLink"%ROWTYPE;
  code text := CASE WHEN p_code ~ '^[a-z0-9_]{1,64}$' THEN p_code ELSE 'sync_failed' END;
  delay interval;
BEGIN
  SELECT * INTO l FROM "CrmCalendarEventLink" x
  WHERE x."id" = p_link AND x."leaseToken" = p_lease FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  delay := make_interval(secs => GREATEST(60, LEAST(
    p_retry_seconds::double precision * power(2, LEAST(l."failures", 10)), 21600)));
  IF p_reauth THEN
    UPDATE "CrmCalendarEventLink" x SET "leaseToken" = NULL, "leaseUntil" = NULL,
      "lastErrorCode" = code, "lastErrorAt" = now(), "updatedAt" = now()
    WHERE x."id" = l."id";
  ELSIF p_check THEN
    UPDATE "CrmCalendarEventLink" x SET "leaseToken" = NULL, "leaseUntil" = NULL,
      "nextCheckAt" = now() + delay, "updatedAt" = now()
    WHERE x."id" = l."id";
  ELSE
    UPDATE "CrmCalendarEventLink" x SET
      "status" = CASE WHEN x."status" IN ('PENDING', 'SYNCED', 'ERROR', 'EXTERNAL_CHANGED')
                      THEN 'ERROR'::"CrmCalendarLinkStatus" ELSE x."status" END,
      "lastErrorCode" = code, "lastErrorAt" = now(), "failures" = x."failures" + 1,
      "nextAttemptAt" = now() + delay, "nextCheckAt" = NULL, "leaseToken" = NULL,
      "leaseUntil" = NULL, "updatedAt" = now()
    WHERE x."id" = l."id";
  END IF;
  UPDATE "CrmCalendarConnection" c SET
    "status" = CASE WHEN p_reauth THEN 'REAUTH_REQUIRED'::"CrmCalendarConnectionStatus"
                    ELSE 'ERROR'::"CrmCalendarConnectionStatus" END,
    "lastErrorCode" = code, "lastErrorAt" = now(),
    "version" = CASE WHEN p_reauth THEN c."version" + 1 ELSE c."version" END, "updatedAt" = now()
  WHERE c."id" = l."connectionId" AND c."status" IN ('CONNECTED', 'ERROR');
  RETURN true;
END
$fn$;

REVOKE ALL ON FUNCTION calendar_oauth_start(uuid, text, uuid, "CrmCalendarProvider", text),
  calendar_oauth_take(text), calendar_connection_connect(uuid, uuid, text, text),
  calendar_connection_secret(uuid), calendar_connection_tokens(uuid, text),
  calendar_connection_reauth(uuid, text),
  calendar_connection_settings(uuid, integer, text, text, boolean),
  calendar_connection_disconnect(uuid), calendar_connection_counts(uuid[]),
  calendar_link_decide(uuid, text), calendar_meeting_links(uuid), calendar_meeting_target(uuid),
  calendar_sync_claim(integer, boolean), calendar_sync_tokens(uuid, uuid, text),
  calendar_sync_done(uuid, uuid, jsonb),
  calendar_sync_fail(uuid, uuid, text, boolean, integer, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION calendar_oauth_start(uuid, text, uuid, "CrmCalendarProvider", text),
  calendar_oauth_take(text), calendar_connection_connect(uuid, uuid, text, text),
  calendar_connection_secret(uuid), calendar_connection_tokens(uuid, text),
  calendar_connection_reauth(uuid, text),
  calendar_connection_settings(uuid, integer, text, text, boolean),
  calendar_connection_disconnect(uuid), calendar_connection_counts(uuid[]),
  calendar_link_decide(uuid, text), calendar_meeting_links(uuid), calendar_meeting_target(uuid),
  calendar_sync_claim(integer, boolean), calendar_sync_tokens(uuid, uuid, text),
  calendar_sync_done(uuid, uuid, jsonb),
  calendar_sync_fail(uuid, uuid, text, boolean, integer, boolean) TO dp_app;

-- =============================================================================================
-- Part 8: privileges and row-level security
-- =============================================================================================

-- dp_app got every table privilege through the default privileges (ADR-012A). Everything here is
-- written by the functions above; connections are read without their tokens, mappings without
-- their etag and lease.
REVOKE ALL ON TABLE "CrmCalendarConnection", "CrmCalendarOAuthState", "CrmCalendarEventLink"
  FROM dp_app;
GRANT SELECT ("id", "siteId", "provider", "address", "ownerUserId", "status", "calendarId",
  "calendarName", "inviteAttendees", "lastSyncAt", "lastSuccessAt", "lastErrorCode",
  "lastErrorAt", "connectedAt", "disconnectedAt", "disconnectedById", "version", "createdAt",
  "updatedAt")
  ON TABLE "CrmCalendarConnection" TO dp_app;
GRANT SELECT ("id", "siteId", "meetingId", "connectionId", "calendarId", "status", "generation",
  "externalEventId", "wantedVersion", "syncedVersion", "removal", "decision", "invitesSent",
  "lastSyncedAt", "lastErrorCode", "lastErrorAt", "failures", "nextAttemptAt", "nextCheckAt",
  "createdAt", "updatedAt")
  ON TABLE "CrmCalendarEventLink" TO dp_app;

ALTER TABLE "CrmCalendarConnection" ENABLE ROW LEVEL SECURITY;
CREATE POLICY crm_calendar_connection_staff_read ON "CrmCalendarConnection" FOR SELECT TO dp_app
  USING (("ownerUserId" = (SELECT leads_rls_staff_user_id())
          AND "siteId" = ANY (COALESCE((SELECT calendar_rls_staff_sites('calendar:connect')), '{}'::uuid[])))
         OR "siteId" = ANY (COALESCE((SELECT calendar_rls_staff_sites('calendar_admin:manage')), '{}'::uuid[])));

ALTER TABLE "CrmCalendarOAuthState" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "CrmCalendarEventLink" ENABLE ROW LEVEL SECURITY;
CREATE POLICY crm_calendar_event_link_staff_read ON "CrmCalendarEventLink" FOR SELECT TO dp_app
  USING ((SELECT calendar_rls_module_on())
         AND "siteId" = ANY (COALESCE((SELECT crm_rls_staff_read_site_ids()), '{}'::uuid[])));
