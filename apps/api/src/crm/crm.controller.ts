/**
 * CRM 360° routes (CRM-1, ADR-032): companies of the sites the caller reads (`crm:read`), created
 * and changed with `crm:manage`. The admin proxy forwards GET, POST and DELETE only, so an update
 * is a POST to the company. No delete route: companies are never deleted through the API.
 *
 * CRM-2 (ADR-032 D6/D7): people of a company, the CRM side of a lead (its person, the same
 * person's other leads), linking and the company history with staff notes.
 *
 * CRM-3 (ADR-032 D11): the 360° views — overview, people list, a person's profile, a company's
 * leads with their requests and its contact history. Read-only.
 *
 * CRM-4 (ADR-032 D12): the unified contact history (timeline) of a company and of a person, and
 * the notes, calls, meetings and e-mails staff log there (POST to the timeline).
 *
 * CRM-5 (ADR-032 D13): people entered by hand (POST /people, POST /people/:id), duplicate
 * suggestions (GET /people/matches), a person's web requests (GET /people/:id/candidates, POST
 * /people/:id/leads); the overview becomes the dashboard (same route).
 */
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from "@nestjs/common";
import type {
  CrmActivityListResponse,
  CrmCompanyLeadsResponse,
  CrmContactHistoryResponse,
  CrmOverviewResponse,
  CrmPeopleListResponse,
  CrmPersonProfileResponse,
  CrmCompanyPeopleResponse,
  CrmLeadCandidatesResponse,
  CrmLeadResponse,
  CrmPersonResponse,
  CrmCompanyDetailResponse,
  CrmCompanyListResponse,
  CrmCompanyResponse,
  CrmOwnersResponse,
  CrmTimelineEntryResponse,
  CrmTimelineResponse,
  CrmPersonCreatedResponse,
  CrmPersonMatchesResponse,
} from "@dream/contracts";
import { Ctx, type RequestContext } from "../iam/http/request-context.js";
import { Crm360Service } from "./crm-360.service.js";
import { CrmCompaniesService } from "./crm-companies.service.js";
import { CrmManualService } from "./crm-manual.service.js";
import { CrmPeopleService } from "./crm-people.service.js";
import { CrmTimelineService } from "./crm-timeline.service.js";

