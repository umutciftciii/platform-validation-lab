/**
 * CRM-4 (ADR-032 D12): the unified contact history of a company and of a person.
 *
 * One timeline, newest first, read from the records that already exist — nothing is copied:
 *  - the CRM history ("CrmActivity"): staff notes, contacts staff logged in the CRM (calls,
 *    meetings, e-mails logged by hand, other contacts), company creation, account owner changes,
 *    people joining, moving or leaving a company, leads joining or leaving a person;
 *  - the lead history ("LeadActivity", DP-041): notes, logged contacts, status and assignment
 *    changes of the leads of the company's people / of the person;
 *  - contact-form messages ("LeadContactMessage", BV and Corporate) and document (PDF) requests
 *    ("LeadDocumentRequest", the visitor form) of those leads;
 *  - DP-468 (ADR-039 D5): every successful PDF download of those leads ("LeadDocumentDownload"):
 *    each download of a visitor's grant and each member download (DP-466) is its own entry, with
 *    the product, document, type, time, channel and the reference printed on that copy. A member
 *    download writes a request row too (its evidence); that row is not shown a second time;
 *  - CRM-6 (ADR-032 D15): e-mails synchronised from connected mailboxes ("CrmEmailMessage") that
 *    are linked to the company, its people or the person — only while the e-mail integration is
 *    on and the caller holds email:read on the site (the database refuses them otherwise too).
 *
 * Paging is a keyset over (time, `<source>:<id>`) across the six queries (each source and time
 * column), so a page never repeats or skips an entry. One event is shown once: adding a person to
 * a company with their lead writes two CRM-2 rows in one transaction (the person's company and
 * the lead link: same person, actor and time); the timeline shows the company row as
 * `PERSON_ADDED` with the lead and leaves the link row out, on every page.
 *
 * Reading needs `crm:read` and `lead:read` on the site (like the CRM-3 views); logging an entry
 * `crm:manage` and `lead:read`. Row-level security and the CRM guard decide again (actor = the
 * session's user, a contact not in the future, a person named with their own company only).
 * Audit events carry ids, counts and types only — never subjects, addresses or text.
 */
import { Inject, Injectable } from "@nestjs/common";
import {
  CRM_TIMELINE_PAGE_SIZE,
  CRM_TIMELINE_TYPES,
  CrmTimelineEntryInputSchema,
  CrmTimelineTypeSchema,
  UuidSchema,
  type CrmCompanyRef,
  type CrmStaff,
  type CrmTimelineEntry,
  type CrmTimelineEntryResponse,
  type CrmTimelineItem,
  type CrmTimelineResponse,
  type CrmTimelineType,
  type LeadContactChannel,
} from "@dream/contracts";
import { ApiError, parseBody } from "../iam/http/api-error.js";
import type { RequestContext } from "../iam/http/request-context.js";
import type { SiteScopedClient } from "../iam/site-scope.js";
import { StaffAccessService, type StaffAccess } from "../iam/staff/access.js";
import { CRM_MANAGE, CRM_READ } from "./crm-companies.service.js";
import { CrmPeopleService, PERSON_SELECT, type PersonRow } from "./crm-people.service.js";
import { memberReference } from "../iam/member/member-access.js";
import { snippet } from "./email/html.js";

/** CRM-6: characters of a synchronised e-mail's text in the timeline (the message page has all). */
const MAIL_BODY_MAX = 4000;

const FORMER = "Former staff member";
const PAGE = CRM_TIMELINE_PAGE_SIZE;

const invalid = (path: string, rule = "invalid") =>
  new ApiError("VALIDATION_FAILED", [{ path, rule }]);

type Source = "crm" | "lead" | "form" | "document" | "mail" | "download";
type PersonRef = { id: string; displayName: string | null };
type CrmWhere = NonNullable<
  NonNullable<Parameters<SiteScopedClient["crmActivity"]["findMany"]>[0]>["where"]
>;

/** Contact channel of each contact type (CRM and lead history use the same channels). */
const CHANNEL_OF: Partial<Record<CrmTimelineType, LeadContactChannel>> = {
  CALL: "PHONE",
  MEETING: "MEETING",
  EMAIL: "EMAIL",
  OTHER_CONTACT: "OTHER",
};
const TYPE_OF_CHANNEL: Record<LeadContactChannel, CrmTimelineType> = {
  PHONE: "CALL",
  MEETING: "MEETING",
  EMAIL: "EMAIL",
  OTHER: "OTHER_CONTACT",
};
type CrmKind =
  | "NOTE"
  | "COMPANY_CREATED"
  | "COMPANY_OWNER_CHANGED"
  | "PERSON_COMPANY_CHANGED"
  | "LEAD_PERSON_CHANGED"
  | "PERSON_CREATED"
  | "PERSON_OWNER_CHANGED";
const CRM_KINDS_OF: Partial<Record<CrmTimelineType, CrmKind[]>> = {
  NOTE: ["NOTE"],
  // CRM-5: a person's own account owner, and a person entered by hand.
  OWNER_CHANGE: ["COMPANY_OWNER_CHANGED", "PERSON_OWNER_CHANGED"],
  RELATION_CHANGE: [
    "COMPANY_CREATED",
    "PERSON_COMPANY_CHANGED",
    "LEAD_PERSON_CHANGED",
    "PERSON_CREATED",
  ],
};
type LeadKind = "NOTE" | "STATUS_CHANGED" | "ASSIGNMENT_CHANGED";
const LEAD_KINDS_OF: Partial<Record<CrmTimelineType, LeadKind[]>> = {
  NOTE: ["NOTE"],
  STATUS_CHANGE: ["STATUS_CHANGED"],
  OWNER_CHANGE: ["ASSIGNMENT_CHANGED"],
};

