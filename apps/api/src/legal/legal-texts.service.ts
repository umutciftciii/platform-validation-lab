/**
 * DP-298 (ADR-031 D1): the admin "Legal texts" screen (`/api/v1/admin/legal-texts`) and the
 * public snapshot the sites read (`/api/v1/public/legal-texts`).
 *
 * - `legal_text:edit` (platform): create, edit and delete drafts. `legal_text:publish`
 *   (platform, sensitive: fresh step-up): publish a draft and record the legal review. Reading
 *   needs either. Publication is not a super admin default (like every publication, F1-001B).
 * - Publishing names the version (`<date>.<locale>`, `<date>.<n>.<locale>` for another one on the
 *   same UTC day) and freezes it (database trigger). The publisher confirms the SHA-256 of the
 *   text they read; a draft edited meanwhile is refused (`stale`).
 * - Editing a draft resets its legal review to REQUIRED: an approval is for exact words.
 * - Every change is audited with ids, versions and hashes only (never the text).
 *
 * ML-ADMIN-B (DP-437, docs/i18n/ml-admin-b-design.md B7/B8):
 * - A version is shared (`siteId` null, every site) or a site's own (replaces the shared one for
 *   that site only). Drafts, version names and the one-draft rule are per scope.
 * - Approval flow: a draft is sent for approval (`legal_text:edit`), then approved or sent back
 *   with a note (`legal_text:publish`, step-up), then published. Every step is an append-only
 *   `LegalTextReviewEvent` (action, SHA-256, person, time, note). Production refuses to publish a
 *   text whose exact words are not approved (409 `legal_review_required`).
 * - Restore: an earlier published version's text is published again as a new version; its
 *   approval carries over only when the same words (SHA-256) were approved in that scope.
 * - Nothing here approves on its own; imported and AI texts are drafts (`origin`).
 */
import { Inject, Injectable } from "@nestjs/common";
import {
  LEGAL_DOCUMENTS,
  LEGAL_DOCUMENT_KEYS,
  LegalDocumentKeySchema,
  LegalTextDraftCreateRequestSchema,
  LegalTextDraftUpdateRequestSchema,
  LegalTextPublishRequestSchema,
  LegalTextReviewRequestSchema,
  LegalTextSubmitRequestSchema,
  LegalTextChangesRequestSchema,
  LegalTextRestoreRequestSchema,
  UuidSchema,
  PRIVACY_FILL_LABELS,
  PRIVACY_FILL_LABELS_EN,
  fillLegalText,
  fillPolicySections,
  legalDocumentSiteOnly,
  placeholderProblem,
  placeholdersIn,
  policyEvidenceText,
  openReviewMarkers,
  legalPublishRefusal,
  legalStagingPreviewFrom,
  LEGAL_STAGING_PREVIEW_DOCUMENTS,
  LEGAL_STAGING_PREVIEW_LOCALES,
  policyFromMarkup,
  policyPlaceholderProblem,
  policyToMarkup,
  publicationText,
  type LegalStagingPreviewResponse,
  type LegalTextPreview,
  type LegalDocumentKey,
  type LegalTextHistoryResponse,
  type LegalTextVersionDetail,
  type LegalTextVersionResponse,
  type LegalTextVersionSummary,
  type LegalTextReviewEvent,
  type LegalTextsOverview,
  type PrivacySection,
  type PublicLegalTextsResponse,
} from "@dream/contracts";
import { ApiError, parseBody } from "../iam/http/api-error.js";
import type { RequestContext } from "../iam/http/request-context.js";
import { PublicSiteService, type PublicSite } from "../iam/public-site.js";
import { API_CONFIG, type ApiConfig } from "../iam/http/api-config.js";
import { StaffAccessService, type StaffAccess } from "../iam/staff/access.js";
import { Clock } from "../iam/http/clock.js";
import { loadPublishedTexts, sha256Hex, type PublishedTexts } from "./published-texts.js";

const EDIT = "legal_text:edit";
const PUBLISH = "legal_text:publish";
const PLATFORM = { scope: "platform" } as const;

const SELECT = {
  id: true,
  siteId: true,
  origin: true,
  reviewRequestedAt: true,
  reviewRequestedById: true,
  key: true,
  locale: true,
  version: true,
  status: true,
  legalReview: true,
  reviewNote: true,
  text: true,
  sha256: true,
  translatesId: true,
  revision: true,
  createdById: true,
  createdAt: true,
  updatedAt: true,
  publishedAt: true,
  publishedById: true,
  reviewApprovedAt: true,
  reviewApprovedById: true,
  translates: { select: { version: true } },
} as const;

