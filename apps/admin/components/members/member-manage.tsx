"use client";
/**
 * Interactive parts of a membership (DP-039 / DP-040, ADR-037): the status decisions and the
 * member document access. Shown only when the API says so (`actions`); the API and the database
 * decide every change again. Each change needs a fresh MFA step-up (membership:manage is
 * sensitive): a refused call asks for the code and is retried once it is confirmed.
 */
import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import type {
  AdminMemberDetail,
  AdminMemberDocumentAccess,
  AdminMemberDocumentOptionsResponse,
  MemberDecision,
} from "@dream/contracts";
import {
  decideMember,
  grantMemberDocument,
  memberDocumentOptions,
  revokeMemberDocument,
  setMemberDocumentScope,
} from "../../lib/members-client";
import type { StaffCall } from "../../lib/staff-client";
import { Field, FIELD, FormMessage, TEXTAREA } from "../catalog/parts";
import { ConfirmDialog, Dialog, DialogBody, DialogFooter, DialogForm } from "../dialog";
import { useT } from "../i18n/locale-provider";
import { StepUpPrompt, useStepUp } from "../owner/owner-actions";
import { buttonStyles, cx, Spinner, StatusPill } from "../ui";

type Message = { kind: "error" | "success"; text: string } | null;

/** A change with the step-up retry, the busy flag and the message; refreshes the page on success. */
function useMemberChange() {
  const router = useRouter();
  const t = useT();
  const step = useStepUp();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  async function run<T>(call: () => Promise<StaffCall<T>>, onOk?: () => void): Promise<void> {
    setBusy(true);
    setMessage(null);
    await step.run(call, (res) => {
      if (res.ok) {
        setMessage({ kind: "success", text: t("members.actions.done") });
        onOk?.();
      } else {
        setMessage({ kind: "error", text: res.message });
        // A stale version: show the current state (the message says it was reloaded).
        if (res.status === 409) router.refresh();
      }
      if (res.ok) router.refresh();
    });
    setBusy(false);
  }
  const stepUp = step.pending
    ? (variant: "inline" | "dialog") => (
        <StepUpPrompt
          variant={variant}
          retry={async () => {
            const retry = step.pending;
            step.clear();
            setBusy(true);
            await retry?.();
            setBusy(false);
          }}
          onCancel={() => step.clear()}
        />
      )
    : null;
  return { busy, message, setMessage, run, stepUp, clear: step.clear };
}

const DECISION_TEXT = {
  activate: {
    label: "members.actions.activate",
    title: "members.actions.activateTitle",
    text: "members.actions.activateText",
    reason: "optional",
  },
  suspend: {
    label: "members.actions.suspend",
    title: "members.actions.suspendTitle",
    text: "members.actions.suspendText",
    reason: "required",
  },
  reopen: {
    label: "members.actions.reopen",
    title: "members.actions.reopenTitle",
    text: "members.actions.reopenText",
    reason: "required",
  },
} as const satisfies Record<
  MemberDecision,
  { reason: "required" | "optional" } & Record<string, string>
>;

export function MemberDecisions({
  id,
  version,
  actions,
}: {
  id: string;
  version: number;
  actions: AdminMemberDetail["actions"];
}) {
  const t = useT();
  const [open, setOpen] = useState<MemberDecision | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const available = (["activate", "suspend", "reopen"] as const).filter((d) => actions[d]);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {available.map((d) => (
          <button
            key={d}
            type="button"
            className={d === "suspend" ? buttonStyles.danger : buttonStyles.primary}
            onClick={() => {
              setDone(null);
              setOpen(d);
            }}
          >
            {t(DECISION_TEXT[d].label)}
          </button>
        ))}
      </div>
      {done ? <FormMessage kind="success">{done}</FormMessage> : null}
      {open ? (
        <DecisionDialog
          id={id}
          version={version}
          decision={open}
          onClose={() => setOpen(null)}
          onDone={() => {
            setOpen(null);
            setDone(t("members.actions.done"));
          }}
        />
      ) : null}
    </div>
  );
}

