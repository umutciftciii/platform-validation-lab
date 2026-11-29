/**
 * CRM R1 (DP-351, ADR-032 D16): meetings planned in the CRM and the CRM calendar.
 *
 * - Reading needs crm:read and lead:read on the site (people are named through their leads, as in
 *   the contact history); planning, changing, completing and cancelling crm:manage and lead:read.
 *   Row-level security and the guard trigger decide again (actor = the session's user, the
 *   responsible staff member holds crm:manage, a final meeting never changes).
 * - A meeting is with a company and/or people of the same site (at least one). People of another
 *   site, or people the caller cannot see, are refused as `not_here`.
 * - Overlap: another PLANNED meeting of the site at an overlapping time with the same responsible
 *   staff member or one of the same people. Saving answers 409 `meeting_conflict` unless the
 *   caller sent `allowConflict` (after the warning); `conflicts()` names them.
 * - Completing writes the logged MEETING entry (CRM-4 "CrmActivity" CONTACT) in the same
 *   transaction: on the company (with the one person of the meeting who works there, if exactly
 *   one), or — a meeting with people only — on each person (with their current company). Its
 *   time is the start, or now when completed before the start (the history takes no future).
 * - Audit events carry ids, counts and times only — never titles, places, links or notes.
 */
import { Inject, Injectable } from "@nestjs/common";
import {
  CRM_CALENDAR_MAX,
  CRM_CALENDAR_RANGE_DAYS,
  CRM_UPCOMING_MAX,
  CrmMeetingCancelInputSchema,
  CrmMeetingCompleteInputSchema,
  CrmMeetingCreateInputSchema,
  CrmMeetingUpdateInputSchema,
  UuidSchema,
  type CrmMeeting,
  type CrmMeetingConflictsResponse,
  type CrmMeetingCreate,
  type CrmMeetingListResponse,
  type CrmMeetingResponse,
  type CrmMeetingStatus,
  type CrmMeetingUpdate,
} from "@dream/contracts";
import { ApiError, parseBody } from "../iam/http/api-error.js";
import type { RequestContext } from "../iam/http/request-context.js";
import type { SiteScopedClient } from "../iam/site-scope.js";
import { StaffAccessService, type StaffAccess } from "../iam/staff/access.js";
import { CRM_MANAGE, CRM_READ } from "./crm-companies.service.js";
import { CrmPeopleService, PERSON_SELECT, type PersonRow } from "./crm-people.service.js";

const FORMER = "Former staff member";
const DAY = 86_400_000;

const invalid = (path: string, rule = "invalid") =>
  new ApiError("VALIDATION_FAILED", [{ path, rule }]);
const conflict = (rule: string, path = "meeting") =>
  new ApiError("CONFLICT_STATE", [{ path, rule }]);

const MEETING_SELECT = {
  id: true,
  siteId: true,
  companyId: true,
  title: true,
  description: true,
  startsAt: true,
  endsAt: true,
  location: true,
  onlineUrl: true,
  ownerUserId: true,
  reminderMinutes: true,
  status: true,
  notes: true,
  cancelReason: true,
  completedAt: true,
  cancelledAt: true,
  activityId: true,
  version: true,
  createdById: true,
  createdAt: true,
  updatedAt: true,
  people: { select: { personId: true } },
} as const;

interface MeetingRow {
  id: string;
  siteId: string;
  companyId: string | null;
  title: string;
  description: string | null;
  startsAt: Date;
  endsAt: Date;
  location: string | null;
  onlineUrl: string | null;
  ownerUserId: string;
  reminderMinutes: number | null;
  status: CrmMeetingStatus;
  notes: string | null;
  cancelReason: string | null;
  completedAt: Date | null;
  cancelledAt: Date | null;
  activityId: string | null;
  version: number;
  createdById: string;
  createdAt: Date;
  updatedAt: Date;
  people: { personId: string }[];
}

type PersonRef = { id: string; displayName: string | null };

export interface CrmMeetingListQuery {
  from?: string | undefined;
  to?: string | undefined;
  upcoming?: string | undefined;
  past?: string | undefined;
  status?: string | undefined;
  ownerUserId?: string | undefined;
  companyId?: string | undefined;
  personId?: string | undefined;
  siteId?: string | undefined;
}

