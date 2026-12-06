import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  EMAIL_INTEGRATIONS_API,
  EMAIL_KEYRING_API,
  EMAIL_SEND_POLICY_API,
  EmailIntegrationsResponseSchema,
  EmailKeyringStatusSchema,
  EmailSendPolicyResponseSchema,
  type EmailIntegrationProviderState,
  type EmailIntegrationsResponse,
} from "@dream/contracts";
import { PageHeader } from "../../../../../components/catalog/parts";
import { KeyringPanel } from "../../../../../components/crm/email-keyring";
import { EmailTabs } from "../../../../../components/crm/email-tabs";
import { ProviderCard, RedirectUri } from "../../../../../components/owner/email-integrations";
import { SendPolicyEditor } from "../../../../../components/owner/email-sending";
import { ErrorState, Panel, StatusPill } from "../../../../../components/ui";
import {
  keyringSetupState,
  SETUP_TONE,
  type SetupState,
} from "../../../../../lib/email-setup-state";
import { getTranslator } from "../../../../../lib/i18n/server";
import type { Translate } from "../../../../../lib/i18n/types";
import { serverRead } from "../../../../../lib/server-api";
import { requireStaffSession } from "../../../../../lib/server-session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return { title: `${t("crmEmail.tabs.settings")} · ${t("crmEmail.client.title")}` };
}

function transportState(d: EmailIntegrationsResponse): SetupState {
  if (d.setupProblems.length) return "error";
  return d.transport === "off" ? "notConnected" : "ready";
}

function providerState(p: EmailIntegrationProviderState, d: EmailIntegrationsResponse): SetupState {
  if (p.problems.length) return "error";
  if (d.transport !== "live") return p.source === "none" ? "notConnected" : "ready";
  return p.configured ? "ready" : "missing";
}

function Step({
  n,
  title,
  state,
  text,
  href,
  t,
}: {
  n: number;
  title: string;
  state: SetupState;
  text: string;
  href: string;
  t: Translate;
}) {
  return (
    <li className="flex flex-col gap-1 border-t border-line py-3 first:border-t-0 sm:flex-row sm:items-center sm:gap-4">
      <span className="flex min-w-0 flex-1 items-start gap-3">
        <span
          aria-hidden
          className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-surface-2 text-xs font-semibold text-ink-2"
        >
          {n}
        </span>
        <span className="min-w-0">
          <a href={href} className="font-medium text-ink underline-offset-2 hover:underline">
            {title}
          </a>
          <span className="block text-xs text-ink-3">{text}</span>
        </span>
      </span>
      <span className="pl-9 sm:pl-0">
        <StatusPill tone={SETUP_TONE[state]}>
          {t(`crmEmail.configuration.state.${state}`)}
        </StatusPill>
      </span>
    </li>
  );
}

/**
 * CRM-EMAIL-UX (ADR-032 D26): CRM → E-mail → Settings, the system owner's single place for the
 * platform's e-mail set-up — formerly System administration → E-mail integrations and → E-mail
 * sending, plus the set-up block of E-mail settings:
 *
 * 1. Set-up steps: each with Ready / Missing / Faulty / Not connected and a link to its section.
 * 2. Encryption: the keyring (state, versions, check, first set-up, rotation, roll-back).
 * 3. Providers: the redirect URI and the Google / Microsoft OAuth applications (save, diagnosis).
 * 4. Sending: the send policy (test mode by default; live is the owner's explicit decision).
 * 5. Diagnosis: the deployment's transport, module switch and environment problems.
 *
 * The owner APIs answer 404 to anyone else, so for staff this page does not exist. Not behind the
 * module switch: the owner prepares the set-up before switching `email_tracking` on.
 */
