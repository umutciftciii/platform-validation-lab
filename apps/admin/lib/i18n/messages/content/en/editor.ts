/** ML-12c (DP-243): see the file's sections. Every English value is the text of before ML-12c. */
export const editor = {
  /** components/cms/page-editor.tsx PageEditor: page details, sections, draft panel. */
  page: {
    saved: "Draft saved.",
    title: "Page",
    description: "On {site}, in {locale}.",
    articleTitle: "Article title",
    pageTitle: "Page title",
    address: "Address",
    addressFixedHint: "Fixed: the page is part of the site's design.",
    addressSiteWide: "Shown on every page (site-wide part)",
    addressSlugHint: "Changing it changes the page URL.",
    articleFields: {
      title: "Summary and cover",
      description: "Shown on the news list and at the top of the article.",
    },
    cookies: {
      noPreview:
        "No preview: the sites read only the published cookie settings. Check the texts here, then publish; the site shows them within a minute.",
      category: {
        necessary: "Necessary",
        preferences: "Preferences",
        analytics: "Analytics",
        marketing: "Marketing",
      },
      consent: {
        title: "Consent",
        description:
          "Visitors are asked for their choice once; they are asked again when the revision below or the optional categories in use change.",
        revision: "Consent revision",
        revisionHint:
          "Raise it after a significant change of the cookie policy's scope: every visitor is asked again when it is published.",
        inUse: "Categories in use (from the inventory)",
        bannerShown:
          "The site shows the cookie bar on the first visit: there is something optional to ask about.",
        bannerHidden:
          "Only necessary cookies: the site shows no cookie bar. “Cookie settings” in the footer still lists them.",
        stored: "Stored with each choice as revision {revision}.",
      },
      banner: {
        title: "Cookie bar",
        description:
          "Shown at the bottom of the screen on the first visit, with three equal choices: accept all, reject optional, customize.",
        heading: "Heading",
        text: "Text",
      },
      labels: {
        title: "Buttons and labels",
        description:
          "The words of the bar, the settings panel and the cookie table, in this language.",
        acceptAll: "Accept all",
        rejectOptional: "Reject optional",
        customize: "Customize",
        save: "Save choices",
        alwaysOn: "Always on (necessary)",
        settings: "Cookie settings (panel heading and footer link)",
        policyLink: "Cookie policy (link and page heading)",
        saved: "Confirmation after saving (read out by screen readers)",
        inventoryTitle: "Heading of the cookie table",
        cookieName: "Column: cookie",
        provider: "Column: provider",
        duration: "Column: duration",
        purpose: "Column: purpose",
        noOptional: "Note when only necessary cookies are used",
      },
      categories: {
        title: "Categories",
        description:
          "Optional categories are off until the visitor turns them on. A category is offered only while the inventory has a cookie in it.",
        alwaysOn: "Always on",
        offered: "Offered",
        notOffered: "Not offered (no cookie)",
        name: "Name",
        text: "Description",
        add: "Add category: {category}",
        remove: "Remove category {category} (only while no cookie uses it)",
      },
      inventory: {
        title: "Cookie inventory",
        description:
          "{count} entries. Every cookie the site sets belongs here, under its category; the site removes the first-party cookies of a category the visitor refuses.",
        empty: "No cookie listed yet.",
        add: "Add cookie",
        up: "Move up",
        down: "Move down",
        remove: "Remove cookie",
        name: "Name",
        nameHint:
          "Letters, digits, _ . - only. With “starts with”: the common start of a family (_ga_).",
        match: "Match",
        exact: "Exact name",
        prefix: "Starts with",
        category: "Category",
        provider: "Provider",
        party: "Set by",
        first: "This site (first party)",
        third: "Another domain (third party)",
        duration: "Duration",
        purpose: "Purpose",
      },
    },
    menu: {
      title: "Menu",
      invalid:
        "The draft of this menu does not match the menu fields. Restore a revision from the history to edit it.",
    },
    sections: {
      title: "Sections",
      articleTitle: "Article body",
      descriptionPage: "{count} of at most {max}. Shown on the page in this order.",
      descriptionArticle: "{count} of at most {max}. Shown on the article in this order.",
      emptyPage: "No sections yet. Add the first one below; a page usually opens with a hero.",
      emptyArticle:
        "No body yet. Add a Text section below; an article needs at least one section to be published.",
    },
    draft: {
      title: "Draft",
      version: "Version {version}",
      unsaved: "· unsaved changes",
      note: "Saving keeps the draft in the CMS; the site shows only what is published.",
      save: "Save draft",
      readOnly: "Read only for you on this site.",
    },
  },
  /** components/cms/page-editor.tsx SectionCard and AddSection. */
  section: {
    moveUp: "Move section {n} up",
    moveDown: "Move section {n} down",
    remove: "Remove section {n}",
    unknown: "Unknown section type. Remove it to save the page.",
    add: "Add a section",
  },
  /** components/cms/page-editor.tsx DesignFields: the top-level fields of a designed page. */
  designContent: "Content",
  /** components/cms/page-editor.tsx PageSeoPanel (the page editor's SEO panel). */
  seo: {
    title: "SEO",
    description:
      "Search results and link previews. Saved with the draft; the site shows it after publishing.",
    titleFallback: "“{title}”",
    fallbackSummary: "the page's summary",
    fallbackSiteDescription: "the site's default description",
    ogImageLabel: "Open Graph image",
    ogImageHint: "Empty: the page's own image, then the site's default image.",
  },
  /** components/cms/page-editor.tsx SiteSeoPreview (the bv.site-seo fragment). */
  siteSeoPreview: {
    title: "Preview",
    description:
      "A page without its own SEO values, with these defaults (as the home page would show them).",
    siteName: "Site name",
    defaultTitle: "Default title",
  },
  /** components/cms/field-form.tsx Fields: the generated form of the contract fields. */
  fields: {
    optional: "{label} (optional)",
    hrefHint: "Optional. /page, #section, https://…, mailto: or tel:",
    assetChosen: "{width} × {height} px · registered site asset",
    assetChosenLibrary: "{width} × {height} px · media library",
    // DP-456: a newer version of the chosen library file exists.
    newerVersion: "A newer version of this file is in the library (version {version}).",
    useNewerVersion: "Use version {version}",
    assetChoose: "Choose a registered site file or a file of the site's media library.",
    noImage: "No image",
    choose: "Choose…",
    linkLabel: "Label",
    link: "Link",
    linkHint: "/page, #section, https://…, mailto: or tel:",
    listCountExact: "({n}, exactly {min})",
    listCountRange: "({n}, {min}–{max})",
    item: "{item} {n}",
    moveUp: "Move {item} {n} up",
    moveDown: "Move {item} {n} down",
    remove: "Remove {item} {n}",
    add: "Add {item}",
  },
  /** components/cms/publication-panel.tsx PublicationPanel and ConfirmBox. */
  publication: {
    title: "Publication",
    revision: "revision {n}",
    published: "Published {date} by {name}, from draft version {version}.",
    unpublished: "Unpublished {date} by {name}. Publish again to show the current draft.",
    unpublishedByFallback: "staff",
    systemPublisher:
      "“System” is the system owner account. Publish with your own staff account so the card names who published.",
    notOnSite: "Not on the site yet. The site shows nothing for this page.",
    saveFirst: "Save the draft first: preview and publishing use the saved version.",
    preview: "Preview draft",
    previewUnavailable: "Preview shows pages of the BV site; this site has no pages yet.",
    previewOpened: {
      before: "Opened in a new tab. ",
      link: "Open the preview again",
      after: " (valid for 15 minutes).",
    },
    confirmPublish: "Publish draft version {version} to the live site?",
    publishNow: "Publish now",
    publishChanges: "Publish changes",
    publish: "Publish",
    needsPublisher: "Publishing needs a publisher of this site (content:publish).",
    confirmUnpublish:
      "Take this page off the site? Visitors see the page as unavailable until it is published again.",
    unpublish: "Unpublish",
    notice: {
      published: "Published as revision {n}.",
      unpublished: "Unpublished. The page is no longer shown on the site.",
    },
    cancel: "Cancel",
  },
  /** components/cms/history-panel.tsx HistoryPanel. */
  history: {
    title: "Publication history",
    description: "Every publication is kept as a revision.",
    loadFailed: "The history could not be loaded. Try again in a moment.",
    empty: "Not published yet. Each publication adds a revision here.",
    list: "Revisions, newest first",
    revision: "Revision {n}",
    live: "Live",
    meta: "{date} by {name} · draft version {version}",
    confirm:
      "Replace the current draft with revision {n}? The site does not change until you publish.",
    restore: "Restore into draft",
    saveFirst: "Save the draft before restoring a revision.",
    restored: "Revision {n} restored into the draft. Publish to show it.",
    /** DP-154: an unpublish event between the revisions. */
    unpublished: "Taken off the site",
    unpublishedMeta: "{date} by {name}",
    unpublishedRevision: "Revision {n} was live until then.",
  },
  /** components/cms/translation-tabs.tsx TranslationTabs, TranslationSummary, MenuLinkWarnings. */
  translationTabs: {
    label: "Languages of this page",
    nav: "Page language",
    source: "Source",
    structure:
      "The structure differs from the source page ({list}). This is allowed; check the preview before publishing.",
    /** The API's structure warning codes (CMS_STRUCTURE_WARNINGS); English shows the code itself. */
    structureWarning: {
      sections: "sections",
      lists: "lists",
      images: "images",
      links: "links",
    },
    notPublic:
      "Not public on the site yet: {languages}. Published content in these languages is visible to staff only (preview), never to visitors.",
    summary: {
      sourceFallback: "the source language",
      notPublished: "The {source} page has not been published yet.",
      /** DP-270: no source-language row; the fallback name is not put into notPublished ("The the"). */
      notPublishedNoSource: "The source-language page has not been published yet.",
      outdated:
        "{source} has revision {latest}; this translation was made from {from}. Update the texts, then mark it as up to date.",
      fromEarlierDraft: "an earlier draft",
      fromRevision: "revision {n}",
      upToDate: "Up to date with revision {latest} of {source}.",
    },
    menuWarnings: {
      label: "Links to check before publishing",
      heading: {
        one: "1 link will not be shown as a link in {language}",
        other: "{count} links will not be shown as links in {language}",
      },
      item: " — {text}",
      /** CMS_MENU_LINK_WARNINGS rules. */
      rule: {
        not_live: "its content is not live: shown as text with the note “not ready yet”",
        no_translation: "the page has no published version in this language: left out of the menu",
        not_in_language:
          "this address or catalogue item does not exist in this language yet: left out",
        unknown_target: "the linked page, product or category no longer exists",
      },
      footer:
        "Publishing is still possible. Check the preview; translate or publish the missing pages first where the link is needed.",
    },
  },
  /** components/cms/translation-actions.tsx TranslationActions. */
  translationActions: {
    markUpToDate: "Mark as up to date with revision {n}",
    create: "Create {language} translation",
    copyNote:
      "The new page copies the sections, images and links of this page with empty texts. It is created as a draft; nothing is published.",
    proposal:
      "Fill the texts with the prepared translation proposal (written by hand, not machine translated; texts without a proposal stay empty). The draft still needs a language review before it is published. Company name, address, telephone and e-mail stay as they are.",
    title: "Translated title",
    slug: "Address in this language",
    slugHint: "Lower case and hyphens. The same address as the source is allowed.",
    submit: "Create draft translation",
    cancel: "Cancel",
  },
} as const;
