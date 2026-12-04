"use client";
/**
 * Interactive parts of "Staff and access" (DP-076 revision, DP-107; ADR-017 v2): give a role
 * (person → role → site → give), remove a role, invite a staff member. Role changes need only the
 * sign-in MFA; an invitation keeps its step-up, so that form can ask for an authenticator code.
 * The API decides every change (no-escalation, site scope, last administrator).
 * DP-317: account actions (suspend, reactivate, unlock) with a reason and a fresh step-up; the
 * buttons follow the list's `actions` (what the API would allow), the API decides each call.
 * DP-427: MFA reset, a new invitation link, ending every session and closing the account, on the
 * existing IAM endpoints; the one-time links are shown once in the dialog.
 */
import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import {
  MFA_RESET_VERIFICATION_METHODS,
  type AssignableRole,
  type StaffMember,
  type StaffSite,
} from "@dream/contracts";
import { staff as STAFF_EN } from "../../lib/i18n/messages/staff/en";
import type { Translate } from "../../lib/i18n/types";
import {
  accountAction,
  assignRole,
  deactivateStaff,
  endOfDayIso,
  inviteStaff,
  reissueEnrolmentLink,
  resetMfa,
  revokeRole,
  stepUp,
  type StaffCall,
} from "../../lib/staff-client";
import { Field, FIELD, FormMessage, TEXTAREA } from "../catalog/parts";
import { ConfirmDialog, Dialog, DialogBody, DialogFooter, DialogForm } from "../dialog";
import { StepUpPrompt, useStepUp } from "../owner/owner-actions";
import { useT } from "../i18n/locale-provider";
import { buttonStyles, cx, Spinner } from "../ui";

type RoleKey = keyof typeof STAFF_EN.roles;

/**
 * ML-12e: a role's name or description in the UI language, by its key, only while the API still
 * sends the dictionary's English text; a renamed or unknown role shows the API's own text.
 */
function roleText(key: string, field: "name" | "description", apiText: string, t: Translate) {
  return Object.hasOwn(STAFF_EN.roles, key) && STAFF_EN.roles[key as RoleKey][field] === apiText
    ? t(`staff.roles.${key as RoleKey}.${field}`)
    : apiText;
}

