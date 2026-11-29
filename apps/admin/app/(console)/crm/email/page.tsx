import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  ADMIN_CRM_EMAIL_API,
  CrmEmailFolderResponseSchema,
  CrmEmailOutboxResponseSchema,
  CrmEmailOverviewResponseSchema,
  CrmEmailReviewResponseSchema,
} from "@dream/contracts";
import { PageHeader } from "../../../../components/catalog/parts";
import { ConnectMailbox, MailboxList } from "../../../../components/crm/email-mailboxes";
import { OutboxList } from "../../../../components/crm/email-outbox";
import { FolderList, ReviewList, SetupPanel } from "../../../../components/crm/email-parts";
import { ViewTabs } from "../../../../components/crm/view-tabs";
import { Icon } from "../../../../components/icons";
import { buttonStyles, ErrorState, Panel } from "../../../../components/ui";
import { ADMIN_TIME_ZONE } from "../../../../lib/i18n/config";
import { dateTimeFormat } from "../../../../lib/i18n/format";
import { getAdminLocale, getTranslator } from "../../../../lib/i18n/server";
import { serverRead } from "../../../../lib/server-api";
import { requireStaffSession } from "../../../../lib/server-session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return { title: t("crmEmail.page.title") };
}

const VIEWS = ["inbox", "sent", "review", "outbox"] as const;
type View = (typeof VIEWS)[number];

