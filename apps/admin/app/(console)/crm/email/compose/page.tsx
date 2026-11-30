import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ADMIN_CRM_EMAIL_API, CrmEmailComposeResponseSchema } from "@dream/contracts";
import { PageHeader } from "../../../../../components/catalog/parts";
import { ComposeForm } from "../../../../../components/crm/email-compose";
import { EmptyState, ErrorState, Panel } from "../../../../../components/ui";
import { getTranslator } from "../../../../../lib/i18n/server";
import { serverRead } from "../../../../../lib/server-api";
import { requireStaffSession } from "../../../../../lib/server-session";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** DP-393: a reply's tab says "Reply", a new e-mail's "New e-mail". */
export async function generateMetadata({
  searchParams,
}: PageProps<"/crm/email/compose">): Promise<Metadata> {
  const t = await getTranslator();
  const reply = (await searchParams)?.["replyTo"];
  return {
    title:
      typeof reply === "string" && UUID.test(reply)
        ? t("crmEmail.compose.replyTitle")
        : t("crmEmail.compose.title"),
  };
}

/**
 * CRM R3 (DP-353, ADR-032 D18): writing an e-mail — new, to a person (`personId`), to a company
 * (`companyId`) or a reply (`replyTo`, `all=1` for reply all; DP-393: `mailboxId` names the copy
 * answered). The API fills in the recipients, subject and quote and names the sending mailboxes;
 * 404 while the module is off.
 */
export default async function ComposePage({ searchParams }: PageProps<"/crm/email/compose">) {
  const session = await requireStaffSession();
  if (session.features?.emailTracking !== true) notFound();
  const t = await getTranslator();
  const query = await searchParams;
  const params = new URLSearchParams();
  for (const key of ["personId", "companyId", "replyTo", "siteId", "mailboxId"] as const) {
    const v = query[key];
    if (typeof v === "string" && UUID.test(v)) params.set(key, v);
  }
  if (query["all"] === "1") params.set("all", "1");
  const res = await serverRead(
    `${ADMIN_CRM_EMAIL_API}/compose${params.size ? `?${params.toString()}` : ""}`,
    CrmEmailComposeResponseSchema,
  );
  const back = { href: "/crm/email/inbox", label: t("crmEmail.client.title") };
  const title = params.has("replyTo")
    ? t("crmEmail.compose.replyTitle")
    : t("crmEmail.compose.title");
  if (!res.ok) {
    if (res.status === 404 && params.size === 0) notFound();
    // CRM R4 (item 7B): name what was not found — the e-mail being answered, the person or the
    // company the e-mail is written to (a reply is checked first: it is what the page is about).
    const missing = params.has("replyTo")
      ? {
          title: t("crmEmail.compose.messageNotFound"),
          text: t("crmEmail.compose.messageNotFoundText"),
        }
      : params.has("personId")
        ? { title: t("crm.person.notFound"), text: t("crm.person.notFoundTextManual") }
        : { title: t("crm.detail.notFound"), text: t("crm.detail.notFoundText") };
    return (
      <div className="space-y-8">
        <PageHeader icon="mail" title={title} back={back} />
        <div className="rounded-2xl border border-dashed border-line-strong bg-surface">
          {res.status === 404 || res.status === 403 ? (
            <EmptyState icon="mail" title={missing.title}>
              {missing.text}
            </EmptyState>
          ) : (
            <ErrorState title={t("crmEmail.page.loadFailed")}>
              {t("crm.common.tryAgainLater")}
            </ErrorState>
          )}
        </div>
      </div>
    );
  }
  return (
    <div className="space-y-6">
      <PageHeader
        icon="mail"
        title={title}
        back={back}
        description={t("crmEmail.compose.description")}
      />
      <Panel id="compose" title={title}>
        <ComposeForm data={res.data} replyId={params.get("replyTo") ?? ""} />
      </Panel>
    </div>
  );
}
