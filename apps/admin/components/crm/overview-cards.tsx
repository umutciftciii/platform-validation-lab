/**
 * UX-SCALE-2 (DP-505): the parts of the compact CRM dashboard — a small figure tile (a count that
 * opens its filtered list), the footer of a card (its total and "Show all") and one activity
 * entry on one or two lines (type, headline, when, who, and its company or person). The full
 * entry with its text stays on the company's and the person's timeline.
 */
import Link from "next/link";
import type { CrmTimelineItem } from "@dream/contracts";
import type { Translate } from "../../lib/i18n/types";
import { Icon, type IconKey } from "../icons";
import { cx, StatusPill } from "../ui";
import { headline, TONE } from "./timeline";

export function FigureTile({
  href,
  icon,
  label,
  value,
  hint,
  warn = false,
}: {
  href: string;
  icon: IconKey;
  label: string;
  value: number;
  hint?: string;
  /** Amber when the value is not zero (overdue work). */
  warn?: boolean;
}) {
  return (
    <Link
      href={href}
      className="group flex h-full items-center gap-3 rounded-xl border border-line bg-surface px-3 py-2.5 shadow-panel transition-colors hover:border-petrol/40 hover:bg-surface-2"
    >
      <span
        className={cx(
          "inline-flex size-8 shrink-0 items-center justify-center rounded-lg ring-1 ring-inset",
          warn && value > 0
            ? "bg-amber-soft text-amber-ink ring-amber/30"
            : "bg-petrol-soft text-petrol-strong ring-petrol/25",
        )}
      >
        <Icon name={icon} size={16} />
      </span>
      <span className="min-w-0">
        <span className="block text-lg font-semibold leading-tight tabular-nums text-ink">
          {value}
        </span>
        <span className="block truncate text-xs text-ink-3 group-hover:text-ink-2" title={hint}>
          {label}
        </span>
      </span>
    </Link>
  );
}

/** A card's footer: what the card counts in all, and the link to the full list. */
export function CardFooter({ total, href, t }: { total: string; href?: string; t: Translate }) {
  return (
    <>
      <span className="tabular-nums">{total}</span>
      {href ? (
        <Link
          href={href}
          className="inline-flex items-center gap-1 font-medium text-petrol-strong hover:underline"
        >
          {t("crmTasks.agenda.showAll")}
          <Icon name="chevron" size={14} />
        </Link>
      ) : null}
    </>
  );
}

export function ActivityRow({
  e,
  t,
  date,
}: {
  e: CrmTimelineItem;
  t: Translate;
  date: Intl.DateTimeFormat;
}) {
  const about = e.company
    ? { href: `/crm/companies/${e.company.id}`, label: e.company.name }
    : e.person
      ? {
          href: `/crm/people/${e.person.id}`,
          label: e.person.displayName ?? t("crm.timeline.unnamedPerson"),
        }
      : null;
  return (
    <li className="flex items-start gap-3 py-2.5 first:pt-0 last:pb-0">
      <StatusPill tone={TONE[e.type]}>{t(`crm.timeline.type.${e.type}`)}</StatusPill>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-ink" title={headline(e, t)}>
          {headline(e, t)}
        </p>
        <p className="truncate text-xs text-ink-3">
          <time dateTime={e.at} className="tabular-nums">
            {date.format(new Date(e.at))}
          </time>
          {e.actor ? <span key="actor">{` · ${e.actor.displayName}`}</span> : null}
          {about ? (
            <span key="about">
              {" · "}
              <Link
                href={about.href}
                className="text-petrol-strong underline-offset-2 hover:underline"
              >
                {about.label}
              </Link>
            </span>
          ) : null}
        </p>
      </div>
    </li>
  );
}
