-- EMAIL-SETUP E3 (DP-369, ADR-032 D23): new e-mail first, the history scan behind it, quota waits.
--
-- Runs as dp_owner (ADR-012A). Follows migrations 66 and 67 (DP-381) without changing them:
-- email_sync_store (the one copy rule, matching, linking, isolation) is called as it is.
--
--   1. Two streams per mailbox. The "current" stream keeps the provider position for new mail
--      ("syncCursor", due at "nextSyncAt", as before); the "history" stream scans the chosen
--      period behind it ("historyCursor", due at "historyNextAt"). A connected mailbox's first
--      current run fixes the position "now" and hands the history stream its start (the API's
--      adapters, ADR-032 D23), so new mail is stored from the first minute, whatever the history
--      scan still has to do. Both streams store through email_sync_store: a message both find is
--      a duplicate of this mailbox the second time (nothing twice).
--   2. One lease per mailbox (two streams never call the provider at once); the claim takes the
--      current stream first whenever it is due.
--   3. Quota waits are their own state: "quotaUntil" (no claim of the mailbox before it),
--      "quotaStrikes" (lowered by one per successful page, never reset by a single page) and
--      "quotaReason". A quota wait is not a failure: the status stays, "failures" (the error
--      back-off) is not raised, no new consent is asked. A page cut short by a quota answer stores
--      what it read and keeps the rest in its position.
--   4. The history period: 7, 30 or 90 days, chosen when the mailbox is connected
--      (email_mailbox_history_window, before its first run only). NULL for every existing mailbox:
--      it keeps the deployment's DP_EMAIL_INITIAL_DAYS — nothing is changed silently.
--   5. Conversations: a reply the current stream stored before its conversation's first, linked
--      message (stored later by the history scan) gets that message's records afterwards, by the
--      THREAD rule of email_sync_store (this mailbox only, only messages without a confirmed link).
--   6. Fewer full reads: email_sync_known (which of these provider ids this mailbox already
--      holds) and email_sync_probe (which of these messages, by their headers, the store could
--      keep — a superset of email_sync_store's rules; anything else is never read in full).
--   7. The old worker entry points email_sync_claim and email_sync_fail stay (unchanged) but are
--      no longer the API's: EXECUTE is taken from dp_app, as is email_sync_store's (called only
--      through email_sync_store_stream now).
--
-- Who sees what is unchanged (crm_6 policies). Tested in test/integration/leads.int.test.ts
-- (EMAIL-SETUP E3 block) and db-roles.int.test.ts.

-- =============================================================================================
-- Part 1: columns
-- =============================================================================================

ALTER TABLE "CrmMailbox"
  ADD COLUMN "historyCursor" VARCHAR(8000),
  ADD COLUMN "historyState" VARCHAR(16) NOT NULL DEFAULT 'NONE',
  ADD COLUMN "historyWindowDays" INTEGER,
  ADD COLUMN "historyFrom" TIMESTAMPTZ(3),
  ADD COLUMN "historyUntil" TIMESTAMPTZ(3),
  ADD COLUMN "historyProcessed" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "historyTotal" INTEGER,
  ADD COLUMN "historyReachedAt" TIMESTAMPTZ(3),
  ADD COLUMN "historyNextAt" TIMESTAMPTZ(3),
  ADD COLUMN "historyGapSince" TIMESTAMPTZ(3),
  ADD COLUMN "lastCurrentSyncAt" TIMESTAMPTZ(3),
  ADD COLUMN "lastHistorySyncAt" TIMESTAMPTZ(3),
  ADD COLUMN "quotaUntil" TIMESTAMPTZ(3),
  ADD COLUMN "quotaStrikes" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "quotaReason" VARCHAR(64);

ALTER TABLE "CrmMailbox"
  ADD CONSTRAINT "CrmMailbox_history_state" CHECK ("historyState" IN ('NONE', 'RUNNING', 'DONE')),
  ADD CONSTRAINT "CrmMailbox_history_window" CHECK ("historyWindowDays" IS NULL OR "historyWindowDays" IN (7, 30, 90)),
  ADD CONSTRAINT "CrmMailbox_history_counts" CHECK ("historyProcessed" >= 0 AND ("historyTotal" IS NULL OR "historyTotal" >= 0)),
  ADD CONSTRAINT "CrmMailbox_quota_strikes" CHECK ("quotaStrikes" BETWEEN 0 AND 20),
  ADD CONSTRAINT "CrmMailbox_quota_reason" CHECK ("quotaReason" IS NULL OR "quotaReason" ~ '^[A-Za-z0-9_.-]{1,64}$');

GRANT SELECT ("historyState", "historyWindowDays", "historyFrom", "historyUntil", "historyProcessed",
  "historyTotal", "historyReachedAt", "historyNextAt", "lastCurrentSyncAt", "lastHistorySyncAt",
  "quotaUntil", "quotaStrikes", "quotaReason")
  ON TABLE "CrmMailbox" TO dp_app;

-- =============================================================================================
-- Part 2: the history period of a mailbox not yet synchronised (staff session)
-- =============================================================================================

-- The mailbox's owner (mailbox:connect on its site) sets the history period of their own mailbox
-- before its first run (right after connecting or reconnecting: no position yet). Nothing for any
-- other mailbox, a running mailbox or another value.
CREATE FUNCTION email_mailbox_history_window(p_mailbox uuid, p_days integer)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  uid uuid := public.leads_rls_staff_user_id();
BEGIN
  IF uid IS NULL OR p_days IS NULL OR p_days NOT IN (7, 30, 90) THEN RETURN false; END IF;
  UPDATE "CrmMailbox" b SET "historyWindowDays" = p_days, "updatedAt" = now()
  WHERE b."id" = p_mailbox AND b."ownerUserId" = uid AND b."syncCursor" IS NULL
    AND b."status" IN ('CONNECTED', 'ERROR')
    AND b."siteId" = ANY (public.email_rls_user_sites(uid, 'mailbox:connect'));
  RETURN FOUND;
END
$fn$;

-- =============================================================================================
-- Part 3: the worker (no session; SECURITY DEFINER; holds the module switch)
-- =============================================================================================

-- Claims the mailbox that is due longest — its current stream when that is due (always first),
-- else its history stream — for `p_lease_seconds`. A mailbox waiting for its quota is not taken.
-- The history stream runs only once the current stream holds a position (so nothing between the
-- two is missed). Nothing while the module is off; a mailbox whose owner no longer connects
-- mailboxes on its site: ERROR owner_no_access (as email_sync_claim).
CREATE FUNCTION email_sync_claim_stream(p_lease_seconds integer)
RETURNS TABLE (mailbox_id uuid, site_id uuid, provider "CrmMailboxProvider", address text,
               owner_user_id uuid, token_ciphertext text, stream text, sync_cursor text,
               history_cursor text, history_state text, history_window_days integer,
               history_gap_since timestamptz, quota_strikes integer, lease_token uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  b "CrmMailbox"%ROWTYPE;
  lease uuid := gen_random_uuid();
  s text;
BEGIN
  IF NOT public.platform_module_hold_enabled('email_tracking') THEN RETURN; END IF;
  LOOP
    SELECT * INTO b FROM "CrmMailbox" x
    WHERE x."status" IN ('CONNECTED', 'ERROR')
      AND (x."leaseUntil" IS NULL OR x."leaseUntil" < now())
      AND (x."quotaUntil" IS NULL OR x."quotaUntil" <= now())
      AND (x."nextSyncAt" <= now()
           OR (x."historyState" = 'RUNNING' AND x."historyCursor" IS NOT NULL
               AND x."syncCursor" IS NOT NULL
               AND COALESCE(x."historyNextAt", '-infinity'::timestamptz) <= now()))
    ORDER BY (x."nextSyncAt" <= now()) DESC,
             LEAST(x."nextSyncAt", COALESCE(x."historyNextAt", x."nextSyncAt")), x."id"
    LIMIT 1 FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN RETURN; END IF;
    IF b."siteId" = ANY (public.email_rls_user_sites(b."ownerUserId", 'mailbox:connect')) THEN
      EXIT;
    END IF;
    UPDATE "CrmMailbox" x SET "status" = 'ERROR', "lastErrorCode" = 'owner_no_access',
      "lastErrorAt" = now(), "nextSyncAt" = now() + interval '1 hour',
      "historyNextAt" = GREATEST(COALESCE(x."historyNextAt", now()), now() + interval '1 hour'),
      "updatedAt" = now()
    WHERE x."id" = b."id";
  END LOOP;
  s := CASE WHEN b."nextSyncAt" <= now() THEN 'current' ELSE 'history' END;
  UPDATE "CrmMailbox" x SET "leaseToken" = lease,
    "leaseUntil" = now() + make_interval(secs => GREATEST(30, LEAST(p_lease_seconds, 3600))),
    "lastSyncAt" = now(), "updatedAt" = now()
  WHERE x."id" = b."id";
  RETURN QUERY SELECT b."id", b."siteId", b."provider", b."address"::text, b."ownerUserId",
                      b."tokenCiphertext", s, b."syncCursor"::text, b."historyCursor"::text,
                      b."historyState"::text, b."historyWindowDays", b."historyGapSince", b."quotaStrikes", lease;
END
$fn$;

-- Which of `p_ids` (provider message ids, at most 1000) the claimed mailbox already holds (found
-- and not detached): those are never read again.
CREATE FUNCTION email_sync_known(p_mailbox uuid, p_lease uuid, p_ids text[])
RETURNS text[]
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
BEGIN
  IF p_ids IS NULL OR cardinality(p_ids) = 0 THEN RETURN '{}'; END IF;
  IF cardinality(p_ids) > 1000 THEN
    RAISE EXCEPTION 'e-mail sync: at most 1000 ids' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "CrmMailbox" x WHERE x."id" = p_mailbox AND x."leaseToken" = p_lease
                 AND x."leaseUntil" > now() AND x."status" IN ('CONNECTED', 'ERROR')) THEN
    RETURN '{}';
  END IF;
  RETURN ARRAY(SELECT DISTINCT mm."providerMessageId" FROM "CrmEmailMailboxMessage" mm
               WHERE mm."mailboxId" = p_mailbox AND mm."detachedAt" IS NULL
                 AND mm."providerMessageId" = ANY (p_ids));
END
$fn$;

-- Which of the messages described by their headers (at most 500 of
-- { "providerMessageId", "providerThreadId", "internetMessageId", "direction", "bulk",
--   "addresses": [..] }) email_sync_store could keep, so only those are read in full. A superset
-- of the store's rules (never smaller): a received, non-bulk e-mail (always kept); a Message-ID
-- already stored as a proven copy on the site (the store may record where it was found); any
-- other participant who is a person of the site (own e-mail or a live lead's), a company's
-- e-mail, a company's website domain (never free mail); a conversation of this mailbox with a
-- confirmed link. Answers provider ids only (no CRM data).
CREATE FUNCTION email_sync_probe(p_mailbox uuid, p_lease uuid, p_items jsonb)
RETURNS text[]
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  b "CrmMailbox"%ROWTYPE;
  m jsonb;
  addrs text[];
  thread text;
  imid text;
  keep text[] := '{}';
BEGIN
  IF jsonb_typeof(COALESCE(p_items, '[]'::jsonb)) <> 'array' OR jsonb_array_length(COALESCE(p_items, '[]'::jsonb)) > 500 THEN
    RAISE EXCEPTION 'e-mail sync: at most 500 items' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO b FROM "CrmMailbox" x WHERE x."id" = p_mailbox AND x."leaseToken" = p_lease
    AND x."leaseUntil" > now() AND x."status" IN ('CONNECTED', 'ERROR');
  IF NOT FOUND THEN RETURN '{}'; END IF;
  FOR m IN SELECT * FROM jsonb_array_elements(COALESCE(p_items, '[]'::jsonb)) LOOP
    CONTINUE WHEN COALESCE(m->>'providerMessageId', '') = '';
    IF m->>'direction' = 'INBOUND' AND NOT COALESCE((m->>'bulk')::boolean, false) THEN
      keep := array_append(keep, m->>'providerMessageId');
      CONTINUE;
    END IF;
    imid := NULLIF(lower(btrim(m->>'internetMessageId')), '');
    IF imid IS NOT NULL AND EXISTS (SELECT 1 FROM "CrmEmailMessage" e WHERE e."siteId" = b."siteId"
                                    AND e."internetMessageId" = imid AND e."contentShareable") THEN
      keep := array_append(keep, m->>'providerMessageId');
      CONTINUE;
    END IF;
    SELECT COALESCE(array_agg(DISTINCT a), '{}') INTO addrs
    FROM (SELECT lower(btrim(v)) AS a
          FROM jsonb_array_elements_text(COALESCE(m->'addresses', '[]'::jsonb)) v) x
    WHERE a <> '' AND a <> b."address" AND a ~ '^[^@\s]+@[^@\s]+$';
    IF EXISTS (SELECT 1 FROM "CrmPerson" p WHERE p."siteId" = b."siteId" AND p."email" = ANY (addrs))
       OR EXISTS (SELECT 1 FROM "CrmPersonLead" pl JOIN "Lead" l ON l."id" = pl."leadId"
                  JOIN "CrmPerson" p ON p."id" = pl."personId" AND p."siteId" = b."siteId"
                  WHERE l."siteId" = b."siteId" AND l."email" = ANY (addrs) AND l."anonymisedAt" IS NULL)
       OR EXISTS (SELECT 1 FROM "CrmCompany" c WHERE c."siteId" = b."siteId" AND c."email" = ANY (addrs))
       OR EXISTS (SELECT 1 FROM "CrmCompany" c WHERE c."siteId" = b."siteId"
                  AND public.email_website_domain(c."website") IN (
                    SELECT split_part(a, '@', 2) FROM unnest(addrs) a
                    WHERE NOT public.email_free_mail_domain(split_part(a, '@', 2)))) THEN
      keep := array_append(keep, m->>'providerMessageId');
      CONTINUE;
    END IF;
    thread := lower(b."provider"::text) || ':' || COALESCE(NULLIF(m->>'providerThreadId', ''), m->>'providerMessageId');
    IF EXISTS (SELECT 1 FROM "CrmEmailMessage" e
               JOIN "CrmEmailMailboxMessage" mm ON mm."messageId" = e."id" AND mm."mailboxId" = b."id"
                 AND mm."detachedAt" IS NULL
               JOIN "CrmEmailLink" l ON l."messageId" = e."id" AND l."confirmed"
               WHERE e."siteId" = b."siteId" AND e."threadKey" = thread) THEN
      keep := array_append(keep, m->>'providerMessageId');
    END IF;
  END LOOP;
  RETURN keep;
END
$fn$;

-- Stores one page of a claimed mailbox's stream through email_sync_store (the same transaction,
-- the same rules) and the stream's own state. `p_state`:
--   { "cursor": the stream's new position (current; null with "restart"),
--     "more": more pages wait,
--     "nextSeconds": the current stream's interval,
--     "processed": messages this page examined (history progress),
--     "reachedAt": how far the history scan has come in time (ISO; the page's edge) or null,
--     "total": the history scan's reliable total, or null (unknown),
--     "historyCursor", "historyFrom", "historyUntil": a history scan the current stream starts
--       (its first position: everything from..until the current position does not cover);
--       "historyCursor": null with "historyFrom" null → no history to scan,
--     "paceSeconds": wait before the next history page (the provider's quota, 0..3600),
--     "quotaWaitSeconds", "quotaReason": the page stopped at a quota answer; what it read is stored
--       and the mailbox waits (1..86400),
--     "restart": the provider forgot the current position: start it again "now" and scan the gap
--       since the last successful current run in the history stream }
-- Answers email_sync_store's answer.
CREATE FUNCTION email_sync_store_stream(p_mailbox uuid, p_lease uuid, p_stream text, p_messages jsonb,
                                        p_state jsonb)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  b "CrmMailbox"%ROWTYPE;
  r jsonb;
  st jsonb := COALESCE(p_state, '{}'::jsonb);
  more boolean := COALESCE((st->>'more')::boolean, false);
  restart boolean := COALESCE((st->>'restart')::boolean, false);
  processed integer := GREATEST(0, LEAST(COALESCE((st->>'processed')::integer, 0), 100000));
  pace integer := GREATEST(0, LEAST(COALESCE((st->>'paceSeconds')::integer, 0), 3600));
  qwait integer := (st->>'quotaWaitSeconds')::integer;
  qreason text := NULLIF(st->>'quotaReason', '');
  handoff boolean := st ? 'historyFrom';
BEGIN
  IF p_stream NOT IN ('current', 'history') THEN
    RAISE EXCEPTION 'e-mail sync: unknown stream' USING ERRCODE = 'check_violation';
  END IF;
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
  IF qwait IS NOT NULL THEN qwait := GREATEST(1, LEAST(qwait, 86400)); END IF;
  IF qreason IS NOT NULL AND qreason !~ '^[A-Za-z0-9_.-]{1,64}$' THEN qreason := NULL; END IF;

  r := public.email_sync_store(p_mailbox, p_lease,
         CASE WHEN p_stream = 'history' THEN b."syncCursor"
              WHEN restart THEN NULL ELSE st->>'cursor' END,
         p_messages, more, COALESCE((st->>'nextSeconds')::integer, 300));
  IF r->>'outcome' <> 'stored' THEN RETURN r; END IF;

  IF p_stream = 'current' THEN
    UPDATE "CrmMailbox" x SET
      "lastCurrentSyncAt" = now(),
      "historyGapSince" = CASE WHEN restart THEN COALESCE(b."lastCurrentSyncAt", b."lastSuccessAt") - interval '1 day'
                               WHEN handoff THEN NULL ELSE x."historyGapSince" END,
      "historyCursor" = CASE WHEN handoff THEN left(st->>'historyCursor', 8000) ELSE x."historyCursor" END,
      "historyState" = CASE WHEN NOT handoff THEN x."historyState"
                            WHEN st->>'historyCursor' IS NULL THEN 'DONE' ELSE 'RUNNING' END,
      "historyFrom" = CASE WHEN handoff THEN (st->>'historyFrom')::timestamptz ELSE x."historyFrom" END,
      "historyUntil" = CASE WHEN handoff THEN (st->>'historyUntil')::timestamptz ELSE x."historyUntil" END,
      "historyProcessed" = CASE WHEN handoff THEN 0 ELSE x."historyProcessed" END,
      "historyTotal" = CASE WHEN handoff THEN (st->>'total')::integer ELSE x."historyTotal" END,
      "historyReachedAt" = CASE WHEN handoff THEN NULL ELSE x."historyReachedAt" END,
      "historyNextAt" = CASE WHEN handoff THEN now() + make_interval(secs => pace) ELSE x."historyNextAt" END,
      "lastHistorySyncAt" = CASE WHEN handoff AND st->>'historyCursor' IS NULL THEN now() ELSE x."lastHistorySyncAt" END
    WHERE x."id" = b."id";
  ELSE
    -- email_sync_store scheduled the current stream as if this page were its own: put it back.
    UPDATE "CrmMailbox" x SET
      "nextSyncAt" = b."nextSyncAt",
      "historyCursor" = CASE WHEN more THEN left(st->>'cursor', 8000) ELSE NULL END,
      "historyState" = CASE WHEN more THEN 'RUNNING' ELSE 'DONE' END,
      "historyProcessed" = LEAST(x."historyProcessed" + processed, 2000000000),
      "historyTotal" = COALESCE((st->>'total')::integer, x."historyTotal"),
      "historyReachedAt" = COALESCE((st->>'reachedAt')::timestamptz, x."historyReachedAt"),
      "historyNextAt" = now() + make_interval(secs => pace),
      "lastHistorySyncAt" = now()
    WHERE x."id" = b."id";
  END IF;

  -- Conversations: a reply stored before its conversation's linked message (the current stream
  -- runs ahead of the history scan; Gmail lists newest first) gets the same records as the
  -- THREAD rule of email_sync_store would have given it — only a message of this mailbox without
  -- any confirmed link, only from confirmed links of messages of this mailbox in that
  -- conversation, only for the conversations of this page.
  INSERT INTO "CrmEmailLink" ("siteId", "messageId", "personId", "companyId", "confirmed", "reason",
                              "matchedAddress")
  SELECT DISTINCT b."siteId", r."id", l."personId", l."companyId", true, 'THREAD'::"CrmEmailLinkReason",
         NULL::text
  FROM (SELECT DISTINCT left(lower(b."provider"::text) || ':' ||
                             COALESCE(NULLIF(m->>'providerThreadId', ''), m->>'providerMessageId'), 400) AS k
        FROM jsonb_array_elements(COALESCE(p_messages, '[]'::jsonb)) m) t
  JOIN "CrmEmailMessage" e ON e."siteId" = b."siteId" AND e."threadKey" = t.k
  JOIN "CrmEmailMailboxMessage" em ON em."messageId" = e."id" AND em."mailboxId" = b."id"
    AND em."detachedAt" IS NULL
  JOIN "CrmEmailLink" l ON l."messageId" = e."id" AND l."confirmed"
  JOIN "CrmEmailMessage" r ON r."siteId" = b."siteId" AND r."threadKey" = t.k AND r."id" <> e."id"
  JOIN "CrmEmailMailboxMessage" rm ON rm."messageId" = r."id" AND rm."mailboxId" = b."id"
    AND rm."detachedAt" IS NULL
  WHERE NOT EXISTS (SELECT 1 FROM "CrmEmailLink" x WHERE x."messageId" = r."id" AND x."confirmed")
  ON CONFLICT DO NOTHING;

  -- Quota: a page cut short waits; a complete page lowers the strikes by one (never to zero at
  -- once, so the next page is still paced as after a refusal).
  UPDATE "CrmMailbox" x SET
    "quotaStrikes" = CASE WHEN qwait IS NOT NULL THEN LEAST(b."quotaStrikes" + 1, 20)
                          ELSE GREATEST(b."quotaStrikes" - 1, 0) END,
    "quotaUntil" = CASE WHEN qwait IS NOT NULL THEN now() + make_interval(secs => qwait) ELSE NULL END,
    "quotaReason" = CASE WHEN qwait IS NOT NULL THEN COALESCE(qreason, 'rate_limited') ELSE NULL END,
    "lastErrorCode" = CASE WHEN qwait IS NOT NULL THEN 'rate_limited' ELSE x."lastErrorCode" END,
    "lastErrorAt" = CASE WHEN qwait IS NOT NULL THEN now() ELSE x."lastErrorAt" END,
    "updatedAt" = now()
  WHERE x."id" = b."id";
  RETURN r;
END
$fn$;

-- Ends a claimed stream run that stored nothing.
--   `p_quota`: the provider's quota (rate limit, Retry-After): the mailbox waits `p_retry_seconds`
--   (the API's back-off with jitter, never shorter than Retry-After; 1..86400); the status, the
--   failures and the other stream's schedule are kept; no new consent.
--   Otherwise as email_sync_fail: REAUTH_REQUIRED, or ERROR with the doubling back-off, applied
--   to the failing stream's schedule.
CREATE FUNCTION email_sync_fail_stream(p_mailbox uuid, p_lease uuid, p_stream text, p_code text,
                                       p_reauth boolean, p_retry_seconds integer, p_quota boolean,
                                       p_reason text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  code text := CASE WHEN p_code ~ '^[a-z0-9_]{1,64}$' THEN p_code ELSE 'sync_failed' END;
  reason text := CASE WHEN p_reason ~ '^[A-Za-z0-9_.-]{1,64}$' THEN p_reason END;
BEGIN
  IF p_stream NOT IN ('current', 'history') THEN
    RAISE EXCEPTION 'e-mail sync: unknown stream' USING ERRCODE = 'check_violation';
  END IF;
  IF COALESCE(p_quota, false) AND NOT COALESCE(p_reauth, false) THEN
    UPDATE "CrmMailbox" x SET
      "quotaUntil" = now() + make_interval(secs => GREATEST(1, LEAST(COALESCE(p_retry_seconds, 60), 86400))),
      "quotaStrikes" = LEAST(x."quotaStrikes" + 1, 20),
      "quotaReason" = COALESCE(reason, code),
      "lastErrorCode" = code, "lastErrorAt" = now(),
      "leaseToken" = NULL, "leaseUntil" = NULL, "updatedAt" = now()
    WHERE x."id" = p_mailbox AND x."leaseToken" = p_lease AND x."status" IN ('CONNECTED', 'ERROR');
    RETURN FOUND;
  END IF;
  UPDATE "CrmMailbox" x SET
    "status" = CASE WHEN p_reauth THEN 'REAUTH_REQUIRED'::"CrmMailboxStatus" ELSE 'ERROR'::"CrmMailboxStatus" END,
    "lastErrorCode" = code, "lastErrorAt" = now(), "failures" = x."failures" + 1,
    "nextSyncAt" = CASE WHEN p_stream = 'current' THEN now() + make_interval(secs => GREATEST(60, LEAST(
      COALESCE(p_retry_seconds, 120)::double precision * power(2, LEAST(x."failures", 10)), 21600)))
      ELSE x."nextSyncAt" END,
    "historyNextAt" = CASE WHEN p_stream = 'history' THEN now() + make_interval(secs => GREATEST(60, LEAST(
      COALESCE(p_retry_seconds, 120)::double precision * power(2, LEAST(x."failures", 10)), 21600)))
      ELSE x."historyNextAt" END,
    "leaseToken" = NULL, "leaseUntil" = NULL, "updatedAt" = now()
  WHERE x."id" = p_mailbox AND x."leaseToken" = p_lease AND x."status" IN ('CONNECTED', 'ERROR');
  RETURN FOUND;
END
$fn$;

-- =============================================================================================
-- Part 4: privileges
-- =============================================================================================

REVOKE ALL ON FUNCTION email_mailbox_history_window(uuid, integer),
  email_sync_claim_stream(integer), email_sync_known(uuid, uuid, text[]),
  email_sync_probe(uuid, uuid, jsonb), email_sync_store_stream(uuid, uuid, text, jsonb, jsonb),
  email_sync_fail_stream(uuid, uuid, text, text, boolean, integer, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION email_mailbox_history_window(uuid, integer),
  email_sync_claim_stream(integer), email_sync_known(uuid, uuid, text[]),
  email_sync_probe(uuid, uuid, jsonb), email_sync_store_stream(uuid, uuid, text, jsonb, jsonb),
  email_sync_fail_stream(uuid, uuid, text, text, boolean, integer, boolean, text) TO dp_app;

-- The old single-stream entry points: kept (unchanged bodies), no longer callable by the API, so
-- nothing bypasses the stream bookkeeping or the quota wait.
REVOKE EXECUTE ON FUNCTION email_sync_claim(integer),
  email_sync_fail(uuid, uuid, text, boolean, integer),
  email_sync_store(uuid, uuid, text, jsonb, boolean, integer) FROM dp_app;
