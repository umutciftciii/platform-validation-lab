-- DP-392 (ADR-032 D25): the read state of received e-mail, per mailbox copy, kept equal between
-- the CRM and the provider (Gmail, Microsoft 365, IMAP).
--
-- Runs as dp_owner (ADR-012A). Additive: seven columns, one index, five SECURITY DEFINER
-- functions; email_sync_store_stream (EMAIL-SETUP E3) is called as it is, nothing is replaced.
--
--   1. One copy, one state. "CrmEmailMailboxMessage" is the copy of an e-mail in one mailbox;
--      its "readAt" (DP-391) is the CRM's read state of that copy only. Opening or marking an
--      e-mail changes the copy of the mailbox the caller chose (email_message_set_read): never
--      another mailbox's copy, never another member of staff's. The DP-391 entry point
--      email_message_mark_read (every own copy at once) stays but is no longer the API's.
--   2. The provider's state. "providerSeen" is the provider's read state as last told (null:
--      never told — copies stored before DP-392). The sync tells it when it lists a new received
--      copy and when the provider reports a change (Gmail history labels, Graph delta, the IMAP
--      \Seen flags of the newest Inbox messages); email_sync_store_read applies only what differs
--      from "providerSeen" (no repeated update) and never over a change the CRM is still sending
--      ("readSync" PENDING: no loop). Read at the provider → read in the CRM; unread at the
--      provider → unread in the CRM, except the first time a copy's state is told: a copy the
--      CRM already counts as read stays read (nothing that was read becomes unread by itself).
--   3. The CRM's change to the provider. A change the owner makes is queued on the copy
--      ("readSync" PENDING, "readSyncWanted"); the sync worker sends it under the mailbox's lease
--      before its next page (email_read_sync_claim / email_read_sync_done), so the same mailbox is
--      never written by two workers and the request does not wait for the provider. Outcomes:
--      done (NULL, "providerSeen" = what was sent), a temporary failure (tried again, at most five
--      times, waiting 30 s, 60 s, 120 s, …; then FAILED), FAILED (with a reason code),
--      NO_PERMISSION (the consent does not cover it) and UNSUPPORTED (an IMAP copy without a
--      Message-ID). Nothing is sent when the provider already has that state.
--   4. Consent. "CrmMailbox"."readScope": the mailbox's last consent covers changing the read
--      state (gmail.modify / Mail.ReadWrite). Only a consent the owner asked for with read
--      synchronisation sets it (email_mailbox_grant_read); existing consents are never widened
--      and every existing mailbox starts false. IMAP needs no consent (its password covers it),
--      so the functions treat an IMAP mailbox as covered. A provider that refuses the permission
--      later clears it (the console asks the owner to approve again); approving it again sends
--      the changes that waited for it.
--   5. Unread in the console (email.service.ts unreadWhere / isUnread): received, not detached,
--      "readAt" null, and either the provider's state or a change of the CRM is known, or it was
--      sent after the mailbox was connected (DP-391's rule, kept for copies never told).
--
-- Who sees what is unchanged (crm_6 policies; dp_app reads the new copy columns through its
-- table SELECT and "readScope" through a column grant; it writes none). Tested in
-- test/integration/leads.int.test.ts (DP-392 block) and db-roles.int.test.ts.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'email_message_mark_read') THEN
    RAISE EXCEPTION 'DP-392: migration 20270107090000_dp_391_email_client_send_policy must be applied first';
  END IF;
END $$;

-- =============================================================================================
-- Part 1: columns
-- =============================================================================================

ALTER TABLE "CrmMailbox" ADD COLUMN "readScope" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "CrmEmailMailboxMessage"
  ADD COLUMN "providerSeen" BOOLEAN,
  ADD COLUMN "readSync" VARCHAR(16),
  ADD COLUMN "readSyncWanted" BOOLEAN,
  ADD COLUMN "readSyncAttempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "readSyncError" VARCHAR(64),
  ADD COLUMN "readSyncAt" TIMESTAMPTZ(3);