export function AssignRoleForm({
  staff,
  roles,
  sites,
  viewerId,
}: {
  staff: readonly StaffMember[];
  roles: readonly AssignableRole[];
  sites: readonly StaffSite[];
  viewerId: string;
}) {
  const router = useRouter();
  const t = useT();
  const ids = { person: useId(), role: useId(), site: useId(), end: useId() };
  const people = staff.filter((s) => s.id !== viewerId && s.status !== "DEACTIVATED");
  const usable = roles.filter((r) => r.platform || r.siteIds.length > 0);
  const [person, setPerson] = useState("");
  const [roleKey, setRoleKey] = useState("");
  const [siteId, setSiteId] = useState("");
  const [end, setEnd] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "error" | "success"; text: string } | null>(null);
  const role = usable.find((r) => r.key === roleKey);
  const roleSites = role ? sites.filter((s) => role.siteIds.includes(s.id)) : [];
  const needsSite = role?.scopeType === "SITE";
  const effectiveSite = needsSite ? siteId || roleSites[0]?.id || "" : "";

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!person || !role) return;
    setBusy(true);
    setMessage(null);
    const expiresAt = end ? endOfDayIso(end) : undefined;
    const res = await assignRole(person, {
      roleKey: role.key,
      ...(needsSite ? { siteId: effectiveSite } : {}),
      ...(expiresAt ? { expiresAt } : {}),
    });
    setBusy(false);
    if (!res.ok) {
      setMessage({ kind: "error", text: res.message });
      return;
    }
    const who = people.find((p) => p.id === person)?.displayName ?? t("staff.assign.someone");
    setMessage({
      kind: "success",
      text: t("staff.assign.success", {
        name: who,
        role: roleText(role.key, "name", role.name, t),
      }),
    });
    setEnd("");
    router.refresh();
  }

  if (!usable.length) {
    return <p className="text-sm text-ink-3">{t("staff.assign.noRoles")}</p>;
  }
  return (
    <form onSubmit={submit} className="space-y-4" aria-label={t("staff.assign.form")}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Field label={t("staff.assign.person")} htmlFor={ids.person}>
          <select
            id={ids.person}
            required
            className={FIELD}
            value={person}
            onChange={(e) => setPerson(e.target.value)}
          >
            <option value="">{t("staff.assign.choosePerson")}</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.displayName} ({p.email})
              </option>
            ))}
          </select>
        </Field>
        <Field
          label={t("staff.assign.role")}
          htmlFor={ids.role}
          hint={role ? roleText(role.key, "description", role.description, t) : undefined}
        >
          <select
            id={ids.role}
            required
            className={FIELD}
            value={roleKey}
            onChange={(e) => {
              setRoleKey(e.target.value);
              setSiteId("");
            }}
          >
            <option value="">{t("staff.assign.chooseRole")}</option>
            {usable.map((r) => (
              <option key={r.key} value={r.key}>
                {roleText(r.key, "name", r.name, t)}
                {r.customerData ? t("staff.assign.leadData") : ""}
              </option>
            ))}
          </select>
        </Field>
        {needsSite ? (
          <Field label={t("staff.assign.site")} htmlFor={ids.site}>
            <select
              id={ids.site}
              required
              className={FIELD}
              value={effectiveSite}
              onChange={(e) => setSiteId(e.target.value)}
            >
              {roleSites.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </Field>
        ) : (
          <div className="hidden lg:block" aria-hidden="true" />
        )}
        <Field label={t("staff.assign.end")} htmlFor={ids.end} hint={t("staff.assign.endHint")}>
          <input
            id={ids.end}
            type="date"
            className={FIELD}
            value={end}
            onChange={(e) => setEnd(e.target.value)}
          />
        </Field>
      </div>
      {message ? <FormMessage kind={message.kind}>{message.text}</FormMessage> : null}
      <button type="submit" className={buttonStyles.primary} disabled={busy || !person || !role}>
        {busy ? <Spinner size={14} /> : null}
        <span>{t("staff.assign.submit")}</span>
      </button>
    </form>
  );
}

export function RemoveRoleButton({ assignmentId, label }: { assignmentId: string; label: string }) {
  const router = useRouter();
  const t = useT();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function remove() {
    setBusy(true);
    setError(null);
    const res = await revokeRole(assignmentId);
    setBusy(false);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    setConfirming(false);
    router.refresh();
  }
  // DP-268: the confirmation opens as the console's modal; the Remove button stays on the page
  // and gets focus back when the dialog closes (a refusal stays inside the dialog).
  return (
    <span className="inline-flex flex-col items-start gap-1">
      <button
        type="button"
        className={cx(buttonStyles.ghost, "h-8 px-2 text-sm text-danger")}
        onClick={() => setConfirming(true)}
        aria-label={t("staff.remove.removeLabel", { label })}
        aria-haspopup="dialog"
      >
        {t("staff.remove.remove")}
      </button>
      {confirming ? (
        <ConfirmDialog
          // DP-274 (V-4): a short title; the role and the person are in the question below it.
          title={t("staff.remove.title")}
          text={t("staff.remove.question", { label })}
          confirmLabel={t("staff.remove.remove")}
          confirmAriaLabel={t("staff.remove.confirmLabel", { label })}
          cancelLabel={t("staff.remove.keep")}
          danger
          pending={busy}
          error={error}
          onConfirm={() => void remove()}
          onCancel={() => setConfirming(false)}
        />
      ) : error ? (
        <span role="alert" className="text-xs text-danger">
          {error}
        </span>
      ) : null}
    </span>
  );
}

