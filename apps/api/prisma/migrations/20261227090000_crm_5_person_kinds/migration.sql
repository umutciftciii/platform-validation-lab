-- CRM-5 (ADR-032 D13), part 1 of 2: the CRM history gets two kinds for people entered by staff —
-- a person created by hand (PERSON_CREATED) and a person's own account owner changed
-- (PERSON_OWNER_CHANGED).
--
-- On its own because PostgreSQL does not let a transaction use an enum value it added (the
-- checks and the history trigger of part 2 compare against them). Like CRM-4 (20261226090000).
ALTER TYPE "CrmActivityKind" ADD VALUE IF NOT EXISTS 'PERSON_CREATED';
ALTER TYPE "CrmActivityKind" ADD VALUE IF NOT EXISTS 'PERSON_OWNER_CHANGED';
