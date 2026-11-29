"use client";
/**
 * CRM-6 (ADR-032 D15): connecting a mailbox and the list of mailboxes. Connecting sends the
 * browser to the provider's consent page (reading and, since CRM R3, sending; no password is ever
 * asked for here). A mailbox approved for reading only (CRM-6) shows "Reads only" and its owner
 * approves it again for sending — the same consent flow, the mailbox and its e-mails stay;
 * the provider comes back to /crm/email/callback. Providers without an OAuth application in this
 * deployment show "Not configured" and cannot be chosen.
 */
import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import type { CrmEmailOverviewResponse, CrmMailbox, CrmMailboxProvider } from "@dream/contracts";
import { disconnectMailbox, startConnect } from "../../lib/crm-email-client";
import { ADMIN_TIME_ZONE } from "../../lib/i18n/config";
import { dateTimeFormat } from "../../lib/i18n/format";
import type { Translate } from "../../lib/i18n/types";
import { Field, FIELD, FormMessage, SITE_SHORT } from "../catalog/parts";
import { ConfirmDialog } from "../dialog";
import { useAdminLocale, useT } from "../i18n/locale-provider";
import { buttonStyles, cx, Spinner, StatusPill, type PillTone } from "../ui";

const STATUS_TONE: Record<CrmMailbox["status"], PillTone> = {
  CONNECTED: "success",
  ERROR: "amber",
  REAUTH_REQUIRED: "danger",
  DISCONNECTED: "neutral",
};

const KNOWN_CODES = [
  "token_revoked",
  "invalid_grant",
  "permission_denied",
  "rate_limited",
  "provider_refused",
  "provider_unavailable",
  "network_error",
  "timeout",
  "bad_response",
  "cursor_expired",
  "not_configured",
  "owner_no_access",
  "token_unreadable",
  "sync_failed",
] as const;

/**
 * DP-366: the label of the approve-again button. A mailbox that needs a new consent says why:
 * the read permission (the provider refused reading) or the consent itself (withdrawn, expired,
 * unreadable); a working mailbox approved for reading only is approved again for sending.
 */
export function reapproveLabel(m: Pick<CrmMailbox, "status" | "lastErrorCode">, t: Translate) {
  if (m.status !== "REAUTH_REQUIRED") return t("crmEmail.mailboxes.reapprove");
  return m.lastErrorCode === "permission_denied"
    ? t("crmEmail.mailboxes.reapproveRead")
    : t("crmEmail.mailboxes.reapproveConsent");
}

export function errorCodeText(code: string, t: Translate): string {
  return (KNOWN_CODES as readonly string[]).includes(code)
    ? t(`crmEmail.errorCodes.${code as (typeof KNOWN_CODES)[number]}`)
    : t("crmEmail.errorCodes.other", { code });
}

