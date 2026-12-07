/**
 * UI-1 (F-07, the part with data that exists today): today's summary in the overview's masthead —
 * new leads, overdue tasks and product masters waiting for review, each a chip that opens its
 * list. Only figures the viewer reads are shown (a module read nowhere, or a failed read, leaves
 * its chip out); the masthead without any chip looks as before.
 */
import Link from "next/link";
import type { OverviewSite } from "@dream/contracts";
import { getTranslator } from "../../lib/i18n/server";
import { readOverview, readReviewQueue } from "../../lib/overview-data";
import { Icon, type IconKey } from "../icons";
import { cx } from "../ui";

interface Chip {
  id: "newLeads" | "overdueTasks" | "review";
  href: string;
  icon: IconKey;
  count: number;
}

export async function MastheadSummary() {
  const [overview, queue, t] = await Promise.all([
    readOverview(),
    readReviewQueue(),
    getTranslator(),
  ]);
  const chips: Chip[] = [];
  if (overview.ok) {
    const sum = (block: "leads" | "crm", f: (s: OverviewSite) => number) => {
      const readable = overview.data.sites.filter((s) => s[block] !== null);
      return readable.length ? readable.reduce((total, s) => total + f(s), 0) : null;
    };
    const newLeads = sum("leads", (s) => s.leads?.new ?? 0);
    if (newLeads !== null)
      chips.push({ id: "newLeads", href: "/leads", icon: "inbox", count: newLeads });
    const overdue = sum("crm", (s) => s.crm?.overdueTasks ?? 0);
    if (overdue !== null)
      chips.push({ id: "overdueTasks", href: "/crm/tasks", icon: "alert", count: overdue });
  }
  if (queue.ok) {
    chips.push({
      id: "review",
      href: "/products/review",
      icon: "products",
      count: queue.data.total,
    });
  }
  if (chips.length === 0) return null;
  return (
    <ul className="mt-4 flex flex-wrap gap-2" aria-label={t("dashboard.overview.summary")}>
      {chips.map((c) => (
        <li key={c.id}>
          <Link
            href={c.href}
            className={cx(
              "inline-flex h-8 items-center gap-2 rounded-full px-3 text-xs font-semibold ring-1 ring-inset transition-colors duration-150",
              c.count > 0 && c.id !== "review"
                ? "bg-amber/20 text-white ring-amber/50 hover:bg-amber/30"
                : "bg-white/8 text-rail-ink ring-white/15 hover:bg-white/15",
            )}
          >
            <Icon name={c.icon} size={14} />
            <span className="tabular">
              {t(`dashboard.overview.chips.${c.id}`, { count: c.count })}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
