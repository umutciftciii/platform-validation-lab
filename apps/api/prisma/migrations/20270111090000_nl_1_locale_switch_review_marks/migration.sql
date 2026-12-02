-- NL-1 (DP-431, ADR-028 D14 and "NL-1 as built"): the language switch and the review marks of
-- AI-drafted translations.
--
-- 1. The API may switch a language's `public` flag (and its `updatedAt`) and nothing else of
--    `SiteLocale`: a column grant. Adding or removing a language, enabling it, its default and its
--    order stay migration/sync data. The existing CHECKs keep holding (public ⇒ enabled,
--    default ⇒ public), so the default language can never be hidden. The endpoint
--    (POST /api/v1/admin/sites/:siteId/locales/:locale/visibility) needs `site:manage`
--    (platform, MFA step-up) and writes the audit event `site.locale_changed`.
-- 2. `TranslationReviewMark`: one row per text imported by a translation package with
--    `origin: "ai_draft"`; `reviewedAt` is set when a person marks it reviewed. Additive; nothing
--    existing is changed or deleted.
--
-- 3. The deferred consistency trigger of `SiteLocale` (ML-1) calls `site_locale_check_site`, which
--    no application role may execute. Until now only the owner wrote the table; with the switch
--    the API's update fires it, so the trigger function runs as its owner (SECURITY DEFINER, fixed
--    search_path). It only reads and raises; no role gains EXECUTE on any site_locale_* function.
--
-- Tested in test/integration/cms.int.test.ts (sections 21 and 29).
--
-- Rollback (in this order):
-- DROP TABLE "TranslationReviewMark";
-- REVOKE UPDATE ("public", "updatedAt") ON TABLE "SiteLocale" FROM dp_app;
-- ALTER FUNCTION site_locale_consistent() SECURITY INVOKER RESET search_path;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE relname = 'SiteLocale') THEN
    RAISE EXCEPTION 'NL-1: migration 20261210090000_ml_1_site_locales must be applied first';
  END IF;
END $$;

-- CreateTable
CREATE TABLE "TranslationReviewMark" (
    "id" UUID NOT NULL,
    "siteId" UUID NOT NULL,
    "locale" VARCHAR(35) NOT NULL,
    "unitKey" VARCHAR(400) NOT NULL,
    "kind" VARCHAR(16) NOT NULL,
    "entityId" UUID NOT NULL,
    "origin" VARCHAR(16) NOT NULL,
    "sourceHash" CHAR(64) NOT NULL,
    "targetHash" CHAR(64) NOT NULL,
    "importedAt" TIMESTAMPTZ(3) NOT NULL,
    "importedById" UUID NOT NULL,
    "reviewedAt" TIMESTAMPTZ(3),
    "reviewedById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "TranslationReviewMark_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TranslationReviewMark_siteId_locale_unitKey_key" ON "TranslationReviewMark"("siteId", "locale", "unitKey");

-- CreateIndex
CREATE INDEX "TranslationReviewMark_siteId_locale_reviewedAt_idx" ON "TranslationReviewMark"("siteId", "locale", "reviewedAt");

-- AddForeignKey
ALTER TABLE "TranslationReviewMark" ADD CONSTRAINT "TranslationReviewMark_siteId_locale_fkey" FOREIGN KEY ("siteId", "locale") REFERENCES "SiteLocale"("siteId", "locale") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TranslationReviewMark" ADD CONSTRAINT "TranslationReviewMark_importedById_fkey" FOREIGN KEY ("importedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TranslationReviewMark" ADD CONSTRAINT "TranslationReviewMark_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "TranslationReviewMark"
  ADD CONSTRAINT "TranslationReviewMark_kind" CHECK ("kind" IN ('cms', 'listing', 'category', 'spec', 'image')),
  ADD CONSTRAINT "TranslationReviewMark_origin" CHECK ("origin" IN ('ai_draft')),
  ADD CONSTRAINT "TranslationReviewMark_key_format" CHECK (
    "unitKey" ~ '^(cms|listing|category|spec|image):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[A-Za-z0-9@._-]+$'
    AND split_part("unitKey", ':', 1) = "kind"
    AND split_part("unitKey", ':', 2) = "entityId"::text),
  ADD CONSTRAINT "TranslationReviewMark_hashes" CHECK ("sourceHash" ~ '^[0-9a-f]{64}$' AND "targetHash" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "TranslationReviewMark_reviewed_pair" CHECK (("reviewedAt" IS NULL) = ("reviewedById" IS NULL));

-- Privileges: ADR-012A default privileges gave dp_app full DML; marks are never deleted by the API.
REVOKE DELETE ON TABLE "TranslationReviewMark" FROM dp_app;

-- The language switch: dp_app may change `public` (and `updatedAt`) of a language, nothing else.
GRANT UPDATE ("public", "updatedAt") ON TABLE "SiteLocale" TO dp_app;

-- The consistency trigger runs as its owner (see 3.).
ALTER FUNCTION site_locale_consistent() SECURITY DEFINER SET search_path = public, pg_temp;
