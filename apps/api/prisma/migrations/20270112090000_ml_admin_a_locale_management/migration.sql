-- ML-ADMIN-A (DP-436, ADR-028 "ML-ADMIN-A as built"): languages managed in the admin.
--
-- Runs as dp_owner (ADR-012A). Additive: one column of "SiteLocale" with its CHECK and partial
-- unique index, the consistency function extended to it, and column grants for the API. No row
-- is deleted; the backfill writes only the new column ("updatedAt" is unchanged).
--
-- Two meanings of "default" are separated here:
--  * "isDefault" (ML-1, unchanged): the site's SOURCE language. It equals "Site"."defaultLocale"
--    and is what every translation is made from (CMS translation groups, catalogue texts and
--    their source hashes, ML-13 packages, review marks) and the language whose stored addresses
--    carry no prefix (redirect rows, menu targets, `cmsLocaleAddress`). It stays migration data:
--    switching it would make every translation outdated and re-read every stored address.
--  * "publicDefault" (new): the language a visitor gets at the site's root (`/`) and the
--    `x-default` of hreflang. Exactly one per site, enabled and public; the admin switches it
--    (site:manage, MFA step-up, audit) in one statement pair inside one transaction, checked at
--    commit like the source language.
--
-- API grants (dp_app): INSERT of a new language (trigger "SiteLocale_api_insert": never public,
-- never a default), UPDATE of enabled, sortOrder and publicDefault besides the NL-1
-- grant (public, updatedAt). No DELETE: a language is disabled, never removed. "isDefault" and
-- "Site"."defaultLocale" stay out of the API's reach.
--
-- Tested in test/integration/cms.int.test.ts (section 30) and db-roles.int.test.ts.
--
-- Languages added in the admin survive a rollback (disable them first if they must not be used);
-- the public default is then the source language again everywhere.
--
-- Rollback (in this order, one statement per line):
-- REVOKE INSERT ("siteId", "locale", "enabled", "public", "isDefault", "publicDefault", "sortOrder", "createdAt", "updatedAt") ON TABLE "SiteLocale" FROM dp_app;
-- REVOKE UPDATE ("enabled", "sortOrder", "publicDefault") ON TABLE "SiteLocale" FROM dp_app;
-- DROP TRIGGER "SiteLocale_api_insert" ON "SiteLocale";
-- DROP FUNCTION site_locale_api_insert();
-- CREATE OR REPLACE FUNCTION site_locale_check_site(site_id uuid) RETURNS void LANGUAGE plpgsql AS $$ DECLARE site_default text; defaults integer; default_locale text; BEGIN SELECT s."defaultLocale" INTO site_default FROM "Site" s WHERE s."id" = site_id; IF NOT FOUND THEN RETURN; END IF; SELECT count(*), min(l."locale") INTO defaults, default_locale FROM "SiteLocale" l WHERE l."siteId" = site_id AND l."isDefault"; IF defaults <> 1 THEN RAISE EXCEPTION 'site locale: a site needs exactly one default language (SiteLocale_one_default)'; END IF; IF default_locale <> site_default THEN RAISE EXCEPTION 'site locale: the default language differs from Site.defaultLocale (SiteLocale_matches_site)'; END IF; END $$;
-- CREATE OR REPLACE FUNCTION site_locale_default_row() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$ BEGIN INSERT INTO "SiteLocale" ("siteId", "locale", "enabled", "public", "isDefault", "sortOrder", "updatedAt") VALUES (NEW."id", NEW."defaultLocale", true, true, true, 0, CURRENT_TIMESTAMP) ON CONFLICT ("siteId", "locale") DO NOTHING; RETURN NULL; END $$;
-- DROP INDEX "SiteLocale_publicDefault_siteId_key";
-- ALTER TABLE "SiteLocale" DROP CONSTRAINT "SiteLocale_public_default_public", DROP COLUMN "publicDefault";

