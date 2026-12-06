/**
 * Site boundary in data queries (F1-001, F1-001A; DP-069/DP-075, ADR-011 section 4).
 *
 * `withSiteScope(prisma, scope)` returns the client that request code uses. It makes every query
 * entry point respect the site scope, not only queries on the site-bound model itself:
 *
 * | Entry point                                   | Treatment                                         |
 * | --------------------------------------------- | ------------------------------------------------- |
 * | read/update/delete on a site-bound model      | `AND siteId IN (scope)`; foreign ids look missing |
 * | create/upsert on a site-bound model           | scalar `siteId` must be inside the scope          |
 * | `include`/`select` of a site-bound relation   | relation filtered to the scope, at any depth      |
 * | `_count` of a site-bound relation             | counted inside the scope; bare `_count: true` refused |
 * | relation filters (`some`/`every`/`none`)      | evaluated inside the scope (no existence oracle)  |
 * | `orderBy` a site-bound relation's `_count`    | refused (would reveal foreign counts)             |
 * | nested writes into a site-bound relation      | refused; write through the site-bound model       |
 * | fluent API (`user.findUnique().memberships()`) | same rewrite (Prisma runs it as a select)         |
 * | `$queryRaw`, `$executeRaw`, `*Unsafe`, `$runCommandRaw` | refused on the scoped client, also in `$transaction` |
 * | anything not understood                       | refused (deny by default)                         |
 *
 * The relation map below is checked against prisma/schema.prisma by a unit test, so a new
 * site-bound model or relation cannot be added without updating it. Code outside the
 * infrastructure folders cannot import the unscoped PrismaService or call raw queries
 * (ESLint rules in apps/api/eslint.config.mjs). Database row-level security is the second line
 * (ADR-012B): the lead tables have it since DP-103 and are reached only through lead-data.ts.
 */
import type { PrismaClient } from "../generated/prisma/client.js";

export interface SiteScope {
  siteIds: readonly string[];
  /** Platform-level rows (siteId null) are visible too. Only for nullable site-bound models. */
  includePlatform: boolean;
}

/** Models that carry a siteId. `nullable` models also have platform-level rows. */
export const SITE_BOUND_MODELS: Readonly<Record<string, { nullable: boolean }>> = {
  Membership: { nullable: false },
  ModuleConfiguration: { nullable: false },
  RoleAssignment: { nullable: true },
  AuditEvent: { nullable: true },
  // F1-002 (ADR-013): staff sessions and tokens have no site. Only the IAM infrastructure reads
  // these tables, with the unscoped client; the app/site match is checked in code and by triggers.
  Session: { nullable: true },
  UserCredentialToken: { nullable: true },
  // PM-1: a site's categories, listings and listing texts. Product masters have no site.
  ProductCategory: { nullable: false },
  ProductSiteListing: { nullable: false },
  ProductListingText: { nullable: false },
  // ML-8a (ADR-028 D8): a category's texts per language (specification and image texts are
  // platform-wide master data and have no site).
  ProductCategoryText: { nullable: false },
  // PM-3: a site's publications; review events (master events have no site).
  ProductPublication: { nullable: false },
  ProductReviewEvent: { nullable: true },
  // PM-5: a site's switch that shows a technical document (documents themselves have no site).
  ProductDocumentSite: { nullable: false },
  // PM-6: a site's switch that shows a cross-reference (brands, global products, cross-references
  // and their history have no site).
  ProductCrossReferenceSite: { nullable: false },
  // DP-042/DP-043 (ADR-016): leads, their document requests, grants and downloads are customer
  // data of one site (K-02); there are no platform-level rows.
  Lead: { nullable: false },
  LeadDocumentRequest: { nullable: false },
  // DP-151: contact-form messages, attached to a lead of the same site.
  LeadContactMessage: { nullable: false },
  // DP-221 (ADR-026): a message's staff notification and the site's notification settings.
  LeadNotification: { nullable: false },
  LeadNotificationSetting: { nullable: false },
  DocumentDownloadGrant: { nullable: false },
  LeadDocumentDownload: { nullable: false },
  // DP-041 (ADR-019): the sales history of a lead belongs to the lead's site.
  LeadActivity: { nullable: false },
  // DP-298 (ADR-031 D4): consent grants and withdrawals of a lead of the site.
  ConsentRecord: { nullable: false },
  // DP-076/DP-077 (ADR-017): access requests for a site role carry the site; requests for the
  // platform customer-data officer have none. Read by the IAM infrastructure only.
  CustomerDataAccessRequest: { nullable: true },
  // CMS S1 (DP-015, ADR-020): a site's pages and fragments; there are no platform-level pages.
  CmsPage: { nullable: false },
  // CMS S2 (DP-017): revisions and publications of a site's pages.
  CmsPageRevision: { nullable: false },
  CmsPagePublication: { nullable: false },
  // DP-154: a site's page unpublish events.
  CmsPageUnpublishEvent: { nullable: false },
  // DP-016 (ADR-036): a site's media library and where its items are used.
  CmsMedia: { nullable: false },
  CmsMediaUsage: { nullable: false },
  // DP-171 (ADR-022): a site's content proposals and their review history.
  ProductContentProposal: { nullable: false },
  ProductContentProposalEvent: { nullable: false },
  // DP-210 (ADR-024 D7/D8): a site's redirects and its address-change lock.
  SiteRedirect: { nullable: false },
  SitePathLock: { nullable: false },
  // ML-1 (DP-073, ADR-028 D2): a site's languages (read only for the API).
  SiteLocale: { nullable: false },
  // NL-1 (DP-431): the review marks of a site's AI-drafted translations.
  TranslationReviewMark: { nullable: false },
  // DP-288 (ADR-030 D6): platform budgets have no site, site budgets one; operations started for
  // a site carry it (platform operations none). Reached only by the AI module, under row-level
  // security (AI on + ai:* permission).
  AiBudget: { nullable: true },
  AiOperation: { nullable: true },
  // CRM-1 (ADR-032): a site's CRM companies (customer data, row-level security; reached through
  // the session's database context, like leads).
  CrmCompany: { nullable: false },
  // CRM-2 (ADR-032 D6/D7): a site's people, their lead links and the CRM history.
  CrmPerson: { nullable: false },
  CrmPersonLead: { nullable: false },
  CrmActivity: { nullable: false },
  // CRM-6 (ADR-032 D15): a site's connected mailboxes, consents, synchronised e-mails, where they
  // were found and their links (customer data, row-level security; written by SECURITY DEFINER
  // functions except links).
  CrmMailbox: { nullable: false },
  CrmMailboxOAuthState: { nullable: false },
  CrmEmailMessage: { nullable: false },
  CrmEmailMailboxMessage: { nullable: false },
  CrmEmailLink: { nullable: false },
  // CRM R3 (DP-353, ADR-032 D18): e-mails sent from the CRM (read by their author only; written
  // by SECURITY DEFINER functions only).
  CrmEmailOutbound: { nullable: false },
  // CRM R1 (DP-351, ADR-032 D16): a site's planned meetings and their people.
  CrmMeeting: { nullable: false },
  CrmMeetingPerson: { nullable: false },
  // CRM R4 (DP-354, ADR-032 D19): a site's tasks and its staff's in-app reminders.
  CrmTask: { nullable: false },
  CrmNotification: { nullable: false },
  // CRM R2 (DP-352, ADR-032 D17): a site's connected calendars, consents and meeting mappings
  // (row-level security; written by SECURITY DEFINER functions only).
  CrmCalendarConnection: { nullable: false },
  CrmCalendarOAuthState: { nullable: false },
  CrmCalendarEventLink: { nullable: false },
  // DP-404 (ADR-034): a staff member's notifications (about one site's records; read and marked
  // by their recipient only, made by the database only).
  Notification: { nullable: false },
  // ML-ADMIN-B (DP-437 B1/B7): a site's interface texts; legal text versions are shared
  // (siteId null, platform rows) or a site's own.
  SiteUiText: { nullable: false },
  LegalTextVersion: { nullable: true },
  // DP-039/DP-040 (ADR-037): a customer's membership of one site and the member-only documents
  // opened to it (customer data, row-level security; reached through member-data.ts only).
  CustomerMembership: { nullable: false },
  MemberDocumentAccess: { nullable: false },
  // DP-466 (ADR-039 D3): a member's confirmations of the member notice (evidence, one site).
  MemberNoticeAcknowledgement: { nullable: false },
};

