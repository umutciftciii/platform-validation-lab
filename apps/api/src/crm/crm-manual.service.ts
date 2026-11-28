/**
 * CRM-5 (ADR-032 D13, DP-341): people entered by hand and the manual work on a person.
 *
 * - A person may be created without a company and without a web request: first name, last name,
 *   e-mail, phone, job title, description and an account owner (all optional except a name). It
 *   may join a company later or leave it (CRM-2's `/people/:id/company`).
 * - The same fields are the person's own details for a person with leads too: they are shown in
 *   front of what the leads say, and the lead rows never change (no lead column is written here).
 * - Duplicates are suggested, never merged: people and live leads of the site with the same
 *   e-mail, phone or name. Saving asks first (409 `possible_duplicate`) unless `confirmDistinct`.
 * - A web request (lead) joins a person by hand; moving it away from another person needs
 *   `confirmMove` (409 `other_person`). Separating stays CRM-2's `/leads/:id/person`.
 *
 * Every change needs `crm:manage` and `lead:read` on the site (as CRM-2); the database checks the
 * same again (row-level security, guard: owner with crm:manage, version, creator) and writes the
 * history itself (person created, company changed, owner changed, lead joined). Audit events carry
 * ids, counts and the names of changed fields — never a name, address, phone or text.
 */
import { Inject, Injectable } from "@nestjs/common";
import {
  CRM_COMPANY_SEARCH_MAX,
  CRM_MATCHES_MAX,
  CRM_PERSON_FIELDS,
  CrmPersonCreateInputSchema,
  CrmPersonLeadInputSchema,
  CrmPersonUpdateInputSchema,
  type CrmLeadCandidatesResponse,
  type CrmLeadMatch,
  type CrmMatchReason,
  type CrmPersonCreatedResponse,
  type CrmPersonField,
  type CrmPersonMatch,
  type CrmPersonMatchesResponse,
  type CrmPersonResponse,
} from "@dream/contracts";
import { ApiError, parseBody } from "../iam/http/api-error.js";
import type { RequestContext } from "../iam/http/request-context.js";
import type { SiteScopedClient } from "../iam/site-scope.js";
import { StaffAccessService, type StaffAccess } from "../iam/staff/access.js";
import { CRM_MANAGE } from "./crm-companies.service.js";
import {
  CrmPeopleService,
  LEAD_SELECT,
  ownName,
  PERSON_SELECT,
  type LeadRow,
  type PersonRow,
} from "./crm-people.service.js";
import { SHOWN_PERSON } from "./crm-shown.js";

const LEAD_READ = "lead:read";

const conflict = (rule: string, path: string) => new ApiError("CONFLICT_STATE", [{ path, rule }]);
const invalid = (path: string, rule = "invalid") =>
  new ApiError("VALIDATION_FAILED", [{ path, rule }]);

/** The details two records are compared by. */
export interface MatchProbe {
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  phone: string | null;
}

/** A phone as it is compared: digits only (and a leading +), so "+31 10-123" = "+3110123". */
export function phoneKey(phone: string | null): string | null {
  if (!phone) return null;
  const digits = phone.replace(/[^0-9+]/g, "").replace(/(?!^)\+/g, "");
  return digits.replace(/\D/g, "").length >= 6 ? digits : null;
}

/** The query of `/people/matches` (all optional; at least one detail is needed to match). */
export interface CrmMatchQuery {
  siteId?: string | undefined;
  firstName?: string | undefined;
  lastName?: string | undefined;
  email?: string | undefined;
  phone?: string | undefined;
  exceptPersonId?: string | undefined;
}

const clip = (v: string | undefined, max: number): string | null => {
  const t = v?.normalize("NFC").trim().replace(/\s+/g, " ").slice(0, max);
  return t ? t : null;
};

@Injectable()
export class CrmManualService {
  constructor(
    @Inject(StaffAccessService) private readonly access: StaffAccessService,
    @Inject(CrmPeopleService) private readonly people: CrmPeopleService,
  ) {}