function single(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

@Controller("api/v1/admin/crm")
export class AdminCrmController {
  constructor(
    @Inject(CrmCompaniesService) private readonly companies: CrmCompaniesService,
    @Inject(CrmPeopleService) private readonly people: CrmPeopleService,
    @Inject(Crm360Service) private readonly views: Crm360Service,
    @Inject(CrmTimelineService) private readonly timeline: CrmTimelineService,
    @Inject(CrmManualService) private readonly manual: CrmManualService,
  ) {}

  // --- CRM-5 -----------------------------------------------------------------------------------
  // Declared before `people/:id` so that `matches` is not read as an id.

  @Get("people/matches")
  personMatches(
    @Ctx() ctx: RequestContext,
    @Query() query: Record<string, unknown>,
  ): Promise<CrmPersonMatchesResponse> {
    return this.manual.matches(ctx, {
      siteId: single(query["siteId"]),
      firstName: single(query["firstName"]),
      lastName: single(query["lastName"]),
      email: single(query["email"]),
      phone: single(query["phone"]),
      exceptPersonId: single(query["exceptPersonId"]),
    });
  }

  @Post("people")
  @HttpCode(201)
  createPerson(
    @Ctx() ctx: RequestContext,
    @Body() body: unknown,
  ): Promise<CrmPersonCreatedResponse> {
    return this.manual.create(ctx, body);
  }

  /** Saves the person's own details (optimistic concurrency with `version`). */
  @Post("people/:id")
  @HttpCode(200)
  updatePerson(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ): Promise<CrmPersonResponse> {
    return this.manual.update(ctx, id, body);
  }

  /** Leads that may belong to the person: suggestions, or a search (`q`). */
  @Get("people/:id/candidates")
  personCandidates(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
    @Query() query: Record<string, unknown>,
  ): Promise<CrmLeadCandidatesResponse> {
    return this.manual.candidates(ctx, id, single(query["q"]));
  }

  @Post("people/:id/leads")
  @HttpCode(200)
  addPersonLead(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ): Promise<CrmPersonResponse> {
    return this.manual.addLead(ctx, id, body);
  }

  // --- CRM-4 -----------------------------------------------------------------------------------

  @Get("companies/:id/timeline")
  companyTimeline(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
    @Query() query: Record<string, unknown>,
  ): Promise<CrmTimelineResponse> {
    return this.timeline.companyTimeline(ctx, id, {
      type: single(query["type"]),
      cursor: single(query["cursor"]),
    });
  }

  @Post("companies/:id/timeline")
  @HttpCode(201)
  addCompanyEntry(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ): Promise<CrmTimelineEntryResponse> {
    return this.timeline.addCompanyEntry(ctx, id, body);
  }

  @Get("people/:id/timeline")
  personTimeline(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
    @Query() query: Record<string, unknown>,
  ): Promise<CrmTimelineResponse> {
    return this.timeline.personTimeline(ctx, id, {
      type: single(query["type"]),
      cursor: single(query["cursor"]),
    });
  }

  @Post("people/:id/timeline")
  @HttpCode(201)
  addPersonEntry(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ): Promise<CrmTimelineEntryResponse> {
    return this.timeline.addPersonEntry(ctx, id, body);
  }

  // --- CRM-3 -----------------------------------------------------------------------------------

  @Get("overview")
  overview(@Ctx() ctx: RequestContext): Promise<CrmOverviewResponse> {
    return this.views.overview(ctx);
  }

  @Get("people")
  listPeople(
    @Ctx() ctx: RequestContext,
    @Query() query: Record<string, unknown>,
  ): Promise<CrmPeopleListResponse> {
    return this.views.listPeople(ctx, {
      siteId: single(query["siteId"]),
      q: single(query["q"]),
      company: single(query["company"]),
      owner: single(query["owner"]),
      personOwner: single(query["personOwner"]),
      status: single(query["status"]),
      cursor: single(query["cursor"]),
      page: single(query["page"]),
      pageSize: single(query["pageSize"]),
      sort: single(query["sort"]),
    });
  }

  @Get("people/:id")
  person(@Ctx() ctx: RequestContext, @Param("id") id: string): Promise<CrmPersonProfileResponse> {
    return this.views.personProfile(ctx, id);
  }

  @Get("companies/:id/leads")
  companyLeads(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
  ): Promise<CrmCompanyLeadsResponse> {
    return this.views.companyLeads(ctx, id);
  }

  @Get("companies/:id/contacts")
  companyContacts(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
  ): Promise<CrmContactHistoryResponse> {
    return this.views.companyContacts(ctx, id);
  }

  // --- CRM-1 -----------------------------------------------------------------------------------

  @Get("companies")
  list(
    @Ctx() ctx: RequestContext,
    @Query() query: Record<string, unknown>,
  ): Promise<CrmCompanyListResponse> {
    return this.companies.list(ctx, {
      siteId: single(query["siteId"]),
      q: single(query["q"]),
      owner: single(query["owner"]),
      country: single(query["country"]),
      cursor: single(query["cursor"]),
    });
  }

  @Post("companies")
  @HttpCode(201)
  create(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<CrmCompanyResponse> {
    return this.companies.create(ctx, body);
  }

  /** Possible account owners of the sites where the caller may create companies. */
  @Get("owners")
  owners(@Ctx() ctx: RequestContext): Promise<CrmOwnersResponse> {
    return this.companies.owners(ctx);
  }

  @Get("companies/:id")
  detail(@Ctx() ctx: RequestContext, @Param("id") id: string): Promise<CrmCompanyDetailResponse> {
    return this.companies.detail(ctx, id);
  }

  /** Saves every editable field (optimistic concurrency with `version`). */
  @Post("companies/:id")
  @HttpCode(200)
  update(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ): Promise<CrmCompanyResponse> {
    return this.companies.update(ctx, id, body);
  }

  // --- CRM-2 -----------------------------------------------------------------------------------

  @Get("companies/:id/people")
  companyPeople(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
  ): Promise<CrmCompanyPeopleResponse> {
    return this.people.companyPeople(ctx, id);
  }

  /** Leads that may join the company: suggestions, or a search (`q`). */
  @Get("companies/:id/candidates")
  companyCandidates(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
    @Query() query: Record<string, unknown>,
  ): Promise<CrmLeadCandidatesResponse> {
    return this.people.companyCandidates(ctx, id, single(query["q"]));
  }

  @Post("companies/:id/people")
  @HttpCode(200)
  addPerson(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ): Promise<CrmPersonResponse> {
    return this.people.addPerson(ctx, id, body);
  }

  @Get("companies/:id/activities")
  activities(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
    @Query() query: Record<string, unknown>,
  ): Promise<CrmActivityListResponse> {
    // CRM-3: `kind=NOTE` reads the company's notes only.
    return this.people.activities(ctx, id, single(query["cursor"]), single(query["kind"]));
  }

  @Post("companies/:id/notes")
  @HttpCode(201)
  addNote(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ): Promise<{ ok: true }> {
    return this.people.addNote(ctx, id, body);
  }

  /** Move a person to another company of its site, or remove it from its company. */
  @Post("people/:id/company")
  @HttpCode(200)
  setPersonCompany(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ): Promise<CrmPersonResponse> {
    return this.people.setPersonCompany(ctx, id, body);
  }

  @Get("leads/:id")
  lead(@Ctx() ctx: RequestContext, @Param("id") id: string): Promise<CrmLeadResponse> {
    return this.people.lead(ctx, id);
  }

  /** Other leads of the site that may be the same person (search `q` only). */
  @Get("leads/:id/candidates")
  leadCandidates(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
    @Query() query: Record<string, unknown>,
  ): Promise<CrmLeadCandidatesResponse> {
    return this.people.leadCandidates(ctx, id, single(query["q"]));
  }

  @Post("leads/:id/person")
  @HttpCode(200)
  setLeadPerson(
    @Ctx() ctx: RequestContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ): Promise<CrmLeadResponse> {
    return this.people.setLeadPerson(ctx, id, body);
  }
}