export interface RelationDef {
  model: string;
  list: boolean;
}

/** Every relation field of every model (unit-tested against schema.prisma). */
export const RELATIONS: Readonly<Record<string, Readonly<Record<string, RelationDef>>>> = {
  User: {
    memberships: { model: "Membership", list: true },
    roleAssignments: { model: "RoleAssignment", list: true },
    grantedAssignments: { model: "RoleAssignment", list: true },
    revokedAssignments: { model: "RoleAssignment", list: true },
    customerDataAccessRequests: { model: "CustomerDataAccessRequest", list: true },
    customerDataAccessRequested: { model: "CustomerDataAccessRequest", list: true },
    customerDataAccessDecided: { model: "CustomerDataAccessRequest", list: true },
    moduleChanges: { model: "ModuleConfiguration", list: true },
    platformModuleChanges: { model: "PlatformModuleState", list: true },
    auditEvents: { model: "AuditEvent", list: true },
    sessions: { model: "Session", list: true },
    credentialTokens: { model: "UserCredentialToken", list: true },
    issuedCredentialTokens: { model: "UserCredentialToken", list: true },
    mfaFactors: { model: "MfaFactor", list: true },
    recoveryCodes: { model: "MfaRecoveryCode", list: true },
    productsSubmitted: { model: "Product", list: true },
    productsApproved: { model: "Product", list: true },
    productReviewEvents: { model: "ProductReviewEvent", list: true },
    publicationsPublished: { model: "ProductPublication", list: true },
    publicationsUnpublished: { model: "ProductPublication", list: true },
    documentRevisions: { model: "ProductDocumentRevision", list: true },
    crossReferencesRequested: { model: "ProductCrossReference", list: true },
    crossReferencesVerified: { model: "ProductCrossReference", list: true },
    crossReferenceEvents: { model: "ProductCrossReferenceEvent", list: true },
    // DP-108: the owner record and designations (no site; only the IAM infrastructure reads them).
    systemOwner: { model: "SystemOwner", list: false },
    ownerDesignations: { model: "SystemOwnerDesignation", list: true },
    // DP-041: leads assigned to the user and sales activity (site-bound, filtered like any lead).
    assignedLeads: { model: "Lead", list: true },
    leadActivities: { model: "LeadActivity", list: true },
    leadAssignmentsFrom: { model: "LeadActivity", list: true },
    leadAssignmentsTo: { model: "LeadActivity", list: true },
    cmsPagesCreated: { model: "CmsPage", list: true },
    cmsPagesUpdated: { model: "CmsPage", list: true },
    cmsRevisionsCreated: { model: "CmsPageRevision", list: true },
    cmsPublicationsPublished: { model: "CmsPagePublication", list: true },
    cmsPublicationsUnpublished: { model: "CmsPagePublication", list: true },
    cmsUnpublishEvents: { model: "CmsPageUnpublishEvent", list: true },
    cmsMediaCreated: { model: "CmsMedia", list: true },
    cmsMediaUpdated: { model: "CmsMedia", list: true },
    contentProposalsCreated: { model: "ProductContentProposal", list: true },
    contentProposalsDecided: { model: "ProductContentProposal", list: true },
    contentProposalEvents: { model: "ProductContentProposalEvent", list: true },
    redirectsCreated: { model: "SiteRedirect", list: true },
    redirectsUpdated: { model: "SiteRedirect", list: true },
    translationMarksImported: { model: "TranslationReviewMark", list: true },
    translationMarksReviewed: { model: "TranslationReviewMark", list: true },
    leadNotificationSettings: { model: "LeadNotificationSetting", list: true },
    // DP-298: legal text versions (no site), consent withdrawals (site-bound), AI provider terms.
    legalTextsCreated: { model: "LegalTextVersion", list: true },
    legalTextsPublished: { model: "LegalTextVersion", list: true },
    legalTextsReviewed: { model: "LegalTextVersion", list: true },
    legalTextsReviewRequested: { model: "LegalTextVersion", list: true },
    legalTextReviewEvents: { model: "LegalTextReviewEvent", list: true },
    siteUiTextsUpdated: { model: "SiteUiText", list: true },
    consentRecords: { model: "ConsentRecord", list: true },
    aiProviderTermsRecorded: { model: "AiProviderDataTerms", list: true },
    aiProviderTermsRevoked: { model: "AiProviderDataTerms", list: true },
    // CRM-1: companies this staff user owns, created and last changed (site-bound).
    crmCompaniesOwned: { model: "CrmCompany", list: true },
    crmCompaniesCreated: { model: "CrmCompany", list: true },
    crmCompaniesUpdated: { model: "CrmCompany", list: true },
    // CRM-2: people created and changed, lead links made, history rows (actor, owner changes).
    crmPeopleCreated: { model: "CrmPerson", list: true },
    // CRM-5: people whose account owner the user is.
    crmPeopleOwned: { model: "CrmPerson", list: true },
    crmPeopleUpdated: { model: "CrmPerson", list: true },
    crmPersonLeadsLinked: { model: "CrmPersonLead", list: true },
    crmActivities: { model: "CrmActivity", list: true },
    crmActivitiesFromOwner: { model: "CrmActivity", list: true },
    crmActivitiesToOwner: { model: "CrmActivity", list: true },
    crmMailboxesOwned: { model: "CrmMailbox", list: true },
    crmMailboxesDisconnected: { model: "CrmMailbox", list: true },
    crmMailboxOAuthStates: { model: "CrmMailboxOAuthState", list: true },
    crmEmailLinks: { model: "CrmEmailLink", list: true },
    crmEmailOutbound: { model: "CrmEmailOutbound", list: true },
    // CRM R1: meetings the user is responsible for, created and last changed.
    crmMeetingsOwned: { model: "CrmMeeting", list: true },
    crmMeetingsCreated: { model: "CrmMeeting", list: true },
    crmMeetingsUpdated: { model: "CrmMeeting", list: true },
    // CRM R4: tasks the user is responsible for, created and last changed; their reminders.
    crmTasksOwned: { model: "CrmTask", list: true },
    crmTasksCreated: { model: "CrmTask", list: true },
    crmTasksUpdated: { model: "CrmTask", list: true },
    crmNotifications: { model: "CrmNotification", list: true },
    // CRM R2: calendar accounts the user connected, disconnected; consents in progress.
    crmCalendarConnectionsOwned: { model: "CrmCalendarConnection", list: true },
    crmCalendarConnectionsEnded: { model: "CrmCalendarConnection", list: true },
    crmCalendarOAuthStates: { model: "CrmCalendarOAuthState", list: true },
    // DP-404: the user's notifications and their category switches.
    notifications: { model: "Notification", list: true },
    notificationPreferences: { model: "NotificationPreference", list: true },
    notificationQuietPeriods: { model: "NotificationQuietPeriod", list: true },
    // DP-039/DP-040: the customer's memberships; memberships decided and document access given
    // or withdrawn by this staff user.
    customerMemberships: { model: "CustomerMembership", list: true },
    customerMembershipsDecided: { model: "CustomerMembership", list: true },
    memberDocumentGrants: { model: "MemberDocumentAccess", list: true },
    memberDocumentRevocations: { model: "MemberDocumentAccess", list: true },
  },
  SystemOwner: {
    user: { model: "User", list: false },
    designation: { model: "SystemOwnerDesignation", list: false },
  },
  SystemOwnerDesignation: {
    user: { model: "User", list: false },
    owner: { model: "SystemOwner", list: false },
  },
  Site: {
    customerMemberships: { model: "CustomerMembership", list: true },
    memberDocumentAccess: { model: "MemberDocumentAccess", list: true },
    memberNoticeAcknowledgements: { model: "MemberNoticeAcknowledgement", list: true },
    memberships: { model: "Membership", list: true },
    roleAssignments: { model: "RoleAssignment", list: true },
    moduleConfigurations: { model: "ModuleConfiguration", list: true },
    auditEvents: { model: "AuditEvent", list: true },
    sessions: { model: "Session", list: true },
    credentialTokens: { model: "UserCredentialToken", list: true },
    productCategories: { model: "ProductCategory", list: true },
    productListings: { model: "ProductSiteListing", list: true },
    productListingTexts: { model: "ProductListingText", list: true },
    productCategoryTexts: { model: "ProductCategoryText", list: true },
    productPublications: { model: "ProductPublication", list: true },
    productReviewEvents: { model: "ProductReviewEvent", list: true },
    productDocumentSites: { model: "ProductDocumentSite", list: true },
    crossReferenceSites: { model: "ProductCrossReferenceSite", list: true },
    leads: { model: "Lead", list: true },
    leadDocumentRequests: { model: "LeadDocumentRequest", list: true },
    leadContactMessages: { model: "LeadContactMessage", list: true },
    leadNotifications: { model: "LeadNotification", list: true },
    leadNotificationSetting: { model: "LeadNotificationSetting", list: false },
    // DP-288 (ADR-030 D6): a site's AI budgets and operations.
    aiBudgets: { model: "AiBudget", list: true },
    aiOperations: { model: "AiOperation", list: true },
    documentGrants: { model: "DocumentDownloadGrant", list: true },
    leadDocumentDownloads: { model: "LeadDocumentDownload", list: true },
    leadActivities: { model: "LeadActivity", list: true },
    customerDataAccessRequests: { model: "CustomerDataAccessRequest", list: true },
    cmsPages: { model: "CmsPage", list: true },
    cmsPageRevisions: { model: "CmsPageRevision", list: true },
    cmsPagePublications: { model: "CmsPagePublication", list: true },
    cmsPageUnpublishEvents: { model: "CmsPageUnpublishEvent", list: true },
    cmsMedia: { model: "CmsMedia", list: true },
    cmsMediaUsage: { model: "CmsMediaUsage", list: true },
    productContentProposals: { model: "ProductContentProposal", list: true },
    productContentProposalEvents: { model: "ProductContentProposalEvent", list: true },
    redirects: { model: "SiteRedirect", list: true },
    pathLock: { model: "SitePathLock", list: false },
    locales: { model: "SiteLocale", list: true },
    consentRecords: { model: "ConsentRecord", list: true },
    crmCompanies: { model: "CrmCompany", list: true },
    crmPeople: { model: "CrmPerson", list: true },
    crmPersonLeads: { model: "CrmPersonLead", list: true },
    crmActivities: { model: "CrmActivity", list: true },
    crmMailboxes: { model: "CrmMailbox", list: true },
    crmEmailMessages: { model: "CrmEmailMessage", list: true },
    crmEmailMailboxMessages: { model: "CrmEmailMailboxMessage", list: true },
    crmEmailLinks: { model: "CrmEmailLink", list: true },
    crmEmailOutbound: { model: "CrmEmailOutbound", list: true },
    crmMeetings: { model: "CrmMeeting", list: true },
    crmMeetingPeople: { model: "CrmMeetingPerson", list: true },
    crmTasks: { model: "CrmTask", list: true },
    crmNotifications: { model: "CrmNotification", list: true },
    // DP-404: notifications about this site's records.
    notifications: { model: "Notification", list: true },
    crmCalendarConnections: { model: "CrmCalendarConnection", list: true },
    crmCalendarEventLinks: { model: "CrmCalendarEventLink", list: true },
    legalTexts: { model: "LegalTextVersion", list: true },
  },
  Membership: {
    user: { model: "User", list: false },
    site: { model: "Site", list: false },
  },
  FeatureModule: {
    permissions: { model: "Permission", list: true },
    configurations: { model: "ModuleConfiguration", list: true },
    platformState: { model: "PlatformModuleState", list: false },
  },
  ModuleConfiguration: {
    module: { model: "FeatureModule", list: false },
    site: { model: "Site", list: false },
    updatedBy: { model: "User", list: false },
  },
  // DP-287 (ADR-030 D1): platform-wide module switches; no site.
  PlatformModuleState: {
    module: { model: "FeatureModule", list: false },
    updatedBy: { model: "User", list: false },
  },
  // DP-288 (ADR-030 D3–D7): the AI data model. Only budgets and operations carry a site.
  AiSettings: {},
  AiReconciliation: {},
  // EMAIL-SETUP E1 (ADR-032 D20): the platform's OAuth clients of the e-mail integration; no site
  // (and no table privilege for dp_app: SECURITY DEFINER functions only).
  EmailProviderSetting: {},
  // DP-391: the platform's send policy and allowed recipients (no relation, no site).
  EmailSendPolicy: {},
  EmailSendAllowEntry: {},
  AiProviderSetting: {
    defaultModel: { model: "AiModel", list: false },
  },
  AiProviderCredential: {
    replacedBy: { model: "AiProviderCredential", list: false },
    replaces: { model: "AiProviderCredential", list: true },
  },
  AiModel: {
    prices: { model: "AiModelPrice", list: true },
    tasks: { model: "AiTaskSetting", list: true },
    operations: { model: "AiOperation", list: true },
    providerDefault: { model: "AiProviderSetting", list: true },
  },
  AiModelPrice: {
    model: { model: "AiModel", list: false },
    operations: { model: "AiOperation", list: true },
  },
  AiTaskSetting: {
    model: { model: "AiModel", list: false },
  },
  AiBudget: {
    site: { model: "Site", list: false },
    usage: { model: "AiBudgetUsage", list: true },
    entries: { model: "AiLedgerEntry", list: true },
  },
  AiBudgetUsage: {
    budget: { model: "AiBudget", list: false },
  },
  AiOperation: {
    site: { model: "Site", list: false },
    model: { model: "AiModel", list: false },
    price: { model: "AiModelPrice", list: false },
    // DP-307: the provider-terms record a personal-data operation was reserved under.
    dataTerms: { model: "AiProviderDataTerms", list: false },
    entries: { model: "AiLedgerEntry", list: true },
    transients: { model: "AiTransient", list: true },
  },
  AiTransient: {
    operation: { model: "AiOperation", list: false },
  },
  AiLedgerEntry: {
    operation: { model: "AiOperation", list: false },
    budget: { model: "AiBudget", list: false },
  },
  Permission: {
    module: { model: "FeatureModule", list: false },
    roles: { model: "RolePermission", list: true },
  },
  Role: {
    permissions: { model: "RolePermission", list: true },
    assignments: { model: "RoleAssignment", list: true },
    customerDataAccessRequests: { model: "CustomerDataAccessRequest", list: true },
  },
  RolePermission: {
    role: { model: "Role", list: false },
    permission: { model: "Permission", list: false },
  },
  RoleAssignment: {
    user: { model: "User", list: false },
    role: { model: "Role", list: false },
    site: { model: "Site", list: false },
    grantedBy: { model: "User", list: false },
    revokedBy: { model: "User", list: false },
    extensionRequests: { model: "CustomerDataAccessRequest", list: true },
  },
  AuditEvent: {
    actor: { model: "User", list: false },
    site: { model: "Site", list: false },
  },
  UserCredentialToken: {
    user: { model: "User", list: false },
    site: { model: "Site", list: false },
    createdBy: { model: "User", list: false },
  },
  MfaFactor: {
    user: { model: "User", list: false },
  },
  MfaRecoveryCode: {
    user: { model: "User", list: false },
  },
  Session: {
    user: { model: "User", list: false },
    site: { model: "Site", list: false },
    rotatedFrom: { model: "Session", list: false },
    rotatedTo: { model: "Session", list: true },
  },
  AuthThrottle: {},
  // DP-042: public rate-limit counters (keys are HMACs; no site, no relation).
  PublicRateLimit: {},
  Product: {
    listings: { model: "ProductSiteListing", list: true },
    specValues: { model: "ProductSpecValue", list: true },
    images: { model: "ProductImage", list: true },
    submittedBy: { model: "User", list: false },
    approvedBy: { model: "User", list: false },
    reviewEvents: { model: "ProductReviewEvent", list: true },
    publications: { model: "ProductPublication", list: true },
    documents: { model: "ProductDocument", list: true },
    crossReferences: { model: "ProductCrossReference", list: true },
    leadDocumentRequests: { model: "LeadDocumentRequest", list: true },
    contentProposals: { model: "ProductContentProposal", list: true },
  },
  // PM-2: platform-wide master data (no site).
  SpecDefinition: {
    values: { model: "ProductSpecValue", list: true },
    texts: { model: "SpecDefinitionText", list: true },
  },
  SpecDefinitionText: {
    definition: { model: "SpecDefinition", list: false },
  },
  ProductSpecValue: {
    product: { model: "Product", list: false },
    definition: { model: "SpecDefinition", list: false },
  },
  ProductImage: {
    product: { model: "Product", list: false },
    texts: { model: "ProductImageText", list: true },
  },
  ProductImageText: {
    image: { model: "ProductImage", list: false },
  },
  ProductCategory: {
    site: { model: "Site", list: false },
    parent: { model: "ProductCategory", list: false },
    children: { model: "ProductCategory", list: true },
    listings: { model: "ProductSiteListing", list: true },
    texts: { model: "ProductCategoryText", list: true },
  },
  ProductCategoryText: {
    category: { model: "ProductCategory", list: false },
    site: { model: "Site", list: false },
    siteLocale: { model: "SiteLocale", list: false },
  },
  ProductSiteListing: {
    product: { model: "Product", list: false },
    site: { model: "Site", list: false },
    category: { model: "ProductCategory", list: false },
    texts: { model: "ProductListingText", list: true },
    publications: { model: "ProductPublication", list: true },
  },
  ProductListingText: {
    listing: { model: "ProductSiteListing", list: false },
    site: { model: "Site", list: false },
    siteLocale: { model: "SiteLocale", list: false },
  },
  // PM-3: review history and per-site publications.
  ProductReviewEvent: {
    product: { model: "Product", list: false },
    site: { model: "Site", list: false },
    actor: { model: "User", list: false },
  },
  ProductPublication: {
    product: { model: "Product", list: false },
    site: { model: "Site", list: false },
    listing: { model: "ProductSiteListing", list: false },
    publishedBy: { model: "User", list: false },
    unpublishedBy: { model: "User", list: false },
  },
  // PM-5: technical documents of a master and the per-site switch.
  ProductDocument: {
    product: { model: "Product", list: false },
    revisions: { model: "ProductDocumentRevision", list: true },
    sites: { model: "ProductDocumentSite", list: true },
    leadRequests: { model: "LeadDocumentRequest", list: true },
    memberAccess: { model: "MemberDocumentAccess", list: true },
  },
  ProductDocumentRevision: {
    document: { model: "ProductDocument", list: false },
    uploadedBy: { model: "User", list: false },
    // DP-086: site rows pinned to the revision.
    sites: { model: "ProductDocumentSite", list: true },
    crossReferences: { model: "ProductCrossReference", list: true },
    leadRequests: { model: "LeadDocumentRequest", list: true },
  },
  ProductDocumentSite: {
    document: { model: "ProductDocument", list: false },
    site: { model: "Site", list: false },
    revision: { model: "ProductDocumentRevision", list: false },
  },
  // PM-6: global brands, their products and cross-references.
  GlobalBrand: {
    products: { model: "GlobalProduct", list: true },
  },
  GlobalProduct: {
    brand: { model: "GlobalBrand", list: false },
    crossReferences: { model: "ProductCrossReference", list: true },
  },
  ProductCrossReference: {
    product: { model: "Product", list: false },
    globalProduct: { model: "GlobalProduct", list: false },
    sourceRevision: { model: "ProductDocumentRevision", list: false },
    requestedBy: { model: "User", list: false },
    verifiedBy: { model: "User", list: false },
    events: { model: "ProductCrossReferenceEvent", list: true },
    sites: { model: "ProductCrossReferenceSite", list: true },
  },
  ProductCrossReferenceEvent: {
    crossReference: { model: "ProductCrossReference", list: false },
    actor: { model: "User", list: false },
  },
  ProductCrossReferenceSite: {
    crossReference: { model: "ProductCrossReference", list: false },
    site: { model: "Site", list: false },
  },
  // DP-042/DP-043: leads and lead-gated downloads.
  Lead: {
    site: { model: "Site", list: false },
    requests: { model: "LeadDocumentRequest", list: true },
    contactMessages: { model: "LeadContactMessage", list: true },
    assignedTo: { model: "User", list: false },
    activities: { model: "LeadActivity", list: true },
    notifications: { model: "LeadNotification", list: true },
    consents: { model: "ConsentRecord", list: true },
    // CRM-2: the lead's person link and the CRM history rows about it.
    crmPerson: { model: "CrmPersonLead", list: false },
    crmActivities: { model: "CrmActivity", list: true },
  },
  // DP-298 (ADR-031): consent records (site-bound); legal texts and provider terms (no site).
  ConsentRecord: {
    lead: { model: "Lead", list: false },
    site: { model: "Site", list: false },
    actor: { model: "User", list: false },
  },
  LegalTextVersion: {
    translates: { model: "LegalTextVersion", list: false },
    translations: { model: "LegalTextVersion", list: true },
    createdBy: { model: "User", list: false },
    publishedBy: { model: "User", list: false },
    reviewApprovedBy: { model: "User", list: false },
    reviewRequestedBy: { model: "User", list: false },
    site: { model: "Site", list: false },
    reviewEvents: { model: "LegalTextReviewEvent", list: true },
    restoredBy: { model: "LegalTextReviewEvent", list: true },
  },
  LegalTextReviewEvent: {
    version: { model: "LegalTextVersion", list: false },
    restoredFrom: { model: "LegalTextVersion", list: false },
    actor: { model: "User", list: false },
  },
  SiteUiText: {
    siteLocale: { model: "SiteLocale", list: false },
    updatedBy: { model: "User", list: false },
  },
  AiProviderDataTerms: {
    recordedBy: { model: "User", list: false },
    revokedBy: { model: "User", list: false },
    operations: { model: "AiOperation", list: true },
  },
  LeadActivity: {
    site: { model: "Site", list: false },
    lead: { model: "Lead", list: false },
    actor: { model: "User", list: false },
    fromAssignee: { model: "User", list: false },
    toAssignee: { model: "User", list: false },
  },
  LeadDocumentRequest: {
    lead: { model: "Lead", list: false },
    site: { model: "Site", list: false },
    product: { model: "Product", list: false },
    document: { model: "ProductDocument", list: false },
    revision: { model: "ProductDocumentRevision", list: false },
    grant: { model: "DocumentDownloadGrant", list: false },
    downloads: { model: "LeadDocumentDownload", list: true },
    siteLocale: { model: "SiteLocale", list: false },
    notification: { model: "LeadNotification", list: false },
    membership: { model: "CustomerMembership", list: false },
  },
  LeadContactMessage: {
    lead: { model: "Lead", list: false },
    site: { model: "Site", list: false },
    notification: { model: "LeadNotification", list: false },
    siteLocale: { model: "SiteLocale", list: false },
  },
  LeadNotification: {
    site: { model: "Site", list: false },
    lead: { model: "Lead", list: false },
    contactMessage: { model: "LeadContactMessage", list: false },
    documentRequest: { model: "LeadDocumentRequest", list: false },
  },
  LeadNotificationSetting: {
    site: { model: "Site", list: false },
    updatedBy: { model: "User", list: false },
  },
  DocumentDownloadGrant: {
    request: { model: "LeadDocumentRequest", list: false },
    site: { model: "Site", list: false },
    downloads: { model: "LeadDocumentDownload", list: true },
  },
  LeadDocumentDownload: {
    request: { model: "LeadDocumentRequest", list: false },
    grant: { model: "DocumentDownloadGrant", list: false },
    site: { model: "Site", list: false },
  },
  CustomerDataAccessRequest: {
    user: { model: "User", list: false },
    role: { model: "Role", list: false },
    site: { model: "Site", list: false },
    extends: { model: "RoleAssignment", list: false },
    requestedBy: { model: "User", list: false },
    decidedBy: { model: "User", list: false },
  },
  CmsPage: {
    site: { model: "Site", list: false },
    createdBy: { model: "User", list: false },
    updatedBy: { model: "User", list: false },
    revisions: { model: "CmsPageRevision", list: true },
    publication: { model: "CmsPagePublication", list: false },
    unpublishEvents: { model: "CmsPageUnpublishEvent", list: true },
    // ML-2 (ADR-028 D6): language, translation group and the source revision of a translation.
    siteLocale: { model: "SiteLocale", list: false },
    translationGroup: { model: "CmsPage", list: false },
    translations: { model: "CmsPage", list: true },
    translationSource: { model: "CmsPageRevision", list: false },
    mediaUsage: { model: "CmsMediaUsage", list: true },
  },
  CmsPageRevision: {
    page: { model: "CmsPage", list: false },
    site: { model: "Site", list: false },
    createdBy: { model: "User", list: false },
    publications: { model: "CmsPagePublication", list: true },
    translationsFrom: { model: "CmsPage", list: true },
    mediaUsage: { model: "CmsMediaUsage", list: true },
  },
  CmsPagePublication: {
    page: { model: "CmsPage", list: false },
    revision: { model: "CmsPageRevision", list: false },
    site: { model: "Site", list: false },
    publishedBy: { model: "User", list: false },
    unpublishedBy: { model: "User", list: false },
  },
  CmsPageUnpublishEvent: {
    page: { model: "CmsPage", list: false },
    site: { model: "Site", list: false },
    unpublishedBy: { model: "User", list: false },
  },
  // DP-016 (ADR-036).
  CmsMedia: {
    site: { model: "Site", list: false },
    createdBy: { model: "User", list: false },
    updatedBy: { model: "User", list: false },
    usage: { model: "CmsMediaUsage", list: true },
  },
  CmsMediaUsage: {
    media: { model: "CmsMedia", list: false },
    site: { model: "Site", list: false },
    page: { model: "CmsPage", list: false },
    revision: { model: "CmsPageRevision", list: false },
  },
  ProductContentProposal: {
    product: { model: "Product", list: false },
    site: { model: "Site", list: false },
    createdBy: { model: "User", list: false },
    decidedBy: { model: "User", list: false },
    events: { model: "ProductContentProposalEvent", list: true },
  },
  ProductContentProposalEvent: {
    proposal: { model: "ProductContentProposal", list: false },
    site: { model: "Site", list: false },
    actor: { model: "User", list: false },
  },
  SiteRedirect: {
    site: { model: "Site", list: false },
    createdBy: { model: "User", list: false },
    updatedBy: { model: "User", list: false },
  },
  SitePathLock: {
    site: { model: "Site", list: false },
  },
  SiteLocale: {
    site: { model: "Site", list: false },
    cmsPages: { model: "CmsPage", list: true },
    productListingTexts: { model: "ProductListingText", list: true },
    productCategoryTexts: { model: "ProductCategoryText", list: true },
    leadDocumentRequests: { model: "LeadDocumentRequest", list: true },
    leadContactMessages: { model: "LeadContactMessage", list: true },
    memberNoticeAcknowledgements: { model: "MemberNoticeAcknowledgement", list: true },
    translationReviewMarks: { model: "TranslationReviewMark", list: true },
    uiTexts: { model: "SiteUiText", list: true },
  },
  TranslationReviewMark: {
    siteLocale: { model: "SiteLocale", list: false },
    importedBy: { model: "User", list: false },
    reviewedBy: { model: "User", list: false },
  },
  CrmCompany: {
    site: { model: "Site", list: false },
    owner: { model: "User", list: false },
    createdBy: { model: "User", list: false },
    updatedBy: { model: "User", list: false },
    people: { model: "CrmPerson", list: true },
    activities: { model: "CrmActivity", list: true },
    activitiesFrom: { model: "CrmActivity", list: true },
    activitiesTo: { model: "CrmActivity", list: true },
    emailLinks: { model: "CrmEmailLink", list: true },
    emailOutbound: { model: "CrmEmailOutbound", list: true },
    meetings: { model: "CrmMeeting", list: true },
    tasks: { model: "CrmTask", list: true },
  },
  CrmPerson: {
    site: { model: "Site", list: false },
    company: { model: "CrmCompany", list: false },
    createdBy: { model: "User", list: false },
    updatedBy: { model: "User", list: false },
    owner: { model: "User", list: false },
    leads: { model: "CrmPersonLead", list: true },
    activities: { model: "CrmActivity", list: true },
    activitiesFrom: { model: "CrmActivity", list: true },
    activitiesTo: { model: "CrmActivity", list: true },
    emailLinks: { model: "CrmEmailLink", list: true },
    emailOutbound: { model: "CrmEmailOutbound", list: true },
    meetings: { model: "CrmMeetingPerson", list: true },
    tasks: { model: "CrmTask", list: true },
  },
  CrmPersonLead: {
    site: { model: "Site", list: false },
    lead: { model: "Lead", list: false },
    person: { model: "CrmPerson", list: false },
    linkedBy: { model: "User", list: false },
  },
  CrmActivity: {
    site: { model: "Site", list: false },
    company: { model: "CrmCompany", list: false },
    person: { model: "CrmPerson", list: false },
    lead: { model: "Lead", list: false },
    actor: { model: "User", list: false },
    fromCompany: { model: "CrmCompany", list: false },
    toCompany: { model: "CrmCompany", list: false },
    fromPerson: { model: "CrmPerson", list: false },
    toPerson: { model: "CrmPerson", list: false },
    fromOwner: { model: "User", list: false },
    toOwner: { model: "User", list: false },
    emailDuplicates: { model: "CrmEmailMessage", list: true },
    meeting: { model: "CrmMeeting", list: false },
  },
  // CRM-6 (ADR-032 D15).
  CrmMailbox: {
    site: { model: "Site", list: false },
    owner: { model: "User", list: false },
    disconnectedBy: { model: "User", list: false },
    messages: { model: "CrmEmailMailboxMessage", list: true },
    outbound: { model: "CrmEmailOutbound", list: true },
  },
  CrmMailboxOAuthState: {
    user: { model: "User", list: false },
  },
  CrmEmailMessage: {
    site: { model: "Site", list: false },
    duplicateOf: { model: "CrmActivity", list: false },
    mailboxes: { model: "CrmEmailMailboxMessage", list: true },
    links: { model: "CrmEmailLink", list: true },
    sentFrom: { model: "CrmEmailOutbound", list: true },
    repliedBy: { model: "CrmEmailOutbound", list: true },
  },
  CrmEmailMailboxMessage: {
    site: { model: "Site", list: false },
    mailbox: { model: "CrmMailbox", list: false },
    message: { model: "CrmEmailMessage", list: false },
  },
  CrmEmailLink: {
    site: { model: "Site", list: false },
    message: { model: "CrmEmailMessage", list: false },
    person: { model: "CrmPerson", list: false },
    company: { model: "CrmCompany", list: false },
    actor: { model: "User", list: false },
  },
  // CRM R3 (DP-353, ADR-032 D18).
  CrmEmailOutbound: {
    site: { model: "Site", list: false },
    owner: { model: "User", list: false },
    mailbox: { model: "CrmMailbox", list: false },
    message: { model: "CrmEmailMessage", list: false },
    replyTo: { model: "CrmEmailMessage", list: false },
    person: { model: "CrmPerson", list: false },
    company: { model: "CrmCompany", list: false },
  },
  // CRM R1 (DP-351, ADR-032 D16).
  CrmMeeting: {
    site: { model: "Site", list: false },
    company: { model: "CrmCompany", list: false },
    owner: { model: "User", list: false },
    createdBy: { model: "User", list: false },
    updatedBy: { model: "User", list: false },
    activity: { model: "CrmActivity", list: false },
    people: { model: "CrmMeetingPerson", list: true },
    calendarLinks: { model: "CrmCalendarEventLink", list: true },
    notifications: { model: "CrmNotification", list: true },
  },
  CrmMeetingPerson: {
    site: { model: "Site", list: false },
    meeting: { model: "CrmMeeting", list: false },
    person: { model: "CrmPerson", list: false },
  },
  // CRM R2 (DP-352, ADR-032 D17).
  CrmCalendarConnection: {
    site: { model: "Site", list: false },
    owner: { model: "User", list: false },
    disconnectedBy: { model: "User", list: false },
    links: { model: "CrmCalendarEventLink", list: true },
  },
  CrmCalendarOAuthState: {
    user: { model: "User", list: false },
  },
  CrmCalendarEventLink: {
    site: { model: "Site", list: false },
    meeting: { model: "CrmMeeting", list: false },
    connection: { model: "CrmCalendarConnection", list: false },
  },
  // CRM R4 (DP-354, ADR-032 D19).
  CrmTask: {
    site: { model: "Site", list: false },
    company: { model: "CrmCompany", list: false },
    person: { model: "CrmPerson", list: false },
    owner: { model: "User", list: false },
    createdBy: { model: "User", list: false },
    updatedBy: { model: "User", list: false },
    notifications: { model: "CrmNotification", list: true },
  },
  CrmNotification: {
    site: { model: "Site", list: false },
    user: { model: "User", list: false },
    meeting: { model: "CrmMeeting", list: false },
    task: { model: "CrmTask", list: false },
  },
  // DP-404 (ADR-034).
  Notification: {
    user: { model: "User", list: false },
    site: { model: "Site", list: false },
  },
  NotificationPreference: {
    user: { model: "User", list: false },
  },
  // DP-415 (ADR-034 D7): the switches' quiet periods (no API access; written by a trigger).
  NotificationQuietPeriod: {
    user: { model: "User", list: false },
  },
  // DP-039/DP-040 (ADR-037).
  CustomerMembership: {
    user: { model: "User", list: false },
    site: { model: "Site", list: false },
    decidedBy: { model: "User", list: false },
    documentAccess: { model: "MemberDocumentAccess", list: true },
    noticeAcknowledgements: { model: "MemberNoticeAcknowledgement", list: true },
    documentRequests: { model: "LeadDocumentRequest", list: true },
  },
  MemberNoticeAcknowledgement: {
    membership: { model: "CustomerMembership", list: false },
    site: { model: "Site", list: false },
    siteLocale: { model: "SiteLocale", list: false },
  },
  MemberDocumentAccess: {
    site: { model: "Site", list: false },
    membership: { model: "CustomerMembership", list: false },
    document: { model: "ProductDocument", list: false },
    grantedBy: { model: "User", list: false },
    revokedBy: { model: "User", list: false },
  },
};