function parseInstant(raw: string | undefined, path: string): Date | null {
  if (raw === undefined) return null;
  const ms = Date.parse(raw);
  if (!/^\d{4}-\d{2}-\d{2}T/.test(raw) || Number.isNaN(ms)) throw invalid(path);
  return new Date(ms);
}

function parseUuid(raw: string | undefined, path: string): string | null {
  if (raw === undefined) return null;
  if (!UuidSchema.safeParse(raw).success) throw invalid(path);
  return raw.toLowerCase();
}

function parseStatuses(raw: string | undefined): CrmMeetingStatus[] {
  if (raw === undefined) return [];
  const out = new Set<CrmMeetingStatus>();
  for (const part of raw.split(",")) {
    if (part !== "PLANNED" && part !== "COMPLETED" && part !== "CANCELLED") throw invalid("status");
    out.add(part);
  }
  return [...out];
}

@Injectable()
export class CrmMeetingsService {
  constructor(
    @Inject(StaffAccessService) private readonly access: StaffAccessService,
    @Inject(CrmPeopleService) private readonly people: CrmPeopleService,
  ) {}

  private site(access: StaffAccess, siteId: string) {
    const s = access.sites.find((x) => x.id === siteId);
    return { id: siteId, key: s?.key ?? ("BV" as const), name: s?.name ?? "" };
  }

  // --- reading ---------------------------------------------------------------------------------

  /** People (shown ones only) and staff names of a set of meetings. */
  private async refs(
    access: StaffAccess,
    tx: SiteScopedClient,
    rows: readonly MeetingRow[],
  ): Promise<{
    people: Map<string, PersonRef>;
    companies: Map<string, { id: string; name: string }>;
    names: Map<string, string>;
    eligible: Map<string, Set<string>>;
  }> {
    const siteIds = [...new Set(rows.map((r) => r.siteId))];
    const personIds = [...new Set(rows.flatMap((r) => r.people.map((p) => p.personId)))];
    const companyIds = [...new Set(rows.map((r) => r.companyId).filter(Boolean))] as string[];
    const persons: PersonRow[] = personIds.length
      ? await tx.crmPerson.findMany({
          where: { siteId: { in: siteIds }, id: { in: personIds } },
          select: PERSON_SELECT,
        })
      : [];
    const shown = await this.people.loadPeople(tx, siteIds, persons);
    const companies = companyIds.length
      ? await tx.crmCompany.findMany({
          where: { siteId: { in: siteIds }, id: { in: companyIds } },
          select: { id: true, name: true },
        })
      : [];
    const staffIds = rows.flatMap((r) => [r.ownerUserId, r.createdById]);
    const [names, bySite] = await Promise.all([
      access.staffNames(staffIds),
      siteIds.length ? access.crmOwners(siteIds) : Promise.resolve(new Map()),
    ]);
    return {
      people: new Map(shown.map((p) => [p.id, { id: p.id, displayName: p.displayName }])),
      companies: new Map(companies.map((c) => [c.id, c])),
      names,
      eligible: new Map(
        [...bySite].map(([siteId, list]) => [
          siteId as string,
          new Set((list as { id: string }[]).map((u) => u.id)),
        ]),
      ),
    };
  }

  private view(
    access: StaffAccess,
    row: MeetingRow,
    refs: Awaited<ReturnType<CrmMeetingsService["refs"]>>,
  ): CrmMeeting {
    const name = (id: string) => refs.names.get(id) ?? FORMER;
    return {
      id: row.id,
      site: this.site(access, row.siteId),
      title: row.title,
      description: row.description,
      startsAt: row.startsAt.toISOString(),
      endsAt: row.endsAt.toISOString(),
      location: row.location,
      onlineUrl: row.onlineUrl,
      status: row.status,
      owner: {
        id: row.ownerUserId,
        displayName: name(row.ownerUserId),
        active: refs.eligible.get(row.siteId)?.has(row.ownerUserId) ?? false,
      },
      company: row.companyId ? (refs.companies.get(row.companyId) ?? null) : null,
      people: row.people
        .map((p) => refs.people.get(p.personId))
        .filter((p): p is PersonRef => p !== undefined)
        .sort((a, b) => (a.displayName ?? "").localeCompare(b.displayName ?? "")),
      reminderMinutes: row.reminderMinutes,
      remindAt:
        row.reminderMinutes === null
          ? null
          : new Date(row.startsAt.getTime() - row.reminderMinutes * 60_000).toISOString(),
      notes: row.notes,
      cancelReason: row.cancelReason,
      completedAt: row.completedAt?.toISOString() ?? null,
      cancelledAt: row.cancelledAt?.toISOString() ?? null,
      activityId: row.activityId,
      createdBy: { id: row.createdById, displayName: name(row.createdById) },
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      version: row.version,
      canManage: this.people.canManage(access, row.siteId),
    };
  }

