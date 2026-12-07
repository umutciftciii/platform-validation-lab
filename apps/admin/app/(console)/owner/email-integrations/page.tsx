import { redirect } from "next/navigation";

/**
 * CRM-EMAIL-UX (ADR-032 D26): System administration → E-mail integrations moved to
 * CRM → E-mail → Settings (Providers). The old address leads there; the page itself still answers
 * 404 to anyone but the system owner (console-not-found + the API).
 */
export default function LegacyEmailIntegrationsPage() {
  redirect("/crm/email/configuration#providers");
}