interface Row {
  id: string;
  siteId: string | null;
  origin: "manual" | "import" | "ai_draft";
  reviewRequestedAt: Date | null;
  reviewRequestedById: string | null;
  key: LegalDocumentKey;
  locale: string;
  version: string | null;
  status: "DRAFT" | "PUBLISHED";
  legalReview: "REQUIRED" | "APPROVED";
  reviewNote: string | null;
  text: string;
  sha256: string;
  translatesId: string | null;
  revision: number;
  createdById: string | null;
  createdAt: Date;
  updatedAt: Date;
  publishedAt: Date | null;
  publishedById: string | null;
  reviewApprovedAt: Date | null;
  reviewApprovedById: string | null;
  translates: { version: string | null } | null;
}

/** Minimal client shape (staff transaction) used here. */
type Tx = {
  legalTextVersion: {
    findMany(args: unknown): Promise<Row[]>;
    findUnique(args: unknown): Promise<Row | null>;
    findFirst(args: unknown): Promise<Row | null>;
    count(args: unknown): Promise<number>;
    create(args: unknown): Promise<Row>;
    update(args: unknown): Promise<Row>;
    delete(args: unknown): Promise<unknown>;
  };
  siteLocale: { findMany(args: unknown): Promise<{ locale: string }[]> };
  site: { findMany(args: unknown): Promise<{ id: string; key: string; name: string }[]> };
  legalTextReviewEvent: {
    create(args: unknown): Promise<unknown>;
    findMany(args: unknown): Promise<EventRow[]>;
    count(args: unknown): Promise<number>;
  };
};

interface EventRow {
  action: LegalTextReviewEvent["action"];
  sha256: string;
  note: string | null;
  actorId: string | null;
  createdAt: Date;
  restoredFrom: { version: string | null } | null;
}

/** B7: the rows of one scope (`null` = shared). */
const inScope = (siteId: string | null) => ({ siteId });

const conflict = (rule: string, path = "version") =>
  new ApiError("CONFLICT_STATE", [{ path, rule }]);
const invalid = (path: string, rule: string) => new ApiError("VALIDATION_FAILED", [{ path, rule }]);