function DecisionDialog({
  id,
  version,
  decision,
  onClose,
  onDone,
}: {
  id: string;
  version: number;
  decision: MemberDecision;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useT();
  const reasonId = useId();
  const change = useMemberChange();
  const [reason, setReason] = useState("");
  const text = DECISION_TEXT[decision];
  const required = text.reason === "required";
  const title = t(text.title);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (required && !reason.trim()) {
      change.setMessage({ kind: "error", text: t("members.errors.required") });
      return;
    }
    await change.run(
      () =>
        decideMember(id, decision, {
          version,
          ...(reason.trim() ? { reason: reason.trim() } : {}),
        }),
      onDone,
    );
  }
  return (
    <Dialog
      title={title}
      role="alertdialog"
      description={<p>{t(text.text)}</p>}
      danger={decision === "suspend"}
      busy={change.busy}
      dirty={reason !== ""}
      closeLabel={t("members.actions.cancel")}
      onClose={onClose}
    >
      {change.stepUp ? (
        change.stepUp("dialog")
      ) : (
        <DialogForm onSubmit={submit} label={title}>
          <DialogBody>
            <Field
              label={required ? t("members.actions.reason") : t("members.actions.reasonOptional")}
              htmlFor={reasonId}
            >
              <textarea
                id={reasonId}
                className={TEXTAREA}
                maxLength={500}
                required={required}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </Field>
            {change.message?.kind === "error" ? (
              <FormMessage kind="error">{change.message.text}</FormMessage>
            ) : null}
          </DialogBody>
          <DialogFooter>
            <button
              type="button"
              className={buttonStyles.secondary}
              onClick={onClose}
              disabled={change.busy}
            >
              {t("members.actions.cancel")}
            </button>
            <button
              type="submit"
              className={decision === "suspend" ? buttonStyles.danger : buttonStyles.primary}
              disabled={change.busy || (required && !reason.trim())}
            >
              {change.busy ? <Spinner size={14} /> : null}
              <span>{t(text.label)}</span>
            </button>
          </DialogFooter>
        </DialogForm>
      )}
    </Dialog>
  );
}

// --- member documents -------------------------------------------------------------------------

type GrantRow = AdminMemberDocumentAccess & { grantedAtLabel: string };

