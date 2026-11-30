/**
 * CRM-6 (ADR-032 D15): server-rendered pieces of synchronised e-mail — a message row, the
 * conversations of a company or person (the profile's E-mails tab), the review list, and the
 * message body. The HTML body is shown only inside an `<iframe sandbox>` without any allowance
 * (no scripts, no same origin, no popups, no navigation) and with its own Content-Security-Policy
 * (`default-src 'none'`): nothing in a message runs or loads, so no tracking pixel ever reaches its
 * sender. The API has already removed scripts, active content and remote addresses.
 */
import Link from "next/link";
import type {
  CrmEmailFolderResponse,
  CrmEmailLink,
  CrmEmailMessageSummary,
  CrmEmailOverviewResponse,
  CrmEmailReviewResponse,
  CrmEmailThreadsResponse,
} from "@dream/contracts";
import type { Translate } from "../../lib/i18n/types";
import { frameDocument } from "../../lib/crm-email-frame";
import { Icon } from "../icons";
import { buttonStyles, cx, StatusPill } from "../ui";

/** The full-page view of an e-mail; DP-402: as the copy in `mailboxId` when given. */
export function messageHref(id: string, mailboxId?: string | null): string {
  const base = `/crm/email/messages/${encodeURIComponent(id)}`;
  return mailboxId ? `${base}?${new URLSearchParams({ mailboxId }).toString()}` : base;
}

function Direction({ m, t }: { m: CrmEmailMessageSummary; t: Translate }) {
  return (
    <StatusPill tone={m.direction === "INBOUND" ? "petrol" : "neutral"}>
      {m.direction === "INBOUND" ? t("crmEmail.message.inbound") : t("crmEmail.message.outbound")}
    </StatusPill>
  );
}

export function MessageRow({
  m,
  t,
  date,
  current = false,
}: {
  m: CrmEmailMessageSummary;
  t: Translate;
  date: Intl.DateTimeFormat;
  current?: boolean;
}) {
  return (
    <li
      className={cx("rounded-lg px-3 py-2", current ? "bg-petrol-soft/50" : "hover:bg-surface-2")}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Direction m={m} t={t} />
        <time dateTime={m.sentAt} className="text-xs text-ink-3">
          {date.format(new Date(m.sentAt))}
        </time>
        {m.attachmentCount > 0 ? (
          <span key="att" className="text-xs text-ink-3">
            · {t("crmEmail.timeline.attachments", { count: m.attachmentCount })}
          </span>
        ) : null}
        {m.possibleDuplicateOf ? (
          <StatusPill key="dup" tone="amber">
            {t("crmEmail.timeline.possibleDuplicate")}
          </StatusPill>
        ) : null}
      </div>
      <p className="mt-1 break-words text-sm font-medium text-ink">
        {current ? (
          <span key="current">{m.subject || t("crmEmail.message.noSubject")}</span>
        ) : (
          <Link
            key="link"
            href={messageHref(m.id, m.mailboxId)}
            className="text-petrol-strong underline-offset-2 hover:underline"
          >
            {m.subject || t("crmEmail.message.noSubject")}
          </Link>
        )}
      </p>
      <p className="mt-0.5 break-words text-xs text-ink-2">
        {m.from.name ? `${m.from.name} <${m.from.address}>` : m.from.address}
      </p>
      {m.snippet ? <p className="mt-1 break-words text-xs text-ink-3">{m.snippet}</p> : null}
    </li>
  );
}

export function EmailThreads({
  data,
  t,
  date,
}: {
  data: CrmEmailThreadsResponse;
  t: Translate;
  date: Intl.DateTimeFormat;
}) {
  if (data.threads.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-line-strong p-4">
        <p className="text-sm font-medium text-ink">{t("crmEmail.profile.empty")}</p>
        <p className="mt-1 text-sm text-ink-3">{t("crmEmail.profile.emptyText")}</p>
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <ul className="space-y-4">
        {data.threads.map((th) => (
          <li key={th.threadKey} className="rounded-xl border border-line">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2.5">
              <p className="min-w-0 break-words text-sm font-semibold text-ink">
                {th.subject || t("crmEmail.message.noSubject")}
              </p>
              <span className="text-xs text-ink-3">
                {t("crmEmail.profile.messages", { count: th.count })} ·{" "}
                <time dateTime={th.lastAt}>{date.format(new Date(th.lastAt))}</time>
              </span>
            </div>
            <ol className="space-y-1 p-2">
              {th.messages.map((m) => (
                <MessageRow key={m.id} m={m} t={t} date={date} />
              ))}
            </ol>
          </li>
        ))}
      </ul>
      {data.truncated ? (
        <p className="text-xs text-ink-3">{t("crmEmail.profile.truncated")}</p>
      ) : null}
    </div>
  );
}