const GUARD = /legal texts: |LegalTextVersion_|insufficient_privilege|23505|23514|P2002/;
function isGuardRefusal(error: unknown): boolean {
  const seen = new Set<unknown>();
  let e: unknown = error;
  while (e && typeof e === "object" && !seen.has(e)) {
    seen.add(e);
    const msg = (e as { message?: unknown }).message;
    if (typeof msg === "string" && GUARD.test(msg)) return true;
    const code = (e as { code?: unknown }).code;
    if (typeof code === "string" && GUARD.test(code)) return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}

/** The stored form of a text: plain text, or the policy's markup with its sections. */
export function evidenceOf(
  key: LegalDocumentKey,
  raw: string,
): { text: string; sections: PrivacySection[] | null; sha256: string } {
  const text = raw.replace(/\r\n?/g, "\n").trim();
  if (text.length === 0) throw invalid("text", "required");
  if (text.length > LEGAL_DOCUMENTS[key].maxChars) throw invalid("text", "too_long");
  if (key !== "PRIVACY_POLICY") {
    // DP-306: only the placeholders this document type may use.
    const problem = placeholderProblem(key, text);
    if (problem) throw invalid("text", problem);
    return { text, sections: null, sha256: sha256Hex(text) };
  }
  const parsed = policyFromMarkup(text);
  if (!parsed.ok) throw invalid("text", `${parsed.rule}:${parsed.line}`);
  const problem = policyPlaceholderProblem(parsed.sections);
  if (problem) throw invalid("text", problem);
  return {
    text,
    sections: parsed.sections,
    sha256: sha256Hex(policyEvidenceText(parsed.sections)),
  };
}

const labelsFor = (locale: string) => PRIVACY_FILL_LABELS[locale] ?? PRIVACY_FILL_LABELS_EN;

/**
 * DP-306: the text as it would be shown, filled by the shared code of the sites. The policy: its
 * markup with the values filled (`{policyVersion}` = its version, a draft marker while a draft).
 * A notice or consent text: the words publication would freeze (values filled in).
 */
export function previewOf(
  key: LegalDocumentKey,
  locale: string,
  text: string,
  version: string | null,
): LegalTextPreview {
  const labels = labelsFor(locale);
  const placeholders = placeholdersIn(text);
  if (key === "PRIVACY_POLICY") {
    const parsed = policyFromMarkup(text);
    if (!parsed.ok) {
      return {
        text,
        placeholders,
        missing: [],
        publicationProblem: `${parsed.rule}:${parsed.line}`,
      };
    }
    const filled = fillPolicySections(parsed.sections, { labels, version });
    return {
      text: policyToMarkup(filled.sections),
      placeholders,
      missing: filled.missing,
      publicationProblem: policyPlaceholderProblem(parsed.sections),
    };
  }
  const filled = fillLegalText(text, { labels, version: null });
  const pub = publicationText(key, text, { labels });
  const future = placeholdersIn(filled.text).filter((n) => !filled.missing.includes(n));
  return {
    text: filled.text,
    placeholders,
    missing: [...filled.missing, ...future],
    publicationProblem: pub.ok ? null : pub.rule,
  };
}

/** `<date>.<locale>` for the first version of a UTC day, `<date>.<n>.<locale>` for later ones. */
export function versionName(day: string, locale: string, existingThatDay: number): string {
  return existingThatDay === 0 ? `${day}.${locale}` : `${day}.${existingThatDay + 1}.${locale}`;
}

@Injectable()
export class LegalTextsService {
  constructor(
    @Inject(StaffAccessService) private readonly access: StaffAccessService,
    @Inject(PublicSiteService) private readonly sites: PublicSiteService,
    @Inject(Clock) private readonly clock: Clock,
    @Inject(API_CONFIG) private readonly config: ApiConfig,
  ) {}

  // --- public ----------------------------------------------------------------------------------

  /** For the lead services: the site's published texts (its own and the shared ones). */
  published(site: PublicSite): Promise<PublishedTexts> {
    return loadPublishedTexts(site.withPlatform, site.siteId);
  }

  /** GET /api/v1/public/legal-texts (proxy key): the site's offered languages and review gate. */
  async publicSnapshot(ctx: RequestContext): Promise<PublicLegalTextsResponse> {
    const scope = await this.sites.legalTexts(ctx);
    const t = await loadPublishedTexts(scope.db, scope.siteId);
    return { sets: t.sets, missingValues: t.missingValues, pendingReview: t.pendingReview };
  }

  /**
   * DP-496: GET /api/v1/public/legal-texts/staging-preview (proxy key): the site's texts under
   * review as staging shows them (contracts `legalStagingPreviewFrom`). A 404 unless the switch is
   * on outside production (the config refuses it in production). Reads only; publishes nothing.
   */
  async stagingPreview(ctx: RequestContext): Promise<LegalStagingPreviewResponse> {
    if (!this.config.legalStagingPreview || this.production) throw new ApiError("NOT_FOUND");
    const site = ctx.app === "WEB_BV" ? "BV" : ctx.app === "WEB_CORPORATE" ? "CORPORATE" : null;
    if (!site) throw new ApiError("NOT_FOUND");
    const scope = await this.sites.legalTexts(ctx);
    if (!scope.siteId) throw new ApiError("NOT_FOUND");
    const siteId = scope.siteId;
    const rows = await (scope.db as unknown as Tx).legalTextVersion.findMany({
      where: {
        key: { in: [...LEGAL_STAGING_PREVIEW_DOCUMENTS] },
        locale: { in: [...LEGAL_STAGING_PREVIEW_LOCALES[site]] },
        OR: [{ siteId }, { siteId: null, status: "PUBLISHED" }],
      },
      select: {
        siteId: true,
        key: true,
        locale: true,
        status: true,
        version: true,
        legalReview: true,
        text: true,
        sha256: true,
        publishedAt: true,
        updatedAt: true,
      },
    });
    return legalStagingPreviewFrom(site, siteId, rows);
  }

  // --- admin -----------------------------------------------------------------------------------

  private async begin(
    ctx: RequestContext,
    need: "read" | "edit" | "publish",
  ): Promise<StaffAccess> {
    const access = await this.access.begin(ctx);
    const target = { type: "legal_text", id: null };
    if (need === "read") {
      if (access.allows(EDIT, PLATFORM) || access.allows(PUBLISH, PLATFORM)) return access;
      await access.require(EDIT, PLATFORM, target);
      return access;
    }
    await access.require(need === "edit" ? EDIT : PUBLISH, PLATFORM, target);
    return access;
  }

  private async names(access: StaffAccess, rows: Row[]): Promise<Map<string, string>> {
    const ids = new Set<string>();
    for (const r of rows) {
      for (const id of [
        r.createdById,
        r.publishedById,
        r.reviewApprovedById,
        r.reviewRequestedById,
      ]) {
        if (id) ids.add(id);
      }
    }
    return access.staffNames([...ids]);
  }

  private summary(r: Row, names: Map<string, string>): LegalTextVersionSummary {
    const person = (id: string | null) =>
      id ? { id, displayName: names.get(id) ?? "Former staff member" } : null;
    return {
      id: r.id,
      key: r.key,
      locale: r.locale,
      version: r.version,
      status: r.status,
      legalReview: r.legalReview,
      reviewNote: r.reviewNote,
      translatesVersion: r.translates?.version ?? null,
      sha256: r.sha256,
      createdAt: r.createdAt.toISOString(),
      createdBy: person(r.createdById),
      updatedAt: r.updatedAt.toISOString(),
      publishedAt: r.publishedAt?.toISOString() ?? null,
      publishedBy: person(r.publishedById),
      reviewApprovedAt: r.reviewApprovedAt?.toISOString() ?? null,
      reviewApprovedBy: person(r.reviewApprovedById),
      revision: r.revision,
      siteId: r.siteId,
      reviewRequestedAt: r.reviewRequestedAt?.toISOString() ?? null,
      reviewRequestedBy: person(r.reviewRequestedById),
      origin: r.origin,
    };
  }

  private async detail(access: StaffAccess, r: Row): Promise<LegalTextVersionDetail> {
    const events = await access.staffData((raw) =>
      (raw as unknown as Tx).legalTextReviewEvent.findMany({
        where: { versionId: r.id },
        orderBy: { createdAt: "asc" },
        select: {
          action: true,
          sha256: true,
          note: true,
          actorId: true,
          createdAt: true,
          restoredFrom: { select: { version: true } },
        },
      }),
    );
    const names = await this.names(access, [r]);
    const extra = await access.staffNames(
      events.map((e) => e.actorId).filter((id): id is string => !!id && !names.has(id)),
    );
    for (const [k, v] of extra) names.set(k, v);
    return {
      ...this.summary(r, names),
      text: r.text,
      preview: previewOf(r.key, r.locale, r.text, r.version),
      events: events.map((e) => ({
        action: e.action,
        sha256: e.sha256,
        note: e.note,
        restoredFromVersion: e.restoredFrom?.version ?? null,
        actor: e.actorId
          ? { id: e.actorId, displayName: names.get(e.actorId) ?? "Former staff member" }
          : null,
        at: e.createdAt.toISOString(),
      })),
    };
  }

  /** B7: `?site=` — a site's id (its view), anything else the shared texts. */
  private static scopeOf(access: StaffAccess, siteParam: unknown): string | null {
    if (typeof siteParam !== "string" || siteParam === "" || siteParam === "shared") return null;
    const id = UuidSchema.safeParse(siteParam);
    const site = id.success ? access.sites.find((x) => x.id === id.data.toLowerCase()) : undefined;
    if (!site) throw new ApiError("NOT_FOUND");
    return site.id;
  }

  /** One history entry (append-only evidence), in the transaction of the step it records. */
  private static event(
    tx: Tx,
    row: Row,
    action: LegalTextReviewEvent["action"],
    actorId: string,
    note: string | null = null,
    restoredFromId: string | null = null,
  ) {
    return tx.legalTextReviewEvent.create({
      data: { versionId: row.id, action, sha256: row.sha256, note, actorId, restoredFromId },
    });
  }

  private get production(): boolean {
    return this.config.deployEnv === "production";
  }

  async overview(ctx: RequestContext, siteParam?: unknown): Promise<LegalTextsOverview> {
    const access = await this.begin(ctx, "read");
    const scope = LegalTextsService.scopeOf(access, siteParam);
    const { rows, locales, published, sites } = await access.staffData(async (raw) => {
      const tx = raw as unknown as Tx;
      const rows = await tx.legalTextVersion.findMany({
        where: scope === null ? { siteId: null } : { OR: [{ siteId: null }, { siteId: scope }] },
        orderBy: [{ publishedAt: "desc" }, { createdAt: "desc" }],
        select: SELECT,
      });
      const siteLocales = await tx.siteLocale.findMany({
        where: scope === null ? {} : { siteId: scope },
        select: { locale: true },
      });
      const sites = await tx.site.findMany({
        where: { id: { in: access.sites.map((x) => x.id) } },
        orderBy: { key: "asc" },
        select: { id: true, key: true, name: true },
      });
      return {
        rows,
        locales: siteLocales.map((l) => l.locale),
        published: await loadPublishedTexts(raw, scope),
        sites,
      };
    });
    const names = await this.names(access, rows);
    const allLocales = [...new Set(["en", ...locales, ...rows.map((r) => r.locale)])].sort();
    return {
      documents: LEGAL_DOCUMENT_KEYS.map((key) => ({
        key,
        locales: allLocales.map((locale) => {
          const cur = published.current.get(`${key}|${locale}`);
          const curRow = cur ? rows.find((r) => r.id === cur.id) : undefined;
          const draft = rows.find(
            (r) =>
              r.key === key && r.locale === locale && r.status === "DRAFT" && r.siteId === scope,
          );
          return {
            locale,
            current: curRow ? this.summary(curRow, names) : null,
            inherited: scope !== null && !!curRow && curRow.siteId === null,
            draft: draft ? this.summary(draft, names) : null,
          };
        }),
      })),
      locales: allLocales,
      siteId: scope,
      sites,
      production: this.production,
      blockers: published.blockers,
      permissions: {
        edit: access.allows(EDIT, PLATFORM),
        publish: access.allows(PUBLISH, PLATFORM),
      },
    };
  }

  async history(
    ctx: RequestContext,
    rawKey: string,
    locale: string,
    siteParam?: unknown,
  ): Promise<LegalTextHistoryResponse> {
    const access = await this.begin(ctx, "read");
    const scope = LegalTextsService.scopeOf(access, siteParam);
    const key = LegalDocumentKeySchema.safeParse(rawKey);
    if (!key.success || !/^[a-z]{2,3}(-[A-Za-z0-9]{2,4})?$/.test(locale)) {
      throw new ApiError("NOT_FOUND");
    }
    const rows = await access.staffData((raw) =>
      (raw as unknown as Tx).legalTextVersion.findMany({
        where: { key: key.data, locale, ...inScope(scope) },
        orderBy: [{ publishedAt: { sort: "desc", nulls: "first" } }, { createdAt: "desc" }],
        take: 500,
        select: SELECT,
      }),
    );
    const names = await this.names(access, rows);
    return { versions: rows.map((r) => this.summary(r, names)) };
  }

  async get(ctx: RequestContext, rawId: string): Promise<LegalTextVersionResponse> {
    const access = await this.begin(ctx, "read");
    const row = await this.find(access, rawId);
    return { version: await this.detail(access, row) };
  }

  private async find(access: StaffAccess, rawId: string): Promise<Row> {
    if (!UuidSchema.safeParse(rawId).success) throw new ApiError("NOT_FOUND");
    const row = await access.staffData((raw) =>
      (raw as unknown as Tx).legalTextVersion.findUnique({
        where: { id: rawId.toLowerCase() },
        select: SELECT,
      }),
    );
    if (!row) throw new ApiError("NOT_FOUND");
    return row;
  }

  private async mutate<T>(
    access: StaffAccess,
    fn: (tx: Tx, raw: unknown) => Promise<T>,
  ): Promise<T> {
    try {
      return await access.staffData((raw) => fn(raw as unknown as Tx, raw));
    } catch (error) {
      if (error instanceof ApiError || !isGuardRefusal(error)) throw error;
      throw conflict("db_guard");
    }
  }

  private auditEvent(
    access: StaffAccess,
    tx: unknown,
    action: string,
    row: Row,
    permission: string,
    extra: Record<string, unknown> = {},
  ) {
    return access.audit(tx, {
      action,
      resourceType: "legal_text",
      resourceId: row.id,
      siteId: row.siteId,
      permission,
      metadata: {
        key: row.key,
        locale: row.locale,
        version: row.version,
        sha256: row.sha256,
        ...extra,
      },
    });
  }

  async createDraft(ctx: RequestContext, body: unknown): Promise<LegalTextVersionResponse> {
    const access = await this.begin(ctx, "edit");
    const input = parseBody(LegalTextDraftCreateRequestSchema, body);
    const ev = evidenceOf(input.key, input.text);
    const scope = LegalTextsService.scopeOf(access, input.siteId);
    // COOKIE-1 (ADR-035): a cookie policy belongs to one site; a shared one would mix the sites'
    // cookies (each site has its own inventory).
    if (legalDocumentSiteOnly(input.key) && scope === null)
      throw invalid("siteId", "site_required");
    const row = await this.mutate(access, async (tx, raw) => {
      if (
        await tx.legalTextVersion.count({
          where: { key: input.key, locale: input.locale, status: "DRAFT", ...inScope(scope) },
        })
      ) {
        throw conflict("draft_exists", "key");
      }
      if (input.translatesId) {
        const src = await tx.legalTextVersion.findUnique({
          where: { id: input.translatesId.toLowerCase() },
          select: SELECT,
        });
        if (
          !src ||
          src.status !== "PUBLISHED" ||
          src.key !== input.key ||
          src.locale === input.locale ||
          (src.siteId !== null && src.siteId !== scope)
        ) {
          throw invalid("translatesId", "published_source_of_same_document");
        }
      }
      const created = await tx.legalTextVersion.create({
        data: {
          key: input.key,
          locale: input.locale,
          siteId: scope,
          text: ev.text,
          sections: ev.sections ?? undefined,
          sha256: ev.sha256,
          reviewNote: input.reviewNote,
          translatesId: input.translatesId?.toLowerCase() ?? null,
          createdById: access.userId,
        },
        select: SELECT,
      });
      await this.auditEvent(access, raw, "legal_text.draft_created", created, EDIT);
      return created;
    });
    return { version: await this.detail(access, row) };
  }

  async updateDraft(
    ctx: RequestContext,
    rawId: string,
    body: unknown,
  ): Promise<LegalTextVersionResponse> {
    const access = await this.begin(ctx, "edit");
    const input = parseBody(LegalTextDraftUpdateRequestSchema, body);
    const existing = await this.find(access, rawId);
    if (existing.status !== "DRAFT") throw conflict("published");
    const ev = evidenceOf(existing.key, input.text);
    const row = await this.mutate(access, async (tx, raw) => {
      const cur = await tx.legalTextVersion.findUnique({
        where: { id: existing.id },
        select: SELECT,
      });
      if (!cur || cur.status !== "DRAFT") throw conflict("published");
      if (cur.revision !== input.revision) throw conflict("stale", "revision");
      const updated = await tx.legalTextVersion.update({
        where: { id: existing.id },
        data: {
          text: ev.text,
          sections: ev.sections ?? undefined,
          sha256: ev.sha256,
          reviewNote: input.reviewNote,
          revision: cur.revision + 1,
          updatedAt: this.clock.now(),
          // An approval is for exact words: a changed text needs its review again.
          // …and a changed text is no longer the one sent for approval.
          ...(ev.sha256 !== cur.sha256
            ? {
                legalReview: "REQUIRED",
                reviewApprovedAt: null,
                reviewApprovedById: null,
                reviewRequestedAt: null,
                reviewRequestedById: null,
              }
            : {}),
        },
        select: SELECT,
      });
      await this.auditEvent(access, raw, "legal_text.draft_updated", updated, EDIT, {
        textChanged: ev.sha256 !== cur.sha256,
      });
      return updated;
    });
    return { version: await this.detail(access, row) };
  }

  async deleteDraft(ctx: RequestContext, rawId: string): Promise<void> {
    const access = await this.begin(ctx, "edit");
    const existing = await this.find(access, rawId);
    if (existing.status !== "DRAFT") throw conflict("published");
    await this.mutate(access, async (tx, raw) => {
      // B8: a draft that was sent for approval has review events, which are history (append-only,
      // never deleted): it is changed or sent back, not deleted.
      const events = await tx.legalTextReviewEvent.count({
        where: { versionId: existing.id },
      });
      if (events > 0) throw conflict("has_history");
      await tx.legalTextVersion.delete({ where: { id: existing.id } });
      await this.auditEvent(access, raw, "legal_text.draft_deleted", existing, EDIT);
    });
  }

  async publish(
    ctx: RequestContext,
    rawId: string,
    body: unknown,
  ): Promise<LegalTextVersionResponse> {
    const access = await this.begin(ctx, "publish");
    const input = parseBody(LegalTextPublishRequestSchema, body);
    const existing = await this.find(access, rawId);
    if (existing.status !== "DRAFT") throw conflict("published");
    const now = this.clock.now();
    const day = now.toISOString().slice(0, 10);
    const row = await this.mutate(access, async (tx, raw) => {
      const cur = await tx.legalTextVersion.findUnique({
        where: { id: existing.id },
        select: SELECT,
      });
      if (!cur || cur.status !== "DRAFT") throw conflict("published");
      if (cur.sha256 !== input.sha256) throw conflict("stale", "sha256");
      // DP-306: a notice or consent text is evidence — its values are filled in now and frozen;
      // a missing value (or a placeholder of processing that does not happen yet) refuses it.
      const frozen = publicationText(cur.key, cur.text, { labels: labelsFor(cur.locale) });
      if (!frozen.ok) throw invalid("text", frozen.rule);
      const textChanged = frozen.text !== cur.text;
      // LEGAL-FOOTER: production never publishes a text with an open legal-review point; B8:
      // production publishes only approved words (filled-in values are new words).
      const refusal = legalPublishRefusal({
        production: this.production,
        text: cur.text,
        legalReview: cur.legalReview,
        textChanged,
      });
      if (refusal) {
        throw conflict(refusal, refusal === "open_review_markers" ? "text" : "legalReview");
      }
      const sameDay = await tx.legalTextVersion.count({
        where: {
          key: cur.key,
          locale: cur.locale,
          status: "PUBLISHED",
          version: { startsWith: `${day}.` },
          ...inScope(cur.siteId),
        },
      });
      const published = await tx.legalTextVersion.update({
        where: { id: cur.id },
        data: {
          status: "PUBLISHED",
          version: versionName(day, cur.locale, sameDay),
          publishedAt: now,
          publishedById: access.userId,
          updatedAt: now,
          reviewRequestedAt: null,
          reviewRequestedById: null,
          ...(textChanged
            ? {
                text: frozen.text,
                sha256: sha256Hex(frozen.text),
                // An approval is for exact words; filled-in values make new words.
                legalReview: "REQUIRED",
                reviewApprovedAt: null,
                reviewApprovedById: null,
              }
            : {}),
        },
        select: SELECT,
      });
      await LegalTextsService.event(tx, published, "PUBLISHED", access.userId);
      await this.auditEvent(access, raw, "legal_text.published", published, PUBLISH, {
        legalReview: published.legalReview,
        valuesFilledIn: textChanged,
      });
      return published;
    });
    return { version: await this.detail(access, row) };
  }

  async approveReview(
    ctx: RequestContext,
    rawId: string,
    body: unknown,
  ): Promise<LegalTextVersionResponse> {
    const access = await this.begin(ctx, "publish");
    const input = parseBody(LegalTextReviewRequestSchema, body);
    const existing = await this.find(access, rawId);
    if (existing.legalReview === "APPROVED") throw conflict("already_approved", "legalReview");
    const now = this.clock.now();
    const row = await this.mutate(access, async (tx, raw) => {
      const cur = await tx.legalTextVersion.findUnique({
        where: { id: existing.id },
        select: SELECT,
      });
      if (!cur) throw new ApiError("NOT_FOUND");
      if (cur.sha256 !== input.sha256) throw conflict("stale", "sha256");
      if (cur.legalReview === "APPROVED") throw conflict("already_approved", "legalReview");
      // B8: a draft is approved after it was sent for approval (a published version of before
      // DP-437 may still get its recorded review).
      if (cur.status === "DRAFT" && !cur.reviewRequestedAt) {
        throw conflict("not_submitted", "legalReview");
      }
      // LEGAL-FOOTER: an approval is for final words; open [[LEGAL-REVIEW: …]] points remain.
      if (openReviewMarkers(cur.text).length > 0) throw conflict("open_review_markers", "text");
      const updated = await tx.legalTextVersion.update({
        where: { id: cur.id },
        data: {
          legalReview: "APPROVED",
          reviewApprovedAt: now,
          reviewApprovedById: access.userId,
          updatedAt: now,
        },
        select: SELECT,
      });
      await LegalTextsService.event(tx, updated, "APPROVED", access.userId, input.note);
      await this.auditEvent(access, raw, "legal_text.review_approved", updated, PUBLISH);
      return updated;
    });
    return { version: await this.detail(access, row) };
  }

  /** B8: send a draft for approval (the exact words: its SHA-256). */
  async submit(
    ctx: RequestContext,
    rawId: string,
    body: unknown,
  ): Promise<LegalTextVersionResponse> {
    const access = await this.begin(ctx, "edit");
    const input = parseBody(LegalTextSubmitRequestSchema, body);
    const existing = await this.find(access, rawId);
    if (existing.status !== "DRAFT") throw conflict("published");
    const now = this.clock.now();
    const row = await this.mutate(access, async (tx, raw) => {
      const cur = await tx.legalTextVersion.findUnique({
        where: { id: existing.id },
        select: SELECT,
      });
      if (!cur || cur.status !== "DRAFT") throw conflict("published");
      if (cur.sha256 !== input.sha256) throw conflict("stale", "sha256");
      if (cur.reviewRequestedAt) throw conflict("already_submitted", "legalReview");
      if (cur.legalReview === "APPROVED") throw conflict("already_approved", "legalReview");
      const updated = await tx.legalTextVersion.update({
        where: { id: cur.id },
        data: { reviewRequestedAt: now, reviewRequestedById: access.userId, updatedAt: now },
        select: SELECT,
      });
      await LegalTextsService.event(tx, updated, "SUBMITTED", access.userId, input.note);
      await this.auditEvent(access, raw, "legal_text.review_requested", updated, EDIT);
      return updated;
    });
    return { version: await this.detail(access, row) };
  }

  /** B8: send a draft back to its editors with a note (not approved). */
  async requestChanges(
    ctx: RequestContext,
    rawId: string,
    body: unknown,
  ): Promise<LegalTextVersionResponse> {
    const access = await this.begin(ctx, "publish");
    const input = parseBody(LegalTextChangesRequestSchema, body);
    const existing = await this.find(access, rawId);
    if (existing.status !== "DRAFT") throw conflict("published");
    const now = this.clock.now();
    const row = await this.mutate(access, async (tx, raw) => {
      const cur = await tx.legalTextVersion.findUnique({
        where: { id: existing.id },
        select: SELECT,
      });
      if (!cur || cur.status !== "DRAFT") throw conflict("published");
      if (cur.sha256 !== input.sha256) throw conflict("stale", "sha256");
      if (!cur.reviewRequestedAt && cur.legalReview !== "APPROVED") {
        throw conflict("not_submitted", "legalReview");
      }
      const updated = await tx.legalTextVersion.update({
        where: { id: cur.id },
        data: {
          reviewRequestedAt: null,
          reviewRequestedById: null,
          legalReview: "REQUIRED",
          reviewApprovedAt: null,
          reviewApprovedById: null,
          updatedAt: now,
        },
        select: SELECT,
      });
      await LegalTextsService.event(tx, updated, "CHANGES_REQUESTED", access.userId, input.note);
      await this.auditEvent(access, raw, "legal_text.changes_requested", updated, PUBLISH);
      return updated;
    });
    return { version: await this.detail(access, row) };
  }

  /**
   * B8: publish the text of an earlier published version again, as a new version of the same
   * scope (the earlier version is never changed). Approved only when the same words were approved
   * in this scope; production refuses words without that approval.
   */
  async restore(
    ctx: RequestContext,
    rawId: string,
    body: unknown,
  ): Promise<LegalTextVersionResponse> {
    const access = await this.begin(ctx, "publish");
    const input = parseBody(LegalTextRestoreRequestSchema, body);
    const old = await this.find(access, rawId);
    if (old.status !== "PUBLISHED") throw conflict("not_published");
    if (old.sha256 !== input.sha256) throw conflict("stale", "sha256");
    const now = this.clock.now();
    const day = now.toISOString().slice(0, 10);
    const row = await this.mutate(access, async (tx, raw) => {
      const scope = {
        key: old.key,
        locale: old.locale,
        status: "PUBLISHED",
        ...inScope(old.siteId),
      };
      const newest = await tx.legalTextVersion.findFirst({
        where: scope,
        orderBy: [{ publishedAt: "desc" }, { version: "desc" }],
        select: SELECT,
      });
      if (newest?.id === old.id) throw conflict("is_current");
      const approved = await tx.legalTextVersion.findFirst({
        where: { ...scope, sha256: old.sha256, legalReview: "APPROVED" },
        select: SELECT,
      });
      if (this.production && !approved) throw conflict("legal_review_required", "legalReview");
      const sameDay = await tx.legalTextVersion.count({
        where: { ...scope, version: { startsWith: `${day}.` } },
      });
      const full = await tx.legalTextVersion.findUnique({
        where: { id: old.id },
        select: { sections: true },
      });
      const created = await tx.legalTextVersion.create({
        data: {
          key: old.key,
          locale: old.locale,
          siteId: old.siteId,
          status: "PUBLISHED",
          version: versionName(day, old.locale, sameDay),
          text: old.text,
          sections: (full as unknown as { sections: unknown } | null)?.sections ?? undefined,
          sha256: old.sha256,
          translatesId: old.translatesId,
          reviewNote: input.note ?? `Restored from ${old.version ?? "an earlier version"}`,
          createdById: access.userId,
          publishedAt: now,
          publishedById: access.userId,
          updatedAt: now,
          ...(approved
            ? {
                legalReview: "APPROVED",
                reviewApprovedAt: approved.reviewApprovedAt,
                reviewApprovedById: approved.reviewApprovedById,
              }
            : {}),
        },
        select: SELECT,
      });
      await LegalTextsService.event(tx, created, "RESTORED", access.userId, input.note, old.id);
      await this.auditEvent(access, raw, "legal_text.restored", created, PUBLISH, {
        restoredFrom: old.version,
        approvalCarried: !!approved,
      });
      return created;
    });
    return { version: await this.detail(access, row) };
  }
}
