/**
 * ADM-1: English messages of the audit log (DP-070, app/(console)/audit) and the Sites screen
 * (DP-316, app/(console)/sites). Event codes, resource types, site keys, domains and language tags
 * are data and are shown as they are.
 */
export const auditLog = {
  page: {
    title: "Audit log",
    description:
      "Sign-ins, permission changes and publications of the sites you can read, newest first. Protected owner events stay in System administration.",
    forbiddenTitle: "No access to the audit log",
    forbiddenBody: "Your roles do not include reading the audit log.",
    errorTitle: "The audit log could not be loaded",
    errorBody: "Try again in a moment.",
    emptyTitle: "No entries",
    emptyBody: "No audit entries match these filters.",
  },
  filters: {
    form: "Filter the audit log",
    site: "Site",
    allSites: "All sites",
    platform: "Platform (no site)",
    outcome: "Outcome",
    anyOutcome: "Any outcome",
    action: "Event code starts with",
    actionHint: "For example iam. or cms.page",
    apply: "Apply",
    reset: "Clear filters",
  },
  list: {
    label: "Audit entries",
    when: "Time",
    actor: "Actor",
    event: "Event",
    resource: "Resource",
    site: "Site",
    outcome: "Outcome",
    reason: "Reason",
    platform: "Platform",
    otherSite: "Other site",
    system: "System",
    unknownActor: "Former staff member",
    older: "Older entries",
    newest: "Back to the newest",
  },
  outcome: { SUCCESS: "Success", DENIED: "Denied", FAILURE: "Failure" },
} as const;

export const sitesPage = {
  page: {
    title: "Sites",
    description:
      "The public sites with their domain and languages. Platform administrators can show or hide a language for visitors; content is managed in Content, modules in System administration.",
    forbiddenTitle: "No access to the sites",
    forbiddenBody: "Reading the sites needs a platform administrator role.",
    errorTitle: "The sites could not be loaded",
    errorBody: "Try again in a moment.",
    emptyTitle: "No sites",
  },
  site: {
    key: "Site key",
    domain: "Domain",
    defaultLanguage: "Default language",
    languages: "Languages",
    noLanguages: "No languages yet",
    open: "Open {domain}",
  },
  locale: {
    default: "default",
    public: "public",
    notPublic: "not public",
    disabled: "switched off",
  },
  visibility: {
    show: "Make public",
    hide: "Hide from visitors",
    showLabel: "Make {locale} public on {site}",
    hideLabel: "Hide {locale} on {site} from visitors",
    showTitle: "Make {locale} public on {site}?",
    hideTitle: "Hide {locale} on {site}?",
    showText:
      "Visitors will see the published {locale} pages and products, the language selector, hreflang links and the sitemap. Unpublished drafts stay hidden. This needs your authenticator code and is recorded in the audit log.",
    hideText:
      "Every {locale} address answers 404 for visitors and disappears from the language selector, hreflang links and the sitemap. Content and drafts are kept. This needs your authenticator code and is recorded in the audit log.",
    confirmShow: "Make public",
    confirmHide: "Hide",
    cancel: "Cancel",
    doneShown: "{locale} is now public on {site}.",
    doneHidden: "{locale} is now hidden on {site}.",
    unchanged: "Nothing changed: {locale} already had this setting.",
    failed: "The language setting could not be changed.",
  },
} as const;
