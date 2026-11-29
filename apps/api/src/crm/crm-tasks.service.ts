/**
 * CRM R4 (DP-354, ADR-032 D19): follow-up tasks, in-app reminders and the CRM agenda.
 *
 * - Reading needs crm:read and lead:read on the site (people are named through their leads, as
 *   the meetings); writing crm:manage and lead:read. Row-level security and the guard trigger
 *   decide again (actor = the session's user, the responsible staff member holds crm:manage, a
 *   closed task is only reopened).
 * - A task is about a company and/or a person of the same site (at least one). People of another
 *   site, or people the caller cannot see, are refused as `not_here`.
 * - Lists (`view`): mine (the caller's open tasks), today (open, due today in Amsterdam time),
 *   upcoming (open, not yet due), overdue (open, past due), done, all; with a search in title and
 *   description and filters (responsible, company — its own tasks and those of its people —,
 *   person, priority, status, site). A calendar range (`from` / `to`) answers the tasks due then.
 * - Reminders: `notifications()` first makes the caller's due reminders (a planned meeting's
 *   reminder, an open task's reminder time, an open task past its due time) — one per (staff
 *   member, kind, subject, moment), the database refusing the second (no duplicate) — and removes
 *   the caller's unread reminders that are no longer due (the task closed or moved, the meeting
 *   changed). In-app only: no e-mail is sent.
 * - Audit events carry ids, counts and times only — never titles or descriptions.
 */
import { Inject, Injectable } from "@nestjs/common";
import {
  CRM_AGENDA_DAYS,
  CRM_AGENDA_ROWS,
  CRM_CALENDAR_RANGE_DAYS,
  CRM_NOTIFICATION_MAX,
  CRM_TASK_CALENDAR_MAX,
  CRM_TASK_LIMITS,
  CRM_TASK_OPEN,
  CRM_TASK_PAGE_SIZE,
  CRM_TASK_PRIORITIES,
  CRM_TASK_STATUSES,
  CRM_TASK_VIEWS,
  CrmNotificationReadInputSchema,
  CrmTaskCreateInputSchema,
  CrmTaskStatusInputSchema,
  CrmTaskUpdateInputSchema,
  UuidSchema,
  type CrmAgendaResponse,
  type CrmNotification,
  type CrmNotificationCountResponse,
  type CrmNotificationKind,
  type CrmNotificationListResponse,
  type CrmTask,
  type CrmTaskCreate,
  type CrmTaskListResponse,
  type CrmTaskPriority,
  type CrmTaskResponse,
  type CrmTaskStatus,
  type CrmTaskUpdate,
  type CrmTaskView,
  type CrmUpcomingReminder,
} from "@dream/contracts";
import { ApiError, parseBody } from "../iam/http/api-error.js";
import type { RequestContext } from "../iam/http/request-context.js";
import type { SiteScopedClient } from "../iam/site-scope.js";
import { StaffAccessService, type StaffAccess } from "../iam/staff/access.js";
import { CRM_MANAGE, CRM_READ } from "./crm-companies.service.js";
import { crmDay, crmDayRange } from "./crm-day.js";
import { CrmMeetingsService } from "./crm-meetings.service.js";
import { CrmPeopleService, PERSON_SELECT, type PersonRow } from "./crm-people.service.js";

const FORMER = "Former staff member";
const LEAD_READ = "lead:read";
const DAY = 86_400_000;
/**
 * Reminders are made up to this moment: a little before the API's clock, so that the database
 * (whose `now()` is the transaction's start) never finds one not yet due.
 */
const REMINDER_LEEWAY_MS = 2_000;
/** The longest meeting reminder (CRM R1): 2 days. */
const MEETING_REMINDER_MAX_MS = 2_880 * 60_000;

const invalid = (path: string, rule = "invalid") =>
  new ApiError("VALIDATION_FAILED", [{ path, rule }]);
const conflict = (rule: string, path = "task") => new ApiError("CONFLICT_STATE", [{ path, rule }]);

const TASK_SELECT = {
  id: true,
  siteId: true,
  companyId: true,
  personId: true,
  title: true,
  description: true,
  ownerUserId: true,
  startsOn: true,
  dueAt: true,
  priority: true,
  remindAt: true,
  status: true,
  completedAt: true,
  cancelledAt: true,
  version: true,
  createdById: true,
  updatedById: true,
  createdAt: true,
  updatedAt: true,
} as const;

interface TaskRow {
  id: string;
  siteId: string;
  companyId: string | null;
  personId: string | null;
  title: string;
  description: string | null;
  ownerUserId: string;
  startsOn: Date | null;
  dueAt: Date;
  priority: CrmTaskPriority;
  remindAt: Date | null;
  status: CrmTaskStatus;
  completedAt: Date | null;
  cancelledAt: Date | null;
  version: number;
  createdById: string;
  updatedById: string;
  createdAt: Date;
  updatedAt: Date;
}

