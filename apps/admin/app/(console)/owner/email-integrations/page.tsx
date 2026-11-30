import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { EMAIL_INTEGRATIONS_API, EmailIntegrationsResponseSchema } from "@dream/contracts";
import { PageHeader } from "../../../../components/catalog/parts";
import { ProviderCard, RedirectUri } from "../../../../components/owner/email-integrations";
import { ErrorState, Panel, StatusPill, buttonStyles } from "../../../../components/ui";
import { getTranslator } from "../../../../lib/i18n/server";
import { serverRead } from "../../../../lib/server-api";
import { requireStaffSession } from "../../../../lib/server-session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return { title: t("owner.emailIntegrations.title") };
}

/**
 * EMAIL-SETUP E1 (DP-368, ADR-032 D20): System administration → E-mail integrations. The API
 * answers 404 to anyone but the system owner, so for everyone else this route does not exist.
 * The deployment's state (transport, keyring, module switch, environment problems), the redirect
 * URI to register, and one card per provider.
 */
export default async function EmailIntegrationsPage() {
  await requireStaffSession();
  const t = await getTranslator();
  const res = await serverRead(EMAIL_INTEGRATIONS_API, EmailIntegrationsResponseSchema);
  const back = { href: "/owner", label: t("owner.console.title") };
  if (!res.ok) {
    if (res.status === 404 || res.status === 403) notFound();
    return (
      <div className="space-y-8">
        <PageHeader icon="mail" title={t("owner.emailIntegrations.title")} back={back} />
        <ErrorState title={t("owner.emailIntegrations.loadError")}>
          {t("owner.console.loadErrorText")}
        </ErrorState>
      </div>
    );
  }
  const d = res.data;
  return (
    <div className="space-y-6 sm:space-y-8">
      <PageHeader
        icon="mail"
        title={t("owner.emailIntegrations.title")}
        description={t("owner.emailIntegrations.description")}
        back={back}
      />
      <Panel id="deployment" title={t("owner.emailIntegrations.deployment")}>
        <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-ink-3">{t("owner.emailIntegrations.transport")}</dt>
            <dd className="mt-1">
              <StatusPill tone={d.transport === "live" ? "success" : "amber"}>
                {t(`owner.emailIntegrations.transportState.${d.transport}`)}
              </StatusPill>
            </dd>
          </div>
          <div>
            <dt className="text-ink-3">{t("owner.emailIntegrations.keyring")}</dt>
            <dd className="mt-1">
              <StatusPill tone={d.keyringReady ? "success" : "danger"}>
                {d.keyringReady
                  ? t("owner.emailIntegrations.keyringReady")
                  : t("owner.emailIntegrations.keyringNotReady")}
              </StatusPill>
            </dd>
          </div>
          <div>
            <dt className="text-ink-3">{t("owner.emailIntegrations.module")}</dt>
            <dd className="mt-1 flex flex-wrap items-center gap-2">
              <StatusPill tone={d.moduleEnabled ? "success" : "neutral"}>
                {d.moduleEnabled
                  ? t("owner.emailIntegrations.moduleOn")
                  : t("owner.emailIntegrations.moduleOff")}
              </StatusPill>
              <Link href="/owner#platform-modules" className="text-xs underline underline-offset-2">
                {t("owner.emailIntegrations.moduleLink")}
              </Link>
            </dd>
          </div>
        </dl>
        <p className="mt-4 text-xs text-ink-3">{t("owner.emailIntegrations.environmentNote")}</p>
        {d.setupProblems.length ? (
          <ul
            key="problems"
            role="alert"
            className="mt-3 list-disc space-y-1 pl-5 text-sm text-danger"
          >
            {d.setupProblems.map((p) => (
              <li key={`${p.code}-${p.variable}`}>
                {t(`crmEmail.setup.problem.${p.code}`, { variable: p.variable })}
              </li>
            ))}
          </ul>
        ) : null}
      </Panel>
      <Panel
        id="redirect"
        title={t("owner.emailIntegrations.redirect")}
        description={t("owner.emailIntegrations.redirectText")}
      >
        <RedirectUri uri={d.redirectUri} />
        {d.redirectLocalhostHost ? (
          <p
            key="localhost"
            role="alert"
            className="mt-3 rounded-lg border border-amber/40 bg-amber-soft px-3 py-2 text-sm text-ink"
          >
            {t("crmEmail.setup.localhostWarning", { host: d.redirectLocalhostHost })}
          </p>
        ) : null}
      </Panel>
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        {d.providers.map((p) => (
          <Panel
            key={p.provider}
            id={`provider-${p.provider.toLowerCase()}`}
            title={t(`owner.emailIntegrations.provider.${p.provider}`)}
            description={t(`owner.emailIntegrations.providerText.${p.provider}`)}
          >
            <ProviderCard state={p} transport={d.transport} keyringReady={d.keyringReady} />
          </Panel>
        ))}
      </div>
      <p className="text-xs text-ink-3">
        <Link href="/crm/email/settings" className={buttonStyles.ghost}>
          {t("owner.emailIntegrations.toCrm")}
        </Link>
        <Link key="sending" href="/owner/email-sending" className={buttonStyles.ghost}>
          {t("nav.items.emailSending.label")}
        </Link>
      </p>
    </div>
  );
}