export default async function EmailConfigurationPage() {
  const session = await requireStaffSession();
  if (session.isSystemOwner !== true) notFound();
  const t = await getTranslator();
  const moduleOn = session.features?.emailTracking === true;
  const [integ, policy, keyring] = await Promise.all([
    serverRead(EMAIL_INTEGRATIONS_API, EmailIntegrationsResponseSchema),
    serverRead(EMAIL_SEND_POLICY_API, EmailSendPolicyResponseSchema),
    serverRead(EMAIL_KEYRING_API, EmailKeyringStatusSchema),
  ]);
  const header = (
    <>
      <PageHeader icon="mail" title={t("crmEmail.client.title")} />
      <EmailTabs current="settings" t={t} isOwner moduleOn={moduleOn} />
    </>
  );
  if (!integ.ok || !policy.ok || !keyring.ok) {
    if ([integ, policy, keyring].some((r) => !r.ok && (r.status === 404 || r.status === 403))) {
      notFound();
    }
    return (
      <div className="space-y-6">
        {header}
        <ErrorState title={t("crmEmail.configuration.loadError")}>
          {t("owner.console.loadErrorText")}
        </ErrorState>
      </div>
    );
  }
  const d = integ.data;
  const k = keyring.data;
  const steps: { id: string; title: string; state: SetupState; text: string }[] = [
    {
      id: "encryption",
      title: t("crmEmail.configuration.steps.encryption"),
      state: keyringSetupState(k),
      text: t("crmEmail.configuration.steps.encryptionText"),
    },
    {
      id: "diagnostics",
      title: t("crmEmail.configuration.steps.transport"),
      state: transportState(d),
      text: t(`owner.emailIntegrations.transportState.${d.transport}`),
    },
    ...d.providers.map((p) => ({
      id: `provider-${p.provider.toLowerCase()}`,
      title: t(`owner.emailIntegrations.provider.${p.provider}`),
      state: providerState(p, d),
      text: t(`owner.emailIntegrations.source.${p.source}`),
    })),
    {
      id: "diagnostics",
      title: t("crmEmail.configuration.steps.module"),
      state: (d.moduleEnabled ? "ready" : "notConnected") as SetupState,
      text: d.moduleEnabled
        ? t("owner.emailIntegrations.moduleOn")
        : t("owner.emailIntegrations.moduleOff"),
    },
    {
      id: "sending",
      title: t("crmEmail.configuration.steps.sending"),
      state: "ready" as SetupState,
      text: t(`owner.emailSending.modes.${policy.data.mode}`),
    },
  ];
  return (
    <div className="space-y-6 sm:space-y-8">
      {header}
      <Panel
        id="steps"
        title={t("crmEmail.configuration.stepsTitle")}
        description={t("crmEmail.configuration.stepsText")}
      >
        <ol>
          {steps.map((s, i) => (
            <Step
              key={`${s.id}-${i}`}
              n={i + 1}
              title={s.title}
              state={s.state}
              text={s.text}
              href={`#${s.id}`}
              t={t}
            />
          ))}
        </ol>
        <p className="mt-2 text-xs text-ink-3">{t("crmEmail.configuration.imapNote")}</p>
      </Panel>

      <Panel id="encryption" title={t("crmEmail.configuration.encryption")}>
        <KeyringPanel status={k} />
      </Panel>

      <section id="providers" aria-labelledby="providers-title" className="space-y-4">
        <h2 id="providers-title" className="text-base font-semibold text-ink">
          {t("crmEmail.configuration.providers")}
        </h2>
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
        {d.transport !== "live" ? (
          <p
            key="notlive"
            className="rounded-lg border border-line bg-surface-2/60 px-3 py-2 text-sm text-ink-2"
          >
            {t("crmEmail.configuration.notLive")}
          </p>
        ) : null}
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
      </section>

      <Panel
        id="sending"
        title={t("crmEmail.configuration.sending")}
        description={t("owner.emailSending.description")}
      >
        <SendPolicyEditor policy={policy.data} />
      </Panel>

      <Panel id="diagnostics" title={t("crmEmail.configuration.diagnostics")}>
        <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-ink-3">{t("owner.emailIntegrations.transport")}</dt>
            <dd className="mt-1">
              <StatusPill tone={SETUP_TONE[transportState(d)]}>
                {t(`owner.emailIntegrations.transportState.${d.transport}`)}
              </StatusPill>
            </dd>
          </div>
          <div>
            <dt className="text-ink-3">{t("owner.emailIntegrations.keyring")}</dt>
            <dd className="mt-1">
              <StatusPill tone={SETUP_TONE[keyringSetupState(k)]}>
                {t(`crmEmail.configuration.state.${keyringSetupState(k)}`)}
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
        {d.transport === "off" ? (
          <p key="off" className="mt-4 text-sm text-ink-2">
            {t("crmEmail.configuration.transportOff")}
          </p>
        ) : null}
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
        <p className="mt-4 text-xs text-ink-3">{t("owner.emailIntegrations.environmentNote")}</p>
      </Panel>
    </div>
  );
}
