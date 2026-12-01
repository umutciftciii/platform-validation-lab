"use client";
/**
 * CRM-3 (ADR-032 D11): the sections of the CRM — overview, companies, people, calendar (CRM R1),
 * tasks (CRM R4) and e-mail — as one bar on top of every CRM page. Links, so each section has its
 * own address. DP-404 (ADR-034): the reminders moved to the console-wide notification center (the
 * bell in the top bar), so the CRM bar no longer has its own notifications section.
 */
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useT } from "../i18n/locale-provider";
import { Icon, type IconKey } from "../icons";
import { cx } from "../ui";

const SECTIONS: readonly {
  href: string;
  key: "overview" | "companies" | "people" | "calendar" | "tasks";
  icon: IconKey;
}[] = [
  { href: "/crm", key: "overview", icon: "overview" },
  { href: "/crm/companies", key: "companies", icon: "building" },
  { href: "/crm/people", key: "people", icon: "staff" },
  // CRM R1 (DP-351, ADR-032 D16): meetings planned ahead.
  { href: "/crm/calendar", key: "calendar", icon: "calendar" },
  // CRM R4 (DP-354, ADR-032 D19): follow-up tasks.
  { href: "/crm/tasks", key: "tasks", icon: "list" },
];

/**
 * CRM-6 (ADR-032 D15): `email` adds the e-mail integration as one more section, only while the
 * module is on and the user holds one of its permissions (session feature; the API decides too).
 */
export function CrmNav({ email = false }: { email?: boolean }) {
  const t = useT();
  const pathname = usePathname();
  const sections = [
    ...SECTIONS,
    ...(email ? [{ href: "/crm/email", key: "email" as const, icon: "mail" as const }] : []),
  ];
  return (
    <nav
      aria-label={t("crm.nav.label")}
      className="-mx-4 border-b border-line px-4 sm:mx-0 sm:px-0"
    >
      <ul className="-mb-px flex gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {sections.map((s) => {
          const active = s.href === "/crm" ? pathname === "/crm" : pathname.startsWith(`${s.href}`);
          return (
            <li key={s.key} className="shrink-0">
              <Link
                href={s.href}
                aria-current={active ? "page" : undefined}
                className={cx(
                  "inline-flex h-11 items-center gap-2 whitespace-nowrap border-b-2 px-3 text-sm font-medium transition-colors",
                  active
                    ? "border-petrol text-ink"
                    : "border-transparent text-ink-3 hover:border-line-strong hover:text-ink",
                )}
              >
                <Icon name={s.icon} size={16} />
                {s.key === "email" ? (
                  <span key="label">{t("crmEmail.nav")}</span>
                ) : s.key === "tasks" ? (
                  <span key="label">{t("crmTasks.nav")}</span>
                ) : (
                  <span key="label">{t(`crm.nav.${s.key}`)}</span>
                )}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
