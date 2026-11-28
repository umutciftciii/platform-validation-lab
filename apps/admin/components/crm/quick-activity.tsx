"use client";
/**
 * CRM-5 (ADR-032 D13): quick add on a company's or a person's page — one click on Note, Call,
 * Meeting or E-mail opens the CRM-4 entry form (the same form as the contact history) with that
 * kind chosen; after saving it closes and the page shows the fresh data (router.refresh). No
 * confirmation dialog; the entry joins the contact history at once.
 */
import { useState } from "react";
import { useT } from "../i18n/locale-provider";
import { Icon, type IconKey } from "../icons";
import { cx } from "../ui";
import { TimelineEntryForm, type TimelineEntryKind } from "./timeline-entry-form";

const ACTIONS: readonly { kind: TimelineEntryKind; icon: IconKey }[] = [
  { kind: "NOTE", icon: "edit" },
  { kind: "CALL", icon: "phone" },
  { kind: "MEETING", icon: "calendar" },
  { kind: "EMAIL", icon: "mail" },
];

export function QuickActivity({
  target,
  people = [],
  companyName = null,
}: {
  target: { kind: "company" | "person"; id: string };
  people?: readonly { id: string; displayName: string | null }[];
  companyName?: string | null;
}) {
  const t = useT();
  const [open, setOpen] = useState<TimelineEntryKind | null>(null);
  const [saved, setSaved] = useState(false);
  return (
    <div className="space-y-3">
      <div
        role="group"
        aria-label={t("crm.manual.quick.label")}
        className="flex flex-wrap items-center gap-2"
      >
        <span className="text-sm font-medium text-ink-2">{t("crm.manual.quick.label")}</span>
        {ACTIONS.map((a) => (
          <button
            key={a.kind}
            type="button"
            aria-pressed={open === a.kind}
            onClick={() => {
              setSaved(false);
              setOpen((o) => (o === a.kind ? null : a.kind));
            }}
            className={cx(
              "inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-sm font-medium transition-colors",
              "focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-petrol/15",
              open === a.kind
                ? "border-petrol bg-petrol-soft text-petrol-strong"
                : "border-line-strong bg-surface text-ink-2 hover:border-ink-3 hover:text-ink",
            )}
          >
            <Icon name={a.icon} size={15} />
            {t(`crm.manual.quick.${a.kind}`)}
          </button>
        ))}
        {saved ? (
          <span key="saved" role="status" className="text-sm text-success">
            {t("crm.timeline.form.saved")}
          </span>
        ) : null}
      </div>
      {open ? (
        <div key={open} className="rounded-xl border border-line bg-surface-2/50 p-4">
          <TimelineEntryForm
            target={target}
            people={people}
            companyName={companyName}
            initialKind={open}
            onSaved={() => {
              setOpen(null);
              setSaved(true);
            }}
          />
          <button
            type="button"
            className="mt-3 text-sm text-ink-3 underline-offset-2 hover:text-ink hover:underline"
            onClick={() => setOpen(null)}
          >
            {t("crm.manual.quick.close")}
          </button>
        </div>
      ) : null}
    </div>
  );
}