export function InviteForm({
  sites,
  roles,
}: {
  sites: readonly StaffSite[];
  roles: readonly AssignableRole[];
}) {
  const router = useRouter();
  const t = useT();
  const ids = { email: useId(), name: useId(), site: useId(), role: useId(), code: useId() };
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [siteId, setSiteId] = useState(sites[0]?.id ?? "");
  const [roleKey, setRoleKey] = useState("");
  const [code, setCode] = useState("");
  const [needCode, setNeedCode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const siteRoles = roles.filter(
    (r) => (r.scopeType === "SITE" && r.siteIds.includes(siteId)) || r.platform,
  );

  async function send() {
    setBusy(true);
    setError(null);
    const res = await inviteStaff({
      email: email.trim().toLowerCase(),
      displayName: name.trim(),
      siteId,
      ...(roleKey ? { roleKey } : {}),
    });
    setBusy(false);
    if (res.ok) {
      setNeedCode(false);
      setLink(res.data.enrolmentLink);
      setEmail("");
      setName("");
      setRoleKey("");
      router.refresh();
      return;
    }
    if (res.stepUp) {
      setNeedCode(true);
      return;
    }
    setError(res.message);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setLink(null);
    if (needCode) {
      setBusy(true);
      const up = await stepUp(code.replace(/\s/g, ""));
      setBusy(false);
      setCode("");
      if (!up.ok) {
        setError(up.message);
        return;
      }
    }
    await send();
  }

  return (
    <form onSubmit={submit} className="space-y-4" aria-label={t("staff.invite.form")}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Field label={t("staff.invite.email")} htmlFor={ids.email}>
          <input
            id={ids.email}
            type="email"
            required
            className={FIELD}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </Field>
        <Field label={t("staff.invite.name")} htmlFor={ids.name}>
          <input
            id={ids.name}
            required
            maxLength={200}
            className={FIELD}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field label={t("staff.invite.site")} htmlFor={ids.site}>
          <select
            id={ids.site}
            className={FIELD}
            value={siteId}
            onChange={(e) => {
              setSiteId(e.target.value);
              setRoleKey("");
            }}
          >
            {sites.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t("staff.invite.role")} htmlFor={ids.role}>
          <select
            id={ids.role}
            className={FIELD}
            value={roleKey}
            onChange={(e) => setRoleKey(e.target.value)}
          >
            <option value="">{t("staff.invite.noRole")}</option>
            {siteRoles.map((r) => (
              <option key={r.key} value={r.key}>
                {roleText(r.key, "name", r.name, t)}
              </option>
            ))}
          </select>
        </Field>
      </div>
      {needCode ? (
        <Field
          label={t("staff.invite.code")}
          htmlFor={ids.code}
          hint={t("staff.invite.codeHint")}
          className="max-w-xs"
        >
          <input
            id={ids.code}
            className={FIELD}
            inputMode="numeric"
            autoComplete="one-time-code"
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
        </Field>
      ) : null}
      {error ? <FormMessage kind="error">{error}</FormMessage> : null}
      {link ? (
        <FormMessage kind="success">
          {t("staff.invite.created")}
          <span className="break-all font-mono text-xs">{link}</span>
        </FormMessage>
      ) : null}
      <button
        type="submit"
        className={buttonStyles.secondary}
        disabled={busy || (needCode && code.replace(/\s/g, "").length !== 6)}
      >
        {busy ? <Spinner size={14} /> : null}
        <span>{needCode ? t("staff.invite.confirmSubmit") : t("staff.invite.submit")}</span>
      </button>
    </form>
  );
}

/** DP-317, DP-427: every account action the list can offer, in the order of the buttons. */
type StaffAction = keyof StaffMember["actions"];
const ACTION_ORDER: readonly StaffAction[] = [
  "suspend",
  "reactivate",
  "unlock",
  "revokeSessions",
  "mfaReset",
  "enrolmentLink",
  "deactivate",
];
/** Actions that change access at once or for good: red button, warning icon on the dialog. */
const DANGER: ReadonlySet<StaffAction> = new Set([
  "suspend",
  "revokeSessions",
  "mfaReset",
  "deactivate",
]);

/**
 * DP-317, DP-427: the account actions the API offers on one person, each behind a dialog: a
 * reason (every action except a new invitation link), how the person was verified (MFA reset),
 * the person's e-mail typed again (closing the account). Every call needs a fresh step-up.
 */
export function AccountActions({
  userId,
  name,
  email,
  actions,
}: {
  userId: string;
  name: string;
  email: string;
  actions: StaffMember["actions"];
}) {
  const t = useT();
  const [done, setDone] = useState<string | null>(null);
  const offered = ACTION_ORDER.filter((a) => actions[a]);
  // DP-427: after closing an account the refreshed list offers nothing more; the done notice
  // stays until the page is left.
  if (!offered.length && !done) return null;
  return (
    <div className="mt-2 space-y-1.5">
      {offered.length ? (
        <div
          role="group"
          aria-label={t("staff.lifecycle.group", { name })}
          className="flex flex-wrap gap-1.5"
        >
          {offered.map((a) => (
            <AccountActionButton
              key={a}
              userId={userId}
              name={name}
              email={email}
              action={a}
              onDone={(text) => setDone(text)}
            />
          ))}
        </div>
      ) : null}
      {done ? (
        <p role="status" className="text-xs text-success">
          {done}
        </p>
      ) : null}
    </div>
  );
}

/** The message of an action's done notice (staff.lifecycle.<done>). */
const DONE = {
  suspend: "suspended",
  reactivate: "reactivated",
  unlock: "unlocked",
  revokeSessions: "sessionsRevoked",
  mfaReset: "mfaResetDone",
  enrolmentLink: "enrolmentLinkDone",
  deactivate: "deactivated",
} as const satisfies Record<StaffAction, string>;
const CONFIRM = {
  suspend: "confirmSuspend",
  reactivate: "confirmReactivate",
  unlock: "confirmUnlock",
  revokeSessions: "confirmRevokeSessions",
  mfaReset: "confirmMfaReset",
  enrolmentLink: "confirmEnrolmentLink",
  deactivate: "confirmDeactivate",
} as const satisfies Record<StaffAction, string>;

type ActionResult = StaffCall<{ reenrolmentLink?: string; enrolmentLink?: string } | undefined>;

/** The call of one action with what the dialog collected. */
function callFor(
  action: StaffAction,
  userId: string,
  input: { reason: string; method: string; confirmEmail: string },
): Promise<ActionResult> {
  switch (action) {
    case "mfaReset":
      return resetMfa(userId, input.reason, input.method);
    case "enrolmentLink":
      return reissueEnrolmentLink(userId);
    case "deactivate":
      return deactivateStaff(userId, input.reason, input.confirmEmail);
    default:
      return accountAction(userId, action, input.reason);
  }
}

/** Shown in the dialog after an MFA reset or a new invitation link: the one-time link to send. */
function OneTimeLink({ link, text }: { link: string; text: string }) {
  const t = useT();
  const id = useId();
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }
  return (
    <div className="space-y-3">
      <FormMessage kind="success">{text}</FormMessage>
      <Field label={t("staff.lifecycle.link")} htmlFor={id}>
        <input
          id={id}
          readOnly
          className={cx(FIELD, "font-mono text-xs")}
          value={link}
          onFocus={(e) => e.currentTarget.select()}
        />
      </Field>
      <button type="button" className={buttonStyles.secondary} onClick={() => void copy()}>
        <span>{copied ? t("staff.lifecycle.copied") : t("staff.lifecycle.copy")}</span>
      </button>
    </div>
  );
}

