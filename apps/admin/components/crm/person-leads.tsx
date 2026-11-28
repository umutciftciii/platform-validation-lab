"use client";
/**
 * CRM-5 (ADR-032 D13, DP-341): the web requests (leads) of a person — link a lead that came from
 * this person (suggested by the same e-mail address or name, or found by a search), move one that
 * belongs to another person (asked once, inline), or separate a lead again (CRM-2's
 * `/leads/:id/person`). Lead rows are never changed: only the link is. The page shows the fresh
 * data after each step (router.refresh).
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import type { CrmLeadCandidate, CrmPersonLead } from "@dream/contracts";
import { addLeadToPerson, personCandidates, setLeadPerson } from "../../lib/crm-client";
import { STATUS_TONE, statusLabel } from "../../lib/leads-view";
import { FIELD, FormMessage } from "../catalog/parts";
import { useT } from "../i18n/locale-provider";
import { buttonStyles, Spinner, StatusPill } from "../ui";

export function PersonLeads({
  personId,
  leads,
  canManage,
}: {
  personId: string;
  leads: readonly CrmPersonLead[];
  canManage: boolean;
}) {
  const t = useT();
  const router = useRouter();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [items, setItems] = useState<CrmLeadCandidate[] | null>(null);
  const [searched, setSearched] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: "error" | "success"; text: string } | null>(null);

  async function load(query: string) {
    const res = await personCandidates(personId, query);
    setItems(res.ok ? res.data.items : []);
    setSearched(Boolean(query));
    if (!res.ok) setMessage({ kind: "error", text: res.message });
  }

  async function link(c: CrmLeadCandidate) {
    setBusy(c.id);
    setMessage(null);
    const res = await addLeadToPerson(personId, {
      leadId: c.id,
      ...(c.person ? { confirmMove: true } : {}),
    });
    setBusy(null);
    if (!res.ok) {
      setMessage({ kind: "error", text: res.message });
      return;
    }
    setItems((list) => (list ? list.filter((x) => x.id !== c.id) : list));
    setMessage({ kind: "success", text: t("crm.manual.leadsPanel.linked") });
    router.refresh();
  }

  async function separate(leadId: string) {
    setBusy(leadId);
    setMessage(null);
    const res = await setLeadPerson(leadId, { samePersonAsLeadId: null });
    setBusy(null);
    if (!res.ok) {
      setMessage({ kind: "error", text: res.message });
      return;
    }
    setMessage({ kind: "success", text: t("crm.manual.leadsPanel.separated") });
    router.refresh();
  }

  return (
    <div className="space-y-4">
      {leads.length === 0 ? (
        <p key="none" className="text-sm text-ink-3">
          {t("crm.person.noLeadsYet")}
        </p>
      ) : (
        <ul key="leads" className="divide-y divide-line">
          {leads.map((l) => (
            <li
              key={l.id}
              className="flex flex-col gap-1 py-2.5 text-sm sm:flex-row sm:items-center sm:gap-3"
            >
              {l.anonymised ? (
                <span key="anon" className="flex-1 text-ink-3">
                  {t("crm.people.anonymisedLead")}
                </span>
              ) : (
                <Link
                  key="lead"
                  href={`/leads/${l.id}`}
                  className="min-w-0 flex-1 break-all text-petrol-strong underline-offset-2 hover:underline"
                >
                  {l.fullName ? `${l.fullName} · ${l.email}` : l.email}
                </Link>
              )}
              <StatusPill tone={STATUS_TONE[l.status]}>{statusLabel(l.status, t)}</StatusPill>
              {canManage && !l.anonymised ? (
                <button
                  key="separate"
                  type="button"
                  className="self-start text-sm text-ink-3 underline-offset-2 hover:text-ink hover:underline sm:self-auto"
                  disabled={busy !== null}
                  onClick={() => void separate(l.id)}
                >
                  {t("crm.manual.leadsPanel.separate")}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {canManage ? (
        <div key="manage" className="space-y-3">
          {!open ? (
            <button
              key="open"
              type="button"
              className={buttonStyles.secondary}
              onClick={() => {
                setOpen(true);
                void load("");
              }}
            >
              <span>{t("crm.manual.leadsPanel.open")}</span>
            </button>
          ) : (
            <div
              key="panel"
              className="space-y-3 rounded-xl border border-line bg-surface-2/50 p-4"
            >
              <form
                className="flex flex-col gap-2 sm:flex-row"
                onSubmit={(e) => {
                  e.preventDefault();
                  void load(q.trim());
                }}
              >
                <label htmlFor={`${id}-q`} className="sr-only">
                  {t("crm.manual.leadsPanel.searchLabel")}
                </label>
                <input
                  id={`${id}-q`}
                  type="search"
                  value={q}
                  placeholder={t("crm.manual.leadsPanel.searchPlaceholder")}
                  onChange={(e) => setQ(e.target.value)}
                  className={FIELD}
                />
                <button type="submit" className={buttonStyles.secondary}>
                  <span>{t("crm.manual.leadsPanel.search")}</span>
                </button>
              </form>
              {!searched ? (
                <p key="hint" className="text-xs text-ink-3">
                  <span className="font-medium text-ink-2">
                    {t("crm.manual.leadsPanel.suggestions")}
                  </span>{" "}
                  · {t("crm.manual.leadsPanel.suggestionsHint")}
                </p>
              ) : null}
              {items === null ? (
                <Spinner key="loading" />
              ) : items.length === 0 ? (
                <p key="empty" className="text-sm text-ink-3">
                  {searched
                    ? t("crm.manual.leadsPanel.noResults")
                    : t("crm.manual.leadsPanel.noSuggestions")}
                </p>
              ) : (
                <ul key="items" className="divide-y divide-line">
                  {items.map((c) => (
                    <li key={c.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                      <span className="min-w-0 font-medium text-ink">{c.fullName}</span>
                      <span className="break-all text-ink-3">{c.email}</span>
                      {c.reason ? (
                        <span key="reason" className="text-xs text-ink-3">
                          ({t(`crm.manual.leadsPanel.reasons.${c.reason}`)})
                        </span>
                      ) : null}
                      {c.person ? (
                        <StatusPill key="other" tone="amber">
                          {t("crm.manual.leadsPanel.otherPerson")}
                        </StatusPill>
                      ) : null}
                      <button
                        type="button"
                        className="ml-auto inline-flex items-center gap-1.5 text-sm font-medium text-petrol-strong underline-offset-2 hover:underline"
                        disabled={busy !== null}
                        onClick={() => void link(c)}
                      >
                        {busy === c.id ? <Spinner key="busy" /> : null}
                        {c.person
                          ? t("crm.manual.leadsPanel.move")
                          : t("crm.manual.leadsPanel.link")}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <button
                type="button"
                className="text-sm text-ink-3 underline-offset-2 hover:text-ink hover:underline"
                onClick={() => {
                  setOpen(false);
                  setItems(null);
                  setQ("");
                  setSearched(false);
                }}
              >
                {t("crm.manual.quick.close")}
              </button>
            </div>
          )}
        </div>
      ) : null}
      {message ? (
        <FormMessage key={`msg-${message.kind}`} kind={message.kind}>
          <span>{message.text}</span>
        </FormMessage>
      ) : null}
    </div>
  );
}
