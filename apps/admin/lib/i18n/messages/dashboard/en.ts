/**
 * ML-12e (DP-243): English messages of the Dashboard area. Moved verbatim from the components, so the
 * English console renders exactly as before ML-12e (test/dashboard-en.test.tsx).
 */
export const dashboard = {
  /** The overview page (app/(console)/page.tsx). */
  overview: {
    title: "Overview",
    /** "Good morning, Sanne": the greeting comes from time.*, the name from the session. */
    greeting: "{greeting}, {name}",
    intro: "Live figures of the Dream Petroleum sites your roles can read.",
    writePage: "Write a page",
    /** UI-1 (F-07): today's summary chips in the masthead, each opening its list. */
    summary: "Today",
    chips: {
      newLeads: { one: "{count} new lead", other: "{count} new leads" },
      overdueTasks: { one: "{count} overdue task", other: "{count} overdue tasks" },
      review: { one: "{count} waiting for review", other: "{count} waiting for review" },
    },
  },
  /**
   * The figures strip (components/dashboard/kpi-strip.tsx, ADM-1 / DP-083): live counts from
   * GET /api/v1/admin/overview, added up over the sites the viewer reads; each reading names its
   * sites. A module the viewer cannot read shows "No access" (never 0).
   */
  kpi: {
    title: "At a glance",
    description: "Live figures of the sites you can read",
    noAccess: "No access",
    /** One site's share of a reading: "Dream Petroleum BV 3". */
    bySite: "{site} {count}",
    /** UI-1 (F-08): the accessible name of the per-site share bar. */
    shareLabel: "Per site: {parts}",
    leads: { label: "Open leads", hint: "{count} new" },
    customers: { label: "Customers", hint: "Companies in the CRM" },
    tasks: { label: "Open tasks", hint: "{overdue} overdue · {mine} yours" },
    products: { label: "Products online", hint: "{listed} listed" },
    content: { label: "Published pages", hint: "{pages} pages · {news} news articles published" },
    loading: "Loading the figures",
    errorTitle: "The figures could not be loaded",
    errorText: "Try again in a moment.",
    emptyTitle: "No figures for your roles",
    emptyText: "Your roles do not read leads, customers, tasks, products or pages of any site yet.",
  },
  /**
   * Recent activity (components/dashboard/activity-feed.tsx): the newest entries of the audit
   * log the viewer reads (GET /api/v1/admin/audit). Event codes are shown as they are.
   */
  activity: {
    title: "Recent activity",
    description: "Latest entries of the audit log you can read",
    open: "Open the audit log",
    system: "System",
    unknownActor: "Former staff member",
    emptyTitle: "No activity yet",
    emptyText: "Publications, edits and access changes will appear here as they happen.",
    forbiddenTitle: "No access to the audit log",
    forbiddenText: "Your roles do not include reading the audit log.",
    errorTitle: "Recent activity could not be loaded",
    errorText: "Try again in a moment.",
    loading: "Loading recent activity",
  },
  /** Quick actions (components/dashboard/quick-actions.tsx, UI-1 F-10), shown per screen access. */
  quickActions: {
    title: "Quick actions",
    content: { label: "Write a page", detail: "Draft for either site" },
    products: { label: "Add a product", detail: "New product master" },
    leads: { label: "Answer leads", detail: "Open requests", detailCount: "{count} new waiting" },
    meeting: { label: "Plan a meeting", detail: "CRM calendar" },
  },
  /** The review queue panel (components/dashboard/product-review.tsx). */
  review: {
    title: "Waiting for review",
    description: "Product masters, oldest first",
    descriptionTotal: "Product masters, oldest first · {total} in review",
    open: "Open queue",
    forbiddenTitle: "No access to the product catalogue",
    forbiddenText:
      "Your roles do not include reading products, so there is no review queue for you.",
    errorTitle: "The review queue could not be loaded",
    errorText: "Try again in a moment.",
    emptyTitle: "Nothing waiting for review",
    emptyText: "When a product master is submitted, it appears here for approval.",
    loading: "Loading the review queue",
  },
  /** The session card (components/dashboard/session-card.tsx): the real staff session. */
  session: {
    title: "Your session",
    secondFactor: "Second factor",
    authenticator: "Authenticator",
    recoveryCode: "Recovery code",
    idle: "Signs out when idle",
    endsAt: "Session ends at",
    sensitive: "Sensitive actions",
    confirmedUntil: "Confirmed until {time}",
    askForCode: "Ask for a code",
    recoveryNote:
      "You signed in with a recovery code. Generate new recovery codes once you have your authenticator back.",
  },
  /** The sites panel (components/dashboard/site-status.tsx): each site's own figures. */
  sites: {
    title: "Sites",
    description: "Each site on its own",
    pages: "Pages",
    pagesValue: "{published} of {total} published",
    news: "News",
    newsValue: "{published} of {total} published",
    products: "Products",
    productsValue: "{published} online of {listed} listed",
    leads: "Leads",
    leadsValue: "{open} open · {new} new",
    customers: "Customers",
    tasks: "Tasks",
    tasksValue: "{open} open · {overdue} overdue",
    loading: "Loading the sites",
  },
} as const;