DO $$
BEGIN
  IF to_regclass('public."TranslationReviewMark"') IS NULL THEN
    RAISE EXCEPTION 'ML-ADMIN-A: migration 20270111090000_nl_1_locale_switch_review_marks must be applied first';
  END IF;
END $$;

-- AlterTable
ALTER TABLE "SiteLocale" ADD COLUMN "publicDefault" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE UNIQUE INDEX "SiteLocale_publicDefault_siteId_key" ON "SiteLocale"("siteId") WHERE ("publicDefault");

ALTER TABLE "SiteLocale"
  ADD CONSTRAINT "SiteLocale_public_default_public"
    CHECK (NOT "publicDefault" OR ("enabled" AND "public"));

-- Exactly one source language (equal to "Site"."defaultLocale") and exactly one public default.
CREATE OR REPLACE FUNCTION site_locale_check_site(site_id uuid) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  site_default text;
  defaults integer;
  default_locale text;
  public_defaults integer;
BEGIN
  SELECT s."defaultLocale" INTO site_default FROM "Site" s WHERE s."id" = site_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT count(*), min(l."locale") INTO defaults, default_locale
  FROM "SiteLocale" l WHERE l."siteId" = site_id AND l."isDefault";
  IF defaults <> 1 THEN
    RAISE EXCEPTION 'site locale: a site needs exactly one default language (SiteLocale_one_default)';
  END IF;
  IF default_locale <> site_default THEN
    RAISE EXCEPTION 'site locale: the default language differs from Site.defaultLocale (SiteLocale_matches_site)';
  END IF;
  SELECT count(*) INTO public_defaults
  FROM "SiteLocale" l WHERE l."siteId" = site_id AND l."publicDefault";
  IF public_defaults <> 1 THEN
    RAISE EXCEPTION 'site locale: a site needs exactly one public default language (SiteLocale_one_public_default)';
  END IF;
END $$;
REVOKE ALL ON FUNCTION site_locale_check_site(uuid) FROM PUBLIC;

-- A new site's first language is its source and its public default.
CREATE OR REPLACE FUNCTION site_locale_default_row() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO "SiteLocale" ("siteId", "locale", "enabled", "public", "isDefault", "publicDefault", "sortOrder", "updatedAt")
  VALUES (NEW."id", NEW."defaultLocale", true, true, true, true, 0, CURRENT_TIMESTAMP)
  ON CONFLICT ("siteId", "locale") DO NOTHING;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION site_locale_default_row() FROM PUBLIC;

-- The API adds languages and switches enabled, order and the public default; NL-1 already granted
-- UPDATE ("public", "updatedAt"). Prisma writes every column of a new row (defaults included), so
-- the INSERT grant covers the row; a trigger keeps the API's new language hidden and never a
-- default (SECURITY INVOKER: `current_user` is the writing role). The owner (migrations, the
-- catalogue sync, a new site's first row) is not limited by it.
CREATE FUNCTION site_locale_api_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF current_user = 'dp_app' AND (NEW."public" OR NEW."isDefault" OR NEW."publicDefault") THEN
    RAISE EXCEPTION 'site locale: a language added by the API starts hidden and is no default (SiteLocale_new_language_hidden)';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION site_locale_api_insert() FROM PUBLIC;

CREATE TRIGGER "SiteLocale_api_insert"
  BEFORE INSERT ON "SiteLocale"
  FOR EACH ROW EXECUTE FUNCTION site_locale_api_insert();

GRANT INSERT ("siteId", "locale", "enabled", "public", "isDefault", "publicDefault", "sortOrder", "createdAt", "updatedAt") ON TABLE "SiteLocale" TO dp_app;
GRANT UPDATE ("enabled", "sortOrder", "publicDefault") ON TABLE "SiteLocale" TO dp_app;

-- Backfill, last: the public default is today's default (source) language of every site. It queues
-- the deferred consistency check (checked at commit with the function above), so no ALTER TABLE
-- may follow it in this transaction.
UPDATE "SiteLocale" SET "publicDefault" = true WHERE "isDefault";
