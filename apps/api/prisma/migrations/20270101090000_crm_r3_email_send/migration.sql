-- CRM R3 (DP-353, ADR-032 D18): sending e-mail from the CRM through the author's own connected
-- mailbox (Gmail API / Microsoft Graph), on top of the CRM-6 integration (module "email_tracking",
-- still OFF by default and switched by the system owner only).
--
-- Runs as dp_owner (ADR-012A). Additive: one column, one enum, one table, checks, functions and
-- one policy; no existing row, column or function changes.
--
--   1. "CrmEmailMessage"."sentFromCrm": the e-mail was written and sent from the CRM (shown to
--      everyone who reads it, apart from a synchronised one and one logged by hand).
--      "CrmMailbox"."sendScope": whether the mailbox's last consent granted sending (gmail.send /
--      Mail.Send). CRM-6 consents were read-only, so every existing mailbox starts false and its
--      owner approves again (the same connect flow, "reconnected") before mail is sent.
--   2. "CrmEmailOutbound": one e-mail written in the CRM (recipients, subject, text, the record it
--      was written from, the e-mail it answers) and the state of its send: SENDING (handed to the
--      provider), SENT (the provider answered with its message id; the copy is stored as a
--      "CrmEmailMessage" OUTBOUND found in that mailbox) or FAILED (a reason code). It is never
--      SENT without the provider's answer. One send per author and client key: a repeated submit
--      of the same compose form is the same send, never a second e-mail.
--   3. Who may do what: the author, on a mailbox of their own (mailbox:connect on its site, so
--      nothing while the module is off) and with crm:manage on its site (the e-mail is written
--      on CRM records). Every write is a SECURITY DEFINER function in the author's session:
--      begin / retry (answer the encrypted tokens of that mailbox once, for the provider call),
--      tokens (refreshed ones), prepared (the Message-ID known before the send), sent, failed.
--      The author reads their own sends (policy); nobody else does.
--   4. The sent copy: stored once per site and Message-ID like every synchronised e-mail, found in
--      the sending mailbox under the provider's id, linked to the record it was written from (and
--      a person's company) as STAFF, to the records of the conversation it answers (THREAD) and
--      to the people or companies whose address it went to (PERSON_EMAIL / COMPANY_EMAIL, or
--      AMBIGUOUS suggestions for an address several records share). The sync later finds the same
--      provider id (Gmail) or the same Message-ID (Graph, whose id changes in Sent Items) and
--      imports nothing twice; a send whose answer was lost (FAILED timeout) but whose copy the
--      sync then finds by its Message-ID becomes SENT (email_outbound_reconcile).
--   5. Retention: none is invented here (DP-340 / DP-348 decide). Switching the module off keeps
--      every stored send and message.
--
-- Tested in test/integration/leads.int.test.ts (CRM R3 block) and db-roles.int.test.ts.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'email_sync_store') THEN
    RAISE EXCEPTION 'CRM R3: migration 20261229090000_crm_6_email_tracking must be applied first';
  END IF;
END $$;

-- =============================================================================================
-- Part 1: tables (Prisma DDL)
-- =============================================================================================

-- CreateEnum
CREATE TYPE "CrmEmailOutboundStatus" AS ENUM ('SENDING', 'SENT', 'FAILED');

