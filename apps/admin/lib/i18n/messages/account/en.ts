/**
 * A1 (DP-117, ADR-033): English messages of Settings → Account — the signed-in staff member's own
 * profile, password, sessions, authenticator and recovery codes. Data (names, addresses, browser
 * names) is never in here.
 */
export const account = {
  title: "Account settings",
  description:
    "Your profile, password, signed-in devices and authenticator. Changes apply to your own account only.",
  loadError: "Your account could not be loaded",
  notSet: "Not set",
  profile: {
    title: "Account",
    name: "Name",
    email: "E-mail address",
    created: "Account created",
    roles: "Roles",
    noRoles: "No role yet. A platform administrator assigns roles.",
    platform: "All sites",
    until: "until {date}",
    nameHint: "Your name and e-mail address are changed by a platform administrator.",
  },
  stepUp: {
    label: "Authenticator code",
    hint: "Enter the 6-digit code from your authenticator app to confirm this change.",
    confirm: "Confirm",
    cancel: "Cancel",
  },
  password: {
    title: "Password",
    description: "Changing it signs out your other devices. This device stays signed in.",
    lastChanged: "Last changed {date}",
    never: "No password change recorded",
    current: "Current password",
    next: "New password",
    repeat: "Repeat the new password",
    rules:
      "At least 12 characters, not your name or e-mail address, not a known breached password.",
    mismatch: "The two new passwords do not match.",
    same: "Choose a new password different from the current one.",
    submit: "Change password",
    busy: "Changing…",
    done: "Password changed. Your other devices were signed out.",
    wrongCurrent: "That is not your current password.",
    policy: "Choose a stronger password:",
  },
  sessions: {
    title: "Signed-in devices",
    description: "Devices where your account is signed in now. Sign out one you do not recognise.",
    current: "This device",
    started: "Signed in {date}",
    lastSeen: "Last active {date}",
    unknownBrowser: "Unknown browser",
    network: "Network {prefix}",
    signOut: "Sign out",
    signOutOthers: "Sign out all other devices",
    signOutThis: "Sign out this device",
    busy: "Signing out…",
    doneOne: "The device was signed out.",
    doneOthers: "All other devices were signed out.",
    onlyThis: "No other device is signed in.",
    failed: "The devices could not be loaded.",
  },
  mfa: {
    title: "Authenticator and recovery codes",
    description:
      "Signing in needs a code from your authenticator app. Recovery codes let you sign in if you lose the app; each works once.",
    enrolled: "Authenticator set up {date}",
    notEnrolled: "No authenticator set up",
    remaining: {
      one: "{count} of {total} recovery codes left",
      other: "{count} of {total} recovery codes left",
    },
    low: "Few recovery codes are left. Create a new set and keep it safe.",
    none: "No recovery code is left. Create a new set now.",
    regenerate: "Create new recovery codes",
    regenerateHint: "Your old recovery codes stop working at once.",
    busy: "Creating…",
    newTitle: "Your new recovery codes",
    newText:
      "They are shown only now. Download or copy them and keep them somewhere safe, offline. The old codes no longer work.",
    hide: "I saved them — hide the codes",
    resetNote:
      "Lost your authenticator app? Ask a platform administrator to reset it; you then set it up again with a new link.",
  },
  errors: {
    failed: "That did not work. Please try again.",
  },
} as const;
