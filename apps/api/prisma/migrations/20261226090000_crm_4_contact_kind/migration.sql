-- CRM-4 (ADR-032 D12), part 1 of 2: the CRM history gets a kind for contacts staff log on a
-- company or a person (phone call, meeting, manually logged e-mail, other contact).
--
-- On its own because PostgreSQL does not let a transaction use an enum value it added (the
-- checks and the guard of part 2 compare against it). Like PM-3 (20261113090000).
ALTER TYPE "CrmActivityKind" ADD VALUE IF NOT EXISTS 'CONTACT';
