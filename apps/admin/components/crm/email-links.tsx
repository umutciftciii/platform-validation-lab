"use client";
/**
 * CRM-6 (ADR-032 D15): the CRM records a synchronised e-mail is linked to, its suggestions, and
 * linking it to another person or company of its site (email:link and crm:manage). The sync links
 * only unambiguous matches; everything else waits here for staff. Removing a link never deletes
 * the e-mail.
 *
 * EMAIL-SETUP E1: an e-mail that matches nobody can create the person: first and last name
 * (proposed from the sender's name), the counterpart's address; a possible duplicate asks first.
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import type { CrmEmailLink } from "@dream/contracts";
import {
  addEmailLink,
  createPersonFromEmail,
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
  newPerson = null,
}: {
  messageId: string;
  siteId: string;
  links: readonly CrmEmailLink[];
  canLink: boolean;
  /** EMAIL-SETUP E1: the counterpart a new person would get (address, name from the e-mail). */
  newPerson?: { address: string; name: string | null } | null;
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
      {canLink && newPerson && !confirmed.some((l) => l.person) ? (
        <NewPersonFromEmail key="new-person" messageId={messageId} counterpart={newPerson} />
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

/** Splits a display name into a proposed first and last name ("Ada Lovelace" → Ada, Lovelace). */
export function splitName(name: string | null): { first: string; last: string } {
  const parts = (name ?? "").replace(/["']/g, "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { first: "", last: "" };
  if (parts.length === 1) return { first: parts[0] as string, last: "" };
  return { first: parts.slice(0, -1).join(" "), last: parts[parts.length - 1] as string };
}

function NewPersonFromEmail({
  messageId,
  counterpart,
}: {
  messageId: string;
  counterpart: { address: string; name: string | null };
}) {
  const t = useT();
  const router = useRouter();
  const id = useId();
  const proposed = splitName(counterpart.name);
  const [open, setOpen] = useState(false);
  const [first, setFirst] = useState(proposed.first);
  const [last, setLast] = useState(proposed.last);
  const [busy, setBusy] = useState(false);
  const [duplicate, setDuplicate] = useState(false);
  const [message, setMessage] = useState<{ kind: "error" | "success"; text: string } | null>(null);

  async function submit(e: FormEvent, confirmDistinct = false) {
    e.preventDefault();
    if (!first.trim() && !last.trim()) {
      setMessage({ kind: "error", text: t("crmEmail.newPerson.nameRequired") });
      return;
    }
    setBusy(true);
    setMessage(null);
    const res = await createPersonFromEmail(messageId, {
      ...(first.trim() ? { firstName: first.trim() } : {}),
      ...(last.trim() ? { lastName: last.trim() } : {}),
      ...(confirmDistinct ? { confirmDistinct: true } : {}),
    });
    setBusy(false);
    if (!res.ok) {
      setDuplicate(res.rule === "possible_duplicate");
      setMessage({ kind: "error", text: res.message || t("crmEmail.newPerson.failed") });
      return;
    }
    setDuplicate(false);
    setOpen(false);
    setMessage({ kind: "success", text: t("crmEmail.newPerson.created") });
    router.refresh();
  }

  return (
    <div className="space-y-3 rounded-xl border border-line bg-surface-2/60 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-sm font-medium text-ink">{t("crmEmail.newPerson.title")}</h3>
          <p className="mt-0.5 break-all text-xs text-ink-3">
            {t("crmEmail.newPerson.address", { address: counterpart.address })}
          </p>
        </div>
        {!open ? (
          <button
            key="open"
            type="button"
            onClick={() => setOpen(true)}
            className={buttonStyles.secondary}
          >
            {t("crmEmail.newPerson.open")}
          </button>
        ) : null}
      </div>
      {message ? (
        <FormMessage key="msg" kind={message.kind}>
          <span>{message.text}</span>
        </FormMessage>
      ) : null}
      {open ? (
        <form key="form" onSubmit={(e) => void submit(e)} className="space-y-3" noValidate>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label={t("crmEmail.newPerson.firstName")} htmlFor={`${id}-first`}>
              <input
                id={`${id}-first`}
                value={first}
                maxLength={100}
                onChange={(e) => setFirst(e.target.value)}
                className={FIELD}
                disabled={busy}
              />
            </Field>
            <Field label={t("crmEmail.newPerson.lastName")} htmlFor={`${id}-last`}>
              <input
                id={`${id}-last`}
                value={last}
                maxLength={100}
                onChange={(e) => setLast(e.target.value)}
                className={FIELD}
                disabled={busy}
              />
            </Field>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={busy} className={buttonStyles.primary}>
              {busy ? <Spinner size={14} /> : null}
              <span>{t("crmEmail.newPerson.submit")}</span>
            </button>
            {duplicate ? (
              <button
                key="anyway"
                type="button"
                disabled={busy}
                onClick={(e) => void submit(e, true)}
                className={buttonStyles.secondary}
              >
                {t("crmEmail.newPerson.createAnyway")}
              </button>
            ) : null}
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setOpen(false);
                setMessage(null);
                setDuplicate(false);
              }}
              className={buttonStyles.ghost}
            >
              {t("crmEmail.common.cancel")}
            </button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
