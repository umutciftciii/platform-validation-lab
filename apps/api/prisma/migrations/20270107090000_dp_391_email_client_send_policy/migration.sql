-- DP-391 (ADR-032 D24): the CRM e-mail client — the platform's send policy (TEST / LIVE) and the
-- read state of received e-mail.
--
-- Runs as dp_owner (ADR-012A). Additive: two tables, one column, six SECURITY DEFINER functions;
-- nothing existing is replaced.
--
--   1. "EmailSendPolicy" (one row at most): the platform's send mode, chosen by the system owner
--      (System administration → E-mail sending). No row = TEST: nothing changes for a deployment
--      until the owner chooses LIVE. TEST sends only to the allowed addresses and domains
--      ("EmailSendAllowEntry" plus the deployment's DP_EMAIL_SEND_ALLOWLIST, combined in the API);
--      LIVE to any valid address. The API applies the policy to every send and retry, for every
--      provider, before anything is recorded (email-send.service.ts).
--   2. dp_app has no privilege on either table. Writing: email_send_policy_set_mode,
--      email_send_allow_add, email_send_allow_remove — only in the designated system owner's
--      session context (email_provider_owner(), migration 20270103090000; the API also asks for
--      email_integration:manage with a fresh step-up and writes the owner audit event). Reading:
--      email_send_policy_state and email_send_allow_entries (no session needed: the policy is no
--      secret and the send path reads it in the author's request).
--   3. "CrmEmailMailboxMessage"."readAt": when the mailbox's owner opened the received e-mail in
--      the CRM (null: not yet). email_message_mark_read marks the caller's own copies of one
--      e-mail (received, not detached, in a site where they connect mailboxes). Unread in the
--      console = received, readAt null, sent after the mailbox was connected (the history scan's
--      older mail counts as read). Nothing is written back to the provider. dp_app reads the
--      column through its existing table SELECT; it has no UPDATE.
--
-- Who sees what is unchanged (crm_6 policies). Tested in test/integration/leads.int.test.ts
-- (DP-391 block) and db-roles.int.test.ts.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'email_provider_owner') THEN
    RAISE EXCEPTION 'DP-391: migration 20270103090000_email_setup_e1 must be applied first';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'email_sync_store_stream') THEN
    RAISE EXCEPTION 'DP-391: migration 20270106090000_email_setup_e3_fast_sync must be applied first';
  END IF;
END $$;

-- =============================================================================================
-- Part 1: the policy (Prisma DDL)
-- =============================================================================================

