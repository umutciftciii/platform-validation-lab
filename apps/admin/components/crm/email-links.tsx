"use client";
/**
 * CRM-6 (ADR-032 D15): the CRM records a synchronised e-mail is linked to, its suggestions, and
 * linking it to another person or company of its site (email:link and crm:manage). The sync links
 * only unambiguous matches; everything else waits here for staff. Removing a link never deletes
 * the e-mail.
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import type { CrmEmailLink } from "@dream/contracts";
import {
  addEmailLink,
  removeEmailLink,
  searchCompanies,
  searchPeople,
} from "../../lib/crm-email-client";
import { Field, FIELD, FormMessage } from "../catalog/parts";
import { ConfirmDialog } from "../dialog";
import { useT } from "../i18n/locale-provider";
import { buttonStyles, Spinner, StatusPill } from "../ui";

interface Result {
  kind: "person" | "company";
  id: string;
  label: string;
  hint: string | null;
}

export function EmailLinks({
  messageId,
  siteId,
  links,
  canLink,
}: {
  messageId: string;
  siteId: string;
  links: readonly CrmEmailLink[];
  canLink: boolean;
}) {
  const t = useT();
  const router = useRouter();
  const id = useId();
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: "error" | "success"; text: string } | null>(null);
  const [remove, setRemove] = useState<CrmEmailLink | null>(null);
  const [kind, setKind] = useState<"person" | "company">("person");
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Result[] | null>(null);
  const [searching, setSearching] = useState(false);
  const confirmed = links.filter((l) => l.confirmed);
  const suggestions = links.filter((l) => !l.confirmed);

  const label = (l: CrmEmailLink) =>
    l.person ? (l.person.displayName ?? t("crm.timeline.unnamedPerson")) : (l.company?.name ?? "—");
  const href = (l: CrmEmailLink) =>
    l.person ? `/crm/people/${l.person.id}` : l.company ? `/crm/companies/${l.company.id}` : "/crm";

  async function link(body: { personId: string } | { companyId: string }, key: string) {
    setBusy(key);
    setMessage(null);
    const res = await addEmailLink(messageId, body);
    setBusy(null);
    if (!res.ok) {
      setMessage({ kind: "error", text: res.message || t("crmEmail.links.failed") });
      return;
    }
    setResults(null);
    setMessage({ kind: "success", text: t("crmEmail.links.added") });
    router.refresh();
  }

  async function unlink() {
    if (!remove) return;
    setBusy(remove.id);
    const res = await removeEmailLink(messageId, remove.id);
    setBusy(null);
    if (!res.ok) {
      setMessage({ kind: "error", text: res.message || t("crmEmail.links.failed") });
      setRemove(null);
      return;
    }
    setRemove(null);
    setMessage({ kind: "success", text: t("crmEmail.links.removed") });
    router.refresh();
  }

  async function search(e: FormEvent) {
    e.preventDefault();
    if (!q.trim()) return;
    setSearching(true);
    setMessage(null);
    if (kind === "person") {
      const res = await searchPeople(siteId, q.trim());
      setSearching(false);
      if (!res.ok) return setMessage({ kind: "error", text: t("crmEmail.links.search.failed") });
      setResults(
        res.data.items.map((p) => ({
          kind: "person" as const,
          id: p.id,
          label: p.displayName ?? t("crm.timeline.unnamedPerson"),
          hint: p.company?.name ?? p.email ?? null,
        })),
      );
    } else {
      const res = await searchCompanies(siteId, q.trim());
      setSearching(false);
      if (!res.ok) return setMessage({ kind: "error", text: t("crmEmail.links.search.failed") });
      setResults(
        res.data.items.map((c) => ({
          kind: "company" as const,
          id: c.id,
          label: c.name,
          hint: c.city,
        })),
      );
    }
  }

  return (
    <div className="space-y-5">
      {message ? (
        <FormMessage key={`msg-${message.kind}`} kind={message.kind}>
          <span>{message.text}</span>
        </FormMessage>
      ) : null}
      {confirmed.length === 0 ? (
        <p key="none" className="text-sm text-ink-3">
          {t("crmEmail.links.none")}
        </p>
      ) : (
        <ul key="links" className="space-y-2">
          {confirmed.map((l) => (
            <li
              key={l.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line px-3 py-2"
            >
              <div className="min-w-0">
                <p className="text-sm">
                  <StatusPill tone="neutral">
                    {l.person ? t("crmEmail.links.person") : t("crmEmail.links.company")}
                  </StatusPill>{" "}
                  <Link
                    href={href(l)}
                    className="font-medium text-petrol-strong underline-offset-2 hover:underline"
                  >
                    {label(l)}
                  </Link>
                </p>
                <p className="mt-0.5 text-xs text-ink-3">
                  {t(`crmEmail.links.reason.${l.reason}`)}
                  {l.actor ? (
                    <span key="by"> · {t("crmEmail.links.by", { name: l.actor.displayName })}</span>
                  ) : null}
                </p>
              </div>
              {canLink ? (
                <button
                  key="remove"
                  type="button"
                  disabled={busy !== null}
                  onClick={() => setRemove(l)}
                  className={buttonStyles.ghost}
                >
                  {t("crmEmail.links.remove")}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {suggestions.length ? (
        <div key="suggestions">
          <h3 className="mb-2 text-sm font-medium text-ink">{t("crmEmail.links.suggestions")}</h3>
          <ul className="space-y-2">
            {suggestions.map((l) => (
              <li
                key={l.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-line-strong px-3 py-2"
              >
                <div className="min-w-0">
                  <p className="text-sm font-medium text-ink">{label(l)}</p>
                  <p className="mt-0.5 text-xs text-ink-3">
                    {t(`crmEmail.links.reason.${l.reason}`)}
                  </p>
                </div>
                {canLink ? (
                  <button
                    key="confirm"
                    type="button"
                    disabled={busy !== null}
                    onClick={() =>
                      void link(
                        l.person ? { personId: l.person.id } : { companyId: l.company?.id ?? "" },
                        l.id,
                      )
                    }
                    className={buttonStyles.secondary}
                  >
                    {busy === l.id ? <Spinner size={14} /> : null}
                    <span>{t("crmEmail.links.confirm")}</span>
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {canLink ? (
        <form
          key="search"
          onSubmit={search}
          className="space-y-3 rounded-xl border border-line bg-surface-2/50 p-4"
          noValidate
        >
          <h3 className="text-sm font-medium text-ink">{t("crmEmail.links.search.title")}</h3>
          <div className="grid grid-cols-1 gap-3">
            <Field label={t("crmEmail.links.search.kind")} htmlFor={`${id}-kind`}>
              <select
                id={`${id}-kind`}
                value={kind}
                onChange={(e) => {
                  setKind(e.target.value === "company" ? "company" : "person");
                  setResults(null);
                }}
                className={FIELD}
              >
                <option value="person">{t("crmEmail.links.person")}</option>
                <option value="company">{t("crmEmail.links.company")}</option>
              </select>
            </Field>
            <Field label={t("crmEmail.links.search.label")} htmlFor={`${id}-q`}>
              <input
                id={`${id}-q`}
                type="search"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder={t("crmEmail.links.search.placeholder")}
                maxLength={100}
                className={FIELD}
              />
            </Field>
            <button
              type="submit"
              disabled={searching || !q.trim()}
              className={`${buttonStyles.secondary} justify-self-start`}
            >
              {searching ? <Spinner size={14} /> : null}
              <span>{t("crmEmail.links.search.submit")}</span>
            </button>
          </div>
          {results ? (
            results.length === 0 ? (
              <p key="empty" className="text-sm text-ink-3">
                {t("crmEmail.links.search.empty")}
              </p>
            ) : (
              <ul
                key="results"
                className="divide-y divide-line rounded-lg border border-line bg-surface"
              >
                {results.map((r) => (
                  <li
                    key={`${r.kind}:${r.id}`}
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                  >
                    <span className="min-w-0 text-sm">
                      <span className="font-medium text-ink">{r.label}</span>
                      {r.hint ? (
                        <span key="hint" className="text-ink-3">
                          {" "}
                          · {r.hint}
                        </span>
                      ) : null}
                    </span>
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() =>
                        void link(
                          r.kind === "person" ? { personId: r.id } : { companyId: r.id },
                          r.id,
                        )
                      }
                      className={buttonStyles.secondary}
                    >
                      {busy === r.id ? <Spinner size={14} /> : null}
                      <span>{t("crmEmail.links.confirm")}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )
          ) : null}
        </form>
      ) : null}
      {remove ? (
        <ConfirmDialog
          title={t("crmEmail.links.remove")}
          text={t("crmEmail.links.removeConfirm")}
          confirmLabel={t("crmEmail.links.remove")}
          cancelLabel={t("crmEmail.common.cancel")}
          danger
          pending={busy === remove.id}
          onConfirm={() => void unlink()}
          onCancel={() => setRemove(null)}
        />
      ) : null}
    </div>
  );
}
