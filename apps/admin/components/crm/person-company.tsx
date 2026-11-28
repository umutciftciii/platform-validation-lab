"use client";
/**
 * CRM-5 (ADR-032 D13): a person's company on the profile — link the person to a company of the
 * same site (search by name), change it, or remove the person from it. Uses CRM-2's route
 * (`/people/:id/company`, optimistic concurrency); every change is written to the history by the
 * database. No confirmation dialog: each step can be undone the same way.
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import type { CrmCompanyRef, CrmCompanySummary } from "@dream/contracts";
import { searchCompanies, setPersonCompany } from "../../lib/crm-client";
import { FIELD, FormMessage } from "../catalog/parts";
import { useT } from "../i18n/locale-provider";
import { buttonStyles, Spinner } from "../ui";

export function PersonCompany({
  personId,
  siteId,
  version,
  company,
  canManage,
  hideName = false,
}: {
  personId: string;
  siteId: string;
  version: number;
  company: CrmCompanyRef | null;
  canManage: boolean;
  /** The page already shows the company (with its place and owner) above. */
  hideName?: boolean;
}) {
  const t = useT();
  const router = useRouter();
  const id = useId();
  const [picking, setPicking] = useState(false);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<CrmCompanySummary[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "error" | "success"; text: string } | null>(null);

  async function find() {
    if (!q.trim()) return;
    const res = await searchCompanies(siteId, q.trim());
    setHits(res.ok ? res.data.items.filter((c) => c.id !== company?.id) : []);
  }

  async function change(companyId: string | null) {
    setBusy(true);
    setMessage(null);
    const res = await setPersonCompany(personId, { companyId, version });
    setBusy(false);
    if (!res.ok) {
      setMessage({ kind: "error", text: res.message });
      return;
    }
    setPicking(false);
    setHits(null);
    setQ("");
    setMessage({
      kind: "success",
      text: companyId ? t("crm.manual.companyPanel.linked") : t("crm.manual.companyPanel.removed"),
    });
    router.refresh();
  }

  return (
    <div className="space-y-3">
      {company && hideName ? null : company ? (
        <p key="company" className="text-sm">
          <Link
            href={`/crm/companies/${company.id}`}
            className="font-medium text-petrol-strong underline-offset-2 hover:underline"
          >
            {company.name}
          </Link>
        </p>
      ) : (
        <p key="none" className="text-sm text-ink-3">
          {t("crm.manual.companyPanel.none")}
        </p>
      )}
      {canManage ? (
        <div key="actions" className="flex flex-wrap gap-2">
          <button
            type="button"
            className={buttonStyles.secondary}
            disabled={busy}
            aria-expanded={picking}
            onClick={() => setPicking((p) => !p)}
          >
            <span>
              {company ? t("crm.manual.companyPanel.change") : t("crm.manual.companyPanel.link")}
            </span>
          </button>
          {company ? (
            <button
              key="remove"
              type="button"
              className={buttonStyles.ghost}
              disabled={busy}
              onClick={() => void change(null)}
            >
              {busy ? <Spinner key="busy" /> : null}
              <span>{t("crm.manual.companyPanel.remove")}</span>
            </button>
          ) : null}
        </div>
      ) : null}
      {picking ? (
        <div key="picker" className="space-y-2">
          <div className="flex flex-col gap-2 sm:flex-row">
            <label htmlFor={`${id}-q`} className="sr-only">
              {t("crm.manual.companySearch")}
            </label>
            <input
              id={`${id}-q`}
              type="search"
              value={q}
              placeholder={t("crm.manual.companyPanel.searchPlaceholder")}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void find();
                }
              }}
              className={FIELD}
            />
            <button type="button" className={buttonStyles.secondary} onClick={() => void find()}>
              <span>{t("crm.manual.companyPanel.search")}</span>
            </button>
          </div>
          {hits ? (
            hits.length === 0 ? (
              <p key="none" className="text-sm text-ink-3">
                {t("crm.manual.companyPanel.noResults")}
              </p>
            ) : (
              <ul key="hits" className="divide-y divide-line rounded-xl border border-line">
                {hits.slice(0, 8).map((c) => (
                  <li key={c.id} className="flex items-center justify-between gap-3 px-3 py-2">
                    <span className="min-w-0 truncate text-sm text-ink">{c.name}</span>
                    <button
                      type="button"
                      disabled={busy}
                      className="shrink-0 text-sm font-medium text-petrol-strong underline-offset-2 hover:underline"
                      onClick={() => void change(c.id)}
                    >
                      {t("crm.manual.companyPanel.choose")}
                    </button>
                  </li>
                ))}
              </ul>
            )
          ) : null}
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
