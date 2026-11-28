"use client";
/**
 * CRM R2 (ADR-032 D17): connecting an external calendar and the list of connections on the CRM
 * calendar page. Connecting sends the browser to the provider's consent page (no password is ever
 * asked for here); the provider comes back to /crm/calendar/callback. Providers without an OAuth
 * application in this deployment show "Not configured" and cannot be chosen. The owner then
 * chooses the target calendar (read from the provider on request) and whether the meeting's
 * people are invited (only where the deployment allows invitations; off by default).
 */
import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import type {
  CrmCalendarChoice,
  CrmCalendarConnection,
  CrmCalendarConnectionStatus,
  CrmCalendarOverviewResponse,
  CrmCalendarProvider,
} from "@dream/contracts";
import {
  calendarErrorText,
  disconnectCalendar,
  listCalendars,
  saveCalendarSettings,
  startCalendarConnect,
} from "../../lib/crm-calendar-sync-client";
import { ADMIN_TIME_ZONE } from "../../lib/i18n/config";
import { dateTimeFormat } from "../../lib/i18n/format";
import { Field, FIELD, FormMessage, SITE_SHORT } from "../catalog/parts";
import { ConfirmDialog } from "../dialog";
import { useAdminLocale, useT } from "../i18n/locale-provider";
import { buttonStyles, cx, Spinner, StatusPill, type PillTone } from "../ui";

export const CONNECTION_TONE: Record<CrmCalendarConnectionStatus, PillTone> = {
  CONNECTED: "success",
  ERROR: "amber",
  REAUTH_REQUIRED: "danger",
  DISCONNECTED: "neutral",
};