interface Cursor {
  at: Date;
  source: Source;
  id: string;
}

const KEY = /^(crm|lead|form|document|mail|download):([0-9a-f-]{36})$/;

export function encodeCursor(at: Date, key: string): string {
  return Buffer.from(JSON.stringify({ t: at.toISOString(), k: key })).toString("base64url");
}

export function decodeCursor(raw: string): Cursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    throw invalid("cursor");
  }
  const t = (parsed as { t?: unknown })?.t;
  const k = (parsed as { k?: unknown })?.k;
  if (typeof t !== "string" || typeof k !== "string") throw invalid("cursor");
  const at = new Date(t);
  const m = KEY.exec(k);
  if (Number.isNaN(at.getTime()) || !m || !UuidSchema.safeParse(m[2]).success) {
    throw invalid("cursor");
  }
  return { at, source: m[1] as Source, id: (m[2] as string).toLowerCase() };
}

/** The `type` filter: comma-separated timeline types (empty or missing: every type). */
export function parseTypes(raw: string | undefined): CrmTimelineType[] {
  if (raw === undefined || raw.trim() === "") return [];
  const wanted = new Set<CrmTimelineType>();
  for (const part of raw.split(",")) {
    const parsed = CrmTimelineTypeSchema.safeParse(part.trim().toUpperCase());
    if (!parsed.success) throw invalid("type");
    wanted.add(parsed.data);
  }
  return CRM_TIMELINE_TYPES.filter((t) => wanted.has(t));
}

/**
 * The keyset condition "older than the cursor" for one source and its time column: entries are
 * ordered by time, then by `<source>:<id>` (both descending).
 */
function olderThan(cursor: Cursor | null, source: Source, column: string): object {
  if (!cursor) return {};
  if (source < cursor.source) return { [column]: { lte: cursor.at } };
  if (source > cursor.source) return { [column]: { lt: cursor.at } };
  return {
    OR: [{ [column]: { lt: cursor.at } }, { [column]: cursor.at, id: { lt: cursor.id } }],
  };
}

/** What a timeline is about. */
interface Scope {
  siteId: string;
  siteKey: "BV" | "CORPORATE";
  /** CRM history rows of the timeline. */
  crm: CrmWhere;
  /** The leads (of the company's people / the person) and the person of each. */
  personOf: Map<string, PersonRef>;
  /** The company named on lead entries (company timeline: itself; person: their company). */
  company: CrmCompanyRef | null;
  /**
   * CRM-5 (dashboard): every lead of the site instead of `personOf`'s; each lead entry names the
   * lead's person and that person's company, looked up for the page.
   */
  allLeads?: boolean;
  /**
   * CRM-6: which confirmed e-mail links belong to this timeline (null: no synchronised e-mail,
   * e.g. the dashboard feed).
   */
  mail?: Record<string, unknown> | null;
  /** CRM-6: the people a synchronised e-mail may name (the company's people / the person). */
  mailPeople?: PersonRef[];
}

@Injectable()
export class CrmTimelineService {
  constructor(
    @Inject(StaffAccessService) private readonly access: StaffAccessService,
    @Inject(CrmPeopleService) private readonly people: CrmPeopleService,
  ) {}

  private siteKey(access: StaffAccess, siteId: string): "BV" | "CORPORATE" {
    return access.sites.find((s) => s.id === siteId)?.key ?? "BV";
  }

  // --- company ---------------------------------------------------------------------------------

  private async companyScope(
    access: StaffAccess,
    company: { id: string; siteId: string; name: string },
  ): Promise<{ scope: Scope; people: PersonRef[] }> {
    const siteId = company.siteId;
    const here = await access.crmData({ siteIds: [siteId], includePlatform: false }, async (tx) => {
      const persons: PersonRow[] = await tx.crmPerson.findMany({
        where: { siteId, companyId: company.id },
        select: PERSON_SELECT,
      });
      return this.people.loadPeople(tx, [siteId], persons);
    });
    const personOf = new Map<string, PersonRef>();
    for (const p of here) {
      for (const l of p.leads) personOf.set(l.id, { id: p.id, displayName: p.displayName });
    }
    const ids = here.map((p) => p.id);
    return {
      scope: {
        siteId,
        siteKey: this.siteKey(access, siteId),
        // Its own rows (notes and contacts, creation, owner), people joining or leaving it, the
        // lead links of the people who work there now (as the CRM-2 history).
        crm: {
          OR: [
            { companyId: company.id },
            { fromCompanyId: company.id },
            { toCompanyId: company.id },
            ...(ids.length
              ? [{ kind: "LEAD_PERSON_CHANGED" as const, personId: { in: ids } }]
              : []),
          ],
        },
        personOf,
        company: { id: company.id, name: company.name },
        mail: {
          OR: [{ companyId: company.id }, ...(ids.length ? [{ personId: { in: ids } }] : [])],
        },
        mailPeople: here.map((p) => ({ id: p.id, displayName: p.displayName })),
      },
      people: here
        .map((p) => ({ id: p.id, displayName: p.displayName }))
        .sort((a, b) => (a.displayName ?? "").localeCompare(b.displayName ?? "")),
    };
  }

