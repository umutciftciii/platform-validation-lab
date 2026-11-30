import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { EMAIL_SEND_POLICY_API, EmailSendPolicyResponseSchema } from "@dream/contracts";
import { PageHeader } from "../../../../components/catalog/parts";
import { SendPolicyEditor } from "../../../../components/owner/email-sending";
import { buttonStyles, ErrorState, Panel } from "../../../../components/ui";
import { getTranslator } from "../../../../lib/i18n/server";
import { serverRead } from "../../../../lib/server-api";
import { requireStaffSession } from "../../../../lib/server-session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return { title: t("owner.emailSending.title") };
}

/**
 * DP-391 (ADR-032 D24): System administration → E-mail sending. The API answers 404 to anyone
 * but the system owner, so for everyone else this route does not exist.
 */
export default async function EmailSendingPage() {
  await requireStaffSession();
  const t = await getTranslator();
  const res = await serverRead(EMAIL_SEND_POLICY_API, EmailSendPolicyResponseSchema);
  const back = { href: "/owner", label: t("owner.console.title") };
  if (!res.ok) {
    if (res.status === 404 || res.status === 403) notFound();
    return (
      <div className="space-y-8">
        <PageHeader icon="mail" title={t("owner.emailSending.title")} back={back} />
        <ErrorState title={t("owner.emailSending.loadError")}>
          {t("owner.console.loadErrorText")}
        </ErrorState>
      </div>
    );
  }
  return (
    <div className="space-y-6 sm:space-y-8">
      <PageHeader
        icon="mail"
        title={t("owner.emailSending.title")}
        description={t("owner.emailSending.description")}
        back={back}
      />
      <Panel id="policy" title={t("owner.emailSending.mode")}>
        <SendPolicyEditor policy={res.data} />
      </Panel>
      <p className="flex flex-wrap gap-2 text-xs text-ink-3">
        <span>
          {t("owner.emailSending.transport", {
            state: t(`owner.emailIntegrations.transportState.${res.data.transport}`),
          })}
        </span>
        <Link href="/owner/email-integrations" className={buttonStyles.ghost}>
          {t("owner.emailSending.toIntegrations")}
        </Link>
      </p>
    </div>
  );
}
