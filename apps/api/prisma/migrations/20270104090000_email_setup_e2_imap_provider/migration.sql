-- EMAIL-SETUP E2 (DP-373, ADR-032 D21): a third mailbox provider, IMAP (any other mail service:
-- cPanel / Plesk hosting, Zoho Mail, a hosting company's business mail, an own IMAP / SMTP
-- server), connected with the account's user name and (app) password instead of an OAuth consent.
--
-- Runs as dp_owner (ADR-012A). Additive: one enum value, nothing else. It is a migration of its
-- own because PostgreSQL does not let a transaction use an enum value it added
-- (55P04 unsafe_new_enum_value_usage); the next migration (20270104090100_email_setup_e2_imap_smtp)
-- uses it in checks and functions.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'email_provider_save') THEN
    RAISE EXCEPTION 'EMAIL-SETUP E2: migration 20270103090000_email_setup_e1 must be applied first';
  END IF;
END $$;

-- AlterEnum
ALTER TYPE "CrmMailboxProvider" ADD VALUE 'IMAP';