  /** A site where the caller manages people (crm:manage and lead:read); refused (403) otherwise. */
  private async manageSite(access: StaffAccess, rawSiteId: string): Promise<string> {
    const siteId = rawSiteId.toLowerCase();
    const sites = await this.people.manageSites(access);
    if (!sites.includes(siteId)) {
      await access.require(CRM_MANAGE, { scope: "site", siteId }, { type: "crm_person", id: null });
      await access.require(LEAD_READ, { scope: "site", siteId }, { type: "crm_person", id: null });
    }
    return siteId;
  }

  /** A person of the sites the caller manages (404 otherwise, audited like every unknown id). */
  private async personToManage(access: StaffAccess, rawId: string): Promise<PersonRow> {
    const siteIds = await this.people.manageSites(access);
    const id = this.people.id(rawId);
    const row: PersonRow | null = await access.crmData({ siteIds, includePlatform: false }, (tx) =>
      tx.crmPerson.findFirst({
        where: { id, siteId: { in: siteIds }, ...SHOWN_PERSON },
        select: PERSON_SELECT,
      }),
    );
    if (!row) return this.people.notFound(access, "crm_person", id);
    return row;
  }

  /** The account owner must hold crm:manage on the person's site (the database checks again). */
  private async checkOwner(
    access: StaffAccess,
    ownerUserId: string,
    siteId: string,
    personId: string | null,
  ): Promise<void> {
    const eligible = (await access.crmOwners([siteId])).get(siteId) ?? [];
    if (eligible.some((u) => u.id === ownerUserId)) return;
    await access.denied(CRM_MANAGE, { type: "crm_person", id: personId }, "owner_not_eligible", {
      scope: "site",
      siteId,
    });
    throw invalid("ownerUserId", "owner_not_eligible");
  }

  // --- matching ----------------------------------------------------------------------------------

