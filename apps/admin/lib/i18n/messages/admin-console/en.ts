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
      "The public sites with their domain and languages. Platform administrators add languages, show or hide them for visitors, choose the visitor default and see how much is translated; content is managed in Content, modules in System administration.",
    forbiddenTitle: "No access to the sites",
    forbiddenBody: "Reading the sites needs a platform administrator role.",
    errorTitle: "The sites could not be loaded",
    errorBody: "Try again in a moment.",
    emptyTitle: "No sites",
  },
  site: {
    key: "Site key",
    domain: "Domain",
    sourceLanguage: "Source language",
    sourceHint:
      "Every translation is made from this language; it changes only with a platform migration.",
    visitorDefault: "Visitor default",
    visitorDefaultHint:
      "The language a visitor gets at the site's main address, and the x-default of hreflang.",
    languages: "Languages",
    noLanguages: "No languages yet",
    open: "Open {domain}",
  },
  locale: {
    default: "visitor default",
    source: "source",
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
    noUi: "{count} interface texts are still missing in this language: it can be made public once every text exists.",
  },
  manage: {
    up: "Move up",
    down: "Move down",
    upLabel: "Move {locale} up on {site}",
    downLabel: "Move {locale} down on {site}",
    enable: "Open for editing",
    disable: "Switch off",
    makeDefault: "Make visitor default",
    enableLabel: "Open {locale} for editing on {site}",
    disableLabel: "Switch {locale} off on {site}",
    makeDefaultLabel: "Make {locale} the visitor default on {site}",
    enableTitle: "Open {locale} for editing on {site}?",
    disableTitle: "Switch {locale} off on {site}?",
    makeDefaultTitle: "Make {locale} the visitor default on {site}?",
    orderTitle: "Change the order of the languages on {site}?",
    enableText:
      "Editors can write and translate {locale} content. Visitors still see nothing in {locale} until you make it public. This needs your authenticator code and is recorded in the audit log.",
    disableText:
      "Editors can no longer add {locale} content; nothing is deleted and the language can be opened again. This needs your authenticator code and is recorded in the audit log.",
    makeDefaultText:
      "Visitors who open the site's main address get the {locale} pages; every language keeps its own addresses, and hreflang and the sitemap name {locale} as x-default. Translations are still made from the source language. This needs your authenticator code and is recorded in the audit log.",
    orderText:
      "The language selector and the lists in the admin follow this order. This needs your authenticator code and is recorded in the audit log.",
    confirmEnable: "Open for editing",
    confirmDisable: "Switch off",
    confirmDefault: "Make visitor default",
    confirmOrder: "Save order",
    cancel: "Cancel",
    doneEnable: "{locale} is open for editing on {site}.",
    doneDisable: "{locale} is switched off on {site}.",
    doneDefault: "{locale} is now the visitor default on {site}.",
    doneOrder: "The order of the languages on {site} is saved.",
    unchanged: "Nothing changed.",
    failed: "The language could not be changed.",
  },
  add: {
    title: "Add a language",
    field: "Language tag",
    hint: "A BCP 47 tag such as de, fr or pt-BR. A new language is open for editing and hidden from visitors.",
    submit: "Add language",
    confirmTitle: "Add {locale} to {site}?",
    confirmText:
      "{name} is added as a language of {site}: open for editing, hidden from visitors, never the visitor default. This needs your authenticator code and is recorded in the audit log.",
    confirm: "Add language",
    cancel: "Cancel",
    invalid: "Enter a language tag such as de or pt-BR.",
    done: "{locale} was added to {site}. It is hidden from visitors.",
  },
  completeness: {
    show: "Translation status",
    showLabel: "Show the translation status of {locale} on {site}",
    hide: "Hide status",
    loading: "Counting the content…",
    failed: "The translation status could not be loaded.",
    summary: "{percent}% up to date: {current} of {total} texts",
    table: "Translation status of {locale} on {site}",
    kind: "Content",
    total: "Texts",
    current: "Up to date",
    outdated: "Source changed",
    missing: "Missing",
    reviewPending: "AI draft, review pending",
    reviewed: "Reviewed",
    kinds: {
      cms: "Pages, menus and footers",
      listing: "Product texts",
      category: "Categories",
      spec: "Specification names",
      image: "Image texts",
      ui: "Interface texts",
      legal: "Legal texts of the forms",
    },
    notCovered: "Not counted here: {kinds}.",
  },
  uiTexts: {
    link: "Interface texts",
    linkLabel: "Interface texts of {site} in {locale}",
    missing: "{count} missing",
    complete: "Complete",
    formsClosed:
      "Forms closed in this language: its legal texts (privacy policy and form notices) are not published for this site.",
  },
  rules: {
    exists: "This language is already a language of the site.",
    invalid_tag:
      "This is not a language tag the site can use. Use a BCP 47 tag such as de or pt-BR.",
    too_many: "The site has the maximum number of languages.",
    is_source: "The source language is always open and public.",
    is_default:
      "The visitor default is always open and public. Choose another visitor default first.",
    is_public: "Hide the language from visitors before switching it off.",
    not_enabled: "Open the language for editing first.",
    not_public: "Make the language public first.",
    ui_unavailable:
      "Interface texts are still missing in this language. Complete them under Interface texts first.",
    order: "The order must list every language of the site once. Reload the page and try again.",
    changed: "Someone else changed this language meanwhile. Reload the page and try again.",
  },
} as const;

/** ML-ADMIN-B (DP-437): the interface texts of a site in one language (Sites > Interface texts). */
export const uiTextsPage = {
  page: {
    title: "Interface texts — {site} {locale}",
    description:
      "The words of the public site's interface in this language: menus, buttons, form labels, error messages and screen-reader texts. A saved text is live on the site within about a minute.",
    back: "Back to Sites",
    forbiddenTitle: "No access to the interface texts",
    forbiddenBody: "Your roles do not include reading this site's texts.",
    errorTitle: "The interface texts could not be loaded",
    errorBody: "Try again in a moment.",
  },
  summary: {
    source:
      "Source language: the texts every translation is made from. A change marks the translations outdated.",
    total: "{count} keys",
    missing: "{count} missing",
    outdated: "{count} outdated",
    current: "{count} up to date",
    percent: "{percent}% translated",
    formMissing:
      "{count} form texts missing: the forms stay closed in this language until they are complete.",
    gateClosed: "This language cannot be made public while texts are missing.",
    gateOpen: "Complete: the language can be made public under Sites.",
    legalOpen: "The legal texts of the forms are published for this site.",
    legalClosed:
      "The legal texts of the forms are not published for this site in this language: its forms stay closed.",
    packages: "Export or import all texts as a translation package",
  },
  filters: {
    label: "Show",
    all: "All",
    missing: "Missing",
    outdated: "Outdated",
    current: "Up to date",
    search: "Search key or text",
    formsOnly: "Form texts only",
    count: "{shown} of {total}",
    none: "No texts match these filters.",
  },
  row: {
    source: "Source",
    form: "Form",
    aiDraft: "AI draft — review required",
    edit: "Edit",
    editLabel: "Edit {key}",
    save: "Save",
    cancel: "Cancel",
    saved: "Saved",
    readOnly: "You can read these texts; changing them needs the site management permission.",
    placeholders: "Keep the placeholders exactly as in the source: {list}",
    sourceWas: "Translated from: {text}",
    states: { missing: "Missing", outdated: "Outdated", current: "Up to date" },
  },
  rules: {
    placeholders: "The text must keep exactly the placeholders of the source text.",
    changed: "Someone else changed this text meanwhile. Reload the page and try again.",
    blank: "Enter a text.",
  },
} as const;
