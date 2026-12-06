// A1.1 admin functional package. New texts only — no existing English text changes:
// DP-448 the cookie settings errors that name the row and the rule, DP-261 the lead export's
// Language column choice and its refusal, DP-154 the unpublish events of the publication history.
const A11_ADDED: ReadonlySet<string> = new Set([
  "content.api.cookieRules.necessaryRequired",
  "content.api.cookieRules.duplicateCategory",
  "content.api.cookieRules.categoryMissing",
  "content.api.cookieRules.consentNecessary",
  "content.api.cookieRules.duplicateCookie",
  "content.api.cookieRules.cookieName",
  "leads.export.language.label",
  "leads.export.language.hint",
  "leads.export.errors.columns",
  "content.editor.history.unpublished",
  "content.editor.history.unpublishedMeta",
  "content.editor.history.unpublishedRevision",
]);
export const a11Added = (k: string): boolean => A11_ADDED.has(k);