  /**
   * People and live leads without a person of one site that may be the same human: the same
   * e-mail address (the person's own, or one of their leads'), the same phone (digits) or the
   * same full name. Never merged; the caller decides.
   */
  async findMatches(
    tx: SiteScopedClient,
    siteId: string,
    probe: MatchProbe,
    exceptPersonId: string | null,
  ): Promise<CrmPersonMatchesResponse> {
    const email = probe.email?.toLowerCase() ?? null;
    const name = ownName(probe);
    const phone = phoneKey(probe.phone);
    if (!email && !name && !phone) return { people: [], leads: [] };
    const insensitive = "insensitive" as const;
    const except = exceptPersonId ? { id: { not: exceptPersonId } } : {};

    // People by their own details.
    const own: PersonRow[] = await tx.crmPerson.findMany({
      where: {
        siteId,
        ...except,
        AND: [
          SHOWN_PERSON,
          {
            OR: [
              ...(email ? [{ email }] : []),
              ...(phone ? [{ phone: { not: null } }] : []),
              ...(probe.firstName && probe.lastName
                ? [
                    {
                      firstName: { equals: probe.firstName, mode: insensitive },
                      lastName: { equals: probe.lastName, mode: insensitive },
                    },
                  ]
                : []),
            ],
          },
        ],
      },
      select: PERSON_SELECT,
      orderBy: { id: "desc" },
      // Phones are compared by their digits here; a site has few people with a phone of their own.
      take: 500,
    });
    // Live leads by e-mail or name (lead data is read, never changed).
    const leadRows: LeadRow[] =
      email || name
        ? await tx.lead.findMany({
            where: {
              siteId,
              anonymisedAt: null,
              OR: [
                ...(email ? [{ email }] : []),
                ...(name ? [{ fullName: { equals: name, mode: insensitive } }] : []),
              ],
            },
            select: LEAD_SELECT,
            orderBy: [{ lastRequestAt: "desc" }, { id: "asc" }],
            take: CRM_MATCHES_MAX * 2,
          })
        : [];
    const links = leadRows.length
      ? await tx.crmPersonLead.findMany({
          where: { siteId, leadId: { in: leadRows.map((l) => l.id) } },
          select: { leadId: true, personId: true },
        })
      : [];
    const personOfLead = new Map(links.map((l) => [l.leadId, l.personId]));

    const reasons = new Map<string, Set<CrmMatchReason>>();
    const note = (id: string, r: CrmMatchReason) =>
      reasons.set(id, (reasons.get(id) ?? new Set()).add(r));
    for (const p of own) {
      if (email && p.email === email) note(p.id, "email");
      if (phone && phoneKey(p.phone) === phone) note(p.id, "phone");
      if (
        probe.firstName &&
        probe.lastName &&
        p.firstName?.toLowerCase() === probe.firstName.toLowerCase() &&
        p.lastName?.toLowerCase() === probe.lastName.toLowerCase()
      ) {
        note(p.id, "name");
      }
    }
    const unlinked: { lead: LeadRow; reasons: Set<CrmMatchReason> }[] = [];
    for (const l of leadRows) {
      const r = new Set<CrmMatchReason>();
      if (email && l.email === email) r.add("email");
      if (name && l.fullName.toLowerCase() === name.toLowerCase()) r.add("name");
      if (r.size === 0) continue;
      const pid = personOfLead.get(l.id);
      if (pid && pid !== exceptPersonId) for (const x of r) note(pid, x);
      else if (!pid) unlinked.push({ lead: l, reasons: r });
    }

    const ids = [...reasons.keys()].slice(0, CRM_MATCHES_MAX);
    const persons: PersonRow[] = ids.length
      ? await tx.crmPerson.findMany({ where: { siteId, id: { in: ids } }, select: PERSON_SELECT })
      : [];
    const loaded = await this.people.loadPeople(tx, [siteId], persons);
    const people: CrmPersonMatch[] = loaded.map((p) => ({
      id: p.id,
      displayName: p.displayName,
      email: p.email ?? p.leads.find((l) => !l.anonymised)?.email ?? null,
      company: p.company,
      reasons: [...(reasons.get(p.id) ?? [])],
    }));
    const leads: CrmLeadMatch[] = unlinked.slice(0, CRM_MATCHES_MAX).map(({ lead, reasons }) => ({
      id: lead.id,
      fullName: lead.fullName,
      email: lead.email,
      company: lead.company || null,
      lastRequestAt: lead.lastRequestAt.toISOString(),
      reasons: [...reasons],
    }));
    return { people, leads };
  }

  /** `GET /people/matches`: possible duplicates of the details typed into the person form. */
  async matches(ctx: RequestContext, query: CrmMatchQuery): Promise<CrmPersonMatchesResponse> {
    const access = await this.access.begin(ctx);
    if (!query.siteId) throw invalid("siteId");
    const siteId = await this.manageSite(access, query.siteId);
    const exceptPersonId = query.exceptPersonId ? this.people.id(query.exceptPersonId) : null;
    const probe: MatchProbe = {
      firstName: clip(query.firstName, 100),
      lastName: clip(query.lastName, 100),
      email: clip(query.email, 254)?.toLowerCase() ?? null,
      phone: clip(query.phone, 40),
    };
    const scope = { siteIds: [siteId], includePlatform: false };
    const found = await access.crmData(scope, (tx) =>
      this.findMatches(tx, siteId, probe, exceptPersonId),
    );
    await access.audit(access.db(scope), {
      action: "crm.person_matches_listed",
      resourceType: "crm_person",
      resourceId: exceptPersonId,
      siteId,
      permission: CRM_MANAGE,
      metadata: {
        // Which details were compared; never their values.
        by: (["firstName", "lastName", "email", "phone"] as const).filter((k) => probe[k]),
        people: found.people.length,
        leads: found.leads.length,
        accessAssignmentIds: access.grantRefs(CRM_MANAGE, [siteId]),
      },
    });
    return found;
  }

  // --- create and update ---------------------------------------------------------------------------

