-- CRM-EMAIL-UX (ADR-032 D26): the e-mail keyring managed from the admin panel.
--
-- Runs as dp_owner (ADR-012A). Additive: two SECURITY DEFINER functions, no table, no data change.
-- The keys themselves never reach the database (they live in DP_EMAIL_ENC_KEYS and in the API's
-- protected key file); these functions only let the system owner's session see and rewrite the
-- ciphertexts DP_EMAIL_ENC_KEYS protects, so a rotation can re-encrypt them with the new version
-- and the "check" can prove every one still decrypts.
--
--   1. email_keyring_inventory(): every ciphertext of the e-mail keyring with what the API needs to
--      rebuild its additional data — mailbox tokens (CrmMailbox.tokenCiphertext: site, provider,
--      address, owner), consents in progress (CrmMailboxOAuthState.verifierCiphertext: its id) and
--      the OAuth client secrets (EmailProviderSetting.secretCiphertext: the provider). Only in the
--      system owner's session context (email_provider_owner(), EMAIL-SETUP E1); anyone else gets
--      no row. dp_app still has no SELECT on those columns.
--   2. email_keyring_rewrite(kind, id, old, new): replaces one ciphertext only if it still is
--      `old` (compare-and-swap: a token the synchronisation refreshed meanwhile is left alone and
--      reported as changed). `new` must be secret-box text (`v<n>:…:…:…`). Owner session only. The
--      mailbox status is not touched, so the CrmMailbox_notify trigger (AFTER UPDATE OF "status")
--      does not fire.
--
-- Tested in test/integration/leads.int.test.ts (CRM-EMAIL-UX block) and db-roles.int.test.ts.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'email_provider_owner') THEN
    RAISE EXCEPTION 'CRM-EMAIL-UX: migration 20270103090000_email_setup_e1 must be applied first';
  END IF;
END $$;

CREATE FUNCTION email_keyring_inventory()
RETURNS TABLE (kind text, id text, site_id uuid, provider text, address text,
               owner_user_id uuid, ciphertext text)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
BEGIN
  IF public.email_provider_owner() IS NULL THEN RETURN; END IF;
  RETURN QUERY
  SELECT 'mailbox'::text, b."id"::text, b."siteId", b."provider"::text, b."address"::text,
         b."ownerUserId", b."tokenCiphertext"
  FROM "CrmMailbox" b
  WHERE b."tokenCiphertext" IS NOT NULL
  UNION ALL
  SELECT 'oauth_state'::text, s."id"::text, s."siteId", s."provider"::text, NULL::text,
         s."userId", s."verifierCiphertext"
  FROM "CrmMailboxOAuthState" s
  UNION ALL
  SELECT 'provider_secret'::text, p."provider"::text, NULL::uuid, p."provider"::text, NULL::text,
         NULL::uuid, p."secretCiphertext"
  FROM "EmailProviderSetting" p
  WHERE p."secretCiphertext" IS NOT NULL
  ORDER BY 1, 2;
END
$fn$;

CREATE FUNCTION email_keyring_rewrite(p_kind text, p_id text, p_old text, p_new text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  n integer := 0;
BEGIN
  IF public.email_provider_owner() IS NULL OR p_kind IS NULL OR p_id IS NULL OR p_old IS NULL
     OR p_new IS NULL THEN
    RETURN false;
  END IF;
  IF p_new !~ '^v[0-9]{1,9}:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$' OR length(p_new) > 20000 THEN
    RAISE EXCEPTION 'e-mail keyring: not a secret-box ciphertext' USING ERRCODE = 'check_violation';
  END IF;
  IF p_kind = 'mailbox' THEN
    UPDATE "CrmMailbox" b SET "tokenCiphertext" = p_new
    WHERE b."id" = p_id::uuid AND b."tokenCiphertext" = p_old;
  ELSIF p_kind = 'oauth_state' THEN
    UPDATE "CrmMailboxOAuthState" s SET "verifierCiphertext" = p_new
    WHERE s."id" = p_id::uuid AND s."verifierCiphertext" = p_old;
  ELSIF p_kind = 'provider_secret' THEN
    UPDATE "EmailProviderSetting" p SET "secretCiphertext" = p_new
    WHERE p."provider"::text = p_id AND p."secretCiphertext" = p_old;
  ELSE
    RETURN false;
  END IF;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n = 1;
END
$fn$;

REVOKE ALL ON FUNCTION email_keyring_inventory(),
  email_keyring_rewrite(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION email_keyring_inventory(),
  email_keyring_rewrite(text, text, text, text) TO dp_app;
