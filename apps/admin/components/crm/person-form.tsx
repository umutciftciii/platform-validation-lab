"use client";
/**
 * CRM-5 (ADR-032 D13, DP-341): create a person by hand, or edit a person's own details — first
 * and last name, e-mail, phone, job title, description and the account owner. A new person may
 * get a company of the same site at once (optional); later the company is managed on the
 * profile.
 *
 * Duplicates are suggested, never merged: when a name, e-mail or phone is typed (on leaving the
 * field) the people and web requests of the site with the same details are listed with a link.
 * Saving asks first when there are matches (409 `possible_duplicate`); "Save as a new person
 * anyway" sends `confirmDistinct`. The lead rows are never changed here.
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, type FormEvent } from "react";
import {
  CRM_PERSON_LIMITS,
  type CrmCompanyRef,
  type CrmCompanySummary,
  type CrmOwnerCandidate,
  type CrmPerson,
  type CrmPersonMatchesResponse,
  type CrmSite,
} from "@dream/contracts";
import { createPerson, personMatches, searchCompanies, updatePerson } from "../../lib/crm-client";
import { Field, FIELD, FormMessage, TEXTAREA } from "../catalog/parts";
import { useT } from "../i18n/locale-provider";
import { buttonStyles, Spinner, StatusPill } from "../ui";

type Key = "firstName" | "lastName" | "email" | "phone" | "title" | "description";
type Values = Record<Key, string> & { ownerUserId: string };
type Message = { kind: "error" | "success"; text: string } | null;

const EMPTY: Values = {
  firstName: "",
  lastName: "",
  email: "",
  phone: "",
  title: "",
  description: "",
  ownerUserId: "",
};

function valuesOf(p: CrmPerson | undefined): Values {
  if (!p) return EMPTY;
  return {
    firstName: p.firstName ?? "",
    lastName: p.lastName ?? "",
    email: p.email ?? "",
    phone: p.phone ?? "",
    title: p.title ?? "",
    description: p.description ?? "",
    ownerUserId: p.ownerUserId ?? "",
  };
}

const IDENTITY: readonly Key[] = ["firstName", "lastName", "email", "phone"];

export function PersonForm(
  props:
    | {
        mode: "create";
        sites: readonly CrmSite[];
        ownersBySite: Readonly<Record<string, readonly CrmOwnerCandidate[]>>;
        viewerId: string;
        /** Opened from a company: the person joins it (same site). */
        company?: (CrmCompanyRef & { siteId: string }) | null;
      }
    | {
        mode: "edit";
        person: CrmPerson;
        owners: readonly CrmOwnerCandidate[];
        /** The current owner (also when they lost access), to keep it visible. */
        owner: { id: string; displayName: string; active: boolean } | null;
        onDone?: () => void;
      },
) {
  const t = useT();
  const router = useRouter();
  const base = useId();
  const id = (f: string) => `${base}-${f}`;
  const initial = props.mode === "edit" ? valuesOf(props.person) : EMPTY;
  const fixedCompany = props.mode === "create" ? (props.company ?? null) : null;
  const [siteId, setSiteId] = useState(() =>
    props.mode === "create" ? (fixedCompany?.siteId ?? props.sites[0]?.id ?? "") : "",
  );
  const [values, setValues] = useState<Values>(() =>
    props.mode === "create"
      ? {
          ...EMPTY,
          // The creator owns the new person when allowed to (most often the case).
          ownerUserId: (props.ownersBySite[siteId] ?? []).some((o) => o.id === props.viewerId)
            ? props.viewerId
            : "",
        }
      : initial,
  );
  const [version, setVersion] = useState(props.mode === "edit" ? props.person.version : 0);
  const [company, setCompany] = useState<CrmCompanyRef | null>(fixedCompany);
  const [companyQ, setCompanyQ] = useState("");
  const [companyHits, setCompanyHits] = useState<CrmCompanySummary[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  const [invalid, setInvalid] = useState<string | null>(null);
  const [confirmable, setConfirmable] = useState(false);
  const [matches, setMatches] = useState<CrmPersonMatchesResponse | null>(null);
  const probed = useRef("");

  const owners: readonly CrmOwnerCandidate[] =
    props.mode === "create" ? (props.ownersBySite[siteId] ?? []) : props.owners;
  const current = props.mode === "edit" ? props.owner : null;
  const lostOwner = current && !owners.some((o) => o.id === current.id) ? current : null;
  const dirty =
    props.mode === "create" ||
    (Object.keys(values) as (keyof Values)[]).some((k) => values[k] !== initial[k]);
  const named = values.firstName.trim() !== "" || values.lastName.trim() !== "";
  const personSite = props.mode === "edit" ? props.person.siteId : siteId;

  const set = (key: keyof Values) => (value: string) => {
    setValues((v) => ({ ...v, [key]: value }));
    setMessage(null);
    setConfirmable(false);
  };

  /** Look for the same e-mail, phone or name on the site (on leaving one of those fields). */
  async function probe() {
    const query = {
      siteId: personSite,
      firstName: values.firstName,
      lastName: values.lastName,
      email: values.email,
      phone: values.phone,
      ...(props.mode === "edit" ? { exceptPersonId: props.person.id } : {}),
    };
    const key = JSON.stringify(query);
    if (key === probed.current) return;
    probed.current = key;
    if (props.mode === "edit" && IDENTITY.every((k) => values[k] === initial[k])) {
      setMatches(null);
      return;
    }
    if (!IDENTITY.some((k) => values[k].trim())) {
      setMatches(null);
      return;
    }
    const res = await personMatches(query);
    if (res.ok) setMatches(res.data);
  }

  async function findCompanies() {
    if (!companyQ.trim()) return;
    const res = await searchCompanies(siteId, companyQ.trim());
    setCompanyHits(res.ok ? res.data.items : []);
  }

  async function save(confirmDistinct: boolean) {
    setBusy(true);
    setMessage(null);
    setInvalid(null);
    setConfirmable(false);
    const fields = {
      ...values,
      ownerUserId: values.ownerUserId || null,
      ...(confirmDistinct ? { confirmDistinct: true } : {}),
    };
    const res =
      props.mode === "create"
        ? await createPerson({ siteId, companyId: company?.id ?? null, ...fields })
        : await updatePerson(props.person.id, { version, ...fields });
    setBusy(false);
    if (!res.ok) {
      const own =
        res.rule === "possible_duplicate" ||
        res.rule === "stale" ||
        res.rule === "owner_not_eligible"
          ? t(`crm.manual.errors.${res.rule}`)
          : res.message;
      setMessage({ kind: "error", text: own });
      setInvalid(res.personField ?? null);
      if (res.rule === "possible_duplicate") {
        setConfirmable(true);
        probed.current = "";
        await probe();
      }
      return;
    }
    if (props.mode === "create") {
      if (res.data.person) router.push(`/crm/people/${res.data.person.id}`);
      return;
    }
    if (res.data.person) setVersion(res.data.person.version);
    setMessage({ kind: "success", text: t("crm.manual.saved") });
    setMatches(null);
    router.refresh();
    props.onDone?.();
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    void save(false);
  }

  const text = (
    key: Key,
    opts: { type?: string; hint?: string; multiline?: boolean; autoComplete?: string } = {},
  ) => (
    <Field
      label={t(`crm.manual.${key === "title" ? "jobTitle" : key}`)}
      htmlFor={id(key)}
      {...(opts.hint ? { hint: opts.hint } : {})}
      className={opts.multiline ? "sm:col-span-2" : undefined}
    >
      {opts.multiline ? (
        <textarea
          id={id(key)}
          value={values[key]}
          onChange={(e) => set(key)(e.target.value)}
          maxLength={CRM_PERSON_LIMITS[key]}
          aria-invalid={invalid === key || undefined}
          className={TEXTAREA}
          rows={3}
        />
      ) : (
        <input
          id={id(key)}
          type={opts.type ?? "text"}
          value={values[key]}
          onChange={(e) => set(key)(e.target.value)}
          onBlur={IDENTITY.includes(key) ? () => void probe() : undefined}
          maxLength={CRM_PERSON_LIMITS[key]}
          autoComplete={opts.autoComplete ?? "off"}
          aria-invalid={invalid === key || undefined}
          className={FIELD}
        />
      )}
    </Field>
  );

  const found = matches ? matches.people.length + matches.leads.length : 0;

  return (
    <form onSubmit={submit} className="space-y-5" noValidate>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {props.mode === "create" && !fixedCompany && props.sites.length > 1 ? (
          <Field label={t("crm.manual.site")} htmlFor={id("site")} className="sm:col-span-2">
            <select
              id={id("site")}
              value={siteId}
              onChange={(e) => {
                setSiteId(e.target.value);
                setValues((v) => ({ ...v, ownerUserId: "" }));
                setCompany(null);
                setCompanyHits(null);
                setMatches(null);
                probed.current = "";
              }}
              className={FIELD}
            >
              {props.sites.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </Field>
        ) : null}
        {text("firstName", { autoComplete: "off" })}
        {text("lastName", { autoComplete: "off" })}
        {text("email", { type: "email" })}
        {text("phone", { type: "tel" })}
        {text("title")}
        <Field label={t("crm.manual.owner")} htmlFor={id("owner")} hint={t("crm.manual.ownerHint")}>
          <select
            id={id("owner")}
            value={values.ownerUserId}
            onChange={(e) => set("ownerUserId")(e.target.value)}
            aria-invalid={invalid === "ownerUserId" || undefined}
            className={FIELD}
          >
            <option value="">{t("crm.person.noOwner")}</option>
            {lostOwner ? (
              <option key={`lost-${lostOwner.id}`} value={lostOwner.id}>
                {`${lostOwner.displayName} ${t("crm.common.noLongerAccess")}`}
              </option>
            ) : null}
            {owners.map((o) => (
              <option key={o.id} value={o.id}>
                {o.displayName}
              </option>
            ))}
          </select>
        </Field>
        {props.mode === "create" ? (
          <div key="company" className="sm:col-span-2">
            <p className="mb-1.5 block text-sm font-medium text-ink">{t("crm.manual.company")}</p>
            {company ? (
              <div
                key="chosen"
                className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-surface-2/50 px-3 py-2 text-sm"
              >
                <span className="font-medium text-ink">{company.name}</span>
                {fixedCompany ? null : (
                  <button
                    key="clear"
                    type="button"
                    className="text-sm text-petrol-strong underline-offset-2 hover:underline"
                    onClick={() => setCompany(null)}
                  >
                    {t("crm.manual.noCompany")}
                  </button>
                )}
              </div>
            ) : (
              <div key="search" className="space-y-2">
                <div className="flex flex-col gap-2 sm:flex-row">
                  <label htmlFor={id("company-q")} className="sr-only">
                    {t("crm.manual.companySearch")}
                  </label>
                  <input
                    id={id("company-q")}
                    type="search"
                    value={companyQ}
                    placeholder={t("crm.manual.companySearch")}
                    onChange={(e) => setCompanyQ(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void findCompanies();
                      }
                    }}
                    className={FIELD}
                  />
                  <button
                    type="button"
                    className={buttonStyles.secondary}
                    onClick={() => void findCompanies()}
                  >
                    <span>{t("crm.manual.companyPanel.search")}</span>
                  </button>
                </div>
                <p className="text-xs text-ink-3">{t("crm.manual.companyHint")}</p>
                {companyHits ? (
                  companyHits.length === 0 ? (
                    <p key="none" className="text-sm text-ink-3">
                      {t("crm.manual.companyPanel.noResults")}
                    </p>
                  ) : (
                    <ul key="hits" className="divide-y divide-line rounded-xl border border-line">
                      {companyHits.slice(0, 8).map((c) => (
                        <li
                          key={c.id}
                          className="flex items-center justify-between gap-3 px-3 py-2"
                        >
                          <span className="min-w-0 truncate text-sm text-ink">{c.name}</span>
                          <button
                            type="button"
                            className="shrink-0 text-sm font-medium text-petrol-strong underline-offset-2 hover:underline"
                            onClick={() => {
                              setCompany({ id: c.id, name: c.name });
                              setCompanyHits(null);
                            }}
                          >
                            {t("crm.manual.companyPanel.choose")}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )
                ) : null}
              </div>
            )}
          </div>
        ) : null}
        {text("description", { multiline: true, hint: t("crm.manual.descriptionHint") })}
      </div>

      {matches && found > 0 ? (
        <section
          key="matches"
          aria-live="polite"
          className="rounded-xl border border-amber/40 bg-amber-soft/40 p-4"
        >
          <h3 className="text-sm font-semibold text-ink">{t("crm.manual.matches.title")}</h3>
          <p className="mt-0.5 text-xs text-ink-3">{t("crm.manual.matches.hint")}</p>
          <ul className="mt-3 divide-y divide-line">
            {matches.people.map((m) => (
              <li key={`p-${m.id}`} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                <StatusPill tone="neutral">{t("crm.manual.matches.person")}</StatusPill>
                <span className="min-w-0 font-medium text-ink">
                  {m.displayName ?? t("crm.timeline.unnamedPerson")}
                </span>
                {m.email ? <span className="break-all text-ink-3">{m.email}</span> : null}
                {m.company ? <span className="text-ink-3">· {m.company.name}</span> : null}
                <span className="text-xs text-ink-3">
                  ({m.reasons.map((r) => t(`crm.manual.matches.reasons.${r}`)).join(", ")})
                </span>
                <Link
                  href={`/crm/people/${m.id}`}
                  className="ml-auto text-sm font-medium text-petrol-strong underline-offset-2 hover:underline"
                >
                  {t("crm.manual.matches.open")}
                </Link>
              </li>
            ))}
            {matches.leads.map((m) => (
              <li key={`l-${m.id}`} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                <StatusPill tone="petrol">{t("crm.manual.matches.lead")}</StatusPill>
                <span className="min-w-0 font-medium text-ink">{m.fullName}</span>
                <span className="break-all text-ink-3">{m.email}</span>
                <span className="text-xs text-ink-3">
                  ({m.reasons.map((r) => t(`crm.manual.matches.reasons.${r}`)).join(", ")})
                </span>
                <Link
                  href={`/leads/${m.id}`}
                  className="ml-auto text-sm font-medium text-petrol-strong underline-offset-2 hover:underline"
                >
                  {t("crm.manual.matches.open")}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {message ? (
        <FormMessage key={`msg-${message.kind}`} kind={message.kind}>
          <span>{message.text}</span>
        </FormMessage>
      ) : null}
      {!named && props.mode === "create" ? (
        <p key="name-hint" className="text-xs text-ink-3">
          {t("crm.manual.nameHint")}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="submit"
          className={buttonStyles.primary}
          disabled={busy || !dirty || (props.mode === "create" && !named)}
        >
          {busy ? <Spinner key="busy" /> : null}
          <span>
            {props.mode === "create"
              ? busy
                ? t("crm.manual.creating")
                : t("crm.manual.create")
              : busy
                ? t("crm.manual.saving")
                : t("crm.manual.save")}
          </span>
        </button>
        {confirmable ? (
          <button
            key="confirm-distinct"
            type="button"
            className={buttonStyles.secondary}
            disabled={busy}
            onClick={() => void save(true)}
          >
            <span>{t("crm.manual.confirmDistinct")}</span>
          </button>
        ) : null}
        {props.mode === "edit" ? (
          <button
            key="cancel"
            type="button"
            className={buttonStyles.ghost}
            disabled={busy}
            onClick={() => {
              setValues(initial);
              setMessage(null);
              setInvalid(null);
              setMatches(null);
              props.onDone?.();
            }}
          >
            <span>{t("crm.manual.cancel")}</span>
          </button>
        ) : null}
      </div>
    </form>
  );
}
