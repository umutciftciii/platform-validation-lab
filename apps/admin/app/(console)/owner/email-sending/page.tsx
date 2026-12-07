import { redirect } from "next/navigation";

/**
 * CRM-EMAIL-UX (ADR-032 D26): System administration → E-mail sending moved to
 * CRM → E-mail → Settings (Sending). The old address leads there (system owner only).
 */
export default function LegacyEmailSendingPage() {
  redirect("/crm/email/configuration#sending");
}