-- AlterTable
ALTER TABLE "CrmEmailMessage" ADD COLUMN     "sentFromCrm" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "CrmMailbox" ADD COLUMN     "sendScope" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "CrmEmailOutbound" (
    "id" UUID NOT NULL,
    "siteId" UUID NOT NULL,
    "mailboxId" UUID NOT NULL,
    "ownerUserId" UUID NOT NULL,
    "clientKey" UUID NOT NULL,
    "status" "CrmEmailOutboundStatus" NOT NULL DEFAULT 'SENDING',
    "toAddresses" TEXT[],
    "ccAddresses" TEXT[],
    "subject" VARCHAR(998) NOT NULL,
    "bodyText" TEXT NOT NULL,
    "replyToMessageId" UUID,
    "personId" UUID,
    "companyId" UUID,
    "internetMessageId" VARCHAR(998),
    "providerMessageId" VARCHAR(400),
    "messageId" UUID,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastErrorCode" VARCHAR(64),
    "lastAttemptAt" TIMESTAMPTZ(3),
    "sentAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmEmailOutbound_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CrmEmailOutbound_mailboxId_siteId_idx" ON "CrmEmailOutbound"("mailboxId", "siteId");

-- CreateIndex
CREATE INDEX "CrmEmailOutbound_siteId_status_idx" ON "CrmEmailOutbound"("siteId", "status");

-- CreateIndex
CREATE INDEX "CrmEmailOutbound_ownerUserId_createdAt_idx" ON "CrmEmailOutbound"("ownerUserId", "createdAt");

-- CreateIndex
CREATE INDEX "CrmEmailOutbound_messageId_siteId_idx" ON "CrmEmailOutbound"("messageId", "siteId");

-- CreateIndex
CREATE INDEX "CrmEmailOutbound_replyToMessageId_siteId_idx" ON "CrmEmailOutbound"("replyToMessageId", "siteId");

-- CreateIndex
CREATE INDEX "CrmEmailOutbound_personId_siteId_idx" ON "CrmEmailOutbound"("personId", "siteId");

-- CreateIndex
CREATE INDEX "CrmEmailOutbound_companyId_siteId_idx" ON "CrmEmailOutbound"("companyId", "siteId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmEmailOutbound_ownerUserId_clientKey_key" ON "CrmEmailOutbound"("ownerUserId", "clientKey");

-- AddForeignKey
ALTER TABLE "CrmEmailOutbound" ADD CONSTRAINT "CrmEmailOutbound_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmEmailOutbound" ADD CONSTRAINT "CrmEmailOutbound_ownerUserId_fkey" FOREIGN KEY ("ownerUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmEmailOutbound" ADD CONSTRAINT "CrmEmailOutbound_mailboxId_siteId_fkey" FOREIGN KEY ("mailboxId", "siteId") REFERENCES "CrmMailbox"("id", "siteId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmEmailOutbound" ADD CONSTRAINT "CrmEmailOutbound_messageId_siteId_fkey" FOREIGN KEY ("messageId", "siteId") REFERENCES "CrmEmailMessage"("id", "siteId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmEmailOutbound" ADD CONSTRAINT "CrmEmailOutbound_replyToMessageId_siteId_fkey" FOREIGN KEY ("replyToMessageId", "siteId") REFERENCES "CrmEmailMessage"("id", "siteId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmEmailOutbound" ADD CONSTRAINT "CrmEmailOutbound_personId_siteId_fkey" FOREIGN KEY ("personId", "siteId") REFERENCES "CrmPerson"("id", "siteId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmEmailOutbound" ADD CONSTRAINT "CrmEmailOutbound_companyId_siteId_fkey" FOREIGN KEY ("companyId", "siteId") REFERENCES "CrmCompany"("id", "siteId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- =============================================================================================
-- Part 2: checks
-- =============================================================================================

ALTER TABLE "CrmEmailOutbound"
  ADD CONSTRAINT "CrmEmailOutbound_recipients" CHECK (
    "toAddresses" IS NOT NULL AND "ccAddresses" IS NOT NULL
    AND cardinality("toAddresses") BETWEEN 1 AND 100 AND cardinality("ccAddresses") <= 100),
  ADD CONSTRAINT "CrmEmailOutbound_subject" CHECK ("subject" !~ '[\r\n]'),
  ADD CONSTRAINT "CrmEmailOutbound_text" CHECK (char_length("bodyText") <= 100000),
  ADD CONSTRAINT "CrmEmailOutbound_message_id" CHECK (
    "internetMessageId" IS NULL OR ("internetMessageId" = lower("internetMessageId") AND "internetMessageId" !~ '\s')),
  ADD CONSTRAINT "CrmEmailOutbound_sent" CHECK (
    ("status" = 'SENT') = ("sentAt" IS NOT NULL AND "messageId" IS NOT NULL AND "providerMessageId" IS NOT NULL)),
  ADD CONSTRAINT "CrmEmailOutbound_attempts" CHECK ("attempts" BETWEEN 0 AND 10),
  ADD CONSTRAINT "CrmEmailOutbound_error" CHECK ("lastErrorCode" IS NULL OR "lastErrorCode" ~ '^[a-z0-9_]{1,64}$'),
  ADD CONSTRAINT "CrmEmailOutbound_record" CHECK ("personId" IS NULL OR "companyId" IS NULL);

-- =============================================================================================
-- Part 3: helpers (not callable by dp_app)
-- =============================================================================================

-- Whether every element is a plain lower-case address (no spaces, brackets, separators or line
-- breaks: nothing that could reach a mail header as more than one address).
CREATE FUNCTION email_outbound_addresses_ok(p_list text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT COALESCE(bool_and(a = lower(a) AND char_length(a) <= 320
                           AND a ~ '^[^@\s<>"(),;:\\]+@[^@\s<>"(),;:\\]+\.[^@\s<>"(),;:\\]+$'), true)
  FROM unnest(p_list) a
$fn$;

-- Links the stored copy `p_message` of send `p_outbound` to its CRM records (one row per record,
-- confirmed wins over a suggestion): the record it was written from (and a person's current
-- company) as STAFF, the confirmed records of the e-mail it answers (THREAD), and the recipients'
-- people or companies: one person with the address (own e-mail or a live lead's) or one company
-- with it as its general e-mail → linked; several → AMBIGUOUS suggestions for staff to resolve.
CREATE FUNCTION email_outbound_link(p_outbound uuid, p_message uuid) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  o "CrmEmailOutbound"%ROWTYPE;
  n integer;
BEGIN
  SELECT * INTO o FROM "CrmEmailOutbound" x WHERE x."id" = p_outbound;
  IF NOT FOUND THEN RETURN 0; END IF;
  WITH rcpt AS (
    SELECT DISTINCT a AS addr FROM unnest(o."toAddresses" || o."ccAddresses") a
  ), person_hits AS (
    SELECT r.addr, p."id" AS person_id, p."companyId" AS company_id,
           count(*) OVER (PARTITION BY r.addr) AS n
    FROM rcpt r
    JOIN "CrmPerson" p ON p."siteId" = o."siteId"
     AND (p."email" = r.addr
          OR EXISTS (SELECT 1 FROM "CrmPersonLead" pl JOIN "Lead" l ON l."id" = pl."leadId"
                     WHERE pl."personId" = p."id" AND l."siteId" = o."siteId"
                       AND l."email" = r.addr AND l."anonymisedAt" IS NULL))
  ), company_hits AS (
    SELECT r.addr, c."id" AS company_id, count(*) OVER (PARTITION BY r.addr) AS n
    FROM rcpt r JOIN "CrmCompany" c ON c."siteId" = o."siteId" AND c."email" = r.addr
    WHERE NOT EXISTS (SELECT 1 FROM person_hits ph WHERE ph.addr = r.addr)
  ), candidates (person_id, company_id, confirmed, reason, address, actor) AS (
    -- The record the e-mail was written from.
    SELECT o."personId", NULL::uuid, true, 'STAFF', NULL::text, o."ownerUserId" WHERE o."personId" IS NOT NULL
    UNION ALL
    SELECT NULL::uuid, p."companyId", true, 'STAFF', NULL::text, o."ownerUserId"
    FROM "CrmPerson" p WHERE p."id" = o."personId" AND p."companyId" IS NOT NULL
    UNION ALL
    SELECT NULL::uuid, o."companyId", true, 'STAFF', NULL::text, o."ownerUserId" WHERE o."companyId" IS NOT NULL
    UNION ALL
    -- The conversation it answers.
    SELECT l."personId", l."companyId", true, 'THREAD', NULL::text, NULL::uuid
    FROM "CrmEmailLink" l WHERE o."replyToMessageId" IS NOT NULL
      AND l."messageId" = o."replyToMessageId" AND l."confirmed"
    UNION ALL
    -- The recipients.
    SELECT ph.person_id, NULL::uuid, ph.n = 1, CASE WHEN ph.n = 1 THEN 'PERSON_EMAIL' ELSE 'AMBIGUOUS' END,
           ph.addr, NULL::uuid FROM person_hits ph
    UNION ALL
    SELECT NULL::uuid, ph.company_id, true, 'PERSON_EMAIL', ph.addr, NULL::uuid
    FROM person_hits ph WHERE ph.n = 1 AND ph.company_id IS NOT NULL
    UNION ALL
    SELECT NULL::uuid, ch.company_id, ch.n = 1, CASE WHEN ch.n = 1 THEN 'COMPANY_EMAIL' ELSE 'AMBIGUOUS' END,
           ch.addr, NULL::uuid FROM company_hits ch
  ), chosen AS (
    SELECT DISTINCT ON (k.person_id, k.company_id) k.*
    FROM candidates k
    ORDER BY k.person_id, k.company_id, k.confirmed DESC, (k.reason = 'STAFF') DESC, k.reason
  )
  INSERT INTO "CrmEmailLink" ("siteId", "messageId", "personId", "companyId", "confirmed", "reason",
                              "matchedAddress", "actorUserId")
  SELECT o."siteId", p_message, c.person_id, c.company_id, c.confirmed,
         c.reason::"CrmEmailLinkReason", CASE WHEN c.reason = 'STAFF' THEN NULL ELSE c.address END,
         CASE WHEN c.reason = 'STAFF' THEN c.actor END
  FROM chosen c
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  -- A suggestion of a record that is now linked by staff becomes that link.
  UPDATE "CrmEmailLink" l SET "confirmed" = true, "reason" = 'STAFF', "actorUserId" = o."ownerUserId",
    "matchedAddress" = NULL, "updatedAt" = now()
  WHERE l."messageId" = p_message AND NOT l."confirmed"
    AND ((o."personId" IS NOT NULL AND l."personId" = o."personId")
         OR (o."companyId" IS NOT NULL AND l."companyId" = o."companyId"));
  RETURN n;
END
$fn$;

REVOKE ALL ON FUNCTION email_outbound_addresses_ok(text[]), email_outbound_link(uuid, uuid) FROM PUBLIC;

-- =============================================================================================
-- Part 4: consent with sending (staff session)
-- =============================================================================================

-- Records whether the consent `p_state` that just connected (or reconnected) `p_mailbox` granted
-- sending. Only the session's user, for their own mailbox, within the consent's 10 minutes.
CREATE FUNCTION email_mailbox_grant(p_state uuid, p_mailbox uuid, p_send boolean)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  uid uuid := public.leads_rls_staff_user_id();
BEGIN
  IF uid IS NULL OR p_send IS NULL THEN RETURN false; END IF;
  UPDATE "CrmMailbox" b SET "sendScope" = p_send, "updatedAt" = now()
  WHERE b."id" = p_mailbox AND b."ownerUserId" = uid AND b."status" <> 'DISCONNECTED'
    AND EXISTS (SELECT 1 FROM "CrmMailboxOAuthState" s
                WHERE s."id" = p_state AND s."userId" = uid AND s."mailboxId" = p_mailbox
                  AND s."usedAt" > now() - interval '10 minutes');
  RETURN FOUND;
END
$fn$;

-- =============================================================================================
-- Part 5: sending (staff session; SECURITY DEFINER)
-- =============================================================================================

-- Starts a send of the session's user from their mailbox `p_mailbox`. Refused ('refused') unless
-- the module is on (held), the user connects mailboxes on its site and manages its CRM; refused
-- with a reason when the mailbox is not usable ('mailbox_unavailable': disconnected or waiting for
-- approval), has no sending consent ('send_scope_missing'), the answered e-mail is not in that
-- mailbox ('reply_not_in_mailbox'), or the record is not of that site ('record_not_here'). The
-- same client key again answers that send ('existing') without starting anything. 'started'
-- answers the mailbox's encrypted tokens (for this one provider call) and, for a reply, the
-- provider ids of the answered e-mail in that mailbox.
CREATE FUNCTION email_outbound_begin(p_id uuid, p_client_key uuid, p_mailbox uuid, p_to text[],
                                     p_cc text[], p_subject text, p_body text, p_reply_to uuid,
                                     p_person uuid, p_company uuid)
RETURNS TABLE (outbound_id uuid, outcome text, status text, site_id uuid,
               provider "CrmMailboxProvider", address text, owner_user_id uuid,
               token_ciphertext text, reply_provider_message_id text,
               reply_provider_thread_id text, reply_internet_message_id text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  uid uuid := public.leads_rls_staff_user_id();
  b "CrmMailbox"%ROWTYPE;
  ex "CrmEmailOutbound"%ROWTYPE;
  r_pid text;
  r_tid text;
  r_imid text;
BEGIN
  IF uid IS NULL OR p_id IS NULL OR p_client_key IS NULL
     OR NOT public.platform_module_hold_enabled('email_tracking') THEN
    RETURN QUERY SELECT NULL::uuid, 'refused'::text, NULL::text, NULL::uuid, NULL::"CrmMailboxProvider",
      NULL::text, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  -- One send per author and client key (serialised per key).
  PERFORM pg_advisory_xact_lock(353, hashtext(uid::text || '|' || p_client_key::text));
  SELECT * INTO ex FROM "CrmEmailOutbound" x WHERE x."ownerUserId" = uid AND x."clientKey" = p_client_key;
  IF FOUND THEN
    RETURN QUERY SELECT ex."id", 'existing'::text, ex."status"::text, ex."siteId", NULL::"CrmMailboxProvider",
      NULL::text, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  SELECT * INTO b FROM "CrmMailbox" x WHERE x."id" = p_mailbox AND x."ownerUserId" = uid FOR UPDATE;
  IF NOT FOUND
     OR NOT (b."siteId" = ANY (public.email_rls_user_sites(uid, 'mailbox:connect')))
     OR NOT (b."siteId" = ANY (public.leads_rls_user_lead_sites(uid, 'crm:manage'))) THEN
    RETURN QUERY SELECT NULL::uuid, 'refused'::text, NULL::text, NULL::uuid, NULL::"CrmMailboxProvider",
      NULL::text, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  IF b."status" NOT IN ('CONNECTED', 'ERROR') OR b."tokenCiphertext" IS NULL THEN
    RETURN QUERY SELECT NULL::uuid, 'mailbox_unavailable'::text, NULL::text, b."siteId", NULL::"CrmMailboxProvider",
      NULL::text, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  IF NOT b."sendScope" THEN
    RETURN QUERY SELECT NULL::uuid, 'send_scope_missing'::text, NULL::text, b."siteId", NULL::"CrmMailboxProvider",
      NULL::text, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  IF (p_person IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "CrmPerson" p WHERE p."id" = p_person AND p."siteId" = b."siteId"))
     OR (p_company IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "CrmCompany" c WHERE c."id" = p_company AND c."siteId" = b."siteId")) THEN
    RETURN QUERY SELECT NULL::uuid, 'record_not_here'::text, NULL::text, b."siteId", NULL::"CrmMailboxProvider",
      NULL::text, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  IF p_reply_to IS NOT NULL THEN
    SELECT mm."providerMessageId", mm."providerThreadId", e."internetMessageId"
    INTO r_pid, r_tid, r_imid
    FROM "CrmEmailMailboxMessage" mm JOIN "CrmEmailMessage" e ON e."id" = mm."messageId"
    WHERE mm."mailboxId" = b."id" AND mm."messageId" = p_reply_to
    LIMIT 1;
    IF r_pid IS NULL THEN
      RETURN QUERY SELECT NULL::uuid, 'reply_not_in_mailbox'::text, NULL::text, b."siteId", NULL::"CrmMailboxProvider",
        NULL::text, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::text;
      RETURN;
    END IF;
  END IF;
  -- The values are validated by the API; the checks below and the table's CHECKs repeat it.
  IF NOT public.email_outbound_addresses_ok(COALESCE(p_to, '{}') || COALESCE(p_cc, '{}')) THEN
    RAISE EXCEPTION 'e-mail send: invalid recipient' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO "CrmEmailOutbound" ("id", "siteId", "mailboxId", "ownerUserId", "clientKey", "status",
    "toAddresses", "ccAddresses", "subject", "bodyText", "replyToMessageId", "personId", "companyId",
    "attempts", "lastAttemptAt")
  VALUES (p_id, b."siteId", b."id", uid, p_client_key, 'SENDING', p_to, COALESCE(p_cc, '{}'),
    COALESCE(p_subject, ''), COALESCE(p_body, ''), p_reply_to, p_person, p_company, 1, now());
  RETURN QUERY SELECT p_id, 'started'::text, 'SENDING'::text, b."siteId", b."provider", b."address"::text,
    b."ownerUserId", b."tokenCiphertext", r_pid, r_tid, r_imid;
END
$fn$;

-- Sends a FAILED send of the session's user again (at most 5 attempts), or one left SENDING for
-- more than 5 minutes (the process ended before the provider answered). Same answers as begin.
CREATE FUNCTION email_outbound_retry(p_id uuid)
RETURNS TABLE (outbound_id uuid, outcome text, status text, site_id uuid,
               provider "CrmMailboxProvider", address text, owner_user_id uuid,
               token_ciphertext text, reply_provider_message_id text,
               reply_provider_thread_id text, reply_internet_message_id text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  uid uuid := public.leads_rls_staff_user_id();
  o "CrmEmailOutbound"%ROWTYPE;
  b "CrmMailbox"%ROWTYPE;
  r_pid text;
  r_tid text;
  r_imid text;
BEGIN
  IF uid IS NULL OR NOT public.platform_module_hold_enabled('email_tracking') THEN
    RETURN QUERY SELECT NULL::uuid, 'refused'::text, NULL::text, NULL::uuid, NULL::"CrmMailboxProvider",
      NULL::text, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  SELECT * INTO o FROM "CrmEmailOutbound" x WHERE x."id" = p_id AND x."ownerUserId" = uid FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT NULL::uuid, 'refused'::text, NULL::text, NULL::uuid, NULL::"CrmMailboxProvider",
      NULL::text, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  IF NOT (o."status" = 'FAILED' OR (o."status" = 'SENDING' AND o."lastAttemptAt" < now() - interval '5 minutes'))
     OR o."attempts" >= 5 THEN
    RETURN QUERY SELECT o."id", 'not_retryable'::text, o."status"::text, o."siteId", NULL::"CrmMailboxProvider",
      NULL::text, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  SELECT * INTO b FROM "CrmMailbox" x WHERE x."id" = o."mailboxId" AND x."ownerUserId" = uid FOR UPDATE;
  IF NOT FOUND
     OR NOT (b."siteId" = ANY (public.email_rls_user_sites(uid, 'mailbox:connect')))
     OR NOT (b."siteId" = ANY (public.leads_rls_user_lead_sites(uid, 'crm:manage'))) THEN
    RETURN QUERY SELECT NULL::uuid, 'refused'::text, NULL::text, NULL::uuid, NULL::"CrmMailboxProvider",
      NULL::text, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  IF b."status" NOT IN ('CONNECTED', 'ERROR') OR b."tokenCiphertext" IS NULL THEN
    RETURN QUERY SELECT o."id", 'mailbox_unavailable'::text, o."status"::text, o."siteId", NULL::"CrmMailboxProvider",
      NULL::text, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  IF NOT b."sendScope" THEN
    RETURN QUERY SELECT o."id", 'send_scope_missing'::text, o."status"::text, o."siteId", NULL::"CrmMailboxProvider",
      NULL::text, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  IF o."replyToMessageId" IS NOT NULL THEN
    SELECT mm."providerMessageId", mm."providerThreadId", e."internetMessageId"
    INTO r_pid, r_tid, r_imid
    FROM "CrmEmailMailboxMessage" mm JOIN "CrmEmailMessage" e ON e."id" = mm."messageId"
    WHERE mm."mailboxId" = b."id" AND mm."messageId" = o."replyToMessageId"
    LIMIT 1;
  END IF;
  UPDATE "CrmEmailOutbound" x SET "status" = 'SENDING', "attempts" = x."attempts" + 1,
    "lastAttemptAt" = now(), "updatedAt" = now()
  WHERE x."id" = o."id";
  RETURN QUERY SELECT o."id", 'started'::text, 'SENDING'::text, b."siteId", b."provider", b."address"::text,
    b."ownerUserId", b."tokenCiphertext", r_pid, r_tid, r_imid;
END
$fn$;

-- Stores refreshed tokens of the mailbox of a send in progress (the author's own).
CREATE FUNCTION email_outbound_tokens(p_id uuid, p_ciphertext text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  uid uuid := public.leads_rls_staff_user_id();
BEGIN
  IF uid IS NULL OR p_ciphertext IS NULL THEN RETURN false; END IF;
  UPDATE "CrmMailbox" b SET "tokenCiphertext" = p_ciphertext, "updatedAt" = now()
  FROM "CrmEmailOutbound" o
  WHERE o."id" = p_id AND o."ownerUserId" = uid AND o."status" = 'SENDING'
    AND b."id" = o."mailboxId" AND b."ownerUserId" = uid AND b."status" IN ('CONNECTED', 'ERROR');
  RETURN FOUND;
END
$fn$;

-- The Message-ID of a send in progress, known before the provider sends it (Graph drafts):
-- lets the sync recognise the sent copy even when the provider's answer is lost.
CREATE FUNCTION email_outbound_prepared(p_id uuid, p_internet_message_id text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  uid uuid := public.leads_rls_staff_user_id();
  imid text := NULLIF(lower(btrim(p_internet_message_id)), '');
BEGIN
  IF uid IS NULL OR imid IS NULL OR imid ~ '\s' OR char_length(imid) > 998 THEN RETURN false; END IF;
  UPDATE "CrmEmailOutbound" o SET "internetMessageId" = imid, "updatedAt" = now()
  WHERE o."id" = p_id AND o."ownerUserId" = uid AND o."status" = 'SENDING';
  RETURN FOUND;
END
$fn$;

-- The provider accepted the send: stores the sent copy (once per site and Message-ID), records
-- where it was found (the sending mailbox, the provider's id, OUTBOUND), links it to its records
-- and marks the send SENT. Recorded even if the module was switched off meanwhile: the e-mail
-- has left. Answers the stored message's id (null: not the author's send in progress).
CREATE FUNCTION email_outbound_sent(p_id uuid, p_provider_message_id text, p_provider_thread_id text,
                                    p_internet_message_id text, p_sent_at timestamptz)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  uid uuid := public.leads_rls_staff_user_id();
  o "CrmEmailOutbound"%ROWTYPE;
  b "CrmMailbox"%ROWTYPE;
  msg_id uuid;
  imid text := NULLIF(lower(btrim(p_internet_message_id)), '');
  pid text := NULLIF(btrim(p_provider_message_id), '');
  tid text := NULLIF(btrim(p_provider_thread_id), '');
  thread text;
  fresh boolean := false;
BEGIN
  IF uid IS NULL OR pid IS NULL OR char_length(pid) > 400 THEN RETURN NULL; END IF;
  IF imid IS NOT NULL AND (imid ~ '\s' OR char_length(imid) > 998) THEN imid := NULL; END IF;
  SELECT * INTO o FROM "CrmEmailOutbound" x
  WHERE x."id" = p_id AND x."ownerUserId" = uid AND x."status" = 'SENDING' FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO b FROM "CrmMailbox" x WHERE x."id" = o."mailboxId";
  imid := COALESCE(imid, o."internetMessageId");
  -- Already stored (the sync was faster, or the same e-mail came from another mailbox).
  SELECT mm."messageId" INTO msg_id FROM "CrmEmailMailboxMessage" mm
  WHERE mm."mailboxId" = b."id" AND mm."providerMessageId" = pid;
  IF msg_id IS NULL AND imid IS NOT NULL THEN
    SELECT e."id" INTO msg_id FROM "CrmEmailMessage" e
    WHERE e."siteId" = o."siteId" AND e."internetMessageId" = imid;
  END IF;
  IF msg_id IS NULL THEN
    -- The conversation of the answered e-mail, else the provider's own thread.
    SELECT e."threadKey" INTO thread FROM "CrmEmailMessage" e WHERE e."id" = o."replyToMessageId";
    thread := COALESCE(thread, lower(b."provider"::text) || ':' || COALESCE(tid, pid));
    msg_id := gen_random_uuid();
    INSERT INTO "CrmEmailMessage" ("id", "siteId", "internetMessageId", "threadKey", "subject",
      "fromAddress", "fromName", "toAddresses", "ccAddresses", "sentAt", "bodyText", "bodyHtml",
      "attachments", "sentFromCrm")
    VALUES (msg_id, o."siteId", imid, left(thread, 400), o."subject", b."address", NULL,
      o."toAddresses", o."ccAddresses", COALESCE(p_sent_at, now()), o."bodyText", NULL, '[]'::jsonb,
      true);
    fresh := true;
  ELSE
    UPDATE "CrmEmailMessage" e SET "sentFromCrm" = true WHERE e."id" = msg_id;
  END IF;
  INSERT INTO "CrmEmailMailboxMessage" ("mailboxId", "providerMessageId", "messageId", "siteId",
                                        "providerThreadId", "direction")
  VALUES (b."id", pid, msg_id, o."siteId", tid, 'OUTBOUND')
  ON CONFLICT DO NOTHING;
  PERFORM public.email_outbound_link(o."id", msg_id);
  UPDATE "CrmEmailOutbound" x SET "status" = 'SENT', "providerMessageId" = pid,
    "internetMessageId" = COALESCE(imid, x."internetMessageId"), "messageId" = msg_id,
    "sentAt" = COALESCE(p_sent_at, now()), "lastErrorCode" = NULL, "updatedAt" = now()
  WHERE x."id" = o."id";
  IF fresh THEN
    UPDATE "CrmMailbox" x SET "messagesStored" = x."messagesStored" + 1, "updatedAt" = now()
    WHERE x."id" = b."id";
  END IF;
  RETURN msg_id;
END
$fn$;

-- The provider refused the send or did not answer: FAILED with a reason code. `p_reauth`: the
-- grant is gone (the mailbox waits for its owner: REAUTH_REQUIRED, like a refused sync);
-- `p_scope_missing`: the consent does not cover sending (approve again).
CREATE FUNCTION email_outbound_failed(p_id uuid, p_code text, p_reauth boolean, p_scope_missing boolean)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  uid uuid := public.leads_rls_staff_user_id();
  o "CrmEmailOutbound"%ROWTYPE;
  code text := CASE WHEN p_code ~ '^[a-z0-9_]{1,64}$' THEN p_code ELSE 'send_failed' END;
BEGIN
  IF uid IS NULL THEN RETURN false; END IF;
  SELECT * INTO o FROM "CrmEmailOutbound" x
  WHERE x."id" = p_id AND x."ownerUserId" = uid AND x."status" = 'SENDING' FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE "CrmEmailOutbound" x SET "status" = 'FAILED', "lastErrorCode" = code, "updatedAt" = now()
  WHERE x."id" = o."id";
  IF COALESCE(p_scope_missing, false) THEN
    UPDATE "CrmMailbox" b SET "sendScope" = false, "updatedAt" = now()
    WHERE b."id" = o."mailboxId" AND b."ownerUserId" = uid;
  END IF;
  IF COALESCE(p_reauth, false) THEN
    UPDATE "CrmMailbox" b SET "status" = 'REAUTH_REQUIRED', "lastErrorCode" = code,
      "lastErrorAt" = now(), "leaseToken" = NULL, "leaseUntil" = NULL, "updatedAt" = now()
    WHERE b."id" = o."mailboxId" AND b."ownerUserId" = uid AND b."status" IN ('CONNECTED', 'ERROR');
  END IF;
  RETURN true;
END
$fn$;

-- =============================================================================================
-- Part 6: the worker's reconciliation (no session; holds the module switch)
-- =============================================================================================

-- After a stored page of `p_mailbox`: a send of that mailbox still SENDING after 5 minutes, or
-- FAILED without a provider answer (timeout, network_error, provider_unavailable,
-- outcome_unknown), whose Message-ID the sync has now found in that mailbox did leave: SENT,
-- linked like any send. Answers how many sends were reconciled.
CREATE FUNCTION email_outbound_reconcile(p_mailbox uuid)
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  rec record;
  n integer := 0;
BEGIN
  IF NOT public.platform_module_hold_enabled('email_tracking') THEN RETURN 0; END IF;
  FOR rec IN
    SELECT o."id" AS outbound_id, e."id" AS message_id, e."sentAt" AS sent_at, mm."providerMessageId" AS pid
    FROM "CrmEmailOutbound" o
    JOIN "CrmEmailMessage" e ON e."siteId" = o."siteId" AND e."internetMessageId" = o."internetMessageId"
    JOIN "CrmEmailMailboxMessage" mm ON mm."messageId" = e."id" AND mm."mailboxId" = o."mailboxId"
    WHERE o."mailboxId" = p_mailbox AND o."internetMessageId" IS NOT NULL
      AND ((o."status" = 'SENDING' AND o."lastAttemptAt" < now() - interval '5 minutes')
           OR (o."status" = 'FAILED' AND o."lastErrorCode" IN ('timeout', 'network_error', 'provider_unavailable', 'outcome_unknown')))
    FOR UPDATE OF o SKIP LOCKED
  LOOP
    PERFORM public.email_outbound_link(rec.outbound_id, rec.message_id);
    UPDATE "CrmEmailMessage" e SET "sentFromCrm" = true WHERE e."id" = rec.message_id;
    UPDATE "CrmEmailOutbound" x SET "status" = 'SENT', "providerMessageId" = rec.pid,
      "messageId" = rec.message_id, "sentAt" = rec.sent_at, "lastErrorCode" = NULL, "updatedAt" = now()
    WHERE x."id" = rec.outbound_id;
    n := n + 1;
  END LOOP;
  RETURN n;
END
$fn$;

REVOKE ALL ON FUNCTION email_mailbox_grant(uuid, uuid, boolean),
  email_outbound_begin(uuid, uuid, uuid, text[], text[], text, text, uuid, uuid, uuid),
  email_outbound_retry(uuid), email_outbound_tokens(uuid, text),
  email_outbound_prepared(uuid, text),
  email_outbound_sent(uuid, text, text, text, timestamptz),
  email_outbound_failed(uuid, text, boolean, boolean), email_outbound_reconcile(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION email_mailbox_grant(uuid, uuid, boolean),
  email_outbound_begin(uuid, uuid, uuid, text[], text[], text, text, uuid, uuid, uuid),
  email_outbound_retry(uuid), email_outbound_tokens(uuid, text),
  email_outbound_prepared(uuid, text),
  email_outbound_sent(uuid, text, text, text, timestamptz),
  email_outbound_failed(uuid, text, boolean, boolean), email_outbound_reconcile(uuid) TO dp_app;

-- =============================================================================================
-- Part 7: privileges and row-level security
-- =============================================================================================

-- The new mailbox column is readable like the others (never the tokens).
GRANT SELECT ("sendScope") ON TABLE "CrmMailbox" TO dp_app;

-- Sends are written only by the functions above and read only by their author.
REVOKE ALL ON TABLE "CrmEmailOutbound" FROM dp_app;
GRANT SELECT ON TABLE "CrmEmailOutbound" TO dp_app;
ALTER TABLE "CrmEmailOutbound" ENABLE ROW LEVEL SECURITY;
CREATE POLICY crm_email_outbound_author_read ON "CrmEmailOutbound" FOR SELECT TO dp_app
  USING ("ownerUserId" = (SELECT leads_rls_staff_user_id())
         AND "siteId" = ANY (COALESCE((SELECT email_rls_staff_sites('mailbox:connect')), '{}'::uuid[])));