/** Json columns: their content is data, never relation arguments. */
const JSON_FIELDS: Readonly<Record<string, readonly string[]>> = {
  AuditEvent: ["metadata"],
  // CRM-6: attachment names, types and sizes.
  CrmEmailMessage: ["attachments"],
  ProductImage: ["variants"],
  ProductPublication: ["snapshot"],
  CmsPage: ["content"],
  CmsPageRevision: ["content"],
  ProductContentProposal: ["reviewData"],
  // DP-404: a notification's non-personal details.
  Notification: ["data"],
};

export const RAW_METHODS = [
  "$queryRaw",
  "$queryRawUnsafe",
  "$executeRaw",
  "$executeRawUnsafe",
  "$runCommandRaw",
  "$queryRawTyped",
] as const;

export class SiteScopeViolationError extends Error {
  override name = "SiteScopeViolationError";
}

const WHERE_OPERATIONS = new Set([
  "findUnique",
  "findUniqueOrThrow",
  "findFirst",
  "findFirstOrThrow",
  "findMany",
  "count",
  "aggregate",
  "groupBy",
  "update",
  "updateMany",
  "updateManyAndReturn",
  "delete",
  "deleteMany",
]);
const CREATE_OPERATIONS = new Set(["create", "createMany", "createManyAndReturn"]);

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj =>
  typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Date);
