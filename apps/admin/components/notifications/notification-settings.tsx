"use client";
/**
 * DP-404 (ADR-034): the caller's switches, one per category (on by default). Saving changes only
 * the switches that differ; the other tabs are told, so their bell and list follow.
 */
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import {
  NOTIFICATION_CATEGORIES,
  type NotificationCategory,
  type NotificationPreferences,
} from "@dream/contracts";
import { changed, savePreferences } from "../../lib/notifications-client";
import { FormMessage } from "../catalog/parts";
import { useT } from "../i18n/locale-provider";
import { buttonStyles, cx, Spinner } from "../ui";

export function NotificationSettingsForm({
  preferences,
}: {
  preferences: NotificationPreferences;
}) {
  const t = useT();
  const router = useRouter();
  const [value, setValue] = useState<NotificationPreferences>(preferences);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  // After a save the page reloads the switches: take the stored state (adjusting state while
  // rendering, as React recommends instead of an effect).
  const stored = JSON.stringify(preferences);
  const [seen, setSeen] = useState(stored);
  if (seen !== stored) {
    setSeen(stored);
    setValue(preferences);
  }
  const changes = NOTIFICATION_CATEGORIES.filter((c) => value[c] !== preferences[c]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (changes.length === 0) return;
    setSaving(true);
    setMessage(null);
    const r = await savePreferences({
      preferences: Object.fromEntries(changes.map((c) => [c, value[c]])) as Partial<
        Record<NotificationCategory, boolean>
      >,
    });
    setSaving(false);
    if (!r.ok) {
      setMessage({ kind: "error", text: t("notifications.settings.failed") });
      return;
    }
    setMessage({ kind: "success", text: t("notifications.settings.saved") });
    changed();
    router.refresh();
  }

  return (
    <form onSubmit={(e) => void save(e)} className="space-y-5">
      <fieldset className="space-y-2">
        <legend className="sr-only">{t("notifications.settings.legend")}</legend>
        {NOTIFICATION_CATEGORIES.map((c) => {
          const id = `notification-category-${c}`;
          return (
            <label
              key={c}
              htmlFor={id}
              className="flex cursor-pointer items-start justify-between gap-4 rounded-xl border border-line bg-surface px-4 py-3 transition-colors hover:border-line-strong"
            >
              <span className="min-w-0">
                <span className="block font-medium text-ink">
                  {t(`notifications.categories.${c}`)}
                </span>
                <span className="block text-sm text-ink-3">
                  {t(`notifications.settings.hints.${c}`)}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-2 pt-0.5">
                <span className="text-xs text-ink-3" aria-hidden="true">
                  {value[c] ? t("notifications.settings.on") : t("notifications.settings.off")}
                </span>
                <input
                  id={id}
                  type="checkbox"
                  role="switch"
                  aria-checked={value[c]}
                  checked={value[c]}
                  onChange={(e) => setValue((v) => ({ ...v, [c]: e.target.checked }))}
                  className="size-5 accent-[var(--petrol)]"
                />
              </span>
            </label>
          );
        })}
      </fieldset>
      <p className="text-sm text-ink-3">{t("notifications.settings.offNote")}</p>
      {message ? (
        <FormMessage key="message" kind={message.kind}>
          <span>{message.text}</span>
        </FormMessage>
      ) : null}
      <button
        type="submit"
        className={cx(buttonStyles.primary)}
        disabled={saving || changes.length === 0}
      >
        {saving ? <Spinner key="busy" /> : null}
        <span>
          {saving ? t("notifications.settings.saving") : t("notifications.settings.save")}
        </span>
      </button>
    </form>
  );
}
