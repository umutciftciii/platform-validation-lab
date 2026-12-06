-- DP-466 / DP-467 / DP-468 (ADR-039): member document downloads, their customer record and the
-- download history of the CRM timeline.
--
-- Runs as dp_owner (ADR-012A). Additive: two enums, one table, new nullable columns (and
-- `"LeadDocumentDownload"."grantId"` becomes nullable), checks, two SECURITY DEFINER functions,
-- policies and the replaced request/download guards. No existing row changes: every existing
-- request and download is a VISITOR one (column default), with its grant.
--
--   DP-466  A signed-in ACTIVE member downloads a LEAD_REQUIRED (or MEMBERS_ONLY) document without
--           the form. Each download writes one MEMBER request (no grant, no marketing consent; the
--           notice evidence is the member notice the member confirmed) and its download row, in
--           the lead of the member's verified e-mail on that site (one lead per site and e-mail).
--           "MemberNoticeAcknowledgement" holds the evidence that a member confirmed a version
--           of the member notice (once per version, never per download).
--   DP-467  crm_member_lead_autolink: the member's lead joins the one CRM person of the site with
--           the member's verified e-mail (staff-entered person e-mail or a linked lead with it);
--           several candidates: nothing happens (the suggestions stay); none: one person is
--           created for it. A lead that already has a person keeps it; companies, owners and
--           existing links are never touched. Visitor (unverified) e-mails are never linked here.
--   DP-468  "LeadDocumentDownload"."operationKey": one download operation of the site (one click);
--           a technical repeat with the same key is no second row (unique per site).
--
-- What the database enforces from here on (the API checks the same first):
--   - a MEMBER request names the membership of the member session of the transaction
--     (members_rls_set_member_context), ACTIVE and verified on that site, whose verified e-mail
--     is the lead's; the document is an ACTIVE LEAD_REQUIRED or MEMBERS_ONLY one of the product;
--   - a MEMBER download has no grant and belongs to a MEMBER request (one download per request);
--     a VISITOR download keeps matching its grant;
--   - retention also clears the membership of a MEMBER request and the operation key of a
--     download (both re-link an anonymised record);
--   - acknowledgements are append-only, written by the member (member context) or with the
--     registration (public context), read by the member and by staff with membership:read.
-- Tested in test/integration/leads.int.test.ts (DP-466/467/468) and db-roles.int.test.ts.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dp_app')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dp_lead_retention') THEN
    RAISE EXCEPTION 'DP-466: database roles missing; run infra/docker/stack.sh db-roles <dev|prod> --yes first (dp-roles.sql)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'members_rls_member_session') THEN
    RAISE EXCEPTION 'DP-466: migration 20270117090000_dp_039_customer_membership must be applied first';
  END IF;
END $$;

-- =============================================================================================
-- Part 1: enums, columns, table
-- =============================================================================================
-- CreateEnum
CREATE TYPE "LeadDocumentChannel" AS ENUM ('VISITOR', 'MEMBER');

-- CreateEnum
CREATE TYPE "MemberNoticeSource" AS ENUM ('REGISTRATION', 'DOCUMENT_PAGE', 'ACCOUNT_PAGE');

-- AlterTable
ALTER TABLE "LeadDocumentRequest"
  ADD COLUMN "channel" "LeadDocumentChannel" NOT NULL DEFAULT 'VISITOR',
  ADD COLUMN "membershipId" UUID;

-- AlterTable
ALTER TABLE "LeadDocumentDownload"
  ADD COLUMN "channel" "LeadDocumentChannel" NOT NULL DEFAULT 'VISITOR',
  ADD COLUMN "operationKey" VARCHAR(64),
  ALTER COLUMN "grantId" DROP NOT NULL;

-- CreateTable
CREATE TABLE "MemberNoticeAcknowledgement" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "membershipId" UUID NOT NULL,
    "siteId" UUID NOT NULL,
    "version" VARCHAR(20) NOT NULL,
    "locale" VARCHAR(35) NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "source" "MemberNoticeSource" NOT NULL,
    "requestId" VARCHAR(100),
    "acknowledgedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MemberNoticeAcknowledgement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LeadDocumentRequest_membershipId_siteId_idx" ON "LeadDocumentRequest"("membershipId", "siteId");

-- CreateIndex
CREATE UNIQUE INDEX "LeadDocumentDownload_siteId_operationKey_key" ON "LeadDocumentDownload"("siteId", "operationKey");

