import type { Metadata } from "next";
import { MailScreen } from "../../../../../components/crm/email-screen";
import { getTranslator } from "../../../../../lib/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return { title: `${t("crmEmail.client.folder.outbox")} · ${t("crmEmail.client.title")}` };
}

/** DP-391 (ADR-032 D24): CRM → E-mail → Outbox (its own address; see components/crm/email-screen.tsx). */
export default async function MailOutboxPage({ searchParams }: PageProps<"/crm/email/outbox">) {
  return MailScreen({ folder: "outbox", searchParams });
}