function AccountActionButton({
  userId,
  name,
  email,
  action,
  onDone,
}: {
  userId: string;
  name: string;
  email: string;
  action: StaffAction;
  onDone: (text: string) => void;
}) {
  const router = useRouter();
  const t = useT();
  const ids = { reason: useId(), method: useId(), email: useId() };
  const step = useStepUp();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [method, setMethod] = useState("");
  const [confirmEmail, setConfirmEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const danger = DANGER.has(action);
  const needsReason = action !== "enrolmentLink";
  const valid =
    (!needsReason || reason.trim().length >= 10) &&
    (action !== "mfaReset" || method !== "") &&
    (action !== "deactivate" || confirmEmail.trim().toLowerCase() === email.toLowerCase());

  function reset() {
    setReason("");
    setMethod("");
    setConfirmEmail("");
    setError(null);
  }

  function close() {
    setOpen(false);
    setError(null);
    step.clear();
    if (link) {
      // The link is shown once; the list changes with the action (state, offered actions).
      setLink(null);
      router.refresh();
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    setBusy(true);
    setError(null);
    await step.run(
      () =>
        callFor(action, userId, {
          reason: reason.trim(),
          method,
          confirmEmail: confirmEmail.trim().toLowerCase(),
        }),
      (res) => {
        step.clear();
        if (!res.ok) {
          setError(res.message);
          return;
        }
        const oneTime = res.data?.reenrolmentLink ?? res.data?.enrolmentLink;
        reset();
        if (oneTime) {
          setLink(oneTime);
          return;
        }
        setOpen(false);
        onDone(t(`staff.lifecycle.${DONE[action]}`, { name }));
        router.refresh();
      },
    );
    setBusy(false);
  }

  return (
    <>
      <button
        type="button"
        className={cx(buttonStyles.ghost, "h-8 px-2 text-sm", danger && "text-danger")}
        onClick={() => setOpen(true)}
        aria-label={t(`staff.lifecycle.${action}Label`, { name })}
        aria-haspopup="dialog"
      >
        {t(`staff.lifecycle.${action}`)}
      </button>
      {open || step.pending ? (
        <Dialog
          role={link ? "dialog" : "alertdialog"}
          title={t(`staff.lifecycle.${action}Title`, { name })}
          description={link ? undefined : <p>{t(`staff.lifecycle.${action}Text`)}</p>}
          size="md"
          danger={danger && !link}
          busy={busy}
          dirty={!link && (reason.trim().length > 0 || confirmEmail.length > 0)}
          closeLabel={t("common.dialog.close")}
          onClose={close}
        >
          {link ? (
            <>
              <DialogBody>
                <OneTimeLink link={link} text={t(`staff.lifecycle.${DONE[action]}`, { name })} />
              </DialogBody>
              <DialogFooter>
                <button type="button" className={buttonStyles.primary} onClick={close}>
                  {t("staff.lifecycle.close")}
                </button>
              </DialogFooter>
            </>
          ) : step.pending ? (
            <StepUpPrompt variant="dialog" retry={step.pending} onCancel={step.clear} />
          ) : (
            <DialogForm onSubmit={submit} label={t(`staff.lifecycle.${action}Title`, { name })}>
              <DialogBody>
                {action === "mfaReset" ? (
                  <Field
                    label={t("staff.lifecycle.verification")}
                    htmlFor={ids.method}
                    hint={t("staff.lifecycle.verificationHint")}
                  >
                    <select
                      id={ids.method}
                      required
                      className={FIELD}
                      value={method}
                      onChange={(e) => setMethod(e.target.value)}
                    >
                      <option value="">{t("staff.lifecycle.chooseVerification")}</option>
                      {MFA_RESET_VERIFICATION_METHODS.map((m) => (
                        <option key={m} value={m}>
                          {t(`staff.lifecycle.verificationMethods.${m}`)}
                        </option>
                      ))}
                    </select>
                  </Field>
                ) : null}
                {needsReason ? (
                  <Field
                    label={t("staff.lifecycle.reason")}
                    htmlFor={ids.reason}
                    hint={t("staff.lifecycle.reasonHint")}
                  >
                    <textarea
                      id={ids.reason}
                      required
                      minLength={10}
                      maxLength={1000}
                      rows={3}
                      className={TEXTAREA}
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                    />
                  </Field>
                ) : null}
                {action === "deactivate" ? (
                  <Field
                    label={t("staff.lifecycle.confirmEmail")}
                    htmlFor={ids.email}
                    hint={t("staff.lifecycle.confirmEmailHint", { email })}
                  >
                    <input
                      id={ids.email}
                      type="email"
                      required
                      autoComplete="off"
                      spellCheck={false}
                      className={FIELD}
                      value={confirmEmail}
                      onChange={(e) => setConfirmEmail(e.target.value)}
                    />
                  </Field>
                ) : null}
                {error ? <FormMessage kind="error">{error}</FormMessage> : null}
              </DialogBody>
              <DialogFooter>
                <button type="button" className={buttonStyles.secondary} onClick={close}>
                  {t("staff.lifecycle.cancel")}
                </button>
                <button
                  type="submit"
                  className={danger ? buttonStyles.danger : buttonStyles.primary}
                  disabled={busy || !valid}
                >
                  {busy ? <Spinner size={14} /> : null}
                  <span>{t(`staff.lifecycle.${CONFIRM[action]}`)}</span>
                </button>
              </DialogFooter>
            </DialogForm>
          )}
        </Dialog>
      ) : null}
    </>
  );
}
