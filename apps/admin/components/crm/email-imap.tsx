"use client";
/**
 * EMAIL-SETUP E2 (DP-373, ADR-032 D21): connecting an IMAP / SMTP account (cPanel / Plesk
 * hosting, Zoho Mail, a hosting company's business mail, an own server) and changing its settings.
 *
 * A small wizard: first the e-mail address only; the API looks the settings up (known services,
 * autoconfig, DNS) and says how it found them. Then the password (or app password), the user name
 * and the sender name; the servers under "Advanced settings" — opened by itself when nothing was
 * found, always editable. "Test connection" (IMAP and SMTP login, each with its own result) and
 * "Connect account" are separate; connecting checks again and connects only when both pass.
 * Changing a connected account's settings starts on the second step; an empty password keeps the
 * saved one (it is never shown). Reason codes are worded here; no server text is ever shown.
 */
import { useId, useState, type FormEvent } from "react";
import {
  CRM_IMAP_PORTS,
  CRM_SMTP_PORTS,
  type CrmImapConnectResponse,
  type CrmImapDiscoverResponse,
  type CrmImapTestResponse,
  type CrmMailbox,
  type CrmMailEndpoint,
  type CrmMailSecurity,
  type CrmSentCopy,
  type CrmEmailHistoryDays,
} from "@dream/contracts";
import { imapConnect, imapDiscover, imapTest } from "../../lib/crm-email-client";
import type { Translate } from "../../lib/i18n/types";
import { Field, FIELD, FormMessage } from "../catalog/parts";
import { useT } from "../i18n/locale-provider";
import { buttonStyles, cx, Spinner } from "../ui";

const CHECK_CODES = [
  "auth_failed",
  "connection_refused",
  "host_not_found",
  "timeout",
  "certificate_invalid",
  "tls_required",
  "server_not_allowed",
  "network_error",
  "sender_refused",
  "bad_response",
] as const;

/** The plain-words reason of one check (IMAP or SMTP). */
export function checkText(code: string | null, t: Translate): string {
  if (code && (CHECK_CODES as readonly string[]).includes(code)) {
    return t(`crmEmail.imap.codes.${code as (typeof CHECK_CODES)[number]}`);
  }
  return t("crmEmail.imap.codes.other", { code: code ?? "?" });
}