-- CreateIndex
CREATE UNIQUE INDEX "MemberNoticeAcknowledgement_membershipId_version_key" ON "MemberNoticeAcknowledgement"("membershipId", "version");

-- CreateIndex
CREATE INDEX "MemberNoticeAcknowledgement_siteId_acknowledgedAt_idx" ON "MemberNoticeAcknowledgement"("siteId", "acknowledgedAt");

-- AddForeignKey
ALTER TABLE "LeadDocumentRequest" ADD CONSTRAINT "LeadDocumentRequest_membershipId_siteId_fkey" FOREIGN KEY ("membershipId", "siteId") REFERENCES "CustomerMembership"("id", "siteId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MemberNoticeAcknowledgement" ADD CONSTRAINT "MemberNoticeAcknowledgement_membershipId_siteId_fkey" FOREIGN KEY ("membershipId", "siteId") REFERENCES "CustomerMembership"("id", "siteId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MemberNoticeAcknowledgement" ADD CONSTRAINT "MemberNoticeAcknowledgement_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MemberNoticeAcknowledgement" ADD CONSTRAINT "MemberNoticeAcknowledgement_siteId_locale_fkey" FOREIGN KEY ("siteId", "locale") REFERENCES "SiteLocale"("siteId", "locale") ON DELETE RESTRICT ON UPDATE CASCADE;

-- =============================================================================================
-- Part 2: consistency (CHECK)
-- =============================================================================================
-- A VISITOR request names no membership; a MEMBER request names one until the lead is
-- anonymised (the reference goes with it) and never carries a marketing consent.
ALTER TABLE "LeadDocumentRequest"
  ADD CONSTRAINT "LeadDocumentRequest_channel_membership"
    CHECK (("channel" = 'VISITOR' AND "membershipId" IS NULL)
           OR ("channel" = 'MEMBER' AND ("membershipId" IS NOT NULL OR "reference" IS NULL))),
  ADD CONSTRAINT "LeadDocumentRequest_member_no_marketing"
    CHECK ("channel" = 'VISITOR' OR NOT "marketingConsent");

-- A VISITOR download is one of its grant; a MEMBER download has none.
ALTER TABLE "LeadDocumentDownload"
  ADD CONSTRAINT "LeadDocumentDownload_channel_grant"
    CHECK (("channel" = 'VISITOR') = ("grantId" IS NOT NULL)),
  ADD CONSTRAINT "LeadDocumentDownload_operation_key"
    CHECK ("operationKey" IS NULL OR "operationKey" ~ '^[A-Za-z0-9_-]{16,64}$');

ALTER TABLE "MemberNoticeAcknowledgement"
  ADD CONSTRAINT "MemberNoticeAcknowledgement_version"
    CHECK ("version" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}\.[a-z]{2,3}$'
           AND right("version", char_length("locale") + 1) = '.' || "locale"),
  ADD CONSTRAINT "MemberNoticeAcknowledgement_sha256" CHECK ("sha256" ~ '^[0-9a-f]{64}$');

-- =============================================================================================
-- Part 3: helpers (SECURITY DEFINER, owner dp_owner)
-- =============================================================================================

-- Whether the member session of the transaction (members_rls_set_member_context) belongs to the
-- ACTIVE, verified membership `membership_id` on `site_id` and its verified e-mail is the e-mail of
-- the live lead `lead_id`. Reads the membership, user and lead tables whatever role asks; answers
-- only true/false. Used by the request guard (dp_app).
CREATE FUNCTION leads_member_channel_ok(membership_id uuid, site_id uuid, lead_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
  SELECT EXISTS (
    SELECT 1
    FROM public.members_rls_member_session() s
    JOIN "CustomerMembership" m ON m."userId" = s.user_id AND m."siteId" = s.site_id
    JOIN "User" u ON u."id" = s.user_id
    JOIN "Lead" l ON l."id" = leads_member_channel_ok.lead_id AND l."siteId" = m."siteId"
    WHERE m."id" = leads_member_channel_ok.membership_id
      AND m."siteId" = leads_member_channel_ok.site_id
      AND m."status" = 'ACTIVE' AND m."verifiedAt" IS NOT NULL
      AND u."emailVerifiedAt" IS NOT NULL
      AND l."email" = u."emailNormalized" AND l."anonymisedAt" IS NULL)
$fn$;
REVOKE ALL ON FUNCTION leads_member_channel_ok(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION leads_member_channel_ok(uuid, uuid, uuid) TO dp_app;

-- DP-467: link the lead of the member of the transaction to its CRM person. Returns what happened:
--   refused         no ACTIVE verified member session on the site, or the lead is not the live
--                   lead of the member's verified e-mail (nothing written);
--   already_linked  the lead has a person (kept as it is: staff decisions win);
--   linked          exactly one person of the site has that e-mail (its own e-mail entered by
--                   staff, or a live lead with it): the lead joins it;
--   ambiguous       several people do: nothing is linked (the suggestions stay for staff);
--   created         none does: one person (no own details: name and e-mail come from the lead,
--                   ADR-032 D6) is created and the lead joins it.
-- The member's user is the creator/linker of record (the CRM history shows the link as automatic).
-- One decision per site and e-mail at a time (transaction advisory lock), so parallel downloads
-- never create two people. Companies, account owners and other links are never touched.
CREATE FUNCTION crm_member_lead_autolink(lead_id uuid, site_id uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  uid uuid;
  addr text;
  n integer;
  candidate uuid;
  person uuid;
BEGIN
  SELECT s.user_id, u."emailNormalized" INTO uid, addr
  FROM public.members_rls_member_session() s
  JOIN "CustomerMembership" m ON m."userId" = s.user_id AND m."siteId" = s.site_id
  JOIN "User" u ON u."id" = s.user_id
  WHERE s.site_id = crm_member_lead_autolink.site_id
    AND m."status" = 'ACTIVE' AND m."verifiedAt" IS NOT NULL AND u."emailVerifiedAt" IS NOT NULL
  LIMIT 1;
  IF uid IS NULL OR addr IS NULL THEN
    RETURN 'refused';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "Lead" l
                 WHERE l."id" = lead_id AND l."siteId" = crm_member_lead_autolink.site_id
                   AND l."email" = addr AND l."anonymisedAt" IS NULL) THEN
    RETURN 'refused';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('dp467:' || crm_member_lead_autolink.site_id::text || ':' || addr, 0));
  IF EXISTS (SELECT 1 FROM "CrmPersonLead" pl WHERE pl."leadId" = lead_id) THEN
    RETURN 'already_linked';
  END IF;
  SELECT count(*)::integer, (array_agg(c.id))[1] INTO n, candidate
  FROM (
    SELECT p."id" FROM "CrmPerson" p
    WHERE p."siteId" = crm_member_lead_autolink.site_id AND lower(p."email") = addr
    UNION
    SELECT pl."personId" FROM "CrmPersonLead" pl JOIN "Lead" l ON l."id" = pl."leadId"
    WHERE pl."siteId" = crm_member_lead_autolink.site_id AND l."email" = addr
      AND l."anonymisedAt" IS NULL
  ) c(id);
  IF n > 1 THEN
    RETURN 'ambiguous';
  END IF;
  IF n = 1 THEN
    INSERT INTO "CrmPersonLead" ("leadId", "siteId", "personId", "linkedById")
    VALUES (lead_id, crm_member_lead_autolink.site_id, candidate, uid);
    RETURN 'linked';
  END IF;
  INSERT INTO "CrmPerson" ("id", "siteId", "createdById", "updatedById")
  VALUES (gen_random_uuid(), crm_member_lead_autolink.site_id, uid, uid)
  RETURNING "id" INTO person;
  INSERT INTO "CrmPersonLead" ("leadId", "siteId", "personId", "linkedById")
  VALUES (lead_id, crm_member_lead_autolink.site_id, person, uid);
  RETURN 'created';
END
$fn$;
REVOKE ALL ON FUNCTION crm_member_lead_autolink(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION crm_member_lead_autolink(uuid, uuid) TO dp_app;

-- =============================================================================================
-- Part 4: guards (the functions of DP-096 are replaced; triggers keep their names)
-- =============================================================================================

-- Requests: as DP-096, plus the MEMBER channel (membership of the session, member-capable
-- document) and retention clearing the membership.
CREATE OR REPLACE FUNCTION leads_request_guard() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE
  clearable text[] := ARRAY['fullName', 'company', 'ipPrefixHmac', 'reference', 'requestId',
                            'membershipId'];
BEGIN
  IF TG_OP = 'UPDATE' AND current_user = 'dp_lead_retention' THEN
    IF (to_jsonb(NEW) - clearable) IS DISTINCT FROM (to_jsonb(OLD) - clearable)
       OR (NEW."fullName" IS DISTINCT FROM OLD."fullName" AND NEW."fullName" <> '')
       OR (NEW."company" IS DISTINCT FROM OLD."company" AND NEW."company" <> '')
       OR (NEW."ipPrefixHmac" IS DISTINCT FROM OLD."ipPrefixHmac" AND NEW."ipPrefixHmac" IS NOT NULL)
       OR (NEW."reference" IS DISTINCT FROM OLD."reference" AND NEW."reference" IS NOT NULL)
       OR (NEW."requestId" IS DISTINCT FROM OLD."requestId" AND NEW."requestId" IS NOT NULL)
       OR (NEW."membershipId" IS DISTINCT FROM OLD."membershipId" AND NEW."membershipId" IS NOT NULL) THEN
      RAISE EXCEPTION 'leads: retention may only clear identity and link fields of a request'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'leads: document requests are evidence and cannot change'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "Lead" l WHERE l."id" = NEW."leadId" AND l."siteId" = NEW."siteId") THEN
    RAISE EXCEPTION 'leads: a request must belong to a lead of the same site'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."channel" = 'MEMBER' THEN
    IF current_user = 'dp_app'
       AND NOT public.leads_member_channel_ok(NEW."membershipId", NEW."siteId", NEW."leadId") THEN
      RAISE EXCEPTION 'leads: a member download belongs to the active member of the session'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "ProductDocument" d
                   WHERE d."id" = NEW."documentId" AND d."productId" = NEW."productId"
                     AND d."accessPolicy" IN ('LEAD_REQUIRED', 'MEMBERS_ONLY')
                     AND d."status" = 'ACTIVE') THEN
      RAISE EXCEPTION 'leads: only an active lead-gated or members-only document of the product is downloaded by a member'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "ProductDocument" d
                 WHERE d."id" = NEW."documentId" AND d."productId" = NEW."productId"
                   AND d."accessPolicy" = 'LEAD_REQUIRED' AND d."status" = 'ACTIVE') THEN
    RAISE EXCEPTION 'leads: only an active lead-gated document of the product can be requested'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;

