/**
 * UI-1 (F-10): the overview's quick actions — the four things staff start most: write a page, add
 * a product, answer leads (with the number of new leads), plan a meeting. An action shows only when
 * the session opens its screen (RBAC-1a, the same rule as the menu); presentation only, the API
 * still decides on every route.
 */
import Link from "next/link";
import type { AdminScreenId } from "@dream/contracts";
import { formatNumber } from "../../lib/format";
import type { AdminLocale } from "../../lib/i18n/config";
import { getAdminLocale, getTranslator } from "../../lib/i18n/server";
import type { Translate } from "../../lib/i18n/types";
import { readOverview } from "../../lib/overview-data";
import { Icon, type IconKey } from "../icons";
import { IconTile, type TileTone } from "../ui";

interface QuickAction {
  /** dashboard.quickActions.<id>: the label and detail of the action. */
  id: "content" | "products" | "leads" | "meeting";
  href: string;
  icon: IconKey;
  tone: TileTone;
  screen: AdminScreenId;
}

const ACTIONS: readonly QuickAction[] = [
  { id: "content", href: "/content/new", icon: "content", tone: "petrol", screen: "content" },
  { id: "products", href: "/products/new", icon: "products", tone: "success", screen: "products" },
  { id: "leads", href: "/leads", icon: "inbox", tone: "amber", screen: "leads" },
  { id: "meeting", href: "/crm/calendar/new", icon: "calendar", tone: "neutral", screen: "crm" },
];

/** The actions the session's screens allow; undefined (an older API) hides none, like the menu. */
function allowed(screens: readonly AdminScreenId[] | undefined): readonly QuickAction[] {
  return screens ? ACTIONS.filter((a) => screens.includes(a.screen)) : ACTIONS;
}

export function QuickActions({
  t,
  screens,
  newLeads,
  locale = "en",
}: {
  t: Translate;
  screens?: readonly AdminScreenId[];
  /** The new leads over the sites the viewer reads; null while unknown (no count is shown). */
  newLeads?: number | null;
  locale?: AdminLocale;
}) {
  const actions = allowed(screens);
  if (actions.length === 0) return null;
  return (
    <section aria-labelledby="quick-title">
      <h2 id="quick-title" className="sr-only">
        {t("dashboard.quickActions.title")}
      </h2>
      <ul className="grid grid-cols-2 gap-3 sm:gap-5 xl:grid-cols-4">
        {actions.map((a) => {
          const count = a.id === "leads" && newLeads ? newLeads : 0;
          return (
            <li key={a.id}>
              <Link
                href={a.href}
                className="group flex h-full items-center gap-3 rounded-2xl border border-line bg-surface p-3 shadow-panel transition-[box-shadow,transform,border-color] duration-150 hover:-translate-y-0.5 hover:border-petrol/40 hover:shadow-hover motion-reduce:transition-none motion-reduce:hover:translate-y-0 sm:gap-4 sm:p-4"
              >
                <IconTile icon={a.icon} tone={a.tone} />
                <span className="min-w-0 flex-1">
                  <span className="block text-caption font-semibold leading-snug text-ink sm:text-sm">
                    {t(`dashboard.quickActions.${a.id}.label`)}
                  </span>
                  <span className="hidden truncate text-xs text-ink-3 sm:block">
                    {count > 0
                      ? t("dashboard.quickActions.leads.detailCount", {
                          count: formatNumber(count, locale),
                        })
                      : t(`dashboard.quickActions.${a.id}.detail`)}
                  </span>
                </span>
                {count > 0 ? (
                  <span className="tabular inline-flex h-6 min-w-6 shrink-0 items-center justify-center rounded-full bg-amber px-1.5 text-xs font-semibold text-amber-ink sm:hidden">
                    {formatNumber(count, locale)}
                  </span>
                ) : null}
                <Icon
                  name="arrow"
                  size={16}
                  className="hidden shrink-0 text-ink-3 transition-transform duration-150 group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-petrol sm:block"
                />
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** The quick actions with the new-lead count of the overview (streams in its own boundary). */
export async function QuickActionsLive({ screens }: { screens?: readonly AdminScreenId[] }) {
  const [res, t, locale] = await Promise.all([readOverview(), getTranslator(), getAdminLocale()]);
  const readable = res.ok ? res.data.sites.filter((s) => s.leads !== null) : [];
  const newLeads = readable.length
    ? readable.reduce((total, s) => total + (s.leads?.new ?? 0), 0)
    : null;
  return <QuickActions t={t} screens={screens} newLeads={newLeads} locale={locale} />;
}
