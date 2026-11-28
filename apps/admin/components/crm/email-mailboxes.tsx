"use client";
/**
 * CRM-6 (ADR-032 D15): connecting a mailbox and the list of mailboxes. Connecting sends the
 * browser to the provider's consent page (read-only access; no password is ever asked for here);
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
              {m.status !== "DISCONNECTED" ? (
                <div key="next" className="flex gap-2">
                  <dt className="text-ink-3">{t("crmEmail.mailboxes.nextSync")}:</dt>
                  <dd className="text-ink">{when(m.nextSyncAt)}</dd>
                </div>
              ) : null}
              {m.lastErrorCode ? (
                <div key="error" className="flex gap-2 sm:col-span-2">
                  <dt className="text-ink-3">{t("crmEmail.mailboxes.error")}:</dt>
                  <dd className="text-danger">
                    {errorCodeText(m.lastErrorCode, t)} ({when(m.lastErrorAt)})
                  </dd>
                </div>
              ) : null}
            </dl>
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