-- Downloads: as DP-096, plus MEMBER downloads (no grant, one per MEMBER request) and retention
-- clearing the operation key.
CREATE OR REPLACE FUNCTION leads_download_guard() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE
  clearable text[] := ARRAY['sha256', 'httpRequestId', 'operationKey'];
BEGIN
  IF TG_OP = 'UPDATE' AND current_user = 'dp_lead_retention' THEN
    IF (to_jsonb(NEW) - clearable) IS DISTINCT FROM (to_jsonb(OLD) - clearable)
       OR (NEW."sha256" IS DISTINCT FROM OLD."sha256" AND NEW."sha256" IS NOT NULL)
       OR (NEW."httpRequestId" IS DISTINCT FROM OLD."httpRequestId" AND NEW."httpRequestId" IS NOT NULL)
       OR (NEW."operationKey" IS DISTINCT FROM OLD."operationKey" AND NEW."operationKey" IS NOT NULL) THEN
      RAISE EXCEPTION 'leads: retention may only clear the link fields of a download'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'leads: download records cannot change' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW."channel" = 'MEMBER' THEN
    IF NOT EXISTS (SELECT 1 FROM "LeadDocumentRequest" r
                   WHERE r."id" = NEW."requestId" AND r."siteId" = NEW."siteId"
                     AND r."channel" = 'MEMBER')
       OR EXISTS (SELECT 1 FROM "LeadDocumentDownload" d WHERE d."requestId" = NEW."requestId") THEN
      RAISE EXCEPTION 'leads: a member download is the one download of its member request'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "DocumentDownloadGrant" g
                 WHERE g."id" = NEW."grantId" AND g."requestId" = NEW."requestId"
                   AND g."siteId" = NEW."siteId") THEN
    RAISE EXCEPTION 'leads: a download must match its grant, request and site'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;