  async companyTimeline(
    ctx: RequestContext,
    rawId: string,
    query: { type?: string | undefined; cursor?: string | undefined },
  ): Promise<CrmTimelineResponse> {
    const access = await this.access.begin(ctx);
    const siteIds = await this.people.readSites(access);
    const company = await this.people.companyIn(access, siteIds, rawId);
    const types = parseTypes(query.type);
    const cursor = query.cursor ? decodeCursor(query.cursor) : null;
    const { scope, people } = await this.companyScope(access, company);
    const page = await this.page(access, scope, types, cursor);
    await access.audit(access.db({ siteIds: [company.siteId], includePlatform: false }), {
      action: "crm.company_timeline_viewed",
      resourceType: "crm_company",
      resourceId: company.id,
      siteId: company.siteId,
      permission: CRM_READ,
      metadata: {
        count: page.items.length,
        types,
        paged: cursor !== null,
        accessAssignmentIds: access.grantRefs(CRM_READ, [company.siteId]),
      },
    });
    return {
      ...page,
      types,
      canManage: this.people.canManage(access, company.siteId),
      people,
      company: null,
    };
  }

  // --- person ----------------------------------------------------------------------------------

  private async personIn(access: StaffAccess, siteIds: readonly string[], rawId: string) {
    const id = this.people.id(rawId);
    const person = await access.crmData(
      { siteIds: [...siteIds], includePlatform: false },
      async (tx) => {
        const row: PersonRow | null = await tx.crmPerson.findFirst({
          where: { id, siteId: { in: [...siteIds] } },
          select: PERSON_SELECT,
        });
        return row ? ((await this.people.loadPeople(tx, [row.siteId], [row]))[0] ?? null) : null;
      },
    );
    // Unknown, of another site, or without leads: looks the same (as the CRM-3 profile).
    if (!person) return this.people.notFound(access, "crm_person", id);
    return person;
  }

  async personTimeline(
    ctx: RequestContext,
    rawId: string,
    query: { type?: string | undefined; cursor?: string | undefined },
  ): Promise<CrmTimelineResponse> {
    const access = await this.access.begin(ctx);
    const siteIds = await this.people.readSites(access);
    const person = await this.personIn(access, siteIds, rawId);
    const types = parseTypes(query.type);
    const cursor = query.cursor ? decodeCursor(query.cursor) : null;
    const ref = { id: person.id, displayName: person.displayName };
    const scope: Scope = {
      siteId: person.siteId,
      siteKey: this.siteKey(access, person.siteId),
      crm: {
        OR: [{ personId: person.id }, { fromPersonId: person.id }, { toPersonId: person.id }],
      },
      personOf: new Map(person.leads.map((l) => [l.id, ref])),
      company: person.company,
      mail: { personId: person.id },
      mailPeople: [ref],
    };
    const page = await this.page(access, scope, types, cursor);
    await access.audit(access.db({ siteIds: [person.siteId], includePlatform: false }), {
      action: "crm.person_timeline_viewed",
      resourceType: "crm_person",
      resourceId: person.id,
      siteId: person.siteId,
      permission: CRM_READ,
      metadata: {
        count: page.items.length,
        types,
        paged: cursor !== null,
        accessAssignmentIds: access.grantRefs(CRM_READ, [person.siteId]),
      },
    });
    return {
      ...page,
      types,
      canManage: this.people.canManage(access, person.siteId),
      people: [],
      company: person.company,
    };
  }

  // --- CRM-5: the latest activity of whole sites (dashboard) -----------------------------------

  /**
   * The newest `limit` entries of the given sites: every CRM history row and every lead entry
   * (lead history, contact-form messages, document requests), newest first. The caller reads
   * people there (crm:read and lead:read) and audits its own view.
   */
  async siteFeed(
    access: StaffAccess,
    siteIds: readonly string[],
    limit: number,
  ): Promise<CrmTimelineItem[]> {
    const pages = await Promise.all(
      siteIds.map((siteId) =>
        this.page(
          access,
          {
            siteId,
            siteKey: this.siteKey(access, siteId),
            crm: {},
            personOf: new Map(),
            company: null,
            allLeads: true,
          },
          [],
          null,
        ),
      ),
    );
    return pages
      .flatMap((p) => p.items)
      .sort((a, b) => b.at.localeCompare(a.at) || (a.key < b.key ? 1 : -1))
      .slice(0, limit);
  }

  // --- one page --------------------------------------------------------------------------------