  private async sitesBlock(access: StaffAccess, siteIds: readonly string[]) {
    const manage = siteIds.filter((s) => this.people.canManage(access, s));
    const bySite = manage.length ? await access.crmOwners(manage) : new Map();
    return siteIds.map((id) => ({
      site: this.site(access, id),
      canManage: manage.includes(id),
      owners: ((bySite.get(id) ?? []) as { id: string; displayName: string }[]).map((u) => ({
        id: u.id,
        displayName: u.displayName,
      })),
    }));
  }

  /**
   * The calendar: meetings starting in [from, to) (at most 45 days), the upcoming planned
   * meetings (`upcoming=1`: not yet ended, soonest first) or the earlier ones (`past=1`: ended,
   * held or cancelled, newest first; a profile's list). Filters: status, responsible staff
   * member, company (its own meetings and those with its people), person, site.
   */
  async list(ctx: RequestContext, query: CrmMeetingListQuery): Promise<CrmMeetingListResponse> {
    const access = await this.access.begin(ctx);
    let siteIds = await this.people.readSites(access);
    const siteFilter = parseUuid(query.siteId, "siteId");
    if (siteFilter) siteIds = siteIds.filter((s) => s === siteFilter);
    const statuses = parseStatuses(query.status);
    const ownerUserId = parseUuid(query.ownerUserId, "ownerUserId");
    const companyId = parseUuid(query.companyId, "companyId");
    const personId = parseUuid(query.personId, "personId");
    const upcoming = query.upcoming === "1";
    const past = !upcoming && query.past === "1";
    const short = upcoming || past;
    const from = parseInstant(query.from, "from");
    const to = parseInstant(query.to, "to");
    if (!short) {
      if (!from || !to) throw invalid(from ? "to" : "from", "required");
      if (to <= from || to.getTime() - from.getTime() > CRM_CALENDAR_RANGE_DAYS * DAY) {
        throw invalid("to", "range");
      }
    }
    const now = new Date();
    const read = siteIds.length
      ? await access.crmData({ siteIds, includePlatform: false }, async (tx) => {
          // A company's meetings: its own and those with the people who work there now.
          const companyPeople = companyId
            ? (
                await tx.crmPerson.findMany({
                  where: { siteId: { in: siteIds }, companyId },
                  select: { id: true },
                })
              ).map((p) => p.id)
            : [];
          const rows: MeetingRow[] = await tx.crmMeeting.findMany({
            where: {
              siteId: { in: siteIds },
              ...(upcoming
                ? { status: "PLANNED", endsAt: { gte: now } }
                : past
                  ? {
                      OR: [{ status: { in: ["COMPLETED", "CANCELLED"] } }, { endsAt: { lt: now } }],
                      ...(statuses.length ? { status: { in: statuses } } : {}),
                    }
                  : {
                      startsAt: { lt: to as Date },
                      endsAt: { gt: from as Date },
                      ...(statuses.length ? { status: { in: statuses } } : {}),
                    }),
              ...(ownerUserId ? { ownerUserId } : {}),
              ...(personId ? { people: { some: { personId } } } : {}),
              ...(companyId
                ? {
                    AND: [
                      {
                        OR: [
                          { companyId },
                          ...(companyPeople.length
                            ? [{ people: { some: { personId: { in: companyPeople } } } }]
                            : []),
                        ],
                      },
                    ],
                  }
                : {}),
            },
            select: MEETING_SELECT,
            orderBy: past
              ? [{ startsAt: "desc" }, { id: "desc" }]
              : [{ startsAt: "asc" }, { id: "asc" }],
            take: (short ? CRM_UPCOMING_MAX : CRM_CALENDAR_MAX) + 1,
          });
          const page = rows.slice(0, short ? CRM_UPCOMING_MAX : CRM_CALENDAR_MAX);
          return { page, more: rows.length > page.length, refs: await this.refs(access, tx, page) };
        })
      : { page: [], more: false, refs: null };
    if (siteIds.length) {
      await access.audit(
        siteIds.length === 1
          ? access.db({ siteIds, includePlatform: false })
          : access.db({ siteIds, includePlatform: true }),
        {
          action: "crm.calendar_viewed",
          resourceType: "crm_meeting",
          resourceId: null,
          siteId: siteIds.length === 1 ? siteIds[0]! : null,
          permission: CRM_READ,
          metadata: {
            count: read.page.length,
            upcoming,
            past,
            ...(short ? {} : { from: from!.toISOString(), to: to!.toISOString() }),
            statuses,
            ownerUserId,
            companyId,
            personId,
            accessAssignmentIds: access.grantRefs(CRM_READ, siteIds),
          },
        },
      );
    }
    return {
      meetings: read.refs ? read.page.map((r) => this.view(access, r, read.refs!)) : [],
      truncated: read.more,
      sites: await this.sitesBlock(access, siteIds),
    };
  }

