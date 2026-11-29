"use client";
/**
 * A1 (DP-117, ADR-033): Settings → Account, the parts that change something — the password, the
 * signed-in devices and the recovery codes. No confirmation dialogs: an action runs at once; when
 * the API asks for a fresh confirmation (AUTH_STEP_UP_REQUIRED: password, other devices, new
 * recovery codes) the form shows an authenticator-code field in place, confirms and runs the action
 * again. Every outcome is said in words (success or the reason it failed).
 */
import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent, type ReactNode } from "react";
import type { StaffAccountResponse, StaffSessionListResponse } from "@dream/contracts";
import { STAFF_RECOVERY_CODES_LOW } from "@dream/contracts";
import {
  changePasswordDetailed,
  newRecoveryCodes,
  signOutDevice,
  signOutOtherDevices,
  stepUp,
} from "../../lib/account-client";
import { isPolicyRule, recoveryCodesText } from "../../lib/credential-link";
import { ADMIN_TIME_ZONE } from "../../lib/i18n/config";
import { FIELD, Field, FormMessage } from "../catalog/parts";
import { PasswordInput } from "../auth/link-parts";
import { useAdminLocale, useT } from "../i18n/locale-provider";
import { Icon } from "../icons";
import { buttonStyles, cx, Panel, Spinner, StatusPill } from "../ui";

type Msg = { kind: "error" | "success"; text: ReactNode } | null;

/** The authenticator-code field shown when the API asks for a fresh confirmation. */
function StepUpField({
  busy,
  onConfirm,
  onCancel,
}: {
  busy: boolean;
  onConfirm: (code: string) => void;
  onCancel: () => void;
}) {
  const t = useT();
  const id = useId();
  const [code, setCode] = useState("");
  const clean = code.replace(/\s/g, "");
  return (
    <div className="space-y-3 rounded-xl border border-petrol/30 bg-petrol-soft/40 p-4">
      <Field label={t("account.stepUp.label")} htmlFor={id} hint={t("account.stepUp.hint")}>
        <input
          id={id}
          className={cx(FIELD, "max-w-48 tabular tracking-widest")}
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={7}
          autoFocus
          value={code}
          onChange={(e) => setCode(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && clean.length === 6) {
              e.preventDefault();
              onConfirm(clean);
            }
          }}
        />
      </Field>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={buttonStyles.primary}
          disabled={busy || clean.length !== 6}
          onClick={() => onConfirm(clean)}
        >
          {busy ? <Spinner key="busy" size={14} /> : null}
          <span>{t("account.stepUp.confirm")}</span>
        </button>
        <button type="button" className={buttonStyles.secondary} onClick={onCancel}>
          {t("account.stepUp.cancel")}
        </button>
      </div>
    </div>
  );
}

/**
 * Runs an action; on AUTH_STEP_UP_REQUIRED keeps it, asks for the code, confirms and runs it again.
 */
function useGuarded() {
  const [pending, setPending] = useState<(() => Promise<void>) | null>(null);
  const [busy, setBusy] = useState(false);
  return {
    busy,
    needsCode: pending !== null,
    cancel: () => setPending(null),
    /** `action` returns true when the API asked for a step-up. */
    async run(action: () => Promise<boolean>) {
      setBusy(true);
      const needs = await action();
      setBusy(false);
      if (needs) {
        setPending(() => async () => {
          await action();
        });
      }
    },
    async confirm(code: string, onFailed: (message: string) => void) {
      const again = pending;
      setBusy(true);
      const up = await stepUp(code);
      if (!up.ok) {
        setBusy(false);
        onFailed(up.message);
        return;
      }
      setPending(null);
      if (again) await again();
      setBusy(false);
    },
  };
}

// --- password --------------------------------------------------------------------------------

