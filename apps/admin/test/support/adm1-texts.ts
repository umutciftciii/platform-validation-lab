// ADM-1 (DP-083, DP-070, DP-316, DP-317): the approved English dictionary changes.
//
// The Overview no longer shows sample data: the sample-data marker, the sample KPIs, people,
// events and site states are removed with their texts; the overview's figures, activity and sites
// are live (new texts in dashboard.*). The Sites and Audit screens are built (auditLog.*,
// sitesPage.*; their navigation summaries now say what the screens do), and the Staff page offers
// the account actions (staff.lifecycle.*). Word for word: [before, now].
export const ADM1_CHANGED: Readonly<Record<string, readonly [before: string, now: string]>> = {
  "dashboard.overview.intro": [
    "Pages, product data sheets and staff access for both Dream Petroleum sites.",
    "Live figures of the Dream Petroleum sites your roles can read.",
  ],
  "dashboard.kpi.title": ["Last 30 days", "At a glance"],
  "dashboard.activity.description": [
    "Changes and access events across both sites",
    "Latest entries of the audit log you can read",
  ],
  "dashboard.sites.pages": ["pages,", "Pages"],
  "nav.items.sites.summary": [
    "Domains, navigation and publishing for each site.",
    // DP-434 / ML-ADMIN-A (DP-436): the screen changes languages since NL-1 (owner-approved
    // with the ML-ADMIN-A PR).
    "Domains and languages of each site: add languages, show them to visitors, choose the default.",
  ],
  "nav.items.audit.summary": [
    "Every sign-in, permission change and publication, in order.",
    "Sign-ins, permission changes and publications of your sites, newest first.",
  ],
};

/** Texts of the sample data and its marker, removed with it. */
export const adm1Removed = (k: string): boolean =>
  k.startsWith("dashboard.demo.") ||
  [
    "common.sampleData",
    "common.sampleDataTitle",
    "dashboard.overview.sampleLabel",
    "dashboard.overview.sampleText",
    "dashboard.kpi.trend",
    "dashboard.kpi.trendLabel",
    "dashboard.sites.state.live",
    "dashboard.sites.state.maintenance",
    "dashboard.sites.state.preparing",
    "dashboard.sites.drafts",
    "dashboard.sites.notPublished",
    "dashboard.sites.published",
  ].includes(k);

/** New texts: the live overview, the two screens and the Staff account actions. */
export const adm1Added = (k: string): boolean =>
  k.startsWith("dashboard.kpi.") ||
  k.startsWith("dashboard.activity.") ||
  k.startsWith("dashboard.sites.") ||
  k.startsWith("auditLog.") ||
  k.startsWith("sitesPage.") ||
  k.startsWith("staff.lifecycle.");
