/**
 * CRM-4 (ADR-032 D12): the unified contact history of a company or a person — calls, meetings,
 * e-mails logged by hand, notes, contact-form messages (BV and Corporate), PDF requests, lead
 * status and owner changes, relationship changes — newest first, one entry per event. Rendered
 * on the server: the type filter and the pages are links (`?tab=contacts&type=…&tl=…`), and the
 * full text of an entry opens with a native <details> (no script).
 *
 * CRM-6 (ADR-032 D15): e-mails synchronised from connected mailboxes (source `mail`) are EMAIL
 * entries marked "Synchronised", with a link to the message page; a possible repeat of an e-mail
 * logged by hand is marked too (both are kept).
 *
 * CRM R3 (ADR-032 D18): an e-mail written and sent from the CRM is marked "Sent from CRM" instead
 * of "Synchronised", and an e-mail logged by hand is marked "Logged by hand" (it sent nothing), so
 * the three never look alike.
 */
import Link from "next/link";
import {
  CRM_TIMELINE_TYPES,
  type CrmTimelineItem,
  type CrmTimelineResponse,
  type CrmTimelineType,
} from "@dream/contracts";
import type { Translate } from "../../lib/i18n/types";
import { statusLabel } from "../../lib/leads-view";
import { SITE_SHORT } from "../catalog/parts";
import { cx, StatusPill, type PillTone } from "../ui";

export const TONE: Record<CrmTimelineType, PillTone> = {
  CALL: "petrol",
  MEETING: "petrol",
  EMAIL: "petrol",
  OTHER_CONTACT: "petrol",
  NOTE: "neutral",
  FORM_MESSAGE: "amber",
  DOCUMENT_REQUEST: "amber",
  DOCUMENT_DOWNLOAD: "amber",
  STATUS_CHANGE: "neutral",
  OWNER_CHANGE: "neutral",
  RELATION_CHANGE: "neutral",
};

const EXCERPT = 160;
const excerpt = (text: string) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > EXCERPT ? `${line.slice(0, EXCERPT - 1).trimEnd()}…` : line;
};

/** The address of the timeline with a type filter and/or a page cursor. */
export function timelineHref(base: string, type: CrmTimelineType | null, cursor?: string) {
  const q = new URLSearchParams({ tab: "contacts" });
  if (type) q.set("type", type);
  if (cursor) q.set("tl", cursor);
  return `${base}?${q.toString()}`;
}

/** The one type of the `type` parameter (the console filters by one type at a time). */
export function readTimelineType(raw: unknown): CrmTimelineType | null {
  const v = typeof raw === "string" ? raw.toUpperCase() : "";
  return (CRM_TIMELINE_TYPES as readonly string[]).includes(v) ? (v as CrmTimelineType) : null;
}

/** The `tl` cursor parameter, only when it looks like one (the API checks it again). */
export function readTimelineCursor(raw: unknown): string {
  return typeof raw === "string" && /^[A-Za-z0-9_-]{1,300}$/.test(raw) ? raw : "";
}