  /**
   * CRM R4 (ADR-032 D19): meetings of the agenda (CRM overview) — not cancelled, starting in
   * [from, to), soonest first, at most `take`, with how many match. The caller audits the agenda.
   */
  async agenda(
    access: StaffAccess,
    siteIds: readonly string[],
    range: { from: Date; to: Date; plannedOnly: boolean },
    take: number,
  ): Promise<{ meetings: CrmMeeting[]; total: number }> {
    if (siteIds.length === 0) return { meetings: [], total: 0 };
    return access.crmData({ siteIds: [...siteIds], includePlatform: false }, async (tx) => {
      const where = {
        siteId: { in: [...siteIds] },
        status: range.plannedOnly
          ? ("PLANNED" as const)
          : { in: ["PLANNED", "COMPLETED"] as CrmMeetingStatus[] },
        startsAt: { gte: range.from, lt: range.to },
      };
      const [rows, total] = await Promise.all([
        tx.crmMeeting.findMany({
          where,
          select: MEETING_SELECT,
          orderBy: [{ startsAt: "asc" }, { id: "asc" }],
          take,
        }) as Promise<MeetingRow[]>,
        tx.crmMeeting.count({ where }),
      ]);
      const refs = await this.refs(access, tx, rows);
      return { meetings: rows.map((r) => this.view(access, r, refs)), total };
    });
  }

  private async load(access: StaffAccess, siteIds: readonly string[], rawId: string) {
    const id = this.people.id(rawId);
    const found = siteIds.length
      ? await access.crmData({ siteIds: [...siteIds], includePlatform: false }, async (tx) => {
          const row: MeetingRow | null = await tx.crmMeeting.findFirst({
            where: { id, siteId: { in: [...siteIds] } },
            select: MEETING_SELECT,
          });
          return row ? { row, refs: await this.refs(access, tx, [row]) } : null;
        })
      : null;
    if (!found) return this.people.notFound(access, "crm_meeting", id);
    return found;
  }

  async one(ctx: RequestContext, rawId: string): Promise<CrmMeetingResponse> {
    const access = await this.access.begin(ctx);
    const siteIds = await this.people.readSites(access);
    const { row, refs } = await this.load(access, siteIds, rawId);
    await access.audit(access.db({ siteIds: [row.siteId], includePlatform: false }), {
      action: "crm.meeting_viewed",
      resourceType: "crm_meeting",
      resourceId: row.id,
      siteId: row.siteId,
      permission: CRM_READ,
      metadata: { accessAssignmentIds: access.grantRefs(CRM_READ, [row.siteId]) },
    });
    return { meeting: this.view(access, row, refs) };
  }

  // --- overlap ---------------------------------------------------------------------------------

  private async overlapping(
    tx: SiteScopedClient,
    siteId: string,
    input: { startsAt: string; endsAt: string; ownerUserId: string; personIds: string[] },
    exceptId: string | null,
  ): Promise<MeetingRow[]> {
    return tx.crmMeeting.findMany({
      where: {
        siteId,
        status: "PLANNED",
        startsAt: { lt: new Date(input.endsAt) },
        endsAt: { gt: new Date(input.startsAt) },
        ...(exceptId ? { id: { not: exceptId } } : {}),
        OR: [
          { ownerUserId: input.ownerUserId },
          ...(input.personIds.length
            ? [{ people: { some: { personId: { in: input.personIds } } } }]
            : []),
        ],
      },
      select: MEETING_SELECT,
      orderBy: [{ startsAt: "asc" }, { id: "asc" }],
      take: 20,
    });
  }

