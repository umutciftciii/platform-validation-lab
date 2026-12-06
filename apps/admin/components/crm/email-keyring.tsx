"use client";
/**
 * CRM-EMAIL-UX (ADR-032 D26): CRM → E-mail → Settings → Encryption (system owner only).
 *
 * The state of the e-mail keyring (ready / missing / faulty), where its keys come from (the
 * deployment's DP_EMAIL_ENC_KEYS and/or the protected key file on the server), each version with a
 * short fingerprint (a hash — never the key), how many records use it, and the actions the server
 * allows right now: check, first set-up, rotation, resuming a re-encryption, rolling a rotation
 * back. Every change asks for a reason and a fresh authenticator code. A key the owner types is
 * sent once and cleared from the form; nothing is kept in the browser.
 */
import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import type {
  EmailKeyringChangeResponse,
  EmailKeyringStatus,
  EmailKeyringVerifyResponse,
} from "@dream/contracts";
import {
  reencryptEmailKeyring,
  rollBackEmailKeyring,
  rotateEmailKeyring,
  setUpEmailKeyring,
  verifyEmailKeyring,
} from "../../lib/email-keyring-client";
import type { StaffCall } from "../../lib/staff-client";
import { Field, FIELD, FormMessage } from "../catalog/parts";
import { ConfirmDialog } from "../dialog";
import { useT } from "../i18n/locale-provider";
import { buttonStyles, cx, Spinner, StatusPill, type PillTone } from "../ui";
import { StepUpPrompt, useStepUp } from "../owner/owner-actions";
import { keyringSetupState, SETUP_TONE } from "../../lib/email-setup-state";

const OUTCOME_TONE: Record<EmailKeyringVerifyResponse["checks"][number]["outcome"], PillTone> = {
  pass: "success",
  warn: "amber",
  fail: "danger",
  skipped: "neutral",
};

const CHECK_CODES = [
  "writable",
  "not_writable",
  "not_configured",
  "unreadable",
  "malformed",
  "environment",
  "file",
  "both",
  "missing",
  "invalid",
  "conflict",
  "reused",
  "ok",
  "failed",
  "no_keyring",
  "none",
  "all_readable",
] as const;
type CheckCode = (typeof CHECK_CODES)[number];
const knownCode = (c: string): c is CheckCode => (CHECK_CODES as readonly string[]).includes(c);

type Busy = null | "verify" | "setup" | "rotate" | "reencrypt" | "rollback";