/** The headline of an entry: the change it records, or its subject / the start of its text. */
export function headline(e: CrmTimelineItem, t: Translate): string {
  const person = e.person?.displayName ?? t("crm.timeline.unnamedPerson");
  const lead = e.lead?.label ?? t("crm.timeline.unnamedLead");
  switch (e.event) {
    case "COMPANY_CREATED":
      return e.toStaff
        ? t("crm.timeline.companyCreatedOwner", { owner: e.toStaff.displayName })
        : t("crm.timeline.companyCreated");
    case "COMPANY_OWNER":
      return e.toStaff
        ? t("crm.timeline.ownerSet", { owner: e.toStaff.displayName })
        : t("crm.timeline.ownerRemoved");
    case "LEAD_ASSIGNEE":
      return e.toStaff
        ? t("crm.timeline.assigneeSet", { lead, assignee: e.toStaff.displayName })
        : t("crm.timeline.assigneeRemoved", { lead });
    case "LEAD_STATUS":
      return t("crm.timeline.status", {
        lead,
        status: e.toStatus ? statusLabel(e.toStatus, t) : "—",
      });
    case "PERSON_ADDED":
      return t("crm.timeline.personAdded", { person, company: e.toCompany?.name ?? "—" });
    // CRM-5: a person entered by hand, a person's own account owner.
    case "PERSON_CREATED":
      return e.toStaff
        ? t("crm.timeline.personCreatedOwner", { person, owner: e.toStaff.displayName })
        : t("crm.timeline.personCreated", { person });
    case "PERSON_OWNER":
      return e.toStaff
        ? t("crm.timeline.personOwnerSet", { person, owner: e.toStaff.displayName })
        : t("crm.timeline.personOwnerRemoved", { person });
    case "PERSON_COMPANY":
      if (e.toCompany && !e.fromCompany) {
        return t("crm.timeline.personJoined", { person, company: e.toCompany.name });
      }
      if (e.toCompany) return t("crm.timeline.personMoved", { person, company: e.toCompany.name });
      return e.fromCompany
        ? t("crm.timeline.personLeft", { person, company: e.fromCompany.name })
        : t("crm.timeline.personRemoved", { person });
    // DP-467 (ADR-039 D4): linked by the database from a member's verified e-mail.
    case "LEAD_PERSON_AUTO":
      return t("crm.timeline.leadAutoLinked", {
        lead,
        person: e.toPerson?.displayName ?? t("crm.timeline.unnamedPerson"),
      });
    case "LEAD_PERSON":
      return e.toPerson
        ? t("crm.timeline.leadJoined", {
            lead,
            person: e.toPerson.displayName ?? t("crm.timeline.unnamedPerson"),
          })
        : t("crm.timeline.leadLeft", {
            lead,
            person: e.fromPerson?.displayName ?? t("crm.timeline.unnamedPerson"),
          });
    case null:
      break;
  }
  if (e.type === "DOCUMENT_REQUEST") {
    return t("crm.timeline.requested", { title: e.document?.title || "—" });
  }
  if (e.type === "DOCUMENT_DOWNLOAD") {
    return t("crm.timeline.downloaded", { title: e.document?.title || "—" });
  }
  if (e.subject) return e.subject;
  if (e.body) return excerpt(e.body);
  return e.type === "FORM_MESSAGE" ? t("crm.timeline.message") : t(`crm.timeline.type.${e.type}`);
}