/**
 * CRM-6 (ADR-032 D15): the e-mail integration — connect a mailbox (Gmail / Google Workspace or
 * Microsoft 365), the mailboxes with their status, last successful sync and last error, and the
 * review list of e-mails waiting for a link. 404 while the system owner keeps the module off.
 *
 * CRM R3 (ADR-032 D18): the deployment's set-up (told apart from the module switch), the owner's
 * Inbox and Sent folders, the review list, the sends with their state and retry, and "New e-mail".
 * EMAIL-SETUP E1 (ADR-032 D20): "My accounts" (connect with Gmail / Microsoft 365, the connected
 * accounts, authorise again, disconnect); the set-up panel words the state for staff and shows the
 * technical detail only to the system owner; the Inbox lists received mail linked or not.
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
  if (!res.ok) {
    return (
      <div className="space-y-8">
        <PageHeader
          icon="mail"
          title={t("crmEmail.page.title")}
          description={t("crmEmail.page.description")}
        />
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
  const hasMine = overview.mailboxes.some((m) => m.mine);
  const rawView = query["view"];
  const view: View =
    typeof rawView === "string" && (VIEWS as readonly string[]).includes(rawView)
      ? (rawView as View)
      : hasMine
        ? "inbox"
        : "review";
  const cursorQuery = rc ? `?cursor=${encodeURIComponent(rc)}` : "";
  const [folder, review, outbox] = canConnect
    ? await Promise.all([
        view === "inbox" || view === "sent"
          ? serverRead(
              `${ADMIN_CRM_EMAIL_API}/folders/${view}${cursorQuery}`,
              CrmEmailFolderResponseSchema,
            )
          : Promise.resolve(null),
        view === "review"
          ? serverRead(`${ADMIN_CRM_EMAIL_API}/review${cursorQuery}`, CrmEmailReviewResponseSchema)
          : Promise.resolve(null),
        view === "outbox"
          ? serverRead(`${ADMIN_CRM_EMAIL_API}/outbox`, CrmEmailOutboxResponseSchema)
          : Promise.resolve(null),
      ])
    : [null, null, null];
  const transportText =
    overview.transport === "off"
      ? overview.setup.canManageSetup
        ? t("crmEmail.transport.off")
        : t("crmEmail.transport.offStaff")
      : overview.setup.problems.length
        ? t("crmEmail.transport.misconfigured")
        : overview.transport === "fake"
          ? t("crmEmail.transport.fake")
          : t("crmEmail.transport.live");
  const href = (v: View) => `/crm/email?view=${v}#views`;
  const older = (cursor: string | null) =>
    cursor ? `/crm/email?view=${view}&rc=${encodeURIComponent(cursor)}#views` : null;
  return (
    <div className="space-y-6">
      <PageHeader
        icon="mail"
        title={t("crmEmail.page.title")}
        description={t("crmEmail.page.description")}
        actions={
          canConnect && hasMine ? (
            <Link key="new" href="/crm/email/compose" className={buttonStyles.primary}>
              <Icon name="mail" size={16} />
              <span>{t("crmEmail.folders.newEmail")}</span>
            </Link>
          ) : undefined
        }
      />
      <p className="rounded-xl border border-line bg-surface-2/60 px-4 py-3 text-sm text-ink-2">
        <span>{transportText}</span>
        {overview.transport !== "off" && overview.setup.problems.length === 0 ? (
          <span key="interval">
            {" "}
            {overview.syncIntervalSeconds > 0
              ? t("crmEmail.transport.interval", {
                  minutes: String(Math.max(1, Math.round(overview.syncIntervalSeconds / 60))),
                })
              : t("crmEmail.transport.noWorker")}
          </span>
        ) : null}
      </p>
      {overview.failedSends > 0 ? (
        <p
          key="failed"
          role="status"
          className="rounded-xl bg-danger-soft px-4 py-3 text-sm text-danger ring-1 ring-inset ring-danger/25"
        >
          <span>{t("crmEmail.outbox.failedCount", { count: overview.failedSends })}</span>
          <span>{" · "}</span>
          <Link href={href("outbox")} className="font-medium underline underline-offset-2">
            {t("crmEmail.compose.toOutbox")}
          </Link>
        </p>
      ) : null}
      {!overview.setup.ready ? (
        <Panel key="setup" id="setup" title={t("crmEmail.setup.title")}>
          <SetupPanel overview={overview} t={t} />
        </Panel>
      ) : null}
      <section id="accounts" aria-labelledby="accounts-title" className="space-y-3">
        <h2 id="accounts-title" className="text-base font-semibold text-ink">
          {t("crmEmail.accounts.title")}
        </h2>
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
          {canConnect ? (
            <Panel key="connect" id="connect" title={t("crmEmail.connect.title")}>
              <ConnectMailbox overview={overview} />
            </Panel>
          ) : null}
          <Panel
            id="mailboxes"
            title={
              overview.mailboxes.some((m) => !m.mine)
                ? t("crmEmail.mailboxes.title")
                : t("crmEmail.mailboxes.titleMine")
            }
            className={canConnect ? undefined : "lg:col-span-2"}
          >
            <MailboxList mailboxes={overview.mailboxes} />
          </Panel>
        </div>
      </section>
      {canConnect ? (
        <div key="views" id="views" className="space-y-4">
          <ViewTabs
            label={t("crmEmail.folders.label")}
            active={view}
            href={href}
            tabs={[
              { key: "inbox", label: t("crmEmail.folders.inbox") },
              { key: "sent", label: t("crmEmail.folders.sent") },
              { key: "review", label: t("crmEmail.folders.review"), count: overview.reviewCount },
              { key: "outbox", label: t("crmEmail.folders.outbox"), count: overview.failedSends },
            ]}
          />
          {view === "inbox" || view === "sent" ? (
            <Panel
              key={view}
              id={view}
              title={view === "inbox" ? t("crmEmail.folders.inbox") : t("crmEmail.folders.sent")}
              description={
                view === "inbox" ? t("crmEmail.folders.inboxText") : t("crmEmail.folders.sentText")
              }
            >
              {folder?.ok ? (
                <FolderList
                  key="list"
                  data={folder.data}
                  t={t}
                  date={DATE}
                  olderHref={older(folder.data.nextCursor)}
                />
              ) : (
                <p key="failed" role="alert" className="text-sm text-danger">
                  {t("crmEmail.page.loadFailed")}
                </p>
              )}
            </Panel>
          ) : null}
          {view === "review" ? (
            <Panel
              key="review"
              id="review"
              title={t("crmEmail.review.title")}
              description={t("crmEmail.review.description")}
            >
              {review?.ok ? (
                <ReviewList
                  key="list"
                  data={review.data}
                  t={t}
                  date={DATE}
                  olderHref={older(review.data.nextCursor)}
                />
              ) : (
                <p key="failed" role="alert" className="text-sm text-danger">
                  {t("crmEmail.page.loadFailed")}
                </p>
              )}
            </Panel>
          ) : null}
          {view === "outbox" ? (
            <Panel
              key="outbox"
              id="outbox"
              title={t("crmEmail.outbox.title")}
              description={t("crmEmail.outbox.description")}
            >
              {outbox?.ok ? (
                <OutboxList key="list" items={outbox.data.items} />
              ) : (
                <p key="failed" role="alert" className="text-sm text-danger">
                  {t("crmEmail.page.loadFailed")}
                </p>
              )}
            </Panel>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
