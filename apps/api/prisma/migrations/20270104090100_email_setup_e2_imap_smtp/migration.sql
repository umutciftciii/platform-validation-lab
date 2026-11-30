-- EMAIL-SETUP E2 (DP-373, ADR-032 D21): IMAP / SMTP mailboxes.
--
-- Runs as dp_owner (ADR-012A). Additive: one column, two checks, two SECURITY DEFINER functions,
-- one column privilege. Nothing existing is replaced.
--
--   1. "CrmMailbox"."serverSettings": an IMAP mailbox's server settings as its owner entered them
--      (IMAP and SMTP host, port and security, user name, sender name, where the sent copy comes
--      from, how the settings were found). No secret: the password is part of the mailbox's
--      "tokenCiphertext" (secret-box, DP_EMAIL_ENC_KEYS, additional data bound to the mailbox —
--      site, provider, address, owner — exactly like the OAuth tokens), which dp_app cannot read.
--      Set exactly for IMAP mailboxes (check); kept when the mailbox is disconnected (no secret).
--   2. "EmailProviderSetting" holds OAuth applications only: IMAP has none (check).
--   3. email_mailbox_connect_imap: connects, reconnects or updates an IMAP mailbox in the staff
--      session's context, after the API checked the IMAP login and the SMTP login with the
--      settings (no OAuth state is involved). The same rules as email_mailbox_connect (CRM-6):
--      mailbox:connect on the site (so nothing while the module is off), one connected mailbox
--      per site, provider and address (serialised per address), someone else's address is
--      `taken`, one's own disconnected mailbox comes back with its messages. New: `p_mailbox`
--      changes the settings of one's own IMAP mailbox of that site and address (`updated`, or
--      `reconnected` when it was disconnected); changing the IMAP server or the user name starts
--      the synchronisation over (the stored position belongs to the old server), which stores
--      nothing twice (the same e-mail keeps its id). Sending is part of the check, so the mailbox
--      may send at once (sendScope).
--   4. email_mailbox_credentials: one's own IMAP mailbox's credentials, still sealed, so changed
--      settings can be checked with the stored password (the console never sees it again).
--
-- Who sees what is unchanged (crm_6 policies on "CrmMailbox", "CrmEmailMessage", ...). The sync
-- worker and the send path are provider-independent (email_sync_claim / _store, email_outbound_*).
--
-- Tested in test/integration/leads.int.test.ts (EMAIL-SETUP E2 block) and db-roles.int.test.ts.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_enum e JOIN pg_type t ON t."oid" = e."enumtypid"
                 WHERE t."typname" = 'CrmMailboxProvider' AND e."enumlabel" = 'IMAP') THEN
    RAISE EXCEPTION 'EMAIL-SETUP E2: migration 20270104090000_email_setup_e2_imap_provider must be applied first';
  END IF;
END $$;

-- =============================================================================================
-- Part 1: the settings column (Prisma DDL) and its checks
-- =============================================================================================

-- AlterTable
ALTER TABLE "CrmMailbox" ADD COLUMN     "serverSettings" JSONB;

ALTER TABLE "CrmMailbox" ADD CONSTRAINT "CrmMailbox_serverSettings_check" CHECK (
  (("provider" = 'IMAP') = ("serverSettings" IS NOT NULL))
  AND ("serverSettings" IS NULL
       OR (jsonb_typeof("serverSettings") = 'object'
           AND jsonb_typeof("serverSettings"->'imap') = 'object'
           AND jsonb_typeof("serverSettings"->'smtp') = 'object'
           AND jsonb_typeof("serverSettings"->'username') = 'string'
           AND octet_length("serverSettings"::text) <= 4000)));

ALTER TABLE "EmailProviderSetting" ADD CONSTRAINT "EmailProviderSetting_oauth_provider_check"
  CHECK ("provider" IN ('GMAIL', 'MICROSOFT'));

-- =============================================================================================
-- Part 2: connecting with settings
-- =============================================================================================

CREATE FUNCTION email_mailbox_connect_imap(p_site uuid, p_new_id uuid, p_address text,
                                           p_ciphertext text, p_settings jsonb, p_mailbox uuid)
