import { redirect } from "next/navigation";

/**
 * CRM-EMAIL-UX (ADR-032 D26): the former E-mail settings page (connected accounts, their
 * connection and synchronisation) is now the Accounts tab. Old links — bookmarks, notification
 * links stored before (DP-404 mailbox notifications point here) — keep working.
 */
export default function LegacyEmailSettingsPage() {
  redirect("/crm/email/accounts");
}
