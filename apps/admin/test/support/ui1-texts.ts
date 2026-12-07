// UI-1 (DP-483, F-10): the overview's quick actions are Write a page, Add a product, Answer leads
// and Plan a meeting. The approved English change, word for word: [before, now]. The data sheet
// action became Add a product; the colleague and audit log actions are gone (the audit log keeps
// its link in the recent activity card and the menu).
export const UI1_CHANGED: Readonly<Record<string, readonly [before: string, now: string]>> = {
  "dashboard.quickActions.products.label": ["Update a data sheet", "Add a product"],
  "dashboard.quickActions.products.detail": ["Product specifications", "New product master"],
};

export const ui1Removed = (k: string): boolean =>
  k.startsWith("dashboard.quickActions.staff.") || k.startsWith("dashboard.quickActions.audit.");

/**
 * New texts: the Answer leads and Plan a meeting actions (F-10), the masthead's summary chips
 * (F-07) and the name of a figure's per-site share bar (F-08).
 */
export const ui1Added = (k: string): boolean =>
  k.startsWith("dashboard.quickActions.leads.") ||
  k.startsWith("dashboard.quickActions.meeting.") ||
  k === "dashboard.overview.summary" ||
  k.startsWith("dashboard.overview.chips.") ||
  k === "dashboard.kpi.shareLabel";
