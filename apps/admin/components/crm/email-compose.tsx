"use client";
/**
 * CRM R3 (DP-353, ADR-032 D18): writing an e-mail in the CRM and sending it from the author's own
 * mailbox. The form starts from what the API filled in (recipient of the person or company, the
 * answered e-mail's sender, "Re: …", the quoted text). One send per form: the form's own key
 * (`clientKey`) makes a double click or a resubmit the same send. The result is the provider's:
 * "sent" only once it accepted the e-mail; a failed send keeps its text in "Sending" for a retry.
 * Logging an e-mail by hand (quick add on the profile) stays a separate action that sends nothing.
 * DP-391 (ADR-032 D24): in the TEST send mode a refusal names the recipients that are not allowed
 * (and marks their field); LIVE refuses no valid address for that reason.
 */
import Link from "next/link";
import { useId, useState, type FormEvent } from "react";
import type { CrmEmailComposeResponse, CrmEmailOutbound } from "@dream/contracts";
import { blockedRecipients, sendEmail } from "../../lib/crm-email-client";
import type { Translate } from "../../lib/i18n/types";
import { Field, FIELD, FormMessage, TEXTAREA } from "../catalog/parts";
import { useT } from "../i18n/locale-provider";
import { buttonStyles, Spinner } from "../ui";
import { messageHref } from "./email-parts";

const SEND_ERRORS = [
  "message_rejected",
  "scope_missing",
  "recipient_not_allowed",
  "send_failed",
  "timeout",
  "network_error",
  "provider_unavailable",
  "rate_limited",
  "token_revoked",
  "invalid_grant",
  "token_unreadable",
  "not_configured",
  "bad_response",
  // EMAIL-SETUP E2 (SMTP)
  "auth_failed",
  "connection_failed",
  "connection_refused",
  "send_deferred",
  "sender_refused",
  "outcome_unknown",
  "certificate_invalid",
  "host_not_found",
  "server_not_allowed",
  "tls_required",
] as const;

/** The text of a send's reason code (send-specific first, then the mailbox codes). */
export function sendErrorText(code: string | null, t: Translate): string {
  if (code && (SEND_ERRORS as readonly string[]).includes(code)) {
    return t(`crmEmail.sendErrors.${code as (typeof SEND_ERRORS)[number]}`);
  }
  return code ? t("crmEmail.errorCodes.other", { code }) : t("crmEmail.compose.failed");
}