-- Acknowledgements: evidence, append-only; the database stamps the time.
CREATE FUNCTION members_notice_ack_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $fn$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'members: a notice acknowledgement is evidence and cannot change'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  NEW."acknowledgedAt" := now();
  RETURN NEW;
END
$fn$;
CREATE TRIGGER "MemberNoticeAcknowledgement_guard"
  BEFORE INSERT OR UPDATE OR DELETE ON "MemberNoticeAcknowledgement"
  FOR EACH ROW EXECUTE FUNCTION members_notice_ack_guard();

-- =============================================================================================
-- Part 5: privileges and policies
-- =============================================================================================
REVOKE UPDATE, DELETE ON TABLE "MemberNoticeAcknowledgement" FROM dp_app;
GRANT UPDATE ("membershipId") ON TABLE "LeadDocumentRequest" TO dp_lead_retention;
GRANT UPDATE ("operationKey") ON TABLE "LeadDocumentDownload" TO dp_lead_retention;

-- Member downloads in the public lead context (the lead of the member's e-mail): written and read
-- back (a repeated operation) through their MEMBER request; the request is visible only in the
-- lead of the context's e-mail (request_public_read).
CREATE POLICY download_public_member_read ON "LeadDocumentDownload" FOR SELECT TO dp_app
  USING ("siteId" = (SELECT leads_rls_public_site_id())
         AND "grantId" IS NULL
         AND EXISTS (SELECT 1 FROM "LeadDocumentRequest" r
                     WHERE r."id" = "LeadDocumentDownload"."requestId"
                       AND r."siteId" = "LeadDocumentDownload"."siteId"
                       AND r."channel" = 'MEMBER'));
CREATE POLICY download_public_member_insert ON "LeadDocumentDownload" FOR INSERT TO dp_app
  WITH CHECK ("siteId" = (SELECT leads_rls_public_site_id())
              AND "grantId" IS NULL
              AND EXISTS (SELECT 1 FROM "LeadDocumentRequest" r
                          WHERE r."id" = "LeadDocumentDownload"."requestId"
                            AND r."siteId" = "LeadDocumentDownload"."siteId"
                            AND r."channel" = 'MEMBER'));

-- Acknowledgements: deny by default.
ALTER TABLE "MemberNoticeAcknowledgement" ENABLE ROW LEVEL SECURITY;
CREATE POLICY member_notice_ack_staff_read ON "MemberNoticeAcknowledgement" FOR SELECT TO dp_app
  USING ("siteId" = ANY (COALESCE((SELECT members_rls_staff_read_site_ids()), '{}'::uuid[])));
CREATE POLICY member_notice_ack_member_read ON "MemberNoticeAcknowledgement" FOR SELECT TO dp_app
  USING ("siteId" = (SELECT members_rls_member_site_id())
         AND EXISTS (SELECT 1 FROM "CustomerMembership" m
                     WHERE m."id" = "MemberNoticeAcknowledgement"."membershipId"
                       AND m."userId" = (SELECT members_rls_member_user_id())));
CREATE POLICY member_notice_ack_member_insert ON "MemberNoticeAcknowledgement" FOR INSERT TO dp_app
  WITH CHECK ("source" <> 'REGISTRATION'
              AND "siteId" = (SELECT members_rls_member_site_id())
              AND EXISTS (SELECT 1 FROM "CustomerMembership" m
                          WHERE m."id" = "MemberNoticeAcknowledgement"."membershipId"
                            AND m."userId" = (SELECT members_rls_member_user_id())));
CREATE POLICY member_notice_ack_public_read ON "MemberNoticeAcknowledgement" FOR SELECT TO dp_app
  USING ("siteId" = (SELECT members_rls_public_site_id())
         AND EXISTS (SELECT 1 FROM "CustomerMembership" m
                     WHERE m."id" = "MemberNoticeAcknowledgement"."membershipId"
                       AND m."userId" = (SELECT members_rls_public_user_id())));
CREATE POLICY member_notice_ack_public_insert ON "MemberNoticeAcknowledgement" FOR INSERT TO dp_app
  WITH CHECK ("source" = 'REGISTRATION'
              AND "siteId" = (SELECT members_rls_public_site_id())
              AND EXISTS (SELECT 1 FROM "CustomerMembership" m
                          WHERE m."id" = "MemberNoticeAcknowledgement"."membershipId"
                            AND m."userId" = (SELECT members_rls_public_user_id())));

-- =============================================================================================
-- Rollback (as dp_migrator; only while no MEMBER request, MEMBER download or acknowledgement
-- exists, else export them first): restore leads_request_guard() and leads_download_guard() of
-- migration 20261122090000_dp_096_lead_retention; DROP POLICY download_public_member_read,
-- download_public_member_insert ON "LeadDocumentDownload"; DROP TABLE
-- "MemberNoticeAcknowledgement"; DROP FUNCTION members_notice_ack_guard(),
-- crm_member_lead_autolink(uuid, uuid), leads_member_channel_ok(uuid, uuid, uuid); drop the
-- checks, indexes and the new columns of "LeadDocumentRequest" / "LeadDocumentDownload" (restore
-- "grantId" NOT NULL); REVOKE the two retention column grants; DROP TYPE "MemberNoticeSource",
-- "LeadDocumentChannel".
-- =============================================================================================
