"use client";
/**
 * CRM-4 (ADR-032 D12): log a note, a phone call, a meeting or an e-mail on a company or a person
 * (crm:manage on its site). One short form: the kind is a segmented choice and only its fields
 * show; the time defaults to now. An e-mail is logged by hand (direction, subject, sender,
 * recipient, the text): no mailbox is connected (CRM-6). The entry joins the contact history at
 * once; it is never changed or deleted.
 *
 * CRM R1 (DP-351, ADR-032 D16): the history records what took place, so a time in the future is
 * refused here already (it was the API's generic "invalid request") with a pointer to planning a
 * meeting instead.
 */
import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import {
  CRM_CONTACT_SUBJECT_MAX,
  CRM_EMAIL_BODY_MAX,
  CRM_EMAIL_FROM_MAX,
  CRM_EMAIL_TO_MAX,
  CRM_NOTE_MAX,
  type CrmTimelineEntryInput,
} from "@dream/contracts";
import { addTimelineEntry } from "../../lib/crm-client";
import { FIELD, Field, FormMessage, TEXTAREA } from "../catalog/parts";
import { useT } from "../i18n/locale-provider";
import { buttonStyles, cx, Spinner } from "../ui";

const KINDS = ["NOTE", "CALL", "MEETING", "EMAIL"] as const;
export type TimelineEntryKind = (typeof KINDS)[number];
type Kind = TimelineEntryKind;

/** Clock skew the API allows for a contact's time (CRM-4). */
const FUTURE_SKEW_MS = 5 * 60_000;

