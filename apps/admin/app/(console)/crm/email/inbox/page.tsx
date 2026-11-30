import type { Metadata } from "next";
import { MailScreen } from "../../../../../components/crm/email-screen";
import { getTranslator } from "../../../../../lib/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return { title: `${t("crmEmail.client.folder.inbox")} · ${t("crmEmail.client.title")}` };
}

/** DP-391 (ADR-032 D24): CRM → E-mail → Inbox (its own address; see components/crm/email-screen.tsx). */
export default async function MailInboxPage({ searchParams }: PageProps<"/crm/email/inbox">) {
  return MailScreen({ folder: "inbox", searchParams });
}