type PersonRef = { id: string; displayName: string | null };

interface Refs {
  people: Map<string, PersonRef>;
  companies: Map<string, { id: string; name: string }>;
  names: Map<string, string>;
  eligible: Map<string, Set<string>>;
}

export interface CrmTaskListQuery {
  view?: string | undefined;
  q?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  status?: string | undefined;
  priority?: string | undefined;
  ownerUserId?: string | undefined;
  companyId?: string | undefined;
  personId?: string | undefined;
  siteId?: string | undefined;
}

const OPEN: CrmTaskStatus[] = [...CRM_TASK_OPEN];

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

function parseList<T extends string>(raw: string | undefined, allowed: readonly T[], path: string) {
  if (raw === undefined) return [] as T[];
  const out = new Set<T>();
  for (const part of raw.split(",")) {
    if (!(allowed as readonly string[]).includes(part)) throw invalid(path);
    out.add(part as T);
  }
  return [...out];
}

const isOpen = (status: CrmTaskStatus) => status === "TODO" || status === "IN_PROGRESS";
const dayOf = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

/** A reminder's identity: one per staff member, kind, subject and moment. */
const reminderKey = (kind: CrmNotificationKind, subjectId: string, dueAt: Date) =>
  `${kind}|${subjectId}|${dueAt.toISOString()}`;

@Injectable()
export class CrmTasksService {
  constructor(
    @Inject(StaffAccessService) private readonly access: StaffAccessService,
    @Inject(CrmPeopleService) private readonly people: CrmPeopleService,
    @Inject(CrmMeetingsService) private readonly meetings: CrmMeetingsService,
  ) {}

  private site(access: StaffAccess, siteId: string) {
    const s = access.sites.find((x) => x.id === siteId);
    return { id: siteId, key: s?.key ?? ("BV" as const), name: s?.name ?? "" };
  }

  private auditDb(access: StaffAccess, siteIds: readonly string[]) {
    return siteIds.length === 1
      ? access.db({ siteIds: [...siteIds], includePlatform: false })
      : access.db({ siteIds: [...siteIds], includePlatform: true });
  }

  // --- reading ---------------------------------------------------------------------------------

