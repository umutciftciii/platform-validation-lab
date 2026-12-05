// DP-039 / DP-040 (ADR-037): the Members screen. New texts only — no existing English text
// changes: the module's own messages (members.*), its navigation item (nav.items.members.*) and
// the site state of a members-only document in the catalogue's document list (served_to_members).
export const dp039Added = (k: string): boolean =>
  k.startsWith("members.") ||
  k.startsWith("nav.items.members.") ||
  k === "catalog.media.documents.siteState.served_to_members";