const siteBound = (model: string) => model in SITE_BOUND_MODELS;
const refuse = (msg: string): never => {
  throw new SiteScopeViolationError(msg);
};

export function siteFilter(model: string, scope: SiteScope): Obj {
  const inSites = { siteId: { in: [...scope.siteIds] } };
  const filter =
    SITE_BOUND_MODELS[model]?.nullable && scope.includePlatform
      ? { OR: [inSites, { siteId: null }] }
      : inSites;
  // DP-108 (ADR-018): the PROTECTED audit stream never reaches request code through the scoped
  // client; only the owner console (IAM infrastructure) reads it.
  return model === "AuditEvent" ? { AND: [filter, { stream: "STANDARD" }] } : filter;
}

export function siteAllowed(model: string, scope: SiteScope, siteId: unknown): boolean {
  if (siteId === null) return Boolean(SITE_BOUND_MODELS[model]?.nullable && scope.includePlatform);
  return typeof siteId === "string" && scope.siteIds.includes(siteId);
}

function andWhere(where: unknown, filter: Obj): Obj {
  const base = isObj(where) ? where : {};
  const and = base["AND"];
  const existing = and === undefined ? [] : Array.isArray(and) ? and : [and];
  return { ...base, AND: [...existing, filter] };
}

/** Rewrites a `where` of `model` so relation filters into site-bound models stay in scope. */
export function scopeWhere(model: string, where: unknown, scope: SiteScope): unknown {
  if (!isObj(where)) return where;
  const out: Obj = {};
  for (const [key, value] of Object.entries(where)) {
    if (key === "AND" || key === "OR" || key === "NOT") {
      out[key] = Array.isArray(value)
        ? value.map((w) => scopeWhere(model, w, scope))
        : scopeWhere(model, value, scope);
      continue;
    }
    const rel = RELATIONS[model]?.[key];
    if (!rel || !isObj(value)) {
      out[key] = value;
      continue;
    }
    if (!rel.list) {
      if (siteBound(rel.model)) refuse(`${model}.${key}: to-one filter into a site-bound model`);
      const one: Obj = {};
      for (const [op, f] of Object.entries(value)) {
        one[op] = op === "is" || op === "isNot" ? scopeWhere(rel.model, f, scope) : f;
      }
      // A direct filter (`{ user: { email: … } }`) has no is/isNot wrapper.
      out[key] = "is" in value || "isNot" in value ? one : scopeWhere(rel.model, value, scope);
      continue;
    }
    const filter = siteBound(rel.model) ? siteFilter(rel.model, scope) : null;
    const list: Obj = {};
    for (const [op, f] of Object.entries(value)) {
      const inner = scopeWhere(rel.model, f, scope);
      if (!filter) list[op] = inner;
      else if (op === "some" || op === "none") list[op] = andWhere(inner, filter);
      else if (op === "every") list[op] = { OR: [{ NOT: filter }, inner ?? {}] };
      else refuse(`${model}.${key}: unsupported list filter ${op}`);
    }
    out[key] = list;
  }
  return out;
}

