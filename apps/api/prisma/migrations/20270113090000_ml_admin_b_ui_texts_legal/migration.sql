-- ML-ADMIN-B (DP-437, docs/i18n/ml-admin-b-design.md): the public sites' interface texts as data
-- (B1), legal texts per site or shared (B7) with an approval history (B8), and review marks for
-- interface texts imported as AI drafts (B9). No row of the sites' texts is written here: the
-- catalogue sync seeds them from the code dictionaries (B2). Every existing legal version stays as
-- it is (shared, origin manual); the four Dutch drafts are not touched.

-- =============================================================================================
-- 1. SiteUiText
-- =============================================================================================
CREATE TABLE "SiteUiText" (
    "id" UUID NOT NULL,
    "siteId" UUID NOT NULL,
    "locale" VARCHAR(35) NOT NULL,
    "key" VARCHAR(200) NOT NULL,
    "value" TEXT NOT NULL,
    "sourceHash" CHAR(64),
    "origin" VARCHAR(16) NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedById" UUID,

    CONSTRAINT "SiteUiText_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "SiteUiText_siteId_locale_key_key" ON "SiteUiText"("siteId", "locale", "key");
CREATE INDEX "SiteUiText_siteId_key_idx" ON "SiteUiText"("siteId", "key");

ALTER TABLE "SiteUiText" ADD CONSTRAINT "SiteUiText_siteId_locale_fkey" FOREIGN KEY ("siteId", "locale") REFERENCES "SiteLocale"("siteId", "locale") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SiteUiText" ADD CONSTRAINT "SiteUiText_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "SiteUiText"
  ADD CONSTRAINT "SiteUiText_origin" CHECK ("origin" IN ('seed', 'manual', 'import', 'ai_draft')),
  ADD CONSTRAINT "SiteUiText_key_format" CHECK ("key" ~ '^[a-zA-Z][a-zA-Z0-9]*(\.[a-zA-Z][a-zA-Z0-9]*){0,5}$'),
  ADD CONSTRAINT "SiteUiText_value_length" CHECK (char_length("value") BETWEEN 1 AND 2000),
  ADD CONSTRAINT "SiteUiText_source_hash" CHECK ("sourceHash" IS NULL OR "sourceHash" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "SiteUiText_revision" CHECK ("revision" >= 1);

-- =============================================================================================
-- 2. LegalTextVersion: site scope, approval request, origin
-- =============================================================================================
ALTER TABLE "LegalTextVersion"
  ADD COLUMN "siteId" UUID,
  ADD COLUMN "reviewRequestedAt" TIMESTAMPTZ(3),
  ADD COLUMN "reviewRequestedById" UUID,
  ADD COLUMN "origin" VARCHAR(16) NOT NULL DEFAULT 'manual';

ALTER TABLE "LegalTextVersion" ADD CONSTRAINT "LegalTextVersion_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "LegalTextVersion" ADD CONSTRAINT "LegalTextVersion_reviewRequestedById_fkey" FOREIGN KEY ("reviewRequestedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "LegalTextVersion"
  ADD CONSTRAINT "LegalTextVersion_origin" CHECK ("origin" IN ('manual', 'import', 'ai_draft')),
  ADD CONSTRAINT "LegalTextVersion_review_request_pair" CHECK (("reviewRequestedAt" IS NULL) = ("reviewRequestedById" IS NULL)),
  ADD CONSTRAINT "LegalTextVersion_review_request_draft" CHECK ("reviewRequestedAt" IS NULL OR "status" = 'DRAFT');

-- Version names and the one-draft rule per scope (shared, or one site).
DROP INDEX "LegalTextVersion_key_locale_version_key";
DROP INDEX "LegalTextVersion_one_draft";
CREATE UNIQUE INDEX "LegalTextVersion_shared_version" ON "LegalTextVersion"("key", "locale", "version") WHERE ("siteId" IS NULL);
CREATE UNIQUE INDEX "LegalTextVersion_site_version" ON "LegalTextVersion"("siteId", "key", "locale", "version") WHERE ("siteId" IS NOT NULL);
CREATE UNIQUE INDEX "LegalTextVersion_one_draft" ON "LegalTextVersion"("key", "locale") WHERE (("status" = 'DRAFT'::"LegalTextStatus") AND ("siteId" IS NULL));
CREATE UNIQUE INDEX "LegalTextVersion_one_site_draft" ON "LegalTextVersion"("siteId", "key", "locale") WHERE (("status" = 'DRAFT'::"LegalTextStatus") AND ("siteId" IS NOT NULL));

-- The guard (DP-298) also keeps a draft's scope, and a translation renders a source of the same
-- scope or a shared one.
CREATE OR REPLACE FUNCTION legal_text_version_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  review_cols text[] := ARRAY['legalReview', 'reviewApprovedAt', 'reviewApprovedById', 'updatedAt'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" = 'PUBLISHED' THEN
      RAISE EXCEPTION 'legal texts: a published version cannot be deleted'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' THEN
    RETURN NEW;
  END IF;
  IF OLD."status" = 'PUBLISHED' THEN
    IF (to_jsonb(NEW) - review_cols) IS DISTINCT FROM (to_jsonb(OLD) - review_cols)
       OR OLD."legalReview" = 'APPROVED' THEN
      RAISE EXCEPTION 'legal texts: a published version cannot change'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."key" IS DISTINCT FROM OLD."key" OR NEW."locale" IS DISTINCT FROM OLD."locale"
     OR NEW."id" IS DISTINCT FROM OLD."id" OR NEW."siteId" IS DISTINCT FROM OLD."siteId" THEN
    RAISE EXCEPTION 'legal texts: a draft keeps its document, language and site'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Publication: the text is frozen as it is now; a translation names a published source.
  IF NEW."status" = 'PUBLISHED' AND NEW."translatesId" IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM "LegalTextVersion" s
                     WHERE s."id" = NEW."translatesId" AND s."status" = 'PUBLISHED'
                       AND s."key" = NEW."key" AND s."locale" <> NEW."locale"
                       AND (s."siteId" IS NULL OR s."siteId" IS NOT DISTINCT FROM NEW."siteId")) THEN
    RAISE EXCEPTION 'legal texts: a translation renders a published version of the same document'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;

-- =============================================================================================
-- 3. LegalTextReviewEvent (append-only)
-- =============================================================================================
CREATE TABLE "LegalTextReviewEvent" (
    "id" UUID NOT NULL,
    "versionId" UUID NOT NULL,
    "action" VARCHAR(24) NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "note" VARCHAR(2000),
    "restoredFromId" UUID,
    "actorId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LegalTextReviewEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "LegalTextReviewEvent_versionId_createdAt_idx" ON "LegalTextReviewEvent"("versionId", "createdAt");

ALTER TABLE "LegalTextReviewEvent" ADD CONSTRAINT "LegalTextReviewEvent_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "LegalTextVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "LegalTextReviewEvent" ADD CONSTRAINT "LegalTextReviewEvent_restoredFromId_fkey" FOREIGN KEY ("restoredFromId") REFERENCES "LegalTextVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "LegalTextReviewEvent" ADD CONSTRAINT "LegalTextReviewEvent_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "LegalTextReviewEvent"
  ADD CONSTRAINT "LegalTextReviewEvent_action" CHECK ("action" IN ('SUBMITTED', 'APPROVED', 'CHANGES_REQUESTED', 'PUBLISHED', 'RESTORED')),
  ADD CONSTRAINT "LegalTextReviewEvent_sha256" CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "LegalTextReviewEvent_restored" CHECK (("action" = 'RESTORED') = ("restoredFromId" IS NOT NULL));

-- Evidence: the API inserts events, never changes or removes them (ADR-012A gave dp_app full DML).
REVOKE UPDATE, DELETE ON TABLE "LegalTextReviewEvent" FROM dp_app;

-- History of the existing versions (migration rows: no actor when the version has none).
INSERT INTO "LegalTextReviewEvent" ("id", "versionId", "action", "sha256", "note", "actorId", "createdAt")
SELECT gen_random_uuid(), v."id", 'PUBLISHED', v."sha256", 'ML-ADMIN-B: history of a version published before DP-437',
       v."publishedById", v."publishedAt"
FROM "LegalTextVersion" v WHERE v."status" = 'PUBLISHED' AND v."publishedAt" IS NOT NULL;
INSERT INTO "LegalTextReviewEvent" ("id", "versionId", "action", "sha256", "note", "actorId", "createdAt")
SELECT gen_random_uuid(), v."id", 'APPROVED', v."sha256", 'ML-ADMIN-B: history of an approval recorded before DP-437',
       v."reviewApprovedById", v."reviewApprovedAt"
FROM "LegalTextVersion" v WHERE v."legalReview" = 'APPROVED' AND v."reviewApprovedAt" IS NOT NULL;

-- =============================================================================================
-- 4. Review marks for interface texts imported as AI drafts
-- =============================================================================================
ALTER TABLE "TranslationReviewMark" DROP CONSTRAINT "TranslationReviewMark_kind",
  DROP CONSTRAINT "TranslationReviewMark_key_format";
ALTER TABLE "TranslationReviewMark"
  ADD CONSTRAINT "TranslationReviewMark_kind" CHECK ("kind" IN ('cms', 'listing', 'category', 'spec', 'image', 'ui')),
  ADD CONSTRAINT "TranslationReviewMark_key_format" CHECK (
    "unitKey" ~ '^(cms|listing|category|spec|image|ui):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[A-Za-z0-9@._-]+$'
    AND split_part("unitKey", ':', 1) = "kind"
    AND split_part("unitKey", ':', 2) = "entityId"::text);

-- =============================================================================================
-- Rollback (in this order, one statement per line; as dp_migrator; site-scoped legal versions block it, rehearsed in cms.int.test.ts sections 21 and 31):
-- DELETE FROM "TranslationReviewMark" WHERE "kind" = 'ui';
-- ALTER TABLE "TranslationReviewMark" DROP CONSTRAINT "TranslationReviewMark_kind", DROP CONSTRAINT "TranslationReviewMark_key_format";
-- ALTER TABLE "TranslationReviewMark" ADD CONSTRAINT "TranslationReviewMark_kind" CHECK ("kind" IN ('cms', 'listing', 'category', 'spec', 'image')), ADD CONSTRAINT "TranslationReviewMark_key_format" CHECK ("unitKey" ~ '^(cms|listing|category|spec|image):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[A-Za-z0-9@._-]+$' AND split_part("unitKey", ':', 1) = "kind" AND split_part("unitKey", ':', 2) = "entityId"::text);
-- DROP TABLE "LegalTextReviewEvent";
-- DROP INDEX "LegalTextVersion_shared_version", "LegalTextVersion_site_version", "LegalTextVersion_one_draft", "LegalTextVersion_one_site_draft";
-- CREATE UNIQUE INDEX "LegalTextVersion_key_locale_version_key" ON "LegalTextVersion"("key", "locale", "version");
-- CREATE UNIQUE INDEX "LegalTextVersion_one_draft" ON "LegalTextVersion"("key", "locale") WHERE "status" = 'DRAFT';
-- CREATE OR REPLACE FUNCTION legal_text_version_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $fn$ DECLARE review_cols text[] := ARRAY['legalReview', 'reviewApprovedAt', 'reviewApprovedById', 'updatedAt']; BEGIN IF TG_OP = 'DELETE' THEN IF OLD."status" = 'PUBLISHED' THEN RAISE EXCEPTION 'legal texts: a published version cannot be deleted' USING ERRCODE = 'insufficient_privilege'; END IF; RETURN OLD; END IF; IF TG_OP = 'INSERT' THEN RETURN NEW; END IF; IF OLD."status" = 'PUBLISHED' THEN IF (to_jsonb(NEW) - review_cols) IS DISTINCT FROM (to_jsonb(OLD) - review_cols) OR OLD."legalReview" = 'APPROVED' THEN RAISE EXCEPTION 'legal texts: a published version cannot change' USING ERRCODE = 'insufficient_privilege'; END IF; RETURN NEW; END IF; IF NEW."key" IS DISTINCT FROM OLD."key" OR NEW."locale" IS DISTINCT FROM OLD."locale" OR NEW."id" IS DISTINCT FROM OLD."id" THEN RAISE EXCEPTION 'legal texts: a draft keeps its document and language' USING ERRCODE = 'insufficient_privilege'; END IF; IF NEW."status" = 'PUBLISHED' AND NEW."translatesId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "LegalTextVersion" s WHERE s."id" = NEW."translatesId" AND s."status" = 'PUBLISHED' AND s."key" = NEW."key" AND s."locale" <> NEW."locale") THEN RAISE EXCEPTION 'legal texts: a translation renders a published version of the same document' USING ERRCODE = 'check_violation'; END IF; RETURN NEW; END $fn$;
-- ALTER TABLE "LegalTextVersion" DROP COLUMN "siteId", DROP COLUMN "reviewRequestedAt", DROP COLUMN "reviewRequestedById", DROP COLUMN "origin";
-- DROP TABLE "SiteUiText";