export function PasswordPanel({ passwordUpdatedAt }: { passwordUpdatedAt: string | null }) {
  const t = useT();
  const locale = useAdminLocale();
  const router = useRouter();
  const guard = useGuarded();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [repeat, setRepeat] = useState("");
  const [msg, setMsg] = useState<Msg>(null);
  const date = new Intl.DateTimeFormat(locale === "tr" ? "tr-TR" : "en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: ADMIN_TIME_ZONE,
  });

  async function attempt(): Promise<boolean> {
    const res = await changePasswordDetailed(current, next);
    if (res.ok) {
      setCurrent("");
      setNext("");
      setRepeat("");
      setMsg({ kind: "success", text: t("account.password.done") });
      router.refresh();
      return false;
    }
    if (res.stepUp) return true;
    if (res.kind === "credentials") {
      setMsg({ kind: "error", text: t("account.password.wrongCurrent") });
    } else if (res.kind === "policy") {
      const rules = res.rules.filter(isPolicyRule);
      setMsg({
        kind: "error",
        text: (
          <span key="policy">
            <span>{t("account.password.policy")}</span>
            <span className="mt-1 block">
              {rules.map((r) => (
                <span key={r} className="block">
                  {t(`link.policy.${r}`)}
                </span>
              ))}
            </span>
          </span>
        ),
      });
    } else {
      setMsg({ kind: "error", text: res.message });
    }
    return false;
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    setMsg(null);
    if (next !== repeat) return setMsg({ kind: "error", text: t("account.password.mismatch") });
    if (next === current) return setMsg({ kind: "error", text: t("account.password.same") });
    void guard.run(attempt);
  }

  return (
    <Panel
      id="password"
      title={t("account.password.title")}
      description={t("account.password.description")}
    >
      <form onSubmit={submit} className="space-y-4" aria-label={t("account.password.title")}>
        <p className="text-sm text-ink-3">
          {passwordUpdatedAt
            ? t("account.password.lastChanged", { date: date.format(new Date(passwordUpdatedAt)) })
            : t("account.password.never")}
        </p>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <PasswordInput
            label={t("account.password.current")}
            name="current-password"
            autoComplete="current-password"
            value={current}
            onChange={(v) => {
              setMsg(null);
              setCurrent(v);
            }}
          />
          <PasswordInput
            label={t("account.password.next")}
            name="new-password"
            autoComplete="new-password"
            value={next}
            onChange={(v) => {
              setMsg(null);
              setNext(v);
            }}
          />
          <PasswordInput
            label={t("account.password.repeat")}
            name="repeat-password"
            autoComplete="new-password"
            invalid={repeat !== "" && repeat !== next}
            value={repeat}
            onChange={(v) => {
              setMsg(null);
              setRepeat(v);
            }}
          />
        </div>
        <p className="text-xs text-ink-3">{t("account.password.rules")}</p>
        {guard.needsCode ? (
          <StepUpField
            key="step-up"
            busy={guard.busy}
            onCancel={guard.cancel}
            onConfirm={(code) =>
              void guard.confirm(code, (m) => setMsg({ kind: "error", text: m }))
            }
          />
        ) : null}
        {msg ? <FormMessage kind={msg.kind}>{msg.text}</FormMessage> : null}
        {guard.needsCode ? null : (
          <button
            key="submit"
            type="submit"
            className={buttonStyles.primary}
            disabled={guard.busy || !current || next.length < 12 || !repeat}
          >
            {guard.busy ? (
              <Spinner key="busy" size={14} />
            ) : (
              <Icon key="icon" name="key" size={16} />
            )}
            <span>{guard.busy ? t("account.password.busy") : t("account.password.submit")}</span>
          </button>
        )}
      </form>
    </Panel>
  );
}

// --- devices ---------------------------------------------------------------------------------

