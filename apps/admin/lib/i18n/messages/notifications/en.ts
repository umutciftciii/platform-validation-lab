/**
 * DP-404 (ADR-034): English messages of the notification center — the bell in the top bar, the
 * notifications page and the notification settings. Record names (task titles, e-mail subjects)
 * come from the API as data and are never in here.
 */
export const notifications = {
  nav: "Notifications",
  bell: {
    open: "Notifications",
    openUnread: {
      one: "Notifications, {count} unread",
      other: "Notifications, {count} unread",
    },
    title: "Notifications",
    empty: "No notifications yet.",
    emptyText: "New e-mail, leads, tasks, meetings and connection problems appear here.",
    viewAll: "View all",
    settings: "Settings",
    failed: "The notifications could not be loaded. They are tried again shortly.",
  },
  page: {
    title: "Notifications",
    description:
      "Everything the console tells you about: new e-mail in your mailboxes, new and assigned leads, tasks, meetings and connection problems. Shown in the admin console only; no e-mail, SMS or browser push is sent.",
    loadError: "The notifications could not be loaded",
    empty: "No notifications here.",
    emptyText: "Try another filter, or come back when something happens.",
    older: "Older notifications",
    newest: "Back to the newest",
    settings: "Notification settings",
  },
  filters: {
    state: "Show",
    category: "Category",
    allCategories: "All categories",
    states: {
      all: "All",
      unread: "Unread",
      read: "Read",
    },
  },
  categories: {
    EMAIL: "E-mail",
    TASKS: "Tasks",
    MEETINGS: "Meetings",
    CRM: "CRM and leads",
    SYSTEM: "System",
  },
  types: {
    EMAIL_RECEIVED: "New e-mail",
    LEAD_CREATED: "New lead",
    LEAD_ASSIGNED: "Lead assigned to you",
    TASK_ASSIGNED: "Task assigned to you",
    TASK_REMINDER: "Task reminder",
    TASK_OVERDUE: "Task overdue",
    MEETING_ASSIGNED: "Meeting assigned to you",
    MEETING_REMINDER: "Upcoming meeting",
    COMPANY_OWNER_ASSIGNED: "Company assigned to you",
    PERSON_OWNER_ASSIGNED: "Contact person assigned to you",
    MAILBOX_PROBLEM: "Mailbox needs attention",
    CALENDAR_PROBLEM: "Calendar needs attention",
  },
  detail: {
    from: "From {from}",
    leadSources: {
      CONTACT_FORM: "Contact form",
      DOCUMENT_REQUEST: "Document request",
    },
    lead: "{source} · {site}",
    person: "A contact person · {site}",
    gone: "No longer available to you.",
    at: {
      TASK_REMINDER: "Reminder for {date}",
      TASK_OVERDUE: "Was due {date}",
      MEETING_REMINDER: "Reminder for {date}",
    },
    status: {
      ERROR: "Synchronisation failed; it is tried again automatically.",
      REAUTH_REQUIRED: "Access was withdrawn: connect it again.",
    },
  },
  state: {
    unread: "Unread",
    read: "Read",
  },
  unreadCount: { one: "{count} unread", other: "{count} unread" },
  actions: {
    markRead: "Mark as read",
    markUnread: "Mark as unread",
    markAll: "Mark all as read",
    busy: "Saving…",
    failed: "The notifications could not be changed. Please try again.",
  },
  settings: {
    title: "Notification settings",
    description:
      "Choose which notifications you get. They are shown in the admin console only: no e-mail, SMS or browser push is sent.",
    loadError: "Your notification settings could not be loaded",
    legend: "Notify me about",
    on: "On",
    off: "Off",
    offNote:
      "While a category is off, its events make no notification, and none is shown later when you switch it on again.",
    save: "Save settings",
    saving: "Saving…",
    saved: "Your notification settings were saved.",
    failed: "Your notification settings could not be saved. Please try again.",
    hints: {
      EMAIL: "New mail in the mailboxes you connected (new mail only, never the history scan).",
      TASKS: "Tasks assigned to you, task reminders and overdue tasks.",
      MEETINGS: "Meetings assigned to you and meeting reminders.",
      CRM: "New leads on your sites, and leads, companies and contact persons assigned to you.",
      SYSTEM: "Problems with the mailboxes and calendars you connected.",
    },
  },
} as const;
