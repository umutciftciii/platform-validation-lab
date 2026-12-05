-- DP-464 (ADR-038): members-only technical specification values (the remaining scope of DP-040).
--
-- Runs as dp_owner (ADR-012A). Additive: one column on "ProductSpecValue" with a constant default,
-- so every existing value stays public and no row is rewritten (PostgreSQL 11+ stores the
-- default in the catalogue). No other table, function, trigger, privilege or policy changes.
--
-- The flag is part of the product master like the value itself: changing it goes through the
-- catalogue workflow (the product version is bumped, a review or approval is reset) and reaches
-- the public site only with the next publication. Who sees a members-only value is decided by the
-- API from the published snapshot and the member session (ACTIVE membership on the site, the
-- DP-039 member context); the database keeps no per-member copy.

-- ===========================================================================================
-- Part 0: preconditions
-- ===========================================================================================

DO $$
BEGIN
  IF to_regclass('public."ProductSpecValue"') IS NULL THEN
    RAISE EXCEPTION 'DP-464: ProductSpecValue missing; migration 20261112090000_pm_2_specs_images must be applied first';
  END IF;
  IF to_regclass('public."CustomerMembership"') IS NULL THEN
    RAISE EXCEPTION 'DP-464: CustomerMembership missing; migration 20270117090000_dp_039_customer_membership must be applied first';
  END IF;
END
$$;

-- ===========================================================================================
-- Part 1: the flag
-- ===========================================================================================

ALTER TABLE "ProductSpecValue" ADD COLUMN "membersOnly" BOOLEAN NOT NULL DEFAULT false;

COMMENT ON COLUMN "ProductSpecValue"."membersOnly" IS
  'DP-464 (ADR-038): shown only to members whose membership on the site is ACTIVE; false = public';
