"use client";
/**
 * CRM R1 (DP-351, ADR-032 D16): what can be done with a planned meeting — mark it as held (with
 * notes: it then joins the contact history), cancel it (optional reason), or download it as an
 * .ics file for any calendar application. Completed and cancelled meetings are final; their .ics
 * can still be downloaded (a cancelled one tells the calendar to remove the event).
 */
import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import { CRM_MEETING_LIMITS, type CrmMeeting } from "@dream/contracts";
import { meetingsIcs } from "../../lib/crm-calendar";
import { cancelMeeting, completeMeeting } from "../../lib/crm-meetings-client";
import { FIELD, Field, FormMessage, TEXTAREA } from "../catalog/parts";
import { useT } from "../i18n/locale-provider";
import { Icon } from "../icons";
import { buttonStyles, Spinner } from "../ui";

/** Offers an .ics file of meetings to the browser (generated here; nothing is uploaded). */
export function downloadIcs(meetings: readonly CrmMeeting[], filename: string): void {
  const blob = new Blob([meetingsIcs(meetings)], { type: "text/calendar;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function IcsButton({
  meetings,
  filename,
  label,
}: {
  meetings: readonly CrmMeeting[];
  filename: string;
  label: string;
}) {
  return (
    <button
      type="button"
      className={buttonStyles.secondary}
      disabled={meetings.length === 0}
      onClick={() => downloadIcs(meetings, filename)}
    >
      <Icon name="download" size={16} />
      <span>{label}</span>
    </button>
  );
}

export function MeetingActions({ meeting }: { meeting: CrmMeeting }) {
  const t = useT();
  const router = useRouter();
  const id = useId();
  const [open, setOpen] = useState<"complete" | "cancel" | null>(null);
  const [notes, setNotes] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res =
      open === "complete"
        ? await completeMeeting(meeting.id, { version: meeting.version, notes })
        : await cancelMeeting(meeting.id, { version: meeting.version, reason });
    setBusy(false);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    setOpen(null);
    router.refresh();
  }

  const planned = meeting.status === "PLANNED";
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {planned && meeting.canManage ? (
          <>
            <a
              key="edit"
              href={`/crm/calendar/${meeting.id}/edit`}
              className={buttonStyles.secondary}
            >
              <Icon name="edit" size={16} />
              <span>{t("crmMeetings.detail.edit")}</span>
            </a>
            <button
              key="complete"
              type="button"
              aria-pressed={open === "complete"}
              className={buttonStyles.primary}
              onClick={() => {
                setError(null);
                setOpen((o) => (o === "complete" ? null : "complete"));
              }}
            >
              <Icon name="check" size={16} />
              <span>{t("crmMeetings.detail.complete")}</span>
            </button>
            <button
              key="cancel"
              type="button"
              aria-pressed={open === "cancel"}
              className={buttonStyles.secondary}
              onClick={() => {
                setError(null);
                setOpen((o) => (o === "cancel" ? null : "cancel"));
              }}
            >
              <span>{t("crmMeetings.detail.cancelMeeting")}</span>
            </button>
          </>
        ) : null}
        <IcsButton
          meetings={[meeting]}
          filename={`meeting-${meeting.startsAt.slice(0, 10)}.ics`}
          label={t("crmMeetings.detail.downloadIcs")}
        />
      </div>
      {open ? (
        <form
          key={open}
          onSubmit={submit}
          noValidate
          className="space-y-4 rounded-xl border border-line bg-surface-2/50 p-4"
          aria-label={
            open === "complete"
              ? t("crmMeetings.detail.completeTitle")
              : t("crmMeetings.detail.cancelTitle")
          }
        >
          <p className="text-sm text-ink-2">
            {open === "complete"
              ? t("crmMeetings.detail.completeText")
              : t("crmMeetings.detail.cancelText")}
          </p>
          {open === "complete" ? (
            <Field key="notes" label={t("crmMeetings.fields.notes")} htmlFor={`${id}-notes`}>
              <textarea
                id={`${id}-notes`}
                value={notes}
                rows={4}
                maxLength={CRM_MEETING_LIMITS.notes}
                onChange={(e) => {
                  setError(null);
                  setNotes(e.target.value);
                }}
                className={TEXTAREA}
              />
            </Field>
          ) : (
            <Field key="reason" label={t("crmMeetings.fields.reason")} htmlFor={`${id}-reason`}>
              <input
                id={`${id}-reason`}
                type="text"
                value={reason}
                maxLength={CRM_MEETING_LIMITS.cancelReason}
                onChange={(e) => {
                  setError(null);
                  setReason(e.target.value);
                }}
                className={FIELD}
              />
            </Field>
          )}
          {error ? (
            <FormMessage key="error" kind="error">
              <span>{error}</span>
            </FormMessage>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              className={open === "complete" ? buttonStyles.primary : buttonStyles.danger}
              disabled={busy}
            >
              {busy ? <Spinner key="busy" /> : null}
              <span>
                {open === "complete"
                  ? t("crmMeetings.detail.completeSave")
                  : t("crmMeetings.detail.cancelSave")}
              </span>
            </button>
            <button type="button" className={buttonStyles.secondary} onClick={() => setOpen(null)}>
              {t("crmMeetings.detail.keep")}
            </button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
