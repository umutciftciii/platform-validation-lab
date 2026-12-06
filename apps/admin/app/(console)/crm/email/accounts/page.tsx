import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ADMIN_CRM_EMAIL_API, CrmEmailOverviewResponseSchema } from "@dream/contracts";
import { PageHeader } from "../../../../../components/catalog/parts";
import { ConnectMailbox, MailboxList } from "../../../../../components/crm/email-mailboxes";
import { SetupPanel } from "../../../../../components/crm/email-parts";
import { EmailTabs } from "../../../../../components/crm/email-tabs";
import { ErrorState, Panel, StatusPill } from "../../../../../components/ui";
import { getTranslator } from "../../../../../lib/i18n/server";
import { serverRead } from "../../../../../lib/server-api";
import { requireStaffSession } from "../../../../../lib/server-session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return { title: `${t("crmEmail.tabs.accounts")} · ${t("crmEmail.client.title")}` };
}

/**
 * CRM-EMAIL-UX (ADR-032 D26): CRM → E-mail → Accounts (formerly E-mail settings, DP-391):
 * connecting an account (Gmail / Microsoft 365 / IMAP-SMTP with its connection test, the history
 * period of the first scan), the connected accounts with their connection, synchronisation and
 * quota state, authorise again / disconnect. Connecting a mailbox is `mailbox:connect`; the
 * platform's set-up (providers, encryption, send policy) is the system owner's Settings tab and is
 * not shown here — staff only read whether connecting is available.
 */
export default async function EmailAccountsPage() {
  const session = await requireStaffSession();
  if (session.features?.emailTracking !== true) notFound();
  const isOwner = session.isSystemOwner === true;
  const t = await getTranslator();
  const tabs = <EmailTabs current="accounts" t={t} isOwner={isOwner} moduleOn />;
  const res = await serverRead(ADMIN_CRM_EMAIL_API, CrmEmailOverviewResponseSchema);
  if (!res.ok && res.status === 404) notFound();
  if (!res.ok) {
    return (
      <div className="space-y-6">
        <PageHeader icon="mail" title={t("crmEmail.client.title")} />
        {tabs}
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
  return (
    <div className="space-y-6">
      <PageHeader icon="mail" title={t("crmEmail.client.title")} />
      {tabs}
      <dl className="grid grid-cols-1 gap-3 rounded-xl border border-line bg-surface-2/60 px-4 py-3 text-sm md:grid-cols-2">
        <div>
          <dt className="sr-only">{t("owner.emailIntegrations.transport")}</dt>
          <dd className="text-ink-2">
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
          </dd>
        </div>
        <div>
          <dt className="text-xs font-medium text-ink-3">{t("crmEmail.settings.sending")}</dt>
          <dd className="mt-1 flex flex-wrap items-center gap-2 text-ink-2">
            <StatusPill tone={overview.setup.sendMode === "LIVE" ? "success" : "amber"}>
              {t(`owner.emailSending.modes.${overview.setup.sendMode}`)}
            </StatusPill>
            <span className="text-xs">
              {overview.setup.sendMode === "LIVE"
                ? t("crmEmail.settings.sendingLive")
                : t("crmEmail.settings.sendingTest")}
            </span>
            {overview.setup.canManageSetup ? (
              <Link
                key="policy"
                href="/crm/email/configuration#sending"
                className="text-xs font-medium underline underline-offset-2"
              >
                {t("crmEmail.settings.sendingPolicy")}
              </Link>
            ) : null}
          </dd>
        </div>
      </dl>
      {!overview.setup.ready ? (
        <Panel key="setup" id="setup" title={t("crmEmail.setup.title")}>
          <SetupPanel overview={overview} t={t} />
        </Panel>
      ) : null}
      <section id="accounts" aria-labelledby="accounts-title" className="space-y-3">
        <h2 id="accounts-title" className="sr-only">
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
    </div>
  );
}