  private async page(
    access: StaffAccess,
    scope: Scope,
    types: readonly CrmTimelineType[],
    cursor: Cursor | null,
  ): Promise<{ items: CrmTimelineItem[]; nextCursor: string | null }> {
    const all = types.length === 0;
    const wants = (t: CrmTimelineType) => all || types.includes(t);
    const crmKinds = CRM_TIMELINE_TYPES.filter(wants).flatMap((t) => CRM_KINDS_OF[t] ?? []);
    const leadKinds = CRM_TIMELINE_TYPES.filter(wants).flatMap((t) => LEAD_KINDS_OF[t] ?? []);
    const channels = CRM_TIMELINE_TYPES.filter(wants).flatMap((t) =>
      CHANNEL_OF[t] ? [CHANNEL_OF[t]] : [],
    );
    const { siteId } = scope;
    const leadIds = [...scope.personOf.keys()];
    const allLeads = scope.allLeads === true;
    const inLeads = allLeads ? { siteId } : { siteId, leadId: { in: leadIds } };
    const anyLeads = allLeads || leadIds.length > 0;
    const take = PAGE + 1;
    const desc = (column: string) => [{ [column]: "desc" as const }, { id: "desc" as const }];
    // CRM-6: synchronised e-mails (the module's permission is refused by `decide` while it is off).
    const mailWhere =
      wants("EMAIL") && scope.mail && access.allows("email:read", { scope: "site", siteId })
        ? scope.mail
        : null;

    const read = await access.crmData({ siteIds: [siteId], includePlatform: false }, async (tx) => {
      const none = Promise.resolve([]);
      // DP-468: downloads have no lead column; the person's / company's leads give their requests.
      const downloadRequestIds =
        anyLeads && !allLeads && wants("DOCUMENT_DOWNLOAD")
          ? (
              await tx.leadDocumentRequest.findMany({
                where: inLeads,
                select: { id: true },
              })
            ).map((r) => r.id)
          : [];
      const [crmRows, crmContacts, leadRows, leadContacts, messages, requests, mails, downloads] =
        await Promise.all([
          crmKinds.length
            ? tx.crmActivity.findMany({
                where: {
                  siteId,
                  AND: [
                    scope.crm,
                    { kind: { in: crmKinds } },
                    olderThan(cursor, "crm", "createdAt"),
                  ],
                },
                orderBy: desc("createdAt"),
                take,
              })
            : none,
          channels.length
            ? tx.crmActivity.findMany({
                where: {
                  siteId,
                  AND: [
                    scope.crm,
                    { kind: "CONTACT", contactChannel: { in: channels } },
                    olderThan(cursor, "crm", "occurredAt"),
                  ],
                },
                orderBy: desc("occurredAt"),
                take,
              })
            : none,
          anyLeads && leadKinds.length
            ? tx.leadActivity.findMany({
                where: {
                  ...inLeads,
                  kind: { in: leadKinds },
                  ...olderThan(cursor, "lead", "createdAt"),
                },
                orderBy: desc("createdAt"),
                take,
              })
            : none,
          anyLeads && channels.length
            ? tx.leadActivity.findMany({
                where: {
                  ...inLeads,
                  kind: "CONTACT",
                  contactChannel: { in: channels },
                  ...olderThan(cursor, "lead", "contactedAt"),
                },
                orderBy: desc("contactedAt"),
                take,
              })
            : none,
          anyLeads && wants("FORM_MESSAGE")
            ? tx.leadContactMessage.findMany({
                where: { ...inLeads, ...olderThan(cursor, "form", "createdAt") },
                orderBy: desc("createdAt"),
                take,
                select: {
                  id: true,
                  leadId: true,
                  createdAt: true,
                  subject: true,
                  message: true,
                  phone: true,
                  redactedAt: true,
                },
              })
            : none,
          anyLeads && wants("DOCUMENT_REQUEST")
            ? tx.leadDocumentRequest.findMany({
                // DP-466: a member download's request is shown as its download (DP-468).
                where: {
                  ...inLeads,
                  channel: "VISITOR",
                  ...olderThan(cursor, "document", "createdAt"),
                },
                orderBy: desc("createdAt"),
                take,
                select: {
                  id: true,
                  leadId: true,
                  createdAt: true,
                  productId: true,
                  documentId: true,
                },
              })
            : none,
          mailWhere
            ? tx.crmEmailMessage.findMany({
                where: {
                  siteId,
                  links: { some: { confirmed: true, ...mailWhere } },
                  ...olderThan(cursor, "mail", "sentAt"),
                },
                orderBy: desc("sentAt"),
                take,
                select: {
                  id: true,
                  threadKey: true,
                  subject: true,
                  fromAddress: true,
                  toAddresses: true,
                  ccAddresses: true,
                  sentAt: true,
                  bodyText: true,
                  attachments: true,
                  duplicateOfActivityId: true,
                  mailboxes: { select: { direction: true }, take: 1 },
                  sentFromCrm: true,
                  links: {
                    where: { confirmed: true, personId: { not: null } },
                    select: { personId: true },
                  },
                },
              })
            : Promise.resolve([]),
          anyLeads && wants("DOCUMENT_DOWNLOAD") && (allLeads || downloadRequestIds.length > 0)
            ? tx.leadDocumentDownload.findMany({
                where: {
                  siteId,
                  ...(allLeads ? {} : { requestId: { in: downloadRequestIds } }),
                  ...olderThan(cursor, "download", "deliveredAt"),
                },
                orderBy: desc("deliveredAt"),
                take,
                select: { id: true, requestId: true, deliveredAt: true, channel: true },
              })
            : Promise.resolve([]),
        ]);

      // The page: the newest PAGE rows of all sources together.
      type Raw = { source: Source; at: Date; id: string; key: string };
      const raws: Raw[] = [
        ...[...crmRows, ...crmContacts].map((r) => ({
          source: "crm" as const,
          at: r.kind === "CONTACT" ? (r.occurredAt ?? r.createdAt) : r.createdAt,
          id: r.id,
          key: `crm:${r.id}`,
        })),
        ...[...leadRows, ...leadContacts].map((r) => ({
          source: "lead" as const,
          at: r.kind === "CONTACT" ? (r.contactedAt ?? r.createdAt) : r.createdAt,
          id: r.id,
          key: `lead:${r.id}`,
        })),
        ...messages.map((r) => ({
          source: "form" as const,
          at: r.createdAt,
          id: r.id,
          key: `form:${r.id}`,
        })),
        ...requests.map((r) => ({
          source: "document" as const,
          at: r.createdAt,
          id: r.id,
          key: `document:${r.id}`,
        })),
        ...mails.map((r) => ({
          source: "mail" as const,
          at: r.sentAt,
          id: r.id,
          key: `mail:${r.id}`,
        })),
        ...downloads.map((r) => ({
          source: "download" as const,
          at: r.deliveredAt,
          id: r.id,
          key: `download:${r.id}`,
        })),
      ].sort((a, b) => b.at.getTime() - a.at.getTime() || (a.key < b.key ? 1 : -1));
      const pageRaws = raws.slice(0, PAGE);
      const more = raws.length > PAGE;
      const keys = new Set(pageRaws.map((r) => r.key));
      const crmPage = [...crmRows, ...crmContacts].filter((r) => keys.has(`crm:${r.id}`));
      const leadPage = [...leadRows, ...leadContacts].filter((r) => keys.has(`lead:${r.id}`));
      const messagePage = messages.filter((r) => keys.has(`form:${r.id}`));
      const requestPage = requests.filter((r) => keys.has(`document:${r.id}`));
      const mailPage = mails.filter((r) => keys.has(`mail:${r.id}`));
      const downloadPage = downloads.filter((r) => keys.has(`download:${r.id}`));
      // DP-468: the request of each download on the page (lead, product, document, reference).
      const downloadRequests = downloadPage.length
        ? await tx.leadDocumentRequest.findMany({
            where: { siteId, id: { in: [...new Set(downloadPage.map((d) => d.requestId))] } },
            select: {
              id: true,
              leadId: true,
              productId: true,
              documentId: true,
              revisionId: true,
              reference: true,
              membershipId: true,
            },
          })
        : [];

      // One event, one entry: a person added to a company with their lead.
      const added = crmPage.filter(
        (r) =>
          (r.kind === "PERSON_COMPANY_CHANGED" && r.fromCompanyId === null && r.toCompanyId) ||
          (r.kind === "LEAD_PERSON_CHANGED" && r.fromPersonId === null && r.personId),
      );
      const partners = added.length
        ? await tx.crmActivity.findMany({
            where: {
              siteId,
              AND: [
                scope.crm,
                {
                  OR: added.map((r) =>
                    r.kind === "PERSON_COMPANY_CHANGED"
                      ? {
                          kind: "LEAD_PERSON_CHANGED" as const,
                          personId: r.personId,
                          actorUserId: r.actorUserId,
                          createdAt: r.createdAt,
                          fromPersonId: null,
                        }
                      : {
                          kind: "PERSON_COMPANY_CHANGED" as const,
                          personId: r.personId,
                          actorUserId: r.actorUserId,
                          createdAt: r.createdAt,
                          fromCompanyId: null,
                          toCompanyId: { not: null },
                        },
                  ),
                },
              ],
            },
            select: {
              id: true,
              kind: true,
              personId: true,
              actorUserId: true,
              createdAt: true,
              leadId: true,
            },
          })
        : [];
      const partnerKey = (kind: string, personId: string | null, actor: string, at: Date) =>
        `${kind}|${personId}|${actor}|${at.toISOString()}`;
      const partnerOf = new Map(
        partners.map((p) => [partnerKey(p.kind, p.personId, p.actorUserId, p.createdAt), p]),
      );

      // Names and labels for the page.
      const crmPersonIds = crmPage.flatMap((r) => [r.personId, r.fromPersonId, r.toPersonId]);
      const personIds = [...new Set(crmPersonIds.filter(Boolean))] as string[];
      const persons: PersonRow[] = personIds.length
        ? await tx.crmPerson.findMany({
            where: { siteId, id: { in: personIds } },
            select: PERSON_SELECT,
          })
        : [];
      const loaded = await this.people.loadPeople(tx, [siteId], persons);
      const companyIds = [
        ...new Set(
          crmPage.flatMap((r) => [r.companyId, r.fromCompanyId, r.toCompanyId]).filter(Boolean),
        ),
      ] as string[];
      const companies = companyIds.length
        ? await tx.crmCompany.findMany({
            where: { siteId, id: { in: companyIds } },
            select: { id: true, name: true },
          })
        : [];
      const pageLeadIds = [
        ...new Set(
          [
            ...crmPage.map((r) => r.leadId),
            ...partners.map((p) => p.leadId),
            ...[...leadPage, ...messagePage, ...requestPage, ...downloadRequests].map(
              (r) => r.leadId,
            ),
          ].filter(Boolean),
        ),
      ] as string[];
      const leads = pageLeadIds.length
        ? await tx.lead.findMany({
            where: { siteId, id: { in: pageLeadIds } },
            select: { id: true, fullName: true, email: true, anonymisedAt: true },
          })
        : [];
      // CRM-5 (dashboard): the person and company of each lead on the page.
      const leadPeople = new Map<string, { person: PersonRef; company: CrmCompanyRef | null }>();
      if (allLeads && pageLeadIds.length) {
        const links = await tx.crmPersonLead.findMany({
          where: { siteId, leadId: { in: pageLeadIds } },
          select: { leadId: true, personId: true },
        });
        const owners: PersonRow[] = links.length
          ? await tx.crmPerson.findMany({
              where: { siteId, id: { in: [...new Set(links.map((l) => l.personId))] } },
              select: PERSON_SELECT,
            })
          : [];
        const byId = new Map(
          (await this.people.loadPeople(tx, [siteId], owners)).map((p) => [p.id, p]),
        );
        for (const l of links) {
          const p = byId.get(l.personId);
          if (p) {
            leadPeople.set(l.leadId, {
              person: { id: p.id, displayName: p.displayName },
              company: p.company,
            });
          }
        }
      }
      return {
        leadPeople,
        crmPage,
        leadRows: leadPage,
        messages: messagePage,
        requests: requestPage,
        mails: mailPage,
        downloads: downloadPage,
        downloadRequests,
        pageRaws,
        more,
        partnerOf,
        partnerKey,
        people: loaded,
        companies,
        leads,
      };
    });

    // Products and documents of the requests (catalogue data, outside the lead context).
    const db = access.db({ siteIds: [siteId], includePlatform: false });
    const catalogueOf = [...read.requests, ...read.downloadRequests];
    const [products, documents, downloadRevisions] = await Promise.all([
      catalogueOf.length
        ? db.product.findMany({
            where: { id: { in: [...new Set(catalogueOf.map((r) => r.productId))] } },
            select: { id: true, code: true, name: true },
          })
        : Promise.resolve([]),
      catalogueOf.length
        ? db.productDocument.findMany({
            where: { id: { in: [...new Set(catalogueOf.map((r) => r.documentId))] } },
            select: { id: true, type: true, title: true },
          })
        : Promise.resolve([]),
      read.downloadRequests.length
        ? db.productDocumentRevision.findMany({
            where: { id: { in: [...new Set(read.downloadRequests.map((r) => r.revisionId))] } },
            select: { id: true, revisionNumber: true },
          })
        : Promise.resolve([]),
    ]);
    // DP-467: the CRM rows written by the system for a member (actor = the member's customer user).
    const crmActorIds = [...new Set(read.crmPage.map((r) => r.actorUserId))];
    const customerActors = new Set(
      crmActorIds.length
        ? (
            await db.user.findMany({
              where: { id: { in: crmActorIds }, kind: "CUSTOMER" },
              select: { id: true },
            })
          ).map((u) => u.id)
        : [],
    );
    const names = await access.staffNames(
      [
        ...read.crmPage.flatMap((r) => [r.actorUserId, r.fromOwnerUserId, r.toOwnerUserId]),
        ...read.leadRows.flatMap((r) => [r.actorUserId, r.fromAssigneeId, r.toAssigneeId]),
      ].filter(Boolean) as string[],
    );
    const staff = (id: string | null): CrmStaff | null =>
      id ? { id, displayName: names.get(id) ?? FORMER } : null;
    const personById = new Map(read.people.map((p) => [p.id, p]));
    const personRef = (id: string | null): PersonRef | null =>
      id ? { id, displayName: personById.get(id)?.displayName ?? null } : null;
    const companyById = new Map(read.companies.map((c) => [c.id, c]));
    const companyRef = (id: string | null): CrmCompanyRef | null =>
      id ? (companyById.get(id) ?? null) : null;
    const leadById = new Map(read.leads.map((l) => [l.id, l]));
    const leadRef = (id: string | null) => {
      if (!id) return null;
      const l = leadById.get(id);
      return { id, label: l && !l.anonymisedAt ? `${l.fullName} <${l.email}>` : null };
    };
    const productOf = new Map(products.map((p) => [p.id, p]));
    const documentOf = new Map(documents.map((d) => [d.id, d]));

    const base = {
      siteKey: scope.siteKey,
      channel: null,
      subject: null,
      body: null,
      email: null,
      phone: null,
      document: null,
      event: null,
      fromStatus: null,
      toStatus: null,
      fromStaff: null,
      toStaff: null,
      fromCompany: null,
      toCompany: null,
      fromPerson: null,
      toPerson: null,
      download: null,
    } satisfies Partial<CrmTimelineItem>;
    // A lead entry: the person of the lead, and the company of the timeline.
    const forLead = (leadId: string) =>
      allLeads
        ? {
            lead: leadRef(leadId),
            person: read.leadPeople.get(leadId)?.person ?? null,
            company: read.leadPeople.get(leadId)?.company ?? null,
          }
        : {
            lead: leadRef(leadId),
            person: scope.personOf.get(leadId) ?? null,
            company: scope.company,
          };

    const built = new Map<string, CrmTimelineItem | null>();
    for (const r of read.crmPage) {
      const key = `crm:${r.id}`;
      const common = {
        ...base,
        key,
        source: "crm" as const,
        id: r.id,
        at: (r.kind === "CONTACT" ? (r.occurredAt ?? r.createdAt) : r.createdAt).toISOString(),
        company: companyRef(r.companyId),
        person: personRef(r.personId),
        lead: leadRef(r.leadId),
        actor: staff(r.actorUserId),
      };
      switch (r.kind) {
        case "NOTE":
          built.set(key, { ...common, type: "NOTE", body: r.body });
          break;
        case "CONTACT": {
          const channel = r.contactChannel ?? "OTHER";
          built.set(key, {
            ...common,
            type: TYPE_OF_CHANNEL[channel],
            channel,
            subject: r.subject,
            body: r.emailBody ?? r.body,
            email:
              channel === "EMAIL" && r.emailDirection && r.emailFrom && r.emailTo
                ? { direction: r.emailDirection, from: r.emailFrom, to: r.emailTo }
                : null,
          });
          break;
        }
        case "COMPANY_CREATED":
          built.set(key, {
            ...common,
            type: "RELATION_CHANGE",
            event: "COMPANY_CREATED",
            toStaff: staff(r.toOwnerUserId),
          });
          break;
        case "PERSON_CREATED":
          // CRM-5: a person entered by hand (with the owner given at once).
          built.set(key, {
            ...common,
            type: "RELATION_CHANGE",
            event: "PERSON_CREATED",
            toStaff: staff(r.toOwnerUserId),
          });
          break;
        case "PERSON_OWNER_CHANGED":
          built.set(key, {
            ...common,
            type: "OWNER_CHANGE",
            event: "PERSON_OWNER",
            fromStaff: staff(r.fromOwnerUserId),
            toStaff: staff(r.toOwnerUserId),
          });
          break;
        case "COMPANY_OWNER_CHANGED":
          built.set(key, {
            ...common,
            type: "OWNER_CHANGE",
            event: "COMPANY_OWNER",
            fromStaff: staff(r.fromOwnerUserId),
            toStaff: staff(r.toOwnerUserId),
          });
          break;
        case "PERSON_COMPANY_CHANGED": {
          const partner =
            r.fromCompanyId === null
              ? read.partnerOf.get(
                  read.partnerKey("LEAD_PERSON_CHANGED", r.personId, r.actorUserId, r.createdAt),
                )
              : undefined;
          built.set(key, {
            ...common,
            type: "RELATION_CHANGE",
            event: partner ? "PERSON_ADDED" : "PERSON_COMPANY",
            company: companyRef(r.toCompanyId ?? r.fromCompanyId),
            lead: partner ? leadRef(partner.leadId) : null,
            fromCompany: companyRef(r.fromCompanyId),
            toCompany: companyRef(r.toCompanyId),
          });
          break;
        }
        case "LEAD_PERSON_CHANGED": {
          const merged =
            r.fromPersonId === null &&
            read.partnerOf.has(
              read.partnerKey("PERSON_COMPANY_CHANGED", r.personId, r.actorUserId, r.createdAt),
            );
          // DP-467: linked by the system for a verified member (no staff actor).
          const automatic = customerActors.has(r.actorUserId);
          built.set(
            key,
            merged
              ? null
              : {
                  ...common,
                  actor: automatic ? null : common.actor,
                  type: "RELATION_CHANGE",
                  event: automatic ? "LEAD_PERSON_AUTO" : "LEAD_PERSON",
                  fromPerson: personRef(r.fromPersonId),
                  toPerson: personRef(r.toPersonId),
                },
          );
          break;
        }
      }
    }
    for (const r of read.leadRows) {
      const key = `lead:${r.id}`;
      const common = {
        ...base,
        ...forLead(r.leadId),
        key,
        source: "lead" as const,
        id: r.id,
        at: (r.kind === "CONTACT" ? (r.contactedAt ?? r.createdAt) : r.createdAt).toISOString(),
        actor: staff(r.actorUserId),
      };
      switch (r.kind) {
        case "NOTE":
          built.set(key, { ...common, type: "NOTE", body: r.body });
          break;
        case "CONTACT": {
          const channel = r.contactChannel ?? "OTHER";
          built.set(key, { ...common, type: TYPE_OF_CHANNEL[channel], channel, body: r.body });
          break;
        }
        case "STATUS_CHANGED":
          built.set(key, {
            ...common,
            type: "STATUS_CHANGE",
            event: "LEAD_STATUS",
            fromStatus: r.fromStatus,
            toStatus: r.toStatus,
          });
          break;
        case "ASSIGNMENT_CHANGED":
          built.set(key, {
            ...common,
            type: "OWNER_CHANGE",
            event: "LEAD_ASSIGNEE",
            fromStaff: staff(r.fromAssigneeId),
            toStaff: staff(r.toAssigneeId),
          });
          break;
      }
    }
    for (const m of read.messages) {
      const key = `form:${m.id}`;
      const gone = Boolean(m.redactedAt) || Boolean(leadById.get(m.leadId)?.anonymisedAt);
      built.set(key, {
        ...base,
        ...forLead(m.leadId),
        key,
        source: "form",
        id: m.id,
        type: "FORM_MESSAGE",
        at: m.createdAt.toISOString(),
        actor: null,
        channel: null,
        subject: gone ? null : m.subject,
        body: gone ? null : m.message,
        phone: gone ? null : m.phone,
      });
    }
    for (const q of read.requests) {
      const key = `document:${q.id}`;
      const product = productOf.get(q.productId);
      const document = documentOf.get(q.documentId);
      built.set(key, {
        ...base,
        ...forLead(q.leadId),
        key,
        source: "document",
        id: q.id,
        type: "DOCUMENT_REQUEST",
        at: q.createdAt.toISOString(),
        actor: null,
        subject: document?.title ?? null,
        document: {
          title: document?.title ?? "",
          type: document?.type ?? "OTHER",
          product: { code: product?.code ?? "", name: product?.name ?? "" },
        },
      });
    }

    // DP-468: one entry per successful download (visitor grant or member).
    const downloadRequestOf = new Map(read.downloadRequests.map((r) => [r.id, r]));
    const revisionNumberOf = new Map(downloadRevisions.map((r) => [r.id, r.revisionNumber]));
    for (const d of read.downloads) {
      const key = `download:${d.id}`;
      const q = downloadRequestOf.get(d.requestId);
      if (!q) {
        built.set(key, null);
        continue;
      }
      const product = productOf.get(q.productId);
      const document = documentOf.get(q.documentId);
      const reference =
        d.channel === "MEMBER"
          ? q.membershipId
            ? memberReference(q.membershipId)
            : null
          : q.reference;
      built.set(key, {
        ...base,
        ...forLead(q.leadId),
        key,
        source: "download",
        id: d.id,
        type: "DOCUMENT_DOWNLOAD",
        at: d.deliveredAt.toISOString(),
        actor: null,
        subject: document?.title ?? null,
        document: {
          title: document?.title ?? "",
          type: document?.type ?? "OTHER",
          product: { code: product?.code ?? "", name: product?.name ?? "" },
        },
        download: {
          channel: d.channel,
          reference,
          revisionNumber: revisionNumberOf.get(q.revisionId) ?? null,
        },
      });
    }

    // CRM-6: synchronised e-mails (read-only; no staff member wrote them).
    const scopePeople = new Map<string, PersonRef>();
    for (const p of scope.mailPeople ?? []) scopePeople.set(p.id, p);
    for (const m of read.mails) {
      const key = `mail:${m.id}`;
      const personId = m.links.map((l) => l.personId).find((id) => id && scopePeople.has(id));
      const attachments = Array.isArray(m.attachments) ? m.attachments.length : 0;
      built.set(key, {
        ...base,
        key,
        source: "mail",
        id: m.id,
        type: "EMAIL",
        at: m.sentAt.toISOString(),
        company: scope.company,
        person: personId ? (scopePeople.get(personId) ?? null) : null,
        lead: null,
        actor: null,
        channel: "EMAIL",
        subject: m.subject,
        body: m.bodyText.length > MAIL_BODY_MAX ? snippet(m.bodyText, MAIL_BODY_MAX) : m.bodyText,
        email: {
          direction: m.mailboxes[0]?.direction ?? "INBOUND",
          from: m.fromAddress,
          to: [...m.toAddresses, ...m.ccAddresses].join(", "),
        },
        mail: {
          messageId: m.id,
          threadKey: m.threadKey,
          attachmentCount: attachments,
          possibleDuplicateOf: m.duplicateOfActivityId,
          sentFromCrm: m.sentFromCrm,
        },
      });
    }

    const items = read.pageRaws
      .map((r) => built.get(r.key) ?? null)
      .filter((i): i is CrmTimelineItem => i !== null);
    const last = read.pageRaws[read.pageRaws.length - 1];
    return { items, nextCursor: read.more && last ? encodeCursor(last.at, last.key) : null };
  }

