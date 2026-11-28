/**
 * CRM-5 (ADR-032 D13): which people the CRM shows — those with leads (CRM-2) and those entered
 * by hand (a name of their own). A person whose leads all moved away and who has no name of its
 * own is not shown (people are never deleted). A module of its own so the company and people
 * services can both use it without importing each other.
 */
export const SHOWN_PERSON = {
  OR: [{ leads: { some: {} } }, { firstName: { not: null } }, { lastName: { not: null } }],
};
