import Link from "next/link";
import type { Translate } from "../../lib/i18n/types";
import { cx } from "../ui";

/**
 * CRM-EMAIL-UX (ADR-032 D26): the four parts of CRM → E-mail. Inbox (received, To link), Sent
 * (sent, Outbox, compose), Accounts (connecting and the connected mailboxes) and Settings (the
 * platform set-up: encryption, providers, send policy, diagnosis) — Settings for the system
 * owner only. While the module is off only the owner reaches anything here, and only Settings.
 */
export const EMAIL_TABS = [
  { id: "inbox", href: "/crm/email/inbox" },
  { id: "sent", href: "/crm/email/sent" },
  { id: "accounts", href: "/crm/email/accounts" },
  { id: "settings", href: "/crm/email/configuration" },
] as const;
export type EmailTab = (typeof EMAIL_TABS)[number]["id"];

export function emailTabsFor(isOwner: boolean, moduleOn: boolean): EmailTab[] {
  return EMAIL_TABS.map((x) => x.id).filter((id) => (id === "settings" ? isOwner : moduleOn));
}

export function EmailTabs({
  current,
  t,
  isOwner,
  moduleOn,
}: {
  current: EmailTab;
  t: Translate;
  isOwner: boolean;
  moduleOn: boolean;
}) {
  const shown = emailTabsFor(isOwner, moduleOn);
  if (shown.length < 2 && shown[0] === current) return null;
  return (
    <nav
      aria-label={t("crmEmail.tabs.label")}
      className="flex overflow-x-auto border-b border-line sm:gap-1"
    >
      {EMAIL_TABS.filter((x) => shown.includes(x.id)).map((x) => (
        <Link
          key={x.id}
          href={x.href}
          aria-current={x.id === current ? "page" : undefined}
          className={cx(
            "-mb-px shrink-0 whitespace-nowrap border-b-2 px-2 py-2 text-sm font-medium sm:px-3",
            x.id === current
              ? "border-petrol text-petrol-strong"
              : "border-transparent text-ink-2 hover:text-ink",
          )}
        >
          {t(`crmEmail.tabs.${x.id}`)}
        </Link>
      ))}
    </nav>
  );
}