const ADDRESS = /^[^@\s<>"(),;:]+@[^@\s<>"(),;:]+\.[^@\s<>"(),;:]+$/;

export function splitAddresses(raw: string): { ok: string[]; bad: string[] } {
  const ok: string[] = [];
  const bad: string[] = [];
  for (const part of raw.split(/[,;\s]+/)) {
    const a = part.trim().toLowerCase();
    if (!a) continue;
    if (ADDRESS.test(a)) {
      if (!ok.includes(a)) ok.push(a);
    } else bad.push(a);
  }
  return { ok, bad };
}

function newKey(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : "00000000-0000-4000-8000-000000000000".replace(/0/g, () =>
        Math.floor(Math.random() * 16).toString(16),
      );
}

/** EMAIL-SETUP E1: the text sent — the author's words, then the quote when chosen. */
export function composeBody(text: string, quote: string): string {
  if (!quote) return text;
  return `${text.replace(/\s+$/, "")}${quote}`;
}

/**
 * `replyId`: the e-mail answered (the page's `replyTo`), for the copy choice (DP-393), where the
 * API names no copy yet.
 */
export function ComposeForm({
  data,
  replyId = "",
}: {
  data: CrmEmailComposeResponse;
  replyId?: string;
}) {
  const t = useT();
  const id = useId();
  const usable = data.senders.filter((s) => s.blocked === null);
  const [clientKey] = useState(newKey);
  const [mailboxId, setMailboxId] = useState(usable[0]?.id ?? "");
  const [to, setTo] = useState(data.to.join(", "));
  const [cc, setCc] = useState(data.cc.join(", "));
  const [subject, setSubject] = useState(data.subject);
  // EMAIL-SETUP E1: the answered e-mail is quoted only when the author wants it (on by default);
  // the text field holds the author's own words, the quote is shown below it.
  const [body, setBody] = useState("");
  const [withQuote, setWithQuote] = useState(data.quote !== "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<{ to: boolean; cc: boolean }>({ to: false, cc: false });
  const [result, setResult] = useState<{
    outcome: "sent" | "failed" | "existing";
    outbound: CrmEmailOutbound;
  } | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || result?.outbound.status === "SENT") return;
    const toList = splitAddresses(to);
    const ccList = splitAddresses(cc);
    const bad = [...toList.bad, ...ccList.bad];
    if (bad.length) {
      setError(t("crmEmail.compose.invalidAddress", { value: bad.join(", ") }));
      return;
    }
    if (toList.ok.length === 0 || (!body.trim() && !(withQuote && data.quote)) || !mailboxId) {
      setError(t("crmEmail.compose.required"));
      return;
    }
    setBusy(true);
    setError(null);
    setBlocked({ to: false, cc: false });
    const ccSent = ccList.ok.filter((a) => !toList.ok.includes(a));
    const res = await sendEmail({
      clientKey,
      mailboxId,
      to: toList.ok,
      cc: ccSent,
      subject: subject.replace(/[\r\n]+/g, " ").trim(),
      bodyText: composeBody(body, withQuote ? data.quote : ""),
      ...(data.replyTo ? { replyToMessageId: data.replyTo.id } : {}),
      ...(data.person ? { personId: data.person.id } : {}),
      ...(data.company ? { companyId: data.company.id } : {}),
    });
    setBusy(false);
    if (!res.ok) {
      const refused = blockedRecipients(res.details, toList.ok, ccSent);
      if (refused.length) {
        setBlocked({
          to: refused.some((a) => toList.ok.includes(a)),
          cc: refused.some((a) => ccSent.includes(a)),
        });
        setError(t("crmEmail.compose.blockedRecipients", { list: refused.join(", ") }));
        return;
      }
      setError(res.message || t("crmEmail.compose.failed"));
      return;
    }
    setResult(res.data);
  }

  // DP-393: the e-mail is in several of the author's mailboxes (received in one, sent from
  // another): the author chooses the copy answered before anything is filled in.
  if (data.replyCopies.length) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-ink">{t("crmEmail.compose.chooseCopy")}</p>
        <ul className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          {data.replyCopies.map((c) => (
            <li key={c.mailboxId}>
              <Link
                href={`/crm/email/compose?replyTo=${encodeURIComponent(replyId)}&mailboxId=${encodeURIComponent(c.mailboxId)}`}
                className={buttonStyles.secondary}
              >
                {c.direction === "INBOUND"
                  ? t("crmEmail.message.copyReceived", { address: c.address })
                  : t("crmEmail.message.copySent", { address: c.address })}
              </Link>
            </li>
          ))}
        </ul>
      </div>
    );
  }

  if (data.senders.length === 0 || usable.length === 0) {
    return (
      <div className="space-y-3">
        <div className="rounded-xl border border-dashed border-line-strong p-4">
          <p className="text-sm font-medium text-ink">{t("crmEmail.compose.noSender")}</p>
          <p className="mt-1 text-sm text-ink-3">{t("crmEmail.compose.noSenderText")}</p>
          {data.senders.length ? (
            <ul key="blocked" className="mt-2 space-y-1 text-xs text-ink-2">
              {data.senders.map((s) => (
                <li key={s.id}>
                  <span>{s.address}</span>
                  <span>{" · "}</span>
                  <span>{s.blocked ? t(`crmEmail.compose.blocked.${s.blocked}`) : ""}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        <Link href="/crm/email/settings" className={buttonStyles.secondary}>
          <span>{t("crmEmail.client.toSettings")}</span>
        </Link>
      </div>
    );
  }

  const sent = result?.outbound.status === "SENT";
  const locked = busy || sent;
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      {data.person || data.company ? (
        <p key="record" className="text-sm text-ink-2">
          <span>{t("crmEmail.compose.record")}: </span>
          <span className="font-medium text-ink">
            {data.person
              ? (data.person.displayName ?? t("crm.timeline.unnamedPerson"))
              : (data.company?.name ?? "")}
          </span>
        </p>
      ) : null}
      {data.replyTo ? (
        <p key="reply" className="text-sm text-ink-2">
          <span>{t("crmEmail.compose.replyTo")}: </span>
          <Link
            href={messageHref(data.replyTo.id)}
            className="text-petrol-strong underline-offset-2 hover:underline"
          >
            {data.replyTo.subject || t("crmEmail.message.noSubject")}
          </Link>
        </p>
      ) : null}
      <Field label={t("crmEmail.compose.from")} htmlFor={`${id}-from`}>
        <select
          id={`${id}-from`}
          value={mailboxId}
          onChange={(e) => setMailboxId(e.target.value)}
          className={FIELD}
          disabled={locked}
        >
          {data.senders.map((s) => (
            <option key={s.id} value={s.id} disabled={s.blocked !== null}>
              {s.blocked
                ? `${s.address} — ${t(`crmEmail.compose.blocked.${s.blocked}`)}`
                : `${s.address} (${t(`crmEmail.providers.${s.provider}`)})`}
            </option>
          ))}
        </select>
      </Field>
      {data.recipientChoices.length ? (
        <div
          key="choose-recipient"
          role="status"
          className="space-y-2 rounded-xl border border-amber/40 bg-amber-soft px-4 py-3 text-sm text-ink"
        >
          <p>{t("crmEmail.compose.chooseRecipient")}</p>
          <ul className="flex flex-wrap gap-2">
            {data.recipientChoices.map((c) => (
              <li key={c.address}>
                <button
                  type="button"
                  disabled={locked || splitAddresses(to).ok.includes(c.address)}
                  onClick={() => setTo([...splitAddresses(to).ok, c.address].join(", "))}
                  className={buttonStyles.secondary}
                >
                  <span className="break-all">
                    {c.own
                      ? t("crmEmail.compose.addOwnRecipient", { address: c.address })
                      : t("crmEmail.compose.addRecipient", { address: c.address })}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <Field
        label={t("crmEmail.compose.to")}
        htmlFor={`${id}-to`}
        hint={
          data.noAddress ? t("crmEmail.compose.noAddress") : t("crmEmail.compose.recipientsHint")
        }
      >
        <input
          id={`${id}-to`}
          type="text"
          inputMode="email"
          autoComplete="off"
          value={to}
          onChange={(e) => setTo(e.target.value)}
          className={FIELD}
          disabled={locked}
          aria-invalid={blocked.to || undefined}
          aria-describedby={error ? `${id}-error` : undefined}
        />
      </Field>
      <Field label={t("crmEmail.compose.cc")} htmlFor={`${id}-cc`}>
        <input
          id={`${id}-cc`}
          type="text"
          inputMode="email"
          autoComplete="off"
          value={cc}
          onChange={(e) => setCc(e.target.value)}
          className={FIELD}
          disabled={locked}
          aria-invalid={blocked.cc || undefined}
          aria-describedby={error ? `${id}-error` : undefined}
        />
      </Field>
      <Field label={t("crmEmail.compose.subject")} htmlFor={`${id}-subject`}>
        <input
          id={`${id}-subject`}
          type="text"
          value={subject}
          maxLength={998}
          onChange={(e) => setSubject(e.target.value)}
          className={FIELD}
          disabled={locked}
        />
      </Field>
      <Field label={t("crmEmail.compose.body")} htmlFor={`${id}-body`}>
        <textarea
          id={`${id}-body`}
          value={body}
          rows={12}
          maxLength={100_000}
          onChange={(e) => setBody(e.target.value)}
          className={TEXTAREA}
          disabled={locked}
        />
      </Field>
      {data.quote ? (
        <div key="quote" className="space-y-2">
          <label className="flex items-center gap-2 text-sm text-ink">
            <input
              type="checkbox"
              checked={withQuote}
              onChange={(e) => setWithQuote(e.target.checked)}
              disabled={locked}
              className="accent-[var(--color-petrol)]"
            />
            <span>{t("crmEmail.compose.includeQuote")}</span>
          </label>
          {withQuote ? (
            <pre
              key="preview"
              aria-label={t("crmEmail.compose.quotePreview")}
              className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-line bg-surface-2 px-3 py-2 text-xs text-ink-2"
            >
              {data.quote.replace(/^\n+/, "")}
            </pre>
          ) : null}
        </div>
      ) : null}
      {data.sendMode === "TEST" ? (
        <p
          key="restricted"
          className="rounded-lg border border-amber/40 bg-amber-soft px-3 py-2 text-xs text-ink"
        >
          {t("crmEmail.compose.restricted")}
        </p>
      ) : null}
      <p className="text-xs text-ink-3">{t("crmEmail.compose.manualNote")}</p>
      {error ? (
        <div key="error" id={`${id}-error`}>
          <FormMessage kind="error">
            <span>{error}</span>
          </FormMessage>
        </div>
      ) : null}
      {result ? (
        result.outbound.status === "SENT" ? (
          <FormMessage key="sent" kind="success">
            <span>
              {result.outcome === "existing"
                ? t("crmEmail.compose.existing")
                : t("crmEmail.compose.sent")}
            </span>
            {result.outbound.messageId ? (
              <span key="open">
                {" "}
                <Link
                  href={messageHref(result.outbound.messageId)}
                  className="font-medium underline underline-offset-2"
                >
                  {t("crmEmail.compose.openSent")}
                </Link>
              </span>
            ) : null}
          </FormMessage>
        ) : (
          <FormMessage key="failed" kind="error">
            <span>
              {result.outcome === "existing"
                ? t("crmEmail.compose.existing")
                : `${t("crmEmail.compose.failed")} ${sendErrorText(result.outbound.lastErrorCode, t)}`}
            </span>
            {result.outbound.outcomeUncertain ? (
              <span key="uncertain"> {t("crmEmail.outbox.uncertain")}</span>
            ) : null}
            <span key="outbox">
              {" "}
              <Link href="/crm/email/outbox" className="font-medium underline underline-offset-2">
                {t("crmEmail.compose.toOutbox")}
              </Link>
            </span>
          </FormMessage>
        )
      ) : null}
      {!sent && !(result && result.outbound.status === "FAILED") ? (
        <button key="send" type="submit" disabled={busy} className={buttonStyles.primary}>
          {busy ? <Spinner size={14} /> : null}
          <span>{busy ? t("crmEmail.compose.sending") : t("crmEmail.compose.send")}</span>
        </button>
      ) : null}
    </form>
  );
}
