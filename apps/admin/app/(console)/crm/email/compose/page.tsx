import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ADMIN_CRM_EMAIL_API, CrmEmailComposeResponseSchema } from "@dream/contracts";
import { PageHeader } from "../../../../../components/catalog/parts";
import { ComposeForm } from "../../../../../components/crm/email-compose";
import { EmptyState, ErrorState, Panel } from "../../../../../components/ui";
import { getTranslator } from "../../../../../lib/i18n/server";
import { serverRead } from "../../../../../lib/server-api";
import { requireStaffSession } from "../../../../../lib/server-session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return { title: t("crmEmail.compose.title") };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * CRM R3 (DP-353, ADR-032 D18): writing an e-mail — new, to a person (`personId`), to a company
 * (`companyId`) or a reply (`replyTo`, `all=1` for reply all). The API fills in the recipients,
 * subject and quote and names the sending mailboxes; 404 while the module is off.
 */
export default async function ComposePage({ searchParams }: PageProps<"/crm/email/compose">) {
  const session = await requireStaffSession();
  if (session.features?.emailTracking !== true) notFound();
  const t = await getTranslator();
  const query = await searchParams;
  const params = new URLSearchParams();
  for (const key of ["personId", "companyId", "replyTo", "siteId"] as const) {
    const v = query[key];
    if (typeof v === "string" && UUID.test(v)) params.set(key, v);
  }
  if (query["all"] === "1") params.set("all", "1");
  const res = await serverRead(
    `${ADMIN_CRM_EMAIL_API}/compose${params.size ? `?${params.toString()}` : ""}`,
    CrmEmailComposeResponseSchema,
  );
  const back = { href: "/crm/email", label: t("crmEmail.message.back") };
  const title = params.has("replyTo")
    ? t("crmEmail.compose.replyTitle")
    : t("crmEmail.compose.title");
  if (!res.ok) {
    if (res.status === 404 && params.size === 0) notFound();
    return (
      <div className="space-y-8">
        <PageHeader icon="mail" title={title} back={back} />
        <div className="rounded-2xl border border-dashed border-line-strong bg-surface">
          {res.status === 404 || res.status === 403 ? (
            <EmptyState icon="mail" title={t("crm.detail.notFound")}>
              {t("crm.detail.notFoundText")}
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
        <ComposeForm data={res.data} />
      </Panel>
    </div>
  );
}
