"use client";
/**
 * EMAIL-SETUP E1 (DP-368, ADR-032 D20): System administration → E-mail integrations. One card per
 * provider (Google for Gmail / Google Workspace, Microsoft for Microsoft 365): where the client in
 * use comes from (stored here / the deployment's environment / none), the stored client id, the
 * secret's last four characters only, the Microsoft tenant, the problems, "Save" (a reason and a
 * fresh authenticator confirmation), "Remove" (back to the environment) and "Run diagnosis".
 * The secret field is never filled from the server: leaving it empty keeps the stored secret.
 * The redirect URI is shown with a copy button.
 */
import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import type {
  EmailIntegrationDiagnosis,
  EmailIntegrationProviderState,
  EmailIntegrationsResponse,
} from "@dream/contracts";
import {
  diagnoseEmailIntegration,
  removeEmailIntegration,
  saveEmailIntegration,
} from "../../lib/email-integrations-client";
import { ADMIN_TIME_ZONE } from "../../lib/i18n/config";
import { dateTimeFormat } from "../../lib/i18n/format";
import { Field, FIELD, FormMessage } from "../catalog/parts";
import { ConfirmDialog } from "../dialog";
import { useAdminLocale, useT } from "../i18n/locale-provider";
import { buttonStyles, cx, Spinner, StatusPill, type PillTone } from "../ui";
import { StepUpPrompt, useStepUp } from "./owner-actions";

const SOURCE_TONE: Record<EmailIntegrationProviderState["source"], PillTone> = {
  database: "petrol",
  environment: "neutral",
  none: "amber",
};

const OUTCOME_TONE: Record<EmailIntegrationDiagnosis["checks"][number]["outcome"], PillTone> = {
  pass: "success",
  warn: "amber",
  fail: "danger",
  skipped: "neutral",
};

const KNOWN_CODES = [
  "live",
  "fake",
  "off",
  "ready",
  "missing",
  "setup_problem",
  "database",
  "environment",
  "not_configured",
  "not_live",
  "secret_unreadable",
  "keyring_missing",
  "google_localhost",
  "https",
  "not_https",
  "no_client",
  "client_accepted",
  "invalid_client",
  "redirect_uri_mismatch",
  "rate_limited",
  "unreachable",
  "unexpected_answer",
] as const;
type KnownCode = (typeof KNOWN_CODES)[number];
const isKnown = (c: string): c is KnownCode => (KNOWN_CODES as readonly string[]).includes(c);

/**
 * DP-387: the hint under the source badge — which client is used, by where clients are defined
 * (environment only: the environment's, and saving here takes precedence; both: the saved one,
 * removing falls back; saved only: no word about the environment). Null when none is defined.
 */
export function sourceHintKey(
  state: Pick<EmailIntegrationProviderState, "stored" | "environmentConfigured">,
): "environment" | "both" | "database" | null {
  const saved = state.stored !== null;
  if (saved && state.environmentConfigured) return "both";
  if (saved) return "database";
  if (state.environmentConfigured) return "environment";
  return null;
}

export function RedirectUri({ uri }: { uri: string }) {
  const t = useT();
  const [copied, setCopied] = useState<boolean | null>(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(uri);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <code className="block min-w-0 flex-1 break-all rounded-lg bg-surface-2 px-3 py-2 text-xs text-ink">
          {uri}
        </code>
        <button type="button" onClick={() => void copy()} className={buttonStyles.secondary}>
          {t("owner.emailIntegrations.copy")}
        </button>
      </div>
      {copied !== null ? (
        <p key="copied" role="status" className="text-xs text-ink-3">
          {copied ? t("owner.emailIntegrations.copied") : t("owner.emailIntegrations.copyFailed")}
        </p>
      ) : null}
    </div>
  );
}