  async create(ctx: RequestContext, body: unknown): Promise<CrmPersonCreatedResponse> {
    const access = await this.access.begin(ctx);
    const input = parseBody(CrmPersonCreateInputSchema, body);
    const siteId = await this.manageSite(access, input.siteId);
    if (input.ownerUserId) await this.checkOwner(access, input.ownerUserId, siteId, null);
    const person = await this.people.write(
      access,
      { type: "crm_person", id: null },
      siteId,
      async (tx) => {
        if (input.companyId) {
          const company = await tx.crmCompany.findFirst({
            where: { id: input.companyId, siteId },
            select: { id: true },
          });
          // Only a company of the same site (the composite foreign key says the same).
          if (!company) throw invalid("companyId", "not_found");
        }
        if (!input.confirmDistinct) {
          const found = await this.findMatches(tx, siteId, input, null);
          if (found.people.length || found.leads.length) {
            throw conflict("possible_duplicate", "person");
          }
        }
        const created = await tx.crmPerson.create({
          data: {
            siteId,
            companyId: input.companyId,
            firstName: input.firstName,
            lastName: input.lastName,
            email: input.email,
            phone: input.phone,
            title: input.title,
            description: input.description,
            ownerUserId: input.ownerUserId,
            // The database stamps the session's user (guard trigger).
            createdById: access.userId,
            updatedById: access.userId,
          },
          select: PERSON_SELECT,
        });
        await access.audit(tx, {
          action: "crm.person_created",
          resourceType: "crm_person",
          resourceId: created.id,
          siteId,
          permission: CRM_MANAGE,
          metadata: {
            companyId: input.companyId,
            ownerUserId: input.ownerUserId,
            // Which fields were filled in; never their values.
            fields: CRM_PERSON_FIELDS.filter((f) => input[f] !== null),
            confirmedDistinct: Boolean(input.confirmDistinct),
            accessAssignmentIds: access.grantRefs(CRM_MANAGE, [siteId]),
          },
        });
        return this.people.onePerson(tx, siteId, created);
      },
    );
    if (!person) throw conflict("db_guard", "person");
    return { person };
  }

  async update(ctx: RequestContext, rawId: string, body: unknown): Promise<CrmPersonResponse> {
    const access = await this.access.begin(ctx);
    const current = await this.personToManage(access, rawId);
    const input = parseBody(CrmPersonUpdateInputSchema, body);
    if (input.version !== current.version) throw conflict("stale", "version");
    const changed: CrmPersonField[] = CRM_PERSON_FIELDS.filter(
      (f) => (input[f] ?? null) !== (current[f] ?? null),
    );
    if (changed.length === 0) throw conflict("unchanged", "person");
    const siteId = current.siteId;
    if (input.ownerUserId && input.ownerUserId !== current.ownerUserId) {
      await this.checkOwner(access, input.ownerUserId, siteId, current.id);
    }
    const person = await this.people.write(
      access,
      { type: "crm_person", id: current.id },
      siteId,
      async (tx) => {
        // A person without leads is known by their own name only: it is kept.
        if (ownName(input) === null) {
          const leads = await tx.crmPersonLead.count({ where: { siteId, personId: current.id } });
          if (leads === 0) throw conflict("name_required", "firstName");
        }
        const identity = (["firstName", "lastName", "email", "phone"] as const).some((f) =>
          changed.includes(f),
        );
        if (identity && !input.confirmDistinct) {
          const found = await this.findMatches(tx, siteId, input, current.id);
          if (found.people.length || found.leads.length) {
            throw conflict("possible_duplicate", "person");
          }
        }
        const updated = await tx.crmPerson.updateMany({
          where: { id: current.id, siteId, version: input.version },
          data: {
            firstName: input.firstName,
            lastName: input.lastName,
            email: input.email,
            phone: input.phone,
            title: input.title,
            description: input.description,
            ownerUserId: input.ownerUserId,
          },
        });
        if (updated.count !== 1) throw conflict("stale", "version");
        await access.audit(tx, {
          action: "crm.person_updated",
          resourceType: "crm_person",
          resourceId: current.id,
          siteId,
          permission: CRM_MANAGE,
          metadata: {
            // Names of the changed fields; the owner's ids when it changed.
            fields: changed,
            ...(changed.includes("ownerUserId")
              ? { fromOwnerUserId: current.ownerUserId, toOwnerUserId: input.ownerUserId }
              : {}),
            confirmedDistinct: Boolean(input.confirmDistinct),
            accessAssignmentIds: access.grantRefs(CRM_MANAGE, [siteId]),
          },
        });
        return this.people.onePerson(tx, siteId, current);
      },
    );
    return { person };
  }