/** A short, readable name of a browser and system from its user agent (never the full string). */
export function deviceName(userAgent: string | null): string | null {
  if (!userAgent) return null;
  const ua = userAgent;
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /OPR\//.test(ua)
      ? "Opera"
      : /Firefox\//.test(ua)
        ? "Firefox"
        : /Chrome\//.test(ua)
          ? "Chrome"
          : /Safari\//.test(ua)
            ? "Safari"
            : null;
  const system = /iPhone|iPad/.test(ua)
    ? "iOS"
    : /Android/.test(ua)
      ? "Android"
      : /Mac OS X|Macintosh/.test(ua)
        ? "macOS"
        : /Windows/.test(ua)
          ? "Windows"
          : /Linux/.test(ua)
            ? "Linux"
            : null;
  const parts = [browser, system].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

export function DevicesPanel({ sessions }: { sessions: StaffSessionListResponse["items"] | null }) {
  const t = useT();
  const locale = useAdminLocale();
  const router = useRouter();
  const guard = useGuarded();
  const [msg, setMsg] = useState<Msg>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const date = new Intl.DateTimeFormat(locale === "tr" ? "tr-TR" : "en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: ADMIN_TIME_ZONE,
  });
  const others = (sessions ?? []).filter((s) => !s.current);

  async function one(id: string, current: boolean) {
    setMsg(null);
    setBusyId(id);
    const res = await signOutDevice(id);
    setBusyId(null);
    if (!res.ok) return setMsg({ kind: "error", text: res.message });
    if (current) {
      router.push("/login");
      router.refresh();
      return;
    }
    setMsg({ kind: "success", text: t("account.sessions.doneOne") });
    router.refresh();
  }

  async function attemptOthers(): Promise<boolean> {
    const res = await signOutOtherDevices();
    if (res.ok) {
      setMsg({ kind: "success", text: t("account.sessions.doneOthers") });
      router.refresh();
      return false;
    }
    if (res.stepUp) return true;
    setMsg({ kind: "error", text: res.message });
    return false;
  }

  return (
    <Panel
      id="devices"
      title={t("account.sessions.title")}
      description={t("account.sessions.description")}
    >
      {sessions === null ? (
        <p key="failed" role="alert" className="text-sm text-danger">
          {t("account.sessions.failed")}
        </p>
      ) : (
        <div key="list" className="space-y-4">
          <ul className="divide-y divide-line">
            {sessions.map((s) => (
              <li
                key={s.id}
                className="flex flex-col gap-3 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 space-y-0.5">
                  <p className="flex flex-wrap items-center gap-2 font-medium text-ink">
                    <Icon name="monitor" size={16} className="text-ink-3" />
                    <span>{deviceName(s.userAgent) ?? t("account.sessions.unknownBrowser")}</span>
                    {s.current ? (
                      <StatusPill key="current" tone="success">
                        {t("account.sessions.current")}
                      </StatusPill>
                    ) : null}
                  </p>
                  <p className="text-sm tabular text-ink-2">
                    {t("account.sessions.lastSeen", { date: date.format(new Date(s.lastSeenAt)) })}
                  </p>
                  <p className="text-xs tabular text-ink-3">
                    <span>
                      {t("account.sessions.started", { date: date.format(new Date(s.createdAt)) })}
                    </span>
                    {s.ipPrefix ? (
                      <span key="ip">
                        {" "}
                        · {t("account.sessions.network", { prefix: s.ipPrefix })}
                      </span>
                    ) : null}
                  </p>
                </div>
                <button
                  type="button"
                  className={cx(buttonStyles.secondary, "self-start sm:self-center")}
                  disabled={busyId !== null || guard.busy}
                  onClick={() => void one(s.id, s.current)}
                >
                  {busyId === s.id ? <Spinner key="busy" size={14} /> : null}
                  <span>
                    {busyId === s.id
                      ? t("account.sessions.busy")
                      : s.current
                        ? t("account.sessions.signOutThis")
                        : t("account.sessions.signOut")}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {others.length === 0 ? (
            <p key="only" className="text-sm text-ink-3">
              {t("account.sessions.onlyThis")}
            </p>
          ) : guard.needsCode ? (
            <StepUpField
              key="step-up"
              busy={guard.busy}
              onCancel={guard.cancel}
              onConfirm={(code) =>
                void guard.confirm(code, (m) => setMsg({ kind: "error", text: m }))
              }
            />
          ) : (
            <button
              key="others"
              type="button"
              className={buttonStyles.secondary}
              disabled={guard.busy || busyId !== null}
              onClick={() => {
                setMsg(null);
                void guard.run(attemptOthers);
              }}
            >
              {guard.busy ? (
                <Spinner key="busy" size={14} />
              ) : (
                <Icon key="icon" name="logout" size={16} />
              )}
              <span>
                {guard.busy ? t("account.sessions.busy") : t("account.sessions.signOutOthers")}
              </span>
            </button>
          )}
          {msg ? <FormMessage kind={msg.kind}>{msg.text}</FormMessage> : null}
        </div>
      )}
    </Panel>
  );
}

// --- authenticator and recovery codes --------------------------------------------------------

function maskEmail(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  return `${local.slice(0, 1)}${"•".repeat(Math.max(1, Math.min(local.length - 1, 6)))}@${domain}`;
}

export function MfaPanel({ account }: { account: StaffAccountResponse }) {
  const t = useT();
  const locale = useAdminLocale();
  const router = useRouter();
  const guard = useGuarded();
  const [codes, setCodes] = useState<string[] | null>(null);
  const [copied, setCopied] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const { mfa } = account;
  const date = new Intl.DateTimeFormat(locale === "tr" ? "tr-TR" : "en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: ADMIN_TIME_ZONE,
  });
  const low = mfa.recoveryCodesRemaining <= STAFF_RECOVERY_CODES_LOW;

  async function attempt(): Promise<boolean> {
    const res = await newRecoveryCodes();
    if (res.ok) {
      setCodes(res.data.codes);
      setCopied(false);
      router.refresh();
      return false;
    }
    if (res.stepUp) return true;
    setMsg({ kind: "error", text: res.message });
    return false;
  }

  const text = codes ? recoveryCodesText(codes, maskEmail(account.user.email), t) : "";
  function download() {
    const blob = new Blob([text], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "dream-petroleum-recovery-codes.txt";
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <Panel id="mfa" title={t("account.mfa.title")} description={t("account.mfa.description")}>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          {mfa.enrolledAt ? (
            <StatusPill key="on" tone="success">
              {t("account.mfa.enrolled", { date: date.format(new Date(mfa.enrolledAt)) })}
            </StatusPill>
          ) : (
            <StatusPill key="off" tone="danger">
              {t("account.mfa.notEnrolled")}
            </StatusPill>
          )}
          <StatusPill
            tone={mfa.recoveryCodesRemaining === 0 ? "danger" : low ? "amber" : "neutral"}
          >
            {t("account.mfa.remaining", {
              count: mfa.recoveryCodesRemaining,
              total: mfa.recoveryCodesTotal,
            })}
          </StatusPill>
        </div>
        {mfa.recoveryCodesRemaining === 0 ? (
          <p key="none" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
            {t("account.mfa.none")}
          </p>
        ) : low ? (
          <p key="low" className="rounded-lg bg-amber-soft px-3 py-2 text-sm text-amber-ink">
            {t("account.mfa.low")}
          </p>
        ) : null}
        {codes ? (
          <div key="codes" className="space-y-3 rounded-xl border border-line p-4">
            <p className="font-medium text-ink">{t("account.mfa.newTitle")}</p>
            <p className="text-sm text-ink-2">{t("account.mfa.newText")}</p>
            <ul
              className="tabular grid grid-cols-2 gap-2 rounded-xl bg-surface-2 p-4 font-mono text-[0.9375rem] tracking-wider text-ink ring-1 ring-inset ring-line"
              aria-label={t("enrol.codesLabel")}
            >
              {codes.map((c) => (
                <li key={c} className="select-all text-center">
                  {c}
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={buttonStyles.secondary} onClick={download}>
                <Icon name="download" size={15} />
                <span>{t("enrol.downloadTxt")}</span>
              </button>
              <button
                type="button"
                className={buttonStyles.secondary}
                onClick={() => {
                  void navigator.clipboard?.writeText(text).then(() => setCopied(true));
                }}
              >
                <Icon name={copied ? "check" : "document"} size={15} />
                <span>{copied ? t("enrol.copied") : t("enrol.copyAll")}</span>
              </button>
              <button
                type="button"
                className={buttonStyles.secondary}
                onClick={() => setCodes(null)}
              >
                {t("account.mfa.hide")}
              </button>
            </div>
          </div>
        ) : guard.needsCode ? (
          <StepUpField
            key="step-up"
            busy={guard.busy}
            onCancel={guard.cancel}
            onConfirm={(code) =>
              void guard.confirm(code, (m) => setMsg({ kind: "error", text: m }))
            }
          />
        ) : (
          <div key="regenerate" className="space-y-1.5">
            <button
              type="button"
              className={buttonStyles.secondary}
              disabled={guard.busy}
              onClick={() => {
                setMsg(null);
                void guard.run(attempt);
              }}
            >
              {guard.busy ? (
                <Spinner key="busy" size={14} />
              ) : (
                <Icon key="icon" name="refresh" size={16} />
              )}
              <span>{guard.busy ? t("account.mfa.busy") : t("account.mfa.regenerate")}</span>
            </button>
            <p className="text-xs text-ink-3">{t("account.mfa.regenerateHint")}</p>
          </div>
        )}
        {msg ? <FormMessage kind={msg.kind}>{msg.text}</FormMessage> : null}
        <p className="text-xs text-ink-3">{t("account.mfa.resetNote")}</p>
      </div>
    </Panel>
  );
}