export function MemberDocuments({
  id,
  version,
  allMemberDocuments,
  documents,
  canManage,
}: {
  id: string;
  version: number;
  allMemberDocuments: boolean;
  documents: readonly GrantRow[];
  canManage: boolean;
}) {
  const t = useT();
  const pickId = useId();
  const change = useMemberChange();
  const [options, setOptions] = useState<AdminMemberDocumentOptionsResponse["items"] | null>(null);
  const [loading, setLoading] = useState(false);
  const [choice, setChoice] = useState("");
  const [revoke, setRevoke] = useState<GrantRow | null>(null);

  async function loadOptions() {
    setLoading(true);
    const res = await memberDocumentOptions(id);
    setLoading(false);
    if (res.ok) setOptions(res.data.items);
    else change.setMessage({ kind: "error", text: res.message });
  }

  const granted = new Set(documents.map((d) => d.documentId));
  const pickable = (options ?? []).filter((o) => !granted.has(o.id));

  return (
    <div className="space-y-5">
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-ink">{t("members.documents.all")}</legend>
        <p className="text-xs text-ink-3">{t("members.documents.allHint")}</p>
        <div className="flex flex-wrap gap-2" role="radiogroup">
          {[true, false].map((value) => (
            <button
              key={String(value)}
              type="button"
              role="radio"
              aria-checked={allMemberDocuments === value}
              disabled={!canManage || change.busy || allMemberDocuments === value}
              onClick={() => change.run(() => setMemberDocumentScope(id, value, version))}
              className={cx(
                "rounded-full border px-3 py-1.5 text-sm transition-colors disabled:cursor-default",
                allMemberDocuments === value
                  ? "border-petrol bg-petrol-soft text-petrol-strong"
                  : "border-line text-ink-2 hover:bg-surface-2",
              )}
            >
              {value ? t("members.documents.allOn") : t("members.documents.allOff")}
            </button>
          ))}
        </div>
      </fieldset>

      <div>
        <h3 className="text-sm font-medium text-ink">{t("members.documents.granted")}</h3>
        {documents.length === 0 ? (
          <p className="mt-1 text-sm text-ink-3">{t("members.documents.none")}</p>
        ) : (
          <ul className="mt-2 divide-y divide-line rounded-xl border border-line">
            {documents.map((d) => (
              <li
                key={d.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
              >
                <span className="min-w-0">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs text-ink-3">{d.type}</span>
                    <span className="font-medium text-ink">{d.title}</span>
                    {d.effective ? null : (
                      <StatusPill tone="amber">{t("members.documents.notEffective")}</StatusPill>
                    )}
                  </span>
                  <span className="block text-xs text-ink-3">
                    {d.productName} · {d.language.toUpperCase()} ·{" "}
                    {t("members.documents.grantedBy", {
                      date: d.grantedAtLabel,
                      name: d.grantedBy ?? "—",
                    })}
                  </span>
                </span>
                {canManage ? (
                  <button
                    type="button"
                    className={buttonStyles.secondary}
                    disabled={change.busy}
                    onClick={() => setRevoke(d)}
                  >
                    {t("members.documents.revoke")}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>

      {canManage ? (
        <div className="space-y-2">
          {options === null ? (
            <button
              type="button"
              className={buttonStyles.secondary}
              onClick={loadOptions}
              disabled={loading}
            >
              {loading ? <Spinner size={14} /> : null}
              {loading ? t("members.documents.loadingOptions") : t("members.documents.grant")}
            </button>
          ) : pickable.length === 0 ? (
            <p className="text-sm text-ink-3">{t("members.documents.noOptions")}</p>
          ) : (
            <form
              className="flex flex-wrap items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (!choice) return;
                void change.run(
                  () => grantMemberDocument(id, choice),
                  () => setChoice(""),
                );
              }}
            >
              <Field
                label={t("members.documents.choose")}
                htmlFor={pickId}
                className="min-w-0 flex-1"
              >
                <select
                  id={pickId}
                  className={FIELD}
                  value={choice}
                  onChange={(e) => setChoice(e.target.value)}
                  required
                >
                  <option value="" disabled>
                    {t("members.documents.choose")}
                  </option>
                  {pickable.map((o) => (
                    <option key={o.id} value={o.id}>
                      {`${o.type} · ${o.title} · ${o.productName} · ${o.language.toUpperCase()}`}
                      {o.shownOnSite ? "" : ` (${t("members.documents.notShown")})`}
                    </option>
                  ))}
                </select>
              </Field>
              <button
                type="submit"
                className={buttonStyles.primary}
                disabled={change.busy || !choice}
              >
                {change.busy ? <Spinner size={14} /> : null}
                {t("members.documents.add")}
              </button>
            </form>
          )}
        </div>
      ) : null}

      {change.stepUp && !revoke ? change.stepUp("inline") : null}
      {change.message && !revoke ? (
        <FormMessage kind={change.message.kind}>{change.message.text}</FormMessage>
      ) : null}

      {revoke ? (
        change.stepUp ? (
          <Dialog
            title={t("members.documents.revokeTitle", { title: revoke.title })}
            role="alertdialog"
            busy={change.busy}
            closeLabel={t("members.actions.cancel")}
            onClose={() => {
              change.clear();
              setRevoke(null);
            }}
          >
            {change.stepUp("dialog")}
          </Dialog>
        ) : (
          <ConfirmDialog
            title={t("members.documents.revokeTitle", { title: revoke.title })}
            text={t("members.documents.revokeText")}
            confirmLabel={t("members.documents.revoke")}
            cancelLabel={t("members.actions.cancel")}
            danger
            pending={change.busy}
            error={change.message?.kind === "error" ? change.message.text : undefined}
            onConfirm={() =>
              void change.run(
                () => revokeMemberDocument(id, revoke.id),
                () => setRevoke(null),
              )
            }
            onCancel={() => setRevoke(null)}
          />
        )
      ) : null}
    </div>
  );
}
