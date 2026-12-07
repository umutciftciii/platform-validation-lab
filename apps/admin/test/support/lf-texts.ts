// LEGAL-FOOTER (DP-490, DP-223). The footer editor's social note now says links carry the network's
// icon and that a network without a real address is left out (the approved English change, word
// for word: [before, now]). New texts: the BV footer's registration lines (KvK, BTW), the company
// mailboxes of the lead notification settings and their skip reason. (The refusal of a legal text
// with open review markers is a DP-298 legal message, allowed with that module's.)
export const LF_CHANGED: Readonly<Record<string, readonly [before: string, now: string]>> = {
  "content.menus.footer.socialDescription": [
    "Shown under the contact details, as text links. None is shown while the list is empty.",
    "Shown under the contact details, as text links with the network's icon. None is shown while the list is empty; a network without a real address is left out, never entered with an example address.",
  ],
};

const LF_ADDED: ReadonlySet<string> = new Set([
  "content.api.pathWords.registration",
  "content.menus.footer.registrationTitle",
  "content.menus.footer.registrationDescription",
  "content.menus.footer.registrationLabel",
  "content.menus.footer.registrationValue",
  "content.menus.footer.removeRegistration",
  "content.menus.footer.noRegistration",
  "content.menus.footer.addRegistration",
  "leads.notificationReason.external_off",
  "leads.notifications.form.mailboxes",
  "leads.notifications.form.noMailboxes",
  "leads.notifications.form.mailboxLabel",
  "leads.notifications.form.addMailbox",
  "leads.notifications.form.remove",
  "leads.notifications.form.removeMailbox",
  "leads.notifications.form.mailboxInvalid",
  "leads.notifications.form.mailboxHint",
  "leads.notifications.form.mailboxOff",
]);
export const lfAdded = (k: string): boolean => LF_ADDED.has(k);