/** `datetime-local` (the browser's time zone) to ISO; empty: now. */
function toIso(local: string): string {
  const d = local ? new Date(local) : new Date();
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

export function TimelineEntryForm({
  target,
  people = [],
  companyName = null,
  initialKind = "CALL",
  onSaved,
}: {
  target: { kind: "company" | "person"; id: string };
  /** Company timeline: its people, one of whom the entry may name. */
  people?: readonly { id: string; displayName: string | null }[];
  /** Person timeline: the person's company (the entry is shown there too). */
  companyName?: string | null;
  /** CRM-5: the kind chosen first (quick add from a profile). */
  initialKind?: TimelineEntryKind;
  /** CRM-5: called after a save (the quick-add panel closes itself). */
  onSaved?: () => void;
}) {
  const t = useT();
  const router = useRouter();
  const id = useId();
  const [kind, setKind] = useState<Kind>(initialKind);
  const [when, setWhen] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [direction, setDirection] = useState<"INBOUND" | "OUTBOUND">("INBOUND");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [personId, setPersonId] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "error" | "success"; text: string } | null>(null);

  const change =
    <T,>(set: (v: T) => void) =>
    (v: T) => {
      set(v);
      setMessage(null);
    };

  function input(): CrmTimelineEntryInput | string {
    const person = target.kind === "company" ? personId || null : undefined;
    const extra = person !== undefined ? { personId: person } : {};
    if (kind === "NOTE") {
      return body.trim() ? { type: "NOTE", body, ...extra } : t("crm.timeline.form.needNote");
    }
    if (kind === "EMAIL") {
      if (!subject.trim() || !from.trim() || !to.trim()) return t("crm.timeline.form.needEmail");
      return {
        type: "EMAIL",
        direction,
        occurredAt: toIso(when),
        subject,
        from,
        to,
        body,
        ...extra,
      };
    }
    if (!subject.trim() && !body.trim()) return t("crm.timeline.form.needSubjectOrSummary");
    return { type: kind, occurredAt: toIso(when), subject, body, ...extra };
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (kind !== "NOTE" && when && Date.parse(toIso(when)) > Date.now() + FUTURE_SKEW_MS) {
      setMessage({ kind: "error", text: t("crm.timeline.form.notFuture") });
      return;
    }
    const entry = input();
    if (typeof entry === "string") {
      setMessage({ kind: "error", text: entry });
      return;
    }
    setBusy(true);
    setMessage(null);
    const res = await addTimelineEntry(target, entry);
    setBusy(false);
    if (!res.ok) {
      setMessage({ kind: "error", text: res.message });
      return;
    }
    setSubject("");
    setBody("");
    setFrom("");
    setTo("");
    setWhen("");
    setMessage({ kind: "success", text: t("crm.timeline.form.saved") });
    router.refresh();
    onSaved?.();
  }

  const segment = (active: boolean) =>
    cx(
      "inline-flex h-9 cursor-pointer items-center rounded-lg px-3 text-sm font-medium transition-colors",
      "has-[:focus-visible]:ring-4 has-[:focus-visible]:ring-petrol/15",
      active
        ? "bg-surface text-ink shadow-sm ring-1 ring-line-strong"
        : "text-ink-2 hover:text-ink",
    );
  const bodyMax = kind === "EMAIL" ? CRM_EMAIL_BODY_MAX : CRM_NOTE_MAX;
  const bodyLabel =
    kind === "NOTE"
      ? t("crm.timeline.form.note")
      : kind === "EMAIL"
        ? t("crm.timeline.form.message")
        : t("crm.timeline.form.summary");

  return (
    <form
      onSubmit={submit}
      className="space-y-4"
      noValidate
      aria-label={t("crm.timeline.form.title")}
    >
      <fieldset>
        <legend className="mb-1.5 block text-sm font-medium text-ink">
          {t("crm.timeline.form.what")}
        </legend>
        <div className="inline-flex flex-wrap gap-1 rounded-xl bg-surface-2 p-1">
          {KINDS.map((k) => (
            <label key={k} className={segment(kind === k)}>
              <input
                type="radio"
                name={`${id}-kind`}
                value={k}
                checked={kind === k}
                onChange={() => change(setKind)(k)}
                className="sr-only"
              />
              {t(`crm.timeline.form.${k}`)}
            </label>
          ))}
        </div>
      </fieldset>

      {kind === "EMAIL" ? (
        <fieldset key="direction">
          <legend className="mb-1.5 block text-sm font-medium text-ink">
            {t("crm.timeline.form.direction")}
          </legend>
          <div className="flex flex-wrap gap-4">
            {(["INBOUND", "OUTBOUND"] as const).map((d) => (
              <label key={d} className="inline-flex items-center gap-2 text-sm text-ink">
                <input
                  type="radio"
                  name={`${id}-direction`}
                  value={d}
                  checked={direction === d}
                  onChange={() => change(setDirection)(d)}
                  className="size-4 accent-petrol"
                />
                {d === "INBOUND" ? t("crm.timeline.form.inbound") : t("crm.timeline.form.outbound")}
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}

      {kind !== "NOTE" ? (
        <div key="head" className="grid grid-cols-1 gap-4 sm:grid-cols-[14rem_minmax(0,1fr)]">
          <Field
            label={t("crm.timeline.form.when")}
            htmlFor={`${id}-when`}
            hint={t("crm.timeline.form.whenHint")}
          >
            <input
              id={`${id}-when`}
              type="datetime-local"
              value={when}
              onChange={(e) => change(setWhen)(e.target.value)}
              className={FIELD}
            />
          </Field>
          <Field label={t("crm.timeline.form.subject")} htmlFor={`${id}-subject`}>
            <input
              id={`${id}-subject`}
              type="text"
              value={subject}
              maxLength={CRM_CONTACT_SUBJECT_MAX}
              onChange={(e) => change(setSubject)(e.target.value)}
              className={FIELD}
            />
          </Field>
        </div>
      ) : null}

      {kind === "EMAIL" ? (
        <div key="addresses" className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field
            label={t("crm.timeline.form.from")}
            htmlFor={`${id}-from`}
            hint={t("crm.timeline.form.addressHint")}
          >
            <input
              id={`${id}-from`}
              type="text"
              value={from}
              maxLength={CRM_EMAIL_FROM_MAX}
              autoComplete="off"
              onChange={(e) => change(setFrom)(e.target.value)}
              className={FIELD}
            />
          </Field>
          <Field label={t("crm.timeline.form.to")} htmlFor={`${id}-to`}>
            <input
              id={`${id}-to`}
              type="text"
              value={to}
              maxLength={CRM_EMAIL_TO_MAX}
              autoComplete="off"
              onChange={(e) => change(setTo)(e.target.value)}
              className={FIELD}
            />
          </Field>
        </div>
      ) : null}

      <Field
        label={bodyLabel}
        htmlFor={`${id}-body`}
        {...(kind === "EMAIL" ? { hint: t("crm.timeline.form.messageHint") } : {})}
      >
        <textarea
          id={`${id}-body`}
          value={body}
          onChange={(e) => change(setBody)(e.target.value)}
          maxLength={bodyMax}
          rows={kind === "EMAIL" ? 5 : 3}
          className={TEXTAREA}
        />
      </Field>

      {target.kind === "company" && people.length > 0 ? (
        <Field key="person" label={t("crm.timeline.form.person")} htmlFor={`${id}-person`}>
          <select
            id={`${id}-person`}
            value={personId}
            onChange={(e) => change(setPersonId)(e.target.value)}
            className={FIELD}
          >
            <option value="">{t("crm.timeline.form.companyOnly")}</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.displayName ?? t("crm.timeline.unnamedPerson")}
              </option>
            ))}
          </select>
        </Field>
      ) : null}
      {target.kind === "person" && companyName ? (
        <p key="company" className="text-xs text-ink-3">
          {t("crm.timeline.form.aboutCompany", { company: companyName })}
        </p>
      ) : null}

      {message ? (
        <FormMessage key={`msg-${message.kind}`} kind={message.kind}>
          <span>{message.text}</span>
        </FormMessage>
      ) : null}
      <button type="submit" className={buttonStyles.primary} disabled={busy}>
        {busy ? <Spinner key="busy" /> : null}
        <span>{busy ? t("crm.timeline.form.saving") : t("crm.timeline.form.save")}</span>
      </button>
    </form>
  );
}