RETURNS TABLE (mailbox_id uuid, outcome text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  uid uuid := public.leads_rls_staff_user_id();
  existing "CrmMailbox"%ROWTYPE;
  addr text := lower(btrim(p_address));
  restart boolean;
BEGIN
  IF uid IS NULL OR p_site IS NULL OR p_ciphertext IS NULL OR addr !~ '^[^@\s]+@[^@\s]+$'
     OR char_length(addr) > 254
     OR p_settings IS NULL OR jsonb_typeof(p_settings) <> 'object'
     OR NOT (p_site = ANY (public.email_rls_user_sites(uid, 'mailbox:connect'))) THEN
    RETURN QUERY SELECT NULL::uuid, 'refused'::text;
    RETURN;
  END IF;
  -- One connected mailbox per site, provider and address (serialised per address, as CRM-6).
  PERFORM pg_advisory_xact_lock(338, hashtext(p_site::text || '|IMAP|' || addr));

  IF p_mailbox IS NOT NULL THEN
    -- Changing one's own IMAP mailbox (its address stays: another address is another mailbox).
    SELECT * INTO existing FROM "CrmMailbox" b
    WHERE b."id" = p_mailbox AND b."siteId" = p_site AND b."provider" = 'IMAP'
      AND b."address" = addr AND b."ownerUserId" = uid
    FOR UPDATE;
    IF NOT FOUND THEN
      RETURN QUERY SELECT NULL::uuid, 'refused'::text;
      RETURN;
    END IF;
    IF existing."status" = 'DISCONNECTED' AND EXISTS (
         SELECT 1 FROM "CrmMailbox" o
         WHERE o."siteId" = p_site AND o."provider" = 'IMAP' AND o."address" = addr
           AND o."status" <> 'DISCONNECTED' AND o."id" <> existing."id") THEN
      RETURN QUERY SELECT NULL::uuid, 'taken'::text;
      RETURN;
    END IF;
  ELSE
    SELECT * INTO existing FROM "CrmMailbox" b
    WHERE b."siteId" = p_site AND b."provider" = 'IMAP' AND b."address" = addr
      AND b."status" <> 'DISCONNECTED'
    FOR UPDATE;
    IF FOUND AND existing."ownerUserId" <> uid THEN
      RETURN QUERY SELECT NULL::uuid, 'taken'::text;
      RETURN;
    END IF;
    IF NOT FOUND THEN
      -- The user's own disconnected mailbox of that address comes back with its messages.
      SELECT * INTO existing FROM "CrmMailbox" b
      WHERE b."siteId" = p_site AND b."provider" = 'IMAP' AND b."address" = addr
        AND b."ownerUserId" = uid
      ORDER BY b."disconnectedAt" DESC NULLS FIRST LIMIT 1
      FOR UPDATE;
    END IF;
  END IF;

  IF existing."id" IS NOT NULL THEN
    -- Another IMAP server or user name: the stored position (UIDs) belongs to the old one.
    restart := existing."status" = 'DISCONNECTED'
      OR existing."serverSettings"->'imap' IS DISTINCT FROM p_settings->'imap'
      OR existing."serverSettings"->'username' IS DISTINCT FROM p_settings->'username';
    UPDATE "CrmMailbox" b SET "status" = 'CONNECTED', "tokenCiphertext" = p_ciphertext,
      "serverSettings" = p_settings, "sendScope" = true,
      "syncCursor" = CASE WHEN restart THEN NULL ELSE b."syncCursor" END,
      "lastErrorCode" = NULL, "lastErrorAt" = NULL, "failures" = 0, "nextSyncAt" = now(),
      "leaseToken" = NULL, "leaseUntil" = NULL,
      "connectedAt" = CASE WHEN existing."status" = 'DISCONNECTED' THEN now() ELSE b."connectedAt" END,
      "disconnectedAt" = NULL, "disconnectedById" = NULL,
      "version" = b."version" + 1, "updatedAt" = now()
    WHERE b."id" = existing."id";
    RETURN QUERY SELECT existing."id",
      (CASE WHEN existing."status" = 'DISCONNECTED' THEN 'reconnected' ELSE 'updated' END)::text;
    RETURN;
  END IF;

  INSERT INTO "CrmMailbox" ("id", "siteId", "provider", "address", "ownerUserId", "status",
                            "tokenCiphertext", "serverSettings", "sendScope")
  VALUES (p_new_id, p_site, 'IMAP', addr, uid, 'CONNECTED', p_ciphertext, p_settings, true);
  RETURN QUERY SELECT p_new_id, 'connected'::text;
END
$fn$;

-- One's own IMAP mailbox's sealed credentials (still encrypted: the API decrypts them to check
-- changed settings with the stored password, which the console never sees again). Only the
-- owner, only with mailbox:connect on its site (so nothing while the module is off), only while
-- it holds credentials.
CREATE FUNCTION email_mailbox_credentials(p_mailbox uuid)
RETURNS TABLE (site_id uuid, address text, token_ciphertext text)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  uid uuid := public.leads_rls_staff_user_id();
BEGIN
  IF uid IS NULL OR p_mailbox IS NULL THEN RETURN; END IF;
  RETURN QUERY
  SELECT b."siteId", b."address"::text, b."tokenCiphertext"
  FROM "CrmMailbox" b
  WHERE b."id" = p_mailbox AND b."provider" = 'IMAP' AND b."ownerUserId" = uid
    AND b."tokenCiphertext" IS NOT NULL
    AND b."siteId" = ANY (public.email_rls_user_sites(uid, 'mailbox:connect'));
END
$fn$;

REVOKE ALL ON FUNCTION email_mailbox_connect_imap(uuid, uuid, text, text, jsonb, uuid),
  email_mailbox_credentials(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION email_mailbox_connect_imap(uuid, uuid, text, text, jsonb, uuid),
  email_mailbox_credentials(uuid) TO dp_app;

-- =============================================================================================
-- Part 3: privileges
-- =============================================================================================

-- The settings are readable like the other mailbox columns (never the tokens / the password).
GRANT SELECT ("serverSettings") ON TABLE "CrmMailbox" TO dp_app;