export function ProviderCard({
  state,
  transport,
  keyringReady,
}: {
  state: EmailIntegrationProviderState;
  transport: EmailIntegrationsResponse["transport"];
  keyringReady: boolean;
}) {
  const t = useT();
  const locale = useAdminLocale();
  const router = useRouter();
  const id = useId();
  const step = useStepUp();
  const stored = state.stored;
  const [clientId, setClientId] = useState(stored?.clientId ?? "");
  const [secret, setSecret] = useState("");
  const [tenant, setTenant] = useState(stored?.tenant ?? "");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<null | "save" | "remove" | "diagnose">(null);
  const [message, setMessage] = useState<{ kind: "error" | "success"; text: string } | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [diagnosis, setDiagnosis] = useState<EmailIntegrationDiagnosis | null>(null);
  const DATE = dateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: ADMIN_TIME_ZONE,
  });
  const ms = state.provider === "MICROSOFT";

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!clientId.trim() || reason.trim().length < 3 || (!stored && !secret.trim())) {
      setMessage({ kind: "error", text: t("owner.emailIntegrations.required") });
      return;
    }
    setBusy("save");
    setMessage(null);
    await step.run(
      () =>
        saveEmailIntegration(state.provider, {
          clientId: clientId.trim(),
          ...(secret.trim() ? { clientSecret: secret.trim() } : {}),
          ...(ms && tenant.trim() ? { tenant: tenant.trim() } : {}),
          version: stored?.version ?? null,
          reason: reason.trim(),
        }),
      (res) => {
        setBusy(null);
        step.clear();
        if (!res.ok) {
          setMessage({ kind: "error", text: res.message });
          return;
        }
        setSecret("");
        setReason("");
        setMessage({ kind: "success", text: t("owner.emailIntegrations.saved") });
        router.refresh();
      },
    );
  }

  async function remove() {
    if (!stored) return;
    if (reason.trim().length < 3) {
      setConfirmRemove(false);
      setMessage({ kind: "error", text: t("owner.emailIntegrations.reasonRequired") });
      return;
    }
    setBusy("remove");
    setMessage(null);
    setConfirmRemove(false);
    await step.run(
      () =>
        removeEmailIntegration(state.provider, {
          version: stored.version,
          reason: reason.trim(),
        }),
      (res) => {
        setBusy(null);
        step.clear();
        if (!res.ok) {
          setMessage({ kind: "error", text: res.message });
          return;
        }
        setReason("");
        setClientId("");
        setTenant("");
        setMessage({ kind: "success", text: t("owner.emailIntegrations.removed") });
        router.refresh();
      },
    );
  }

  async function diagnose() {
    setBusy("diagnose");
    setMessage(null);
    const res = await diagnoseEmailIntegration(state.provider);
    setBusy(null);
    if (!res.ok) {
      setMessage({ kind: "error", text: res.message });
      return;
    }
    setDiagnosis(res.data);
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <StatusPill tone={SOURCE_TONE[state.source]}>
          {t(`owner.emailIntegrations.source.${state.source}`)}
        </StatusPill>
        {transport === "live" ? (
          <StatusPill key="ready" tone={state.configured ? "success" : "danger"}>
            {state.configured
              ? t("owner.emailIntegrations.usable")
              : t("owner.emailIntegrations.notUsable")}
          </StatusPill>
        ) : null}
        {sourceHintKey(state) ? (
          <span key="env" className="text-xs text-ink-3">
            {t(`owner.emailIntegrations.sourceHint.${sourceHintKey(state) ?? "database"}`)}
          </span>
        ) : null}
      </div>
      {state.problems.length ? (
        <ul key="problems" role="alert" className="space-y-1 text-sm text-danger">
          {state.problems.map((p) => (
            <li key={p}>{t(`owner.emailIntegrations.problem.${p}`)}</li>
          ))}
        </ul>
      ) : null}
      {stored ? (
        <dl key="stored" className="grid grid-cols-1 gap-x-6 gap-y-1.5 text-xs sm:grid-cols-2">
          <div className="flex gap-2">
            <dt className="text-ink-3">{t("owner.emailIntegrations.secretStored")}:</dt>
            <dd className="font-mono text-ink">{stored.secretHint}</dd>
          </div>
          <div className="flex gap-2">
            <dt className="text-ink-3">{t("owner.emailIntegrations.updated")}:</dt>
            <dd className="text-ink">
              {DATE.format(new Date(stored.updatedAt))}
              {stored.updatedBy ? ` · ${stored.updatedBy}` : ""}
            </dd>
          </div>
        </dl>
      ) : null}
      <form onSubmit={(e) => void save(e)} className="space-y-3" noValidate>
        <Field label={t("owner.emailIntegrations.clientId")} htmlFor={`${id}-client`}>
          <input
            id={`${id}-client`}
            value={clientId}
            onChange={(e) => setClientId(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            className={cx(FIELD, "font-mono")}
            disabled={busy !== null}
          />
        </Field>
        <Field
          label={t("owner.emailIntegrations.clientSecret")}
          htmlFor={`${id}-secret`}
          hint={
            stored
              ? t("owner.emailIntegrations.secretKeep")
              : t("owner.emailIntegrations.secretNew")
          }
        >
          <input
            id={`${id}-secret`}
            type="password"
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            autoComplete="new-password"
            spellCheck={false}
            className={cx(FIELD, "font-mono")}
            disabled={busy !== null || !keyringReady}
          />
        </Field>
        {ms ? (
          <Field
            key="tenant"
            label={t("owner.emailIntegrations.tenant")}
            htmlFor={`${id}-tenant`}
            hint={t("owner.emailIntegrations.tenantHint")}
          >
            <input
              id={`${id}-tenant`}
              value={tenant}
              onChange={(e) => setTenant(e.target.value)}
              placeholder="organizations"
              autoComplete="off"
              className={FIELD}
              disabled={busy !== null}
            />
          </Field>
        ) : null}
        <Field
          label={t("owner.emailIntegrations.reason")}
          htmlFor={`${id}-reason`}
          hint={t("owner.emailIntegrations.reasonHint")}
        >
          <input
            id={`${id}-reason`}
            value={reason}
            maxLength={300}
            onChange={(e) => setReason(e.target.value)}
            className={FIELD}
            disabled={busy !== null}
          />
        </Field>
        {!keyringReady ? (
          <p key="keyring" className="text-xs text-amber-ink">
            {t("owner.emailIntegrations.keyringMissing")}
          </p>
        ) : null}
        {message ? (
          <FormMessage key="msg" kind={message.kind}>
            <span>{message.text}</span>
          </FormMessage>
        ) : null}
        {step.pending ? (
          <StepUpPrompt
            key="step"
            retry={step.pending}
            onCancel={() => {
              step.clear();
              setBusy(null);
            }}
          />
        ) : null}
        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={busy !== null} className={buttonStyles.primary}>
            {busy === "save" ? <Spinner size={14} /> : null}
            <span>{t("owner.emailIntegrations.save")}</span>
          </button>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void diagnose()}
            className={buttonStyles.secondary}
          >
            {busy === "diagnose" ? <Spinner size={14} /> : null}
            <span>{t("owner.emailIntegrations.diagnose")}</span>
          </button>
          {stored ? (
            <button
              key="remove"
              type="button"
              disabled={busy !== null}
              onClick={() => setConfirmRemove(true)}
              className={buttonStyles.ghost}
            >
              {t("owner.emailIntegrations.remove")}
            </button>
          ) : null}
        </div>
      </form>
      {diagnosis ? (
        <div
          key="diagnosis"
          className="space-y-2 rounded-xl border border-line bg-surface-2/60 p-4"
        >
          <p className={cx("text-sm font-medium", diagnosis.ok ? "text-success" : "text-ink")}>
            {diagnosis.ok
              ? t("owner.emailIntegrations.diagnosisOk")
              : t("owner.emailIntegrations.diagnosisNotOk")}
          </p>
          <ul className="space-y-1.5 text-sm">
            {diagnosis.checks.map((c) => (
              <li key={c.check} className="flex flex-wrap items-start gap-2">
                <StatusPill tone={OUTCOME_TONE[c.outcome]}>
                  {t(`owner.emailIntegrations.outcome.${c.outcome}`)}
                </StatusPill>
                <span className="font-medium text-ink">
                  {t(`owner.emailIntegrations.check.${c.check}`)}
                </span>
                <span className="text-ink-2">
                  {isKnown(c.code)
                    ? t(`owner.emailIntegrations.code.${c.code}`)
                    : t("owner.emailIntegrations.code.other", { code: c.code })}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {confirmRemove ? (
        <ConfirmDialog
          title={t("owner.emailIntegrations.remove")}
          text={
            state.environmentConfigured
              ? t("owner.emailIntegrations.removeConfirmEnv")
              : t("owner.emailIntegrations.removeConfirmNone")
          }
          confirmLabel={t("owner.emailIntegrations.remove")}
          cancelLabel={t("owner.stepUp.cancel")}
          danger
          pending={busy === "remove"}
          onConfirm={() => void remove()}
          onCancel={() => setConfirmRemove(false)}
        />
      ) : null}
    </div>
  );
}