export function ConnectMailbox({ overview }: { overview: CrmEmailOverviewResponse }) {
  const t = useT();
  const id = useId();
  const sites = overview.sites.filter((s) => s.canConnect);
  const providers = overview.providers;
  const firstReady = providers.find((p) => p.configured)?.provider ?? null;
  const [siteId, setSiteId] = useState(sites[0]?.id ?? "");
  const [provider, setProvider] = useState<CrmMailboxProvider | null>(firstReady);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!siteId || !provider) return;
    setBusy(true);
    setError(null);
    const res = await startConnect(siteId, provider);
    if (!res.ok) {
      setBusy(false);
      setError(res.message || t("crmEmail.connect.failed"));
      return;
    }
    // The provider's consent page (or, in test mode, straight back to the callback page).
    window.location.assign(res.data.authorizeUrl);
  }

  if (sites.length === 0) {
    return <p className="text-sm text-ink-3">{t("crmEmail.connect.noSites")}</p>;
  }
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <fieldset>
        <legend className="mb-2 text-sm font-medium text-ink">
          {t("crmEmail.connect.provider")}
        </legend>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {providers.map((p) => {
            const selected = provider === p.provider;
            return (
              <label
                key={p.provider}
                className={cx(
                  "flex cursor-pointer items-start gap-3 rounded-xl border p-4 transition-colors",
                  !p.configured && "cursor-not-allowed opacity-70",
                  selected ? "border-petrol bg-petrol-soft/60" : "border-line-strong bg-surface",
                )}
              >
                <input
                  type="radio"
                  name={`${id}-provider`}
                  value={p.provider}
                  checked={selected}
                  disabled={!p.configured || busy}
                  onChange={() => setProvider(p.provider)}
                  className="mt-1 accent-[var(--color-petrol)]"
                />
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-ink">
                    {t(`crmEmail.providers.${p.provider}`)}
                  </span>
                  <span className="mt-1 block">
                    {p.configured ? (
                      <StatusPill key="ready" tone="success">
                        {t("crmEmail.providers.configured")}
                      </StatusPill>
                    ) : (
                      <StatusPill key="missing" tone="neutral">
                        {t("crmEmail.providers.notConfigured")}
                      </StatusPill>
                    )}
                  </span>
                  {!p.configured ? (
                    <span key="why" className="mt-1.5 block text-xs text-ink-3">
                      {t("crmEmail.providers.notConfiguredText")}
                    </span>
                  ) : null}
                  {p.missing.length ? (
                    <code key="vars" className="mt-1 block break-all text-xs text-ink-2">
                      {t("crmEmail.setup.missingVars", { variables: p.missing.join(", ") })}
                    </code>
                  ) : null}
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>
      {sites.length > 1 ? (
        <Field key="site" label={t("crmEmail.connect.site")} htmlFor={`${id}-site`}>
          <select
            id={`${id}-site`}
            value={siteId}
            onChange={(e) => setSiteId(e.target.value)}
            className={FIELD}
            disabled={busy}
          >
            {sites.map((s) => (
              <option key={s.id} value={s.id}>
                {SITE_SHORT[s.key]}
              </option>
            ))}
          </select>
        </Field>
      ) : null}
      <p className="text-xs text-ink-3">{t("crmEmail.connect.hint")}</p>
      {error ? (
        <FormMessage key="error" kind="error">
          <span>{error}</span>
        </FormMessage>
      ) : null}
      <button
        type="submit"
        disabled={busy || !provider || !siteId}
        className={buttonStyles.primary}
      >
        {busy ? <Spinner size={14} /> : null}
        <span>{busy ? t("crmEmail.connect.busy") : t("crmEmail.connect.submit")}</span>
      </button>
    </form>
  );
}

export function MailboxList({ mailboxes }: { mailboxes: readonly CrmMailbox[] }) {
  const t = useT();
  const locale = useAdminLocale();
  const router = useRouter();
  const DATE = dateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: ADMIN_TIME_ZONE,
  });
  const [confirm, setConfirm] = useState<CrmMailbox | null>(null);
  const [approving, setApproving] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const when = (v: string | null) => (v ? DATE.format(new Date(v)) : t("crmEmail.mailboxes.never"));

  async function disconnect() {
    if (!confirm) return;
    setPending(true);
    setError(null);
    const res = await disconnectMailbox(confirm.id);
    setPending(false);
    if (!res.ok) {
      setError(res.message || t("crmEmail.mailboxes.disconnectFailed"));
      return;
    }
    setConfirm(null);
    setDone(t("crmEmail.mailboxes.disconnected"));
    router.refresh();
  }

  /** CRM R3: the same consent again (send scope); the provider comes back to the callback page. */
  async function reapprove(m: CrmMailbox) {
    setApproving(m.id);
    setError(null);
    setDone(null);
    const res = await startConnect(m.siteId, m.provider);
    if (!res.ok) {
      setApproving(null);
      setError(res.message || t("crmEmail.connect.failed"));
      return;
    }
    window.location.assign(res.data.authorizeUrl);
  }

  if (mailboxes.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-line-strong p-4">
        <p className="text-sm font-medium text-ink">{t("crmEmail.mailboxes.empty")}</p>
        <p className="mt-1 text-sm text-ink-3">{t("crmEmail.mailboxes.emptyText")}</p>
      </div>
    );
  }
  return (
    <div className="space-y-3">
      {done ? (
        <FormMessage key="done" kind="success">
          <span>{done}</span>
        </FormMessage>
      ) : null}
      {error && !confirm ? (
        <FormMessage key="error" kind="error">
          <span>{error}</span>
        </FormMessage>
      ) : null}
      <ul className="space-y-3">
        {mailboxes.map((m) => (
          <li key={m.id} className="rounded-xl border border-line bg-surface p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="break-all text-sm font-semibold text-ink">{m.address}</p>
                <p className="mt-0.5 text-xs text-ink-3">
                  {t(`crmEmail.providers.${m.provider}`)} · {SITE_SHORT[m.siteKey]}
                  {m.mine ? (
                    <span key="mine"> · {t("crmEmail.mailboxes.mine")}</span>
                  ) : (
                    <span key="owner">
                      {" · "}
                      {t("crmEmail.mailboxes.owner")}: {m.owner.displayName}
                    </span>
                  )}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <StatusPill tone={STATUS_TONE[m.status]}>
                  {t(`crmEmail.status.${m.status}`)}
                </StatusPill>
                {m.status !== "DISCONNECTED" ? (
                  <StatusPill key="send" tone={m.sendScope ? "petrol" : "neutral"}>
                    {m.sendScope
                      ? t("crmEmail.mailboxes.canSend")
                      : t("crmEmail.mailboxes.readOnly")}
                  </StatusPill>
                ) : null}
                {m.canDisconnect ? (
                  <button
                    key="disconnect"
                    type="button"
                    onClick={() => {
                      setError(null);
                      setDone(null);
                      setConfirm(m);
                    }}
                    className={buttonStyles.ghost}
                  >
                    {t("crmEmail.mailboxes.disconnect")}
                  </button>
                ) : null}
              </div>
            </div>
            <dl className="mt-3 grid grid-cols-1 gap-x-6 gap-y-1.5 text-xs sm:grid-cols-2">
              <div className="flex gap-2">
                <dt className="text-ink-3">{t("crmEmail.mailboxes.lastSuccess")}:</dt>
                <dd className="text-ink">{when(m.lastSuccessAt)}</dd>
              </div>
              <div className="flex gap-2">
                <dt className="text-ink-3">{t("crmEmail.mailboxes.stored")}:</dt>
                <dd className="tabular-nums text-ink">{m.messagesStored}</dd>
              </div>
              {m.status === "CONNECTED" || m.status === "ERROR" ? (
                <div key="next" className="flex gap-2">
                  <dt className="text-ink-3">{t("crmEmail.mailboxes.nextSync")}:</dt>
                  <dd className="text-ink">{when(m.nextSyncAt)}</dd>
                </div>
              ) : null}
              {m.lastErrorAt ? (
                <div key="failed-at" className="flex gap-2">
                  <dt className="text-ink-3">{t("crmEmail.mailboxes.lastFailure")}:</dt>
                  <dd className="text-ink">{when(m.lastErrorAt)}</dd>
                </div>
              ) : null}
              {m.lastErrorCode ? (
                <div key="error" className="flex gap-2 sm:col-span-2">
                  <dt className="shrink-0 text-ink-3">{t("crmEmail.mailboxes.error")}:</dt>
                  <dd className={m.status === "ERROR" ? "text-amber-ink" : "text-danger"}>
                    {errorCodeText(m.lastErrorCode, t)}
                  </dd>
                </div>
              ) : null}
            </dl>
            {m.status === "ERROR" ? (
              <p key="retry" className="mt-2 text-xs text-ink-3" role="status">
                {t("crmEmail.mailboxes.retryNote")}
              </p>
            ) : null}
            {m.mine &&
            m.status !== "DISCONNECTED" &&
            (!m.sendScope || m.status === "REAUTH_REQUIRED") ? (
              <div key="reapprove" className="mt-3 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  disabled={approving !== null}
                  onClick={() => void reapprove(m)}
                  className={buttonStyles.secondary}
                >
                  {approving === m.id ? <Spinner size={14} /> : null}
                  <span>{reapproveLabel(m, t)}</span>
                </button>
                {!m.sendScope && m.status !== "REAUTH_REQUIRED" ? (
                  <span key="why" className="text-xs text-ink-3">
                    {t("crmEmail.mailboxes.reapproveHint")}
                  </span>
                ) : null}
              </div>
            ) : null}
            {m.status === "DISCONNECTED" || m.status === "REAUTH_REQUIRED" ? (
              m.mine ? (
                <p key="hint" className="mt-2 text-xs text-ink-3">
                  {t("crmEmail.mailboxes.reconnectHint")}
                </p>
              ) : null
            ) : null}
          </li>
        ))}
      </ul>
      {confirm ? (
        <ConfirmDialog
          title={t("crmEmail.mailboxes.disconnect")}
          text={t("crmEmail.mailboxes.disconnectConfirm")}
          confirmLabel={
            pending ? t("crmEmail.mailboxes.disconnecting") : t("crmEmail.mailboxes.disconnect")
          }
          cancelLabel={t("crmEmail.common.cancel")}
          danger
          pending={pending}
          error={error}
          onConfirm={() => void disconnect()}
          onCancel={() => setConfirm(null)}
        />
      ) : null}
    </div>
  );
}
