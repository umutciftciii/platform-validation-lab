-- P0 CRM EMAIL PRIVACY (ADR-032 D27, DP-518): personal and shared mailboxes.
--
-- Runs as dp_owner (ADR-012A). Until now a message found in ANY connected mailbox became readable,
-- once it had a confirmed CRM link, by every staff member with email:read and crm:read on its site
-- (D15: "once linked, staff with email:read and crm:read"). Automatic matching links a message by
-- its participants' addresses, so a staff member's private mail was shared with colleagues the
-- moment a correspondent's address matched a person or company — without anyone deciding it.
--
-- From here on:
--   1. Every mailbox has a scope: PERSONAL (the default, and every existing mailbox) or SHARED (a
--      company mailbox, set by staff with email_admin:manage on its site).
--   2. A message of a PERSONAL mailbox is readable only by that mailbox's owner — also when it is
--      linked to a person or company. Matching and linking stay as they are (links still drive the
--      owner's CRM timeline); linking is not access.
--   3. A linked message is readable by staff with email:read and crm:read on its site only when it
--      was found (not detached) in at least one SHARED mailbox of the site. The unlinked messages
--      of a shared mailbox stay its owner's (as before).
--   4. Nobody else gains anything from a platform role: the message policies never consulted
--      email_admin:manage, and still do not.
--
-- The change is made in one place, email_rls_has_confirmed_link(), which every policy on the
-- message, sighting and link tables uses for "visible to colleagues" (read, and link insert /
-- update / delete): it now also requires a SHARED sighting. The policies themselves are unchanged.
--
-- email_mailbox_set_scope(mailbox, scope, version) is the only way to change the scope (dp_app
-- has no UPDATE on CrmMailbox): the caller needs email_admin:manage on the mailbox's site; the
-- version must match (lost update; outcome `stale`). Outcomes: changed, unchanged, stale,
-- refused (no session, unknown mailbox or no email_admin:manage on its site). The API checks the permission first (step-up) and audits.
--
-- Tested in test/integration/leads.int.test.ts (P0 CRM EMAIL PRIVACY block) and db-roles.int.test.ts.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'email_rls_has_confirmed_link') THEN
    RAISE EXCEPTION 'P0 email privacy: migration 20261229090000_crm_6_email_tracking must be applied first';
  END IF;
END $$;

CREATE TYPE "CrmMailboxScope" AS ENUM ('PERSONAL', 'SHARED');

ALTER TABLE "CrmMailbox" ADD COLUMN "scope" "CrmMailboxScope" NOT NULL DEFAULT 'PERSONAL';

-- dp_app reads mailboxes column by column (never the tokens).
GRANT SELECT ("scope") ON TABLE "CrmMailbox" TO dp_app;

-- "Visible to colleagues": a confirmed link AND a live sighting in a shared mailbox of the site.
CREATE OR REPLACE FUNCTION email_rls_has_confirmed_link(p_message uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
  SELECT EXISTS (SELECT 1 FROM "CrmEmailLink" l WHERE l."messageId" = p_message AND l."confirmed")
     AND EXISTS (SELECT 1 FROM "CrmEmailMailboxMessage" mm
                 JOIN "CrmMailbox" b ON b."id" = mm."mailboxId"
                 WHERE mm."messageId" = p_message AND mm."detachedAt" IS NULL
                   AND b."siteId" = mm."siteId" AND b."scope" = 'SHARED')
$fn$;

COMMENT ON FUNCTION email_rls_has_confirmed_link(uuid) IS
  'ADR-032 D27: true when the message has a confirmed CRM link AND was found in a SHARED mailbox; '
  'messages of personal mailboxes are their owner''s only, linked or not.';

CREATE FUNCTION email_mailbox_set_scope(p_mailbox uuid, p_scope "CrmMailboxScope", p_version integer)
RETURNS TABLE (outcome text, site_id uuid, old_scope text, new_version integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  uid uuid := public.leads_rls_staff_user_id();
  b "CrmMailbox"%ROWTYPE;
BEGIN
  IF uid IS NULL OR p_scope IS NULL THEN
    RETURN QUERY SELECT 'refused'::text, NULL::uuid, NULL::text, NULL::integer; RETURN;
  END IF;
  SELECT * INTO b FROM "CrmMailbox" x WHERE x."id" = p_mailbox FOR UPDATE;
  IF NOT FOUND OR NOT (b."siteId" = ANY (public.email_rls_user_sites(uid, 'email_admin:manage'))) THEN
    RETURN QUERY SELECT 'refused'::text, NULL::uuid, NULL::text, NULL::integer; RETURN;
  END IF;
  IF b."version" <> p_version THEN
    RETURN QUERY SELECT 'stale'::text, b."siteId", b."scope"::text, b."version"; RETURN;
  END IF;
  IF b."scope" = p_scope THEN
    RETURN QUERY SELECT 'unchanged'::text, b."siteId", b."scope"::text, b."version"; RETURN;
  END IF;
  UPDATE "CrmMailbox" x SET "scope" = p_scope, "version" = x."version" + 1, "updatedAt" = now()
  WHERE x."id" = b."id";
  RETURN QUERY SELECT 'changed'::text, b."siteId", b."scope"::text, b."version" + 1;
END
$fn$;

REVOKE ALL ON FUNCTION email_mailbox_set_scope(uuid, "CrmMailboxScope", integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION email_mailbox_set_scope(uuid, "CrmMailboxScope", integer) TO dp_app;
