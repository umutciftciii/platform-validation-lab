// CRM R4 (DP-354, item 7A): "God Mode" no longer appears in the console's texts (English and
// Turkish); the system owner's area is called "system administration" ("Sistem Yönetimi"). The
// technical names (module, permission and API names, message keys) are unchanged. The approved
// English changes, word for word: [before, now].
export const CRMR4_CHANGED: Readonly<Record<string, readonly [before: string, now: string]>> = {
  "owner.console.description": [
    "God Mode of the system owner. Switch optional modules per site and review the protected audit trail. Only you see this page; it cannot be handed on.",
    "System administration by the system owner. Switch optional modules per site and review the protected audit trail. Only you see this page; it cannot be handed on.",
  ],
  "owner.modules.platform.description": [
    "Sites and the God Mode module catalogue",
    "Sites and the module catalogue of system administration",
  ],
  "owner.confirm.description": [
    "You were named as the system owner. After confirmation your account holds God Mode, which cannot be transferred to anyone else.",
    "You were named as the system owner. After confirmation your account holds system administration rights, which cannot be transferred to anyone else.",
  ],
  "staff.roles.system_owner.description": [
    "God Mode of the system owner: every module, every site, all data and administration, module switches and the protected audit stream. Never assigned; held by the one designated owner (DP-108).",
    "Full authority of the system owner (system administration): every module, every site, all data and administration, module switches and the protected audit stream. Never assigned; held by the one designated owner (DP-108).",
  ],
};
