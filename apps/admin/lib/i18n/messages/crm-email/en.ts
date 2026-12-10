/**
 * CRM-6 (ADR-032 D15): English messages of the optional e-mail integration — connected mailboxes,
 * the review list, a synchronised message, its links, the e-mails tab of company and person
 * profiles and synchronised e-mail in the timeline. Data is never in here: addresses, subjects,
 * texts and names are shown as stored.
 */
export const crmEmail = {
  common: { cancel: "Cancel" },
  /** DP-391 (ADR-032 D24): the mail client (Inbox, Sent, … with the message beside the list). */
  client: {
    title: "E-mail",
    newEmail: "New e-mail",
    refresh: "Refresh",
    refreshing: "Refreshing…",
    settings: "E-mail settings",
    folders: "Mailboxes",
    folder: {
      inbox: "Inbox",
      sent: "Sent",
      review: "To link",
      outbox: "Sending status",
    },
    accounts: "Accounts",
    allAccounts: "All accounts",
    list: "Messages",
    unread: "Unread",
    unreadCount: { one: "{count} unread", other: "{count} unread" },
    /** DP-393: a counter at its maximum ("100+"). */
    countMax: "{count}+",
    unreadMany: "{count} unread",
    toPrefix: "To: {list}",
    selectMessage: "Select a message",
    selectMessageText: "Its text, its CRM records and its conversation appear here.",
    back: "Back to {folder}",
    openFull: "Open in full page",
    empty: {
      inbox: "Your inbox is empty",
      sent: "Nothing sent yet",
      review: "Nothing waits for a link",
      outbox: "No sends from the CRM yet",
    },
    emptyText: {
      inbox: "New e-mails appear here after the next synchronisation.",
      sent: "E-mails sent from your connected accounts appear here.",
      review: "Every e-mail in your accounts is linked to a person or company.",
      outbox: "E-mails written in the CRM and their delivery state appear here.",
    },
    noAccount: "No e-mail account connected",
    noAccountText:
      "Connect your Gmail, Microsoft 365 or other work account to read and send e-mail here.",
    toSettings: "Open e-mail settings",
    notReady: "E-mail is not ready to use yet.",
    notReadyLink: "See the e-mail settings",
    testMode: "Test mode",
    testModeText: "E-mail goes only to addresses allowed by the system owner.",
    suggestionsFor: "Suggested: {list}",
    noSuggestion: "No suggestion",
    older: "Older messages",
    loadFailed: "The messages could not be loaded.",
  },
  /** DP-391: E-mail settings (accounts, connection, synchronisation) — out of the daily view. */
  /** CRM-EMAIL-UX (ADR-032 D26): the four tabs of CRM → E-mail. */
  tabs: {
    label: "E-mail sections",
    inbox: "Inbox",
    sent: "Sent",
    accounts: "Accounts",
    settings: "Settings",
  },
  /** CRM-EMAIL-UX: the system owner's Settings tab (the platform's e-mail set-up). */
  configuration: {
    loadError: "The e-mail settings could not be loaded.",
    state: {
      ready: "Ready",
      missing: "Missing",
      error: "Faulty",
      notConnected: "Not connected",
    },
    stepsTitle: "Set-up",
    stepsText: "What the e-mail integration needs, in order. Each step opens its section below.",
    steps: {
      encryption: "Encryption key",
      encryptionText: "Protects stored tokens, passwords and client secrets.",
      transport: "Connection to the providers (server)",
      module: "E-mail module",
      sending: "Send policy",
    },
    imapNote:
      "IMAP / SMTP accounts need no platform application: each staff member enters their own server on the Accounts tab.",
    encryption: "Encryption",
    providers: "Providers",
    notLive:
      "The server does not connect to Google or Microsoft yet (DP_EMAIL_TRANSPORT is not live). You can enter the applications now; they are used once the server setting is live.",
    sending: "Sending",
    diagnostics: "Diagnosis",
    transportOff:
      "The connection to the providers is a server setting (DP_EMAIL_TRANSPORT in the deployment's environment) and needs an API restart; it is not changed from this screen.",
  },
  /** CRM-EMAIL-UX: Settings → Encryption (DP_EMAIL_ENC_KEYS and the protected key file). */
  keyring: {
    summary: {
      ready: "Version {version} encrypts new secrets ({source}).",
      missing: "No encryption key is set up yet.",
      invalid: "DP_EMAIL_ENC_KEYS has an invalid value.",
      conflict: "The server environment and the key file disagree about a key version.",
      reused: "The encryption key repeats another key of the platform.",
    },
    source: {
      environment: "server environment",
      file: "protected key file",
      both: "server environment + key file",
      none: "none",
    },
    restartRequired:
      "The key is stored. The API started without a usable key, so connecting and synchronisation start after the API is restarted once (an operator step on the server).",
    unknownRecords:
      "{count} encrypted record(s) use a key version that is not available. Restore the original key; do not set up a new one.",
    store: {
      notConfigured: "The protected key store is not set up on this server.",
      notConfiguredText:
        "Keys can then be managed only in the deployment's environment (DP_EMAIL_ENC_KEYS). To manage them here, the operator mounts the dedicated key volume (DP_EMAIL_KEYRING_DIR) — see the staging runbook.",
      notWritable: "The protected key store exists but the API cannot write to it.",
      unreadable: "The protected key file cannot be read.",
      malformed: "The protected key file is damaged; its keys are not used.",
    },
    versions: "Key versions",
    col: {
      version: "Version",
      source: "Kept in",
      fingerprint: "Fingerprint",
      records: "Records",
      state: "Use",
    },
    current: "Encrypts",
    withdrawn: "Withdrawn (decrypts)",
    decryptOnly: "Decrypts only",
    fingerprintHint:
      "The fingerprint is a short hash to compare with your own copy of a key; the key itself is never shown.",
    check: "Check the key",
    checkOk: "The keyring works: every stored record can be decrypted.",
    checkNotOk: "The check found a problem.",
    checkName: {
      store: "Key store",
      keyring: "Keyring",
      roundtrip: "Encrypt / decrypt",
      records: "Stored records",
    },
    code: {
      writable: "writable",
      not_writable: "not writable",
      not_configured: "not set up (server environment only)",
      unreadable: "unreadable",
      malformed: "damaged",
      environment: "from the server environment",
      file: "from the key file",
      both: "from the server environment and the key file",
      missing: "no key",
      invalid: "invalid value",
      conflict: "conflicting versions",
      reused: "repeats another platform key",
      ok: "works for every version",
      failed: "failed",
      no_keyring: "no keyring",
      none: "nothing stored yet",
      all_readable: "all readable",
    },
    kind: {
      mailbox: "Mailbox tokens and passwords",
      oauth_state: "Connections in progress",
      provider_secret: "OAuth client secrets",
    },
    readable: "{readable} of {total} readable",
    setUpTitle: "Set up the encryption key",
    setUpText:
      "Done once. The key is written to the protected key file on the server and is never shown again.",
    rotateTitle: "Rotate the key",
    rotateText:
      "Adds a new version and re-encrypts every stored record with it. Older versions stay and keep decrypting; nothing is deleted.",
    mode: "Key",
    generate: "Create on the server (recommended)",
    generateHint: "A random 256-bit key; its only copy is the key file and its backups.",
    import: "Enter my own key",
    importHint:
      "32 random bytes in base64url (43 characters). Keep your copy in a password manager.",
    key: "Key",
    keyHint: "Sent once over the encrypted connection, then cleared from this form.",
    setUp: "Set up key",
    rotate: "Rotate key",
    rotateConfirm:
      "A new key version will encrypt everything from now on and every stored record is re-encrypted. Older versions remain available for decryption.",
    resume: "Re-encrypt remaining records ({count})",
    rollBack: "Roll back version {version}",
    rollBackShort: "Roll back",
    rollBackConfirm:
      "The rotated version stops encrypting (it is kept and still decrypts) and every record goes back to the previous version.",
    reasonRequired: "Enter a reason (at least 3 characters).",
    done: {
      setup: "Encryption key set up.",
      rotate: "Key rotated.",
      reencrypt: "Re-encryption finished.",
      rollback: "Rotation rolled back.",
      fingerprint: "Fingerprint: {fingerprint}.",
      rewrite: "{rewritten} record(s) re-encrypted, {failed} unreadable.",
    },
    rules: {
      store_unavailable:
        "The protected key store is not set up on this server (DP_EMAIL_KEYRING_DIR).",
      store_not_writable: "The API cannot write to the protected key store.",
      store_damaged: "The protected key file is damaged. Restore it from the backup first.",
      already_configured: "A key already exists; it is kept. Use rotation to change it.",
      orphaned_records:
        "Encrypted records exist but no key: restore the original key instead of creating a new one.",
      not_configured: "No usable encryption key yet.",
      invalid_key: "Enter 32 random bytes in base64url (43 characters).",
      key_reused: "This key is already used elsewhere in the platform. Use a different key.",
      write_failed: "The key file could not be written. Nothing was changed.",
      rewrite_failed:
        "Re-encryption stopped and was undone; every record is still readable. Try “Re-encrypt remaining records”.",
      nothing_to_roll_back: "There is no rotation to roll back.",
    },
  },
  settings: {
    title: "E-mail settings",
    description: "Your connected accounts, their connection and synchronisation.",
    back: "E-mail",
    sending: "Sending",
    sendingTest: "Test mode — e-mail goes only to addresses the system owner allows.",
    sendingLive: "Live — e-mail can go to any valid address.",
    sendingPolicy: "Send policy",
  },
  nav: "E-mail",
  page: {
    title: "E-mail integration",
    description:
      "Connect your work mailbox so e-mails with customers appear on their company and person profiles, and write and send e-mails from the CRM through it. Customer data: every view, send and change is audited.",
    loadFailed: "The e-mail integration could not be loaded.",
  },
  transport: {
    off: "Synchronisation is not configured in this deployment (DP_EMAIL_TRANSPORT=off). Mailboxes cannot be connected yet.",
    fake: "Test mode: a built-in test provider stands in for Gmail and Microsoft 365. No real mailbox is read.",
    live: "Connected to the real providers.",
    misconfigured: "The connection to the providers is configured wrongly; see the set-up below.",
    interval: "Mailboxes are checked about every {minutes} minutes.",
    noWorker: "The synchronisation worker does not run in this deployment.",
    /** EMAIL-SETUP E1: for staff (no variable names). */
    offStaff:
      "E-mail synchronisation is not set up on this platform yet. Your administrator sets it up; then you can connect your mailbox here.",
  },
  providers: {
    GMAIL: "Gmail / Google Workspace",
    MICROSOFT: "Microsoft 365 / Outlook",
    /** EMAIL-SETUP E2: any other mail service. */
    IMAP: "Other e-mail account (IMAP / SMTP)",
    /** EMAIL-SETUP E1: why a provider cannot be chosen, in plain words. */
    reason: {
      not_configured: "Not available yet: your administrator has not set up this provider.",
      setup_problem:
        "Temporarily unavailable: the platform's e-mail set-up needs attention by your administrator.",
      off: "Not available: e-mail synchronisation is not set up on this platform.",
    },
  },
  connect: {
    title: "Connect an account",
    site: "Site",
    busy: "Opening the provider…",
    hint: "Gmail and Microsoft 365: you approve reading and sending at the provider, no password is asked for. Other accounts (IMAP / SMTP): the password or app password is stored encrypted and never shown again.",
    noSites: "You cannot connect a mailbox on any site.",
    failed: "The connection could not be started.",
    /** EMAIL-SETUP E1: one button per provider. */
    with: {
      GMAIL: "Connect with Gmail",
      MICROSOFT: "Connect with Microsoft 365",
      IMAP: "Set up the account",
    },
    /** EMAIL-SETUP E2: what the third choice is for. */
    imapFor:
      "cPanel / Plesk hosting, Zoho Mail, a hosting company's business mail or your own mail server.",
    historyLabel: "History period to scan",
    historyOption: "Last {days} days",
    historyHint:
      "New e-mail appears right after connecting; older e-mail of the chosen period is scanned behind it, at the pace the provider's rate limit allows.",
    /** DP-392 (ADR-032 D25): ask for the read-state permission too. */
    readSyncLabel: "Keep read / unread in step with the provider",
    readSyncHint:
      "Asks for one more permission (Gmail: modify e-mail; Microsoft 365: read and write mail). Without it, read and unread are kept in the CRM only. IMAP accounts are always kept in step.",
  },
  /** EMAIL-SETUP E1: "My accounts". */
  accounts: {
    title: "My accounts",
  },
  mailboxes: {
    title: "Connected accounts",
    titleMine: "My connected accounts",
    mine: "My mailbox",
    empty: "No mailbox connected yet",
    emptyText:
      "Connect your mailbox with one of the buttons. Received e-mails appear in your Inbox; e-mails that match a person or company are linked to them automatically.",
    owner: "Owner",
    site: "Site",
    status: "Status",
    lastSuccess: "Last successful sync",
    lastAttempt: "Last attempt",
    nextSync: "Next check",
    stored: "E-mails kept",
    error: "Last error",
    never: "Not yet",
    disconnect: "Disconnect",
    disconnectConfirm:
      "Disconnect this mailbox? Synchronisation stops; e-mails already kept stay in the CRM.",
    disconnecting: "Disconnecting…",
    disconnected: "Mailbox disconnected.",
    disconnectFailed: "The mailbox could not be disconnected.",
    /** ADR-032 D27 (P0 CRM EMAIL PRIVACY): personal or shared mailbox. */
    personal: "Personal",
    shared: "Shared",
    personalHint:
      "Personal mailbox: only its owner reads its e-mails, also those linked to a person or company.",
    sharedHint:
      "Shared company mailbox: its e-mails linked to a person or company are visible to colleagues who read the CRM and e-mail on this site.",
    makeShared: "Make shared",
    makePersonal: "Make personal",
    makeSharedConfirm:
      "Make this a shared company mailbox? Its e-mails linked to people or companies become visible to every colleague who reads the CRM and e-mail on this site. Never share a person's private mailbox.",
    makePersonalConfirm:
      "Make this mailbox personal? Its e-mails are then visible to its owner only.",
    scopeChanging: "Saving…",
    scopeChanged: "Mailbox visibility changed.",
    scopeFailed: "The mailbox visibility could not be changed.",
    reconnectHint: "Connect the same mailbox again to continue.",
    /** EMAIL-SETUP E1. */
    reconnect: "Connect again",
    reauthorize: "Authorise again",
    canSend: "Sends",
    readOnly: "Reads only",
    reapprove: "Approve again for sending",
    reapproveRead: "Approve again for reading",
    reapproveConsent: "Approve the mailbox again",
    lastFailure: "Last failed attempt",
    retryNote:
      "A temporary provider error. It will be tried again later; no new approval is needed.",
    reapproveHint:
      "This mailbox was approved for reading only. Approve it again to send from the CRM; its e-mails stay.",
    /** DP-392: read synchronisation of one mailbox. */
    readSyncOn: "Read sync on",
    readSyncOff: "Read state in the CRM only",
    enableReadSync: "Authorise read sync",
    readSyncHint:
      "Needs one more permission at the provider so that read and unread also change there. Your current approval is never widened on its own.",
  },
  sync: {
    title: "Synchronisation",
    connectedFirst: "Connected — waiting for the first synchronisation",
    currentOk: "New mail is being synchronised",
    historyRunning: "Scanning history",
    historyDone: "History scan complete",
    quotaWaiting: "Waiting for the provider's quota",
    quotaUntil:
      "The provider's rate limit: continues by itself after {time}. No re-authorisation needed.",
    progressPercent: "{percent}% done ({processed} / {total} messages)",
    progressCount: "{processed} messages processed",
    range: "Period: {from} – {until}",
    reached: "Scanned up to: {date}",
    window: "History period",
    windowDays: "{days} days",
    windowDefault: "{days} days (platform setting)",
    lastCurrent: "Last successful sync of new mail",
    lastHistory: "Last successful history sync",
    progressLabel: "History scan progress",
  },
  status: {
    CONNECTED: "Connected",
    ERROR: "Error, retrying",
    REAUTH_REQUIRED: "Needs your approval again",
    DISCONNECTED: "Disconnected",
  },
  errorCodes: {
    token_revoked: "The provider no longer accepts the approval. Connect the mailbox again.",
    invalid_grant: "The approval expired or was withdrawn. Connect the mailbox again.",
    permission_denied:
      "The provider says the approval does not allow reading the mailbox. Approve it again with reading.",
    provider_refused: "The provider refused the request; it will be tried again later.",
    rate_limited:
      "Google or Microsoft is limiting how fast the mailbox may be read (rate limit). Synchronisation continues automatically in a few minutes; nothing needs to be done.",
    provider_unavailable: "The provider did not answer; retrying later.",
    network_error: "The provider could not be reached; retrying later.",
    timeout: "The provider took too long; retrying later.",
    bad_response: "The provider sent an unexpected answer; retrying later.",
    cursor_expired: "The provider reset its position; starting over.",
    not_configured: "The provider is not configured in this deployment.",
    owner_no_access: "The owner no longer connects mailboxes on this site.",
    token_unreadable: "The stored approval could not be read. Connect the mailbox again.",
    sync_failed: "Synchronisation failed; retrying later.",
    message_rejected: "The provider refused the e-mail.",
    scope_missing: "Sending is not approved for this mailbox.",
    recipient_not_allowed: "This deployment does not send to that address.",
    send_failed: "Sending failed.",
    // EMAIL-SETUP E2 (IMAP / SMTP)
    auth_failed:
      "The mail server refused the user name or password (it may have been changed). Enter it again under “Change settings”.",
    connection_refused: "The mail server refused the connection; it will be tried again later.",
    host_not_found: "The mail server's name was not found. Check the server settings.",
    certificate_invalid:
      "The mail server's security certificate is not valid. Check the server name or ask your hosting company.",
    tls_required:
      "The mail server offers no secure connection (STARTTLS). Check the port and security setting.",
    server_not_allowed: "This server address is not allowed. Check the server settings.",
    connection_failed: "The connection to the mail server broke; it will be tried again later.",
    not_found: "the message is no longer in this mailbox at the provider",
    other: "Synchronisation failed ({code}).",
  },
  review: {
    title: "Waiting for a link",
    description:
      "E-mails from your mailboxes that could not be linked to exactly one person or company. Only you see them until they are linked.",
    empty: "Nothing waiting",
    emptyText: "E-mails that match exactly one person or company are linked automatically.",
    suggestions: "Suggestions",
    noSuggestion: "No suggestion",
    open: "Open and link",
    more: "Older",
  },
  callback: {
    title: "Connecting your mailbox",
    working: "Finishing the connection…",
    connected: "Mailbox connected. The first synchronisation starts shortly.",
    reconnected: "Mailbox connected again. Synchronisation resumes shortly.",
    failed: "The mailbox was not connected.",
    missing:
      "This page is opened by the provider after you approve access. Start from E-mail settings.",
    back: "Back to the e-mail settings",
    signedOut:
      "You are not signed in to the console (or your session has ended), so the mailbox was not connected. Sign in, then start the connection again from E-mail settings.",
    signIn: "Sign in",
  },
  rules: {
    consent_denied: "Access was not approved at the provider.",
    oauth_state_invalid: "This approval link has expired or was already used. Start again.",
    mailbox_taken: "Another staff member has already connected this mailbox on this site.",
    provider_not_configured: "The provider is not configured in this deployment.",
    connect_refused: "The mailbox could not be connected (access or module changed).",
    too_many_pending: "Too many connections in progress. Wait ten minutes and try again.",
    already_disconnected: "The mailbox is already disconnected.",
    not_here: "Choose a person or company of the e-mail's site.",
    db_guard: "The change was refused.",
    invalid_grant: "The provider refused the approval. Try again.",
    permission_denied: "Read access to the mailbox was not granted.",
    send_scope_missing:
      "Sending is not approved for this mailbox. Approve it again in E-mail settings.",
    mailbox_unavailable: "The mailbox needs connecting again before it can send.",
    reply_not_in_mailbox: "Reply from the mailbox the e-mail was received in.",
    record_not_here: "The person or company is not on the mailbox's site.",
    recipient_not_allowed: "This deployment does not send to that address.",
    not_retryable: "This e-mail cannot be sent again.",
    send_refused: "Sending is not possible (access or module changed).",
    possible_duplicate:
      "A person with this address or name may already exist. Link the e-mail to them with the search above, or create the person anyway.",
    no_counterpart: "This e-mail has no other address to create a person from.",
    server_not_allowed:
      "This server address is not allowed: local, internal and private network addresses are refused.",
    other: "Something went wrong. Please try again.",
  },
  message: {
    title: "E-mail",
    back: "E-mail integration",
    from: "From",
    to: "To",
    cc: "Cc",
    date: "Date",
    inbound: "Received",
    outbound: "Sent",
    attachments: "Attachments",
    attachmentsNote: "Only name, type and size are kept; attachment content is not stored.",
    noSubject: "(no subject)",
    htmlFrame: "Message content (images and links are not loaded)",
    plainText: "Text",
    thread: "Conversation",
    threadEmpty: "No other e-mail of this conversation.",
    inMyMailbox: "In your mailbox {address}",
    possibleDuplicate: "This may be the same e-mail as one logged by hand. Both are kept.",
    notLinked: "Not linked yet: only the mailbox owner sees this e-mail.",
    reply: "Reply",
    replyAll: "Reply all",
    /** DP-393: the message page when the message does not exist or cannot be read. */
    notFound: "Message not found",
    notFoundText:
      "The message does not exist, or it is not in one of your mailboxes and not linked to a record you can see.",
    /** DP-392 / DP-393: the copy shown, read state and the provider. */
    copyReceived: "Received in {address}",
    copySent: "Sent from {address}",
    otherCopies: "Also in your other mailboxes:",
    markRead: "Mark as read",
    markUnread: "Mark as unread",
    marking: "Saving…",
    readFailed: "The read state could not be saved. Try again.",
    readSync: {
      PENDING: "Being set at the provider; it changes there with the next synchronisation.",
      FAILED: "Could not be changed at the provider ({reason}). Mark it again to try once more.",
      NO_PERMISSION:
        "Changed in the CRM only: this mailbox's approval does not cover the read state at the provider. Turn on read sync in the e-mail settings.",
      UNSUPPORTED:
        "Changed in the CRM only: this message cannot be found at the provider (it has no Message-ID).",
    },
  },
  links: {
    title: "Linked to",
    none: "Not linked to a person or company.",
    suggestions: "Suggestions",
    confirm: "Link",
    remove: "Remove link",
    removeConfirm: "Remove this link? The e-mail stays stored.",
    added: "Linked.",
    removed: "Link removed.",
    failed: "The link could not be saved.",
    person: "Person",
    company: "Company",
    by: "by {name}",
    reason: {
      PERSON_EMAIL: "Matches the person's e-mail",
      COMPANY_EMAIL: "Matches the company's e-mail",
      AMBIGUOUS: "Several people or companies use this address",
      COMPANY_DOMAIN: "Same domain as the company's website",
      THREAD: "Reply in a linked conversation",
      STAFF: "Linked by staff",
    },
    search: {
      title: "Link to another record",
      kind: "Record type",
      label: "Search",
      placeholder: "Name or e-mail",
      submit: "Search",
      empty: "Nothing found.",
      failed: "The search failed.",
    },
  },
  profile: {
    tab: "E-mails",
    empty: "No synchronised e-mails",
    emptyText: "E-mails from connected mailboxes appear here once they are linked to this record.",
    truncated: "Only the most recent conversations are shown.",
    messages: { one: "{count} e-mail", other: "{count} e-mails" },
    open: "Open",
    send: "Send e-mail",
  },
  timeline: {
    synced: "Synchronised",
    openMessage: "Open e-mail",
    attachments: { one: "{count} attachment", other: "{count} attachments" },
    possibleDuplicate: "Possibly also logged by hand",
    sentFromCrm: "Sent from CRM",
    loggedByHand: "Logged by hand",
  },
  setup: {
    title: "Set-up of this deployment",
    ready: "Ready: mailboxes can be connected.",
    notReady:
      "Not ready yet: the module is switched on, but the connection to the providers is not set up.",
    ownerManages:
      "You manage the platform's e-mail set-up (encryption key, OAuth applications, send policy) under CRM → E-mail → Settings. Staff see none of this.",
    openSettings: "Open e-mail settings",
    /** EMAIL-SETUP E1: for staff (no technical detail). */
    staffNotReady: "Connecting mailboxes is not available yet.",
    staffNotReadyText:
      "Your administrator still needs to set up the connection to Gmail or Microsoft 365. You do not need any Google or Microsoft developer details yourself.",
    restrictedStaff: "Test mode: e-mail can be sent only to addresses the system owner allows.",
    problems: "Problems",
    problem: {
      invalid: "{variable} has an invalid value.",
      missing: "{variable} is not set.",
      reused: "{variable} must not reuse another key of the platform.",
      incomplete: "{variable} is missing (client id and secret are set together).",
      malformed: "{variable} does not look like an OAuth client value.",
    },
    missingVars: "Needs {variables}",
    redirect: "Redirect URI to register with Google and Microsoft",
    redirectHint: "Use the admin console on this same address when you connect a mailbox.",
    /** CRM R4 (item 7C): the configured redirect URI is on a *.localhost host. */
    redirectConfigured: "Redirect URI configured now",
    localhostWarning:
      "Google does not accept *.localhost hosts ({host}) in redirect URIs, so connecting a Gmail mailbox will fail with this address. On a localhost installation the platform administrator sets DP_EMAIL_REDIRECT_BASE_URL to the plain localhost origin in .env.",
    localhostSuggested: "Address to set and register for this installation",
    localhostSuggestedHint:
      "Register this address with the OAuth applications and open the admin console on the same origin when connecting a mailbox. Nothing is changed from this screen.",
    restricted:
      "Test mode: sending only to the allowed recipients (CRM → E-mail → Settings → Sending, plus DP_EMAIL_SEND_ALLOWLIST).",
  },
  folders: {
    label: "Mailbox views",
    inbox: "Inbox",
    sent: "Sent",
    review: "Waiting for a link",
    outbox: "Sending",
    inboxText:
      "E-mails received in your connected mailboxes. Those that match a person or company are linked automatically; the others are marked “Not linked” and only you see them until you link them.",
    sentText: "E-mails sent from your mailboxes: from the CRM or found by the synchronisation.",
    empty: "No e-mails here yet",
    emptyText: "E-mails appear after the next synchronisation of your mailboxes.",
    linked: "Linked",
    notLinked: "Not linked",
    suggestions: {
      one: "{count} suggestion",
      other: "{count} suggestions",
    },
    sentFromCrm: "Sent from CRM",
    older: "Older",
    newEmail: "New e-mail",
  },
  compose: {
    title: "New e-mail",
    replyTitle: "Reply",
    /** CRM R4 (item 7B): the e-mail to answer does not exist or cannot be read. */
    messageNotFound: "E-mail not found",
    messageNotFoundText:
      "The e-mail does not exist, or it is not in one of your mailboxes and not linked to a record you can see.",
    description:
      "Written here and sent from your own mailbox through the provider. It is shown as sent only after the provider accepted it.",
    from: "From",
    to: "To",
    cc: "Cc",
    recipientsHint: "Separate addresses with commas.",
    subject: "Subject",
    body: "Message",
    send: "Send",
    sending: "Sending…",
    back: "Back",
    record: "Recorded on",
    replyTo: "Reply to",
    noSender: "No mailbox can send",
    noSenderText: "Connect your mailbox in E-mail settings and approve sending.",
    blocked: {
      send_scope_missing: "Sending not approved yet: approve the mailbox again",
      mailbox_unavailable: "Needs connecting again",
    },
    noAddress: "This record has no e-mail address; type the recipient.",
    restricted: "Test mode: e-mail goes only to addresses the system owner allows.",
    /** DP-391: the recipients the TEST send mode refused (the form names them). */
    blockedRecipients:
      "Not sent: in test mode these recipients are not allowed: {list}. Remove them or ask the system owner to allow them.",
    manualNote:
      "To note an e-mail you sent elsewhere without sending anything, use “Log past activity” → “E-mail” on the profile instead.",
    invalidAddress: "Check the addresses: {value}",
    required: "Fill in a recipient and a message.",
    /** EMAIL-SETUP E1: quoting the answered e-mail is optional. */
    includeQuote: "Quote the original message",
    quotePreview: "Quoted original message",
    sent: "Sent. The e-mail is in the CRM history.",
    failed: "Not sent.",
    existing: "This e-mail was already submitted; its current state is shown.",
    openSent: "Open the sent e-mail",
    /** DP-393: the copy answered and recipients that could not be chosen safely. */
    chooseCopy:
      "This e-mail is in more than one of your mailboxes. Which copy are you replying to?",
    chooseRecipient:
      "No recipient was filled in: every address of this e-mail is one of yours. Choose a recipient or type one.",
    addRecipient: "Add {address}",
    addOwnRecipient: "Add {address} (your own address)",
    toOutbox: "Go to Sending",
  },
  outbox: {
    title: "Sending",
    description:
      "E-mails you sent from the CRM, newest first. A failed one keeps its text and can be sent again.",
    empty: "Nothing sent from the CRM yet",
    status: {
      SENDING: "Sending",
      SENT: "Sent",
      FAILED: "Failed",
    },
    attempts: {
      one: "{count} attempt",
      other: "{count} attempts",
    },
    uncertain:
      "No answer came from the provider: the e-mail may have left. Check your mailbox's Sent folder before sending again; when the synchronisation finds the copy it is marked sent.",
    retry: "Send again",
    retrying: "Sending…",
    retried: "Sent again.",
    retryFailed: "Still not sent.",
    open: "Open",
    to: "To {value}",
    failedCount: {
      one: "{count} e-mail failed to send",
      other: "{count} e-mails failed to send",
    },
    /** UX-SCALE-3 (DP-506): the paged list. */
    total: {
      one: "{count} send · {failed} failed",
      other: "{count} sends · {failed} failed",
    },
    pagerLabel: "Pages of the sends",
  },
  sendErrors: {
    message_rejected:
      "The provider refused this e-mail (for example an invalid recipient). Sending it again will not help.",
    scope_missing: "The mailbox's approval does not include sending. Approve the mailbox again.",
    recipient_not_allowed: "This deployment does not send to that address.",
    send_failed: "Sending failed.",
    timeout: "The provider did not answer in time.",
    network_error: "The provider could not be reached.",
    provider_unavailable: "The provider had a temporary problem.",
    rate_limited: "The provider asked to slow down. Try again in a few minutes.",
    token_revoked:
      "The provider no longer accepts the mailbox's approval. Connect the mailbox again.",
    invalid_grant: "The mailbox's approval expired or was withdrawn. Connect the mailbox again.",
    token_unreadable: "The stored approval could not be read. Connect the mailbox again.",
    not_configured: "The provider is not configured in this deployment.",
    bad_response: "The provider sent an unexpected answer; the e-mail was not sent.",
    // EMAIL-SETUP E2 (SMTP)
    auth_failed:
      "The mail server refused the password. Enter it again in E-mail settings (Change settings).",
    connection_failed:
      "The connection to the mail server broke before the e-mail was handed over: it was not sent.",
    connection_refused: "The mail server refused the connection: the e-mail was not sent.",
    send_deferred: "The mail server asked to try again later: the e-mail was not sent.",
    sender_refused: "The mail server does not accept the mailbox's address as the sender.",
    outcome_unknown:
      "The connection broke after the e-mail was handed over: it may have been sent. Check the Sent folder before sending it again.",
    certificate_invalid: "The mail server's security certificate is not valid: nothing was sent.",
    host_not_found: "The mail server's name was not found: nothing was sent.",
    server_not_allowed: "This server address is not allowed: nothing was sent.",
    tls_required: "The mail server offers no secure connection: nothing was sent.",
  },
  /** EMAIL-SETUP E2 (ADR-032 D21): connecting an IMAP / SMTP account. */
  imap: {
    title: "Other e-mail account (IMAP / SMTP)",
    editTitle: "Server settings",
    intro:
      "For cPanel / Plesk hosting, Zoho Mail, a hosting company's business mail or your own mail server. Start with your e-mail address: the settings are looked up automatically.",
    address: "E-mail address",
    next: "Continue",
    finding: "Looking up the settings…",
    found: {
      known: "The settings of {service} were found.",
      autoconfig: "The settings were found in your domain's configuration file.",
      ispdb: "The settings were found in the Thunderbird database of mail services.",
      dns_srv: "The settings were found in your domain's DNS records.",
      mx: "The settings were derived from your domain's mail server. Test them before connecting.",
      none: "The settings could not be found automatically. Enter your mail server's details (your hosting company or IT team has them).",
    },
    hint: {
      use_gmail:
        "This address is a Gmail / Google Workspace account: connect it with “Connect with Gmail” (no password needed).",
      use_microsoft:
        "This address is a Microsoft 365 / Outlook account: connect it with “Connect with Microsoft 365” (no password needed).",
      app_password:
        "If two-step verification is on for this account, create an app password in the account's security settings and enter it here.",
    },
    username: "User name",
    password: "Password or app password",
    passwordKeep: "Leave empty to keep the saved password",
    senderName: "Sender name (optional)",
    senderNameHint: "Shown to recipients next to the address, e.g. “Dream Petroleum Sales”.",
    advanced: "Advanced settings",
    hideAdvanced: "Hide advanced settings",
    incoming: "Incoming mail (IMAP)",
    outgoing: "Outgoing mail (SMTP)",
    host: "Server",
    port: "Port",
    security: "Security",
    tls: "SSL/TLS",
    starttls: "STARTTLS",
    sentCopy: "Copy of sent e-mails",
    sentCopyAppend: "Save a copy in the Sent folder (recommended)",
    sentCopyProvider: "My mail service saves it itself (like Gmail)",
    back: "Change the address",
    test: "Test connection",
    testing: "Testing…",
    connect: "Connect account",
    save: "Save settings",
    connecting: "Connecting…",
    cancel: "Cancel",
    testOk: "The connection works: incoming and outgoing mail both signed in.",
    testFailed: "The connection test failed.",
    imapOk: "Incoming mail (IMAP): signed in",
    smtpOk: "Outgoing mail (SMTP): signed in",
    imapFailed: "Incoming mail (IMAP): {reason}",
    smtpFailed: "Outgoing mail (SMTP): {reason}",
    connected: "Account connected. The first synchronisation starts shortly.",
    updated: "Settings saved.",
    reconnected: "Account connected again. Synchronisation continues shortly.",
    safety:
      "The password is stored encrypted and never shown again. Only secure connections (SSL/TLS or STARTTLS) with a valid certificate are used; local and private network addresses are refused.",
    addressRequired: "Enter a valid e-mail address.",
    passwordRequired: "Enter the password.",
    serversRequired: "Enter the incoming and outgoing mail servers.",
    failed: "The account could not be connected.",
    edit: "Change settings",
    reenter: "Enter the password again",
    servers: "IMAP {imap} · SMTP {smtp}",
    codes: {
      auth_failed: "user name or password refused (an app password may be needed)",
      connection_refused: "the server refused the connection (check the server name and port)",
      host_not_found: "the server name was not found",
      timeout: "the server did not answer in time",
      certificate_invalid:
        "the server's security certificate is not valid (expired, self-signed or for another name)",
      tls_required: "the server offers no secure connection (STARTTLS)",
      server_not_allowed: "this server address is not allowed (local or private network)",
      network_error: "the server could not be reached",
      sender_refused: "the server refuses this address as the sender",
      bad_response: "the server answered unexpectedly",
      other: "failed ({code})",
    },
  },
  /** EMAIL-SETUP E1 (ADR-032 D20): a new person from an e-mail that matches nobody. */
  newPerson: {
    title: "New person from this e-mail",
    address: "With the address {address}",
    open: "Create person",
    firstName: "First name",
    lastName: "Last name",
    submit: "Create and link",
    createAnyway: "Create anyway",
    created: "Person created and linked to the e-mail.",
    failed: "The person could not be created.",
    nameRequired: "Enter a first or last name.",
  },
} as const;
