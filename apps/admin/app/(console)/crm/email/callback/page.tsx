import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageHeader } from "../../../../../components/catalog/parts";
import { EmailCallback } from "../../../../../components/crm/email-callback";
import { getTranslator } from "../../../../../lib/i18n/server";
import { requireStaffSession } from "../../../../../lib/server-session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return { title: t("crmEmail.callback.title"), referrer: "no-referrer" };
}

/**
 * CRM-6 (ADR-032 D15): where Google and Microsoft send the browser back after the consent (the
 * registered redirect URI). The page posts `state` and `code` to the API once and removes them
 * from the address bar at once; the API exchanges the code (PKCE) and connects the mailbox.
 */
export default async function EmailCallbackPage() {
  const session = await requireStaffSession();
  if (session.features?.emailTracking !== true) notFound();
  const t = await getTranslator();
  return (
    <div className="space-y-6">
      <PageHeader
        icon="mail"
        title={t("crmEmail.callback.title")}
        back={{ href: "/crm/email", label: t("crmEmail.callback.back") }}
      />
      <EmailCallback />
    </div>
  );
}
