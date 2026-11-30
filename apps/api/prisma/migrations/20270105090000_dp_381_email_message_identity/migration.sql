-- DP-381 (ADR-032 D22): an e-mail's identity is its content, not its Message-ID alone.
--
-- Runs as dp_owner (ADR-012A). Found before the EMAIL-SETUP E2 merge: email_sync_store (E1) and
-- email_outbound_sent (R3) treated a Message-ID already stored on the site as the same e-mail and
-- only recorded where it was found. A different e-mail carrying that Message-ID (the sender
-- chooses it; it also travels in References / In-Reply-To) then attached the receiving mailbox
-- to someone else's message: its owner read another staff member's private, unlinked e-mail
-- (row-level security grants "found in my own mailbox"), and their own e-mail was not stored.
--
-- No existing row is changed, merged or removed by this migration.
--
--   1. "CrmEmailMessage"."contentKey": SHA-256 (hex) of the normalised sender, recipients,
--      subject and text body (normalize.ts contentKeyOf: NFKC, lower case, letters and digits
--      only for the body, so line wrapping, white space and punctuation that providers render
--      differently do not matter). Null for every message stored before this migration.
--   2. The site-wide unique Message-ID index becomes a plain index: two different e-mails with
--      the same Message-ID are two rows.
--   3. email_message_copy_of: the stored message a newly found e-mail is a copy of, or null.
--      Only (a) the same content key with the send time within 15 minutes (a genuine copy, from
--      any mailbox of the site and any provider), (b) this mailbox's own send from the CRM (the
--      provider's copy of what it sent), (c) a message stored before this migration that was
--      already found in this very mailbox, or (d) only for the send path, a copy this mailbox's
--      sync stored first. Anything doubtful is stored on its own: a duplicate row costs a line on
--      a timeline, a wrong match costs privacy.
--   4. "CrmEmailMailboxMessage"."detachedAt" and two operator functions (not executable by the
--      API) for messages stored before this migration and found in mailboxes of different
--      owners — the only rows the old rule may have mismatched (their content cannot tell):
--      email_legacy_shared_report() lists them (ids and counts, no content);
--      email_legacy_shared_detach(message, mailbox) detaches one later mailbox from one such
--      message (never the first mailbox, whose content it is) and restarts that mailbox's sync,
--      which stores its own copy again under the new rule (a genuine copy gets its own row, as
--      the old row has no content key). Nothing runs automatically; the runbook is ADR-032 D22.
--      A detached sighting is invisible to staff (policy, email_rls_in_own_mailbox) and to the
--      send path (a reply needs the e-mail in the sender's mailbox).
--   5. email_sync_store, email_outbound_sent (new parameter: the content key the API computed
--      for the send), email_outbound_begin / _retry (replies), email_outbound_reconcile
--      (several rows may share a Message-ID now) are replaced accordingly.
--
-- Tested in test/integration/leads.int.test.ts (EMAIL-SETUP E1 and DP-381 blocks) and
-- db-roles.int.test.ts.

-- =============================================================================================
-- Part 1: columns and indexes
-- =============================================================================================

DROP INDEX "CrmEmailMessage_siteId_internetMessageId_key";
CREATE INDEX "CrmEmailMessage_siteId_internetMessageId_idx" ON "CrmEmailMessage"("siteId", "internetMessageId");

ALTER TABLE "CrmEmailMessage" ADD COLUMN "contentKey" VARCHAR(64);
ALTER TABLE "CrmEmailMessage"
  ADD CONSTRAINT "CrmEmailMessage_content_key" CHECK ("contentKey" IS NULL OR "contentKey" ~ '^[0-9a-f]{64}$');

ALTER TABLE "CrmEmailMailboxMessage" ADD COLUMN "detachedAt" TIMESTAMPTZ(3);

-- =============================================================================================
-- Part 2: helpers (called by the SECURITY DEFINER functions only; no EXECUTE for anyone)
-- =============================================================================================

-- A content key as the API computes it (64 lower-case hex characters), or null.
CREATE FUNCTION email_content_key(p_key text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT CASE WHEN p_key ~ '^[0-9a-f]{64}$' THEN p_key END
$fn$;

-- The stored message of site `p_site` that an e-mail with Message-ID `p_imid`, content key
-- `p_key` and send time `p_sent`, found in mailbox `p_mailbox`, is a copy of; null: store it on
-- its own. `p_own_any`: the send path, where the sync of the sending mailbox may have stored the
-- provider's copy of this very send first.
CREATE FUNCTION email_message_copy_of(p_mailbox uuid, p_site uuid, p_imid text, p_key text,
                                      p_sent timestamptz, p_own_any boolean)
RETURNS uuid
LANGUAGE sql STABLE
SET search_path = pg_catalog, public, pg_temp AS $fn$
  SELECT e."id"
  FROM "CrmEmailMessage" e
  WHERE e."siteId" = p_site AND e."internetMessageId" = p_imid
    AND (
      -- The same content, sent within 15 minutes: a genuine copy, from any mailbox.
      (public.email_content_key(p_key) IS NOT NULL AND e."contentKey" = p_key
       AND p_sent IS NOT NULL AND abs(extract(epoch FROM e."sentAt" - p_sent)) <= 900)
      -- This mailbox's own send from the CRM: the provider's copy of it.
      OR EXISTS (SELECT 1 FROM "CrmEmailOutbound" o
                 WHERE o."messageId" = e."id" AND o."mailboxId" = p_mailbox)
      -- Found in this very mailbox before: stored before migration 66 (no key to compare), or,
      -- on the send path, the sync's copy of this send.
      OR ((e."contentKey" IS NULL OR p_own_any)
          AND EXISTS (SELECT 1 FROM "CrmEmailMailboxMessage" mm
                      WHERE mm."messageId" = e."id" AND mm."mailboxId" = p_mailbox
                        AND mm."detachedAt" IS NULL)))
  ORDER BY EXISTS (SELECT 1 FROM "CrmEmailMailboxMessage" mm
                   WHERE mm."messageId" = e."id" AND mm."mailboxId" = p_mailbox
                     AND mm."detachedAt" IS NULL) DESC,
           e."createdAt", e."id"
  LIMIT 1
$fn$;

-- Records that mailbox `p_mailbox` holds message `p_message` under the provider id `p_pid`. A
-- sighting the operator detached (same provider id) is attached to `p_message` again (the
-- mailbox's own copy, stored anew); one row per mailbox and message. True: recorded now.
CREATE FUNCTION email_sighting_put(p_mailbox uuid, p_site uuid, p_pid text, p_message uuid,
                                   p_tid text, p_dir "CrmEmailDirection")
RETURNS boolean
LANGUAGE plpgsql VOLATILE
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  s "CrmEmailMailboxMessage"%ROWTYPE;
BEGIN
  SELECT * INTO s FROM "CrmEmailMailboxMessage" mm
  WHERE mm."mailboxId" = p_mailbox AND mm."providerMessageId" = p_pid
  FOR UPDATE;
  IF FOUND THEN
    IF s."detachedAt" IS NULL THEN RETURN false; END IF;
    IF EXISTS (SELECT 1 FROM "CrmEmailMailboxMessage" mm
               WHERE mm."mailboxId" = p_mailbox AND mm."messageId" = p_message
                 AND mm."providerMessageId" <> p_pid) THEN
      RETURN false;
    END IF;
    UPDATE "CrmEmailMailboxMessage" mm SET "messageId" = p_message, "providerThreadId" = p_tid,
      "direction" = p_dir, "detachedAt" = NULL
    WHERE mm."mailboxId" = p_mailbox AND mm."providerMessageId" = p_pid;
    RETURN true;
  END IF;
  INSERT INTO "CrmEmailMailboxMessage" ("mailboxId", "providerMessageId", "messageId", "siteId",
                                        "providerThreadId", "direction")
  VALUES (p_mailbox, p_pid, p_message, p_site, p_tid, p_dir)
  ON CONFLICT DO NOTHING;
  RETURN FOUND;
END
$fn$;

REVOKE ALL ON FUNCTION email_content_key(text),
  email_message_copy_of(uuid, uuid, text, text, timestamptz, boolean),
  email_sighting_put(uuid, uuid, text, uuid, text, "CrmEmailDirection") FROM PUBLIC;

-- =============================================================================================
-- Part 3: the sync, the send and the reconciliation
-- =============================================================================================

-- EMAIL-SETUP E1's store, with DP-381: copies by content (email_message_copy_of), the content key
-- stored, detached sightings ignored (a detached provider id is stored anew).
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

    -- DP-381: the same e-mail found before (another copy in this mailbox, this mailbox's own send
    -- from the CRM, or a copy in another mailbox with the same content): record where it was
    -- found, nothing else. The Message-ID alone never decides: a different e-mail with the same
    -- Message-ID is stored on its own (email_message_copy_of).
    msg_id := NULL;
    IF imid IS NOT NULL THEN
      msg_id := public.email_message_copy_of(b."id", b."siteId", imid, m->>'contentKey',
                                             (m->>'sentAt')::timestamptz, false);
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
      "attachments", "contentKey")
    VALUES (msg_id, b."siteId", imid, left(thread, 400), left(COALESCE(m->>'subject', ''), 998),
      lower(btrim(m->>'fromAddress')), NULLIF(left(m->>'fromName', 320), ''),
      ARRAY(SELECT lower(btrim(v)) FROM jsonb_array_elements_text(COALESCE(m->'to', '[]'::jsonb)) v),
      ARRAY(SELECT lower(btrim(v)) FROM jsonb_array_elements_text(COALESCE(m->'cc', '[]'::jsonb)) v),
      (m->>'sentAt')::timestamptz, COALESCE(m->>'bodyText', ''), NULLIF(m->>'bodyHtml', ''),
      COALESCE(m->'attachments', '[]'::jsonb), public.email_content_key(m->>'contentKey'));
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

-- CRM R3's sent record, with DP-381: the content key of the send (computed by the API from what
-- it sent), copies by content, detached sightings ignored. A new parameter: the old signature goes.
DROP FUNCTION email_outbound_sent(uuid, text, text, text, timestamptz);

CREATE FUNCTION email_outbound_sent(p_id uuid, p_provider_message_id text, p_provider_thread_id text,
                                    p_internet_message_id text, p_sent_at timestamptz,
                                    p_content_key text)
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
    -- DP-381: this mailbox's copy found by the sync, or another mailbox's copy with the same
    -- content; never another mailbox's e-mail by its Message-ID alone.
    msg_id := public.email_message_copy_of(b."id", o."siteId", imid, p_content_key,
                                           COALESCE(p_sent_at, now()), true);
  END IF;
  IF msg_id IS NULL THEN
    -- The conversation of the answered e-mail, else the provider's own thread.
    SELECT e."threadKey" INTO thread FROM "CrmEmailMessage" e WHERE e."id" = o."replyToMessageId";
    thread := COALESCE(thread, lower(b."provider"::text) || ':' || COALESCE(tid, pid));
    msg_id := gen_random_uuid();
    INSERT INTO "CrmEmailMessage" ("id", "siteId", "internetMessageId", "threadKey", "subject",
      "fromAddress", "fromName", "toAddresses", "ccAddresses", "sentAt", "bodyText", "bodyHtml",
      "attachments", "sentFromCrm", "contentKey")
    VALUES (msg_id, o."siteId", imid, left(thread, 400), o."subject", b."address", NULL,
      o."toAddresses", o."ccAddresses", COALESCE(p_sent_at, now()), o."bodyText", NULL, '[]'::jsonb,
      true, public.email_content_key(p_content_key));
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

-- CRM R3's begin and retry, with DP-381: a reply needs the answered e-mail in the sending mailbox
-- through a sighting that is not detached.
CREATE OR REPLACE FUNCTION email_outbound_begin(p_id uuid, p_client_key uuid, p_mailbox uuid, p_to text[],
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
    WHERE mm."mailboxId" = b."id" AND mm."messageId" = p_reply_to AND mm."detachedAt" IS NULL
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

CREATE OR REPLACE FUNCTION email_outbound_retry(p_id uuid)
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
    WHERE mm."mailboxId" = b."id" AND mm."messageId" = o."replyToMessageId" AND mm."detachedAt" IS NULL
    LIMIT 1;
  END IF;
  UPDATE "CrmEmailOutbound" x SET "status" = 'SENDING', "attempts" = x."attempts" + 1,
    "lastAttemptAt" = now(), "updatedAt" = now()
  WHERE x."id" = o."id";
  RETURN QUERY SELECT o."id", 'started'::text, 'SENDING'::text, b."siteId", b."provider", b."address"::text,
    b."ownerUserId", b."tokenCiphertext", r_pid, r_tid, r_imid;
END
$fn$;

-- A send of `p_mailbox` still SENDING after 5 minutes, or FAILED without a provider answer, whose
-- Message-ID the sync has now found in that same mailbox did leave: SENT, linked like any send
-- (CRM R3). DP-381: several rows may share the Message-ID; each send is reconciled once, with the
-- copy found in its own mailbox (oldest first), never another mailbox's message.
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
    JOIN "CrmEmailMailboxMessage" mm ON mm."messageId" = e."id" AND mm."mailboxId" = o."mailboxId"
      AND mm."detachedAt" IS NULL
    WHERE o."mailboxId" = p_mailbox AND o."internetMessageId" IS NOT NULL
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

REVOKE ALL ON FUNCTION email_outbound_sent(uuid, text, text, text, timestamptz, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION email_outbound_sent(uuid, text, text, text, timestamptz, text) TO dp_app;

-- =============================================================================================
-- Part 4: row-level security — a detached sighting gives nobody anything
-- =============================================================================================

CREATE OR REPLACE FUNCTION email_rls_in_own_mailbox(p_message uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
  SELECT EXISTS (
    SELECT 1 FROM "CrmEmailMailboxMessage" mm
    JOIN "CrmMailbox" b ON b."id" = mm."mailboxId"
    WHERE mm."messageId" = p_message AND mm."detachedAt" IS NULL
      AND b."ownerUserId" = public.leads_rls_staff_user_id()
      AND b."siteId" = ANY (public.email_rls_staff_sites('mailbox:connect')))
$fn$;

DROP POLICY crm_email_mailbox_message_staff_read ON "CrmEmailMailboxMessage";
CREATE POLICY crm_email_mailbox_message_staff_read ON "CrmEmailMailboxMessage" FOR SELECT TO dp_app
  USING ("detachedAt" IS NULL
         AND (("siteId" = ANY (COALESCE((SELECT email_rls_staff_sites('email:read')), '{}'::uuid[]))
               AND "siteId" = ANY (COALESCE((SELECT crm_rls_staff_read_site_ids()), '{}'::uuid[]))
               AND email_rls_has_confirmed_link("messageId"))
              OR email_rls_mailbox_is_mine("mailboxId")));

-- =============================================================================================
-- Part 5: the operator's review of messages stored before this migration (dp_owner only)
-- =============================================================================================

-- Messages stored before this migration (no content key) that mailboxes of two or more owners
-- hold: where the old rule may have attached one owner to another's e-mail. Ids and counts only.
CREATE FUNCTION email_legacy_shared_report()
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
  WHERE e."contentKey" IS NULL
  GROUP BY e."id", e."siteId"
  HAVING count(DISTINCT b."ownerUserId") > 1
  ORDER BY e."siteId", e."id"
$fn$;

-- Detaches mailbox `p_mailbox` from message `p_message` (one listed by the report): its owner no
-- longer sees the message through that mailbox, and the mailbox's sync starts over, so it stores
-- its own copy again (separately). Refused for the first mailbox (the stored content is its
-- e-mail), for a message with a content key, and when only one owner is left. Changes no
-- content, link or other mailbox. Answers { outcome, resync }.
CREATE FUNCTION email_legacy_shared_detach(p_message uuid, p_mailbox uuid)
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
  IF e."contentKey" IS NOT NULL THEN RETURN jsonb_build_object('outcome', 'not_legacy'); END IF;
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

REVOKE ALL ON FUNCTION email_legacy_shared_report(), email_legacy_shared_detach(uuid, uuid) FROM PUBLIC;
