"use client";
/**
 * CRM-5 (ADR-032 D13): a person's contact details on the profile, with "Edit" in place (no page
 * change, no dialog). Shows the person's own details where staff entered them and otherwise what
 * the leads say (the server passes the values to show); editing changes the person's own details
 * only — the lead rows keep what was typed into the website forms.
 */
import { useState, type ReactNode } from "react";
import type { CrmOwnerCandidate, CrmPerson } from "@dream/contracts";
import { useT } from "../i18n/locale-provider";
import { buttonStyles } from "../ui";
import { PersonForm } from "./person-form";

export interface PersonDetailRow {
  label: string;
  value: ReactNode;
}

export function PersonDetails({
  person,
  rows,
  note,
  canManage,
  owners,
  owner,
}: {
  person: CrmPerson;
  rows: readonly PersonDetailRow[];
  note: string;
  canManage: boolean;
  owners: readonly CrmOwnerCandidate[];
  owner: { id: string; displayName: string; active: boolean } | null;
}) {
  const t = useT();
  const [editing, setEditing] = useState(false);
  if (editing) {
    return (
      <PersonForm
        mode="edit"
        person={person}
        owners={owners}
        owner={owner}
        onDone={() => setEditing(false)}
      />
    );
  }
  return (
    <div className="space-y-3">
      <dl className="divide-y divide-line">
        {rows.map((r) => {
          const empty = r.value === null || r.value === undefined || r.value === "";
          return (
            <div
              key={r.label}
              className="grid grid-cols-1 gap-1 py-2.5 sm:grid-cols-[11rem_minmax(0,1fr)] sm:gap-4"
            >
              <dt className="text-sm text-ink-3">{r.label}</dt>
              <dd className="min-w-0 whitespace-pre-line break-words text-sm text-ink">
                {empty ? (
                  <span key="unset" className="text-ink-3">
                    {t("crm.common.notSet")}
                  </span>
                ) : (
                  <span key="value">{r.value}</span>
                )}
              </dd>
            </div>
          );
        })}
      </dl>
      <p className="text-xs text-ink-3">{note}</p>
      {canManage ? (
        <button
          key="edit"
          type="button"
          className={buttonStyles.secondary}
          onClick={() => setEditing(true)}
        >
          <span>{t("crm.manual.edit")}</span>
        </button>
      ) : null}
    </div>
  );
}
