import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ADMIN_CRM_EMAIL_API, CrmEmailMessageResponseSchema } from "@dream/contracts";
import { PageHeader, SITE_SHORT } from "../../../../../../components/catalog/parts";
import { MarkRead, ReadState } from "../../../../../../components/crm/email-client-actions";
import { EmailLinks } from "../../../../../../components/crm/email-links";
import { MessageBody, MessageRow } from "../../../../../../components/crm/email-parts";
import { replyLink } from "../../../../../../components/crm/email-screen";
import {
  buttonStyles,
  EmptyState,
  ErrorState,
  Panel,
  StatusPill,
} from "../../../../../../components/ui";
import { ADMIN_TIME_ZONE } from "../../../../../../lib/i18n/config";
import { dateTimeFormat, formatNumber } from "../../../../../../lib/i18n/format";
import { getAdminLocale, getTranslator } from "../../../../../../lib/i18n/server";
import { serverRead } from "../../../../../../lib/server-api";
import { requireStaffSession } from "../../../../../../lib/server-session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return { title: t("crmEmail.message.title") };
}

const KB = 1024;

/**
 * CRM-6 (ADR-032 D15): one synchronised e-mail — sender, recipients, date, direction, the body
 * (HTML only in a sandboxed frame), attachments' names, types and sizes (no content), the rest of
 * its conversation, and its links to people and companies (link, confirm, remove).
 * CRM R3 (ADR-032 D18): Reply / Reply all from the owner's mailbox the e-mail is in.
 * DP-391 (ADR-032 D24): the full-page view of the mail client's message (links from profiles and
 * the timeline); opening a received e-mail marks it read for its owner.
 * DP-392 / DP-393: as one copy (`?mailboxId=`, else the API's choice): reading, "Mark as unread"
 * and Reply concern that copy only.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function EmailMessagePage({
  params,
  searchParams,
}: PageProps<"/crm/email/messages/[id]">) {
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
  const { id } = await params;
  const wanted = (await searchParams)?.["mailboxId"];
  const mailboxId = typeof wanted === "string" && UUID.test(wanted) ? wanted.toLowerCase() : null;
  const res = await serverRead(
    `${ADMIN_CRM_EMAIL_API}/messages/${encodeURIComponent(id)}` +
      (mailboxId ? `?mailboxId=${encodeURIComponent(mailboxId)}` : ""),
    CrmEmailMessageResponseSchema,
  );
  const back = { href: "/crm/email/inbox", label: t("crmEmail.client.folder.inbox") };
  if (!res.ok) {
    return (
      <div className="space-y-8">
        <PageHeader icon="mail" title={t("crmEmail.message.title")} back={back} />
        <div className="rounded-2xl border border-dashed border-line-strong bg-surface">
          {res.status === 404 || res.status === 403 ? (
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
  const { message: m, links, thread, canLink, inMyMailboxes, siteId, copy, copies } = res.data;
  const replyHref = (all: boolean) => replyLink(m.id, copy?.mailboxId ?? null, all);
  const others = copies.filter((c) => c.mailboxId !== copy?.mailboxId);
  const size = (n: number) =>
    n >= KB * KB
      ? `${formatNumber(Math.round((n / KB / KB) * 10) / 10, locale)} MB`
      : `${formatNumber(Math.max(1, Math.round(n / KB)), locale)} KB`;
  const linked = links.some((l) => l.confirmed);
  return (
    <div className="space-y-6">
      {copy && copy.direction === "INBOUND" ? (
        <MarkRead messageId={m.id} mailboxId={copy.mailboxId} unread={copy.read === false} />
      ) : null}
      <PageHeader
        icon="mail"
        title={m.subject || t("crmEmail.message.noSubject")}
        back={back}
        actions={
          inMyMailboxes.length ? (
            <span key="reply" className="flex flex-wrap gap-2">
              <Link href={replyHref(false)} className={buttonStyles.primary}>
                {t("crmEmail.message.reply")}
              </Link>
              {m.to.length + m.cc.length > 1 ? (
                <Link key="all" href={replyHref(true)} className={buttonStyles.secondary}>
                  {t("crmEmail.message.replyAll")}
                </Link>
              ) : null}
            </span>
          ) : undefined
        }
        description={
          <span className="flex flex-wrap items-center gap-2">
            <StatusPill tone="neutral">{SITE_SHORT[m.siteKey]}</StatusPill>
            <StatusPill tone={m.direction === "INBOUND" ? "petrol" : "neutral"}>
              {m.direction === "INBOUND"
                ? t("crmEmail.message.inbound")
                : t("crmEmail.message.outbound")}
            </StatusPill>
            {copy ? (
              <span key="copy" className="text-xs text-ink-3">
                {copy.direction === "INBOUND"
                  ? t("crmEmail.message.copyReceived", { address: copy.address })
                  : t("crmEmail.message.copySent", { address: copy.address })}
              </span>
            ) : null}
          </span>
        }
      />
      {copy || others.length ? (
        <div key="copies" className="flex flex-col gap-2 sm:flex-row sm:items-start sm:gap-6">
          {copy ? <ReadState key="read" messageId={m.id} copy={copy} /> : null}
          {others.length ? (
            <p key="others" className="text-xs text-ink-3">
              <span>{t("crmEmail.message.otherCopies")} </span>
              {others.map((c, i) => (
                <span key={c.mailboxId}>
                  {i > 0 ? <span key="sep">, </span> : null}
                  <Link
                    href={`/crm/email/messages/${encodeURIComponent(m.id)}?mailboxId=${encodeURIComponent(c.mailboxId)}`}
                    className="font-medium text-petrol-strong underline underline-offset-2"
                  >
                    {c.direction === "INBOUND"
                      ? t("crmEmail.message.copyReceived", { address: c.address })
                      : t("crmEmail.message.copySent", { address: c.address })}
                  </Link>
                </span>
              ))}
            </p>
          ) : null}
        </div>
      ) : null}
      {m.possibleDuplicateOf ? (
        <p
          key="dup"
          className="rounded-xl bg-amber-soft px-4 py-3 text-sm text-ink ring-1 ring-inset ring-amber/30"
        >
          {t("crmEmail.message.possibleDuplicate")}
        </p>
      ) : null}
      {!linked ? (
        <p
          key="unlinked"
          className="rounded-xl border border-dashed border-line-strong px-4 py-3 text-sm text-ink-2"
        >
          {t("crmEmail.message.notLinked")}
        </p>
      ) : null}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-6">
          <Panel id="message" title={t("crmEmail.message.title")}>
            <dl className="mb-4 grid grid-cols-1 gap-1.5 text-sm sm:grid-cols-[6rem_minmax(0,1fr)]">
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
                <time dateTime={m.sentAt}>{DATE.format(new Date(m.sentAt))}</time>
              </dd>
            </dl>
            <MessageBody html={m.bodyHtml} text={m.bodyText} t={t} />
          </Panel>
          {m.attachments.length ? (
            <Panel
              key="attachments"
              id="attachments"
              title={t("crmEmail.message.attachments")}
              description={t("crmEmail.message.attachmentsNote")}
            >
              <ul className="divide-y divide-line">
                {m.attachments.map((a, i) => (
                  <li
                    key={`${a.name}-${i}`}
                    className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
                  >
                    <span className="min-w-0 break-all font-medium text-ink">{a.name}</span>
                    <span className="text-xs text-ink-3">
                      {a.contentType} · {size(a.size)}
                    </span>
                  </li>
                ))}
              </ul>
            </Panel>
          ) : null}
        </div>
        <div className="min-w-0 space-y-6">
          <Panel id="links" title={t("crmEmail.links.title")}>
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
          </Panel>
          <Panel id="thread" title={t("crmEmail.message.thread")}>
            {thread.length ? (
              <ol key="thread" className="space-y-1">
                {thread.map((x) => (
                  <MessageRow key={x.id} m={x} t={t} date={DATE} />
                ))}
              </ol>
            ) : (
              <p key="none" className="text-sm text-ink-3">
                {t("crmEmail.message.threadEmpty")}
              </p>
            )}
          </Panel>
        </div>
      </div>
    </div>
  );
}
