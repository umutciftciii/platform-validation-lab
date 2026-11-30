"use client";
/**
 * CRM-6 (ADR-032 D15): connecting a mailbox and the list of mailboxes. Connecting sends the
 * browser to the provider's consent page (reading and, since CRM R3, sending; no password is ever
 * asked for here). A mailbox approved for reading only (CRM-6) shows "Reads only" and its owner
 * approves it again for sending — the same consent flow, the mailbox and its e-mails stay;
 * the provider comes back to /crm/email/callback. Providers without an OAuth application in this
 * deployment show "Not configured" and cannot be chosen.
 *
 * EMAIL-SETUP E1: "My accounts" — a button per provider ("Connect with Gmail", "Connect with
 * Microsoft 365"), the connected accounts, "Authorise again" on each of one's own (also when it
 * works) and "Disconnect". Staff never see the platform's OAuth set-up here.
 *
 * EMAIL-SETUP E2: a third choice, "Other e-mail account (IMAP / SMTP)", opens the settings wizard
 * (email-imap.tsx) instead of a consent page; an IMAP account shows its servers to its owner and
 * "Change settings" / "Enter the password again" / "Connect again" open the same wizard.
 */
import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import type {
  CrmEmailOverviewResponse,
  CrmImapConnectResponse,
  CrmMailbox,
  CrmMailboxProvider,
} from "@dream/contracts";
import { disconnectMailbox, startConnect } from "../../lib/crm-email-client";
import { ADMIN_TIME_ZONE } from "../../lib/i18n/config";
import { dateTimeFormat } from "../../lib/i18n/format";
import type { Translate } from "../../lib/i18n/types";
import { Field, FIELD, FormMessage, SITE_SHORT } from "../catalog/parts";
import { ConfirmDialog } from "../dialog";
import { useAdminLocale, useT } from "../i18n/locale-provider";
import { buttonStyles, cx, Spinner, StatusPill, type PillTone } from "../ui";
import { endpointText, ImapAccountForm } from "./email-imap";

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
  // EMAIL-SETUP E2 (IMAP / SMTP)
  "auth_failed",
  "connection_refused",
  "host_not_found",
  "certificate_invalid",
  "tls_required",
  "server_not_allowed",
  "connection_failed",
] as const;

/** EMAIL-SETUP E2: the success text of the IMAP wizard. */
function imapDoneText(outcome: CrmImapConnectResponse["outcome"], t: Translate): string {
  return outcome === "connected"
    ? t("crmEmail.imap.connected")
    : outcome === "updated"
      ? t("crmEmail.imap.updated")
      : t("crmEmail.imap.reconnected");
}

/**
 * DP-366: the label of the approve-again button. A mailbox that needs a new consent says why:
 * the read permission (the provider refused reading) or the consent itself (withdrawn, expired,
 * unreadable); a working mailbox approved for reading only is approved again for sending.
 */
export function reapproveLabel(
  m: Pick<CrmMailbox, "status" | "lastErrorCode"> & { sendScope?: boolean },
  t: Translate,
) {
  // EMAIL-SETUP E1: a disconnected mailbox is connected again; a working one with sending can
  // always be authorised again (e.g. after changing its Google or Microsoft account settings).
  if (m.status === "DISCONNECTED") return t("crmEmail.mailboxes.reconnect");
  if (m.status !== "REAUTH_REQUIRED") {
    return m.sendScope === true
      ? t("crmEmail.mailboxes.reauthorize")
      : t("crmEmail.mailboxes.reapprove");
  }
  return m.lastErrorCode === "permission_denied"
    ? t("crmEmail.mailboxes.reapproveRead")
    : t("crmEmail.mailboxes.reapproveConsent");
}

/** EMAIL-SETUP E2: the action on one's own IMAP mailbox (the settings wizard). */
export function imapActionLabel(m: Pick<CrmMailbox, "status">, t: Translate): string {
  if (m.status === "DISCONNECTED") return t("crmEmail.mailboxes.reconnect");
  if (m.status === "REAUTH_REQUIRED") return t("crmEmail.imap.reenter");
  return t("crmEmail.imap.edit");
}

export function errorCodeText(code: string, t: Translate): string {
  return (KNOWN_CODES as readonly string[]).includes(code)
    ? t(`crmEmail.errorCodes.${code as (typeof KNOWN_CODES)[number]}`)
    : t("crmEmail.errorCodes.other", { code });
}

/**
 * EMAIL-SETUP E1: "Connect with Gmail" / "Connect with Microsoft 365" — one button per provider
 * (the site first when the caller connects on several). A provider the platform has not set up is
 * shown with a plain reason; staff are never asked for an OAuth client or console detail.
 */
