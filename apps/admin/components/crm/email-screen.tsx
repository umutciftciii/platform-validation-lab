/**
 * DP-391 (ADR-032 D24): CRM → E-mail as a mail client. One server-rendered screen per mailbox
 * view, each with its own address (/crm/email/inbox, /sent, /review, /outbox), a selected message
 * (`?m=`), an account filter (`?account=`, Inbox and Sent) and paging (`?rc=`):
 *
 * - wide screens (xl): mailboxes | messages | the selected message;
 * - lg: mailboxes | messages, or the selected message in their place (with "back");
 * - narrow screens: the mailboxes as a row of links above the messages; a selected message
 *   replaces the list (with "back").
 *
 * Unread received e-mail is bold with a dot (and "Unread" for screen readers); each row shows the
 * sender (Sent: the recipients), subject, preview, date and its CRM state. Opening a received
 * e-mail marks it read (MarkRead). CRM-EMAIL-UX (ADR-032 D26): the screen sits under the E-mail
 * tabs (Inbox: inbox + To link; Sent: sent + Outbox); connecting accounts and synchronisation are
 * the Accounts tab (/crm/email/accounts), the platform set-up the owner's Settings tab.
 */
import Link from "next/link";
import { EmailTabs } from "./email-tabs";
import { notFound } from "next/navigation";
import {
  ADMIN_CRM_EMAIL_API,
  CRM_EMAIL_REVIEW_COUNT_MAX,
  CRM_EMAIL_UNREAD_COUNT_MAX,
  CrmEmailFolderResponseSchema,
  CrmEmailMessageResponseSchema,
  CrmEmailOutboxResponseSchema,
  CrmEmailOverviewResponseSchema,
  CrmEmailReviewResponseSchema,
  type CrmEmailFolderResponse,
  type CrmEmailMessageResponse,
  type CrmEmailMessageSummary,
  type CrmEmailOverviewResponse,
  type CrmEmailReviewResponse,
  type CrmMailbox,
} from "@dream/contracts";
import { ADMIN_TIME_ZONE, type AdminLocale } from "../../lib/i18n/config";
import { dateTimeFormat, formatNumber } from "../../lib/i18n/format";
import { getAdminLocale, getTranslator } from "../../lib/i18n/server";
import type { Translate } from "../../lib/i18n/types";
import { readPage, readPageSize } from "../../lib/list-paging";
import { serverRead } from "../../lib/server-api";
import { requireStaffSession } from "../../lib/server-session";
import { PageHeader, SITE_SHORT } from "../catalog/parts";
import { Icon, type IconKey } from "../icons";
import { ListPager } from "../list-pager";
import { buttonStyles, cx, EmptyState, ErrorState, StatusPill } from "../ui";
import { MarkRead, OpenMessageLink, ReadState, RefreshButton } from "./email-client-actions";
import { EmailLinks } from "./email-links";
import { OutboxList } from "./email-outbox";
import { linkLabel, MessageBody } from "./email-parts";

export const MAIL_FOLDERS = ["inbox", "sent", "review", "outbox"] as const;
export type MailFolder = (typeof MAIL_FOLDERS)[number];

