-- CRM-6 (DP-338, ADR-032 D15): the optional automatic e-mail integration, OFF by default.
--
-- Runs as dp_owner (ADR-012A). Additive: one catalogue row and its platform switch (OFF), five
-- tables, checks, functions, one trigger and policies; no existing column, row or function changes.
--
--   1. "FeatureModule" row "email_tracking" (optional, platform-wide like the AI Center, DP-287)
--      and its "PlatformModuleState" row, OFF. Only the system owner switches it (Owner Console).
--      iam sync keeps name and description aligned with src/iam/catalog.ts.
--   2. Tables: "CrmMailbox" (a staff member's connected Gmail / Microsoft 365 mailbox of a site;
--      encrypted tokens), "CrmMailboxOAuthState" (a consent in progress: hashed state, encrypted
--      PKCE verifier, 10 minutes, used once), "CrmEmailMessage" (a synchronised e-mail, once per
--      site and Message-ID), "CrmEmailMailboxMessage" (where it was found; the provider id is
--      unique per mailbox, so nothing is imported twice) and "CrmEmailLink" (an e-mail linked to a
--      person or company, or suggested for one).
--   3. Who may do what (email_rls_user_sites): the four permissions of the module (email:read,
--      email:link, mailbox:connect, email_admin:manage) answer NO site while the module is off, so the
--      database refuses the whole area with the switch, whatever the API does.
--      - A mailbox is seen by its owner (mailbox:connect on its site) and by mailbox managers of
--        the site (email_admin:manage: status only, never its messages). Nobody reads the tokens
--        (no column privilege for dp_app).
--      - A message is seen in the CRM by staff with email:read and crm:read on its site once it
--        is linked to a person or company (confirmed). Unlinked messages and suggestions are seen
--        only by the owner of a mailbox the message was found in (the review list).
--      - Staff with email:link and crm:manage set, confirm and remove links of the messages they
--        see; the guard stamps them as actor (reason STAFF).
--   4. Every other write is a SECURITY DEFINER function: OAuth start/take, connect, disconnect
--      (staff session), and the worker's claim / store / tokens / fail (no session; each holds the
--      module switch, DP-287 platform_module_hold_enabled, so nothing is synchronised once the
--      owner has switched the module off). The store keeps only messages that concern the site's
--      CRM (an address of a person, a lead or a company, a company's website domain, or a reply
--      in a conversation already stored) and links only unambiguous matches.
--   5. Retention: none is invented here (DP-340 decides). Disconnecting or switching off keeps
--      every stored message.
--
-- Tested in test/integration/leads.int.test.ts (CRM-6 block) and db-roles.int.test.ts.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'platform_module_hold_enabled') THEN
    RAISE EXCEPTION 'CRM-6: migration 20261216090000_dp_287_ai_platform_gate must be applied first';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'crm_rls_staff_read_site_ids') THEN
    RAISE EXCEPTION 'CRM-6: migration 20261224090000_crm_1_companies must be applied first';
  END IF;
END $$;

-- =============================================================================================
-- Part 1: the module and its switch (OFF)
-- =============================================================================================

INSERT INTO "FeatureModule" ("id", "key", "name", "description", "isCore", "createdAt", "updatedAt")
VALUES (gen_random_uuid(), 'email_tracking', 'E-mail integration',
        'Gmail and Microsoft 365 mailboxes synchronised into the CRM (optional; switched platform-wide by the system owner)',
        false, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT ("key") DO NOTHING;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "FeatureModule" WHERE "key" = 'email_tracking' AND "isCore") THEN
    RAISE EXCEPTION 'CRM-6: module "email_tracking" exists as a core module';
  END IF;
  IF EXISTS (SELECT 1 FROM "ModuleConfiguration" c JOIN "FeatureModule" f ON f."id" = c."moduleId"
             WHERE f."key" = 'email_tracking') THEN
    RAISE EXCEPTION 'CRM-6: module "email_tracking" has per-site rows; it is switched platform-wide';
  END IF;
END $$;

INSERT INTO "PlatformModuleState" ("moduleKey", "enabled", "reason")
VALUES ('email_tracking', false, 'CRM-6: off by default (ADR-032 D9, D15)');

-- The catalogue's customer-data resources (F1-001B list, kept equal to src/iam/catalog.ts by a
-- unit test): the module's permissions concern customer e-mail, so its roles are customer-data
-- roles (only the retired DP-076 request workflow reads this list).
CREATE OR REPLACE FUNCTION iam_customer_data_resources() RETURNS text[] LANGUAGE sql IMMUTABLE AS $fn$
  SELECT ARRAY['crm', 'email', 'lead', 'mailbox', 'membership']
$fn$;

-- =============================================================================================
-- Part 2: tables (Prisma DDL)
-- =============================================================================================

-- CreateEnum
CREATE TYPE "CrmMailboxProvider" AS ENUM ('GMAIL', 'MICROSOFT');

-- CreateEnum
CREATE TYPE "CrmMailboxStatus" AS ENUM ('CONNECTED', 'ERROR', 'REAUTH_REQUIRED', 'DISCONNECTED');

-- CreateEnum
CREATE TYPE "CrmEmailLinkReason" AS ENUM ('PERSON_EMAIL', 'COMPANY_EMAIL', 'AMBIGUOUS', 'COMPANY_DOMAIN', 'THREAD', 'STAFF');

