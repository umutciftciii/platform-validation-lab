-- EMAIL-SETUP E1 (DP-368, ADR-032 D20): central e-mail integration set-up and a real Inbox.
--
-- Runs as dp_owner (ADR-012A). Additive: one table, its checks, five SECURITY DEFINER functions;
-- two existing functions are replaced with the same signature: email_sync_store and the DP-287
-- owner-only permission list (+ email_integration:manage, part 2).
--
--   1. "EmailProviderSetting": the platform's OAuth application of each e-mail provider (Google,
--      Microsoft), managed by the system owner (System administration → E-mail integrations). A
--      row with a client wins over the environment's DP_EMAIL_GOOGLE_* / DP_EMAIL_MICROSOFT_*;
--      an emptied row (removed) or no row = the environment (deployments configured through .env
--      keep working unchanged). The client secret is stored only as secret-box ciphertext
--      (DP_EMAIL_ENC_KEYS, encrypted in the API, additional data bound to the provider).
--   2. dp_app has no privilege on the table. Writing: email_provider_save / email_provider_remove,
--      only in the system owner's session context (SystemOwner, ACTIVE staff user; the API also
--      asks for email_integration:manage with a fresh step-up). Reading: email_provider_settings
--      (the owner's page: never the ciphertext) and email_provider_credentials (the API: client id,
--      tenant and the still-encrypted secret, no session needed — the synchronisation worker runs
--      outside any request — exactly like email_sync_claim hands out encrypted mailbox tokens).
--      Neither the module switch nor the transport gates the set-up: the owner prepares it first.
--   3. email_sync_store: a received e-mail that matches no CRM record is now kept, unlinked, so the
--      Inbox shows the mailbox's mail and not only CRM mail (linking is no longer what makes an
--      e-mail visible). Bulk mail the provider classified (Gmail promotions / social) and sent
--      e-mail that concerns no record are still not kept. Matching, ambiguity (suggestions only),
--      thread links and duplicate detection are unchanged; who sees what is unchanged (crm_6
--      policies: an unlinked e-mail only the owner of a mailbox it was found in).
--
-- Tested in test/integration/leads.int.test.ts (EMAIL-SETUP E1 block) and db-roles.int.test.ts.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'email_outbound_begin') THEN
    RAISE EXCEPTION 'EMAIL-SETUP E1: migration 20270101090000_crm_r3_email_send must be applied first';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'iam_system_owner_id') THEN
    RAISE EXCEPTION 'EMAIL-SETUP E1: migration 20261120090000_dp_108_system_owner must be applied first';
  END IF;
END $$;

-- =============================================================================================
-- Part 1: the setting (Prisma DDL)
-- =============================================================================================

-- CreateTable
CREATE TABLE "EmailProviderSetting" (
    "provider" "CrmMailboxProvider" NOT NULL,
    "clientId" VARCHAR(300),
    "secretCiphertext" TEXT,
    "secretHint" VARCHAR(8),
    "tenant" VARCHAR(100),
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedById" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmailProviderSetting_pkey" PRIMARY KEY ("provider")
);

-- CreateIndex
CREATE INDEX "EmailProviderSetting_updatedById_idx" ON "EmailProviderSetting"("updatedById");

-- A client is complete (id, secret, hint) or the row is emptied; values are printable ASCII
-- without spaces (as the environment's, config.ts); the tenant only for Microsoft. (PostgreSQL
-- regular expressions allow at most 255 repetitions, so the length is checked apart.)
ALTER TABLE "EmailProviderSetting"
  ADD CONSTRAINT "EmailProviderSetting_complete" CHECK (
    ("clientId" IS NULL) = ("secretCiphertext" IS NULL)
    AND ("clientId" IS NULL) = ("secretHint" IS NULL)
    AND ("clientId" IS NOT NULL OR "tenant" IS NULL)),
  ADD CONSTRAINT "EmailProviderSetting_client" CHECK (
    "clientId" IS NULL
    OR (char_length("clientId") BETWEEN 8 AND 300 AND "clientId" ~ '^[\x21-\x7e]+$')),
  ADD CONSTRAINT "EmailProviderSetting_secret" CHECK (
    "secretCiphertext" IS NULL OR "secretCiphertext" ~ '^v[0-9]+:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$'),
  ADD CONSTRAINT "EmailProviderSetting_hint" CHECK (
    "secretHint" IS NULL OR "secretHint" ~ '^…[\x21-\x7e]{1,4}$'),
  ADD CONSTRAINT "EmailProviderSetting_tenant" CHECK (
    "tenant" IS NULL OR ("provider" = 'MICROSOFT' AND "tenant" ~ '^[A-Za-z0-9.-]{1,100}$')),
  ADD CONSTRAINT "EmailProviderSetting_version" CHECK ("version" >= 1);