const FOLDER_ICON: Record<MailFolder, IconKey> = {
  inbox: "inbox",
  sent: "publish",
  review: "folder",
  outbox: "history",
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CURSOR = /^[A-Za-z0-9_-]{1,300}$/;
const KB = 1024;
/**
 * The folder / account chips of the narrow screen: one row that scrolls sideways. DP-403:
 * `relative`, so the row is the containing block of the absolutely positioned screen-reader texts
 * inside it and clips them like the rest of its content.
 */
const ROW_LIST = "relative -mx-1 flex gap-1 overflow-x-auto px-1 pb-1";

export interface MailQuery {
  account: string | null;
  m: string | null;
  /** DP-393: the copy shown — the caller's mailbox it is in (null: the API chooses). */
  mb: string | null;
  rc: string | null;
}

/** The view's own query: unknown or malformed values are dropped (never sent to the API). */
export function mailQuery(raw: Record<string, string | string[] | undefined>): MailQuery {
  const one = (k: string) => (typeof raw[k] === "string" ? (raw[k] as string) : null);
  const account = one("account");
  const m = one("m");
  const mb = one("mb");
  const rc = one("rc");
  const message = m && UUID.test(m) ? m.toLowerCase() : null;
  return {
    account: account && UUID.test(account) ? account.toLowerCase() : null,
    m: message,
    mb: message && mb && UUID.test(mb) ? mb.toLowerCase() : null,
    rc: rc && CURSOR.test(rc) ? rc : null,
  };
}

/** A view's address (the account filter applies to Inbox and Sent only). */
export function mailHref(folder: MailFolder, q: Partial<MailQuery> = {}): string {
  const p = new URLSearchParams();
  if (q.account && (folder === "inbox" || folder === "sent")) p.set("account", q.account);
  if (q.rc) p.set("rc", q.rc);
  if (q.m) p.set("m", q.m);
  if (q.m && q.mb) p.set("mb", q.mb);
  const s = p.toString();
  return `/crm/email/${folder}${s ? `?${s}` : ""}`;
}

/** The caller's own accounts that list mail (not disconnected). */
export function ownAccounts(overview: CrmEmailOverviewResponse): CrmMailbox[] {
  return overview.mailboxes.filter((b) => b.mine && b.status !== "DISCONNECTED");
}

/** DP-393: the reply's address: the e-mail answered and the copy (mailbox) it is answered from. */
export function replyLink(messageId: string, mailboxId: string | null, all = false): string {
  const p = new URLSearchParams({ replyTo: messageId });
  if (mailboxId) p.set("mailboxId", mailboxId);
  if (all) p.set("all", "1");
  return `/crm/email/compose?${p.toString()}`;
}

/** DP-393: the most a folder counter counts (the API counts one more: "100+"). */
function folderMax(folder: MailFolder): number {
  if (folder === "inbox") return CRM_EMAIL_UNREAD_COUNT_MAX;
  if (folder === "review") return CRM_EMAIL_REVIEW_COUNT_MAX;
  return Number.POSITIVE_INFINITY;
}

function folderCount(folder: MailFolder, o: CrmEmailOverviewResponse): number {
  if (folder === "inbox") return o.unreadCount;
  if (folder === "review") return o.reviewCount;
  if (folder === "outbox") return o.failedSends;
  return 0;
}

interface Row {
  message: CrmEmailMessageSummary;
  unread: boolean;
  linked: boolean | null;
  suggestions: number;
  sentFromCrm: boolean;
  suggestionText: string | null;
}

function rowsOf(
  folder: MailFolder,
  data: CrmEmailFolderResponse | CrmEmailReviewResponse,
  t: Translate,
): Row[] {
  if (folder === "review") {
    return (data as CrmEmailReviewResponse).items.map((i) => ({
      message: i.message,
      unread: false,
      linked: null,
      suggestions: i.suggestions.length,
      sentFromCrm: false,
      suggestionText: i.suggestions.length
        ? t("crmEmail.client.suggestionsFor", {
            list: i.suggestions.map((s) => linkLabel(s, t)).join(", "),
          })
        : t("crmEmail.client.noSuggestion"),
    }));
  }
  return (data as CrmEmailFolderResponse).items.map((i) => ({
    message: i.message,
    unread: i.unread,
    linked: i.linked,
    suggestions: i.suggestions,
    sentFromCrm: i.sentFromCrm,
    suggestionText: null,
  }));
}

function shortDate(locale: AdminLocale) {
  const day = dateTimeFormat(locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone: ADMIN_TIME_ZONE,
  });
  const time = dateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: ADMIN_TIME_ZONE,
  });
  const thisYear = dateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    timeZone: ADMIN_TIME_ZONE,
  });
  const other = dateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: ADMIN_TIME_ZONE,
  });
  const year = dateTimeFormat(locale, { year: "numeric", timeZone: ADMIN_TIME_ZONE });
  return (iso: string, now = new Date()) => {
    const d = new Date(iso);
    if (day.format(d) === day.format(now)) return time.format(d);
    return year.format(d) === year.format(now) ? thisYear.format(d) : other.format(d);
  };
}

// --- pieces ---------------------------------------------------------------------------------------

