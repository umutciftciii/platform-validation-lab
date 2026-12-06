-- DP-154: the unpublish events of CMS pages, for the page history.
--
-- Runs as dp_owner (ADR-012A). Additive: one table, its indexes, keys and an append-only trigger.
-- The publication row ("CmsPagePublication") keeps only the latest unpublish; until now earlier
-- ones were only in the audit log (`cms.page_unpublished`), which content readers cannot read.
-- From here on the unpublish transaction writes one row here next to its audit event. Existing
-- audit events are copied once (backfill): actor, page, site, time and the revision number.
-- Tested in test/integration/cms.int.test.ts (DP-154).

-- CreateTable
CREATE TABLE "CmsPageUnpublishEvent" (
    "id" UUID NOT NULL,
    "pageId" UUID NOT NULL,
    "siteId" UUID NOT NULL,
    "revisionNumber" INTEGER,
    "unpublishedById" UUID NOT NULL,
    "unpublishedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CmsPageUnpublishEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CmsPageUnpublishEvent_pageId_unpublishedAt_idx" ON "CmsPageUnpublishEvent"("pageId", "unpublishedAt");

-- CreateIndex
CREATE INDEX "CmsPageUnpublishEvent_siteId_idx" ON "CmsPageUnpublishEvent"("siteId");

-- AddForeignKey
ALTER TABLE "CmsPageUnpublishEvent" ADD CONSTRAINT "CmsPageUnpublishEvent_pageId_siteId_fkey" FOREIGN KEY ("pageId", "siteId") REFERENCES "CmsPage"("id", "siteId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CmsPageUnpublishEvent" ADD CONSTRAINT "CmsPageUnpublishEvent_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CmsPageUnpublishEvent" ADD CONSTRAINT "CmsPageUnpublishEvent_unpublishedById_fkey" FOREIGN KEY ("unpublishedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "CmsPageUnpublishEvent"
  ADD CONSTRAINT "CmsPageUnpublishEvent_revision_positive"
    CHECK ("revisionNumber" IS NULL OR "revisionNumber" >= 1);

-- An unpublish event is a record: it never changes and is never removed (also for dp_owner).
CREATE FUNCTION cms_unpublish_event_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'cms: an unpublish event cannot be changed or deleted';
END $$;

CREATE TRIGGER "CmsPageUnpublishEvent_immutable"
  BEFORE UPDATE OR DELETE ON "CmsPageUnpublishEvent"
  FOR EACH ROW EXECUTE FUNCTION cms_unpublish_event_immutable();

-- Backfill: the unpublish events recorded so far (successful audit events of existing pages).
INSERT INTO "CmsPageUnpublishEvent" ("id", "pageId", "siteId", "revisionNumber", "unpublishedById", "unpublishedAt")
SELECT e."id", p."id", p."siteId",
       CASE WHEN jsonb_typeof(e."metadata" -> 'revisionNumber') = 'number'
            THEN (e."metadata" ->> 'revisionNumber')::integer END,
       e."actorUserId", e."occurredAt"
FROM "AuditEvent" e
JOIN "CmsPage" p ON p."id"::text = e."resourceId" AND p."siteId" = e."siteId"
WHERE e."action" = 'cms.page_unpublished'
  AND e."resourceType" = 'cms_page'
  AND e."outcome" = 'SUCCESS'
  AND e."actorUserId" IS NOT NULL;

-- Privileges: the API inserts and reads; it never changes or removes an event.
REVOKE UPDATE, DELETE ON TABLE "CmsPageUnpublishEvent" FROM dp_app;
