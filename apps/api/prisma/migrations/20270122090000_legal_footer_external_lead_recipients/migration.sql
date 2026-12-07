-- LEGAL-FOOTER (2026-12-07, DP-223 owner decision): a site's lead notification list may also hold
-- company mailboxes (e.g. info@dreampetroleumbv.com) next to staff users. Only addresses on the
-- company's own domains are accepted: the e-mail still carries no personal data (ADR-026 D6),
-- only the site, the time and a link to the lead behind the admin sign-in.
-- Additive: one column with an empty default; existing rows and their staff lists are unchanged.

ALTER TABLE "LeadNotificationSetting"
  ADD COLUMN "externalEmails" TEXT[] NOT NULL DEFAULT '{}';

-- Lower-case address on dreampetroleum.com or dreampetroleumbv.com, each once, at most ten.
CREATE FUNCTION leads_notification_external_ok(emails text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT emails IS NOT NULL
     AND cardinality(emails) <= 10
     AND array_position(emails, NULL) IS NULL
     AND cardinality(ARRAY(SELECT DISTINCT unnest(emails))) = cardinality(emails)
     AND NOT EXISTS (
       SELECT 1 FROM unnest(emails) e
       WHERE length(e) > 254
          OR e !~ '^[a-z0-9._%+-]+@(dreampetroleum\.com|dreampetroleumbv\.com)$'
     )
$fn$;
REVOKE ALL ON FUNCTION leads_notification_external_ok(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION leads_notification_external_ok(text[]) TO dp_app;

ALTER TABLE "LeadNotificationSetting"
  ADD CONSTRAINT "LeadNotificationSetting_external_emails"
    CHECK (leads_notification_external_ok("externalEmails"));

-- Switched on, the list needs at least one staff user or one company mailbox.
ALTER TABLE "LeadNotificationSetting"
  DROP CONSTRAINT "LeadNotificationSetting_enabled_needs_recipient";
ALTER TABLE "LeadNotificationSetting"
  ADD CONSTRAINT "LeadNotificationSetting_enabled_needs_recipient"
    CHECK (NOT "enabled" OR cardinality("recipientUserIds") > 0 OR cardinality("externalEmails") > 0);