  /** Planned meetings that would overlap (the form's warning). */
  async conflicts(
    ctx: RequestContext,
    query: {
      siteId?: string | undefined;
      startsAt?: string | undefined;
      endsAt?: string | undefined;
      ownerUserId?: string | undefined;
      personIds?: string | undefined;
      exceptId?: string | undefined;
    },
  ): Promise<CrmMeetingConflictsResponse> {
    const access = await this.access.begin(ctx);
    const siteIds = await this.people.readSites(access);
    const siteId = parseUuid(query.siteId, "siteId");
    if (!siteId || !siteIds.includes(siteId)) throw invalid("siteId");
    const startsAt = parseInstant(query.startsAt, "startsAt");
    const endsAt = parseInstant(query.endsAt, "endsAt");
    if (!startsAt || !endsAt || endsAt <= startsAt) throw invalid("endsAt");
    const ownerUserId = parseUuid(query.ownerUserId, "ownerUserId");
    if (!ownerUserId) throw invalid("ownerUserId", "required");
    const personIds = (query.personIds ?? "")
      .split(",")
      .filter(Boolean)
      .slice(0, 20)
      .map((p) => {
        const id = parseUuid(p, "personIds");
        return id as string;
      });
    const exceptId = parseUuid(query.exceptId, "exceptId");
    const result = await access.crmData(
      { siteIds: [siteId], includePlatform: false },
      async (tx) => {
        const rows = await this.overlapping(
          tx,
          siteId,
          {
            startsAt: startsAt.toISOString(),
            endsAt: endsAt.toISOString(),
            ownerUserId,
            personIds,
          },
          exceptId,
        );
        return { rows, refs: await this.refs(access, tx, rows) };
      },
    );
    return {
      conflicts: result.rows.map((r) => ({
        id: r.id,
        title: r.title,
        startsAt: r.startsAt.toISOString(),
        endsAt: r.endsAt.toISOString(),
        owner: { id: r.ownerUserId, displayName: result.refs.names.get(r.ownerUserId) ?? FORMER },
        sameOwner: r.ownerUserId === ownerUserId,
        people: r.people
          .filter((p) => personIds.includes(p.personId))
          .map((p) => result.refs.people.get(p.personId))
          .filter((p): p is PersonRef => p !== undefined),
      })),
    };
  }

  // --- writing ---------------------------------------------------------------------------------

  private async manageSite(access: StaffAccess, siteId: string): Promise<void> {
    const sites = await this.people.manageSites(access);
    if (!sites.includes(siteId)) {
      await access.require(
        CRM_MANAGE,
        { scope: "site", siteId },
        { type: "crm_meeting", id: null },
      );
      throw invalid("siteId");
    }
  }

  /** The company and people exist on the site and are shown to the caller; the owner is eligible. */
  private async checkWith(
    access: StaffAccess,
    siteId: string,
    input: CrmMeetingCreate | CrmMeetingUpdate,
    meetingId: string | null,
  ): Promise<void> {
    const ok = await access.crmData({ siteIds: [siteId], includePlatform: false }, async (tx) => {
      if (input.companyId) {
        const c = await tx.crmCompany.findFirst({
          where: { siteId, id: input.companyId },
          select: { id: true },
        });
        if (!c) return "companyId";
      }
      if (input.personIds.length) {
        const persons: PersonRow[] = await tx.crmPerson.findMany({
          where: { siteId, id: { in: input.personIds } },
          select: PERSON_SELECT,
        });
        const shown = await this.people.loadPeople(tx, [siteId], persons);
        if (shown.length !== input.personIds.length) return "personIds";
      }
      return null;
    });
    if (ok) throw invalid(ok, "not_here");
    const eligible = (await access.crmOwners([siteId])).get(siteId) ?? [];
    if (!eligible.some((u) => u.id === input.ownerUserId)) {
      await access.denied(
        CRM_MANAGE,
        { type: "crm_meeting", id: meetingId },
        "owner_not_eligible",
        {
          scope: "site",
          siteId,
        },
      );
      throw invalid("ownerUserId", "owner_not_eligible");
    }
  }