-- CreateTable
CREATE TABLE "EmailSendPolicy" (
    "id" SMALLINT NOT NULL DEFAULT 1,
    "mode" VARCHAR(8) NOT NULL DEFAULT 'TEST',
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedById" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmailSendPolicy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailSendAllowEntry" (
    "entry" VARCHAR(254) NOT NULL,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removedById" UUID,
    "removedAt" TIMESTAMPTZ(3),

    CONSTRAINT "EmailSendAllowEntry_pkey" PRIMARY KEY ("entry")
);

-- AlterTable
ALTER TABLE "CrmEmailMailboxMessage" ADD COLUMN "readAt" TIMESTAMPTZ(3);

ALTER TABLE "EmailSendPolicy"
  ADD CONSTRAINT "EmailSendPolicy_single" CHECK ("id" = 1),
  ADD CONSTRAINT "EmailSendPolicy_mode" CHECK ("mode" IN ('TEST', 'LIVE')),
  ADD CONSTRAINT "EmailSendPolicy_version" CHECK ("version" >= 1);

ALTER TABLE "EmailSendAllowEntry"
  ADD CONSTRAINT "EmailSendAllowEntry_entry" CHECK (
    "entry" = lower("entry")
    AND "entry" ~ '^([^@[:space:]<>"(),;:]+@|@)[^@[:space:]<>"(),;:]+\.[^@[:space:]<>"(),;:]+$'
  ),
  ADD CONSTRAINT "EmailSendAllowEntry_removed" CHECK (("removedAt" IS NULL) = ("removedById" IS NULL));

REVOKE ALL ON TABLE "EmailSendPolicy", "EmailSendAllowEntry" FROM dp_app;
ALTER TABLE "EmailSendPolicy" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "EmailSendAllowEntry" ENABLE ROW LEVEL SECURITY;

-- =============================================================================================
-- Part 2: the policy's functions (SECURITY DEFINER)
-- =============================================================================================

-- The policy in force: the stored row, else TEST (never chosen). No session needed.
CREATE FUNCTION email_send_policy_state()
RETURNS TABLE (mode text, version integer, updated_by uuid, updated_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
  SELECT COALESCE(p."mode", 'TEST')::text, p."version", p."updatedById", p."updatedAt"
  FROM (SELECT 1) one
  LEFT JOIN "EmailSendPolicy" p ON p."id" = 1
$fn$;

-- The platform's allowed addresses and domains (TEST), removed ones left out. No session needed.
CREATE FUNCTION email_send_allow_entries()
RETURNS TABLE (entry text, created_by uuid, created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
  SELECT e."entry"::text, e."createdById", e."createdAt"
  FROM "EmailSendAllowEntry" e WHERE e."removedAt" IS NULL ORDER BY e."entry"
$fn$;

-- Sets the mode (owner only). `p_version`: the stored version (null: nothing stored yet).
-- Answers {"outcome": "saved"|"unchanged"|"refused"|"stale", "version"}.
CREATE FUNCTION email_send_policy_set_mode(p_mode text, p_version integer)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  uid uuid := public.email_provider_owner();
  cur "EmailSendPolicy"%ROWTYPE;
  v integer;
BEGIN
  IF uid IS NULL OR p_mode IS NULL OR p_mode NOT IN ('TEST', 'LIVE') THEN
    RETURN jsonb_build_object('outcome', 'refused');
  END IF;
  SELECT * INTO cur FROM "EmailSendPolicy" p WHERE p."id" = 1 FOR UPDATE;
  IF FOUND THEN
    IF p_version IS DISTINCT FROM cur."version" THEN
      RETURN jsonb_build_object('outcome', 'stale', 'version', cur."version");
    END IF;
    IF cur."mode" = p_mode THEN
      RETURN jsonb_build_object('outcome', 'unchanged', 'version', cur."version");
    END IF;
    UPDATE "EmailSendPolicy" p SET "mode" = p_mode, "version" = cur."version" + 1,
      "updatedById" = uid, "updatedAt" = now()
    WHERE p."id" = 1
    RETURNING p."version" INTO v;
  ELSE
    -- Concurrent first saves: the second waits on the primary key and reports stale.
    IF p_version IS NOT NULL THEN
      RETURN jsonb_build_object('outcome', 'stale', 'version', NULL);
    END IF;
    IF p_mode = 'TEST' THEN
      RETURN jsonb_build_object('outcome', 'unchanged', 'version', NULL);
    END IF;
    BEGIN
      INSERT INTO "EmailSendPolicy" ("id", "mode", "version", "updatedById")
      VALUES (1, p_mode, 1, uid)
      RETURNING "version" INTO v;
    EXCEPTION WHEN unique_violation THEN
      RETURN jsonb_build_object('outcome', 'stale', 'version', NULL);
    END;
  END IF;
  RETURN jsonb_build_object('outcome', 'saved', 'version', v);
END
$fn$;

-- Adds an allowed address or @domain (owner only; lower case, at most 500 entries).
-- Answers {"outcome": "added"|"exists"|"full"|"invalid"|"refused"}.
CREATE FUNCTION email_send_allow_add(p_entry text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  uid uuid := public.email_provider_owner();
  e text := lower(btrim(p_entry));
BEGIN
  IF uid IS NULL THEN RETURN jsonb_build_object('outcome', 'refused'); END IF;
  IF e IS NULL OR length(e) > 254
     OR e !~ '^([^@[:space:]<>"(),;:]+@|@)[^@[:space:]<>"(),;:]+\.[^@[:space:]<>"(),;:]+$' THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;
  -- One writer at a time keeps the count exact.
  PERFORM pg_advisory_xact_lock(hashtext('email_send_allow'));
  IF EXISTS (SELECT 1 FROM "EmailSendAllowEntry" a WHERE a."entry" = e AND a."removedAt" IS NULL) THEN
    RETURN jsonb_build_object('outcome', 'exists');
  END IF;
  IF (SELECT count(*) FROM "EmailSendAllowEntry" a WHERE a."removedAt" IS NULL) >= 500 THEN
    RETURN jsonb_build_object('outcome', 'full');
  END IF;
  -- A removed entry comes back as a new addition (who and when are the new ones).
  INSERT INTO "EmailSendAllowEntry" ("entry", "createdById") VALUES (e, uid)
  ON CONFLICT ("entry") DO UPDATE SET "createdById" = uid, "createdAt" = now(),
    "removedById" = NULL, "removedAt" = NULL;
  RETURN jsonb_build_object('outcome', 'added');
END
$fn$;

-- Removes a saved entry (owner only): marked removed (who, when), no row is deleted (ADR-010).
-- Answers {"outcome": "removed"|"none"|"refused"}.
CREATE FUNCTION email_send_allow_remove(p_entry text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  uid uuid := public.email_provider_owner();
BEGIN
  IF uid IS NULL OR p_entry IS NULL THEN RETURN jsonb_build_object('outcome', 'refused'); END IF;
  UPDATE "EmailSendAllowEntry" a SET "removedById" = uid, "removedAt" = now()
  WHERE a."entry" = lower(btrim(p_entry)) AND a."removedAt" IS NULL;
  RETURN jsonb_build_object('outcome', CASE WHEN FOUND THEN 'removed' ELSE 'none' END);
END
$fn$;

-- =============================================================================================
-- Part 3: read state
-- =============================================================================================

-- The caller opened a received e-mail: their own copies of it become read. Answers the number of
-- copies changed (0: already read, or none of the caller's).
CREATE FUNCTION email_message_mark_read(p_message uuid)
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  uid uuid := public.leads_rls_staff_user_id();
  n integer;
BEGIN
  IF uid IS NULL OR p_message IS NULL THEN RETURN 0; END IF;
  UPDATE "CrmEmailMailboxMessage" s SET "readAt" = now()
  FROM "CrmMailbox" b
  WHERE s."messageId" = p_message
    AND s."mailboxId" = b."id" AND s."siteId" = b."siteId"
    AND b."ownerUserId" = uid
    AND s."direction" = 'INBOUND'
    AND s."detachedAt" IS NULL
    AND s."readAt" IS NULL
    AND b."siteId" = ANY (public.email_rls_user_sites(uid, 'mailbox:connect'));
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$fn$;

REVOKE ALL ON FUNCTION email_send_policy_state(), email_send_allow_entries(),
  email_send_policy_set_mode(text, integer), email_send_allow_add(text),
  email_send_allow_remove(text), email_message_mark_read(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION email_send_policy_state(), email_send_allow_entries(),
  email_send_policy_set_mode(text, integer), email_send_allow_add(text),
  email_send_allow_remove(text), email_message_mark_read(uuid) TO dp_app;
