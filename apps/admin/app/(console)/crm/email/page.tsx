import type { Metadata } from "next";
import { notFound } from "next/navigation";
import {
  ADMIN_CRM_EMAIL_API,
  CrmEmailOverviewResponseSchema,
  CrmEmailReviewResponseSchema,
} from "@dream/contracts";
import { PageHeader } from "../../../../components/catalog/parts";
import { ConnectMailbox, MailboxList } from "../../../../components/crm/email-mailboxes";
import { ReviewList } from "../../../../components/crm/email-parts";
import { ErrorState, Panel } from "../../../../components/ui";
import { ADMIN_TIME_ZONE } from "../../../../lib/i18n/config";
import { dateTimeFormat } from "../../../../lib/i18n/format";
import { getAdminLocale, getTranslator } from "../../../../lib/i18n/server";
import { serverRead } from "../../../../lib/server-api";
import { requireStaffSession } from "../../../../lib/server-session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return { title: t("crmEmail.page.title") };
}

/**
 * CRM-6 (ADR-032 D15): the e-mail integration — connect a mailbox (Gmail / Google Workspace or
 * Microsoft 365), the mailboxes with their status, last successful sync and last error, and the
 * review list of e-mails waiting for a link. 404 while the system owner keeps the module off.
 */
export default async function EmailIntegrationPage({ searchParams }: PageProps<"/crm/email">) {
  const session = await requireStaffSession();
  if (session.features?.emailTracking !== true) notFound();
  const t = await getTranslator();
  const locale = await getAdminLocale();
  const DATE = dateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: ADMIN_TIME_ZONE,
  });
  const query = await searchParams;
  const rc =
    typeof query["rc"] === "string" && /^[A-Za-z0-9_-]{1,300}$/.test(query["rc"])
      ? query["rc"]
      : "";
  const res = await serverRead(ADMIN_CRM_EMAIL_API, CrmEmailOverviewResponseSchema);
  if (!res.ok && res.status === 404) notFound();
  const header = (
    <PageHeader
      icon="mail"
      title={t("crmEmail.page.title")}
      description={t("crmEmail.page.description")}
    />
  );
  if (!res.ok) {
    return (
      <div className="space-y-8">
        {header}
        <div className="rounded-2xl border border-dashed border-line-strong bg-surface">
          <ErrorState title={t("crmEmail.page.loadFailed")}>
            {t("crm.common.tryAgainLater")}
          </ErrorState>
        </div>
      </div>
    );
  }
  const overview = res.data;
  const canConnect = overview.sites.some((s) => s.canConnect);
  const review = canConnect
    ? await serverRead(
        `${ADMIN_CRM_EMAIL_API}/review${rc ? `?cursor=${encodeURIComponent(rc)}` : ""}`,
        CrmEmailReviewResponseSchema,
      )
    : null;
  const transportText =
    overview.transport === "off"
      ? t("crmEmail.transport.off")
      : overview.transport === "fake"
        ? t("crmEmail.transport.fake")
        : t("crmEmail.transport.live");
  return (
    <div className="space-y-6">
      {header}
      <p className="rounded-xl border border-line bg-surface-2/60 px-4 py-3 text-sm text-ink-2">
        {transportText}{" "}
        {overview.transport !== "off"
          ? overview.syncIntervalSeconds > 0
            ? t("crmEmail.transport.interval", {
                minutes: String(Math.max(1, Math.round(overview.syncIntervalSeconds / 60))),
              })
            : t("crmEmail.transport.noWorker")
          : null}
      </p>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
        {canConnect ? (
          <Panel key="connect" id="connect" title={t("crmEmail.connect.title")}>
            <ConnectMailbox overview={overview} />
          </Panel>
        ) : null}
        <Panel
          id="mailboxes"
          title={t("crmEmail.mailboxes.title")}
          className={canConnect ? undefined : "lg:col-span-2"}
        >
          <MailboxList mailboxes={overview.mailboxes} />
        </Panel>
      </div>
      {review ? (
        <Panel
          key="review"
          id="review"
          title={t("crmEmail.review.title")}
          description={t("crmEmail.review.description")}
        >
          {review.ok ? (
            <ReviewList
              key="list"
              data={review.data}
              t={t}
              date={DATE}
              olderHref={
                review.data.nextCursor
                  ? `/crm/email?rc=${encodeURIComponent(review.data.nextCursor)}#review`
                  : null
              }
            />
          ) : (
            <p key="failed" role="alert" className="text-sm text-danger">
              {t("crmEmail.page.loadFailed")}
            </p>
          )}
        </Panel>
      ) : null}
    </div>
  );
}