-- CreateTable
CREATE TABLE "CrmMailbox" (
    "id" UUID NOT NULL,
    "siteId" UUID NOT NULL,
    "provider" "CrmMailboxProvider" NOT NULL,
    "address" VARCHAR(254) NOT NULL,
    "ownerUserId" UUID NOT NULL,
    "status" "CrmMailboxStatus" NOT NULL DEFAULT 'CONNECTED',
    "tokenCiphertext" TEXT,
    "syncCursor" VARCHAR(8000),
    "lastSyncAt" TIMESTAMPTZ(3),
    "lastSuccessAt" TIMESTAMPTZ(3),
    "lastErrorCode" VARCHAR(64),
    "lastErrorAt" TIMESTAMPTZ(3),
    "failures" INTEGER NOT NULL DEFAULT 0,
    "nextSyncAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leaseToken" UUID,
    "leaseUntil" TIMESTAMPTZ(3),
    "messagesStored" INTEGER NOT NULL DEFAULT 0,
    "connectedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "disconnectedAt" TIMESTAMPTZ(3),
    "disconnectedById" UUID,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmMailbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmMailboxOAuthState" (
    "id" UUID NOT NULL,
    "stateHash" CHAR(64) NOT NULL,
    "userId" UUID NOT NULL,
    "siteId" UUID NOT NULL,
    "provider" "CrmMailboxProvider" NOT NULL,
    "verifierCiphertext" TEXT NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "usedAt" TIMESTAMPTZ(3),
    "mailboxId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmMailboxOAuthState_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmEmailMessage" (
    "id" UUID NOT NULL,
    "siteId" UUID NOT NULL,
    "internetMessageId" VARCHAR(998),
    "threadKey" VARCHAR(400) NOT NULL,
    "subject" VARCHAR(998) NOT NULL,
    "fromAddress" VARCHAR(320) NOT NULL,
    "fromName" VARCHAR(320),
    "toAddresses" TEXT[],
    "ccAddresses" TEXT[],
    "sentAt" TIMESTAMPTZ(3) NOT NULL,
    "bodyText" TEXT NOT NULL,
    "bodyHtml" TEXT,
    "attachments" JSONB NOT NULL,
    "duplicateOfActivityId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmEmailMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmEmailMailboxMessage" (
    "mailboxId" UUID NOT NULL,
    "providerMessageId" VARCHAR(400) NOT NULL,
    "messageId" UUID NOT NULL,
    "siteId" UUID NOT NULL,
    "providerThreadId" VARCHAR(400),
    "direction" "CrmEmailDirection" NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmEmailMailboxMessage_pkey" PRIMARY KEY ("mailboxId","providerMessageId")
);

-- CreateTable
CREATE TABLE "CrmEmailLink" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "siteId" UUID NOT NULL,
    "messageId" UUID NOT NULL,
    "personId" UUID,
    "companyId" UUID,
    "confirmed" BOOLEAN NOT NULL,
    "reason" "CrmEmailLinkReason" NOT NULL,
    "matchedAddress" VARCHAR(320),
    "actorUserId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmEmailLink_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CrmMailbox_siteId_provider_address_idx" ON "CrmMailbox"("siteId", "provider", "address");

-- CreateIndex
CREATE INDEX "CrmMailbox_ownerUserId_idx" ON "CrmMailbox"("ownerUserId");

-- CreateIndex
CREATE INDEX "CrmMailbox_disconnectedById_idx" ON "CrmMailbox"("disconnectedById");

-- CreateIndex
CREATE INDEX "CrmMailbox_status_nextSyncAt_idx" ON "CrmMailbox"("status", "nextSyncAt");

-- CreateIndex
CREATE UNIQUE INDEX "CrmMailbox_id_siteId_key" ON "CrmMailbox"("id", "siteId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmMailboxOAuthState_stateHash_key" ON "CrmMailboxOAuthState"("stateHash");

-- CreateIndex
CREATE INDEX "CrmMailboxOAuthState_userId_idx" ON "CrmMailboxOAuthState"("userId");

-- CreateIndex
CREATE INDEX "CrmMailboxOAuthState_expiresAt_idx" ON "CrmMailboxOAuthState"("expiresAt");

-- CreateIndex
CREATE INDEX "CrmEmailMessage_siteId_threadKey_sentAt_idx" ON "CrmEmailMessage"("siteId", "threadKey", "sentAt");

-- CreateIndex
CREATE INDEX "CrmEmailMessage_siteId_sentAt_idx" ON "CrmEmailMessage"("siteId", "sentAt");

-- CreateIndex
CREATE INDEX "CrmEmailMessage_duplicateOfActivityId_idx" ON "CrmEmailMessage"("duplicateOfActivityId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmEmailMessage_id_siteId_key" ON "CrmEmailMessage"("id", "siteId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmEmailMessage_siteId_internetMessageId_key" ON "CrmEmailMessage"("siteId", "internetMessageId");

-- CreateIndex
CREATE INDEX "CrmEmailMailboxMessage_messageId_siteId_idx" ON "CrmEmailMailboxMessage"("messageId", "siteId");

-- CreateIndex
CREATE INDEX "CrmEmailMailboxMessage_siteId_idx" ON "CrmEmailMailboxMessage"("siteId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmEmailMailboxMessage_mailboxId_messageId_key" ON "CrmEmailMailboxMessage"("mailboxId", "messageId");

-- CreateIndex
CREATE INDEX "CrmEmailLink_siteId_personId_confirmed_idx" ON "CrmEmailLink"("siteId", "personId", "confirmed");

-- CreateIndex
CREATE INDEX "CrmEmailLink_siteId_companyId_confirmed_idx" ON "CrmEmailLink"("siteId", "companyId", "confirmed");

-- CreateIndex
CREATE INDEX "CrmEmailLink_personId_siteId_idx" ON "CrmEmailLink"("personId", "siteId");

-- CreateIndex
CREATE INDEX "CrmEmailLink_companyId_siteId_idx" ON "CrmEmailLink"("companyId", "siteId");

-- CreateIndex
CREATE INDEX "CrmEmailLink_messageId_siteId_idx" ON "CrmEmailLink"("messageId", "siteId");

-- CreateIndex
CREATE INDEX "CrmEmailLink_actorUserId_idx" ON "CrmEmailLink"("actorUserId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmEmailLink_messageId_personId_key" ON "CrmEmailLink"("messageId", "personId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmEmailLink_messageId_companyId_key" ON "CrmEmailLink"("messageId", "companyId");

-- AddForeignKey
ALTER TABLE "CrmMailbox" ADD CONSTRAINT "CrmMailbox_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmMailbox" ADD CONSTRAINT "CrmMailbox_ownerUserId_fkey" FOREIGN KEY ("ownerUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmMailbox" ADD CONSTRAINT "CrmMailbox_disconnectedById_fkey" FOREIGN KEY ("disconnectedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmMailboxOAuthState" ADD CONSTRAINT "CrmMailboxOAuthState_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmEmailMessage" ADD CONSTRAINT "CrmEmailMessage_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmEmailMessage" ADD CONSTRAINT "CrmEmailMessage_duplicateOfActivityId_fkey" FOREIGN KEY ("duplicateOfActivityId") REFERENCES "CrmActivity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmEmailMailboxMessage" ADD CONSTRAINT "CrmEmailMailboxMessage_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmEmailMailboxMessage" ADD CONSTRAINT "CrmEmailMailboxMessage_mailboxId_siteId_fkey" FOREIGN KEY ("mailboxId", "siteId") REFERENCES "CrmMailbox"("id", "siteId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmEmailMailboxMessage" ADD CONSTRAINT "CrmEmailMailboxMessage_messageId_siteId_fkey" FOREIGN KEY ("messageId", "siteId") REFERENCES "CrmEmailMessage"("id", "siteId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmEmailLink" ADD CONSTRAINT "CrmEmailLink_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmEmailLink" ADD CONSTRAINT "CrmEmailLink_messageId_siteId_fkey" FOREIGN KEY ("messageId", "siteId") REFERENCES "CrmEmailMessage"("id", "siteId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmEmailLink" ADD CONSTRAINT "CrmEmailLink_personId_siteId_fkey" FOREIGN KEY ("personId", "siteId") REFERENCES "CrmPerson"("id", "siteId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmEmailLink" ADD CONSTRAINT "CrmEmailLink_companyId_siteId_fkey" FOREIGN KEY ("companyId", "siteId") REFERENCES "CrmCompany"("id", "siteId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmEmailLink" ADD CONSTRAINT "CrmEmailLink_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- =============================================================================================
-- Part 3: checks
-- =============================================================================================

ALTER TABLE "CrmMailbox"
  ADD CONSTRAINT "CrmMailbox_address" CHECK ("address" = lower("address") AND "address" ~ '^[^@\s]+@[^@\s]+$'),
  ADD CONSTRAINT "CrmMailbox_tokens" CHECK (("status" = 'DISCONNECTED') = ("tokenCiphertext" IS NULL)),
  ADD CONSTRAINT "CrmMailbox_disconnected" CHECK (("status" = 'DISCONNECTED') = ("disconnectedAt" IS NOT NULL)),
  ADD CONSTRAINT "CrmMailbox_counts" CHECK ("failures" >= 0 AND "messagesStored" >= 0 AND "version" >= 0),
  ADD CONSTRAINT "CrmMailbox_error" CHECK ("lastErrorCode" IS NULL OR "lastErrorCode" ~ '^[a-z0-9_]{1,64}$');

ALTER TABLE "CrmMailboxOAuthState"
  ADD CONSTRAINT "CrmMailboxOAuthState_hash" CHECK ("stateHash" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "CrmMailboxOAuthState_expiry" CHECK ("expiresAt" > "createdAt");

ALTER TABLE "CrmEmailMessage"
  ADD CONSTRAINT "CrmEmailMessage_message_id" CHECK ("internetMessageId" IS NULL OR "internetMessageId" = lower("internetMessageId")),
  ADD CONSTRAINT "CrmEmailMessage_from" CHECK ("fromAddress" = lower("fromAddress")),
  ADD CONSTRAINT "CrmEmailMessage_recipients" CHECK (
    "toAddresses" IS NOT NULL AND "ccAddresses" IS NOT NULL
    AND cardinality("toAddresses") <= 500 AND cardinality("ccAddresses") <= 500),
  ADD CONSTRAINT "CrmEmailMessage_text" CHECK (char_length("bodyText") <= 200000),
  ADD CONSTRAINT "CrmEmailMessage_html" CHECK ("bodyHtml" IS NULL OR char_length("bodyHtml") <= 1000000),
  ADD CONSTRAINT "CrmEmailMessage_attachments" CHECK (
    jsonb_typeof("attachments") = 'array' AND jsonb_array_length("attachments") <= 100);

-- A link names a person or a company (one row each); a suggestion is never shown as a link, and
-- staff confirmation turns it into a STAFF link.
ALTER TABLE "CrmEmailLink"
  ADD CONSTRAINT "CrmEmailLink_target" CHECK (("personId" IS NULL) <> ("companyId" IS NULL)),
  ADD CONSTRAINT "CrmEmailLink_confirmed" CHECK ("confirmed" = ("reason" NOT IN ('AMBIGUOUS', 'COMPANY_DOMAIN'))),
  ADD CONSTRAINT "CrmEmailLink_actor" CHECK (("reason" = 'STAFF') = ("actorUserId" IS NOT NULL));

-- =============================================================================================
-- Part 4: who may do what (SECURITY DEFINER; ids and booleans only)
-- =============================================================================================

-- The sites where `uid` holds one of the module's permissions; none while the module is off.
-- Same rule as leads_rls_user_lead_sites (DP-041): an ACTIVE staff user, the system owner on every
-- site, else a live role assignment (platform-wide, or on a site with an ACTIVE membership).
CREATE FUNCTION email_rls_user_sites(uid uuid, permission text) RETURNS uuid[]
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
BEGIN
  IF uid IS NULL OR permission IS NULL
     OR permission NOT IN ('email:read', 'email:link', 'mailbox:connect', 'email_admin:manage') THEN
    RETURN '{}'::uuid[];
  END IF;
  IF NOT public.platform_module_enabled('email_tracking') THEN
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
CREATE FUNCTION email_rls_staff_sites(permission text) RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
  SELECT public.email_rls_user_sites(public.leads_rls_staff_user_id(), permission)
$fn$;

-- Whether a message is linked (confirmed) to a CRM record: one boolean, no data.
CREATE FUNCTION email_rls_has_confirmed_link(p_message uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
  SELECT EXISTS (SELECT 1 FROM "CrmEmailLink" l WHERE l."messageId" = p_message AND l."confirmed")
$fn$;

-- Whether the session's user owns the mailbox (and still connects mailboxes on its site).
CREATE FUNCTION email_rls_mailbox_is_mine(p_mailbox uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
  SELECT EXISTS (
    SELECT 1 FROM "CrmMailbox" b
    WHERE b."id" = p_mailbox AND b."ownerUserId" = public.leads_rls_staff_user_id()
      AND b."siteId" = ANY (public.email_rls_staff_sites('mailbox:connect')))
$fn$;

-- Whether the message was found in a mailbox of the session's user (the review list).
CREATE FUNCTION email_rls_in_own_mailbox(p_message uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
  SELECT EXISTS (
    SELECT 1 FROM "CrmEmailMailboxMessage" mm
    JOIN "CrmMailbox" b ON b."id" = mm."mailboxId"
    WHERE mm."messageId" = p_message AND b."ownerUserId" = public.leads_rls_staff_user_id()
      AND b."siteId" = ANY (public.email_rls_staff_sites('mailbox:connect')))
$fn$;

REVOKE ALL ON FUNCTION email_rls_user_sites(uuid, text), email_rls_staff_sites(text),
  email_rls_has_confirmed_link(uuid), email_rls_mailbox_is_mine(uuid),
  email_rls_in_own_mailbox(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION email_rls_staff_sites(text), email_rls_has_confirmed_link(uuid),
  email_rls_mailbox_is_mine(uuid), email_rls_in_own_mailbox(uuid) TO dp_app;

-- The host of a company website without "www." (lower case), or null: the same rule as
-- websiteDomain() in crm-people.service.ts. Free-mail domains are never a company's domain.
CREATE FUNCTION email_free_mail_domain(domain text) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT COALESCE(domain ~ '^(gmail|googlemail|outlook|hotmail|live|msn|yahoo|ymail|icloud|me|mac|aol|gmx|web|proton|protonmail|yandex|mail|zoho|hey|fastmail)\.', true)
$fn$;

CREATE FUNCTION email_website_domain(website text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT CASE WHEN h LIKE '%.%' AND NOT public.email_free_mail_domain(h) THEN h END
  FROM (SELECT regexp_replace(lower(substring(website FROM '^[Hh][Tt][Tt][Pp][Ss]?://([^/:?#[:space:]]+)')),
                              '^www\.', '') AS h) x
$fn$;

-- =============================================================================================
-- Part 5: the link guard (staff writes)
-- =============================================================================================

-- Staff (dp_app) set links only as themselves (reason STAFF, confirmed) and only confirm a
-- suggestion on update; the sync (SECURITY DEFINER, dp_owner) writes its own reasons. Times are
-- stamped here.
CREATE FUNCTION crm_email_link_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $fn$
BEGIN
  IF current_user = 'dp_app' THEN
    NEW."actorUserId" := public.leads_rls_staff_user_id();
    IF NEW."actorUserId" IS NULL THEN
      RAISE EXCEPTION 'e-mail links: staff session required' USING ERRCODE = 'insufficient_privilege';
    END IF;
    NEW."reason" := 'STAFF';
    NEW."confirmed" := true;
    NEW."matchedAddress" := CASE WHEN TG_OP = 'UPDATE' THEN OLD."matchedAddress" END;
    IF TG_OP = 'UPDATE' AND (NEW."messageId" IS DISTINCT FROM OLD."messageId"
        OR NEW."siteId" IS DISTINCT FROM OLD."siteId"
        OR NEW."personId" IS DISTINCT FROM OLD."personId"
        OR NEW."companyId" IS DISTINCT FROM OLD."companyId") THEN
      RAISE EXCEPTION 'e-mail links: a link is confirmed or removed, never moved' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    NEW."createdAt" := OLD."createdAt";
  ELSE
    NEW."createdAt" := CURRENT_TIMESTAMP;
  END IF;
  NEW."updatedAt" := CURRENT_TIMESTAMP;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER "CrmEmailLink_guard" BEFORE INSERT OR UPDATE ON "CrmEmailLink"
  FOR EACH ROW EXECUTE FUNCTION crm_email_link_guard();

-- =============================================================================================
-- Part 6: connecting and disconnecting (staff session; SECURITY DEFINER)
-- =============================================================================================

-- Starts a consent for the session's user on a site where they connect mailboxes: stores the
-- state's hash and the encrypted PKCE verifier for 10 minutes; at most 5 open (unused, unexpired)
-- ones per user. Used and expired states stay as inert rows (nothing reads them). Answers true
-- when stored.
CREATE FUNCTION email_oauth_start(p_id uuid, p_state_hash text, p_site uuid,
                                  p_provider "CrmMailboxProvider", p_verifier text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  uid uuid := public.leads_rls_staff_user_id();
BEGIN
  IF uid IS NULL OR p_site IS NULL OR NOT (p_site = ANY (public.email_rls_user_sites(uid, 'mailbox:connect'))) THEN
    RETURN false;
  END IF;
  IF (SELECT count(*) FROM "CrmMailboxOAuthState" s
      WHERE s."userId" = uid AND s."usedAt" IS NULL AND s."expiresAt" > now()) >= 5 THEN
    RETURN false;
  END IF;
  INSERT INTO "CrmMailboxOAuthState" ("id", "stateHash", "userId", "siteId", "provider",
                                      "verifierCiphertext", "expiresAt")
  VALUES (p_id, p_state_hash, uid, p_site, p_provider, p_verifier, now() + interval '10 minutes');
  RETURN true;
END
$fn$;

-- Takes (uses up) an open consent of the session's user: its id, site, provider and encrypted
-- verifier. Nothing for an unknown, expired, used or someone else's state.
CREATE FUNCTION email_oauth_take(p_state_hash text)
RETURNS TABLE (state_id uuid, site_id uuid, provider "CrmMailboxProvider", verifier text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  uid uuid := public.leads_rls_staff_user_id();
BEGIN
  IF uid IS NULL THEN RETURN; END IF;
  RETURN QUERY
  UPDATE "CrmMailboxOAuthState" s SET "usedAt" = now()
  WHERE s."stateHash" = p_state_hash AND s."userId" = uid AND s."usedAt" IS NULL
    AND s."expiresAt" > now()
    AND s."siteId" = ANY (public.email_rls_user_sites(uid, 'mailbox:connect'))
  RETURNING s."id", s."siteId", s."provider", s."verifierCiphertext";
END
$fn$;

-- Finishes a consent taken in the last 10 minutes by the session's user: creates the mailbox, or
-- reconnects the user's own mailbox of that address (keeping its messages). Outcomes:
-- 'connected', 'reconnected', 'taken' (another staff member's connected mailbox has the
-- address), 'refused' (state, access or module).
CREATE FUNCTION email_mailbox_connect(p_state uuid, p_new_id uuid, p_address text, p_ciphertext text)
RETURNS TABLE (mailbox_id uuid, outcome text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  uid uuid := public.leads_rls_staff_user_id();
  st "CrmMailboxOAuthState"%ROWTYPE;
  existing "CrmMailbox"%ROWTYPE;
  addr text := lower(btrim(p_address));
BEGIN
  SELECT * INTO st FROM "CrmMailboxOAuthState" s
  WHERE s."id" = p_state AND s."userId" = uid AND s."usedAt" IS NOT NULL
    AND s."usedAt" > now() - interval '10 minutes' AND s."mailboxId" IS NULL
  FOR UPDATE;
  IF NOT FOUND OR uid IS NULL OR p_ciphertext IS NULL OR addr !~ '^[^@\s]+@[^@\s]+$'
     OR NOT (st."siteId" = ANY (public.email_rls_user_sites(uid, 'mailbox:connect'))) THEN
    RETURN QUERY SELECT NULL::uuid, 'refused'::text;
    RETURN;
  END IF;
  -- One connected mailbox per site, provider and address (serialised per address).
  PERFORM pg_advisory_xact_lock(338, hashtext(st."siteId"::text || '|' || st."provider"::text || '|' || addr));
  SELECT * INTO existing FROM "CrmMailbox" b
  WHERE b."siteId" = st."siteId" AND b."provider" = st."provider" AND b."address" = addr
    AND b."status" <> 'DISCONNECTED'
  FOR UPDATE;
  IF FOUND AND existing."ownerUserId" <> uid THEN
    RETURN QUERY SELECT NULL::uuid, 'taken'::text;
    RETURN;
  END IF;
  IF NOT FOUND THEN
    -- The user's own disconnected mailbox of that address comes back with its messages.
    SELECT * INTO existing FROM "CrmMailbox" b
    WHERE b."siteId" = st."siteId" AND b."provider" = st."provider" AND b."address" = addr
      AND b."ownerUserId" = uid
    ORDER BY b."disconnectedAt" DESC NULLS FIRST LIMIT 1
    FOR UPDATE;
  END IF;
  IF FOUND THEN
    UPDATE "CrmMailbox" b SET "status" = 'CONNECTED', "tokenCiphertext" = p_ciphertext,
      "lastErrorCode" = NULL, "lastErrorAt" = NULL, "failures" = 0, "nextSyncAt" = now(),
      "leaseToken" = NULL, "leaseUntil" = NULL, "connectedAt" = now(), "disconnectedAt" = NULL,
      "disconnectedById" = NULL, "version" = b."version" + 1, "updatedAt" = now()
    WHERE b."id" = existing."id";
    UPDATE "CrmMailboxOAuthState" SET "mailboxId" = existing."id" WHERE "id" = st."id";
    RETURN QUERY SELECT existing."id", 'reconnected'::text;
    RETURN;
  END IF;
  INSERT INTO "CrmMailbox" ("id", "siteId", "provider", "address", "ownerUserId", "status",
                            "tokenCiphertext")
  VALUES (p_new_id, st."siteId", st."provider", addr, uid, 'CONNECTED', p_ciphertext);
  UPDATE "CrmMailboxOAuthState" SET "mailboxId" = p_new_id WHERE "id" = st."id";
  RETURN QUERY SELECT p_new_id, 'connected'::text;
END
$fn$;

-- Disconnects a mailbox: its owner (mailbox:connect) or a mailbox manager of its site. The tokens
-- are removed here and handed back once (still encrypted) so the API can revoke the grant at the
-- provider; the messages stay. Nothing for a mailbox the user may not disconnect.
CREATE FUNCTION email_mailbox_disconnect(p_mailbox uuid)
RETURNS TABLE (site_id uuid, provider "CrmMailboxProvider", address text, owner_user_id uuid,
               token_ciphertext text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  uid uuid := public.leads_rls_staff_user_id();
  b "CrmMailbox"%ROWTYPE;
BEGIN
  IF uid IS NULL THEN RETURN; END IF;
  SELECT * INTO b FROM "CrmMailbox" x WHERE x."id" = p_mailbox AND x."status" <> 'DISCONNECTED' FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  IF NOT ((b."ownerUserId" = uid AND b."siteId" = ANY (public.email_rls_user_sites(uid, 'mailbox:connect')))
          OR b."siteId" = ANY (public.email_rls_user_sites(uid, 'email_admin:manage'))) THEN
    RETURN;
  END IF;
  UPDATE "CrmMailbox" x SET "status" = 'DISCONNECTED', "tokenCiphertext" = NULL, "syncCursor" = NULL,
    "leaseToken" = NULL, "leaseUntil" = NULL, "disconnectedAt" = now(), "disconnectedById" = uid,
    "version" = x."version" + 1, "updatedAt" = now()
  WHERE x."id" = b."id";
  RETURN QUERY SELECT b."siteId", b."provider", b."address"::text, b."ownerUserId", b."tokenCiphertext";
END
$fn$;

-- =============================================================================================
-- Part 7: the synchronisation worker (no session; SECURITY DEFINER; holds the module switch)
-- =============================================================================================

-- Claims the mailbox that is due longest (CONNECTED or ERROR, lease free) for `p_lease_seconds`.
-- Nothing while the module is off. A mailbox whose owner no longer connects mailboxes on its site
-- is not synchronised (ERROR owner_no_access, checked again in an hour).
CREATE FUNCTION email_sync_claim(p_lease_seconds integer)
RETURNS TABLE (mailbox_id uuid, site_id uuid, provider "CrmMailboxProvider", address text,
               owner_user_id uuid, token_ciphertext text, sync_cursor text, lease_token uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  b "CrmMailbox"%ROWTYPE;
  lease uuid := gen_random_uuid();
BEGIN
  IF NOT public.platform_module_hold_enabled('email_tracking') THEN RETURN; END IF;
  LOOP
    SELECT * INTO b FROM "CrmMailbox" x
    WHERE x."status" IN ('CONNECTED', 'ERROR') AND x."nextSyncAt" <= now()
      AND (x."leaseUntil" IS NULL OR x."leaseUntil" < now())
    ORDER BY x."nextSyncAt", x."id"
    LIMIT 1 FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN RETURN; END IF;
    IF b."siteId" = ANY (public.email_rls_user_sites(b."ownerUserId", 'mailbox:connect')) THEN
      EXIT;
    END IF;
    UPDATE "CrmMailbox" x SET "status" = 'ERROR', "lastErrorCode" = 'owner_no_access',
      "lastErrorAt" = now(), "nextSyncAt" = now() + interval '1 hour', "updatedAt" = now()
    WHERE x."id" = b."id";
  END LOOP;
  UPDATE "CrmMailbox" x SET "leaseToken" = lease,
    "leaseUntil" = now() + make_interval(secs => GREATEST(30, LEAST(p_lease_seconds, 3600))),
    "lastSyncAt" = now(), "updatedAt" = now()
  WHERE x."id" = b."id";
  RETURN QUERY SELECT b."id", b."siteId", b."provider", b."address"::text, b."ownerUserId",
                      b."tokenCiphertext", b."syncCursor"::text, lease;
END
$fn$;

-- Stores refreshed tokens of a claimed mailbox (the lease must still be valid).
CREATE FUNCTION email_sync_tokens(p_mailbox uuid, p_lease uuid, p_ciphertext text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
BEGIN
  IF p_ciphertext IS NULL OR NOT public.platform_module_hold_enabled('email_tracking') THEN
    RETURN false;
  END IF;
  UPDATE "CrmMailbox" x SET "tokenCiphertext" = p_ciphertext, "updatedAt" = now()
  WHERE x."id" = p_mailbox AND x."leaseToken" = p_lease AND x."leaseUntil" > now()
    AND x."status" IN ('CONNECTED', 'ERROR');
  RETURN FOUND;
END
$fn$;

-- Ends a claimed run with a failure: ERROR (retried after `p_retry_seconds`, doubled per failure
-- in a row, at most 6 hours) or REAUTH_REQUIRED (the provider refused the grant: waits for the
-- owner). `p_code` is a reason code.
CREATE FUNCTION email_sync_fail(p_mailbox uuid, p_lease uuid, p_code text, p_reauth boolean,
                                p_retry_seconds integer)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
BEGIN
  UPDATE "CrmMailbox" x SET
    "status" = CASE WHEN p_reauth THEN 'REAUTH_REQUIRED'::"CrmMailboxStatus" ELSE 'ERROR'::"CrmMailboxStatus" END,
    "lastErrorCode" = CASE WHEN p_code ~ '^[a-z0-9_]{1,64}$' THEN p_code ELSE 'sync_failed' END,
    "lastErrorAt" = now(), "failures" = x."failures" + 1,
    -- Back-off: the retry time doubles with every failure in a row (at most 6 hours).
    "nextSyncAt" = now() + make_interval(secs => GREATEST(60, LEAST(
      p_retry_seconds::double precision * power(2, LEAST(x."failures", 10)), 21600))),
    "leaseToken" = NULL, "leaseUntil" = NULL, "updatedAt" = now()
  WHERE x."id" = p_mailbox AND x."leaseToken" = p_lease AND x."status" IN ('CONNECTED', 'ERROR');
  RETURN FOUND;
END
$fn$;

-- Stores one page of a claimed mailbox's messages and its new sync position, in one transaction
-- that holds the module switch. Each element of `p_messages`:
--   { "providerMessageId", "providerThreadId", "internetMessageId", "subject", "fromAddress",
--     "fromName", "to": [..], "cc": [..], "sentAt", "direction": INBOUND|OUTBOUND, "bodyText",
--     "bodyHtml", "attachments": [{ "name", "contentType", "size" }] }
-- (addresses lower case; the API validated and cut every value). Per message:
--   - already found in this mailbox → nothing (duplicate);
--   - already stored for the site (same Message-ID, another mailbox) → only where it was found;
--   - otherwise matched against the site's CRM by the other participants' addresses: exactly one
--     person (own e-mail or a live lead's) → linked to them and to their company; several → a
--     suggestion each; else exactly one company's general e-mail → linked; several → suggestions;
--     else companies whose website domain is the address's domain (never free mail) →
--     suggestions. No match at all: a reply in a conversation of this mailbox that is already
--     stored and linked gets the same links (THREAD); anything else is not stored (it does not
--     concern the CRM).
--   - a stored message whose subject, direction and day match an e-mail logged by hand on a
--     linked person or company names it as a possible duplicate (both are kept).
-- Answers {"outcome": "stored"|"module_off"|"lease_lost", counts}. `p_more` = more pages wait
-- (due again at once), else the next run in `p_next_seconds`. The lease ends either way; a null
-- `p_cursor` with no messages starts the mailbox over (the provider forgot the position).
CREATE FUNCTION email_sync_store(p_mailbox uuid, p_lease uuid, p_cursor text, p_messages jsonb,
                                 p_more boolean, p_next_seconds integer)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  b "CrmMailbox"%ROWTYPE;
  m jsonb;
  msg_id uuid;
  addr text;
  addrs text[];
  thread text;
  imid text;
  dir "CrmEmailDirection";
  persons uuid[];
  companies uuid[];
  n_received integer := 0;
  n_stored integer := 0;
  n_duplicates integer := 0;
  n_skipped integer := 0;
  n_linked integer := 0;
  n_suggested integer := 0;
  touched boolean;
  lp uuid[];
  lc uuid[];
  lk boolean[];
  lr text[];
  la text[];
  cid uuid;
  pid uuid;
  rec record;
BEGIN
  IF NOT public.platform_module_hold_enabled('email_tracking') THEN
    RETURN jsonb_build_object('outcome', 'module_off');
  END IF;
  SELECT * INTO b FROM "CrmMailbox" x
  WHERE x."id" = p_mailbox AND x."leaseToken" = p_lease AND x."leaseUntil" > now()
    AND x."status" IN ('CONNECTED', 'ERROR')
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'lease_lost');
  END IF;
  IF jsonb_typeof(COALESCE(p_messages, '[]'::jsonb)) <> 'array' OR jsonb_array_length(COALESCE(p_messages, '[]'::jsonb)) > 500 THEN
    RAISE EXCEPTION 'e-mail sync: a page is an array of at most 500 messages' USING ERRCODE = 'check_violation';
  END IF;

  FOR m IN SELECT * FROM jsonb_array_elements(COALESCE(p_messages, '[]'::jsonb)) LOOP
    n_received := n_received + 1;
    IF EXISTS (SELECT 1 FROM "CrmEmailMailboxMessage" mm
               WHERE mm."mailboxId" = b."id" AND mm."providerMessageId" = m->>'providerMessageId') THEN
      n_duplicates := n_duplicates + 1;
      CONTINUE;
    END IF;
    dir := (m->>'direction')::"CrmEmailDirection";
    imid := NULLIF(lower(btrim(m->>'internetMessageId')), '');
    thread := lower(b."provider"::text) || ':' || COALESCE(NULLIF(m->>'providerThreadId', ''), m->>'providerMessageId');

    -- The same e-mail from another mailbox of the site: record where it was found, nothing else.
    msg_id := NULL;
    IF imid IS NOT NULL THEN
      SELECT e."id" INTO msg_id FROM "CrmEmailMessage" e
      WHERE e."siteId" = b."siteId" AND e."internetMessageId" = imid;
    END IF;
    IF msg_id IS NOT NULL THEN
      INSERT INTO "CrmEmailMailboxMessage" ("mailboxId", "providerMessageId", "messageId", "siteId",
                                            "providerThreadId", "direction")
      VALUES (b."id", m->>'providerMessageId', msg_id, b."siteId", NULLIF(m->>'providerThreadId', ''), dir)
      ON CONFLICT DO NOTHING;
      n_duplicates := n_duplicates + 1;
      CONTINUE;
    END IF;

    -- The other participants (never the mailbox itself).
    SELECT COALESCE(array_agg(DISTINCT a), '{}') INTO addrs
    FROM (SELECT lower(btrim(v)) AS a
          FROM jsonb_array_elements_text(
                 jsonb_build_array(m->>'fromAddress') || COALESCE(m->'to', '[]'::jsonb)
                 || COALESCE(m->'cc', '[]'::jsonb)) v) x
    WHERE a <> '' AND a <> b."address" AND a ~ '^[^@\s]+@[^@\s]+$';

    -- The candidate links of this message, as parallel arrays (person, company, confirmed,
    -- reason, matched address); one entry per record and address.
    lp := '{}'; lc := '{}'; lk := '{}'; lr := '{}'; la := '{}';

    FOREACH addr IN ARRAY addrs LOOP
      SELECT COALESCE(array_agg(DISTINCT p."id"), '{}') INTO persons
      FROM "CrmPerson" p
      WHERE p."siteId" = b."siteId"
        AND (p."email" = addr
             OR EXISTS (SELECT 1 FROM "CrmPersonLead" pl JOIN "Lead" l ON l."id" = pl."leadId"
                        WHERE pl."personId" = p."id" AND l."siteId" = b."siteId"
                          AND l."email" = addr AND l."anonymisedAt" IS NULL));
      IF cardinality(persons) = 1 THEN
        lp := array_append(lp, persons[1]); lc := array_append(lc, NULL::uuid);
        lk := array_append(lk, true); lr := array_append(lr, 'PERSON_EMAIL'); la := array_append(la, addr);
        SELECT p."companyId" INTO cid FROM "CrmPerson" p WHERE p."id" = persons[1];
        IF cid IS NOT NULL THEN
          lp := array_append(lp, NULL::uuid); lc := array_append(lc, cid);
          lk := array_append(lk, true); lr := array_append(lr, 'PERSON_EMAIL'); la := array_append(la, addr);
        END IF;
        CONTINUE;
      ELSIF cardinality(persons) > 1 THEN
        FOREACH pid IN ARRAY persons LOOP
          lp := array_append(lp, pid); lc := array_append(lc, NULL::uuid);
          lk := array_append(lk, false); lr := array_append(lr, 'AMBIGUOUS'); la := array_append(la, addr);
        END LOOP;
        CONTINUE;
      END IF;
      SELECT COALESCE(array_agg(DISTINCT c."id"), '{}') INTO companies
      FROM "CrmCompany" c WHERE c."siteId" = b."siteId" AND c."email" = addr;
      IF cardinality(companies) = 1 THEN
        lp := array_append(lp, NULL::uuid); lc := array_append(lc, companies[1]);
        lk := array_append(lk, true); lr := array_append(lr, 'COMPANY_EMAIL'); la := array_append(la, addr);
        CONTINUE;
      ELSIF cardinality(companies) > 1 THEN
        FOREACH cid IN ARRAY companies LOOP
          lp := array_append(lp, NULL::uuid); lc := array_append(lc, cid);
          lk := array_append(lk, false); lr := array_append(lr, 'AMBIGUOUS'); la := array_append(la, addr);
        END LOOP;
        CONTINUE;
      END IF;
      IF NOT public.email_free_mail_domain(split_part(addr, '@', 2)) THEN
        SELECT COALESCE(array_agg(x."id"), '{}') INTO companies
        FROM (SELECT c."id" FROM "CrmCompany" c
              WHERE c."siteId" = b."siteId"
                AND public.email_website_domain(c."website") = split_part(addr, '@', 2)
              ORDER BY c."id" LIMIT 20) x;
        FOREACH cid IN ARRAY companies LOOP
          lp := array_append(lp, NULL::uuid); lc := array_append(lc, cid);
          lk := array_append(lk, false); lr := array_append(lr, 'COMPANY_DOMAIN'); la := array_append(la, addr);
        END LOOP;
      END IF;
    END LOOP;

    -- A reply in a conversation of this mailbox that is stored and linked: the same records.
    IF NOT (true = ANY (lk)) THEN
      FOR rec IN
        SELECT DISTINCT l."personId" AS person_id, l."companyId" AS company_id
        FROM "CrmEmailMessage" e
        JOIN "CrmEmailMailboxMessage" mm ON mm."messageId" = e."id" AND mm."mailboxId" = b."id"
        JOIN "CrmEmailLink" l ON l."messageId" = e."id" AND l."confirmed"
        WHERE e."siteId" = b."siteId" AND e."threadKey" = thread
      LOOP
        lp := array_append(lp, rec.person_id); lc := array_append(lc, rec.company_id);
        lk := array_append(lk, true); lr := array_append(lr, 'THREAD'); la := array_append(la, NULL::text);
      END LOOP;
    END IF;

    IF cardinality(lk) = 0 THEN
      n_skipped := n_skipped + 1;
      CONTINUE;
    END IF;

    msg_id := gen_random_uuid();
    INSERT INTO "CrmEmailMessage" ("id", "siteId", "internetMessageId", "threadKey", "subject",
      "fromAddress", "fromName", "toAddresses", "ccAddresses", "sentAt", "bodyText", "bodyHtml",
      "attachments")
    VALUES (msg_id, b."siteId", imid, left(thread, 400), left(COALESCE(m->>'subject', ''), 998),
      lower(btrim(m->>'fromAddress')), NULLIF(left(m->>'fromName', 320), ''),
      ARRAY(SELECT lower(btrim(v)) FROM jsonb_array_elements_text(COALESCE(m->'to', '[]'::jsonb)) v),
      ARRAY(SELECT lower(btrim(v)) FROM jsonb_array_elements_text(COALESCE(m->'cc', '[]'::jsonb)) v),
      (m->>'sentAt')::timestamptz, COALESCE(m->>'bodyText', ''), NULLIF(m->>'bodyHtml', ''),
      COALESCE(m->'attachments', '[]'::jsonb));
    INSERT INTO "CrmEmailMailboxMessage" ("mailboxId", "providerMessageId", "messageId", "siteId",
                                          "providerThreadId", "direction")
    VALUES (b."id", m->>'providerMessageId', msg_id, b."siteId", NULLIF(m->>'providerThreadId', ''), dir);

    -- Confirmed rows win over suggestions of the same record; one row per record.
    INSERT INTO "CrmEmailLink" ("siteId", "messageId", "personId", "companyId", "confirmed", "reason",
                                "matchedAddress")
    SELECT DISTINCT ON (k.person_id, k.company_id) b."siteId", msg_id, k.person_id, k.company_id,
           k.confirmed, k.reason::"CrmEmailLinkReason", k.address
    FROM unnest(lp, lc, lk, lr, la) AS k(person_id, company_id, confirmed, reason, address)
    ORDER BY k.person_id, k.company_id, k.confirmed DESC, k.reason
    ON CONFLICT DO NOTHING;
    n_linked := n_linked + (SELECT count(*) FROM "CrmEmailLink" l WHERE l."messageId" = msg_id AND l."confirmed");
    n_suggested := n_suggested + (SELECT count(*) FROM "CrmEmailLink" l WHERE l."messageId" = msg_id AND NOT l."confirmed");

    -- A possible repeat of an e-mail logged by hand (CRM-4) on a linked record.
    UPDATE "CrmEmailMessage" e SET "duplicateOfActivityId" = (
      SELECT a."id" FROM "CrmActivity" a
      WHERE a."siteId" = b."siteId" AND a."kind" = 'CONTACT' AND a."contactChannel" = 'EMAIL'
        AND a."emailDirection" = dir
        AND lower(btrim(COALESCE(a."subject", ''))) = lower(btrim(e."subject"))
        AND a."occurredAt" BETWEEN e."sentAt" - interval '1 day' AND e."sentAt" + interval '1 day'
        AND (a."personId" IN (SELECT l."personId" FROM "CrmEmailLink" l WHERE l."messageId" = msg_id AND l."confirmed")
             OR a."companyId" IN (SELECT l."companyId" FROM "CrmEmailLink" l WHERE l."messageId" = msg_id AND l."confirmed"))
      ORDER BY abs(extract(epoch FROM a."occurredAt" - e."sentAt")), a."id"
      LIMIT 1)
    WHERE e."id" = msg_id;
    n_stored := n_stored + 1;
  END LOOP;

  UPDATE "CrmMailbox" x SET "syncCursor" = left(p_cursor, 8000), "status" = 'CONNECTED',
    "lastSuccessAt" = now(), "lastErrorCode" = NULL, "lastErrorAt" = NULL, "failures" = 0,
    "messagesStored" = x."messagesStored" + n_stored,
    "nextSyncAt" = CASE WHEN p_more THEN now()
                        ELSE now() + make_interval(secs => GREATEST(60, LEAST(p_next_seconds, 86400))) END,
    "leaseToken" = NULL, "leaseUntil" = NULL,
    "updatedAt" = now()
  WHERE x."id" = b."id";
  touched := FOUND;
  RETURN jsonb_build_object('outcome', CASE WHEN touched THEN 'stored' ELSE 'lease_lost' END,
    'received', n_received, 'stored', n_stored, 'duplicates', n_duplicates, 'skipped', n_skipped,
    'linked', n_linked, 'suggested', n_suggested);
END
$fn$;

REVOKE ALL ON FUNCTION email_oauth_start(uuid, text, uuid, "CrmMailboxProvider", text),
  email_oauth_take(text), email_mailbox_connect(uuid, uuid, text, text),
  email_mailbox_disconnect(uuid), email_sync_claim(integer), email_sync_tokens(uuid, uuid, text),
  email_sync_fail(uuid, uuid, text, boolean, integer),
  email_sync_store(uuid, uuid, text, jsonb, boolean, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION email_oauth_start(uuid, text, uuid, "CrmMailboxProvider", text),
  email_oauth_take(text), email_mailbox_connect(uuid, uuid, text, text),
  email_mailbox_disconnect(uuid), email_sync_claim(integer), email_sync_tokens(uuid, uuid, text),
  email_sync_fail(uuid, uuid, text, boolean, integer),
  email_sync_store(uuid, uuid, text, jsonb, boolean, integer) TO dp_app;

-- =============================================================================================
-- Part 8: privileges and row-level security
-- =============================================================================================

-- dp_app got every table privilege through the default privileges (ADR-012A). Mailboxes, consents,
-- messages and where they were found are written only by the functions above; mailboxes are read
-- without their tokens; links are written by staff under the policies and the guard.
REVOKE ALL ON TABLE "CrmMailbox", "CrmMailboxOAuthState", "CrmEmailMessage",
  "CrmEmailMailboxMessage" FROM dp_app;
GRANT SELECT ("id", "siteId", "provider", "address", "ownerUserId", "status", "lastSyncAt",
  "lastSuccessAt", "lastErrorCode", "lastErrorAt", "failures", "nextSyncAt", "messagesStored",
  "connectedAt", "disconnectedAt", "disconnectedById", "version", "createdAt", "updatedAt")
  ON TABLE "CrmMailbox" TO dp_app;
GRANT SELECT ON TABLE "CrmEmailMessage", "CrmEmailMailboxMessage" TO dp_app;

ALTER TABLE "CrmMailbox" ENABLE ROW LEVEL SECURITY;
CREATE POLICY crm_mailbox_staff_read ON "CrmMailbox" FOR SELECT TO dp_app
  USING (("ownerUserId" = (SELECT leads_rls_staff_user_id())
          AND "siteId" = ANY (COALESCE((SELECT email_rls_staff_sites('mailbox:connect')), '{}'::uuid[])))
         OR "siteId" = ANY (COALESCE((SELECT email_rls_staff_sites('email_admin:manage')), '{}'::uuid[])));

ALTER TABLE "CrmMailboxOAuthState" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "CrmEmailMessage" ENABLE ROW LEVEL SECURITY;
CREATE POLICY crm_email_message_staff_read ON "CrmEmailMessage" FOR SELECT TO dp_app
  USING (("siteId" = ANY (COALESCE((SELECT email_rls_staff_sites('email:read')), '{}'::uuid[]))
          AND "siteId" = ANY (COALESCE((SELECT crm_rls_staff_read_site_ids()), '{}'::uuid[]))
          AND email_rls_has_confirmed_link("id"))
         OR email_rls_in_own_mailbox("id"));

ALTER TABLE "CrmEmailMailboxMessage" ENABLE ROW LEVEL SECURITY;
CREATE POLICY crm_email_mailbox_message_staff_read ON "CrmEmailMailboxMessage" FOR SELECT TO dp_app
  USING (("siteId" = ANY (COALESCE((SELECT email_rls_staff_sites('email:read')), '{}'::uuid[]))
          AND "siteId" = ANY (COALESCE((SELECT crm_rls_staff_read_site_ids()), '{}'::uuid[]))
          AND email_rls_has_confirmed_link("messageId"))
         OR email_rls_mailbox_is_mine("mailboxId"));

ALTER TABLE "CrmEmailLink" ENABLE ROW LEVEL SECURITY;
CREATE POLICY crm_email_link_staff_read ON "CrmEmailLink" FOR SELECT TO dp_app
  USING (("siteId" = ANY (COALESCE((SELECT email_rls_staff_sites('email:read')), '{}'::uuid[]))
          AND "siteId" = ANY (COALESCE((SELECT crm_rls_staff_read_site_ids()), '{}'::uuid[]))
          AND email_rls_has_confirmed_link("messageId"))
         OR email_rls_in_own_mailbox("messageId"));
CREATE POLICY crm_email_link_staff_insert ON "CrmEmailLink" FOR INSERT TO dp_app
  WITH CHECK ("siteId" = ANY (COALESCE((SELECT email_rls_staff_sites('email:link')), '{}'::uuid[]))
              AND "siteId" = ANY (COALESCE((SELECT crm_rls_staff_manage_site_ids()), '{}'::uuid[]))
              AND (email_rls_in_own_mailbox("messageId")
                   OR ("siteId" = ANY (COALESCE((SELECT email_rls_staff_sites('email:read')), '{}'::uuid[]))
                       AND email_rls_has_confirmed_link("messageId"))));
CREATE POLICY crm_email_link_staff_update ON "CrmEmailLink" FOR UPDATE TO dp_app
  USING ("siteId" = ANY (COALESCE((SELECT email_rls_staff_sites('email:link')), '{}'::uuid[]))
         AND "siteId" = ANY (COALESCE((SELECT crm_rls_staff_manage_site_ids()), '{}'::uuid[]))
         AND (email_rls_in_own_mailbox("messageId")
              OR ("siteId" = ANY (COALESCE((SELECT email_rls_staff_sites('email:read')), '{}'::uuid[]))
                  AND email_rls_has_confirmed_link("messageId"))))
  WITH CHECK ("siteId" = ANY (COALESCE((SELECT email_rls_staff_sites('email:link')), '{}'::uuid[]))
              AND "siteId" = ANY (COALESCE((SELECT crm_rls_staff_manage_site_ids()), '{}'::uuid[])));
CREATE POLICY crm_email_link_staff_delete ON "CrmEmailLink" FOR DELETE TO dp_app
  USING ("siteId" = ANY (COALESCE((SELECT email_rls_staff_sites('email:link')), '{}'::uuid[]))
         AND "siteId" = ANY (COALESCE((SELECT crm_rls_staff_manage_site_ids()), '{}'::uuid[]))
         AND (email_rls_in_own_mailbox("messageId")
              OR ("siteId" = ANY (COALESCE((SELECT email_rls_staff_sites('email:read')), '{}'::uuid[]))
                  AND email_rls_has_confirmed_link("messageId"))));