export function linkLabel(l: CrmEmailLink, t: Translate): string {
  if (l.person) return l.person.displayName ?? t("crm.timeline.unnamedPerson");
  return l.company?.name ?? "—";
}

export function ReviewList({
  data,
  t,
  date,
  olderHref,
}: {
  data: CrmEmailReviewResponse;
  t: Translate;
  date: Intl.DateTimeFormat;
  olderHref: string | null;
}) {
  if (data.items.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-line-strong p-4">
        <p className="text-sm font-medium text-ink">{t("crmEmail.review.empty")}</p>
        <p className="mt-1 text-sm text-ink-3">{t("crmEmail.review.emptyText")}</p>
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <ul className="space-y-2">
        {data.items.map(({ message, suggestions }) => (
          <li key={message.id} className="rounded-xl border border-line p-1">
            <ol>
              <MessageRow m={message} t={t} date={date} />
            </ol>
            <p className="px-3 pb-2 text-xs text-ink-3">
              {t("crmEmail.review.suggestions")}:{" "}
              {suggestions.length ? (
                <span key="list" className="text-ink-2">
                  {suggestions.map((s) => linkLabel(s, t)).join(", ")}
                </span>
              ) : (
                <span key="none">{t("crmEmail.review.noSuggestion")}</span>
              )}
            </p>
          </li>
        ))}
      </ul>
      {olderHref ? (
        <Link
          href={olderHref}
          className="text-sm text-petrol-strong underline-offset-2 hover:underline"
        >
          {t("crmEmail.review.more")}
        </Link>
      ) : null}
    </div>
  );
}

export function MessageBody({
  html,
  text,
  t,
}: {
  html: string | null;
  text: string;
  t: Translate;
}) {
  if (html) {
    return (
      <div className="space-y-3">
        <iframe
          title={t("crmEmail.message.htmlFrame")}
          sandbox=""
          referrerPolicy="no-referrer"
          srcDoc={frameDocument(html)}
          className="h-[min(70vh,40rem)] w-full rounded-lg border border-line bg-white"
        />
        <details className="group">
          <summary className="cursor-pointer select-none text-xs font-medium text-petrol-strong underline-offset-2 hover:underline">
            {t("crmEmail.message.plainText")}
          </summary>
          <p className="mt-2 whitespace-pre-line break-words rounded-lg bg-surface-2 px-3 py-2 text-sm text-ink">
            {text}
          </p>
        </details>
      </div>
    );
  }
  return (
    <p className="whitespace-pre-line break-words rounded-lg bg-surface-2 px-3 py-2 text-sm text-ink">
      {text}
    </p>
  );
}

/**
 * CRM R4 (item 7C): a redirect URI on a *.localhost host (e.g. admin.localhost) — Google refuses
 * those — with the same address on the plain localhost origin (same scheme, port and path), the
 * one DP_EMAIL_REDIRECT_BASE_URL should name there. Null for any other address.
 */
export function localhostRedirect(uri: string): { host: string; suggested: string } | null {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return null;
  }
  if (!url.hostname.endsWith(".localhost")) return null;
  const host = url.hostname;
  url.hostname = "localhost";
  return { host, suggested: url.toString() };
}

/**
 * CRM R3: the deployment's set-up next to the module switch — ready or not, each problem by
 * variable name (never a value), the providers' missing variables, the redirect URI to register.
 * EMAIL-SETUP E1: only for the system owner (with a link to System administration → E-mail
 * integrations); staff read that a platform administrator sets it up.
 */