function FolderNav({
  folder,
  query,
  overview,
  accounts,
  t,
  locale,
  variant,
}: {
  folder: MailFolder;
  query: MailQuery;
  overview: CrmEmailOverviewResponse;
  accounts: CrmMailbox[];
  t: Translate;
  locale: AdminLocale;
  variant: "column" | "row";
}) {
  const row = variant === "row";
  const filterable = folder === "inbox" || folder === "sent";
  return (
    <nav aria-label={t("crmEmail.client.folders")} className={row ? "space-y-2" : "space-y-5"}>
      {/* DP-403: `relative` makes the scrolling row the containing block of the screen-reader
          counts inside it (`sr-only` is absolutely positioned); without it they escaped the row's
          clipping and widened the page past a 390 px screen (521 px). */}
      <ul className={row ? ROW_LIST : "space-y-0.5"}>
        {MAIL_FOLDERS.map((f) => {
          const active = f === folder;
          const count = folderCount(f, overview);
          const capped = count > folderMax(f);
          const shown = capped
            ? t("crmEmail.client.countMax", { count: formatNumber(folderMax(f), locale) })
            : formatNumber(count, locale);
          return (
            <li key={f} className={row ? "shrink-0" : undefined}>
              <Link
                href={mailHref(f, { account: query.account })}
                aria-current={active ? "page" : undefined}
                className={cx(
                  "flex items-center gap-2.5 rounded-lg px-3 text-sm transition-colors",
                  row ? "h-9 whitespace-nowrap border" : "h-control",
                  active
                    ? "bg-petrol-soft font-semibold text-petrol-strong ring-1 ring-inset ring-petrol/30"
                    : "text-ink-2 hover:bg-surface-2 hover:text-ink",
                  row && !active ? "border-line" : row ? "border-transparent" : "",
                )}
              >
                <Icon name={FOLDER_ICON[f]} size={16} />
                <span className="min-w-0 flex-1 truncate">{t(`crmEmail.client.folder.${f}`)}</span>
                {count > 0 ? (
                  <span
                    key="count"
                    className={cx(
                      "rounded-full px-1.5 text-xs font-semibold tabular-nums",
                      f === "outbox" ? "bg-danger-soft text-danger" : "bg-petrol text-petrol-ink",
                    )}
                  >
                    <span aria-hidden="true">{shown}</span>
                    <span className="sr-only">
                      {f === "inbox"
                        ? capped
                          ? t("crmEmail.client.unreadMany", { count: shown })
                          : t("crmEmail.client.unreadCount", { count })
                        : shown}
                    </span>
                  </span>
                ) : null}
              </Link>
            </li>
          );
        })}
      </ul>
      {filterable && accounts.length > 1 ? (
        <div key="accounts" className={row ? "" : "space-y-1"}>
          <p
            className={cx(
              "px-3 text-xs font-semibold uppercase tracking-wide text-ink-3",
              row && "sr-only",
            )}
          >
            {t("crmEmail.client.accounts")}
          </p>
          <ul aria-label={t("crmEmail.client.accounts")} className={row ? ROW_LIST : "space-y-0.5"}>
            {[null, ...accounts].map((b) => {
              const active = (b?.id ?? null) === query.account;
              return (
                <li key={b?.id ?? "all"} className={row ? "shrink-0" : undefined}>
                  <Link
                    href={mailHref(folder, { account: b?.id ?? null })}
                    aria-current={active ? "page" : undefined}
                    title={b ? b.address : undefined}
                    className={cx(
                      "flex h-9 items-center gap-2 rounded-lg px-3 text-xs transition-colors",
                      row && "whitespace-nowrap border border-line",
                      active
                        ? "bg-surface-2 font-semibold text-ink ring-1 ring-inset ring-line-strong"
                        : "text-ink-2 hover:bg-surface-2 hover:text-ink",
                    )}
                  >
                    <span className="min-w-0 truncate">
                      {b ? b.address : t("crmEmail.client.allAccounts")}
                    </span>
                    {b ? (
                      <span key="p" className="sr-only">
                        {` (${t(`crmEmail.providers.${b.provider}`)})`}
                      </span>
                    ) : null}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </nav>
  );
}

function MessageList({
  folder,
  query,
  rows,
  older,
  t,
  when,
}: {
  folder: MailFolder;
  query: MailQuery;
  rows: Row[];
  older: string | null;
  t: Translate;
  when: (iso: string) => string;
}) {
  if (rows.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-line-strong bg-surface">
        <EmptyState icon={FOLDER_ICON[folder]} title={t(`crmEmail.client.empty.${folder}`)}>
          {t(`crmEmail.client.emptyText.${folder}`)}
        </EmptyState>
      </div>
    );
  }
  return (
    <div className="overflow-hidden rounded-2xl border border-line bg-surface shadow-panel">
      <ul aria-label={t("crmEmail.client.list")} className="divide-y divide-line">
        {rows.map((r) => {
          const m = r.message;
          const current = query.m === m.id;
          const who =
            m.direction === "OUTBOUND" || folder === "sent"
              ? t("crmEmail.client.toPrefix", { list: [...m.to, ...m.cc].join(", ") || "—" })
              : (m.from.name ?? m.from.address);
          return (
            <li key={m.id}>
              <OpenMessageLink
                messageId={m.id}
                mailboxId={m.mailboxId}
                href={mailHref(folder, { ...query, m: m.id, mb: m.mailboxId })}
                aria-current={current ? "true" : undefined}
                className={cx(
                  "relative block px-4 py-3 transition-colors focus-visible:z-10",
                  current ? "bg-petrol-soft/60" : "hover:bg-surface-2",
                )}
              >
                {current ? (
                  <span
                    key="bar"
                    aria-hidden="true"
                    className="absolute inset-y-0 left-0 w-1 bg-petrol"
                  />
                ) : null}
                <span className="flex items-baseline gap-2">
                  {r.unread ? (
                    <span
                      key="dot"
                      aria-hidden="true"
                      className="size-2 shrink-0 self-center rounded-full bg-petrol"
                    />
                  ) : null}
                  <span
                    className={cx(
                      "min-w-0 flex-1 truncate text-sm",
                      r.unread ? "font-semibold text-ink" : "text-ink-2",
                    )}
                  >
                    {who}
                  </span>
                  <time
                    dateTime={m.sentAt}
                    className={cx(
                      "shrink-0 text-xs tabular-nums",
                      r.unread ? "font-semibold text-petrol-strong" : "text-ink-3",
                    )}
                  >
                    {when(m.sentAt)}
                  </time>
                </span>
                <span
                  className={cx(
                    "mt-0.5 block truncate text-sm",
                    r.unread ? "font-semibold text-ink" : "text-ink",
                  )}
                >
                  {r.unread ? (
                    <span
                      key="unread"
                      className="sr-only"
                    >{`${t("crmEmail.client.unread")}: `}</span>
                  ) : null}
                  <span>{m.subject || t("crmEmail.message.noSubject")}</span>
                </span>
                {m.snippet ? (
                  <span key="snippet" className="mt-0.5 line-clamp-2 block text-xs text-ink-3">
                    {m.snippet}
                  </span>
                ) : null}
                <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  {r.linked !== null ? (
                    <StatusPill key="link" tone={r.linked ? "success" : "neutral"}>
                      {r.linked ? t("crmEmail.folders.linked") : t("crmEmail.folders.notLinked")}
                    </StatusPill>
                  ) : null}
                  {r.suggestions > 0 && folder !== "review" ? (
                    <StatusPill key="sugg" tone="amber">
                      {t("crmEmail.folders.suggestions", { count: r.suggestions })}
                    </StatusPill>
                  ) : null}
                  {r.sentFromCrm ? (
                    <StatusPill key="crm" tone="petrol">
                      {t("crmEmail.folders.sentFromCrm")}
                    </StatusPill>
                  ) : null}
                  {m.attachmentCount > 0 ? (
                    <span key="att" className="text-xs text-ink-3">
                      {t("crmEmail.timeline.attachments", { count: m.attachmentCount })}
                    </span>
                  ) : null}
                  {r.suggestionText ? (
                    <span key="st" className="text-xs text-ink-3">
                      {r.suggestionText}
                    </span>
                  ) : null}
                </span>
              </OpenMessageLink>
            </li>
          );
        })}
      </ul>
      {older ? (
        <div key="older" className="border-t border-line px-4 py-3">
          <Link
            href={older}
            className="text-sm text-petrol-strong underline-offset-2 hover:underline"
          >
            {t("crmEmail.client.older")}
          </Link>
        </div>
      ) : null}
    </div>
  );
}

function MessagePane({
  folder,
  query,
  data,
  status,
  t,
  date,
  locale,
}: {
  folder: MailFolder;
  query: MailQuery;
  data: CrmEmailMessageResponse | null;
  status: number;
  t: Translate;
  date: Intl.DateTimeFormat;
  locale: AdminLocale;
}) {
  const back = (
    <Link
      href={mailHref(folder, { account: query.account, rc: query.rc })}
      className="inline-flex items-center gap-1 text-sm font-medium text-ink-3 hover:text-petrol-strong xl:hidden"
    >
      <Icon name="back" size={16} />
      {t("crmEmail.client.back", { folder: t(`crmEmail.client.folder.${folder}`) })}
    </Link>
  );
  if (!data) {
    return (
      <div className="space-y-3">
        {back}
        <div className="rounded-2xl border border-dashed border-line-strong bg-surface">
          {status === 404 || status === 403 ? (
            <EmptyState icon="mail" title={t("crmEmail.message.notFound")}>
              {t("crmEmail.message.notFoundText")}
            </EmptyState>
          ) : (
            <ErrorState title={t("crmEmail.page.loadFailed")}>
              {t("crm.common.tryAgainLater")}
            </ErrorState>
          )}
        </div>
      </div>
    );
  }
  const { message: m, links, thread, canLink, inMyMailboxes, siteId, copy, copies } = data;
  const size = (n: number) =>
    n >= KB * KB
      ? `${formatNumber(Math.round((n / KB / KB) * 10) / 10, locale)} MB`
      : `${formatNumber(Math.max(1, Math.round(n / KB)), locale)} KB`;
  const linked = links.some((l) => l.confirmed);
  const canReply = inMyMailboxes.length > 0;
  // DP-393: the reply answers this copy (received here: its sender; sent from here: its recipients).
  const replyHref = (all: boolean) => replyLink(m.id, copy?.mailboxId ?? null, all);
  const others = copies.filter((c) => c.mailboxId !== copy?.mailboxId);
  return (
    <article aria-labelledby="mail-subject" className="space-y-4">
      {back}
      {copy && copy.direction === "INBOUND" ? (
        <MarkRead messageId={m.id} mailboxId={copy.mailboxId} unread={copy.read === false} />
      ) : null}
      <div className="space-y-4 rounded-2xl border border-line bg-surface p-4 shadow-panel sm:p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <h2 id="mail-subject" className="min-w-0 break-words text-lg font-semibold text-ink">
            {m.subject || t("crmEmail.message.noSubject")}
          </h2>
          <div className="flex shrink-0 flex-wrap gap-2">
            {canReply ? (
              <Link key="reply" href={replyHref(false)} className={buttonStyles.primary}>
                {t("crmEmail.message.reply")}
              </Link>
            ) : null}
            {canReply && m.to.length + m.cc.length > 1 ? (
              <Link key="all" href={replyHref(true)} className={buttonStyles.secondary}>
                {t("crmEmail.message.replyAll")}
              </Link>
            ) : null}
            <Link
              href={`/crm/email/messages/${encodeURIComponent(m.id)}`}
              className={buttonStyles.ghost}
            >
              {t("crmEmail.client.openFull")}
            </Link>
          </div>
        </div>
        <dl className="grid grid-cols-1 gap-1 text-sm sm:grid-cols-[5.5rem_minmax(0,1fr)]">
          <dt className="text-ink-3">{t("crmEmail.message.from")}</dt>
          <dd className="break-all text-ink">
            {m.from.name ? `${m.from.name} <${m.from.address}>` : m.from.address}
          </dd>
          <dt className="text-ink-3">{t("crmEmail.message.to")}</dt>
          <dd className="break-all text-ink">{m.to.join(", ") || "—"}</dd>
          {m.cc.length ? (
            <>
              <dt key="cc-l" className="text-ink-3">
                {t("crmEmail.message.cc")}
              </dt>
              <dd key="cc-v" className="break-all text-ink">
                {m.cc.join(", ")}
              </dd>
            </>
          ) : null}
          <dt className="text-ink-3">{t("crmEmail.message.date")}</dt>
          <dd className="text-ink">
            <time dateTime={m.sentAt}>{date.format(new Date(m.sentAt))}</time>
          </dd>
        </dl>
        <p className="flex flex-wrap items-center gap-2">
          <StatusPill tone="neutral">{SITE_SHORT[m.siteKey]}</StatusPill>
          <StatusPill tone={linked ? "success" : "neutral"}>
            {linked ? t("crmEmail.folders.linked") : t("crmEmail.folders.notLinked")}
          </StatusPill>
          {m.possibleDuplicateOf ? (
            <StatusPill key="dup" tone="amber">
              {t("crmEmail.timeline.possibleDuplicate")}
            </StatusPill>
          ) : null}
          {copy ? (
            <span key="copy" className="text-xs text-ink-3">
              {copy.direction === "INBOUND"
                ? t("crmEmail.message.copyReceived", { address: copy.address })
                : t("crmEmail.message.copySent", { address: copy.address })}
            </span>
          ) : null}
        </p>
        {copy ? <ReadState key="read" messageId={m.id} copy={copy} /> : null}
        {others.length ? (
          <div key="others" className="text-xs text-ink-3">
            <span>{t("crmEmail.message.otherCopies")} </span>
            {others.map((c, i) => (
              <span key={c.mailboxId}>
                {i > 0 ? <span key="sep">, </span> : null}
                <Link
                  href={mailHref(folder, { ...query, m: m.id, mb: c.mailboxId })}
                  className="font-medium text-petrol-strong underline underline-offset-2"
                >
                  {c.direction === "INBOUND"
                    ? t("crmEmail.message.copyReceived", { address: c.address })
                    : t("crmEmail.message.copySent", { address: c.address })}
                </Link>
              </span>
            ))}
          </div>
        ) : null}
        <MessageBody html={m.bodyHtml} text={m.bodyText} t={t} />
        {m.attachments.length ? (
          <section key="att" aria-label={t("crmEmail.message.attachments")} className="space-y-1">
            <h3 className="text-sm font-semibold text-ink">{t("crmEmail.message.attachments")}</h3>
            <ul className="divide-y divide-line text-sm">
              {m.attachments.map((a, i) => (
                <li key={`${a.name}-${i}`} className="flex flex-wrap justify-between gap-2 py-1.5">
                  <span className="min-w-0 break-all text-ink">{a.name}</span>
                  <span className="text-xs text-ink-3">
                    {a.contentType} · {size(a.size)}
                  </span>
                </li>
              ))}
            </ul>
            <p className="text-xs text-ink-3">{t("crmEmail.message.attachmentsNote")}</p>
          </section>
        ) : null}
      </div>
      <section
        aria-labelledby="mail-links"
        className="space-y-3 rounded-2xl border border-line bg-surface p-4 shadow-panel sm:p-5"
      >
        <h3 id="mail-links" className="text-sm font-semibold text-ink">
          {t("crmEmail.links.title")}
        </h3>
        <EmailLinks
          messageId={m.id}
          siteId={siteId}
          links={links}
          canLink={canLink}
          newPerson={
            m.direction === "INBOUND"
              ? { address: m.from.address, name: m.from.name }
              : m.to[0] && !inMyMailboxes.some((b) => b.address === m.to[0])
                ? { address: m.to[0], name: null }
                : null
          }
        />
      </section>
      {thread.length ? (
        <section
          key="thread"
          aria-labelledby="mail-thread"
          className="space-y-2 rounded-2xl border border-line bg-surface p-4 shadow-panel sm:p-5"
        >
          <h3 id="mail-thread" className="text-sm font-semibold text-ink">
            {t("crmEmail.message.thread")}
          </h3>
          <ol className="space-y-1">
            {thread.map((x) => (
              <li key={x.id}>
                <Link
                  href={mailHref(folder, {
                    account: query.account,
                    rc: query.rc,
                    m: x.id,
                    mb: x.mailboxId,
                  })}
                  className="block rounded-lg px-3 py-2 hover:bg-surface-2"
                >
                  <span className="flex items-baseline justify-between gap-2 text-xs text-ink-3">
                    <span className="min-w-0 truncate">
                      {x.direction === "OUTBOUND"
                        ? t("crmEmail.client.toPrefix", { list: x.to.join(", ") || "—" })
                        : (x.from.name ?? x.from.address)}
                    </span>
                    <time dateTime={x.sentAt} className="shrink-0">
                      {date.format(new Date(x.sentAt))}
                    </time>
                  </span>
                  <span className="block truncate text-sm text-ink">
                    {x.subject || t("crmEmail.message.noSubject")}
                  </span>
                </Link>
              </li>
            ))}
          </ol>
        </section>
      ) : null}
    </article>
  );
}

// --- the screen -----------------------------------------------------------------------------------

export async function MailScreen({
  folder,
  searchParams,
}: {
  folder: MailFolder;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireStaffSession();
  if (session.features?.emailTracking !== true) notFound();
  const t = await getTranslator();
  const locale = await getAdminLocale();
  const DATE = dateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: ADMIN_TIME_ZONE,
  });
  const when = shortDate(locale);
  const raw = await searchParams;
  const query = mailQuery(raw);
  // UX-SCALE-3 (DP-506): the outbox is paged on the server (25 / 50 / 100).
  const outboxPage = { page: readPage(raw), pageSize: readPageSize(raw) };
  const outboxHref = (page: number, pageSize: number) => {
    const p = new URLSearchParams();
    if (page > 1) p.set("page", String(page));
    if (pageSize !== 25) p.set("pageSize", String(pageSize));
    const s = p.toString();
    return `/crm/email/outbox${s ? `?${s}` : ""}`;
  };
  const res = await serverRead(ADMIN_CRM_EMAIL_API, CrmEmailOverviewResponseSchema);
  if (!res.ok && res.status === 404) notFound();
  const header = (overview: CrmEmailOverviewResponse | null) => (
    <PageHeader
      icon="mail"
      title={t("crmEmail.client.title")}
      description={
        overview?.setup.sendMode === "TEST" ? (
          <span className="flex flex-wrap items-center gap-2">
            <StatusPill tone="amber">{t("crmEmail.client.testMode")}</StatusPill>
            <span className="text-xs text-ink-3">{t("crmEmail.client.testModeText")}</span>
          </span>
        ) : undefined
      }
      actions={
        <span key="actions" className="flex flex-wrap gap-2">
          {overview && ownAccounts(overview).length ? (
            <Link key="new" href="/crm/email/compose" className={buttonStyles.primary}>
              <Icon name="plus" size={16} />
              <span>{t("crmEmail.client.newEmail")}</span>
            </Link>
          ) : null}
          <RefreshButton />
        </span>
      }
    />
  );
  const tabs = (
    <EmailTabs
      current={folder === "sent" || folder === "outbox" ? "sent" : "inbox"}
      t={t}
      isOwner={session.isSystemOwner === true}
      moduleOn
    />
  );
  if (!res.ok) {
    return (
      <div className="space-y-6">
        {header(null)}
        {tabs}
        <div className="rounded-2xl border border-dashed border-line-strong bg-surface">
          <ErrorState title={t("crmEmail.page.loadFailed")}>
            {t("crm.common.tryAgainLater")}
          </ErrorState>
        </div>
      </div>
    );
  }
  const overview = res.data;
  const accounts = ownAccounts(overview);
  const q: MailQuery = {
    ...query,
    account: query.account && accounts.some((b) => b.id === query.account) ? query.account : null,
  };
  if (accounts.length === 0 && !overview.mailboxes.some((b) => b.mine)) {
    return (
      <div className="space-y-6">
        {header(overview)}
        {tabs}
        <div className="rounded-2xl border border-dashed border-line-strong bg-surface">
          <EmptyState
            icon="mail"
            title={t("crmEmail.client.noAccount")}
            action={{ href: "/crm/email/accounts", label: t("crmEmail.client.toSettings") }}
          >
            {t("crmEmail.client.noAccountText")}
          </EmptyState>
        </div>
      </div>
    );
  }
  const params = new URLSearchParams();
  if (q.rc) params.set("cursor", q.rc);
  if (q.account && (folder === "inbox" || folder === "sent")) params.set("mailboxId", q.account);
  const qs = params.size ? `?${params.toString()}` : "";
  const [list, outbox, detail] = await Promise.all([
    folder === "inbox" || folder === "sent"
      ? serverRead(`${ADMIN_CRM_EMAIL_API}/folders/${folder}${qs}`, CrmEmailFolderResponseSchema)
      : folder === "review"
        ? serverRead(`${ADMIN_CRM_EMAIL_API}/review${qs}`, CrmEmailReviewResponseSchema)
        : Promise.resolve(null),
    folder === "outbox"
      ? serverRead(
          `${ADMIN_CRM_EMAIL_API}/outbox?page=${outboxPage.page}&pageSize=${outboxPage.pageSize}`,
          CrmEmailOutboxResponseSchema,
        )
      : Promise.resolve(null),
    q.m && folder !== "outbox"
      ? serverRead(
          `${ADMIN_CRM_EMAIL_API}/messages/${encodeURIComponent(q.m)}` +
            (q.mb ? `?mailboxId=${encodeURIComponent(q.mb)}` : ""),
          CrmEmailMessageResponseSchema,
        )
      : Promise.resolve(null),
  ]);
  const rows = list?.ok ? rowsOf(folder, list.data, t) : [];
  const selected = folder !== "outbox" && q.m !== null;
  const older =
    list?.ok && list.data.nextCursor
      ? mailHref(folder, { ...q, m: null, rc: list.data.nextCursor })
      : null;
  return (
    <div className="space-y-5">
      {header(overview)}
      {tabs}
      {!overview.setup.ready ? (
        <p
          key="setup"
          role="status"
          className="rounded-xl border border-amber/40 bg-amber-soft px-4 py-3 text-sm text-ink"
        >
          <span>{t("crmEmail.client.notReady")}</span>{" "}
          <Link href="/crm/email/accounts" className="font-medium underline underline-offset-2">
            {t("crmEmail.client.notReadyLink")}
          </Link>
        </p>
      ) : null}
      {overview.failedSends > 0 && folder !== "outbox" ? (
        <p
          key="failed"
          role="status"
          className="rounded-xl bg-danger-soft px-4 py-3 text-sm text-danger ring-1 ring-inset ring-danger/25"
        >
          <span>{t("crmEmail.outbox.failedCount", { count: overview.failedSends })}</span>
          <span>{" · "}</span>
          <Link href={mailHref("outbox")} className="font-medium underline underline-offset-2">
            {t("crmEmail.compose.toOutbox")}
          </Link>
        </p>
      ) : null}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[12.5rem_minmax(0,1fr)] xl:grid-cols-[13rem_minmax(18rem,25rem)_minmax(0,1fr)]">
        <div className="hidden lg:block">
          <FolderNav
            folder={folder}
            query={q}
            overview={overview}
            accounts={accounts}
            t={t}
            locale={locale}
            variant="column"
          />
        </div>
        {!selected ? (
          <div key="row" className="lg:hidden">
            <FolderNav
              folder={folder}
              query={q}
              overview={overview}
              accounts={accounts}
              t={t}
              locale={locale}
              variant="row"
            />
          </div>
        ) : null}
        {folder === "outbox" ? (
          <section
            key="outbox"
            aria-label={t("crmEmail.client.folder.outbox")}
            className="min-w-0 xl:col-span-2"
          >
            {outbox?.ok ? (
              outbox.data.items.length ? (
                <div className="rounded-2xl border border-line bg-surface p-4 shadow-panel">
                  {outbox.data.pagination ? (
                    <p className="mb-3 text-sm text-ink-3">
                      {t("crmEmail.outbox.total", {
                        count: outbox.data.pagination.total,
                        failed: outbox.data.failed ?? 0,
                      })}
                    </p>
                  ) : null}
                  <OutboxList items={outbox.data.items} />
                  {outbox.data.pagination ? (
                    <ListPager
                      pagination={outbox.data.pagination}
                      hrefFor={outboxHref}
                      t={t}
                      label={t("crmEmail.outbox.pagerLabel")}
                    />
                  ) : null}
                </div>
              ) : (
                <MessageList folder={folder} query={q} rows={[]} older={null} t={t} when={when} />
              )
            ) : (
              <p role="alert" className="text-sm text-danger">
                {t("crmEmail.client.loadFailed")}
              </p>
            )}
          </section>
        ) : (
          <>
            <section
              key="list"
              aria-label={t(`crmEmail.client.folder.${folder}`)}
              className={cx("min-w-0", selected ? "hidden xl:block" : "block")}
            >
              {list?.ok ? (
                <MessageList
                  folder={folder}
                  query={q}
                  rows={rows}
                  older={older}
                  t={t}
                  when={when}
                />
              ) : (
                <p role="alert" className="text-sm text-danger">
                  {t("crmEmail.client.loadFailed")}
                </p>
              )}
            </section>
            <section
              key="detail"
              aria-label={t("crmEmail.message.title")}
              className={cx("min-w-0", selected ? "block" : "hidden xl:block")}
            >
              {selected ? (
                <MessagePane
                  folder={folder}
                  query={q}
                  data={detail?.ok ? detail.data : null}
                  status={detail && !detail.ok ? detail.status : 0}
                  t={t}
                  date={DATE}
                  locale={locale}
                />
              ) : (
                <div className="rounded-2xl border border-dashed border-line-strong bg-surface">
                  <EmptyState icon="mail" title={t("crmEmail.client.selectMessage")}>
                    {t("crmEmail.client.selectMessageText")}
                  </EmptyState>
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  );
}
