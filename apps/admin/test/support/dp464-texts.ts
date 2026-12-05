// DP-464 (ADR-038): members-only specification values. New texts only — no existing English text
// changes: the "Members only" switch of a value in the product's specification editor and its hint.
export const dp464Added = (k: string): boolean =>
  k === "catalog.taxonomy.specEditor.membersOnly" ||
  k === "catalog.taxonomy.specEditor.membersOnlyHint";