  private fields(input: CrmMeetingCreate | CrmMeetingUpdate) {
    return {
      companyId: input.companyId,
      title: input.title,
      description: input.description,
      startsAt: new Date(input.startsAt),
      endsAt: new Date(input.endsAt),
      location: input.location,
      onlineUrl: input.onlineUrl,
      ownerUserId: input.ownerUserId,
      reminderMinutes: input.reminderMinutes,
    };
  }

  private auditFields(input: CrmMeetingCreate | CrmMeetingUpdate, conflicts: number) {
    // Never the title, description, place or link.
    return {
      startsAt: input.startsAt,
      endsAt: input.endsAt,
      ownerUserId: input.ownerUserId,
      companyId: input.companyId,
      personCount: input.personIds.length,
      reminderMinutes: input.reminderMinutes,
      online: input.onlineUrl !== null,
      overlaps: conflicts,
    };
  }

  private async reply(
    access: StaffAccess,
    siteId: string,
    id: string,
  ): Promise<CrmMeetingResponse> {
    const { row, refs } = await this.load(access, [siteId], id);
    return { meeting: this.view(access, row, refs) };
  }

  async create(ctx: RequestContext, body: unknown): Promise<CrmMeetingResponse> {
    const access = await this.access.begin(ctx);
    const input = parseBody(CrmMeetingCreateInputSchema, body);
    await this.manageSite(access, input.siteId);
    await this.checkWith(access, input.siteId, input, null);
    const target = { type: "crm_meeting", id: null };
    const id = await this.people.write(access, target, input.siteId, async (tx) => {
      const overlaps = await this.overlapping(tx, input.siteId, input, null);
      if (overlaps.length && !input.allowConflict) {
        throw conflict("meeting_conflict", "startsAt");
      }
      const row = await tx.crmMeeting.create({
        data: {
          siteId: input.siteId,
          createdById: access.userId,
          updatedById: access.userId,
          ...this.fields(input),
        },
        select: { id: true },
      });
      if (input.personIds.length) {
        await tx.crmMeetingPerson.createMany({
          data: input.personIds.map((personId) => ({
            meetingId: row.id,
            siteId: input.siteId,
            personId,
          })),
        });
      }
      await access.audit(tx, {
        action: "crm.meeting_created",
        resourceType: "crm_meeting",
        resourceId: row.id,
        siteId: input.siteId,
        permission: CRM_MANAGE,
        metadata: {
          ...this.auditFields(input, overlaps.length),
          accessAssignmentIds: access.grantRefs(CRM_MANAGE, [input.siteId]),
        },
      });
      return row.id;
    });
    return this.reply(access, input.siteId, id);
  }

  /** The planned meeting the caller may change (404 elsewhere, 409 `meeting_final` once final). */
  private async planned(access: StaffAccess, rawId: string) {
    const siteIds = await this.people.manageSites(access);
    const { row } = await this.load(access, siteIds, rawId);
    if (row.status !== "PLANNED") throw conflict("meeting_final", "status");
    return row;
  }

  private stale(row: { version: number }, version: number): void {
    if (row.version !== version) throw conflict("stale", "version");
  }

  async update(ctx: RequestContext, rawId: string, body: unknown): Promise<CrmMeetingResponse> {
    const access = await this.access.begin(ctx);
    const current = await this.planned(access, rawId);
    const input = parseBody(CrmMeetingUpdateInputSchema, body);
    this.stale(current, input.version);
    await this.checkWith(access, current.siteId, input, current.id);
    const siteId = current.siteId;
    await this.people.write(access, { type: "crm_meeting", id: current.id }, siteId, async (tx) => {
      const overlaps = await this.overlapping(tx, siteId, input, current.id);
      if (overlaps.length && !input.allowConflict) {
        throw conflict("meeting_conflict", "startsAt");
      }
      const res = await tx.crmMeeting.updateMany({
        where: { id: current.id, siteId, version: input.version, status: "PLANNED" },
        data: this.fields(input),
      });
      if (res.count !== 1) throw conflict("stale", "version");
      const before = new Set(current.people.map((p) => p.personId));
      const after = new Set(input.personIds);
      const removed = [...before].filter((p) => !after.has(p));
      const added = [...after].filter((p) => !before.has(p));
      if (removed.length) {
        await tx.crmMeetingPerson.deleteMany({
          where: { meetingId: current.id, siteId, personId: { in: removed } },
        });
      }
      if (added.length) {
        await tx.crmMeetingPerson.createMany({
          data: added.map((personId) => ({ meetingId: current.id, siteId, personId })),
        });
      }
      await access.audit(tx, {
        action: "crm.meeting_updated",
        resourceType: "crm_meeting",
        resourceId: current.id,
        siteId,
        permission: CRM_MANAGE,
        metadata: {
          ...this.auditFields(input, overlaps.length),
          peopleAdded: added.length,
          peopleRemoved: removed.length,
          accessAssignmentIds: access.grantRefs(CRM_MANAGE, [siteId]),
        },
      });
    });
    return this.reply(access, siteId, current.id);
  }