export function KeyringPanel({ status }: { status: EmailKeyringStatus }) {
  const t = useT();
  const router = useRouter();
  const id = useId();
  const step = useStepUp();
  const [mode, setMode] = useState<"generate" | "import">("generate");
  const [key, setKey] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<Busy>(null);
  const [message, setMessage] = useState<{ kind: "error" | "success"; text: string } | null>(null);
  const [verify, setVerify] = useState<EmailKeyringVerifyResponse | null>(null);
  const [confirm, setConfirm] = useState<null | "rotate" | "rollback">(null);
  const state = keyringSetupState(status);
  const action: "setup" | "rotate" | null = status.canSetUp
    ? "setup"
    : status.canRotate
      ? "rotate"
      : null;

  function done(kind: Exclude<Busy, null | "verify">, res: StaffCall<EmailKeyringChangeResponse>) {
    setBusy(null);
    step.clear();
    setKey("");
    if (!res.ok) {
      setMessage({ kind: "error", text: res.message });
      return;
    }
    setReason("");
    const r = res.data.rewrite;
    const parts = [t(`crmEmail.keyring.done.${kind}`)];
    if (res.data.fingerprint)
      parts.push(t("crmEmail.keyring.done.fingerprint", { fingerprint: res.data.fingerprint }));
    if (r) {
      parts.push(
        t("crmEmail.keyring.done.rewrite", {
          rewritten: String(r.rewritten),
          failed: String(r.failed),
        }),
      );
    }
    setMessage({ kind: r && r.failed > 0 ? "error" : "success", text: parts.join(" ") });
    router.refresh();
  }

  async function runCheck() {
    setBusy("verify");
    setMessage(null);
    const res = await verifyEmailKeyring();
    setBusy(null);
    if (!res.ok) {
      setMessage({ kind: "error", text: res.message });
      return;
    }
    setVerify(res.data);
  }

  function input() {
    return mode === "import"
      ? { mode: "import" as const, key: key.trim(), reason: reason.trim() }
      : { mode: "generate" as const, reason: reason.trim() };
  }

  function valid(needKey: boolean): boolean {
    if (reason.trim().length < 3) {
      setMessage({ kind: "error", text: t("crmEmail.keyring.reasonRequired") });
      return false;
    }
    if (needKey && mode === "import" && !/^[A-Za-z0-9_-]{43}=?$/.test(key.trim())) {
      setMessage({ kind: "error", text: t("crmEmail.keyring.rules.invalid_key") });
      return false;
    }
    return true;
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!action || !valid(true)) return;
    if (action === "rotate") {
      setConfirm("rotate");
      return;
    }
    setBusy("setup");
    setMessage(null);
    await step.run(
      () => setUpEmailKeyring(input()),
      (res) => done("setup", res),
    );
  }

  async function rotate() {
    setConfirm(null);
    setBusy("rotate");
    setMessage(null);
    await step.run(
      () => rotateEmailKeyring(input()),
      (res) => done("rotate", res),
    );
  }

  async function resume() {
    if (!valid(false)) return;
    setBusy("reencrypt");
    setMessage(null);
    await step.run(
      () => reencryptEmailKeyring(reason.trim()),
      (res) => done("reencrypt", res),
    );
  }

  async function rollBack() {
    setConfirm(null);
    if (!valid(false) || status.current === null) return;
    const version = status.current;
    setBusy("rollback");
    setMessage(null);
    await step.run(
      () => rollBackEmailKeyring(version, reason.trim()),
      (res) => done("rollback", res),
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <StatusPill tone={SETUP_TONE[state]}>
          {t(`crmEmail.configuration.state.${state}`)}
        </StatusPill>
        <span className="text-sm text-ink-2">
          {status.state === "ready"
            ? t("crmEmail.keyring.summary.ready", {
                version: String(status.current ?? ""),
                source: t(`crmEmail.keyring.source.${status.source}`),
              })
            : t(`crmEmail.keyring.summary.${status.state}`)}
        </span>
      </div>

      {status.restartRequired ? (
        <p
          key="restart"
          role="alert"
          className="rounded-lg border border-amber/40 bg-amber-soft px-3 py-2 text-sm text-ink"
        >
          {t("crmEmail.keyring.restartRequired")}
        </p>
      ) : null}
      {status.records.unknownVersion > 0 ? (
        <p
          key="unknown"
          role="alert"
          className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger ring-1 ring-inset ring-danger/25"
        >
          {t("crmEmail.keyring.unknownRecords", { count: String(status.records.unknownVersion) })}
        </p>
      ) : null}
      {!status.store.configured ? (
        <div
          key="nostore"
          className="space-y-1 rounded-lg border border-line bg-surface-2/60 px-3 py-2 text-sm"
        >
          <p className="font-medium text-ink">{t("crmEmail.keyring.store.notConfigured")}</p>
          <p className="text-ink-3">{t("crmEmail.keyring.store.notConfiguredText")}</p>
        </div>
      ) : status.store.problem || !status.store.writable ? (
        <p
          key="store"
          role="alert"
          className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger ring-1 ring-inset ring-danger/25"
        >
          {status.store.problem
            ? t(`crmEmail.keyring.store.${status.store.problem}`)
            : t("crmEmail.keyring.store.notWritable")}
        </p>
      ) : null}

      {status.versions.length ? (
        <div key="versions" className="overflow-x-auto">
          <table className="w-full min-w-[34rem] text-sm">
            <caption className="sr-only">{t("crmEmail.keyring.versions")}</caption>
            <thead>
              <tr className="text-left text-xs text-ink-3">
                <th scope="col" className="py-1.5 pr-3 font-medium">
                  {t("crmEmail.keyring.col.version")}
                </th>
                <th scope="col" className="py-1.5 pr-3 font-medium">
                  {t("crmEmail.keyring.col.source")}
                </th>
                <th scope="col" className="py-1.5 pr-3 font-medium">
                  {t("crmEmail.keyring.col.fingerprint")}
                </th>
                <th scope="col" className="py-1.5 pr-3 font-medium">
                  {t("crmEmail.keyring.col.records")}
                </th>
                <th scope="col" className="py-1.5 font-medium">
                  {t("crmEmail.keyring.col.state")}
                </th>
              </tr>
            </thead>
            <tbody>
              {status.versions.map((v) => (
                <tr key={v.version} className="border-t border-line">
                  <td className="py-2 pr-3 font-medium text-ink">v{v.version}</td>
                  <td className="py-2 pr-3 text-ink-2">
                    {t(`crmEmail.keyring.source.${v.source}`)}
                  </td>
                  <td className="py-2 pr-3 font-mono text-xs text-ink-2">{v.fingerprint}</td>
                  <td className="py-2 pr-3 text-ink-2">{v.records}</td>
                  <td className="py-2">
                    {v.current ? (
                      <StatusPill tone="success">{t("crmEmail.keyring.current")}</StatusPill>
                    ) : v.withdrawn ? (
                      <StatusPill tone="neutral">{t("crmEmail.keyring.withdrawn")}</StatusPill>
                    ) : (
                      <StatusPill tone="neutral">{t("crmEmail.keyring.decryptOnly")}</StatusPill>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-xs text-ink-3">{t("crmEmail.keyring.fingerprintHint")}</p>
        </div>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void runCheck()}
          className={buttonStyles.secondary}
        >
          {busy === "verify" ? <Spinner size={14} /> : null}
          <span>{t("crmEmail.keyring.check")}</span>
        </button>
      </div>
      {verify ? (
        <div key="verify" className="space-y-2 rounded-xl border border-line bg-surface-2/60 p-4">
          <p className={cx("text-sm font-medium", verify.ok ? "text-success" : "text-danger")}>
            {verify.ok ? t("crmEmail.keyring.checkOk") : t("crmEmail.keyring.checkNotOk")}
          </p>
          <ul className="space-y-1.5 text-sm">
            {verify.checks.map((c) => (
              <li key={c.check} className="flex flex-wrap items-start gap-2">
                <StatusPill tone={OUTCOME_TONE[c.outcome]}>
                  {t(`owner.emailIntegrations.outcome.${c.outcome}`)}
                </StatusPill>
                <span className="font-medium text-ink">
                  {t(`crmEmail.keyring.checkName.${c.check}`)}
                </span>
                <span className="text-ink-2">
                  {knownCode(c.code) ? t(`crmEmail.keyring.code.${c.code}`) : c.code}
                </span>
              </li>
            ))}
          </ul>
          <ul className="text-xs text-ink-3">
            {verify.records.map((r) => (
              <li key={r.kind}>
                {t(`crmEmail.keyring.kind.${r.kind}`)}:{" "}
                {t("crmEmail.keyring.readable", {
                  readable: String(r.readable),
                  total: String(r.total),
                })}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {action || status.canRollBack || (status.canRotate && status.records.notCurrent > 0) ? (
        <form
          key="change"
          onSubmit={(e) => void submit(e)}
          className="space-y-3 border-t border-line pt-4"
          noValidate
        >
          <h3 className="text-sm font-semibold text-ink">
            {action === "setup"
              ? t("crmEmail.keyring.setUpTitle")
              : t("crmEmail.keyring.rotateTitle")}
          </h3>
          <p className="text-sm text-ink-3">
            {action === "setup"
              ? t("crmEmail.keyring.setUpText")
              : t("crmEmail.keyring.rotateText")}
          </p>
          {action ? (
            <fieldset key="mode" className="space-y-2">
              <legend className="text-xs font-medium text-ink-3">
                {t("crmEmail.keyring.mode")}
              </legend>
              <label className="flex items-start gap-2 text-sm text-ink">
                <input
                  type="radio"
                  name={`${id}-mode`}
                  checked={mode === "generate"}
                  onChange={() => setMode("generate")}
                  disabled={busy !== null}
                  className="mt-1"
                />
                <span>
                  <span className="font-medium">{t("crmEmail.keyring.generate")}</span>
                  <span className="block text-xs text-ink-3">
                    {t("crmEmail.keyring.generateHint")}
                  </span>
                </span>
              </label>
              <label className="flex items-start gap-2 text-sm text-ink">
                <input
                  type="radio"
                  name={`${id}-mode`}
                  checked={mode === "import"}
                  onChange={() => setMode("import")}
                  disabled={busy !== null}
                  className="mt-1"
                />
                <span>
                  <span className="font-medium">{t("crmEmail.keyring.import")}</span>
                  <span className="block text-xs text-ink-3">
                    {t("crmEmail.keyring.importHint")}
                  </span>
                </span>
              </label>
            </fieldset>
          ) : null}
          {action && mode === "import" ? (
            <Field
              key="key"
              label={t("crmEmail.keyring.key")}
              htmlFor={`${id}-key`}
              hint={t("crmEmail.keyring.keyHint")}
            >
              <input
                id={`${id}-key`}
                type="password"
                value={key}
                onChange={(e) => setKey(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                className={cx(FIELD, "font-mono")}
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
            {action ? (
              <button
                key="go"
                type="submit"
                disabled={busy !== null}
                className={buttonStyles.primary}
              >
                {busy === "setup" || busy === "rotate" ? <Spinner size={14} /> : null}
                <span>
                  {action === "setup" ? t("crmEmail.keyring.setUp") : t("crmEmail.keyring.rotate")}
                </span>
              </button>
            ) : null}
            {status.canRotate && status.records.notCurrent > 0 ? (
              <button
                key="resume"
                type="button"
                disabled={busy !== null}
                onClick={() => void resume()}
                className={buttonStyles.secondary}
              >
                {busy === "reencrypt" ? <Spinner size={14} /> : null}
                <span>
                  {t("crmEmail.keyring.resume", { count: String(status.records.notCurrent) })}
                </span>
              </button>
            ) : null}
            {status.canRollBack ? (
              <button
                key="rollback"
                type="button"
                disabled={busy !== null}
                onClick={() => setConfirm("rollback")}
                className={buttonStyles.ghost}
              >
                {busy === "rollback" ? <Spinner size={14} /> : null}
                <span>
                  {t("crmEmail.keyring.rollBack", { version: String(status.current ?? "") })}
                </span>
              </button>
            ) : null}
          </div>
        </form>
      ) : message ? (
        <FormMessage key="msg" kind={message.kind}>
          <span>{message.text}</span>
        </FormMessage>
      ) : null}

      {confirm ? (
        <ConfirmDialog
          title={
            confirm === "rotate"
              ? t("crmEmail.keyring.rotate")
              : t("crmEmail.keyring.rollBack", { version: String(status.current ?? "") })
          }
          text={
            confirm === "rotate"
              ? t("crmEmail.keyring.rotateConfirm")
              : t("crmEmail.keyring.rollBackConfirm")
          }
          confirmLabel={
            confirm === "rotate"
              ? t("crmEmail.keyring.rotate")
              : t("crmEmail.keyring.rollBackShort")
          }
          cancelLabel={t("owner.stepUp.cancel")}
          pending={busy !== null}
          onConfirm={() => void (confirm === "rotate" ? rotate() : rollBack())}
          onCancel={() => setConfirm(null)}
        />
      ) : null}
    </div>
  );
}