/** Rewrites `include`/`select` (and nested ones) of `model`. */
function scopeProjection(model: string, projection: unknown, scope: SiteScope): unknown {
  if (!isObj(projection)) return projection;
  const out: Obj = {};
  for (const [key, value] of Object.entries(projection)) {
    if (key === "_count") {
      out[key] = scopeCount(model, value, scope);
      continue;
    }
    const rel = RELATIONS[model]?.[key];
    if (!rel || value === false || value === undefined) {
      out[key] = value;
      continue;
    }
    const args: Obj = isObj(value) ? { ...value } : {};
    if (siteBound(rel.model)) {
      if (!rel.list) refuse(`${model}.${key}: to-one relation into a site-bound model`);
      args["where"] = andWhere(
        scopeWhere(rel.model, args["where"], scope),
        siteFilter(rel.model, scope),
      );
    } else if ("where" in args) {
      args["where"] = scopeWhere(rel.model, args["where"], scope);
    }
    out[key] = scopeNested(rel.model, args, scope);
  }
  return out;
}

function scopeCount(model: string, value: unknown, scope: SiteScope): unknown {
  const relations = Object.entries(RELATIONS[model] ?? {});
  if (value === true) {
    if (relations.some(([, r]) => r.list && siteBound(r.model))) {
      refuse(`${model}._count: count site-bound relations explicitly with _count.select`);
    }
    return value;
  }
  if (!isObj(value) || !isObj(value["select"])) return value;
  const select: Obj = {};
  for (const [key, v] of Object.entries(value["select"])) {
    const rel = RELATIONS[model]?.[key];
    if (!rel || v === false) {
      select[key] = v;
      continue;
    }
    const args: Obj = isObj(v) ? { ...v } : {};
    args["where"] = siteBound(rel.model)
      ? andWhere(scopeWhere(rel.model, args["where"], scope), siteFilter(rel.model, scope))
      : scopeWhere(rel.model, args["where"], scope);
    select[key] = args;
  }
  return { ...value, select };
}

