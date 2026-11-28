-- CRM-4 (ADR-032 D12): the unified contact history of companies and people.
--
-- The timeline itself is read from the existing records (CRM history, lead history, contact-form
-- messages, document requests): nothing is copied. This migration adds what did not exist:
--
--   1. Contacts staff log on a company and/or a person ("CrmActivity" kind CONTACT): a phone
--      call, a meeting, another contact, or an e-mail logged by hand (direction, subject, sender,
--      recipient, date and the message). No mailbox is connected (CRM-6). Staff notes may now be
--      written on a person as well (until now on a company only).
--   2. The staff notification of a document (PDF) request ("LeadNotification" gets a second
--      source, like the contact-form message of DP-221). Same outbox, settings and sender.
--
-- Rows stay append-only; staff with crm:manage on the site write notes and contacts, the session's
-- user is the actor (row-level security, unchanged), the database stamps the time.

-- =============================================================================================
-- Part 1: contacts logged in the CRM
-- =============================================================================================
CREATE TYPE "CrmEmailDirection" AS ENUM ('INBOUND', 'OUTBOUND');

-- A logged e-mail's text may be longer than a note: it has a column of its own ("emailBody");
-- "body" (notes, summaries of calls and meetings) keeps its 4000 characters.
ALTER TABLE "CrmActivity"
  ADD COLUMN "contactChannel" "LeadContactChannel",
  ADD COLUMN "occurredAt" TIMESTAMPTZ(3),
  ADD COLUMN "subject" VARCHAR(200),
  ADD COLUMN "emailDirection" "CrmEmailDirection",
  ADD COLUMN "emailFrom" VARCHAR(320),
  ADD COLUMN "emailTo" VARCHAR(1000),
  ADD COLUMN "emailBody" VARCHAR(20000);

-- A note needs a company or a person (CrmActivity_subject); it no longer needs a company.
ALTER TABLE "CrmActivity" DROP CONSTRAINT "CrmActivity_note", DROP CONSTRAINT "CrmActivity_body";

-- `kind::text` throughout: the new enum value is not usable inside this migration's transaction.
ALTER TABLE "CrmActivity"
  ADD CONSTRAINT "CrmActivity_body"
    CHECK (("body" IS NULL OR ("body" = btrim("body") AND "body" <> ''))
           AND ("kind"::text <> 'NOTE' OR "body" IS NOT NULL)
           AND ("kind"::text IN ('NOTE', 'CONTACT') OR "body" IS NULL)),
  ADD CONSTRAINT "CrmActivity_contact"
    CHECK ((("kind"::text = 'CONTACT') = ("contactChannel" IS NOT NULL))
           AND (("kind"::text = 'CONTACT') = ("occurredAt" IS NOT NULL))
           AND ("kind"::text = 'CONTACT' OR "subject" IS NULL)
           AND ("kind"::text <> 'CONTACT' OR "subject" IS NOT NULL OR "body" IS NOT NULL)
           AND ("subject" IS NULL OR ("subject" = btrim("subject") AND "subject" <> ''))),
  ADD CONSTRAINT "CrmActivity_email"
    CHECK ((COALESCE("contactChannel"::text, '') = 'EMAIL')
             = ("emailDirection" IS NOT NULL AND "emailFrom" IS NOT NULL AND "emailTo" IS NOT NULL)
           AND (COALESCE("contactChannel"::text, '') <> 'EMAIL' OR "subject" IS NOT NULL)
           AND (COALESCE("contactChannel"::text, '') = 'EMAIL'
                OR ("emailDirection" IS NULL AND "emailFrom" IS NULL AND "emailTo" IS NULL
                    AND "emailBody" IS NULL))
           AND (COALESCE("contactChannel"::text, '') <> 'EMAIL' OR "body" IS NULL)
           AND ("emailBody" IS NULL OR ("emailBody" = btrim("emailBody") AND "emailBody" <> ''))
           AND ("emailFrom" IS NULL OR ("emailFrom" = btrim("emailFrom") AND "emailFrom" <> ''))
           AND ("emailTo" IS NULL OR ("emailTo" = btrim("emailTo") AND "emailTo" <> ''))),
  ADD CONSTRAINT "CrmActivity_occurred_range"
    CHECK ("occurredAt" IS NULL OR "occurredAt" >= TIMESTAMPTZ '2000-01-01 00:00:00+00');

CREATE INDEX "CrmActivity_siteId_companyId_occurredAt_idx"
  ON "CrmActivity"("siteId", "companyId", "occurredAt");
