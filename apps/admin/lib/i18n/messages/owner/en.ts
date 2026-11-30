/**
 * ML-12e (DP-243): English messages of the Owner area. Moved verbatim from the components, so the
 * English console renders exactly as before ML-12e (test/owner-en.test.tsx).
 */
export const owner = {
  // Owner console (app/(console)/owner/page.tsx).
  console: {
    title: "Owner console",
    description:
      "System administration by the system owner. Switch optional modules per site and review the protected audit trail. Only you see this page; it cannot be handed on.",
    auditLink: "Protected audit trail",
    loadError: "The owner console could not be loaded",
    loadErrorText: "Try again in a moment.",
    ownerPanel: "System owner",
    account: "Account",
    designated: "Designated",
    transfer: "Transfer",
    notTransferable: "Not transferable",
    modulesPanel: "Optional modules",
    modulesDescription:
      "A module that is off keeps its data; its functions stay closed for everyone, you included, until it is switched on again. Every change needs a reason.",
    moduleColumn: "Module",
    lastReason: "Last reason: {reason}",
    core: "Always on (core): {modules}.",
    platformPanel: "Platform modules",
    platformDescription:
      'Switched once for the whole platform, by you alone; nobody else can change them or be given the right. A module that is off is hidden from every menu and its API answers "not found"; its keys, settings and history are kept.',
    platformState: "Platform-wide",
    chainPanel: "Protected audit chain",
    chainDescription:
      "Your actions and every action aimed at your account are chained with SHA-256 and never shown on staff screens.",
  },
  // Module names and descriptions by module key; English = the API's catalogue (apps/api/src/iam/catalog.ts).
  modules: {
    rbac: { name: "Roles and access", description: "RBAC, site scope, users and role assignments" },
    audit: { name: "Audit trail", description: "Append-only audit events" },
    mfa: {
      name: "Multi-factor authentication",
      description: "MFA enrolment, step-up and recovery",
    },
    platform: {
      name: "Platform administration",
      description: "Sites and the module catalogue of system administration",
    },
    cms: { name: "Content management", description: "Pages, sections, media and publishing" },
    catalog: { name: "Product catalogue", description: "Products, technical data and documents" },
    leads: { name: "Leads", description: "Contact and document-request leads" },
    membership: {
      name: "Membership",
      description: "Member accounts and member-only technical data",
    },
    crm: {
      name: "CRM 360°",
      description: "Companies, contacts, account owners and contact history",
    },
    automation: {
      name: "Automation",
      description: "Rule-based follow-ups and notifications (optional)",
    },
    integrations: {
      name: "Integrations",
      description: "Outbound integrations and webhooks (optional)",
    },
    customer_portal: {
      name: "Customer portal",
      description: "Company-level document and request history (optional)",
    },
    ai: {
      name: "AI Center",
      description:
        "AI providers, models, budgets and usage (optional; switched platform-wide by the system owner)",
    },
    email_tracking: {
      name: "E-mail integration",
      description:
        "Gmail and Microsoft 365 mailboxes synchronised into the CRM (optional; switched platform-wide by the system owner)",
    },
    calendar_sync: {
      name: "Calendar integration",
      description:
        "CRM meetings written to connected Google and Microsoft Outlook calendars (optional; switched platform-wide by the system owner)",
    },
  },
  // Step-up prompt (components/owner/owner-actions.tsx).
  stepUp: {
    form: "Confirm with your authenticator",
    code: "Authenticator code",
    hint: "This change needs a fresh confirmation from your authenticator app.",
    confirm: "Confirm",
    cancel: "Cancel",
  },
  // Module switch.
  switch: {
    alwaysOn: "Always on",
    on: "On",
    off: "Off",
    switchOn: "Switch on",
    switchOff: "Switch off",
    switchOnLabel: "Switch on {module} on {site}",
    switchOffLabel: "Switch off {module} on {site}",
    form: "Change {module}",
    reason: "Reason",
    hintOff: "Switching off keeps all data; the module's functions stop for everyone.",
    hintOn: "Recorded in the protected audit trail.",
    platformOnLabel: "Switch on {module} for the whole platform",
    platformOffLabel: "Switch off {module} for the whole platform",
    hintPlatformOff:
      "Hides the module everywhere and stops new work at once; nothing is retried. Keys, settings and history are kept.",
    hintPlatformOn:
      "Makes the module visible to staff who may use it. Recorded in the protected audit trail.",
    cancel: "Cancel",
  },
  // Chain verification.
  chain: {
    state: "State",
    intact: "Intact",
    broken: "Broken at #{seq}",
    events: "Protected events",
    checked: "Checked",
    headHash: "Head hash (#{seq})",
    verify: "Verify now",
  },
  // Protected audit trail (app/(console)/owner/audit/page.tsx and its list).
  audit: {
    title: "Protected audit trail",
    description:
      "Never shown on staff screens and never deleted. Each event carries its place in the hash chain.",
    back: "Owner console",
    events: "Events",
    empty: "No protected events yet.",
    load: "Load protected events",
    older: "Older events",
    outcome: { SUCCESS: "success", DENIED: "denied", FAILURE: "failure" },
    actor: { USER: "user", SYSTEM: "system", BOOTSTRAP: "bootstrap" },
  },
  // Designation confirmation (app/(console)/owner/confirm/page.tsx).
  confirm: {
    title: "Confirm owner designation",
    description:
      "You were named as the system owner. After confirmation your account holds system administration rights, which cannot be transferred to anyone else.",
    panel: "Confirm with your password and authenticator",
    noLink: "This page needs the confirmation link from the operator. Open the full link again.",
    success: "You are now the system owner. The owner console is in the navigation.",
    form: "Confirm the owner designation",
    password: "Your current password",
    passwordHint:
      "Confirms that this account belongs to you. The designation cannot be undone or handed on.",
    submit: "Confirm designation",
  },
  // Browser calls (lib/owner-client.ts).
  api: {
    unreachable: "The admin API cannot be reached.",
    failed: "The request failed. Try again in a moment.",
  },
  // DP-391 (ADR-032 D24): System administration → E-mail sending (the send policy).
  emailSending: {
    title: "E-mail sending",
    description:
      "Who CRM e-mail may be sent to. Test mode sends only to the allowed recipients; live mode to any valid address. The same rule applies to Gmail, Microsoft 365 and IMAP / SMTP accounts.",
    loadError: "The send policy could not be loaded.",
    mode: "Send mode",
    modes: {
      TEST: "Test mode",
      LIVE: "Live sending",
    },
    modeText: {
      TEST: "Only the allowed addresses and domains below receive e-mail. Every other recipient is refused before anything is sent.",
      LIVE: "Staff send from their own connected accounts to any valid address. Account permissions, provider limits, the send history and the duplicate-send protection still apply.",
    },
    current: "Current mode",
    neverChanged: "Never changed (test mode by default).",
    lastChanged: "Last changed {date} · {who}",
    switchTo: { TEST: "Switch to test mode", LIVE: "Switch to live mode" },
    confirmLive:
      "Switch to live mode? From now on staff can send CRM e-mail to any valid address from their connected accounts.",
    confirmTest:
      "Switch to test mode? From now on only the allowed recipients below receive CRM e-mail.",
    reason: "Reason for the change",
    reasonHint: "Recorded in the protected audit trail (at least 3 characters).",
    reasonRequired: "Enter a reason (at least 3 characters).",
    modeSaved: "Saved. The new mode applies to the next send.",
    allowList: "Allowed recipients (test mode)",
    allowListText:
      "Addresses (name@example.com) or whole domains (@example.com). In live mode this list is not applied.",
    entry: "Address or @domain",
    entryPlaceholder: "name@example.com or @example.com",
    add: "Add",
    added: "Added.",
    remove: "Remove",
    removed: "Removed.",
    removeConfirm: "Remove {entry} from the allowed recipients?",
    source: { database: "Saved here", environment: "Environment (.env)" },
    environmentNote:
      "Entries from the deployment's environment (DP_EMAIL_SEND_ALLOWLIST) apply in test mode too and are changed only there.",
    emptyList: "The list is empty: in test mode no recipient receives e-mail.",
    invalidEntry: "Enter an address (name@example.com) or a domain (@example.com).",
    transport: "Synchronisation: {state}",
    rules: {
      stale_version: "The mode was changed meanwhile. Reload the page and try again.",
      entry_exists: "This entry is already on the list.",
      list_full: "The list is full (500 entries).",
      entry_not_saved: "This entry is not saved here.",
    },
    toIntegrations: "E-mail integrations",
  },
  // EMAIL-SETUP E1 (DP-368, ADR-032 D20): System administration → E-mail integrations.
  emailIntegrations: {
    title: "E-mail integrations",
    description:
      "The platform's Google and Microsoft OAuth applications that staff use to connect their own mailbox. Staff never see these settings; they only press “Connect with Gmail” or “Connect with Microsoft 365”.",
    loadError: "The e-mail integrations could not be loaded.",
    deployment: "This deployment",
    transport: "Synchronisation",
    transportState: {
      off: "Not set up (off)",
      fake: "Test mode (built-in test provider)",
      live: "Real providers",
    },
    keyring: "Encryption key",
    keyringReady: "Ready",
    keyringNotReady: "Missing",
    module: "E-mail module",
    moduleOn: "On",
    moduleOff: "Off",
    moduleLink: "Module switches",
    environmentNote:
      "Synchronisation, the encryption key and the redirect origin stay in the deployment's environment. A client saved here takes precedence over the environment's; removing it falls back to the environment. Who e-mail may be sent to: E-mail sending.",
    redirect: "Redirect URI",
    redirectText:
      "Register this address as an authorised redirect URI in both OAuth applications (Google Cloud Console and Microsoft Entra).",
    copy: "Copy",
    copied: "Copied.",
    copyFailed: "Could not copy; select the address and copy it by hand.",
    provider: {
      GMAIL: "Google (Gmail / Google Workspace)",
      MICROSOFT: "Microsoft (Microsoft 365 / Outlook)",
    },
    providerText: {
      GMAIL:
        "OAuth client of type “Web application” in Google Cloud Console with the Gmail API enabled.",
      MICROSOFT:
        "App registration in Microsoft Entra with a client secret and the Mail.Read and Mail.Send delegated permissions (Mail.ReadWrite too, for staff who turn on read sync).",
    },
    source: {
      database: "Saved here",
      environment: "From the environment",
      none: "Not set up",
    },
    usable: "Ready for connecting",
    notUsable: "Not usable",
    /** DP-387: which client is used, by where clients are defined. */
    sourceHint: {
      environment:
        "The environment's client is used. A client saved here would take precedence over it.",
      both: "The client saved here is used; if it is removed, the environment's client is used.",
      database: "The client saved here is used.",
    },
    problem: {
      secret_unreadable:
        "The saved client secret cannot be decrypted with the current encryption key. Save the secret again.",
      keyring_missing:
        "A client is saved, but this deployment has no usable encryption key, so it cannot be read.",
      environment_invalid: "The environment's client for this provider is incomplete or malformed.",
    },
    secretStored: "Saved secret",
    updated: "Last changed",
    clientId: "Client ID",
    clientSecret: "Client secret",
    secretKeep: "Leave empty to keep the saved secret. It is never shown again after saving.",
    secretNew: "Required for the first save. It is never shown again after saving.",
    tenant: "Tenant",
    tenantHint:
      "A tenant ID or domain; empty: “organizations” (work and school accounts of any tenant).",
    reason: "Reason for the change",
    reasonHint: "Recorded in the protected audit trail (at least 3 characters).",
    keyringMissing:
      "Secrets cannot be saved: the deployment has no usable encryption key (DP_EMAIL_ENC_KEYS).",
    required: "Enter the client ID, the secret (first save) and a reason.",
    reasonRequired: "Enter a reason before removing.",
    save: "Save",
    saved: "Saved. Connecting uses the new client from now on.",
    remove: "Remove saved client",
    removed: "Removed. The environment's client applies again, if there is one.",
    removeConfirmEnv:
      "Remove the client saved here? The deployment's environment client is used again.",
    removeConfirmNone:
      "Remove the client saved here? No other client is defined: staff can no longer connect with this provider, and connected mailboxes stop synchronising until a client is set up again.",
    diagnose: "Run diagnosis",
    diagnosisOk: "All checks passed.",
    diagnosisNotOk: "Some checks need attention.",
    outcome: { pass: "OK", warn: "Note", fail: "Problem", skipped: "Skipped" },
    check: {
      transport: "Synchronisation",
      keyring: "Encryption key",
      client: "OAuth client",
      redirect: "Redirect URI",
      provider: "Provider check",
    },
    code: {
      live: "Real providers are used.",
      fake: "Test mode: no real provider is contacted.",
      off: "Synchronisation is not set up in this deployment.",
      ready: "Usable.",
      missing: "Missing.",
      setup_problem: "The deployment's set-up has a problem (see above).",
      database: "The client saved here is used.",
      environment: "The environment's client is used.",
      not_configured: "No client is set up.",
      not_live: "Only checked with real providers.",
      secret_unreadable: "The saved secret cannot be decrypted.",
      keyring_missing: "No encryption key to read the saved client.",
      google_localhost: "Google refuses *.localhost redirect URIs; use the plain localhost origin.",
      https: "The redirect URI uses HTTPS.",
      not_https: "The redirect URI does not use HTTPS (only acceptable on localhost).",
      no_client: "No client to check.",
      client_accepted: "The provider accepts the client ID and secret.",
      invalid_client: "The provider refuses the client ID or secret.",
      redirect_uri_mismatch: "The provider does not know this redirect URI for the client.",
      rate_limited: "The provider asked to slow down; try again in a few minutes.",
      unreachable: "The provider could not be reached.",
      unexpected_answer: "The provider answered unexpectedly.",
      other: "Result: {code}",
    },
    rules: {
      stale_version: "Someone changed this setting in the meantime. Reload the page.",
      secret_required: "Enter the client secret (none is saved yet).",
      keyring_missing: "Secrets cannot be saved: the deployment has no usable encryption key.",
      nothing_stored: "Nothing is saved for this provider.",
      microsoft_only: "A tenant applies to Microsoft only.",
    },
    toCrm: "To the CRM e-mail page",
  },
} as const;