  // --- logging an entry ------------------------------------------------------------------------

  private data(entry: CrmTimelineEntry) {
    if (entry.type === "NOTE") return { kind: "NOTE" as const, body: entry.body };
    const channel = CHANNEL_OF[entry.type] as LeadContactChannel;
    return {
      kind: "CONTACT" as const,
      contactChannel: channel,
      occurredAt: new Date(entry.occurredAt),
      subject: entry.subject,
      body: entry.body,
      ...(entry.type === "EMAIL"
        ? {
            body: null,
            emailDirection: entry.direction,
            emailFrom: entry.from,
            emailTo: entry.to,
            emailBody: entry.body,
          }
        : {}),
    };
  }

  private async add(
    access: StaffAccess,
    target: { type: "crm_company" | "crm_person"; id: string },
    siteId: string,
    companyId: string | null,
    personId: string | null,
    entry: CrmTimelineEntry,
  ): Promise<CrmTimelineEntryResponse> {
    const id = await this.people.write(access, target, siteId, async (tx) => {
      const row = await tx.crmActivity.create({
        data: { siteId, companyId, personId, actorUserId: access.userId, ...this.data(entry) },
        select: { id: true },
      });
      await access.audit(tx, {
        action: "crm.timeline_entry_added",
        resourceType: target.type,
        resourceId: target.id,
        siteId,
        permission: CRM_MANAGE,
        metadata: {
          // Never the subject, the addresses or the text.
          activityId: row.id,
          type: entry.type,
          companyId,
          personId,
          ...(entry.type === "EMAIL" ? { direction: entry.direction } : {}),
          length: entry.body?.length ?? 0,
          accessAssignmentIds: access.grantRefs(CRM_MANAGE, [siteId]),
        },
      });
      return row.id;
    });
    return { id };
  }