ALTER TABLE "CrmEmailMailboxMessage"
  ADD CONSTRAINT "CrmEmailMailboxMessage_read_sync"
    CHECK ("readSync" IS NULL OR "readSync" IN ('PENDING', 'FAILED', 'NO_PERMISSION', 'UNSUPPORTED')),
  ADD CONSTRAINT "CrmEmailMailboxMessage_read_sync_wanted"
    CHECK ("readSync" IS DISTINCT FROM 'PENDING' OR "readSyncWanted" IS NOT NULL),
  ADD CONSTRAINT "CrmEmailMailboxMessage_read_sync_attempts" CHECK ("readSyncAttempts" BETWEEN 0 AND 5),
  ADD CONSTRAINT "CrmEmailMailboxMessage_read_sync_error"
    CHECK ("readSyncError" IS NULL OR "readSyncError" ~ '^[a-z_]{1,64}$');

-- CreateIndex
CREATE INDEX "CrmEmailMailboxMessage_mailboxId_readSync_idx" ON "CrmEmailMailboxMessage"("mailboxId", "readSync");

GRANT SELECT ("readScope") ON TABLE "CrmMailbox" TO dp_app;

-- =============================================================================================
-- Part 2: the owner's change (staff session)
-- =============================================================================================

-- The session's user marks their copy of received e-mail `p_message` in their own mailbox
-- `p_mailbox` read (`p_read` true) or unread. Only a received, not detached copy, in a mailbox the
-- user owns on a site where they connect mailboxes. The change is queued for the provider when
-- the provider's state differs (PENDING when the consent covers it, else NO_PERMISSION) and the
-- mailbox's next current run is brought forward. Answers {outcome: not_found | unchanged |
-- updated, readSync, providerSeen}; the same change again is `unchanged` (a FAILED one is queued
-- again: the owner's retry).
CREATE FUNCTION email_message_set_read(p_message uuid, p_mailbox uuid, p_read boolean)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  uid uuid := public.leads_rls_staff_user_id();
  b "CrmMailbox"%ROWTYPE;
  s "CrmEmailMailboxMessage"%ROWTYPE;
  sent timestamptz;
  was_unread boolean;
  push boolean;
  next_sync text;
  next_wanted boolean;
BEGIN
  IF uid IS NULL OR p_message IS NULL OR p_mailbox IS NULL OR p_read IS NULL THEN
    RETURN jsonb_build_object('outcome', 'not_found');
  END IF;
  SELECT * INTO b FROM "CrmMailbox" x
  WHERE x."id" = p_mailbox AND x."ownerUserId" = uid
    AND x."siteId" = ANY (public.email_rls_user_sites(uid, 'mailbox:connect'));
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome', 'not_found'); END IF;
  SELECT * INTO s FROM "CrmEmailMailboxMessage" mm
  WHERE mm."mailboxId" = b."id" AND mm."messageId" = p_message AND mm."siteId" = b."siteId"
    AND mm."direction" = 'INBOUND' AND mm."detachedAt" IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome', 'not_found'); END IF;
  SELECT e."sentAt" INTO sent FROM "CrmEmailMessage" e WHERE e."id" = p_message;

  was_unread := s."readAt" IS NULL
    AND (s."providerSeen" IS NOT NULL OR s."readSync" IS NOT NULL OR sent >= b."connectedAt");
  push := s."providerSeen" IS DISTINCT FROM p_read;
  next_sync := CASE
    WHEN NOT push THEN NULL
    WHEN b."status" <> 'DISCONNECTED' AND (b."readScope" OR b."provider" = 'IMAP') THEN 'PENDING'
    ELSE 'NO_PERMISSION' END;
  next_wanted := CASE WHEN push THEN p_read END;

  IF was_unread = NOT p_read AND next_sync IS NOT DISTINCT FROM s."readSync"
     AND next_wanted IS NOT DISTINCT FROM s."readSyncWanted" THEN
    RETURN jsonb_build_object('outcome', 'unchanged', 'readSync', s."readSync",
                              'providerSeen', s."providerSeen");
  END IF;

  UPDATE "CrmEmailMailboxMessage" mm SET
    "readAt" = CASE WHEN p_read THEN COALESCE(mm."readAt", now()) ELSE NULL END,
    "readSync" = next_sync,
    "readSyncWanted" = next_wanted,
    "readSyncAttempts" = 0,
    "readSyncError" = NULL,
    "readSyncAt" = now()
  WHERE mm."mailboxId" = s."mailboxId" AND mm."providerMessageId" = s."providerMessageId";

  IF next_sync = 'PENDING' AND b."status" = 'CONNECTED' THEN
    UPDATE "CrmMailbox" x SET "nextSyncAt" = LEAST(x."nextSyncAt", now())
    WHERE x."id" = b."id";
  END IF;
  RETURN jsonb_build_object('outcome', 'updated', 'readSync', next_sync,
                            'providerSeen', s."providerSeen");
END
$fn$;

-- =============================================================================================
-- Part 3: consent (staff session)
-- =============================================================================================

-- Records whether the consent `p_state` that just connected (or reconnected) `p_mailbox` covers
-- the read state, as email_mailbox_grant (CRM R3) does for sending: only the session's user, for
-- their own mailbox, within the consent's 10 minutes. Granted: the changes that waited for the
-- permission (NO_PERMISSION) are queued again.
CREATE FUNCTION email_mailbox_grant_read(p_state uuid, p_mailbox uuid, p_read boolean)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  uid uuid := public.leads_rls_staff_user_id();
BEGIN
  IF uid IS NULL OR p_read IS NULL THEN RETURN false; END IF;
  UPDATE "CrmMailbox" b SET "readScope" = p_read, "updatedAt" = now()
  WHERE b."id" = p_mailbox AND b."ownerUserId" = uid AND b."status" <> 'DISCONNECTED'
    AND b."provider" <> 'IMAP'
    AND EXISTS (SELECT 1 FROM "CrmMailboxOAuthState" s
                WHERE s."id" = p_state AND s."userId" = uid AND s."mailboxId" = p_mailbox
                  AND s."usedAt" > now() - interval '10 minutes');
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_read THEN
    UPDATE "CrmEmailMailboxMessage" mm SET "readSync" = 'PENDING', "readSyncAttempts" = 0,
      "readSyncError" = NULL, "readSyncAt" = now()
    WHERE mm."mailboxId" = p_mailbox AND mm."readSync" = 'NO_PERMISSION'
      AND mm."readSyncWanted" IS NOT NULL AND mm."detachedAt" IS NULL;
    IF FOUND THEN
      UPDATE "CrmMailbox" x SET "nextSyncAt" = LEAST(x."nextSyncAt", now())
      WHERE x."id" = p_mailbox AND x."status" = 'CONNECTED';
    END IF;
  END IF;
  RETURN true;
END
$fn$;

-- =============================================================================================
-- Part 4: the sync worker (lease holder)
-- =============================================================================================

-- The changes waiting for the provider in the claimed mailbox (at most 50, oldest first, those
-- whose retry time has come), with the e-mail's Message-ID (IMAP finds its copy by it), and
-- whether the consent covers the read state. Nothing while the module is off or the lease is not
-- the caller's.
CREATE FUNCTION email_read_sync_claim(p_mailbox uuid, p_lease uuid, p_limit integer)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  b "CrmMailbox"%ROWTYPE;
  items jsonb;
BEGIN
  IF NOT public.platform_module_hold_enabled('email_tracking') THEN
    RETURN jsonb_build_object('outcome', 'module_off', 'items', '[]'::jsonb);
  END IF;
  SELECT * INTO b FROM "CrmMailbox" x
  WHERE x."id" = p_mailbox AND x."leaseToken" = p_lease AND x."leaseUntil" > now()
    AND x."status" IN ('CONNECTED', 'ERROR');
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'lease_lost', 'items', '[]'::jsonb);
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'providerMessageId', t."providerMessageId",
           'internetMessageId', t."internetMessageId",
           'seen', t."readSyncWanted") ORDER BY t."readSyncAt", t."providerMessageId"), '[]'::jsonb)
  INTO items
  FROM (SELECT mm."providerMessageId", e."internetMessageId", mm."readSyncWanted", mm."readSyncAt"
        FROM "CrmEmailMailboxMessage" mm
        JOIN "CrmEmailMessage" e ON e."id" = mm."messageId" AND e."siteId" = mm."siteId"
        WHERE mm."mailboxId" = b."id" AND mm."readSync" = 'PENDING' AND mm."detachedAt" IS NULL
          AND mm."readSyncAt" <= now()
        ORDER BY mm."readSyncAt", mm."providerMessageId"
        LIMIT GREATEST(0, LEAST(COALESCE(p_limit, 50), 50))) t;
  RETURN jsonb_build_object('outcome', 'claimed',
                            'readScope', b."readScope" OR b."provider" = 'IMAP',
                            'items', items);
