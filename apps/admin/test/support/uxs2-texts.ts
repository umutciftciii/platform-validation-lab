// UX-SCALE-2 (DP-505): the compact CRM dashboard — its short description, the two figure groups,
// the meetings card and each card's total. New English texts only, no change to an existing one.
export const UXS2_ADDED_KEYS = [
  "crm.overview.compact.description",
  "crm.overview.compact.agendaLabel",
  "crm.overview.compact.recordsLabel",
  "crm.overview.compact.meetings",
  "crm.overview.compact.meetingsEmpty",
  "crm.overview.compact.meetingsTotal.one",
  "crm.overview.compact.meetingsTotal.other",
  "crm.overview.compact.overdueTotal.one",
  "crm.overview.compact.overdueTotal.other",
  "crm.overview.compact.myTasksTotal.one",
  "crm.overview.compact.myTasksTotal.other",
  "crm.overview.compact.activityShown.one",
  "crm.overview.compact.activityShown.other",
  "crm.overview.compact.staffTotal.one",
  "crm.overview.compact.staffTotal.other",
  "crm.overview.compact.staffMore.one",
  "crm.overview.compact.staffMore.other",
  "crm.overview.compact.companiesTotal.one",
  "crm.overview.compact.companiesTotal.other",
] as const;
const UXS2_ADDED: ReadonlySet<string> = new Set(UXS2_ADDED_KEYS);
export const uxs2Added = (k: string): boolean => UXS2_ADDED.has(k);
