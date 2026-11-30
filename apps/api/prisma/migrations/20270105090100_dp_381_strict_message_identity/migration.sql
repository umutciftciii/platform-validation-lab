-- DP-381 (ADR-032 D22, amended): a copy is the same e-mail only when its content is PROVEN equal.
--
-- Runs as dp_owner (ADR-012A). Follows 20270105090000_dp_381_email_message_identity, which is
-- left as it is (owner review of PR #218, 2026-11-30): its content key ignored punctuation and
-- case (two different e-mails — "1.000" and "1000", "yapıldı." and "yapıldı mı?" — could share a
-- key), did not cover attachments (same text, different files), and its exceptions joined a
-- copy without comparing content (this mailbox's own CRM send; on the send path, a copy found in
-- the sending mailbox; a row stored before migration 66 in the same mailbox). Now:
--
--   1. The API's content key (normalize.ts contentKeyOf, "dp-381/2") keeps case, punctuation,
--      digits and symbols; it normalises white space and Unicode composition (NFC) only, and
--      covers the To and Cc lists, the subject, the text body, the HTML's visible text, its link
--      and resource addresses, and the attachments' names, types and sizes.
--   2. "CrmEmailMessage"."contentShareable": the key proves the content — no attachment (their
--      bytes are never fetched, so name, type and size cannot prove two files equal), nothing
--      inline (cid:) or embedded (data:, objects), nothing cut to the stored limits. False for
--      every row stored before this migration.
--   3. email_message_copy_of has one rule, for every path and mailbox: both shareable, the same
--      key, send times within 15 minutes. No exception: a CRM send's provider copy, a copy the
--      sending mailbox's sync stored first and an older row of the same mailbox join only by
--      that rule; otherwise a separate row (a duplicate line at worst, never a wrong merge).
--   4. "CrmEmailOutbound"."contentKey" (set before the send by email_outbound_content, author
--      only): a lost answer is reconciled only with a copy of the same content in the sending
--      mailbox.
--   5. The operator's report and detach (migration 66) treat every row that is not shareable as
--      unverified (rows before migration 66, rows of migration 66's looser rule).
--
-- No existing row is changed, merged or removed. Tested in test/unit/crm/
-- dp-381-message-identity.test.ts, test/integration/leads.int.test.ts (DP-381 blocks) and
-- db-roles.int.test.ts.

-- =============================================================================================
-- Part 1: columns
-- =============================================================================================

ALTER TABLE "CrmEmailMessage" ADD COLUMN "contentShareable" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "CrmEmailMessage"
  ADD CONSTRAINT "CrmEmailMessage_content_shareable" CHECK (NOT "contentShareable" OR "contentKey" IS NOT NULL);

ALTER TABLE "CrmEmailOutbound" ADD COLUMN "contentKey" VARCHAR(64);
ALTER TABLE "CrmEmailOutbound"
  ADD CONSTRAINT "CrmEmailOutbound_content_key" CHECK ("contentKey" IS NULL OR "contentKey" ~ '^[0-9a-f]{64}$');

-- =============================================================================================
-- Part 2: the one copy rule (internal; no EXECUTE for anyone)
-- =============================================================================================

DROP FUNCTION email_message_copy_of(uuid, uuid, text, text, timestamptz, boolean);

-- The stored message of site `p_site` that an e-mail with Message-ID `p_imid`, content key
-- `p_key` (`p_shareable`: the key proves the content) and send time `p_sent` is a copy of; null:
-- store it on its own. Both must be shareable, with the same key, sent within 15 minutes.
CREATE FUNCTION email_message_copy_of(p_site uuid, p_imid text, p_key text, p_shareable boolean,
                                      p_sent timestamptz)
RETURNS uuid
LANGUAGE sql STABLE
SET search_path = pg_catalog, public, pg_temp AS $fn$
  SELECT e."id"
  FROM "CrmEmailMessage" e
  WHERE COALESCE(p_shareable, false)
    AND public.email_content_key(p_key) IS NOT NULL
    AND p_sent IS NOT NULL
    AND e."siteId" = p_site AND e."internetMessageId" = p_imid
    AND e."contentShareable" AND e."contentKey" = p_key
    AND abs(extract(epoch FROM e."sentAt" - p_sent)) <= 900
  ORDER BY e."createdAt", e."id"
  LIMIT 1
$fn$;

REVOKE ALL ON FUNCTION email_message_copy_of(uuid, text, text, boolean, timestamptz) FROM PUBLIC;

-- =============================================================================================
-- Part 3: the sync, the send record, the send's content key, the reconciliation
-- =============================================================================================

-- Migration 66's store, with the one copy rule and the shareable flag stored.
CREATE OR REPLACE FUNCTION email_sync_store(p_mailbox uuid, p_lease uuid, p_cursor text, p_messages jsonb,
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
  n_unlinked integer := 0;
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
               WHERE mm."mailboxId" = b."id" AND mm."providerMessageId" = m->>'providerMessageId'
                 AND mm."detachedAt" IS NULL) THEN
      n_duplicates := n_duplicates + 1;
      CONTINUE;
    END IF;
    dir := (m->>'direction')::"CrmEmailDirection";
    imid := NULLIF(lower(btrim(m->>'internetMessageId')), '');
    thread := lower(b."provider"::text) || ':' || COALESCE(NULLIF(m->>'providerThreadId', ''), m->>'providerMessageId');

    -- DP-381 (migration 67): the same e-mail found before — only a copy whose content is proven
    -- equal (email_message_copy_of): record where it was found, nothing else. Anything else with
    -- the same Message-ID, in this or another mailbox, is stored on its own.
    msg_id := NULL;
    IF imid IS NOT NULL THEN
      msg_id := public.email_message_copy_of(b."siteId", imid, m->>'contentKey',
                                             COALESCE((m->>'contentShareable')::boolean, false),
                                             (m->>'sentAt')::timestamptz);
    END IF;
    IF msg_id IS NOT NULL THEN
      PERFORM public.email_sighting_put(b."id", b."siteId", m->>'providerMessageId', msg_id,
                                        NULLIF(m->>'providerThreadId', ''), dir);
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
          AND mm."detachedAt" IS NULL
        JOIN "CrmEmailLink" l ON l."messageId" = e."id" AND l."confirmed"
        WHERE e."siteId" = b."siteId" AND e."threadKey" = thread
      LOOP
        lp := array_append(lp, rec.person_id); lc := array_append(lc, rec.company_id);
        lk := array_append(lk, true); lr := array_append(lr, 'THREAD'); la := array_append(la, NULL::text);
      END LOOP;
    END IF;

    -- EMAIL-SETUP E1: no record at all. A received e-mail is kept unlinked (the owner's Inbox;
    -- only the owner of a mailbox it was found in sees it, crm_6 policies) unless the provider
    -- marked it as bulk (promotions, social). Sent ones that concern no record are not kept.
    IF cardinality(lk) = 0 THEN
      IF dir <> 'INBOUND' OR COALESCE((m->>'bulk')::boolean, false) THEN
        n_skipped := n_skipped + 1;
        CONTINUE;
      END IF;
      n_unlinked := n_unlinked + 1;
    END IF;

    msg_id := gen_random_uuid();
    INSERT INTO "CrmEmailMessage" ("id", "siteId", "internetMessageId", "threadKey", "subject",
      "fromAddress", "fromName", "toAddresses", "ccAddresses", "sentAt", "bodyText", "bodyHtml",
      "attachments", "contentKey", "contentShareable")
    VALUES (msg_id, b."siteId", imid, left(thread, 400), left(COALESCE(m->>'subject', ''), 998),
      lower(btrim(m->>'fromAddress')), NULLIF(left(m->>'fromName', 320), ''),
      ARRAY(SELECT lower(btrim(v)) FROM jsonb_array_elements_text(COALESCE(m->'to', '[]'::jsonb)) v),
      ARRAY(SELECT lower(btrim(v)) FROM jsonb_array_elements_text(COALESCE(m->'cc', '[]'::jsonb)) v),
      (m->>'sentAt')::timestamptz, COALESCE(m->>'bodyText', ''), NULLIF(m->>'bodyHtml', ''),
      COALESCE(m->'attachments', '[]'::jsonb), public.email_content_key(m->>'contentKey'),
      public.email_content_key(m->>'contentKey') IS NOT NULL
        AND COALESCE((m->>'contentShareable')::boolean, false));
    PERFORM public.email_sighting_put(b."id", b."siteId", m->>'providerMessageId', msg_id,
                                      NULLIF(m->>'providerThreadId', ''), dir);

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
    'linked', n_linked, 'suggested', n_suggested, 'unlinked', n_unlinked);
END
$fn$;

-- Migration 66's send record, with the one copy rule (no own-mailbox exception) and the shareable
-- flag (a new parameter: the old signature goes).
DROP FUNCTION email_outbound_sent(uuid, text, text, text, timestamptz, text);

CREATE FUNCTION email_outbound_sent(p_id uuid, p_provider_message_id text, p_provider_thread_id text,
                                    p_internet_message_id text, p_sent_at timestamptz,
                                    p_content_key text, p_content_shareable boolean)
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
  WHERE mm."mailboxId" = b."id" AND mm."providerMessageId" = pid AND mm."detachedAt" IS NULL;
  IF msg_id IS NULL AND imid IS NOT NULL THEN
    -- DP-381 (migration 67): only a copy whose content is proven equal (the sync of this or
    -- another mailbox may have stored it first); never by the Message-ID alone.
    msg_id := public.email_message_copy_of(o."siteId", imid, p_content_key,
                                           COALESCE(p_content_shareable, false),
                                           COALESCE(p_sent_at, now()));
  END IF;
  IF msg_id IS NULL THEN
    -- The conversation of the answered e-mail, else the provider's own thread.
    SELECT e."threadKey" INTO thread FROM "CrmEmailMessage" e WHERE e."id" = o."replyToMessageId";
    thread := COALESCE(thread, lower(b."provider"::text) || ':' || COALESCE(tid, pid));
    msg_id := gen_random_uuid();
    INSERT INTO "CrmEmailMessage" ("id", "siteId", "internetMessageId", "threadKey", "subject",
      "fromAddress", "fromName", "toAddresses", "ccAddresses", "sentAt", "bodyText", "bodyHtml",
      "attachments", "sentFromCrm", "contentKey", "contentShareable")
    VALUES (msg_id, o."siteId", imid, left(thread, 400), o."subject", b."address", NULL,
      o."toAddresses", o."ccAddresses", COALESCE(p_sent_at, now()), o."bodyText", NULL, '[]'::jsonb,
      true, public.email_content_key(p_content_key),
      public.email_content_key(p_content_key) IS NOT NULL AND COALESCE(p_content_shareable, false));
    fresh := true;
  ELSE
    UPDATE "CrmEmailMessage" e SET "sentFromCrm" = true WHERE e."id" = msg_id;
  END IF;
  PERFORM public.email_sighting_put(b."id", o."siteId", pid, msg_id, tid, 'OUTBOUND');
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

REVOKE ALL ON FUNCTION email_outbound_sent(uuid, text, text, text, timestamptz, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION email_outbound_sent(uuid, text, text, text, timestamptz, text, boolean) TO dp_app;

-- The content key of the author's send in progress (staff session, SENDING), recorded before the
-- provider is called; the reconciliation compares it with the copy the sync finds.
CREATE FUNCTION email_outbound_content(p_id uuid, p_content_key text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  uid uuid := public.leads_rls_staff_user_id();
  k text := public.email_content_key(p_content_key);
BEGIN
  IF uid IS NULL OR k IS NULL THEN RETURN false; END IF;
  UPDATE "CrmEmailOutbound" o SET "contentKey" = k, "updatedAt" = now()
  WHERE o."id" = p_id AND o."ownerUserId" = uid AND o."status" = 'SENDING';
  RETURN FOUND;
END
$fn$;

REVOKE ALL ON FUNCTION email_outbound_content(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION email_outbound_content(uuid, text) TO dp_app;

-- A send of `p_mailbox` still SENDING after 5 minutes, or FAILED without a provider answer, is
-- SENT when the sync has found, in that same mailbox, a copy with its Message-ID AND its content
-- key (a send without a recorded key is never reconciled). Each send once, oldest copy first.
CREATE OR REPLACE FUNCTION email_outbound_reconcile(p_mailbox uuid)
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
      AND e."contentKey" = o."contentKey"
    JOIN "CrmEmailMailboxMessage" mm ON mm."messageId" = e."id" AND mm."mailboxId" = o."mailboxId"
      AND mm."detachedAt" IS NULL
    WHERE o."mailboxId" = p_mailbox AND o."internetMessageId" IS NOT NULL AND o."contentKey" IS NOT NULL
      AND ((o."status" = 'SENDING' AND o."lastAttemptAt" < now() - interval '5 minutes')
           OR (o."status" = 'FAILED' AND o."lastErrorCode" IN ('timeout', 'network_error', 'provider_unavailable', 'outcome_unknown')))
    ORDER BY o."id", e."createdAt", e."id"
    FOR UPDATE OF o SKIP LOCKED
  LOOP
    UPDATE "CrmEmailOutbound" x SET "status" = 'SENT', "providerMessageId" = rec.pid,
      "messageId" = rec.message_id, "sentAt" = rec.sent_at, "lastErrorCode" = NULL, "updatedAt" = now()
    WHERE x."id" = rec.outbound_id AND x."status" <> 'SENT';
    CONTINUE WHEN NOT FOUND;
    PERFORM public.email_outbound_link(rec.outbound_id, rec.message_id);
    UPDATE "CrmEmailMessage" e SET "sentFromCrm" = true WHERE e."id" = rec.message_id;
    n := n + 1;
  END LOOP;
  RETURN n;
END
$fn$;

-- =============================================================================================
-- Part 4: the operator's review covers every unverified row (dp_owner only)
-- =============================================================================================

-- Messages whose content is not proven (not shareable) that mailboxes of two or more owners hold.
CREATE OR REPLACE FUNCTION email_legacy_shared_report()
RETURNS TABLE ("messageId" uuid, "siteId" uuid, "mailboxes" integer, "owners" integer,
               "firstMailboxId" uuid, "confirmedLinks" integer)
LANGUAGE sql STABLE
SET search_path = pg_catalog, public, pg_temp AS $fn$
  SELECT e."id", e."siteId", count(*)::integer, count(DISTINCT b."ownerUserId")::integer,
         (array_agg(mm."mailboxId" ORDER BY mm."createdAt", mm."providerMessageId"))[1],
         (SELECT count(*)::integer FROM "CrmEmailLink" l WHERE l."messageId" = e."id" AND l."confirmed")
  FROM "CrmEmailMessage" e
  JOIN "CrmEmailMailboxMessage" mm ON mm."messageId" = e."id" AND mm."detachedAt" IS NULL
  JOIN "CrmMailbox" b ON b."id" = mm."mailboxId"
  WHERE NOT e."contentShareable"
  GROUP BY e."id", e."siteId"
  HAVING count(DISTINCT b."ownerUserId") > 1
  ORDER BY e."siteId", e."id"
$fn$;

-- As in migration 66; "not_legacy" now means: a shareable (proven) message.
CREATE OR REPLACE FUNCTION email_legacy_shared_detach(p_message uuid, p_mailbox uuid)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  e "CrmEmailMessage"%ROWTYPE;
  first_box uuid;
  owners integer;
  resync boolean;
BEGIN
  SELECT * INTO e FROM "CrmEmailMessage" x WHERE x."id" = p_message FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome', 'not_found'); END IF;
  IF e."contentShareable" THEN RETURN jsonb_build_object('outcome', 'not_legacy'); END IF;
  PERFORM 1 FROM "CrmEmailMailboxMessage" mm
  WHERE mm."messageId" = p_message AND mm."mailboxId" = p_mailbox AND mm."detachedAt" IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome', 'not_found'); END IF;
  SELECT mm."mailboxId" INTO first_box FROM "CrmEmailMailboxMessage" mm
  WHERE mm."messageId" = p_message
  ORDER BY mm."createdAt", mm."providerMessageId" LIMIT 1;
  IF first_box = p_mailbox THEN RETURN jsonb_build_object('outcome', 'first_mailbox'); END IF;
  SELECT count(DISTINCT b."ownerUserId") INTO owners
  FROM "CrmEmailMailboxMessage" mm JOIN "CrmMailbox" b ON b."id" = mm."mailboxId"
  WHERE mm."messageId" = p_message AND mm."detachedAt" IS NULL;
  IF owners < 2 THEN RETURN jsonb_build_object('outcome', 'not_shared'); END IF;
  UPDATE "CrmEmailMailboxMessage" mm SET "detachedAt" = now()
  WHERE mm."messageId" = p_message AND mm."mailboxId" = p_mailbox;
  UPDATE "CrmMailbox" b SET "syncCursor" = NULL, "nextSyncAt" = now(), "leaseToken" = NULL,
    "leaseUntil" = NULL, "updatedAt" = now()
  WHERE b."id" = p_mailbox AND b."status" IN ('CONNECTED', 'ERROR');
  resync := FOUND;
  RETURN jsonb_build_object('outcome', 'detached', 'resync', resync);
END
$fn$;