END
$fn$;

-- What the provider answered for changes of the claimed mailbox: [{providerMessageId, seen,
-- outcome: done | gone | unsupported | no_permission | retry | failed, code}]. Applied only to a
-- copy still waiting for that same change (the owner may have changed it again meanwhile: that
-- change waits for the next run). A refused permission clears the mailbox's "readScope".
-- Answers the number of copies updated.
CREATE FUNCTION email_read_sync_done(p_mailbox uuid, p_lease uuid, p_results jsonb)
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  b "CrmMailbox"%ROWTYPE;
  r jsonb;
  outcome text;
  code text;
  n integer := 0;
  k integer;
  refused boolean := false;
BEGIN
  IF NOT public.platform_module_hold_enabled('email_tracking') THEN RETURN 0; END IF;
  SELECT * INTO b FROM "CrmMailbox" x
  WHERE x."id" = p_mailbox AND x."leaseToken" = p_lease AND x."leaseUntil" > now()
    AND x."status" IN ('CONNECTED', 'ERROR')
  FOR UPDATE;
  IF NOT FOUND THEN RETURN 0; END IF;
  IF jsonb_typeof(COALESCE(p_results, '[]'::jsonb)) <> 'array'
     OR jsonb_array_length(COALESCE(p_results, '[]'::jsonb)) > 50 THEN
    RAISE EXCEPTION 'e-mail read sync: at most 50 results' USING ERRCODE = 'check_violation';
  END IF;
  FOR r IN SELECT * FROM jsonb_array_elements(COALESCE(p_results, '[]'::jsonb)) LOOP
    outcome := r->>'outcome';
    code := CASE WHEN COALESCE(r->>'code', '') ~ '^[a-z_]{1,64}$' THEN r->>'code' ELSE NULL END;
    IF outcome NOT IN ('done', 'gone', 'unsupported', 'no_permission', 'retry', 'failed') THEN
      RAISE EXCEPTION 'e-mail read sync: unknown outcome' USING ERRCODE = 'check_violation';
    END IF;
    UPDATE "CrmEmailMailboxMessage" mm SET
      "providerSeen" = CASE WHEN outcome = 'done' THEN mm."readSyncWanted" ELSE mm."providerSeen" END,
      "readSync" = CASE
        WHEN outcome = 'done' THEN NULL
        WHEN outcome = 'unsupported' THEN 'UNSUPPORTED'
        WHEN outcome = 'no_permission' THEN 'NO_PERMISSION'
        WHEN outcome = 'retry' AND mm."readSyncAttempts" + 1 < 5 THEN 'PENDING'
        ELSE 'FAILED' END,
      "readSyncWanted" = CASE WHEN outcome = 'done' THEN NULL ELSE mm."readSyncWanted" END,
      "readSyncAttempts" = CASE WHEN outcome = 'retry' THEN LEAST(mm."readSyncAttempts" + 1, 5)
                                WHEN outcome = 'done' THEN 0 ELSE mm."readSyncAttempts" END,
      "readSyncError" = CASE
        WHEN outcome = 'done' THEN NULL
        WHEN outcome = 'gone' THEN 'not_found'
        WHEN outcome = 'unsupported' THEN 'no_message_id'
        WHEN outcome = 'no_permission' THEN 'permission_denied'
        ELSE COALESCE(code, 'failed') END,
      "readSyncAt" = CASE
        WHEN outcome = 'retry' THEN now() + make_interval(secs => 30 * power(2, LEAST(mm."readSyncAttempts", 4))::integer)
        ELSE now() END
    WHERE mm."mailboxId" = b."id" AND mm."providerMessageId" = r->>'providerMessageId'
      AND mm."readSync" = 'PENDING' AND mm."readSyncWanted" = (r->>'seen')::boolean;
    GET DIAGNOSTICS k = ROW_COUNT;
    n := n + k;
    IF k > 0 AND outcome = 'no_permission' THEN refused := true; END IF;
  END LOOP;
  IF refused AND b."provider" <> 'IMAP' THEN
    UPDATE "CrmMailbox" x SET "readScope" = false, "updatedAt" = now() WHERE x."id" = b."id";
  END IF;
  RETURN n;