  async complete(ctx: RequestContext, rawId: string, body: unknown): Promise<CrmMeetingResponse> {
    const access = await this.access.begin(ctx);
    const current = await this.planned(access, rawId);
    const input = parseBody(CrmMeetingCompleteInputSchema, body);
    this.stale(current, input.version);
    const siteId = current.siteId;
    const now = Date.now();
    // The contact history takes no future time: completed early, it happened now.
    const occurredAt = new Date(Math.min(current.startsAt.getTime(), now));
    await this.people.write(access, { type: "crm_meeting", id: current.id }, siteId, async (tx) => {
      const personIds = current.people.map((p) => p.personId);
      const persons = personIds.length
        ? await tx.crmPerson.findMany({
            where: { siteId, id: { in: personIds } },
            select: { id: true, companyId: true },
          })
        : [];
      const entry = {
        siteId,
        actorUserId: access.userId,
        kind: "CONTACT" as const,
        contactChannel: "MEETING" as const,
        occurredAt,
        subject: current.title,
        body: input.notes,
      };
      const entries: { companyId: string | null; personId: string | null }[] = [];
      if (current.companyId) {
        const there = persons.filter((p) => p.companyId === current.companyId);
        entries.push({
          companyId: current.companyId,
          personId: there.length === 1 ? there[0]!.id : null,
        });
      } else {
        for (const p of persons) entries.push({ companyId: p.companyId, personId: p.id });
      }
      if (entries.length === 0) throw conflict("not_here", "personIds");
      const ids: string[] = [];
      for (const e of entries) {
        const row = await tx.crmActivity.create({ data: { ...entry, ...e }, select: { id: true } });
        ids.push(row.id);
      }
      const res = await tx.crmMeeting.updateMany({
        where: { id: current.id, siteId, version: input.version, status: "PLANNED" },
        data: { status: "COMPLETED", notes: input.notes, activityId: ids[0]! },
      });
      if (res.count !== 1) throw conflict("stale", "version");
      await access.audit(tx, {
        action: "crm.meeting_completed",
        resourceType: "crm_meeting",
        resourceId: current.id,
        siteId,
        permission: CRM_MANAGE,
        metadata: {
          activityIds: ids,
          early: current.startsAt.getTime() > now,
          length: input.notes?.length ?? 0,
          accessAssignmentIds: access.grantRefs(CRM_MANAGE, [siteId]),
        },
      });
    });
    return this.reply(access, siteId, current.id);
  }

  async cancel(ctx: RequestContext, rawId: string, body: unknown): Promise<CrmMeetingResponse> {
    const access = await this.access.begin(ctx);
    const current = await this.planned(access, rawId);
    const input = parseBody(CrmMeetingCancelInputSchema, body);
    this.stale(current, input.version);
    const siteId = current.siteId;
    await this.people.write(access, { type: "crm_meeting", id: current.id }, siteId, async (tx) => {
      const res = await tx.crmMeeting.updateMany({
        where: { id: current.id, siteId, version: input.version, status: "PLANNED" },
        data: { status: "CANCELLED", cancelReason: input.reason },
      });
      if (res.count !== 1) throw conflict("stale", "version");
      await access.audit(tx, {
        action: "crm.meeting_cancelled",
        resourceType: "crm_meeting",
        resourceId: current.id,
        siteId,
        permission: CRM_MANAGE,
        metadata: {
          withReason: input.reason !== null,
          accessAssignmentIds: access.grantRefs(CRM_MANAGE, [siteId]),
        },
      });
    });
    return this.reply(access, siteId, current.id);
  }
}
