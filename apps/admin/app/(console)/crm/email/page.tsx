import { redirect } from "next/navigation";

/**
 * DP-391 (ADR-032 D24): CRM → E-mail opens the Inbox. The old `?view=` addresses (CRM R3) lead to
 * their mailbox view; anything else to the Inbox.
 */
export default async function EmailPage({ searchParams }: PageProps<"/crm/email">) {
  const view = (await searchParams)["view"];
  const known = ["inbox", "sent", "review", "outbox"] as const;
  const target =
    typeof view === "string" && (known as readonly string[]).includes(view) ? view : "inbox";
  redirect(`/crm/email/${target}`);
}