REVOKE ALL ON TABLE "EmailProviderSetting" FROM dp_app;
ALTER TABLE "EmailProviderSetting" ENABLE ROW LEVEL SECURITY;

-- =============================================================================================
-- Part 2: the functions (SECURITY DEFINER)
-- =============================================================================================

-- The session's user when it is the designated system owner (ACTIVE staff), else NULL.
CREATE FUNCTION email_provider_owner() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
  SELECT u."id" FROM "User" u
  WHERE u."id" = public.leads_rls_staff_user_id()
    AND u."id" = public.iam_system_owner_id()
    AND u."status" = 'ACTIVE' AND u."kind" = 'STAFF'
$fn$;

-- The owner's page: every stored setting without its ciphertext (nothing for anyone else).
CREATE FUNCTION email_provider_settings()
RETURNS TABLE (provider "CrmMailboxProvider", client_id text, secret_hint text, tenant text,
               version integer, updated_by uuid, updated_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
BEGIN
  IF public.email_provider_owner() IS NULL THEN RETURN; END IF;
  RETURN QUERY
  SELECT s."provider", s."clientId"::text, s."secretHint"::text, s."tenant"::text, s."version",
         s."updatedById", s."updatedAt"
  FROM "EmailProviderSetting" s ORDER BY s."provider";
END
$fn$;

-- The API's view (no session: the worker reads it too): the complete clients, secret still
-- encrypted; decrypted in the API with DP_EMAIL_ENC_KEYS only.
CREATE FUNCTION email_provider_credentials()
RETURNS TABLE (provider "CrmMailboxProvider", client_id text, secret_ciphertext text, tenant text,
               version integer)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
  SELECT s."provider", s."clientId"::text, s."secretCiphertext", s."tenant"::text, s."version"
  FROM "EmailProviderSetting" s
  WHERE s."clientId" IS NOT NULL
  ORDER BY s."provider"
$fn$;

-- Saves a provider's client (owner only). `p_ciphertext` / `p_hint` null: keep the stored secret
-- (refused when none is stored). `p_version`: the stored version (null: none stored or emptied
-- — a first save). Answers {"outcome": "saved"|"refused"|"stale"|"secret_required", "version"}.
CREATE FUNCTION email_provider_save(p_provider "CrmMailboxProvider", p_client_id text,
                                    p_ciphertext text, p_hint text, p_tenant text,
                                    p_version integer)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  uid uuid := public.email_provider_owner();
  cur "EmailProviderSetting"%ROWTYPE;
  v integer;
BEGIN
  IF uid IS NULL OR p_provider IS NULL OR p_client_id IS NULL THEN
    RETURN jsonb_build_object('outcome', 'refused');
  END IF;
  IF (p_ciphertext IS NULL) <> (p_hint IS NULL) THEN
    RAISE EXCEPTION 'e-mail provider: a secret comes with its hint' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO cur FROM "EmailProviderSetting" s WHERE s."provider" = p_provider FOR UPDATE;
  IF FOUND THEN
    IF (cur."clientId" IS NULL AND p_version IS NOT NULL AND p_version <> cur."version")
       OR (cur."clientId" IS NOT NULL AND p_version IS DISTINCT FROM cur."version") THEN
      RETURN jsonb_build_object('outcome', 'stale', 'version', cur."version");
    END IF;
    IF p_ciphertext IS NULL AND cur."secretCiphertext" IS NULL THEN
      RETURN jsonb_build_object('outcome', 'secret_required');
    END IF;
    UPDATE "EmailProviderSetting" s SET
      "clientId" = p_client_id,
      "secretCiphertext" = COALESCE(p_ciphertext, cur."secretCiphertext"),
      "secretHint" = COALESCE(p_hint, cur."secretHint"),
      "tenant" = CASE WHEN p_provider = 'MICROSOFT' THEN NULLIF(p_tenant, '') END,
      "version" = cur."version" + 1,
      "updatedById" = uid,
      "updatedAt" = now()
    WHERE s."provider" = p_provider
    RETURNING s."version" INTO v;
  ELSE
    IF p_version IS NOT NULL THEN
      RETURN jsonb_build_object('outcome', 'stale', 'version', NULL);
    END IF;
    IF p_ciphertext IS NULL THEN
      RETURN jsonb_build_object('outcome', 'secret_required');
    END IF;
    INSERT INTO "EmailProviderSetting" ("provider", "clientId", "secretCiphertext", "secretHint",
                                        "tenant", "version", "updatedById")
    VALUES (p_provider, p_client_id, p_ciphertext, p_hint,
            CASE WHEN p_provider = 'MICROSOFT' THEN NULLIF(p_tenant, '') END, 1, uid)
    RETURNING "version" INTO v;
  END IF;
  RETURN jsonb_build_object('outcome', 'saved', 'version', v);
END
$fn$;

-- Empties a provider's setting (owner only): the environment's client applies again. The row
-- keeps who did it and when (no row is deleted). Answers {"outcome": "removed"|"refused"|"stale"
-- |"none", "version"}.
CREATE FUNCTION email_provider_remove(p_provider "CrmMailboxProvider", p_version integer)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  uid uuid := public.email_provider_owner();
  cur "EmailProviderSetting"%ROWTYPE;
  v integer;
BEGIN
  IF uid IS NULL OR p_provider IS NULL THEN
    RETURN jsonb_build_object('outcome', 'refused');
  END IF;
  SELECT * INTO cur FROM "EmailProviderSetting" s WHERE s."provider" = p_provider FOR UPDATE;
  IF NOT FOUND OR cur."clientId" IS NULL THEN
    RETURN jsonb_build_object('outcome', 'none');
  END IF;
  IF p_version IS DISTINCT FROM cur."version" THEN
    RETURN jsonb_build_object('outcome', 'stale', 'version', cur."version");
  END IF;
  UPDATE "EmailProviderSetting" s SET "clientId" = NULL, "secretCiphertext" = NULL,
    "secretHint" = NULL, "tenant" = NULL, "version" = cur."version" + 1, "updatedById" = uid,
    "updatedAt" = now()
  WHERE s."provider" = p_provider
  RETURNING s."version" INTO v;
  RETURN jsonb_build_object('outcome', 'removed', 'version', v);
END
$fn$;

REVOKE ALL ON FUNCTION email_provider_owner(), email_provider_settings(),
  email_provider_credentials(),
  email_provider_save("CrmMailboxProvider", text, text, text, text, integer),
  email_provider_remove("CrmMailboxProvider", integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION email_provider_settings(), email_provider_credentials(),
  email_provider_save("CrmMailboxProvider", text, text, text, text, integer),
  email_provider_remove("CrmMailboxProvider", integer) TO dp_app;

-- The owner-only permissions of the code catalogue (DP-287 guard, kept equal to src/iam/catalog.ts
-- `ownerOnly` by a unit test): + email_integration:manage. iam sync creates the permission row and
-- links it to system_owner only; the RolePermission guard refuses any other role.
CREATE OR REPLACE FUNCTION iam_owner_only_permission_keys() RETURNS text[] LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT ARRAY['module:manage', 'owner_audit:read', 'email_integration:manage']::text[]
$fn$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "RolePermission" rp
             JOIN "Permission" p ON p."id" = rp."permissionId"
             JOIN "Role" r ON r."id" = rp."roleId"
             WHERE p."key" = ANY (iam_owner_only_permission_keys()) AND r."key" <> 'system_owner') THEN
    RAISE EXCEPTION 'EMAIL-SETUP E1: an owner-only permission is linked to a role other than system_owner';
  END IF;
END $$;

-- =============================================================================================
-- Part 3: the store keeps received e-mail that matches no record (unlinked)
-- =============================================================================================

-- As crm_6, except: a received e-mail with no person, company or thread match is stored without
-- links (counted as "unlinked") unless its "bulk" flag is set; the answer adds the count.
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
    'linked', n_linked, 'suggested', n_suggested, 'unlinked', n_unlinked);
END
$fn$;