const ADDRESS = /^[^@\s<>"(),;:]+@[^@\s<>"(),;:]+\.[^@\s<>"(),;:]+$/;

/** `host:port (TLS)` for the account list. */
export function endpointText(e: CrmMailEndpoint, t: Translate): string {
  return `${e.host}:${e.port} (${e.security === "tls" ? t("crmEmail.imap.tls") : t("crmEmail.imap.starttls")})`;
}

interface FormState {
  address: string;
  username: string;
  password: string;
  senderName: string;
  imap: CrmMailEndpoint;
  smtp: CrmMailEndpoint;
  sentCopy: CrmSentCopy;
}

const blankEndpoint = (port: number, security: CrmMailSecurity): CrmMailEndpoint => ({
  host: "",
  port,
  security,
});

function EndpointFields({
  id,
  legend,
  value,
  ports,
  onChange,
  disabled,
}: {
  id: string;
  legend: string;
  value: CrmMailEndpoint;
  ports: Readonly<Record<number, readonly CrmMailSecurity[]>>;
  onChange: (v: CrmMailEndpoint) => void;
  disabled: boolean;
}) {
  const t = useT();
  const allowed = ports[value.port] ?? [];
  return (
    <fieldset className="min-w-0 space-y-3 rounded-xl border border-line p-3 sm:p-4">
      <legend className="px-1 text-sm font-medium text-ink">{legend}</legend>
      <Field label={t("crmEmail.imap.host")} htmlFor={`${id}-host`}>
        <input
          id={`${id}-host`}
          type="text"
          inputMode="url"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          value={value.host}
          onChange={(e) => onChange({ ...value, host: e.target.value.trim().toLowerCase() })}
          className={FIELD}
          placeholder="mail.example.com"
          disabled={disabled}
          required
        />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label={t("crmEmail.imap.port")} htmlFor={`${id}-port`}>
          <select
            id={`${id}-port`}
            value={value.port}
            onChange={(e) => {
              const port = Number(e.target.value);
              const options = ports[port] ?? [];
              onChange({
                ...value,
                port,
                security: options.includes(value.security) ? value.security : options[0]!,
              });
            }}
            className={FIELD}
            disabled={disabled}
          >
            {Object.keys(ports).map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t("crmEmail.imap.security")} htmlFor={`${id}-security`}>
          <select
            id={`${id}-security`}
            value={value.security}
            onChange={(e) => onChange({ ...value, security: e.target.value as CrmMailSecurity })}
            className={FIELD}
            disabled={disabled || allowed.length < 2}
          >
            {allowed.map((s) => (
              <option key={s} value={s}>
                {s === "tls" ? t("crmEmail.imap.tls") : t("crmEmail.imap.starttls")}
              </option>
            ))}
          </select>
        </Field>
      </div>
    </fieldset>
  );
}

function CheckResult({ result }: { result: CrmImapTestResponse }) {
  const t = useT();
  const line = (ok: boolean, okText: string, failText: string) => (
    <li className={cx("flex items-start gap-2", ok ? "text-success" : "text-danger")}>
      <span aria-hidden="true">{ok ? "✓" : "✕"}</span>
      <span>{ok ? okText : failText}</span>
    </li>
  );
  return (
    <div
      role="status"
      className={cx(
        "rounded-lg px-3 py-2 text-sm ring-1 ring-inset",
        result.ok ? "bg-success-soft ring-success/25" : "bg-danger-soft ring-danger/25",
      )}
    >
      <p className={cx("font-medium", result.ok ? "text-success" : "text-danger")}>
        {result.ok ? t("crmEmail.imap.testOk") : t("crmEmail.imap.testFailed")}
      </p>
      <ul className="mt-1 space-y-0.5">
        {line(
          result.imap.ok,
          t("crmEmail.imap.imapOk"),
          t("crmEmail.imap.imapFailed", { reason: checkText(result.imap.code, t) }),
        )}
        {line(
          result.smtp.ok,
          t("crmEmail.imap.smtpOk"),
          t("crmEmail.imap.smtpFailed", { reason: checkText(result.smtp.code, t) }),
        )}
      </ul>
    </div>
  );
}

/**
 * The wizard. `mailbox`: change that IMAP mailbox's settings (also to enter the password again or
 * to connect it again); else a new account on `siteId`.
 */
export function ImapAccountForm({
  siteId,
  mailbox,
  historyDays,
  onClose,
  onDone,
}: {
  siteId: string;
  mailbox?: CrmMailbox;
  /** EMAIL-SETUP E3: the history period of a new account (the connect form's choice). */
  historyDays?: CrmEmailHistoryDays;
  onClose: () => void;
  /** Connected, reconnected or saved (the caller shows it and refreshes the page). */
  onDone: (outcome: CrmImapConnectResponse["outcome"]) => void;
}) {
  const t = useT();
  const id = useId();
  const editing = mailbox !== undefined && mailbox.server !== null;
  // A disconnected mailbox has no saved password any more: it is entered again.
  const needsPassword = !editing || mailbox.status === "DISCONNECTED";
  const [step, setStep] = useState<"address" | "settings">(editing ? "settings" : "address");
  const [form, setForm] = useState<FormState>(() =>
    editing && mailbox.server
      ? {
          address: mailbox.address,
          username: mailbox.server.username,
          password: "",
          senderName: mailbox.server.senderName ?? "",
          imap: { ...mailbox.server.imap },
          smtp: { ...mailbox.server.smtp },
          sentCopy: mailbox.server.sentCopy,
        }
      : {
          address: "",
          username: "",
          password: "",
          senderName: "",
          imap: blankEndpoint(993, "tls"),
          smtp: blankEndpoint(465, "tls"),
          sentCopy: "append",
        },
  );
  const [found, setFound] = useState<CrmImapDiscoverResponse | null>(null);
  const [advanced, setAdvanced] = useState(editing);
  const [busy, setBusy] = useState<"discover" | "test" | "connect" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CrmImapTestResponse | null>(null);
  const set = (patch: Partial<FormState>) => {
    setForm((f) => ({ ...f, ...patch }));
    setResult(null);
  };

  async function discover(e: FormEvent) {
    e.preventDefault();
    const address = form.address.trim().toLowerCase();
    if (!ADDRESS.test(address)) {
      setError(t("crmEmail.imap.addressRequired"));
      return;
    }
    setBusy("discover");
    setError(null);
    const res = await imapDiscover(siteId, address);
    setBusy(null);
    if (!res.ok) {
      setError(res.message || t("crmEmail.imap.failed"));
      return;
    }
    const d = res.data;
    setFound(d);
    setForm((f) => ({
      ...f,
      address,
      username: d.username || address,
      imap: d.imap ?? { ...f.imap, host: "" },
      smtp: d.smtp ?? { ...f.smtp, host: "" },
      sentCopy: d.sentCopy,
    }));
    // Nothing found: the servers are entered by hand.
    setAdvanced(d.imap === null || d.smtp === null);
    setStep("settings");
  }

  const body = () => ({
    siteId: mailbox?.siteId ?? siteId,
    address: form.address,
    username: form.username.trim() || form.address,
    ...(form.password ? { password: form.password } : {}),
    imap: form.imap,
    smtp: form.smtp,
    senderName: form.senderName.trim() || null,
    sentCopy: form.sentCopy,
    ...(found ? { source: found.source } : {}),
    ...(editing ? { mailboxId: mailbox.id } : {}),
    ...(!mailbox && historyDays ? { historyDays } : {}),
  });

  const ready = (): boolean => {
    if (!form.imap.host || !form.smtp.host) {
      setAdvanced(true);
      setError(t("crmEmail.imap.serversRequired"));
      return false;
    }
    if (needsPassword && !form.password) {
      setError(t("crmEmail.imap.passwordRequired"));
      return false;
    }
    return true;
  };

  async function test() {
    setError(null);
    setResult(null);
    if (!ready()) return;
    setBusy("test");
    const res = await imapTest(body());
    setBusy(null);
    if (!res.ok) {
      setError(res.message || t("crmEmail.imap.failed"));
      return;
    }
    setResult(res.data);
  }

  async function connect(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setResult(null);
    if (!ready()) return;
    setBusy("connect");
    const res = await imapConnect(body());
    setBusy(null);
    if (!res.ok) {
      // The check failed: each side with its own reason, as "Test connection" shows them.
      const imap = res.details?.find((d) => d.path === "imap");
      const smtp = res.details?.find((d) => d.path === "smtp");
      if (
        res.status === 409 &&
        (imap || smtp) &&
        !res.details?.some((d) => d.path !== "imap" && d.path !== "smtp")
      ) {
        setResult({
          ok: false,
          imap: imap ? { ok: false, code: imap.rule } : { ok: true, code: null },
          smtp: smtp ? { ok: false, code: smtp.rule } : { ok: true, code: null },
        });
        return;
      }
      setError(res.message || t("crmEmail.imap.failed"));
      return;
    }
    onDone(res.data.outcome);
  }

  const disabled = busy !== null;
  return (
    <section
      aria-labelledby={`${id}-title`}
      className="rounded-xl border border-line-strong bg-surface p-4 sm:p-5"
    >
      <h3 id={`${id}-title`} className="text-base font-semibold text-ink">
        {editing ? t("crmEmail.imap.editTitle") : t("crmEmail.imap.title")}
      </h3>
      {editing ? (
        <p key="addr" className="mt-1 break-all text-sm text-ink-2">
          {mailbox.address}
        </p>
      ) : (
        <p key="intro" className="mt-1 text-sm text-ink-3">
          {t("crmEmail.imap.intro")}
        </p>
      )}

      {step === "address" ? (
        <form
          key="address"
          onSubmit={(e) => void discover(e)}
          className="mt-4 space-y-4"
          noValidate
        >
          <Field label={t("crmEmail.imap.address")} htmlFor={`${id}-address`}>
            <input
              id={`${id}-address`}
              type="email"
              inputMode="email"
              autoComplete="email"
              autoCapitalize="none"
              spellCheck={false}
              value={form.address}
              onChange={(e) => set({ address: e.target.value })}
              className={FIELD}
              placeholder="satis@firma.com"
              disabled={disabled}
              required
              autoFocus
            />
          </Field>
          {error ? (
            <FormMessage key="error" kind="error">
              <span>{error}</span>
            </FormMessage>
          ) : null}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button
              type="button"
              onClick={onClose}
              className={buttonStyles.secondary}
              disabled={disabled}
            >
              {t("crmEmail.imap.cancel")}
            </button>
            <button type="submit" className={buttonStyles.primary} disabled={disabled}>
              {busy === "discover" ? <Spinner size={14} /> : null}
              <span>
                {busy === "discover" ? t("crmEmail.imap.finding") : t("crmEmail.imap.next")}
              </span>
            </button>
          </div>
        </form>
      ) : (
        <form
          key="settings"
          onSubmit={(e) => void connect(e)}
          className="mt-4 space-y-4"
          noValidate
        >
          {found ? (
            <div key="found" className="space-y-2" role="status">
              <p className="rounded-lg bg-surface-2 px-3 py-2 text-sm text-ink-2">
                {found.source === "known"
                  ? t("crmEmail.imap.found.known", { service: found.serviceName ?? "" })
                  : t(`crmEmail.imap.found.${found.source}`)}
              </p>
              {found.hint ? (
                <p key="hint" className="rounded-lg bg-amber-soft px-3 py-2 text-sm text-amber-ink">
                  {t(`crmEmail.imap.hint.${found.hint}`)}
                </p>
              ) : null}
            </div>
          ) : null}
          {!editing ? (
            <p key="addr" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              <span className="break-all font-medium text-ink">{form.address}</span>
              <button
                type="button"
                className="text-petrol underline-offset-2 hover:underline"
                onClick={() => {
                  setStep("address");
                  setResult(null);
                  setError(null);
                }}
                disabled={disabled}
              >
                {t("crmEmail.imap.back")}
              </button>
            </p>
          ) : null}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label={t("crmEmail.imap.username")} htmlFor={`${id}-user`}>
              <input
                id={`${id}-user`}
                type="text"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                value={form.username}
                onChange={(e) => set({ username: e.target.value })}
                className={FIELD}
                disabled={disabled}
              />
            </Field>
            <Field
              label={t("crmEmail.imap.password")}
              htmlFor={`${id}-password`}
              hint={needsPassword ? undefined : t("crmEmail.imap.passwordKeep")}
            >
              <input
                id={`${id}-password`}
                type="password"
                // A mailbox password, not this console's: never offered for the console login.
                autoComplete="new-password"
                value={form.password}
                onChange={(e) => set({ password: e.target.value })}
                className={FIELD}
                disabled={disabled}
                required={needsPassword}
              />
            </Field>
          </div>
          <Field
            label={t("crmEmail.imap.senderName")}
            htmlFor={`${id}-sender`}
            hint={t("crmEmail.imap.senderNameHint")}
          >
            <input
              id={`${id}-sender`}
              type="text"
              autoComplete="off"
              maxLength={120}
              value={form.senderName}
              onChange={(e) => set({ senderName: e.target.value })}
              className={FIELD}
              disabled={disabled}
            />
          </Field>

          <button
            type="button"
            aria-expanded={advanced}
            aria-controls={`${id}-advanced`}
            onClick={() => setAdvanced((v) => !v)}
            className="text-sm font-medium text-petrol underline-offset-2 hover:underline"
          >
            {advanced ? t("crmEmail.imap.hideAdvanced") : t("crmEmail.imap.advanced")}
          </button>
          {advanced ? (
            <div key="advanced" id={`${id}-advanced`} className="space-y-3">
              <div className="grid grid-cols-1 gap-3">
                <EndpointFields
                  id={`${id}-imap`}
                  legend={t("crmEmail.imap.incoming")}
                  value={form.imap}
                  ports={CRM_IMAP_PORTS}
                  onChange={(imap) => set({ imap })}
                  disabled={disabled}
                />
                <EndpointFields
                  id={`${id}-smtp`}
                  legend={t("crmEmail.imap.outgoing")}
                  value={form.smtp}
                  ports={CRM_SMTP_PORTS}
                  onChange={(smtp) => set({ smtp })}
                  disabled={disabled}
                />
              </div>
              <fieldset className="space-y-2">
                <legend className="text-sm font-medium text-ink">
                  {t("crmEmail.imap.sentCopy")}
                </legend>
                {(["append", "provider"] as const).map((v) => (
                  <label key={v} className="flex items-start gap-2 text-sm text-ink-2">
                    <input
                      type="radio"
                      name={`${id}-sent`}
                      value={v}
                      checked={form.sentCopy === v}
                      onChange={() => set({ sentCopy: v })}
                      className="mt-0.5"
                      disabled={disabled}
                    />
                    <span>
                      {v === "append"
                        ? t("crmEmail.imap.sentCopyAppend")
                        : t("crmEmail.imap.sentCopyProvider")}
                    </span>
                  </label>
                ))}
              </fieldset>
            </div>
          ) : null}

          <p className="text-xs text-ink-3">{t("crmEmail.imap.safety")}</p>
          {result ? <CheckResult key="result" result={result} /> : null}
          {error ? (
            <FormMessage key="error" kind="error">
              <span>{error}</span>
            </FormMessage>
          ) : null}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:flex-wrap sm:justify-end">
            <button
              type="button"
              onClick={onClose}
              className={buttonStyles.secondary}
              disabled={disabled}
            >
              {t("crmEmail.imap.cancel")}
            </button>
            <button
              type="button"
              onClick={() => void test()}
              className={buttonStyles.secondary}
              disabled={disabled}
            >
              {busy === "test" ? <Spinner size={14} /> : null}
              <span>{busy === "test" ? t("crmEmail.imap.testing") : t("crmEmail.imap.test")}</span>
            </button>
            <button type="submit" className={buttonStyles.primary} disabled={disabled}>
              {busy === "connect" ? <Spinner size={14} /> : null}
              <span>
                {busy === "connect"
                  ? t("crmEmail.imap.connecting")
                  : editing
                    ? t("crmEmail.imap.save")
                    : t("crmEmail.imap.connect")}
              </span>
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