CREATE INDEX "CrmActivity_siteId_personId_occurredAt_idx"
  ON "CrmActivity"("siteId", "personId", "occurredAt");

-- History: append-only. Notes and contacts come from staff (a contact not in the future; a
-- person named together with a company works there now); every other kind only from the
-- triggers of CRM-2.
CREATE OR REPLACE FUNCTION crm_activity_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $fn$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'crm: history is a record and cannot change'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW."kind"::text NOT IN ('NOTE', 'CONTACT') AND pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'crm: only notes and contacts are written directly; the rest of the history is written by the database'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW."kind"::text IN ('NOTE', 'CONTACT') THEN
    IF NEW."occurredAt" IS NOT NULL AND NEW."occurredAt" > now() + interval '5 minutes' THEN
      RAISE EXCEPTION 'crm: a contact is logged after it took place'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."personId" IS NOT NULL AND NEW."companyId" IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM "CrmPerson" p
                       WHERE p."id" = NEW."personId" AND p."siteId" = NEW."siteId"
                         AND p."companyId" = NEW."companyId") THEN
      RAISE EXCEPTION 'crm: a person is named together with the company they work for only'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  NEW."createdAt" := now();
  RETURN NEW;
END
$fn$;

-- =============================================================================================
-- Part 2: staff notification of a document request (DP-221 outbox, second source)
-- =============================================================================================
ALTER TABLE "LeadNotification"
  ALTER COLUMN "contactMessageId" DROP NOT NULL,
  ADD COLUMN "documentRequestId" UUID;

CREATE UNIQUE INDEX "LeadNotification_documentRequestId_key"
  ON "LeadNotification"("documentRequestId");

ALTER TABLE "LeadNotification"
  ADD CONSTRAINT "LeadNotification_documentRequestId_fkey" FOREIGN KEY ("documentRequestId")
    REFERENCES "LeadDocumentRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "LeadNotification_source"
    CHECK (num_nonnulls("contactMessageId", "documentRequestId") = 1);

-- A notification belongs to its message or request (same lead and site); a final state never
-- changes; the identity columns never change; there is no delete.
CREATE OR REPLACE FUNCTION leads_notification_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $fn$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'leads: notifications are delivery records and are never deleted'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'PENDING' OR NEW."attempts" <> 0 OR NEW."sentAt" IS NOT NULL THEN
      RAISE EXCEPTION 'leads: a new notification starts as PENDING' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT (EXISTS (SELECT 1 FROM "LeadContactMessage" m
                    WHERE m."id" = NEW."contactMessageId" AND m."leadId" = NEW."leadId"
                      AND m."siteId" = NEW."siteId")
            OR EXISTS (SELECT 1 FROM "LeadDocumentRequest" r
                       WHERE r."id" = NEW."documentRequestId" AND r."leadId" = NEW."leadId"
                         AND r."siteId" = NEW."siteId")) THEN
      RAISE EXCEPTION 'leads: a notification must belong to a contact message or document request of the same lead and site'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."id" IS DISTINCT FROM OLD."id" OR NEW."siteId" IS DISTINCT FROM OLD."siteId"
     OR NEW."leadId" IS DISTINCT FROM OLD."leadId"
     OR NEW."contactMessageId" IS DISTINCT FROM OLD."contactMessageId"
     OR NEW."documentRequestId" IS DISTINCT FROM OLD."documentRequestId"
     OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION 'leads: a notification keeps its message' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD."status" <> 'PENDING' THEN
    RAISE EXCEPTION 'leads: a % notification is final', OLD."status" USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW."attempts" < OLD."attempts" THEN
    RAISE EXCEPTION 'leads: notification attempts only grow' USING ERRCODE = 'check_violation';
  END IF;
  NEW."updatedAt" := now();
  RETURN NEW;
END
$fn$;

-- The public forms insert the notification of their own new message or request (lead context of
-- that site and e-mail: the subqueries see only that visitor's rows).
DROP POLICY notification_public_insert ON "LeadNotification";
CREATE POLICY notification_public_insert ON "LeadNotification" FOR INSERT TO dp_app
  WITH CHECK ("siteId" = (SELECT leads_rls_public_site_id())
              AND (EXISTS (SELECT 1 FROM "LeadContactMessage" m
                           WHERE m."id" = "LeadNotification"."contactMessageId"
                             AND m."siteId" = "LeadNotification"."siteId")
                   OR EXISTS (SELECT 1 FROM "LeadDocumentRequest" r
                              WHERE r."id" = "LeadNotification"."documentRequestId"
                                AND r."siteId" = "LeadNotification"."siteId")));