  async addCompanyEntry(
    ctx: RequestContext,
    rawId: string,
    body: unknown,
  ): Promise<CrmTimelineEntryResponse> {
    const access = await this.access.begin(ctx);
    const siteIds = await this.people.manageSites(access);
    const company = await this.people.companyIn(access, siteIds, rawId);
    const entry = parseBody(CrmTimelineEntryInputSchema, body);
    if (entry.personId) {
      // A person of this company (shown through their leads), or nothing.
      const { people } = await this.companyScope(access, company);
      if (!people.some((p) => p.id === entry.personId)) throw invalid("personId", "not_here");
    }
    return this.add(
      access,
      { type: "crm_company", id: company.id },
      company.siteId,
      company.id,
      entry.personId,
      entry,
    );
  }

  async addPersonEntry(
    ctx: RequestContext,
    rawId: string,
    body: unknown,
  ): Promise<CrmTimelineEntryResponse> {
    const access = await this.access.begin(ctx);
    const siteIds = await this.people.manageSites(access);
    const person = await this.personIn(access, siteIds, rawId);
    const entry = parseBody(CrmTimelineEntryInputSchema, body);
    // The person is the subject; their current company is named with it.
    if (entry.personId && entry.personId !== person.id) throw invalid("personId");
    return this.add(
      access,
      { type: "crm_person", id: person.id },
      person.siteId,
      person.company?.id ?? null,
      person.id,
      entry,
    );
  }
}