  // --- web requests (leads) of a person --------------------------------------------------------

  /**
   * Leads that may belong to the person: suggestions (the same e-mail address or name as the
   * person's own details, or as their newest lead) or a search (`q`). The person's own leads are
   * not offered.
   */
  async candidates(
    ctx: RequestContext,
    rawId: string,
    rawQ: string | undefined,
  ): Promise<CrmLeadCandidatesResponse> {
    const access = await this.access.begin(ctx);
    const current = await this.personToManage(access, rawId);
    const siteId = current.siteId;
    const q = rawQ?.trim().slice(0, CRM_COMPANY_SEARCH_MAX) || undefined;
    const scope = { siteIds: [siteId], includePlatform: false };
    const items = await access.crmData(scope, async (tx) => {
      const own = await tx.crmPersonLead.findMany({
        where: { siteId, personId: current.id },
        select: { leadId: true },
      });
      const loaded = (await this.people.loadPeople(tx, [siteId], [current]))[0];
      const live = loaded?.leads.find((l) => !l.anonymised);
      return this.people.candidates(tx, siteId, q, { leadIds: own.map((l) => l.leadId) }, null, {
        email: current.email ?? live?.email ?? null,
        name: ownName(current) ?? live?.fullName ?? null,
      });
    });
    await access.audit(access.db(scope), {
      action: "crm.lead_candidates_listed",
      resourceType: "crm_person",
      resourceId: current.id,
      siteId,
      permission: CRM_MANAGE,
      metadata: {
        count: items.length,
        search: Boolean(q),
        accessAssignmentIds: access.grantRefs(CRM_MANAGE, [siteId]),
      },
    });
    return { items };
  }

  /** A lead (web request) joins the person; from another person only with `confirmMove`. */
  async addLead(ctx: RequestContext, rawId: string, body: unknown): Promise<CrmPersonResponse> {
    const access = await this.access.begin(ctx);
    const current = await this.personToManage(access, rawId);
    const input = parseBody(CrmPersonLeadInputSchema, body);
    const siteId = current.siteId;
    const lead = await this.people.liveLead(access, [siteId], input.leadId, "leadId");
    const person = await this.people.write(
      access,
      { type: "crm_person", id: current.id },
      siteId,
      async (tx) => {
        const before = await this.people.personOfLead(tx, siteId, lead.id);
        if (before?.id === current.id) throw conflict("already_linked", "leadId");
        if (before && !input.confirmMove) throw conflict("other_person", "leadId");
        if (before) {
          await tx.crmPersonLead.updateMany({
            where: { siteId, leadId: lead.id },
            data: { personId: current.id },
          });
        } else {
          await tx.crmPersonLead.create({
            data: { leadId: lead.id, siteId, personId: current.id, linkedById: access.userId },
          });
        }
        await access.audit(tx, {
          action: "crm.lead_person_changed",
          resourceType: "lead",
          resourceId: lead.id,
          siteId,
          permission: CRM_MANAGE,
          metadata: {
            fromPersonId: before?.id ?? null,
            toPersonId: current.id,
            via: "person",
            accessAssignmentIds: access.grantRefs(CRM_MANAGE, [siteId]),
          },
        });
        return this.people.onePerson(tx, siteId, current);
      },
    );
    return { person };
  }
}