export function SetupPanel({ overview, t }: { overview: CrmEmailOverviewResponse; t: Translate }) {
  const { setup } = overview;
  // EMAIL-SETUP E1: staff are told in plain words that a platform administrator sets this up;
  // the variable names, the redirect URI and the link to the settings are the system owner's.
  if (!setup.canManageSetup) {
    return (
      <div className="space-y-2 text-sm">
        <p className={setup.ready ? "text-success" : "font-medium text-ink"}>
          {setup.ready ? t("crmEmail.setup.ready") : t("crmEmail.setup.staffNotReady")}
        </p>
        {!setup.ready ? (
          <p key="who" className="text-ink-3">
            {t("crmEmail.setup.staffNotReadyText")}
          </p>
        ) : null}
        {setup.sendRestricted ? (
          <p key="restricted" className="text-xs text-ink-3">
            {t("crmEmail.setup.restrictedStaff")}
          </p>
        ) : null}
      </div>
    );
  }
  const redirectUri = setup.redirectUri ?? "";
  const local = localhostRedirect(redirectUri);
  return (
    <div className="space-y-3 text-sm">
      <p className={setup.ready ? "text-success" : "font-medium text-danger"}>
        {setup.ready ? t("crmEmail.setup.ready") : t("crmEmail.setup.notReady")}
      </p>
      <p className="text-ink-3">{t("crmEmail.setup.ownerManages")}</p>
      <p>
        <Link href="/owner/email-integrations" className={buttonStyles.secondary}>
          {t("crmEmail.setup.openSettings")}
        </Link>
      </p>
      {setup.problems.length ? (
        <div key="problems">
          <p className="font-medium text-ink">{t("crmEmail.setup.problems")}</p>
          <ul className="mt-1 list-disc space-y-1 pl-5 text-ink-2">
            {setup.problems.map((p) => (
              <li key={`${p.code}-${p.variable}`}>
                {t(`crmEmail.setup.problem.${p.code}`, { variable: p.variable })}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {overview.providers.some((p) => p.missing.length) ? (
        <ul key="missing" className="space-y-1 text-ink-2">
          {overview.providers
            .filter((p) => p.missing.length)
            .map((p) => (
              <li key={p.provider}>
                <span className="font-medium">{t(`crmEmail.providers.${p.provider}`)}</span>
                <span>{": "}</span>
                <code className="break-all text-xs">
                  {t("crmEmail.setup.missingVars", { variables: p.missing.join(", ") })}
                </code>
              </li>
            ))}
        </ul>
      ) : null}
      {local ? (
        <div key="localhost" className="space-y-3">
          <div>
            <p className="font-medium text-ink">{t("crmEmail.setup.redirectConfigured")}</p>
            <code className="mt-1 block break-all rounded-lg bg-surface-2 px-3 py-2 text-xs text-ink">
              {redirectUri}
            </code>
          </div>
          <p
            role="alert"
            className="rounded-lg border border-amber/40 bg-amber-soft px-3 py-2 text-sm text-ink"
          >
            {t("crmEmail.setup.localhostWarning", { host: local.host })}
          </p>
          <div>
            <p className="font-medium text-ink">{t("crmEmail.setup.localhostSuggested")}</p>
            <code className="mt-1 block break-all rounded-lg bg-surface-2 px-3 py-2 text-xs text-ink">
              {local.suggested}
            </code>
            <p className="mt-1 text-xs text-ink-3">{t("crmEmail.setup.localhostSuggestedHint")}</p>
          </div>
        </div>
      ) : redirectUri ? (
        <div key="redirect">
          <p className="font-medium text-ink">{t("crmEmail.setup.redirect")}</p>
          <code className="mt-1 block break-all rounded-lg bg-surface-2 px-3 py-2 text-xs text-ink">
            {redirectUri}
          </code>
          <p className="mt-1 text-xs text-ink-3">{t("crmEmail.setup.redirectHint")}</p>
        </div>
      ) : null}
      {setup.sendRestricted ? (
        <p key="restricted" className="text-xs text-ink-3">
          {t("crmEmail.setup.restricted")}
        </p>
      ) : null}
    </div>
  );
}

/** CRM R3: the inbox or sent list of the caller's mailboxes. */
export function FolderList({
  data,
  t,
  date,
  olderHref,
}: {
  data: CrmEmailFolderResponse;
  t: Translate;
  date: Intl.DateTimeFormat;
  olderHref: string | null;
}) {
  if (data.items.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-line-strong p-4">
        <p className="text-sm font-medium text-ink">{t("crmEmail.folders.empty")}</p>
        <p className="mt-1 text-sm text-ink-3">{t("crmEmail.folders.emptyText")}</p>
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <ul className="space-y-2">
        {data.items.map(({ message, linked, suggestions, sentFromCrm }) => (
          <li key={message.id} className="rounded-xl border border-line p-1">
            <ol>
              <MessageRow m={message} t={t} date={date} />
            </ol>
            <p className="flex flex-wrap items-center gap-2 px-3 pb-2">
              <StatusPill tone={linked ? "success" : "amber"}>
                {linked ? t("crmEmail.folders.linked") : t("crmEmail.folders.notLinked")}
              </StatusPill>
              {suggestions > 0 ? (
                <StatusPill key="sugg" tone="amber">
                  {t("crmEmail.folders.suggestions", { count: suggestions })}
                </StatusPill>
              ) : null}
              {sentFromCrm ? (
                <StatusPill key="crm" tone="petrol">
                  {t("crmEmail.folders.sentFromCrm")}
                </StatusPill>
              ) : null}
            </p>
          </li>
        ))}
      </ul>
      {olderHref ? (
        <Link
          href={olderHref}
          className="text-sm text-petrol-strong underline-offset-2 hover:underline"
        >
          {t("crmEmail.folders.older")}
        </Link>
      ) : null}
    </div>
  );
}

/**
 * CRM R3: "Send e-mail" on a company or person profile (the compose form, recipient filled in).
 * A real send through the owner's mailbox — logging an e-mail by hand stays in the quick add.
 */
export function SendEmailLink({ href, t }: { href: string; t: Translate }) {
  return (
    <Link href={href} className={buttonStyles.secondary}>
      <Icon name="mail" size={16} />
      <span>{t("crmEmail.profile.send")}</span>
    </Link>
  );
}
