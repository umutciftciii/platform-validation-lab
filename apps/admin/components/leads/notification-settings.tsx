"use client";
/**
 * Contact-form notification settings of one site (DP-221, ADR-026 D3): switch the staff e-mail on
 * or off and choose who gets it. Shown to staff with lead:manage on the site; the API and the
 * database decide every change again (recipients must read the site's leads).
 */
import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import {
  LEAD_NOTIFICATION_EXTERNAL_MAX,
  LEAD_NOTIFICATION_RECIPIENTS_MAX,
  LeadNotificationExternalEmailSchema,
  type LeadNotificationExternalDelivery,
  type LeadNotificationSaveResponse,
  type LeadNotificationSiteSettings,
} from "@dream/contracts";
import { postJson } from "../../lib/staff-client";
import { FormMessage } from "../catalog/parts";
import { useT } from "../i18n/locale-provider";
import { buttonStyles, cx, Spinner, StatusPill } from "../ui";

type Message = { kind: "error" | "success"; text: string } | null;

export function NotificationSettingsForm({
  settings,
  externalDelivery = "off",
}: {
  settings: LeadNotificationSiteSettings;
  /** LEGAL-FOOTER: whether company mailboxes are e-mailed in this environment. */
  externalDelivery?: LeadNotificationExternalDelivery;
}) {
  const t = useT();
  const router = useRouter();
  const id = useId();
  const [enabled, setEnabled] = useState(settings.enabled);
  const [chosen, setChosen] = useState<string[]>(settings.recipients.map((r) => r.id));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  // After a save the page reloads the settings: take the stored state, keep the confirmation
  // (adjusting state while rendering, as React recommends instead of an effect).
  const [seenVersion, setSeenVersion] = useState(settings.version);
  // LEGAL-FOOTER (DP-223): company mailboxes next to staff users (declared after the states above,
  // whose order the render tests rely on).
  const [mailboxes, setMailboxes] = useState<string[]>(settings.externalEmails);
  const [newMailbox, setNewMailbox] = useState("");
  if (seenVersion !== settings.version) {
    setSeenVersion(settings.version);
    setEnabled(settings.enabled);
    setChosen(settings.recipients.map((r) => r.id));
    setMailboxes(settings.externalEmails);
  }

  // People on the list who lost lead access stay visible until someone removes them.
  const lost = settings.recipients.filter((r) => !r.eligible);
  const people = [
    ...settings.candidates.map((c) => ({ ...c, eligible: true })),
    ...lost.filter((r) => !settings.candidates.some((c) => c.id === r.id)),
  ];
  const dirty =
    enabled !== settings.enabled ||
    chosen.length !== settings.recipients.length ||
    chosen.some((c) => !settings.recipients.some((r) => r.id === c)) ||
    mailboxes.join("\n") !== settings.externalEmails.join("\n");
  const full = chosen.length >= LEAD_NOTIFICATION_RECIPIENTS_MAX;

  function toggle(personId: string, on: boolean) {
    setChosen((list) => (on ? [...list, personId] : list.filter((x) => x !== personId)));
    setMessage(null);
  }

  function addMailbox() {
    const parsed = LeadNotificationExternalEmailSchema.safeParse(newMailbox);
    if (!parsed.success) {
      setMessage({ kind: "error", text: t("leads.notifications.form.mailboxInvalid") });
      return;
    }
    if (!mailboxes.includes(parsed.data)) setMailboxes((list) => [...list, parsed.data]);
    setNewMailbox("");
    setMessage(null);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!dirty) return;
    if (enabled && chosen.length === 0 && mailboxes.length === 0) {
      setMessage({ kind: "error", text: t("leads.notifications.form.chooseOne") });
      return;
    }
    setBusy(true);
    setMessage(null);
    const res = await postJson<LeadNotificationSaveResponse>(
      `/api/v1/admin/lead-notifications/sites/${encodeURIComponent(settings.site.id)}`,
      { version: settings.version, enabled, recipientUserIds: chosen, externalEmails: mailboxes },
    );
    setBusy(false);
    if (!res.ok) {
      setMessage({ kind: "error", text: res.message });
      return;
    }
    setMessage({ kind: "success", text: t("leads.notifications.form.saved") });
    router.refresh();
  }

  return (
    <form
      onSubmit={submit}
      className="space-y-5"
      aria-label={t("leads.notifications.form.label", { site: settings.site.name })}
    >
      <label
        htmlFor={`${id}-on`}
        className="flex cursor-pointer items-start gap-3 rounded-xl border border-line bg-surface-2 px-4 py-3"
      >
        <input
          id={`${id}-on`}
          type="checkbox"
          className="mt-1 size-4 accent-petrol"
          checked={enabled}
          onChange={(e) => {
            setEnabled(e.target.checked);
            setMessage(null);
          }}
        />
        <span>
          <span className="block font-medium text-ink">{t("leads.notifications.form.enable")}</span>
          <span className="block text-sm text-ink-3">
            {t("leads.notifications.form.enableHint")}
          </span>
        </span>
      </label>

      <fieldset className="space-y-2" disabled={busy}>
        <legend className="mb-1 text-sm font-medium text-ink">
          {t("leads.notifications.form.who")}{" "}
          <span className="font-normal text-ink-3">
            {t("leads.notifications.form.whoCount", {
              n: chosen.length,
              max: LEAD_NOTIFICATION_RECIPIENTS_MAX,
            })}
          </span>
        </legend>
        {people.length === 0 ? (
          <p className="text-sm text-ink-3">{t("leads.notifications.form.nobody")}</p>
        ) : (
          <ul className="divide-y divide-line rounded-xl border border-line">
            {people.map((p) => {
              const on = chosen.includes(p.id);
              return (
                <li key={p.id}>
                  <label
                    htmlFor={`${id}-${p.id}`}
                    className={cx(
                      "flex items-center gap-3 px-4 py-2.5",
                      p.eligible || on ? "cursor-pointer" : "opacity-60",
                    )}
                  >
                    <input
                      id={`${id}-${p.id}`}
                      type="checkbox"
                      className="size-4 shrink-0 accent-petrol"
                      checked={on}
                      // Someone who lost lead access can be removed, never added.
                      disabled={(!on && (!p.eligible || full)) || busy}
                      onChange={(e) => toggle(p.id, e.target.checked)}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-ink">
                        {p.displayName}
                      </span>
                      <span className="block truncate text-xs text-ink-3">{p.email}</span>
                    </span>
                    {p.eligible ? null : (
                      <StatusPill tone="amber">
                        {t("leads.notifications.form.noLeadAccess")}
                      </StatusPill>
                    )}
                  </label>
                </li>
              );
            })}
          </ul>
        )}
        <p className="text-xs text-ink-3">{t("leads.notifications.form.onlyReaders")}</p>
      </fieldset>

      <fieldset className="space-y-2" disabled={busy}>
        <legend className="mb-1 text-sm font-medium text-ink">
          {t("leads.notifications.form.mailboxes")}{" "}
          <span className="font-normal text-ink-3">
            {t("leads.notifications.form.whoCount", {
              n: mailboxes.length,
              max: LEAD_NOTIFICATION_EXTERNAL_MAX,
            })}
          </span>
        </legend>
        {mailboxes.length === 0 ? (
          <p className="text-sm text-ink-3">{t("leads.notifications.form.noMailboxes")}</p>
        ) : (
          <ul className="divide-y divide-line rounded-xl border border-line">
            {mailboxes.map((m) => (
              <li key={m} className="flex items-center gap-3 px-4 py-2.5">
                <span className="min-w-0 flex-1 truncate font-mono text-sm text-ink">{m}</span>
                <button
                  type="button"
                  className={buttonStyles.secondary}
                  aria-label={t("leads.notifications.form.removeMailbox", { email: m })}
                  onClick={() => {
                    setMailboxes((list) => list.filter((x) => x !== m));
                    setMessage(null);
                  }}
                >
                  {t("leads.notifications.form.remove")}
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap items-end gap-2">
          <label htmlFor={`${id}-mailbox`} className="min-w-0 flex-1">
            <span className="mb-1 block text-xs text-ink-3">
              {t("leads.notifications.form.mailboxLabel")}
            </span>
            <input
              id={`${id}-mailbox`}
              type="email"
              inputMode="email"
              autoComplete="off"
              value={newMailbox}
              onChange={(e) => setNewMailbox(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addMailbox();
                }
              }}
              className="h-control w-full rounded-lg border border-line-strong bg-surface px-3 font-mono text-sm text-ink placeholder:text-ink-3 focus:border-petrol focus:outline-none focus:ring-4 focus:ring-petrol/15 disabled:bg-surface-2 disabled:text-ink-3"
            />
          </label>
          <button
            type="button"
            className={buttonStyles.secondary}
            disabled={
              mailboxes.length >= LEAD_NOTIFICATION_EXTERNAL_MAX || newMailbox.trim() === ""
            }
            onClick={addMailbox}
          >
            {t("leads.notifications.form.addMailbox")}
          </button>
        </div>
        <p className="text-xs text-ink-3">{t("leads.notifications.form.mailboxHint")}</p>
        {externalDelivery === "off" && mailboxes.length > 0 ? (
          <p className="text-xs text-amber-ink">{t("leads.notifications.form.mailboxOff")}</p>
        ) : null}
      </fieldset>

      {message ? <FormMessage kind={message.kind}>{message.text}</FormMessage> : null}

      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" className={buttonStyles.primary} disabled={!dirty || busy}>
          {busy ? <Spinner /> : null}
          <span>{t("leads.notifications.form.save")}</span>
        </button>
        {dirty && !busy ? (
          <button
            type="button"
            className={buttonStyles.secondary}
            onClick={() => {
              setEnabled(settings.enabled);
              setChosen(settings.recipients.map((r) => r.id));
              setMailboxes(settings.externalEmails);
              setNewMailbox("");
              setMessage(null);
            }}
          >
            {t("leads.notifications.form.undo")}
          </button>
        ) : null}
      </div>
    </form>
  );
}