/** One entry (CRM-5: also the dashboard's recent activity, with its company). */
export function TimelineEntry({
  e,
  t,
  date,
  showPerson,
  showCompany = false,
}: {
  e: CrmTimelineItem;
  t: Translate;
  date: Intl.DateTimeFormat;
  showPerson: boolean;
  showCompany?: boolean;
}) {
  const title = headline(e, t);
  // The full text opens below when the headline does not already show all of it.
  const fullBody = e.body && (e.subject || excerpt(e.body) !== e.body.trim()) ? e.body : null;
  const hasDetails = Boolean(fullBody || e.email || e.phone);
  return (
    <li className="relative border-l-2 border-line pb-1 pl-4">
      <div className="flex flex-wrap items-center gap-2">
        <StatusPill tone={TONE[e.type]}>{t(`crm.timeline.type.${e.type}`)}</StatusPill>
        {e.email ? (
          <span key="direction" className="text-xs font-medium text-ink-2">
            {e.email.direction === "INBOUND"
              ? t("crm.timeline.inbound")
              : t("crm.timeline.outbound")}
          </span>
        ) : null}
        {e.mail ? (
          <StatusPill key="synced" tone={e.mail.sentFromCrm ? "petrol" : "neutral"}>
            {e.mail.sentFromCrm
              ? t("crmEmail.timeline.sentFromCrm")
              : t("crmEmail.timeline.synced")}
          </StatusPill>
        ) : e.type === "EMAIL" ? (
          <StatusPill key="manual" tone="neutral">
            {t("crmEmail.timeline.loggedByHand")}
          </StatusPill>
        ) : null}
        {e.mail?.possibleDuplicateOf ? (
          <StatusPill key="dup" tone="amber">
            {t("crmEmail.timeline.possibleDuplicate")}
          </StatusPill>
        ) : null}
        {e.type === "FORM_MESSAGE" ||
        e.type === "DOCUMENT_REQUEST" ||
        e.type === "DOCUMENT_DOWNLOAD" ? (
          <StatusPill key="site" tone="neutral">
            {SITE_SHORT[e.siteKey]}
          </StatusPill>
        ) : null}
      </div>
      <p className="mt-1 break-words text-sm font-medium text-ink">{title}</p>
      <p className="mt-0.5 text-xs text-ink-3">
        <time dateTime={e.at}>{date.format(new Date(e.at))}</time>
        {" · "}
        <span key="actor">
          {e.actor
            ? t("crm.timeline.by", { name: e.actor.displayName })
            : e.mail
              ? t("crmEmail.timeline.synced")
              : e.event === "LEAD_PERSON_AUTO"
                ? t("crm.timeline.automatic")
                : e.download
                  ? e.download.channel === "MEMBER"
                    ? t("crm.timeline.downloadedByMember")
                    : t("crm.timeline.downloadedByVisitor")
                  : t("crm.timeline.visitor")}
        </span>
        {e.mail ? (
          <span key="mail">
            {" · "}
            <Link
              href={`/crm/email/messages/${encodeURIComponent(e.mail.messageId)}`}
              className="text-petrol-strong underline-offset-2 hover:underline"
            >
              {t("crmEmail.timeline.openMessage")}
            </Link>
            {e.mail.attachmentCount > 0 ? (
              <span key="att">
                {" · "}
                {t("crmEmail.timeline.attachments", { count: e.mail.attachmentCount })}
              </span>
            ) : null}
          </span>
        ) : null}
        {showPerson && e.person ? (
          <span key="person">
            {" · "}
            <Link
              href={`/crm/people/${e.person.id}`}
              className="text-petrol-strong underline-offset-2 hover:underline"
            >
              {e.person.displayName ?? t("crm.timeline.unnamedPerson")}
            </Link>
          </span>
        ) : null}
        {showCompany && e.company ? (
          <span key="company">
            {" · "}
            <Link
              href={`/crm/companies/${e.company.id}`}
              className="text-petrol-strong underline-offset-2 hover:underline"
            >
              {e.company.name}
            </Link>
          </span>
        ) : null}
        {e.lead?.label && !e.event ? (
          <span key="lead">
            {" · "}
            <Link
              href={`/leads/${e.lead.id}`}
              className="text-petrol-strong underline-offset-2 hover:underline"
            >
              {t("crm.timeline.openLead")}
            </Link>
          </span>
        ) : null}
      </p>
      {e.document ? (
        <p key="product" className="mt-1 text-xs text-ink-2">
          {t("crm.timeline.product", {
            product: [e.document.product.code, e.document.product.name].filter(Boolean).join(" · "),
          })}
        </p>
      ) : null}
      {e.download ? (
        <p key="download" className="mt-1 text-xs text-ink-2" data-download={e.download.channel}>
          {[
            e.download.channel === "MEMBER"
              ? t("crm.timeline.downloadMember", { reference: e.download.reference ?? "—" })
              : t("crm.timeline.downloadVisitor", { reference: e.download.reference ?? "—" }),
            e.download.revisionNumber !== null
              ? t("crm.timeline.downloadRevision", { revision: e.download.revisionNumber })
              : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      ) : null}
      {e.type === "NOTE" && !e.body ? (
        <p key="no-text" className="mt-1 text-xs text-ink-3">
          {t("crm.timeline.noText")}
        </p>
      ) : null}
      {hasDetails ? (
        <details key="details" className="group mt-2">
          <summary className="cursor-pointer select-none text-xs font-medium text-petrol-strong underline-offset-2 hover:underline">
            {t("crm.timeline.details")}
          </summary>
          <div className="mt-2 space-y-1 rounded-lg bg-surface-2 px-3 py-2 text-sm text-ink">
            {e.email ? (
              <p key="from" className="break-words text-xs text-ink-2">
                {t("crm.timeline.from", { value: e.email.from })}
              </p>
            ) : null}
            {e.email ? (
              <p key="to" className="break-words text-xs text-ink-2">
                {t("crm.timeline.to", { value: e.email.to })}
              </p>
            ) : null}
            {e.phone ? (
              <p key="phone" className="text-xs text-ink-2">
                {t("crm.timeline.phone", { phone: e.phone })}
              </p>
            ) : null}
            {fullBody ? (
              <p key="body" className="whitespace-pre-line break-words pt-1">
                {fullBody}
              </p>
            ) : null}
          </div>
        </details>
      ) : null}
    </li>
  );
}

export function Timeline({
  data,
  base,
  type,
  cursor,
  t,
  date,
  showPerson,
}: {
  data: CrmTimelineResponse;
  /** The page the timeline is on (`/crm/companies/<id>` or `/crm/people/<id>`). */
  base: string;
  type: CrmTimelineType | null;
  /** The cursor of the page shown ("" on the newest page). */
  cursor: string;
  t: Translate;
  date: Intl.DateTimeFormat;
  showPerson: boolean;
}) {
  const chip = (active: boolean) =>
    cx(
      "inline-flex h-8 items-center rounded-full border px-3 text-xs font-medium transition-colors",
      active
        ? "border-petrol bg-petrol-soft text-petrol-strong"
        : "border-line-strong bg-surface text-ink-2 hover:border-ink-3 hover:text-ink",
    );
  return (
    <div className="space-y-5">
      <nav aria-label={t("crm.timeline.filterLabel")}>
        <ul className="flex flex-wrap gap-2">
          <li key="all">
            <Link
              href={timelineHref(base, null)}
              scroll={false}
              aria-current={type === null ? "page" : undefined}
              className={chip(type === null)}
            >
              {t("crm.timeline.all")}
            </Link>
          </li>
          {CRM_TIMELINE_TYPES.map((key) => (
            <li key={key}>
              <Link
                href={timelineHref(base, key)}
                scroll={false}
                aria-current={type === key ? "page" : undefined}
                className={chip(type === key)}
              >
                {t(`crm.timeline.filters.${key}`)}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      {data.items.length === 0 ? (
        <div key="empty" className="rounded-xl border border-dashed border-line-strong p-4">
          {type ? (
            <p key="filtered" className="text-sm text-ink-3">
              {t("crm.timeline.emptyFiltered")}
            </p>
          ) : (
            <div key="none">
              <p className="text-sm font-medium text-ink">{t("crm.timeline.empty")}</p>
              <p className="mt-1 text-sm text-ink-3">{t("crm.timeline.emptyText")}</p>
            </div>
          )}
        </div>
      ) : (
        <ol key="list" className="space-y-4">
          {data.items.map((e) => (
            <TimelineEntry key={e.key} e={e} t={t} date={date} showPerson={showPerson} />
          ))}
        </ol>
      )}
      {cursor || data.nextCursor ? (
        <div key="pages" className="flex flex-wrap gap-4">
          {cursor ? (
            <Link
              key="newest"
              href={timelineHref(base, type)}
              scroll={false}
              className="text-sm text-petrol-strong underline-offset-2 hover:underline"
            >
              {t("crm.timeline.newest")}
            </Link>
          ) : null}
          {data.nextCursor ? (
            <Link
              key="older"
              href={timelineHref(base, type, data.nextCursor)}
              scroll={false}
              className="text-sm text-petrol-strong underline-offset-2 hover:underline"
            >
              {t("crm.timeline.older")}
            </Link>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