function scopeOrderBy(model: string, orderBy: unknown): void {
  const items = Array.isArray(orderBy) ? orderBy : [orderBy];
  for (const item of items) {
    if (!isObj(item)) continue;
    for (const [key, value] of Object.entries(item)) {
      const rel = RELATIONS[model]?.[key];
      if (!rel) continue;
      if (rel.list && siteBound(rel.model))
        refuse(`${model}.${key}: ordering by a site-bound relation`);
      if (!rel.list) scopeOrderBy(rel.model, value);
    }
  }
}

/** Refuses nested writes that reach a site-bound model through a relation. */
export function assertNoSiteBoundNestedWrite(model: string, data: unknown): void {
  if (Array.isArray(data)) {
    for (const d of data) assertNoSiteBoundNestedWrite(model, d);
    return;
  }
  if (!isObj(data)) return;
  for (const [key, value] of Object.entries(data)) {
    if (JSON_FIELDS[model]?.includes(key)) continue;
    const rel = RELATIONS[model]?.[key];
    if (rel) {
      if (siteBound(rel.model)) refuse(`${model}.${key}: nested write into a site-bound model`);
      assertNoSiteBoundNestedWrite(rel.model, value);
    } else if (typeof value === "object" && value !== null) {
      // Wrapper keys of nested writes (create, update, data, upsert, …) keep the model.
      assertNoSiteBoundNestedWrite(model, value);
    }
  }
}