END
$fn$;

-- EMAIL-SETUP E3's store of a stream page (email_sync_store_stream, unchanged), then the read
-- states the page told: `p_reads` [{providerMessageId, seen}] (at most 5000), each applied to this
-- mailbox's received, not detached copy only where it differs from "providerSeen" and no change of
-- the CRM waits for the provider (PENDING). Seen → read ("readAt" kept when already set); unseen →
-- unread, unless the provider's state was never told and the CRM counts the copy read. Answers
-- the store's answer with `reads` (copies updated).
CREATE FUNCTION email_sync_store_read(p_mailbox uuid, p_lease uuid, p_stream text, p_messages jsonb,
                                      p_state jsonb, p_reads jsonb)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  r jsonb;
  n integer := 0;
BEGIN
  IF jsonb_typeof(COALESCE(p_reads, '[]'::jsonb)) <> 'array'
     OR jsonb_array_length(COALESCE(p_reads, '[]'::jsonb)) > 5000 THEN
    RAISE EXCEPTION 'e-mail sync: at most 5000 read states a page' USING ERRCODE = 'check_violation';
  END IF;
  -- The lease is checked (and given back) by the store itself; the reads follow only its success.
  r := public.email_sync_store_stream(p_mailbox, p_lease, p_stream, p_messages, p_state);
  IF r->>'outcome' IS DISTINCT FROM 'stored' OR jsonb_array_length(COALESCE(p_reads, '[]'::jsonb)) = 0 THEN
    RETURN r;
  END IF;
  WITH told AS (
    -- One state per copy (the API sends the last one it was told; a repeat is ignored here).
    SELECT DISTINCT ON (x."providerMessageId") x."providerMessageId", x."seen"
    FROM jsonb_to_recordset(p_reads) AS x("providerMessageId" text, "seen" boolean)
    WHERE x."providerMessageId" IS NOT NULL AND x."seen" IS NOT NULL
    ORDER BY x."providerMessageId"
  )
  UPDATE "CrmEmailMailboxMessage" mm SET
    "providerSeen" = t."seen",
    "readAt" = CASE
      WHEN t."seen" THEN COALESCE(mm."readAt", now())
      WHEN mm."providerSeen" IS NULL THEN mm."readAt"
      ELSE NULL END
  FROM told t
  WHERE mm."mailboxId" = p_mailbox AND mm."providerMessageId" = t."providerMessageId"
    AND mm."direction" = 'INBOUND' AND mm."detachedAt" IS NULL
    AND mm."providerSeen" IS DISTINCT FROM t."seen"
    AND mm."readSync" IS DISTINCT FROM 'PENDING';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN r || jsonb_build_object('reads', n);
END
$fn$;

-- =============================================================================================
-- Part 5: privileges
-- =============================================================================================

REVOKE ALL ON FUNCTION email_message_set_read(uuid, uuid, boolean),
  email_mailbox_grant_read(uuid, uuid, boolean), email_read_sync_claim(uuid, uuid, integer),
  email_read_sync_done(uuid, uuid, jsonb),
  email_sync_store_read(uuid, uuid, text, jsonb, jsonb, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION email_message_set_read(uuid, uuid, boolean),
  email_mailbox_grant_read(uuid, uuid, boolean), email_read_sync_claim(uuid, uuid, integer),
  email_read_sync_done(uuid, uuid, jsonb),
  email_sync_store_read(uuid, uuid, text, jsonb, jsonb, jsonb) TO dp_app;

-- DP-391's entry point: kept (unchanged body), no longer the API's — it marked every own copy at
-- once (DP-392: one mailbox's copy only). email_sync_store_stream stays callable (it is what
-- email_sync_store_read calls; on its own it stores a page without read states).
REVOKE EXECUTE ON FUNCTION email_message_mark_read(uuid) FROM dp_app;
