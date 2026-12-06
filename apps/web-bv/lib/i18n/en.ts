/**
 * ML-6 (DP-138, ADR-028 D11): the English site UI dictionary of the BV site — the SOURCE of the
 * dictionary type. Every interface string of the public site's code lives here: navigation and
 * footer controls, breadcrumbs, catalogue and product labels, documents, forms, validation and
 * error messages, empty and unavailable states, the 404 page, accessibility labels and the fixed
 * metadata titles. Content managed in the CMS or the catalogue (texts, menus, product data) is NOT
 * here (ML-7, ML-8); neither are the versioned legal texts of @dream/contracts (ML-10, D12).
 *
 * Values are plain strings, so a part of the dictionary can be passed to a client component as a
 * prop (serialisable). `{name}` is a placeholder (`interpolate`, `Rich`); a `{ one, other }` pair
 * is a plural (`plural`). The English values are the texts the site rendered before ML-6, word for
 * word (`/en` output is unchanged; lib/i18n/i18n.test.mts holds them against a frozen snapshot).
 *
 * Pure module: no Next.js, no `@/` imports, no "use client" — server and client code import it.
 */
import { XREF_PUBLIC_LABELS, xrefPublicNotice } from "@dream/contracts";

export const en = {
  common: {
    home: "Home",
    products: "Products",
    contact: "Contact",
    tryAgain: "Please try again in a moment.",
    select: "Select…",
    sending: "Sending…",
    /** Honeypot field (hidden from people and assistive technology). */
    website: "Website",
    readPrivacyPolicy: "Read the Privacy Policy",
  },

  meta: {
    notFound: "Page not found | Dream Petroleum BV",
    articleRemoved: "{title} · Dream Petroleum BV",
    products: "Products | {site}",
    productsDescription: "Published products of {site}.",
    productFallback: "Product | Dream Petroleum BV",
    documentRequest: "Request a document | Dream Petroleum BV",
    privacy: "Privacy Policy | Dream Petroleum BV",
  },

  /** The frame of every page: navigation controls (the items come from the CMS). */
  nav: {
    openMenu: "Open menu",
    closeMenu: "Close menu",
    mainLabel: "Main",
    menuLabel: "Site menu",
    /** DP-219: the button that opens a submenu. */
    openSubmenu: "Show submenu of {label}",
    newTab: "(opens in a new tab)",
    languageLabel: "Language",
    /** ML-7: the language selector's button ("{language}": the current language's own name). */
    languageButton: "Language: {language}",
    /** ML-7: next to a language that is not open to visitors yet. */
    languageSoon: "Coming soon",
    /** DP-039: the link to the member area. */
    memberArea: "Member login",
  },

  footer: {
    homeLabel: "back to top of page",
    navLabel: "Footer",
    legalLabel: "Legal",
    socialLabel: "Social media",
    newTab: "(opens in a new tab)",
  },

  /** The frame of the catalogue pages while the CMS cannot be read (PM-3), and the breadcrumb. */
  shell: {
    breadcrumb: "Breadcrumb",
    homeLink: "Dream Petroleum BV home",
    copyright: "© 2026 Dream Petroleum BV",
    privacyPolicy: "Privacy Policy",
  },

  home: {
    hero: {
      skip: "Skip the ICCSYN animation",
    },
    previewBanner:
      "Preview of a draft. Not published, not indexed; this link expires after 15 minutes.",
    unavailable: {
      notFoundTitle: "This page is not available",
      notFoundText: "It is not published at the moment.",
      errorTitle: "This page cannot be shown right now",
      errorText: "Please try again in a moment.",
    },
    productGroups: {
      previous: "Previous product group",
      next: "Next product group",
      pause: "Pause automatic rotation",
      play: "Start automatic rotation",
      slideRole: "slide",
      carouselRole: "carousel",
      slideOf: "{index} of {count}",
    },
    services: {
      listLabel: "Services",
      controlsLabel: "Scroll services",
      previous: "Previous services",
      next: "Next services",
      ctaAbout: "{label} about {title}",
    },
    ctl: {
      stagesLabel: "Process stages",
      stageNavLabel: "Go to a process stage",
      skip: "Skip the CTL animation",
    },
    applications: {
      skip: "Skip the application concepts animation",
      scenesLabel: "Application concepts",
      sceneNavLabel: "Go to an application concept",
    },
  },

  notFound: {
    title: "Page not found",
    text: "The page you are looking for does not exist or is no longer available. It may have moved to a new address.",
  },

  news: {
    eyebrow: "News",
    readMore: "Read article",
    back: "All news",
    articlesLabel: "Articles",
    notPublishedYet: "Not published yet",
    removedTitle: "This article is no longer available",
    removedText:
      "It has been taken off the site. You can find our current articles on the news page.",
  },

  catalogue: {
    eyebrow: "Dream Petroleum BV",
    title: "Products",
    lead: "Base oils, white oils, solvents and specialty products, with technical data and documents where available.",
    unavailableTitle: "The product catalogue is not available right now",
    emptyTitle: "No products published yet",
    emptyText: "Products appear here once they are approved and published for this site.",
    count: { one: "{count} product", other: "{count} products" },
    inCategory: " in {category}",
    matching: " matching “{q}”",
    noMatchTitle: "No products match",
    noMatchText: "Try another word or {clear}.",
    clearSearch: "clear the search",
    categoriesNav: "Product categories",
    categoriesHeading: "Categories",
    allProducts: "All products",
    categoryCard: "{name}, {count}",
    subcategories: "{name} sub-categories",
    allInCategory: "All {name}",
    searchLabel: "Search products",
    searchPlaceholder: "Search by name or code",
    searchButton: "Search",
    availableContent: "Available content",
    technicalData: "Technical data",
    documents: "Documents",
    viewProduct: "View product",
    pages: "Pages",
    previousPage: "Previous page",
    nextPage: "Next page",
  },

  product: {
    ask: "Ask about this product",
    technicalData: "Technical data",
    specification: "Specification",
    typicalValues: "Typical values",
    typicalNote: "Typical values are for information only; they are not specification limits.",
    onRequestTitle: "Technical data for this product is available on request.",
    onRequestText: "Our team will share the current specification and documents for your application.",
    testMethod: "Test method: {method}",
    moreIn: "More in {category}",
    viewAll: "View all",
    unavailableTitle: "This product is not available right now",
    unavailableText: "Please try again in a moment, or go back to {all}.",
    allProducts: "all products",
    // DP-464 (ADR-038): members-only specification values.
    membersOnlyBadge: "Members",
    membersOnlyHidden: {
      one: "{count} further technical value is available to approved members.",
      other: "{count} further technical values are available to approved members.",
    },
    membersOnlySignIn: "Sign in",
    membersOnlyRegister: "Become a member",
    membersOnlyNote: "Values marked “Members” are shared with approved members only.",
  },

  /** Specification values (DP-156): words only; numbers, units and signs stay as specified. */
  spec: {
    range: "{from} to {to}",
    yes: "Yes",
    no: "No",
  },

  documents: {
    heading: "Documents",
    type: {
      TDS: "Technical data sheet",
      SDS: "Safety data sheet",
      COA: "Certificate of analysis",
      OTHER: "Document",
    },
    pages: { one: "{count} page", other: "{count} pages" },
    revision: "revision {number}",
    download: "Download",
    requestDownload: "Request download",
    fileForScreenReaders: "{title} (PDF)",
    notAvailable: "Not available",
    /** DP-040: a members-only document (sign in, or download when it is opened to the member). */
    membersOnly: "Members only",
    membersDownload: "Download as member",
  },

  /**
   * PM-6 (ADR-015, DP-091): the fixed public texts of cross-references. English is the approved
   * text of @dream/contracts itself (one source).
   */
  crossReferences: {
    heading: "Cross-references",
    verifiedBadge: "VERIFIED",
    similarBadge: "SIMILAR",
    verified: XREF_PUBLIC_LABELS.VERIFIED as string,
    similar: XREF_PUBLIC_LABELS.SIMILAR as string,
    verifiedOn: " on {date}",
    notice: xrefPublicNotice("{company}"),
  },

  documentRequest: {
    unavailableTitle: "This document is not available right now",
    closedTitle: "Document requests are not open yet",
    closedText: "This document will be available on request soon.",
    eyebrow: "Document request",
    about: "{type} · revision {revision} · for {product}",
    intro:
      "Tell us who you are and the PDF downloads right away. The copy you receive is marked with your name, your company and a request reference.",
    validity: "The download link stays valid for 15 minutes, for up to 3 downloads.",
    newsOptIn: "Product news by e-mail only if you tick the separate box.",
    /** ML-10: no form where the privacy texts of the page's language are not approved yet. */
    notInLanguageTitle: "Document requests are not available in this language yet",
    notInLanguageText:
      "The privacy texts in this language are still being reviewed. Please use the English version of this page.",
  },

  /** DP-042: the request form of a lead-gated document. */
  leadForm: {
    fullName: "Full name",
    company: "Company",
    email: "Work e-mail",
    country: "Country",
    privacyNotice: "Privacy notice",
    privacyLegend: "Privacy",
    privacyAccept: "I have read how my details are used (required).",
    optional: "(optional)",
    tooMany: {
      one: "Too many requests. Please try again in about {count} minute.",
      other: "Too many requests. Please try again in about {count} minutes.",
    },
    documentGone: "This document is no longer available on request.",
    checkFields: "Please check the highlighted fields.",
    failed: "Something went wrong. Please try again in a moment.",
    noConnection: "No connection. Please try again.",
    outdatedUpdated:
      "Our privacy information was updated after you opened this page. Please read the current text above and tick the box again. Your other details are kept.",
    outdatedReload:
      "Our privacy information was updated after you opened this page. {reload} to see the current version.",
    reload: "Reload the page",
    versions: "Notice version {notice} · consent version {consent}",
    submit: "Request and download",
    doneEyebrow: "Thank you",
    doneTitle: "Your download has started",
    doneReference: "{title}. Request reference {reference}.",
    doneFallback:
      "If it did not start, use the button below. It works until {time}, up to {max} downloads in total.",
    downloadPdf: "Download PDF",
  },

  /** DP-151: the contact form, and the contact section of a CMS page around it. */
  contactForm: {
    name: "Your name",
    email: "Your e-mail",
    company: "Company",
    country: "Country",
    phone: "Phone number",
    subject: "Subject",
    message: "Your message",
    tooMany: {
      one: "Too many messages. Please try again in about {count} minute.",
      other: "Too many messages. Please try again in about {count} minutes.",
    },
    checkFields: "Please check the highlighted fields.",
    unavailable: "The contact form is not available right now. Please call or e-mail us.",
    failed: "Something went wrong. Please try again in a moment, or call or e-mail us.",
    noConnection: "No connection. Please try again.",
    thankYou: "Thank you",
    received: "We have received your message and will reply by e-mail.",
    outdated:
      "Our privacy information was updated after you opened this page. {reload} to read the current version, then send your message again.",
    reload: "Reload the page",
    noticeTitle: "How we use your details",
    noticeVersion: "· notice version {version}",
    send: "Send message",
    /** ML-10: shown with the disabled form where the notice of the page's language is not approved. */
    notInLanguage:
      "The contact form is not available in this language yet. Please call or e-mail us, or use the English version of this page.",
  },

  contactSection: {
    phone: "Phone",
    email: "E-mail",
    office: "Office",
    notAvailableYet: "Not available yet",
  },

  /** DP-039 / DP-040 (ADR-037): the member area (registration, sign-in, account, documents). */
  member: {
    metaSignIn: "Sign in | Dream Petroleum BV",
    metaRegister: "Register | Dream Petroleum BV",
    metaAccount: "My account | Dream Petroleum BV",
    metaVerify: "Confirm your e-mail address | Dream Petroleum BV",
    metaForgot: "Forgot your password | Dream Petroleum BV",
    metaReset: "Choose a new password | Dream Petroleum BV",
    eyebrow: "Member area",
    signInTitle: "Sign in to your member account",
    signInIntro: "Members download technical documents that are not on the public site.",
    email: "E-mail address",
    password: "Password",
    signIn: "Sign in",
    noAccount: "No member account yet?",
    registerLink: "Register",
    haveAccount: "Already a member?",
    signInLink: "Sign in",
    forgotLink: "Forgot your password?",
    invalidCredentials: "The e-mail address or the password is not correct.",
    unverified: "Please confirm your e-mail address first. We can send you the link again.",
    resend: "Send the link again",
    resent: "If the address is registered and not confirmed yet, a new link is on its way.",
    registerTitle: "Register as a member",
    registerIntro:
      "After you confirm your e-mail address, our team reviews your registration. Approved members can download the documents opened to them.",
    displayName: "Full name",
    company: "Company",
    jobTitle: "Job title",
    phone: "Phone number",
    country: "Country",
    language: "Language of our e-mails",
    optional: "(optional)",
    passwordHint: "At least 15 characters. A passphrase of several words works well.",
    privacyLegend: "Privacy",
    privacyAccept: "I have read how my details are used (required).",
    downloadsTitle: "Document downloads",
    downloadsReady: "You download documents without a form. Each file is marked with your name, company and member reference, and the download is recorded in our customer records.",
    downloadsClosed: "Downloads with your member account are not available yet. Please use the request form on the document page.",
    noticeTitle: "How we use your details for downloads",
    noticeIntro: "Please confirm this once. We do not ask again for each download.",
    noticeAccept: "I have read how my details are used for downloads (required).",
    noticeConfirm: "Confirm",
    noticeConfirmed: "You confirmed how your details are used for downloads.",
    profileIncomplete: "Downloads need your full name, company and country. Please complete your profile below.",
    blockedNotice: "Please confirm how your details are used for downloads, then download the document again.",
    blockedProfile: "Please complete your full name, company and country in your profile, then download the document again.",
    documentTitle: "Download as a member",
    documentIntro: "Signed in as {name} ({company}). The file is marked with your details and member reference; the download is recorded in our customer records.",
    documentDownload: "Download PDF",
    documentProfileLink: "Complete your profile",
    documentInactive: "Your membership is not active, so this document is available through the request form.",
    register: "Register",
    registeredTitle: "Check your inbox",
    registeredText:
      "If the address can be registered, we sent a confirmation link to {email}. The link is valid for 24 hours.",
    passwordWeak:
      "Please choose a longer password that is hard to guess: at least 15 characters, not containing your name or e-mail address.",
    verifyTitle: "Confirm your e-mail address",
    verifying: "Confirming your e-mail address…",
    verifiedTitle: "Your e-mail address is confirmed",
    verifiedText: "Our team now reviews your registration. You can sign in and follow its status.",
    linkInvalid: "This link is not valid or has expired.",
    forgotTitle: "Forgot your password",
    forgotIntro: "Enter the e-mail address of your member account and we will send you a link to choose a new password.",
    forgotSubmit: "Send the link",
    forgotSent: "If the address belongs to a member account, a link is on its way. It is valid for 30 minutes.",
    resetTitle: "Choose a new password",
    newPassword: "New password",
    resetSubmit: "Save the new password",
    resetDone: "Your password was changed and you were signed out everywhere. Please sign in with the new password.",
    resetInvalid: "This link is not valid or has expired. Please ask for a new one.",
    accountTitle: "My account",
    memberSince: "Member since {date}",
    statusLabel: "Membership",
    status: {
      pendingVerification: "E-mail not confirmed",
      pendingApproval: "Waiting for approval",
      active: "Active",
      suspended: "Suspended",
    },
    statusText: {
      pendingVerification: "Please confirm your e-mail address with the link we sent you.",
      pendingApproval:
        "Our team reviews your registration. Member documents open as soon as it is approved.",
      active: "Your membership is active. The documents opened to you are listed below.",
      suspended: "Your membership is suspended, so member documents are closed. Please contact us.",
    },
    denied: "This document is not available to your account.",
    documentsTitle: "Member documents",
    noDocuments: "No member documents are open to you yet.",
    documentsUnavailable: "Your documents cannot be shown right now. Please try again in a moment.",
    profileTitle: "Profile",
    save: "Save changes",
    saved: "Your profile was saved.",
    passwordTitle: "Change password",
    currentPassword: "Current password",
    changePassword: "Change password",
    passwordChanged: "Your password was changed. Other devices were signed out.",
    wrongPassword: "The current password is not correct.",
    signOut: "Sign out",
    checkFields: "Please check the highlighted fields.",
    failed: "Something went wrong. Please try again in a moment.",
    noConnection: "No connection. Please try again.",
    tooMany: {
      one: "Too many attempts. Please try again in about {count} minute.",
      other: "Too many attempts. Please try again in about {count} minutes.",
    },
  },

  privacy: {
    draftTitle: "Draft — not for publication",
    draftText: "This text is not final and is not shown in production until the following are settled:",
    eyebrow: "Privacy",
    title: "Privacy Policy",
    version: "Version {version}",
    formTextsTitle: "The texts on our document request form",
    noticeVersion: "Notice, version {version}",
    consentVersion: "Marketing consent (optional), version {version}",
  },
};

/**
 * The shape every language's dictionary must have: the English keys, every value a string (or a
 * `{ one, other }` plural). A missing or extra key in another language is a compile error.
 */
export type Dictionary = typeof en;
