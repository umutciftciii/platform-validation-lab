-- COOKIE-1 (ADR-035): each site's cookie policy as a versioned legal text (`COOKIE_POLICY`). The
-- banner texts, categories and the cookie inventory are CMS fragments (`bv.site-cookies`,
-- `corporate.site-cookies`) and need no table. No text is written here: a cookie policy exists only
-- once an editor writes it and it is published with its own legal review.

ALTER TYPE "LegalDocumentKey" ADD VALUE IF NOT EXISTS 'COOKIE_POLICY';

-- A cookie policy is always a site's own version, never shared: the two sites' cookies differ and
-- their texts must not mix (compared as text: a new enum value cannot be used in this transaction).
ALTER TABLE "LegalTextVersion"
  ADD CONSTRAINT "LegalTextVersion_cookie_policy_site" CHECK ("key"::text <> 'COOKIE_POLICY' OR "siteId" IS NOT NULL);

-- `/cookies` is the cookie policy page of both sites (an app route, like `/privacy`): reserved for
-- CMS pages as well (contracts CMS_RESERVED_SLUGS is the same list). Validated: no page uses it.
ALTER TABLE "CmsPage" DROP CONSTRAINT "CmsPage_template_path";
ALTER TABLE "CmsPage"
  ADD CONSTRAINT "CmsPage_template_path" CHECK (
    "kind" <> 'TEMPLATE' OR (
      "templateKey" = 'standard'
      AND "path" <> '/'
      AND split_part("path", '/', 2) !~ '^[a-z]{2}$'
      AND split_part("path", '/', 2) NOT IN (
        'api', 'cookies', 'demo', 'lead-form', 'news', 'preview', 'privacy', 'product-documents',
        'product-images', 'products', 'robots', 'search', 'sitemap'
      )
    ) OR (
      "templateKey" = 'article'
      AND "path" ~ '^/news/[a-z0-9]+(-[a-z0-9]+)*$'
    )
  );

-- =============================================================================================
-- Rollback (as dp_migrator; only while no COOKIE_POLICY version exists — an enum value cannot be
-- dropped in PostgreSQL, it stays unused):
-- ALTER TABLE "LegalTextVersion" DROP CONSTRAINT "LegalTextVersion_cookie_policy_site";
-- ALTER TABLE "CmsPage" DROP CONSTRAINT "CmsPage_template_path";
-- ALTER TABLE "CmsPage" ADD CONSTRAINT "CmsPage_template_path" CHECK ("kind" <> 'TEMPLATE' OR ("templateKey" = 'standard' AND "path" <> '/' AND split_part("path", '/', 2) !~ '^[a-z]{2}$' AND split_part("path", '/', 2) NOT IN ('api', 'demo', 'lead-form', 'news', 'preview', 'privacy', 'product-documents', 'product-images', 'products', 'robots', 'search', 'sitemap')) OR ("templateKey" = 'article' AND "path" ~ '^/news/[a-z0-9]+(-[a-z0-9]+)*$'));
