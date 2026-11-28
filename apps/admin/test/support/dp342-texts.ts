// CRM-5 (DP-342): the approved English wording change of the lead notification settings, shared by
// test/dp275-en-texts.test.ts (dictionary) and test/crm5-en-texts.test.ts (renders).
/** CRM-5 (DP-342): the lead notification settings name PDF requests too (old → new). */
export const DP342_CHANGED: Readonly<Record<string, readonly [before: string, now: string]>> = {
  "leads.notifications.description": [
    "E-mail the sales team when someone writes through a site's contact form. Every message is stored as a lead first; the e-mail only points to it.",
    "E-mail the sales team when someone writes through a site's contact form or requests a PDF document. Every message and request is stored as a lead first; the e-mail only points to it.",
  ],
  "leads.notifications.forbiddenText": [
    "Staff who work a site's leads (Sales / CRM user there) and platform administrators choose who is e-mailed about new contact-form messages.",
    "Staff who work a site's leads (Sales / CRM user there) and platform administrators choose who is e-mailed about new contact-form messages and PDF requests.",
  ],
  "leads.notifications.form.enable": [
    "E-mail staff about new contact-form messages",
    "E-mail staff about new contact-form messages and PDF requests",
  ],
  "leads.notifications.form.enableHint": [
    "The e-mail says only that a message arrived and links to the lead here. Names, e-mail addresses and the message stay in the CRM.",
    "The e-mail says only that a message or a PDF request arrived and links to the lead here. Names, e-mail addresses and the message stay in the CRM.",
  ],
  "leads.notifications.form.saved": [
    "Saved. New messages follow these settings.",
    "Saved. New messages and PDF requests follow these settings.",
  ],
};
