/**
 * UI-1 (F-10): the overview's quick actions — the four things staff start most: write a page, add
 * a product, answer leads (with the number of new leads), plan a meeting. An action shows only when
 * the session opens its screen (RBAC-1a, the same rule as the menu) and, for the three that create
 * something, when the viewer may create it (DP-489: the screens' own capabilities, see
 * readCreateCapabilities; unknown = hidden). Presentation only, the API still decides on every
 * route.
 */
import Link from "next/link";
import type { AdminScreenId } from "@dream/contracts";
import { formatNumber } from "../../lib/format";
import type { AdminLocale } from "../../lib/i18n/config";
import { getAdminLocale, getTranslator } from "../../lib/i18n/server";
import type { Translate } from "../../lib/i18n/types";
import {
  type CreateCapabilities,
  readCreateCapabilities,
  readOverview,
} from "../../lib/overview-data";
import { Icon, type IconKey } from "../icons";
import { IconTile, type TileTone } from "../ui";

interface QuickAction {
  /** dashboard.quickActions.<id>: the label and detail of the action. */
  id: "content" | "products" | "leads" | "meeting";
  href: string;
  icon: IconKey;
  tone: TileTone;
  screen: AdminScreenId;
  /** The capability creating needs; none for an action that only opens a screen. */
  creates?: keyof CreateCapabilities;
}

const ACTIONS: readonly QuickAction[] = [
  {
    id: "content",
    href: "/content/new",
    icon: "content",
    tone: "petrol",
    screen: "content",
    creates: "content",
  },
  {
    id: "products",
    href: "/products/new",
    icon: "products",
    tone: "success",
    screen: "products",
    creates: "products",
  },
  { id: "leads", href: "/leads", icon: "inbox", tone: "amber", screen: "leads" },
  {
    id: "meeting",
    href: "/crm/calendar/new",
    icon: "calendar",
    tone: "neutral",
    screen: "crm",
    creates: "meeting",
  },
];

/**
 * The actions the session's screens allow (undefined, an older API, hides none, like the menu)
 * and, for those that create, the viewer's capabilities allow (undefined: not known, hidden).
 */
function allowed(
  screens: readonly AdminScreenId[] | undefined,
  can: CreateCapabilities | undefined,
): readonly QuickAction[] {
  return ACTIONS.filter(
    (a) => (!screens || screens.includes(a.screen)) && (!a.creates || can?.[a.creates] === true),
  );
}

export function QuickActions({
  t,
  screens,
  can,
  newLeads,
  locale = "en",
}: {
  t: Translate;
  screens?: readonly AdminScreenId[];
  /** What the viewer may create (DP-489); undefined hides the actions that create. */
  can?: CreateCapabilities;
  /** The new leads over the sites the viewer reads; null while unknown (no count is shown). */
  newLeads?: number | null;
  locale?: AdminLocale;
}) {
  const actions = allowed(screens, can);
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

/**
 * The quick actions with the viewer's capabilities and the new-lead count of the overview (streams
 * in its own boundary).
 */
export async function QuickActionsLive({ screens }: { screens?: readonly AdminScreenId[] }) {
  const [res, can, t, locale] = await Promise.all([
    readOverview(),
    readCreateCapabilities(screens),
    getTranslator(),
    getAdminLocale(),
  ]);
  const readable = res.ok ? res.data.sites.filter((s) => s.leads !== null) : [];
  const newLeads = readable.length
    ? readable.reduce((total, s) => total + (s.leads?.new ?? 0), 0)
    : null;
  return <QuickActions t={t} screens={screens} can={can} newLeads={newLeads} locale={locale} />;
}

/**
 * DP-489: the masthead's "Write a page" button, only for a viewer who may create a page (content:
 * edit on a site, the same capability as the "New page" button of the content screen).
 */
export async function WritePageButton({ screens }: { screens?: readonly AdminScreenId[] }) {
  const [can, t] = await Promise.all([readCreateCapabilities(screens), getTranslator()]);
  if (!can.content) return null;
  return (
    <Link
      href="/content"
      className="inline-flex h-control w-fit shrink-0 select-none items-center justify-center gap-2 rounded-lg bg-white px-4 text-sm font-semibold text-[#0b1b2e] shadow-[0_1px_2px_rgb(0_0_0/0.2)] transition-[background-color,transform] duration-150 ease-out-soft hover:bg-[#e3ecf3] active:translate-y-px"
    >
      <Icon name="plus" size={17} />
      {t("dashboard.overview.writePage")}
    </Link>
  );
}
