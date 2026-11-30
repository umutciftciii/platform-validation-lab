"use client";
/**
 * DP-391 (ADR-032 D24): System administration → E-mail sending. The send mode (TEST / LIVE) with
 * who changed it last, switching it (a reason, a confirmation, a fresh authenticator code), and
 * the allowed recipients of TEST: the entries saved here (add / remove, each with a reason and the
 * step-up) and the deployment's environment entries (read-only here).
 */
import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import {
  EmailSendAllowEntrySchema,
  type EmailSendMode,
  type EmailSendPolicyResponse,
} from "@dream/contracts";
import {
  addSendAllowEntry,
  removeSendAllowEntry,
  setSendMode,
} from "../../lib/email-send-policy-client";
import { ADMIN_TIME_ZONE } from "../../lib/i18n/config";
import { dateTimeFormat } from "../../lib/i18n/format";
import { Field, FIELD, FormMessage } from "../catalog/parts";
import { ConfirmDialog } from "../dialog";
import { useAdminLocale, useT } from "../i18n/locale-provider";
import { buttonStyles, cx, Spinner, StatusPill } from "../ui";
import { StepUpPrompt, useStepUp } from "./owner-actions";

type Busy = null | "mode" | "add" | `remove:${string}`;

export function SendPolicyEditor({ policy }: { policy: EmailSendPolicyResponse }) {
  const t = useT();
  const locale = useAdminLocale();
  const router = useRouter();
  const id = useId();
  const step = useStepUp();
  const [reason, setReason] = useState("");
  const [entry, setEntry] = useState("");
  const [busy, setBusy] = useState<Busy>(null);
  const [confirm, setConfirm] = useState<
    null | { kind: "mode" } | { kind: "remove"; entry: string }
  >(null);
  const [message, setMessage] = useState<{ kind: "error" | "success"; text: string } | null>(null);
  const DATE = dateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: ADMIN_TIME_ZONE,
  });
  const target: EmailSendMode = policy.mode === "TEST" ? "LIVE" : "TEST";
  const saved = policy.entries.filter((e) => e.source === "database");
  const fromEnv = policy.entries.filter((e) => e.source === "environment");

  function needReason(): boolean {
    if (reason.trim().length >= 3) return false;
    setMessage({ kind: "error", text: t("owner.emailSending.reasonRequired") });
    return true;
  }

  async function switchMode() {
    setConfirm(null);
    if (needReason()) return;
    setBusy("mode");
    setMessage(null);
    await step.run(
      () => setSendMode({ mode: target, version: policy.version, reason: reason.trim() }),
      (res) => {
        setBusy(null);
        step.clear();
        if (!res.ok) {
          setMessage({ kind: "error", text: res.message });
          return;
        }
        setReason("");
        setMessage({ kind: "success", text: t("owner.emailSending.modeSaved") });
        router.refresh();
      },
    );
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    const parsed = EmailSendAllowEntrySchema.safeParse(entry);
    if (!parsed.success) {
      setMessage({ kind: "error", text: t("owner.emailSending.invalidEntry") });
      return;
    }
    if (needReason()) return;
    setBusy("add");
    setMessage(null);
    await step.run(
      () => addSendAllowEntry({ entry: parsed.data, reason: reason.trim() }),
      (res) => {
        setBusy(null);
        step.clear();
        if (!res.ok) {
          setMessage({ kind: "error", text: res.message });
          return;
        }
        setEntry("");
        setMessage({ kind: "success", text: t("owner.emailSending.added") });
        router.refresh();
      },
    );
  }

  async function remove(value: string) {
    setConfirm(null);
    if (needReason()) return;
    setBusy(`remove:${value}`);
    setMessage(null);
    await step.run(
      () => removeSendAllowEntry({ entry: value, reason: reason.trim() }),
      (res) => {
        setBusy(null);
        step.clear();
        if (!res.ok) {
          setMessage({ kind: "error", text: res.message });
          return;
        }
        setMessage({ kind: "success", text: t("owner.emailSending.removed") });
        router.refresh();
      },
    );
  }

  return (
    <div className="space-y-6">
      <section aria-label={t("owner.emailSending.mode")} className="space-y-4">
        <ul className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {(["TEST", "LIVE"] as const).map((mode) => {
            const active = policy.mode === mode;
            return (
              <li
                key={mode}
                aria-current={active ? "true" : undefined}
                className={cx(
                  "rounded-xl border p-4",
                  active
                    ? "border-petrol bg-petrol-soft/50 ring-1 ring-inset ring-petrol/30"
                    : "border-line bg-surface",
                )}
              >
                <p className="flex items-center gap-2 text-sm font-semibold text-ink">
                  <span>{t(`owner.emailSending.modes.${mode}`)}</span>
                  {active ? (
                    <StatusPill key="cur" tone={mode === "LIVE" ? "success" : "amber"}>
                      {t("owner.emailSending.current")}
                    </StatusPill>
                  ) : null}
                </p>
                <p className="mt-1 text-sm text-ink-2">
                  {t(`owner.emailSending.modeText.${mode}`)}
                </p>
              </li>
            );
          })}
        </ul>
        <p className="text-xs text-ink-3">
          {policy.updatedAt
            ? t("owner.emailSending.lastChanged", {
                date: DATE.format(new Date(policy.updatedAt)),
                who: policy.updatedBy ?? "—",
              })
            : t("owner.emailSending.neverChanged")}
        </p>
      </section>

      <Field
        label={t("owner.emailSending.reason")}
        htmlFor={`${id}-reason`}
        hint={t("owner.emailSending.reasonHint")}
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

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => setConfirm({ kind: "mode" })}
          disabled={busy !== null}
          className={target === "LIVE" ? buttonStyles.primary : buttonStyles.secondary}
        >
          {busy === "mode" ? <Spinner size={14} /> : null}
          <span>{t(`owner.emailSending.switchTo.${target}`)}</span>
        </button>
      </div>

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
      {message ? (
        <FormMessage key="msg" kind={message.kind}>
          <span>{message.text}</span>
        </FormMessage>
      ) : null}

      <section aria-labelledby={`${id}-list`} className="space-y-3 border-t border-line pt-6">
        <div>
          <h2 id={`${id}-list`} className="text-base font-semibold text-ink">
            {t("owner.emailSending.allowList")}
          </h2>
          <p className="mt-1 text-sm text-ink-3">{t("owner.emailSending.allowListText")}</p>
        </div>
        <form
          onSubmit={(e) => void add(e)}
          className="flex flex-col gap-2 sm:flex-row sm:items-end"
          noValidate
        >
          <div className="min-w-0 flex-1">
            <Field label={t("owner.emailSending.entry")} htmlFor={`${id}-entry`}>
              <input
                id={`${id}-entry`}
                value={entry}
                inputMode="email"
                autoComplete="off"
                spellCheck={false}
                placeholder={t("owner.emailSending.entryPlaceholder")}
                onChange={(e) => setEntry(e.target.value)}
                className={FIELD}
                disabled={busy !== null}
              />
            </Field>
          </div>
          <button type="submit" disabled={busy !== null} className={buttonStyles.secondary}>
            {busy === "add" ? <Spinner size={14} /> : null}
            <span>{t("owner.emailSending.add")}</span>
          </button>
        </form>
        {policy.entries.length === 0 ? (
          <p
            key="empty"
            className={cx(
              "rounded-lg border border-dashed border-line-strong px-3 py-2 text-sm",
              policy.mode === "TEST" ? "text-danger" : "text-ink-3",
            )}
          >
            {t("owner.emailSending.emptyList")}
          </p>
        ) : (
          <ul key="list" className="divide-y divide-line rounded-xl border border-line">
            {[...saved, ...fromEnv].map((e) => (
              <li
                key={`${e.source}-${e.entry}`}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
              >
                <span className="min-w-0 break-all font-mono text-sm text-ink">{e.entry}</span>
                <span className="flex flex-wrap items-center gap-2">
                  <StatusPill tone={e.source === "database" ? "petrol" : "neutral"}>
                    {t(`owner.emailSending.source.${e.source}`)}
                  </StatusPill>
                  {e.createdAt ? (
                    <span key="when" className="text-xs text-ink-3">
                      {DATE.format(new Date(e.createdAt))}
                      {e.createdBy ? ` · ${e.createdBy}` : ""}
                    </span>
                  ) : null}
                  {e.source === "database" ? (
                    <button
                      key="rm"
                      type="button"
                      onClick={() => setConfirm({ kind: "remove", entry: e.entry })}
                      disabled={busy !== null}
                      className={buttonStyles.ghost}
                      aria-label={`${t("owner.emailSending.remove")}: ${e.entry}`}
                    >
                      {busy === `remove:${e.entry}` ? <Spinner size={14} /> : null}
                      <span>{t("owner.emailSending.remove")}</span>
                    </button>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        )}
        {fromEnv.length ? (
          <p key="env" className="text-xs text-ink-3">
            {t("owner.emailSending.environmentNote")}
          </p>
        ) : null}
      </section>

      {confirm?.kind === "mode" ? (
        <ConfirmDialog
          key="confirm-mode"
          title={t(`owner.emailSending.switchTo.${target}`)}
          text={
            target === "LIVE"
              ? t("owner.emailSending.confirmLive")
              : t("owner.emailSending.confirmTest")
          }
          confirmLabel={t(`owner.emailSending.switchTo.${target}`)}
          cancelLabel={t("owner.stepUp.cancel")}
          danger={target === "LIVE"}
          pending={busy === "mode"}
          onConfirm={() => void switchMode()}
          onCancel={() => setConfirm(null)}
        />
      ) : null}
      {confirm?.kind === "remove" ? (
        <ConfirmDialog
          key="confirm-remove"
          title={t("owner.emailSending.remove")}
          text={t("owner.emailSending.removeConfirm", { entry: confirm.entry })}
          confirmLabel={t("owner.emailSending.remove")}
          cancelLabel={t("owner.stepUp.cancel")}
          danger
          pending={busy !== null}
          onConfirm={() => void remove(confirm.entry)}
          onCancel={() => setConfirm(null)}
        />
      ) : null}
    </div>
  );
}