export function ConnectCalendar({ overview }: { overview: CrmCalendarOverviewResponse }) {
  const t = useT();
  const id = useId();
  const sites = overview.sites.filter((s) => s.canConnect);
  const providers = overview.providers;
  const firstReady = providers.find((p) => p.configured)?.provider ?? null;
  const [siteId, setSiteId] = useState(sites[0]?.id ?? "");
  const [provider, setProvider] = useState<CrmCalendarProvider | null>(firstReady);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hasOwn = overview.connections.some(
    (c) => c.mine && c.siteId === siteId && c.status !== "DISCONNECTED",
  );

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!siteId || !provider) return;
    setBusy(true);
    setError(null);
    const res = await startCalendarConnect(siteId, provider);
    if (!res.ok) {
      setBusy(false);
      setError(res.message || t("crmCalendarSync.connect.failed"));
      return;
    }
    // The provider's consent page (or, in test mode, straight back to the callback page).
    window.location.assign(res.data.authorizeUrl);
  }

  if (sites.length === 0) {
    return <p className="text-sm text-ink-3">{t("crmCalendarSync.connect.noSites")}</p>;
  }
  return (
    <form
      onSubmit={submit}
      className="space-y-4"
      noValidate
      aria-label={t("crmCalendarSync.connect.title")}
    >
      <fieldset>
        <legend className="mb-2 text-sm font-medium text-ink">
          {t("crmCalendarSync.connect.provider")}
        </legend>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {providers.map((p) => {
            const selected = provider === p.provider;
            return (
              <label
                key={p.provider}
                className={cx(
                  "flex cursor-pointer items-start gap-3 rounded-xl border p-4 transition-colors",
                  !p.configured && "cursor-not-allowed opacity-70",
                  selected ? "border-petrol bg-petrol-soft/60" : "border-line-strong bg-surface",
                )}
              >
                <input
                  type="radio"
                  name={`${id}-provider`}
                  value={p.provider}
                  checked={selected}
                  disabled={!p.configured || busy}
                  onChange={() => setProvider(p.provider)}
                  className="mt-1 accent-[var(--color-petrol)]"
                />
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-ink">
                    {t(`crmCalendarSync.providers.${p.provider}`)}
                  </span>
                  <span className="mt-1 block">
                    {p.configured ? (
                      <StatusPill key="ready" tone="success">
                        {t("crmCalendarSync.providers.configured")}
                      </StatusPill>
                    ) : (
                      <StatusPill key="missing" tone="neutral">
                        {t("crmCalendarSync.providers.notConfigured")}
                      </StatusPill>
                    )}
                  </span>
                  {!p.configured ? (
                    <span key="why" className="mt-1.5 block text-xs text-ink-3">
                      {t("crmCalendarSync.providers.notConfiguredText")}
                    </span>
                  ) : null}
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>
      {sites.length > 1 ? (
        <Field key="site" label={t("crmCalendarSync.connect.site")} htmlFor={`${id}-site`}>
          <select
            id={`${id}-site`}
            value={siteId}
            onChange={(e) => setSiteId(e.target.value)}
            className={FIELD}
            disabled={busy}
          >
            {sites.map((s) => (
              <option key={s.id} value={s.id}>
                {SITE_SHORT[s.key]}
              </option>
            ))}
          </select>
        </Field>
      ) : null}
      <p className="text-xs text-ink-3">
        {hasOwn ? t("crmCalendarSync.connect.oneOnly") : t("crmCalendarSync.connect.hint")}
      </p>
      {error ? (
        <FormMessage key="error" kind="error">
          <span>{error}</span>
        </FormMessage>
      ) : null}
      <button
        type="submit"
        disabled={busy || !provider || !siteId || hasOwn}
        className={buttonStyles.primary}
      >
        {busy ? <Spinner size={14} /> : null}
        <span>
          {busy ? t("crmCalendarSync.connect.busy") : t("crmCalendarSync.connect.submit")}
        </span>
      </button>
    </form>
  );
}

/** The owner's choice of target calendar and invitations (calendars read when asked). */
function ConnectionSettings({
  connection,
  invitesAllowed,
  onSaved,
}: {
  connection: CrmCalendarConnection;
  invitesAllowed: boolean;
  onSaved: (message: string) => void;
}) {
  const t = useT();
  const id = useId();
  const [calendars, setCalendars] = useState<CrmCalendarChoice[] | null>(null);
  const [calendarId, setCalendarId] = useState(connection.calendarId ?? "");
  const [invite, setInvite] = useState(connection.inviteAttendees);
  const [busy, setBusy] = useState<"load" | "save" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    setBusy("load");
    setError(null);
    const res = await listCalendars(connection.id);
    setBusy(null);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    setCalendars(res.data.calendars);
    if (!calendarId) {
      setCalendarId(res.data.calendars.find((c) => c.primary && c.canWrite)?.id ?? "");
    }
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!calendarId) return;
    setBusy("save");
    setError(null);
    const res = await saveCalendarSettings(connection.id, {
      calendarId,
      inviteAttendees: invitesAllowed && invite,
      version: connection.version,
    });
    setBusy(null);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    onSaved(
      res.data.queued > 0
        ? t("crmCalendarSync.settings.saved", { n: res.data.queued })
        : t("crmCalendarSync.settings.savedNone"),
    );
  }

  if (calendars === null) {
    return (
      <div className="mt-3 space-y-2">
        {error ? (
          <FormMessage key="error" kind="error">
            <span>{error}</span>
          </FormMessage>
        ) : null}
        <button
          type="button"
          onClick={() => void load()}
          disabled={busy !== null}
          className={buttonStyles.secondary}
        >
          {busy === "load" ? <Spinner size={14} /> : null}
          <span>
            {busy === "load"
              ? t("crmCalendarSync.settings.loading")
              : connection.calendarId
                ? t("crmCalendarSync.settings.choose")
                : t("crmCalendarSync.settings.load")}
          </span>
        </button>
      </div>
    );
  }
  return (
    <form onSubmit={save} className="mt-3 space-y-3" noValidate>
      <Field label={t("crmCalendarSync.settings.calendar")} htmlFor={`${id}-cal`}>
        <select
          id={`${id}-cal`}
          value={calendarId}
          onChange={(e) => setCalendarId(e.target.value)}
          className={FIELD}
          disabled={busy !== null}
        >
          <option value="" disabled>
            {t("crmCalendarSync.settings.choose")}
          </option>
          {calendars.map((c) => (
            <option key={c.id} value={c.id} disabled={!c.canWrite}>
              {c.name}
              {c.primary ? ` (${t("crmCalendarSync.settings.primary")})` : ""}
              {!c.canWrite ? ` (${t("crmCalendarSync.settings.readOnly")})` : ""}
            </option>
          ))}
        </select>
      </Field>
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          checked={invitesAllowed && invite}
          disabled={!invitesAllowed || busy !== null}
          onChange={(e) => setInvite(e.target.checked)}
          className="mt-0.5 accent-[var(--color-petrol)]"
        />
        <span>
          <span className="block font-medium text-ink">{t("crmCalendarSync.settings.invite")}</span>
          <span className="mt-0.5 block text-xs text-ink-3">
            {invitesAllowed
              ? t("crmCalendarSync.settings.inviteHint")
              : t("crmCalendarSync.settings.inviteDisabled")}
          </span>
        </span>
      </label>
      {error ? (
        <FormMessage key="error" kind="error">
          <span>{error}</span>
        </FormMessage>
      ) : null}
      <button
        type="submit"
        disabled={!calendarId || busy !== null}
        className={buttonStyles.primary}
      >
        {busy === "save" ? <Spinner size={14} /> : null}
        <span>
          {busy === "save"
            ? t("crmCalendarSync.settings.saving")
            : t("crmCalendarSync.settings.save")}
        </span>
      </button>
    </form>
  );
}

export function ConnectionList({
  connections,
  invitesAllowed,
}: {
  connections: readonly CrmCalendarConnection[];
  invitesAllowed: boolean;
}) {
  const t = useT();
  const locale = useAdminLocale();
  const router = useRouter();
  const DATE = dateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: ADMIN_TIME_ZONE,
  });
  const [confirm, setConfirm] = useState<CrmCalendarConnection | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [reconnecting, setReconnecting] = useState<string | null>(null);
  const when = (v: string | null) =>
    v ? DATE.format(new Date(v)) : t("crmCalendarSync.common.never");

  async function disconnect() {
    if (!confirm) return;
    setPending(true);
    setError(null);
    const res = await disconnectCalendar(confirm.id);
    setPending(false);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    setConfirm(null);
    setDone(t("crmCalendarSync.connections.disconnected"));
    router.refresh();
  }

  async function reconnect(c: CrmCalendarConnection) {
    setReconnecting(c.id);
    setError(null);
    const res = await startCalendarConnect(c.siteId, c.provider);
    if (!res.ok) {
      setReconnecting(null);
      setError(res.message);
      return;
    }
    window.location.assign(res.data.authorizeUrl);
  }

  if (connections.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-line-strong p-4">
        <p className="text-sm font-medium text-ink">{t("crmCalendarSync.connections.empty")}</p>
        <p className="mt-1 text-sm text-ink-3">{t("crmCalendarSync.connections.emptyText")}</p>
      </div>
    );
  }
  return (
    <div className="space-y-3">
      {done ? (
        <FormMessage key="done" kind="success">
          <span>{done}</span>
        </FormMessage>
      ) : null}
      {error && !confirm ? (
        <FormMessage key="error" kind="error">
          <span>{error}</span>
        </FormMessage>
      ) : null}
      <ul className="space-y-3">
        {connections.map((c) => (
          <li key={c.id} className="rounded-xl border border-line bg-surface p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="break-all text-sm font-semibold text-ink">{c.address}</p>
                <p className="mt-0.5 text-xs text-ink-3">
                  {t(`crmCalendarSync.providers.${c.provider}`)} · {SITE_SHORT[c.siteKey]}
                  {c.mine ? (
                    <span key="mine"> · {t("crmCalendarSync.connections.mine")}</span>
                  ) : (
                    <span key="owner">
                      {" · "}
                      {t("crmCalendarSync.connections.owner")}: {c.owner.displayName}
                    </span>
                  )}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <StatusPill tone={CONNECTION_TONE[c.status]}>
                  {t(`crmCalendarSync.status.${c.status}`)}
                </StatusPill>
                {c.mine && c.status === "REAUTH_REQUIRED" ? (
                  <button
                    key="reconnect"
                    type="button"
                    onClick={() => void reconnect(c)}
                    disabled={reconnecting !== null}
                    className={buttonStyles.secondary}
                  >
                    {reconnecting === c.id ? <Spinner size={14} /> : null}
                    <span>{t("crmCalendarSync.connections.reconnect")}</span>
                  </button>
                ) : null}
                {c.canDisconnect ? (
                  <button
                    key="disconnect"
                    type="button"
                    onClick={() => {
                      setError(null);
                      setDone(null);
                      setConfirm(c);
                    }}
                    className={buttonStyles.ghost}
                  >
                    {t("crmCalendarSync.connections.disconnect")}
                  </button>
                ) : null}
              </div>
            </div>
            <dl className="mt-3 grid grid-cols-1 gap-x-6 gap-y-1.5 text-xs sm:grid-cols-2">
              <div className="flex gap-2 sm:col-span-2">
                <dt className="text-ink-3">{t("crmCalendarSync.connections.target")}:</dt>
                <dd className="min-w-0 break-words text-ink">
                  {c.calendarName ?? (
                    <span className="text-ink-3">{t("crmCalendarSync.connections.noTarget")}</span>
                  )}
                </dd>
              </div>
              <div className="flex gap-2">
                <dt className="text-ink-3">{t("crmCalendarSync.connections.lastSuccess")}:</dt>
                <dd className="text-ink">{when(c.lastSuccessAt)}</dd>
              </div>
              {c.calendarId ? (
                <div key="counts" className="flex gap-2">
                  <dd className="tabular-nums text-ink-2">
                    {t("crmCalendarSync.connections.counts", {
                      synced: c.links.synced,
                      pending: c.links.pending,
                      attention: c.links.attention,
                    })}
                  </dd>
                </div>
              ) : null}
              {c.lastErrorCode ? (
                <div key="error" className="flex gap-2 sm:col-span-2">
                  <dt className="text-ink-3">{t("crmCalendarSync.connections.error")}:</dt>
                  <dd className="text-danger">
                    {calendarErrorText(c.lastErrorCode, t)} ({when(c.lastErrorAt)})
                  </dd>
                </div>
              ) : null}
            </dl>
            {c.mine && c.status === "REAUTH_REQUIRED" ? (
              <p key="hint" className="mt-2 text-xs text-ink-3">
                {t("crmCalendarSync.connections.reconnectHint")}
              </p>
            ) : null}
            {c.mine && (c.status === "CONNECTED" || c.status === "ERROR") ? (
              <ConnectionSettings
                key={`settings-${c.version}`}
                connection={c}
                invitesAllowed={invitesAllowed}
                onSaved={(message) => {
                  setDone(message);
                  router.refresh();
                }}
              />
            ) : null}
          </li>
        ))}
      </ul>
      {confirm ? (
        <ConfirmDialog
          title={t("crmCalendarSync.connections.disconnect")}
          text={t("crmCalendarSync.connections.disconnectConfirm")}
          confirmLabel={
            pending
              ? t("crmCalendarSync.connections.disconnecting")
              : t("crmCalendarSync.connections.disconnect")
          }
          cancelLabel={t("crmCalendarSync.common.cancel")}
          danger
          pending={pending}
          error={error}
          onConfirm={() => void disconnect()}
          onCancel={() => setConfirm(null)}
        />
      ) : null}
    </div>
  );
}