  /** People (shown ones only), companies and staff names of a set of tasks. */
  private async refs(
    access: StaffAccess,
    tx: SiteScopedClient,
    rows: readonly {
      siteId: string;
      companyId: string | null;
      personId: string | null;
      ownerUserId: string;
      createdById?: string;
      updatedById?: string;
    }[],
  ): Promise<Refs> {
    const siteIds = [...new Set(rows.map((r) => r.siteId))];
    const personIds = [...new Set(rows.map((r) => r.personId).filter(Boolean))] as string[];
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
    const staffIds = rows.flatMap((r) =>
      [r.ownerUserId, r.createdById, r.updatedById].filter((x): x is string => Boolean(x)),
    );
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

  private view(access: StaffAccess, row: TaskRow, refs: Refs, now: number): CrmTask {
    const name = (id: string) => refs.names.get(id) ?? FORMER;
    return {
      id: row.id,
      site: this.site(access, row.siteId),
      title: row.title,
      description: row.description,
      status: row.status,
      priority: row.priority,
      owner: {
        id: row.ownerUserId,
        displayName: name(row.ownerUserId),
        active: refs.eligible.get(row.siteId)?.has(row.ownerUserId) ?? false,
      },
      company: row.companyId ? (refs.companies.get(row.companyId) ?? null) : null,
      person: row.personId ? (refs.people.get(row.personId) ?? null) : null,
      startsOn: dayOf(row.startsOn),
      dueAt: row.dueAt.toISOString(),
      remindAt: row.remindAt?.toISOString() ?? null,
      overdue: isOpen(row.status) && row.dueAt.getTime() < now,
      completedAt: row.completedAt?.toISOString() ?? null,
      cancelledAt: row.cancelledAt?.toISOString() ?? null,
      createdBy: { id: row.createdById, displayName: name(row.createdById) },
      updatedBy: { id: row.updatedById, displayName: name(row.updatedById) },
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

  /** The `where` of a list view (open tasks except `done` and `all`). */
  private viewWhere(view: CrmTaskView, userId: string, now: Date) {
    const today = crmDayRange(crmDay(now));
    switch (view) {
      case "mine":
        return { ownerUserId: userId, status: { in: OPEN } };
      case "today":
        return { status: { in: OPEN }, dueAt: { gte: today.from, lt: today.to } };
      case "upcoming":
        return { status: { in: OPEN }, dueAt: { gte: now } };
      case "overdue":
        return { status: { in: OPEN }, dueAt: { lt: now } };
      case "done":
        return { status: "DONE" as const };
      case "all":
        return {};
    }
  }

  /**
   * The Tasks screen's lists, a profile's tasks (`companyId` / `personId`) or the tasks due in a
   * calendar range (`from` and `to`, at most 45 days).
   */
  async list(ctx: RequestContext, query: CrmTaskListQuery): Promise<CrmTaskListResponse> {
    const access = await this.access.begin(ctx);
    let siteIds = await this.people.readSites(access);
    const siteFilter = parseUuid(query.siteId, "siteId");
    if (siteFilter) siteIds = siteIds.filter((s) => s === siteFilter);
    const from = parseInstant(query.from, "from");
    const to = parseInstant(query.to, "to");
    const range = from !== null || to !== null;
    if (range) {
      if (!from || !to) throw invalid(from ? "to" : "from", "required");
      if (to <= from || to.getTime() - from.getTime() > CRM_CALENDAR_RANGE_DAYS * DAY) {
        throw invalid("to", "range");
      }
    }
    const rawView = query.view ?? "all";
    if (!(CRM_TASK_VIEWS as readonly string[]).includes(rawView)) throw invalid("view");
    const view = rawView as CrmTaskView;
    const statuses = parseList(query.status, CRM_TASK_STATUSES, "status");
    const priorities = parseList(query.priority, CRM_TASK_PRIORITIES, "priority");
    const ownerUserId = parseUuid(query.ownerUserId, "ownerUserId");
    const companyId = parseUuid(query.companyId, "companyId");
    const personId = parseUuid(query.personId, "personId");
    const q = query.q?.trim().slice(0, CRM_TASK_LIMITS.query) || null;
    const now = new Date();
    const read = siteIds.length
      ? await access.crmData({ siteIds, includePlatform: false }, async (tx) => {
          // A company's tasks: its own and those of the people who work there now.
          const companyPeople = companyId
            ? (
                await tx.crmPerson.findMany({
                  where: { siteId: { in: siteIds }, companyId },
                  select: { id: true },
                })
              ).map((p) => p.id)
            : [];
          const filters = {
            siteId: { in: siteIds },
            ...(priorities.length ? { priority: { in: priorities } } : {}),
            ...(personId ? { personId } : {}),
            ...(companyId
              ? {
                  OR: [
                    { companyId },
                    ...(companyPeople.length ? [{ personId: { in: companyPeople } }] : []),
                  ],
                }
              : {}),
            ...(q
              ? {
                  AND: [
                    {
                      OR: [
                        { title: { contains: q, mode: "insensitive" as const } },
                        { description: { contains: q, mode: "insensitive" as const } },
                      ],
                    },
                  ],
                }
              : {}),
          };
          const owned = ownerUserId ? { ownerUserId } : {};
          const where = range
            ? {
                ...filters,
                ...owned,
                dueAt: { gte: from as Date, lt: to as Date },
                ...(statuses.length ? { status: { in: statuses } } : {}),
              }
            : {
                ...filters,
                ...owned,
                ...this.viewWhere(view, access.userId, now),
                ...((view === "all" || view === "mine") && statuses.length
                  ? { status: { in: statuses.filter((s) => view === "all" || isOpen(s)) } }
                  : {}),
              };
          const take = range ? CRM_TASK_CALENDAR_MAX : CRM_TASK_PAGE_SIZE;
          const orderBy =
            view === "done" && !range
              ? [{ completedAt: "desc" as const }, { id: "desc" as const }]
              : view === "all" && !range
                ? [{ dueAt: "desc" as const }, { id: "desc" as const }]
                : [{ dueAt: "asc" as const }, { id: "asc" as const }];
          const rows: TaskRow[] = await tx.crmTask.findMany({
            where,
            select: TASK_SELECT,
            orderBy,
            take: take + 1,
          });
          const count = (v: CrmTaskView) =>
            tx.crmTask.count({
              where: {
                ...filters,
                ...(v === "mine" ? {} : owned),
                ...this.viewWhere(v, access.userId, now),
              },
            });
          const [mine, today, upcoming, overdue] = await Promise.all([
            count("mine"),
            count("today"),
            count("upcoming"),
            count("overdue"),
          ]);
          const page = rows.slice(0, take);
          return {
            page,
            more: rows.length > page.length,
            refs: await this.refs(access, tx, page),
            counts: { mine, today, upcoming, overdue },
          };
        })
      : null;
    if (siteIds.length) {
      await access.audit(this.auditDb(access, siteIds), {
        action: "crm.tasks_viewed",
        resourceType: "crm_task",
        resourceId: null,
        siteId: siteIds.length === 1 ? siteIds[0]! : null,
        permission: CRM_READ,
        metadata: {
          count: read?.page.length ?? 0,
          view: range ? null : view,
          ...(range ? { from: from!.toISOString(), to: to!.toISOString() } : {}),
          search: q !== null,
          statuses,
          priorities,
          ownerUserId,
          companyId,
          personId,
          accessAssignmentIds: access.grantRefs(CRM_READ, siteIds),
        },
      });
    }
    return {
      tasks: read ? read.page.map((r) => this.view(access, r, read.refs, now.getTime())) : [],
      truncated: read?.more ?? false,
      counts: read?.counts ?? { mine: 0, today: 0, upcoming: 0, overdue: 0 },
      sites: await this.sitesBlock(access, siteIds),
    };
  }

  private async load(access: StaffAccess, siteIds: readonly string[], rawId: string) {
    const id = this.people.id(rawId);
    const found = siteIds.length
      ? await access.crmData({ siteIds: [...siteIds], includePlatform: false }, async (tx) => {
          const row: TaskRow | null = await tx.crmTask.findFirst({
            where: { id, siteId: { in: [...siteIds] } },
            select: TASK_SELECT,
          });
          return row ? { row, refs: await this.refs(access, tx, [row]) } : null;
        })
      : null;
    if (!found) return this.people.notFound(access, "crm_task", id);
    return found;
  }

  async one(ctx: RequestContext, rawId: string): Promise<CrmTaskResponse> {
    const access = await this.access.begin(ctx);
    const siteIds = await this.people.readSites(access);
    const { row, refs } = await this.load(access, siteIds, rawId);
    await access.audit(access.db({ siteIds: [row.siteId], includePlatform: false }), {
      action: "crm.task_viewed",
      resourceType: "crm_task",
      resourceId: row.id,
      siteId: row.siteId,
      permission: CRM_READ,
      metadata: { accessAssignmentIds: access.grantRefs(CRM_READ, [row.siteId]) },
    });
    return { task: this.view(access, row, refs, Date.now()) };
  }

  // --- writing ---------------------------------------------------------------------------------

  private async manageSite(access: StaffAccess, siteId: string): Promise<void> {
    const sites = await this.people.manageSites(access);
    if (!sites.includes(siteId)) {
      await access.require(CRM_MANAGE, { scope: "site", siteId }, { type: "crm_task", id: null });
      throw invalid("siteId");
    }
  }

  /** The company and person exist on the site and are shown to the caller; the owner is eligible. */
  private async checkWith(
    access: StaffAccess,
    siteId: string,
    input: CrmTaskCreate | CrmTaskUpdate,
    taskId: string | null,
  ): Promise<void> {
    if (input.startsOn !== null && input.startsOn > crmDay(new Date(input.dueAt))) {
      throw invalid("startsOn", "starts_after_due");
    }
    const bad = await access.crmData({ siteIds: [siteId], includePlatform: false }, async (tx) => {
      if (input.companyId) {
        const c = await tx.crmCompany.findFirst({
          where: { siteId, id: input.companyId },
          select: { id: true },
        });
        if (!c) return "companyId";
      }
      if (input.personId) {
        const persons: PersonRow[] = await tx.crmPerson.findMany({
          where: { siteId, id: input.personId },
          select: PERSON_SELECT,
        });
        const shown = await this.people.loadPeople(tx, [siteId], persons);
        if (shown.length !== 1) return "personId";
      }
      return null;
    });
    if (bad) throw invalid(bad, "not_here");
    const eligible = (await access.crmOwners([siteId])).get(siteId) ?? [];
    if (!eligible.some((u) => u.id === input.ownerUserId)) {
      await access.denied(CRM_MANAGE, { type: "crm_task", id: taskId }, "owner_not_eligible", {
        scope: "site",
        siteId,
      });
      throw invalid("ownerUserId", "owner_not_eligible");
    }
  }

  private fields(input: CrmTaskCreate | CrmTaskUpdate) {
    return {
      companyId: input.companyId,
      personId: input.personId,
      title: input.title,
      description: input.description,
      ownerUserId: input.ownerUserId,
      startsOn: input.startsOn ? new Date(`${input.startsOn}T00:00:00.000Z`) : null,
      dueAt: new Date(input.dueAt),
      priority: input.priority,
      remindAt: input.remindAt ? new Date(input.remindAt) : null,
    };
  }

  private auditFields(input: CrmTaskCreate | CrmTaskUpdate) {
    // Never the title or the description.
    return {
      dueAt: input.dueAt,
      startsOn: input.startsOn,
      remindAt: input.remindAt,
      priority: input.priority,
      ownerUserId: input.ownerUserId,
      companyId: input.companyId,
      personId: input.personId,
    };
  }

  private async reply(access: StaffAccess, siteId: string, id: string): Promise<CrmTaskResponse> {
    const { row, refs } = await this.load(access, [siteId], id);
    return { task: this.view(access, row, refs, Date.now()) };
  }

  async create(ctx: RequestContext, body: unknown): Promise<CrmTaskResponse> {
    const access = await this.access.begin(ctx);
    const input = parseBody(CrmTaskCreateInputSchema, body);
    await this.manageSite(access, input.siteId);
    await this.checkWith(access, input.siteId, input, null);
    const id = await this.people.write(
      access,
      { type: "crm_task", id: null },
      input.siteId,
      async (tx) => {
        const row = await tx.crmTask.create({
          data: {
            siteId: input.siteId,
            createdById: access.userId,
            updatedById: access.userId,
            status: input.status,
            ...this.fields(input),
          },
          select: { id: true },
        });
        await access.audit(tx, {
          action: "crm.task_created",
          resourceType: "crm_task",
          resourceId: row.id,
          siteId: input.siteId,
          permission: CRM_MANAGE,
          metadata: {
            ...this.auditFields(input),
            status: input.status,
            accessAssignmentIds: access.grantRefs(CRM_MANAGE, [input.siteId]),
          },
        });
        return row.id;
      },
    );
    return this.reply(access, input.siteId, id);
  }

  /** The task the caller may change (404 elsewhere). */
  private async manageable(access: StaffAccess, rawId: string) {
    const siteIds = await this.people.manageSites(access);
    const { row } = await this.load(access, siteIds, rawId);
    return row;
  }

  private stale(row: { version: number }, version: number): void {
    if (row.version !== version) throw conflict("stale", "version");
  }

  async update(ctx: RequestContext, rawId: string, body: unknown): Promise<CrmTaskResponse> {
    const access = await this.access.begin(ctx);
    const current = await this.manageable(access, rawId);
    if (!isOpen(current.status)) throw conflict("task_final", "status");
    const input = parseBody(CrmTaskUpdateInputSchema, body);
    this.stale(current, input.version);
    await this.checkWith(access, current.siteId, input, current.id);
    const siteId = current.siteId;
    await this.people.write(access, { type: "crm_task", id: current.id }, siteId, async (tx) => {
      const res = await tx.crmTask.updateMany({
        where: { id: current.id, siteId, version: input.version, status: { in: OPEN } },
        data: this.fields(input),
      });
      if (res.count !== 1) throw conflict("stale", "version");
      await access.audit(tx, {
        action: "crm.task_updated",
        resourceType: "crm_task",
        resourceId: current.id,
        siteId,
        permission: CRM_MANAGE,
        metadata: {
          ...this.auditFields(input),
          ownerChanged: input.ownerUserId !== current.ownerUserId,
          dueChanged: Date.parse(input.dueAt) !== current.dueAt.getTime(),
          accessAssignmentIds: access.grantRefs(CRM_MANAGE, [siteId]),
        },
      });
    });
    return this.reply(access, siteId, current.id);
  }

  /** Start, pause, complete, cancel or reopen. */
  async setStatus(ctx: RequestContext, rawId: string, body: unknown): Promise<CrmTaskResponse> {
    const access = await this.access.begin(ctx);
    const current = await this.manageable(access, rawId);
    const input = parseBody(CrmTaskStatusInputSchema, body);
    this.stale(current, input.version);
    const next = input.status;
    if (next === current.status) throw conflict("task_transition", "status");
    // A closed task is only reopened (back to TODO).
    if (!isOpen(current.status) && next !== "TODO") throw conflict("task_transition", "status");
    const siteId = current.siteId;
    await this.people.write(access, { type: "crm_task", id: current.id }, siteId, async (tx) => {
      const res = await tx.crmTask.updateMany({
        where: { id: current.id, siteId, version: input.version, status: current.status },
        data: { status: next },
      });
      if (res.count !== 1) throw conflict("stale", "version");
      const action =
        next === "DONE"
          ? "crm.task_completed"
          : next === "CANCELLED"
            ? "crm.task_cancelled"
            : !isOpen(current.status)
              ? "crm.task_reopened"
              : "crm.task_status_changed";
      await access.audit(tx, {
        action,
        resourceType: "crm_task",
        resourceId: current.id,
        siteId,
        permission: CRM_MANAGE,
        metadata: {
          from: current.status,
          to: next,
          overdue: isOpen(current.status) && current.dueAt.getTime() < Date.now(),
          accessAssignmentIds: access.grantRefs(CRM_MANAGE, [siteId]),
        },
      });
    });
    return this.reply(access, siteId, current.id);
  }

  // --- reminders (in-app notifications) --------------------------------------------------------

  /**
   * Makes the caller's due reminders and removes their unread ones that are no longer due, on the
   * sites given (where they read people). Runs in the caller's own session: the database accepts
   * only due reminders of the session's user and refuses a second one for the same moment.
   */
  private async refresh(tx: SiteScopedClient, userId: string, siteIds: readonly string[]) {
    const cutoff = new Date(Date.now() - REMINDER_LEEWAY_MS);
    const sites = { siteId: { in: [...siteIds] } };
    const [meetings, tasks] = await Promise.all([
      tx.crmMeeting.findMany({
        where: {
          ...sites,
          ownerUserId: userId,
          status: "PLANNED",
          reminderMinutes: { not: null },
          startsAt: { lte: new Date(cutoff.getTime() + MEETING_REMINDER_MAX_MS) },
          endsAt: { gt: cutoff },
        },
        select: { id: true, siteId: true, startsAt: true, reminderMinutes: true },
      }),
      tx.crmTask.findMany({
        where: {
          ...sites,
          ownerUserId: userId,
          status: { in: OPEN },
          OR: [{ dueAt: { lt: cutoff } }, { remindAt: { lte: cutoff } }],
        },
        select: { id: true, siteId: true, dueAt: true, remindAt: true },
      }),
    ]);
    const due: {
      siteId: string;
      userId: string;
      kind: CrmNotificationKind;
      meetingId: string | null;
      taskId: string | null;
      dueAt: Date;
    }[] = [];
    for (const m of meetings) {
      const at = new Date(m.startsAt.getTime() - (m.reminderMinutes ?? 0) * 60_000);
      if (at <= cutoff) {
        due.push({
          siteId: m.siteId,
          userId,
          kind: "MEETING_REMINDER",
          meetingId: m.id,
          taskId: null,
          dueAt: at,
        });
      }
    }
    for (const t of tasks) {
      // Past its due time: the overdue notice replaces the reminder.
      if (t.dueAt < cutoff) {
        due.push({
          siteId: t.siteId,
          userId,
          kind: "TASK_OVERDUE",
          meetingId: null,
          taskId: t.id,
          dueAt: t.dueAt,
        });
      } else if (t.remindAt && t.remindAt <= cutoff) {
        due.push({
          siteId: t.siteId,
          userId,
          kind: "TASK_REMINDER",
          meetingId: null,
          taskId: t.id,
          dueAt: t.remindAt,
        });
      }
    }
    if (due.length) {
      await tx.crmNotification.createMany({ data: due, skipDuplicates: true });
    }
    const keys = new Set(due.map((d) => reminderKey(d.kind, (d.meetingId ?? d.taskId)!, d.dueAt)));
    const unread = await tx.crmNotification.findMany({
      where: { ...sites, userId, readAt: null },
      select: { id: true, kind: true, meetingId: true, taskId: true, dueAt: true },
    });
    const gone = unread
      .filter((n) => !keys.has(reminderKey(n.kind, (n.meetingId ?? n.taskId)!, n.dueAt)))
      .map((n) => n.id);
    if (gone.length) {
      await tx.crmNotification.deleteMany({ where: { ...sites, userId, id: { in: gone } } });
    }
  }

  /** The sites of the caller's reminders: where they read people (no 403 when none). */
  private reminderSites(access: StaffAccess): string[] {
    return access
      .sitesWith(CRM_READ)
      .filter((s) => access.allows(LEAD_READ, { scope: "site", siteId: s }));
  }

  async notifications(ctx: RequestContext): Promise<CrmNotificationListResponse> {
    const access = await this.access.begin(ctx);
    const siteIds = await this.people.readSites(access);
    const result = await access.crmData({ siteIds, includePlatform: false }, async (tx) => {
      await this.refresh(tx, access.userId, siteIds);
      const sites = { siteId: { in: siteIds } };
      const [rows, unread] = await Promise.all([
        tx.crmNotification.findMany({
          where: { ...sites, userId: access.userId },
          orderBy: [{ dueAt: "desc" }, { id: "desc" }],
          take: CRM_NOTIFICATION_MAX,
          select: {
            id: true,
            siteId: true,
            kind: true,
            meetingId: true,
            taskId: true,
            dueAt: true,
            createdAt: true,
            readAt: true,
          },
        }),
        tx.crmNotification.count({ where: { ...sites, userId: access.userId, readAt: null } }),
      ]);
      const meetingIds = rows.map((r) => r.meetingId).filter(Boolean) as string[];
      const taskIds = rows.map((r) => r.taskId).filter(Boolean) as string[];
      const [meetings, tasks, meetingPeople] = await Promise.all([
        meetingIds.length
          ? tx.crmMeeting.findMany({
              where: { ...sites, id: { in: meetingIds } },
              select: { id: true, title: true, startsAt: true, endsAt: true, companyId: true },
            })
          : Promise.resolve([]),
        taskIds.length
          ? tx.crmTask.findMany({
              where: { ...sites, id: { in: taskIds } },
              select: { id: true, title: true, dueAt: true, companyId: true, personId: true },
            })
          : Promise.resolve([]),
        meetingIds.length
          ? tx.crmMeetingPerson.findMany({
              where: { ...sites, meetingId: { in: meetingIds } },
              select: { meetingId: true, personId: true },
              orderBy: [{ createdAt: "asc" }],
            })
          : Promise.resolve([]),
      ]);
      const firstPerson = new Map<string, string>();
      for (const mp of meetingPeople) {
        if (!firstPerson.has(mp.meetingId)) firstPerson.set(mp.meetingId, mp.personId);
      }
      const refs = await this.refs(access, tx, [
        ...meetings.map((m) => ({
          siteId: rows.find((r) => r.meetingId === m.id)!.siteId,
          companyId: m.companyId,
          personId: firstPerson.get(m.id) ?? null,
          ownerUserId: access.userId,
        })),
        ...tasks.map((t) => ({
          siteId: rows.find((r) => r.taskId === t.id)!.siteId,
          companyId: t.companyId,
          personId: t.personId,
          ownerUserId: access.userId,
        })),
      ]);
      const meetingById = new Map(meetings.map((m) => [m.id, m]));
      const taskById = new Map(tasks.map((t) => [t.id, t]));
      const items: CrmNotification[] = rows.map((r) => {
        const m = r.meetingId ? meetingById.get(r.meetingId) : undefined;
        const t = r.taskId ? taskById.get(r.taskId) : undefined;
        const companyId = m?.companyId ?? t?.companyId ?? null;
        const personId = m ? (firstPerson.get(m.id) ?? null) : (t?.personId ?? null);
        return {
          id: r.id,
          kind: r.kind,
          site: this.site(access, r.siteId),
          dueAt: r.dueAt.toISOString(),
          createdAt: r.createdAt.toISOString(),
          readAt: r.readAt?.toISOString() ?? null,
          meeting: m
            ? {
                id: m.id,
                title: m.title,
                startsAt: m.startsAt.toISOString(),
                endsAt: m.endsAt.toISOString(),
              }
            : null,
          task: t ? { id: t.id, title: t.title, dueAt: t.dueAt.toISOString() } : null,
          company: companyId ? (refs.companies.get(companyId) ?? null) : null,
          person: personId ? (refs.people.get(personId) ?? null) : null,
        };
      });
      return { items, unread };
    });
    await access.audit(this.auditDb(access, siteIds), {
      action: "crm.notifications_viewed",
      resourceType: "crm_notification",
      resourceId: null,
      siteId: siteIds.length === 1 ? siteIds[0]! : null,
      permission: CRM_READ,
      metadata: {
        count: result.items.length,
        unread: result.unread,
        accessAssignmentIds: access.grantRefs(CRM_READ, siteIds),
      },
    });
    return { notifications: result.items, unread: result.unread };
  }

  /** The unread count (the CRM section bar); makes the due reminders first. Not audited. */
  async unreadCount(ctx: RequestContext): Promise<CrmNotificationCountResponse> {
    const access = await this.access.begin(ctx);
    const siteIds = this.reminderSites(access);
    if (siteIds.length === 0) return { unread: 0 };
    const unread = await access.crmData({ siteIds, includePlatform: false }, async (tx) => {
      await this.refresh(tx, access.userId, siteIds);
      return tx.crmNotification.count({
        where: { siteId: { in: siteIds }, userId: access.userId, readAt: null },
      });
    });
    return { unread };
  }

  async markRead(ctx: RequestContext, body: unknown): Promise<CrmNotificationCountResponse> {
    const access = await this.access.begin(ctx);
    const siteIds = await this.people.readSites(access);
    const input = parseBody(CrmNotificationReadInputSchema, body);
    const ids = "ids" in input ? [...new Set(input.ids.map((i) => i.toLowerCase()))] : null;
    const result = await access.crmData({ siteIds, includePlatform: false }, async (tx) => {
      const where = {
        siteId: { in: siteIds },
        userId: access.userId,
        readAt: null,
        ...(ids ? { id: { in: ids } } : {}),
      };
      const res = await tx.crmNotification.updateMany({ where, data: { readAt: new Date() } });
      const unread = await tx.crmNotification.count({
        where: { siteId: { in: siteIds }, userId: access.userId, readAt: null },
      });
      return { marked: res.count, unread };
    });
    await access.audit(this.auditDb(access, siteIds), {
      action: "crm.notifications_read",
      resourceType: "crm_notification",
      resourceId: null,
      siteId: siteIds.length === 1 ? siteIds[0]! : null,
      permission: CRM_READ,
      metadata: {
        marked: result.marked,
        all: ids === null,
        accessAssignmentIds: access.grantRefs(CRM_READ, siteIds),
      },
    });
    return { unread: result.unread };
  }

  // --- agenda (CRM overview) -------------------------------------------------------------------

  async agenda(ctx: RequestContext): Promise<CrmAgendaResponse> {
    const access = await this.access.begin(ctx);
    const siteIds = await this.people.readSites(access);
    const now = new Date();
    const todayKey = crmDay(now);
    const today = crmDayRange(todayKey);
    const horizon = new Date(today.to.getTime() + CRM_AGENDA_DAYS * DAY);
    const [todayMeetings, upcomingMeetings] = await Promise.all([
      this.meetings.agenda(
        access,
        siteIds,
        { from: today.from, to: today.to, plannedOnly: false },
        CRM_AGENDA_ROWS,
      ),
      this.meetings.agenda(
        access,
        siteIds,
        { from: today.to, to: horizon, plannedOnly: true },
        CRM_AGENDA_ROWS,
      ),
    ]);
    const tasks = await access.crmData({ siteIds, includePlatform: false }, async (tx) => {
      await this.refresh(tx, access.userId, siteIds);
      const sites = { siteId: { in: siteIds } };
      const mineWhere = { ...sites, ownerUserId: access.userId, status: { in: OPEN } };
      const overdueWhere = { ...sites, status: { in: OPEN }, dueAt: { lt: now } };
      const soon = { gte: now, lt: new Date(now.getTime() + CRM_AGENDA_DAYS * DAY) };
      const [mine, mineCount, overdue, overdueCount, taskReminders, meetingReminders, unread] =
        await Promise.all([
          tx.crmTask.findMany({
            where: mineWhere,
            select: TASK_SELECT,
            orderBy: [{ dueAt: "asc" }, { id: "asc" }],
            take: CRM_AGENDA_ROWS,
          }) as Promise<TaskRow[]>,
          tx.crmTask.count({ where: mineWhere }),
          tx.crmTask.findMany({
            where: overdueWhere,
            select: TASK_SELECT,
            orderBy: [{ dueAt: "asc" }, { id: "asc" }],
            take: CRM_AGENDA_ROWS,
          }) as Promise<TaskRow[]>,
          tx.crmTask.count({ where: overdueWhere }),
          tx.crmTask.findMany({
            where: { ...mineWhere, remindAt: soon },
            select: { id: true, title: true, remindAt: true, dueAt: true },
            orderBy: [{ remindAt: "asc" }, { id: "asc" }],
            take: 100,
          }),
          tx.crmMeeting.findMany({
            where: {
              ...sites,
              ownerUserId: access.userId,
              status: "PLANNED",
              reminderMinutes: { not: null },
              startsAt: { gte: now, lt: new Date(soon.lt.getTime() + MEETING_REMINDER_MAX_MS) },
            },
            select: { id: true, title: true, startsAt: true, reminderMinutes: true },
            orderBy: [{ startsAt: "asc" }, { id: "asc" }],
            take: 100,
          }),
          tx.crmNotification.count({ where: { ...sites, userId: access.userId, readAt: null } }),
        ]);
      const reminders: CrmUpcomingReminder[] = [
        ...taskReminders.map((t) => ({
          kind: "TASK_REMINDER" as const,
          remindAt: t.remindAt!.toISOString(),
          id: t.id,
          title: t.title,
          at: t.dueAt.toISOString(),
        })),
        ...meetingReminders
          .map((m) => ({
            kind: "MEETING_REMINDER" as const,
            remindAt: new Date(
              m.startsAt.getTime() - (m.reminderMinutes ?? 0) * 60_000,
            ).toISOString(),
            id: m.id,
            title: m.title,
            at: m.startsAt.toISOString(),
          }))
          .filter(
            (r) => r.remindAt >= soon.gte.toISOString() && r.remindAt < soon.lt.toISOString(),
          ),
      ].sort((a, b) => a.remindAt.localeCompare(b.remindAt) || a.id.localeCompare(b.id));
      const refs = await this.refs(access, tx, [...mine, ...overdue]);
      return {
        mine: mine.map((r) => this.view(access, r, refs, now.getTime())),
        overdue: overdue.map((r) => this.view(access, r, refs, now.getTime())),
        mineCount,
        overdueCount,
        reminders,
        unread,
      };
    });
    await access.audit(this.auditDb(access, siteIds), {
      action: "crm.agenda_viewed",
      resourceType: "crm_task",
      resourceId: null,
      siteId: siteIds.length === 1 ? siteIds[0]! : null,
      permission: CRM_READ,
      metadata: {
        todayMeetings: todayMeetings.total,
        upcomingMeetings: upcomingMeetings.total,
        myTasks: tasks.mineCount,
        overdueTasks: tasks.overdueCount,
        accessAssignmentIds: access.grantRefs(CRM_READ, siteIds),
      },
    });
    return {
      todayMeetings: todayMeetings.meetings,
      upcomingMeetings: upcomingMeetings.meetings,
      myTasks: tasks.mine,
      overdueTasks: tasks.overdue,
      upcomingReminders: tasks.reminders.slice(0, CRM_AGENDA_ROWS),
      counts: {
        todayMeetings: todayMeetings.total,
        upcomingMeetings: upcomingMeetings.total,
        myTasks: tasks.mineCount,
        overdueTasks: tasks.overdueCount,
        upcomingReminders: tasks.reminders.length,
        unreadNotifications: tasks.unread,
      },
      today: todayKey,
    };
  }
}