function assertWritableData(model: string, scope: SiteScope, data: unknown, create: boolean): void {
  const rows = Array.isArray(data) ? data : [data];
  for (const row of rows) {
    const record = isObj(row) ? row : {};
    if ("site" in record) refuse(`${model}: set siteId as a scalar, not through the site relation`);
    if (!create && !("siteId" in record)) continue; // update that does not move the row
    if (create && !("siteId" in record)) refuse(`${model}: create needs a scalar siteId`);
    if (!siteAllowed(model, scope, record["siteId"]))
      refuse(`${model}: siteId is outside the scope`);
  }
}

function scopeNested(model: string, args: Obj, scope: SiteScope): Obj {
  const out: Obj = { ...args };
  if ("include" in out) out["include"] = scopeProjection(model, out["include"], scope);
  if ("select" in out) out["select"] = scopeProjection(model, out["select"], scope);
  if ("orderBy" in out) scopeOrderBy(model, out["orderBy"]);
  return out;
}

/** The full rewrite of one operation's arguments. Exported for unit tests. */
export function scopeOperationArgs(
  model: string,
  operation: string,
  args: unknown,
  scope: SiteScope,
): Obj {
  const a = scopeNested(model, isObj(args) ? { ...args } : {}, scope);
  for (const key of ["data", "create", "update"]) {
    if (key in a) assertNoSiteBoundNestedWrite(model, a[key]);
  }
  if ("where" in a || WHERE_OPERATIONS.has(operation) || operation === "upsert") {
    a["where"] = scopeWhere(model, a["where"], scope);
  }
  if (!siteBound(model)) return a;
  const filter = siteFilter(model, scope);
  if (WHERE_OPERATIONS.has(operation)) {
    a["where"] = andWhere(a["where"], filter);
    if ("data" in a) assertWritableData(model, scope, a["data"], false);
    return a;
  }
  if (CREATE_OPERATIONS.has(operation)) {
    assertWritableData(model, scope, a["data"], true);
    return a;
  }
  if (operation === "upsert") {
    a["where"] = andWhere(a["where"], filter);
    assertWritableData(model, scope, a["create"], true);
    assertWritableData(model, scope, a["update"], false);
    return a;
  }
  return refuse(`${model}.${operation} is not supported on a site-scoped client`);
}

/** Proxies a client so raw queries are refused, also inside its interactive transactions. */
export function withoutRaw<T extends object>(client: T): T {
  return new Proxy(client, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && (RAW_METHODS as readonly string[]).includes(prop)) {
        return () => refuse(`${prop} is not available on a site-scoped client`);
      }
      const value: unknown = Reflect.get(target, prop, receiver);
      if (prop === "$transaction" && typeof value === "function") {
        return (arg: unknown, ...rest: unknown[]) =>
          typeof arg === "function"
            ? value.call(
                target,
                (tx: object) => (arg as (t: object) => unknown)(withoutRaw(tx)),
                ...rest,
              )
            : value.call(target, arg, ...rest);
      }
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** The site-scope query extension without the raw-query guard (lead-data.ts needs raw once). */
export function siteScopedExtension(prisma: PrismaClient, scope: SiteScope) {
  return prisma.$extends({
    name: "site-scope",
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          return query(scopeOperationArgs(model, operation, args, scope) as typeof args);
        },
      },
    },
  });
}

export function withSiteScope(prisma: PrismaClient, scope: SiteScope) {
  return withoutRaw(siteScopedExtension(prisma, scope));
}

export type SiteScopedClient = ReturnType<typeof withSiteScope>;