export function ConnectMailbox({ overview }: { overview: CrmEmailOverviewResponse }) {
  const t = useT();
  const id = useId();
  const sites = overview.sites.filter((s) => s.canConnect);
  const [siteId, setSiteId] = useState(sites[0]?.id ?? "");
  const [busy, setBusy] = useState<CrmMailboxProvider | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [imapOpen, setImapOpen] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const router = useRouter();

  async function connect(e: FormEvent, provider: CrmMailboxProvider) {
    e.preventDefault();
    if (!siteId) return;
    setDone(null);
    // EMAIL-SETUP E2: IMAP / SMTP is set up with its settings, not on a consent page.
    if (provider === "IMAP") {
      setError(null);
      setImapOpen(true);
      return;
    }
    setBusy(provider);
    setError(null);
    const res = await startConnect(siteId, provider);
    if (!res.ok) {
      setBusy(null);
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
    <div className="space-y-4">
      {sites.length > 1 ? (
        <Field key="site" label={t("crmEmail.connect.site")} htmlFor={`${id}-site`}>
          <select
            id={`${id}-site`}
            value={siteId}
            onChange={(e) => setSiteId(e.target.value)}
            className={FIELD}
            disabled={busy !== null}
          >
            {sites.map((s) => (
              <option key={s.id} value={s.id}>
                {SITE_SHORT[s.key]}
              </option>
            ))}
          </select>
        </Field>
      ) : null}
      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {overview.providers.map((p) => (
          <li
            key={p.provider}
            className={cx(
              "flex flex-col gap-3 rounded-xl border p-4",
              p.configured ? "border-line-strong bg-surface" : "border-line bg-surface-2/60",
              p.provider === "IMAP" && "sm:col-span-2",
            )}
          >
            <div className="min-w-0">
              <p className="text-sm font-medium text-ink">
                {t(`crmEmail.providers.${p.provider}`)}
              </p>
              {!p.configured ? (
                <p key="why" className="mt-1 text-xs text-ink-3">
                  {t(`crmEmail.providers.reason.${p.reason ?? "not_configured"}`)}
                </p>
              ) : null}
              {p.missing.length ? (
                <code key="vars" className="mt-1 block break-all text-xs text-ink-2">
                  {t("crmEmail.setup.missingVars", { variables: p.missing.join(", ") })}
                </code>
              ) : null}
              {p.provider === "IMAP" && p.configured ? (
                <p key="for" className="mt-1 text-xs text-ink-3">
                  {t("crmEmail.connect.imapFor")}
                </p>
              ) : null}
            </div>
            <form onSubmit={(e) => void connect(e, p.provider)} className="mt-auto">
              <button
                type="submit"
                aria-expanded={p.provider === "IMAP" ? imapOpen : undefined}
                disabled={
                  !p.configured || busy !== null || !siteId || (p.provider === "IMAP" && imapOpen)
                }
                className={cx(buttonStyles.primary, "w-full justify-center sm:w-auto")}
              >
                {busy === p.provider ? <Spinner size={14} /> : null}
                <span>
                  {busy === p.provider
                    ? t("crmEmail.connect.busy")
                    : t(`crmEmail.connect.with.${p.provider}`)}
                </span>
              </button>
            </form>
          </li>
        ))}
      </ul>
      {imapOpen && siteId ? (
        <ImapAccountForm
          key={`imap-${siteId}`}
          siteId={siteId}
          onClose={() => setImapOpen(false)}
          onDone={(outcome) => {
            setImapOpen(false);
            setDone(imapDoneText(outcome, t));
            router.refresh();
          }}
        />
      ) : null}
      {done ? (
        <FormMessage key="done" kind="success">
          <span>{done}</span>
        </FormMessage>
      ) : null}
      <p className="text-xs text-ink-3">{t("crmEmail.connect.hint")}</p>
      {error ? (
        <FormMessage key="error" kind="error">
          <span>{error}</span>
        </FormMessage>
      ) : null}
    </div>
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
  /** EMAIL-SETUP E2: the IMAP mailbox whose settings form is open. */
  const [editing, setEditing] = useState<string | null>(null);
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
    if (m.provider === "IMAP") {
      setError(null);
      setDone(null);
      setEditing(m.id);
      return;
    }
    setApproving(m.id);
    setError(null);
    setDone(null);
    const res = await startConnect(m.siteId, m.provider as "GMAIL" | "MICROSOFT");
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
              {m.server ? (
                <div key="servers" className="flex gap-2 sm:col-span-2">
                  <dt className="sr-only">{t("crmEmail.imap.editTitle")}</dt>
                  <dd className="break-all text-ink-2">
                    {t("crmEmail.imap.servers", {
                      imap: endpointText(m.server.imap, t),
                      smtp: endpointText(m.server.smtp, t),
                    })}
                  </dd>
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
            {m.mine ? (
              <div key="reapprove" className="mt-3 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  disabled={approving !== null}
                  onClick={() => void reapprove(m)}
                  className={buttonStyles.secondary}
                >
                  {approving === m.id ? <Spinner size={14} /> : null}
                  <span>
                    {m.provider === "IMAP" ? imapActionLabel(m, t) : reapproveLabel(m, t)}
                  </span>
                </button>
                {m.provider !== "IMAP" &&
                !m.sendScope &&
                m.status !== "REAUTH_REQUIRED" &&
                m.status !== "DISCONNECTED" ? (
                  <span key="why" className="text-xs text-ink-3">
                    {t("crmEmail.mailboxes.reapproveHint")}
                  </span>
                ) : null}
              </div>
            ) : null}
            {editing === m.id ? (
              <div key="imap-form" className="mt-3">
                <ImapAccountForm
                  siteId={m.siteId}
                  mailbox={m}
                  onClose={() => setEditing(null)}
                  onDone={(outcome) => {
                    setEditing(null);
                    setDone(imapDoneText(outcome, t));
                    router.refresh();
                  }}
                />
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
