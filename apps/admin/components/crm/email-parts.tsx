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
  CrmEmailLink,
  CrmEmailMessageSummary,
  CrmEmailReviewResponse,
  CrmEmailThreadsResponse,
} from "@dream/contracts";
import type { Translate } from "../../lib/i18n/types";
import { frameDocument } from "../../lib/crm-email-frame";
import { cx, StatusPill } from "../ui";

export function messageHref(id: string): string {
  return `/crm/email/messages/${encodeURIComponent(id)}`;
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
            href={messageHref(m.id)}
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
