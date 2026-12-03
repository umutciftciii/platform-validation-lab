/**
 * ML-13a (DP-244, ADR-028 D13): translation packages — export, read-only dry run, import as drafts
 * (contracts translation-packages.ts for the format, the statuses and the endpoints).
 *
 * Authorization (existing permissions, no new role or permission):
 *  - export: `content:read` of the site for "cms", `product:read` of the site for "catalog";
 *  - dry run: the same read permissions for the parts the package declares; the report says which
 *    edit permissions the caller lacks for the import;
 *  - import: `content:edit` of the site (CMS units), `product:edit` of the site (listing and
 *    category units), `product_master:edit` (platform; specification and image units). Every one
 *    of them or 403 before anything is read (owner decision 2026-11-25: refused as a whole).
 *  - ML-ADMIN-B (DP-437, B9): "ui" units (interface texts) read with `content:read` of the site and
 *    import with `site:manage` (platform, sensitive: fresh MFA step-up, as the Interface texts
 *    editor); "legal" units (form legal texts) read and import with `legal_text:edit` (platform,
 *    sensitive) and only ever become drafts. Neither publishes or approves anything.
 *
 * The package is refused as a whole (400) when it does not match the schema, when a unit's
 * `source`/`current` does not match its hash, or when it names another site key; 409 when the
 * site's default language is no longer the package's source language or the target language is
 * not enabled. Otherwise every unit is decided on its own (units.ts) and the valid ones are written
 * in ONE transaction with the audit events (per row, plus one summary event with the package
 * digest and the counts; never a text). A concurrent change of a row the import writes makes the
 * whole import stale (409); nothing is written then.
 *
 * DP-285: the dry run (read only) and the import each run in ONE bounded transaction
 * (IMPORT_LIMITS, DRY_RUN_LIMITS): the languages, the plan and every write see the same
 * transaction, lock waits and statements are limited by PostgreSQL, and a refusal is 409
 * `{transaction, locked}` or 503 DATABASE_UNAVAILABLE `{transaction, timeout|busy|connection}`
 * instead of a 500 after the lock is released. Every refusal but "connection" is a rollback
 * (nothing written, nothing published); after a lost answer the admin runs the dry run again,
 * which shows the units already imported as unchanged (re-importing writes nothing twice).
 *
 * Idempotency: importing the same package again changes no row and raises no version (content and
 * versions are compared before anything is written). The summary audit event is still written
 * for every import, by design (the attempt is accountable); per-row events only for changed rows.
 */
import { Inject, Injectable } from "@nestjs/common";
import {
  TRANSLATION_PACKAGE_FORMAT,
  TRANSLATION_PACKAGE_VERSION,
  TRANSLATION_UNIT_STATUSES,
  TranslationExportQuerySchema,
  TranslationImportRequestSchema,
  TranslationReviewEditRequestSchema,
  TranslationReviewMarkRequestSchema,
  TranslationReviewQuerySchema,
  TRANSLATION_UNIT_KINDS,
  parseStoredSnapshot,
  parseTranslationUnitKey,
  snapshotLocaleTexts,
  translationUnitType,
  type SnapshotLocaleTexts,
  type TranslationImportReport,
  type TranslationReviewEditResponse,
  type TranslationReviewEntity,
  type TranslationUnit,
  type TranslationReviewItem,
  type TranslationReviewMarkResponse,
  type TranslationReviewResponse,
  type TranslationUnitKind,
  type TranslationPackage,
  type TranslationPackageType,
  type TranslationUnitStatus,
} from "@dream/contracts";
import { ApiError, parseBody } from "../iam/http/api-error.js";
import { transientDbError } from "../iam/bounded-transaction.js";
import { Clock } from "../iam/http/clock.js";
import type { RequestContext } from "../iam/http/request-context.js";
import { StaffAccessService, type StaffAccess } from "../iam/staff/access.js";
import type { SiteScopedClient } from "../iam/site-scope.js";
import type { CmsDb } from "../cms/cms-content.js";
import { mapCmsDbError } from "../cms/errors.js";
import { siteLocalesOf } from "../cms/site-locales.js";
import { keepsOldAddress } from "../seo/redirects.js";
import { applyCatalog, exportCatalog, planCatalog, type CatalogPlan } from "./catalog-part.js";
import { applyCms, exportCms, planCms, type CmsEnv, type CmsPlan } from "./cms-part.js";
import { applyLegal, exportLegal, planLegal, type LegalPlan } from "./legal-part.js";
import { DRY_RUN_LIMITS, IMPORT_LIMITS } from "./limits.js";
import { applyUi, exportUi, planUi, type UiEnv, type UiPlan } from "./ui-part.js";
import { canonicalDigest, norm, textHash, verified } from "./units.js";

const RESOURCE = "translation_package";
type Edit = { permission: string; scope: "site" | "platform" };
const READ = {
  cms: { permission: "content:read", scope: "site" },
  catalog: { permission: "product:read", scope: "site" },
  ui: { permission: "content:read", scope: "site" },
  legal: { permission: "legal_text:edit", scope: "platform" },
} as const satisfies Record<TranslationPackageType, Edit>;

const EDIT_OF = {
  cms: { permission: "content:edit", scope: "site" },
  listing: { permission: "product:edit", scope: "site" },
  category: { permission: "product:edit", scope: "site" },
  spec: { permission: "product_master:edit", scope: "platform" },
  image: { permission: "product_master:edit", scope: "platform" },
  ui: { permission: "site:manage", scope: "platform" },
  legal: { permission: "legal_text:edit", scope: "platform" },
} as const satisfies Record<TranslationUnitKind, Edit>;

const targetOf = (e: Edit, siteId: string) =>
  e.scope === "site" ? ({ scope: "site", siteId } as const) : ({ scope: "platform" } as const);

@Injectable()
export class TranslationPackagesService {
  constructor(
    @Inject(StaffAccessService) private readonly access: StaffAccessService,
    @Inject(Clock) private readonly clock: Clock,
  ) {}

  /** The site's languages: the default one, and `target` must be another enabled one. */
  private static env(a: StaffAccess, siteId: string, target: string): Promise<CmsEnv> {
    return TranslationPackagesService.envIn(
      a.db({ siteIds: [siteId], includePlatform: false }),
      a,
      siteId,
      target,
    );
  }

  /** `env` read through `db` (DP-285: the dry run's or the import's transaction). */
  private static async envIn(
    db: CmsDb,
    a: StaffAccess,
    siteId: string,
    target: string,
  ): Promise<CmsEnv> {
    const locales = (await siteLocalesOf(db, [siteId])).get(siteId) ?? [];
    const def = locales.find((l) => l.isDefault)?.locale;
    if (!def) throw new ApiError("INTERNAL_ERROR");
    if (target === def) {
      throw new ApiError("VALIDATION_FAILED", [{ path: "locale", rule: "is_source" }]);
    }
    if (!locales.some((l) => l.locale === target && l.enabled)) {
      throw new ApiError("CONFLICT_STATE", [{ path: "locale", rule: "not_enabled" }]);
    }
    return {
      siteId,
      site: { locale: def, locales },
      defaultLocale: def,
      targetLocale: target,
      keepsOldAddress: keepsOldAddress(a.sites, siteId),
      siteKey: a.sites.find((s) => s.id === siteId)?.key as CmsEnv["siteKey"],
    };
  }

  private static async requireRead(
    a: StaffAccess,
    siteId: string,
    types: readonly TranslationPackageType[],
  ): Promise<void> {
    for (const t of types) {
      await a.require(READ[t].permission, targetOf(READ[t], siteId), { type: RESOURCE, id: null });
    }
  }

  // --- export -----------------------------------------------------------------------------------

  async exportPackage(
    ctx: RequestContext,
    query: Record<string, unknown>,
  ): Promise<TranslationPackage> {
    const a = await this.access.begin(ctx);
    const input = parseBody(TranslationExportQuerySchema, query);
    const siteId = input.siteId.toLowerCase();
    await TranslationPackagesService.requireRead(a, siteId, input.types);
    const site = a.sites.find((s) => s.id === siteId);
    if (!site) throw new ApiError("NOT_FOUND");
    const env = await TranslationPackagesService.env(a, siteId, input.locale);
    const db = a.db({ siteIds: [siteId], includePlatform: true });
    const cms = input.types.includes("cms") ? await exportCms(db, env) : { pages: [], units: [] };
    const catalog = input.types.includes("catalog") ? await exportCatalog(db, env) : [];
    const ui = input.types.includes("ui") ? await exportUi(db, uiEnv(env)) : [];
    const legal = input.types.includes("legal") ? await exportLegal(db, env) : [];
    const pkg: TranslationPackage = {
      format: TRANSLATION_PACKAGE_FORMAT,
      version: TRANSLATION_PACKAGE_VERSION,
      site: { id: siteId, key: site.key as TranslationPackage["site"]["key"] },
      sourceLocale: env.defaultLocale,
      targetLocale: env.targetLocale,
      exportedAt: this.clock.now().toISOString(),
      types: input.types,
      pages: cms.pages,
      units: [...cms.units, ...catalog, ...ui, ...legal],
    };
    await a.audit(db, {
      action: "translation.package_exported",
      resourceType: RESOURCE,
      resourceId: null,
      siteId,
      permission: READ[input.types[0] ?? "cms"].permission,
      metadata: {
        locale: env.targetLocale,
        types: input.types,
        pages: pkg.pages.length,
        units: pkg.units.length,
        digest: canonicalDigest(pkg),
      },
    });
    return pkg;
  }

  // --- dry run and import ----------------------------------------------------------------------

  dryRun(ctx: RequestContext, body: unknown): Promise<TranslationImportReport> {
    return this.run(ctx, body, true);
  }

  importPackage(ctx: RequestContext, body: unknown): Promise<TranslationImportReport> {
    return this.run(ctx, body, false);
  }

  private async run(
    ctx: RequestContext,
    body: unknown,
    dryRun: boolean,
  ): Promise<TranslationImportReport> {
    const a = await this.access.begin(ctx);
    const request = parseBody(TranslationImportRequestSchema, body);
    const pkg = request.package;
    const origin = dryRun ? undefined : request.origin;
    // A unit whose texts do not match their hashes was changed outside `target`: refused whole.
    const broken: { path: string; rule: string }[] = [];
    pkg.units.forEach((u, i) => {
      if (textHash(u.source) !== u.sourceHash) {
        broken.push({ path: `package.units.${i}.sourceHash`, rule: "mismatch" });
      }
      if (u.current !== null && textHash(u.current) !== u.currentHash) {
        broken.push({ path: `package.units.${i}.currentHash`, rule: "mismatch" });
      }
    });
    if (broken.length) throw new ApiError("VALIDATION_FAILED", broken.slice(0, 50));
    const siteId = pkg.site.id.toLowerCase();

    // Permissions first (403 refuses the whole package; unknown sites are refused too).
    const edits = new Map<string, Edit>();
    for (const u of pkg.units) edits.set(EDIT_OF[u.kind].permission, EDIT_OF[u.kind]);
    if (pkg.pages.length) edits.set(EDIT_OF.cms.permission, EDIT_OF.cms);
    const target = (e: Edit) => targetOf(e, siteId);
    let missingPermissions: string[] = [];
    if (dryRun) {
      await TranslationPackagesService.requireRead(a, siteId, pkg.types);
      missingPermissions = [...edits.values()]
        .filter((e) => !a.allows(e.permission, target(e)))
        .map((e) => e.permission);
    } else {
      for (const e of edits.values()) {
        // ML-ADMIN-B: the sensitive permissions (site:manage, legal_text:edit) need a fresh step-up.
        if (a.refusal(e.permission, target(e)) === "mfa_required") {
          await a.denied(e.permission, { type: RESOURCE, id: null }, "mfa_required");
          throw new ApiError("AUTH_STEP_UP_REQUIRED");
        }
        await a.require(e.permission, target(e), { type: RESOURCE, id: null });
      }
    }
    const site = a.sites.find((s) => s.id === siteId);
    if (!site) throw new ApiError("NOT_FOUND");
    if (site.key !== pkg.site.key) {
      throw new ApiError("VALIDATION_FAILED", [{ path: "package.site.key", rule: "mismatch" }]);
    }
    const digest = canonicalDigest(pkg);
    const scope = { siteIds: [siteId], includePlatform: true };
    const prepare = async (d: CmsDb) => {
      const env = await TranslationPackagesService.envIn(d, a, siteId, pkg.targetLocale);
      if (env.defaultLocale !== pkg.sourceLocale) {
        throw new ApiError("CONFLICT_STATE", [{ path: "package.sourceLocale", rule: "changed" }]);
      }
      return {
        env,
        cms: await planCms(d, env, pkg),
        catalog: await planCatalog(d, env, pkg),
        ui: await planUi(d, uiEnv(env), pkg),
        legal: await planLegal(d, env, pkg),
      };
    };

    try {
      if (dryRun) {
        return await a.boundedTx(scope, DRY_RUN_LIMITS, async (tx) => {
          const p = await prepare(tx);
          return report({
            pkg,
            digest,
            dryRun,
            missingPermissions,
            ...p,
            written: EMPTY_WRITTEN,
            reviewMarks: 0,
          });
        });
      }
      return await a.boundedTx(scope, IMPORT_LIMITS, async (tx) => {
        const p = await prepare(tx);
        const now = this.clock.now();
        const cms = await applyCms(tx, a, p.env, p.cms, { now, digest });
        const catalog = await applyCatalog(tx, a, p.env, p.catalog, { digest });
        const how = { digest, now, origin: origin ?? ("import" as const) };
        const uiTexts = await applyUi(tx, a, uiEnv(p.env), p.ui, how);
        const legalDrafts = await applyLegal(tx, a, p.env, p.legal, how);
        const written = {
          cmsPagesCreated: cms.created,
          cmsPagesUpdated: cms.updated,
          ...catalog,
          uiTexts,
          legalDrafts,
        };
        const reviewMarks = origin
          ? await recordReviewMarks(tx, a, { pkg, siteId, origin, now, plan: p })
          : 0;
        const out = report({
          pkg,
          digest,
          dryRun,
          missingPermissions: [],
          ...p,
          written,
          reviewMarks,
        });
        await a.audit(tx, {
          action: "translation.package_imported",
          resourceType: RESOURCE,
          resourceId: null,
          siteId,
          permission: [...edits.keys()][0] ?? "content:edit",
          metadata: {
            digest,
            sourceLocale: pkg.sourceLocale,
            targetLocale: pkg.targetLocale,
            types: pkg.types,
            exportedAt: pkg.exportedAt,
            counts: out.counts,
            written,
            ...(origin ? { origin, reviewMarks } : {}),
          },
        });
        return out;
      });
    } catch (e) {
      const transient = transientDbError(e);
      if (transient) throw transient;
      return mapCmsDbError(e);
    }
  }

  // --- NL-1 (DP-431): review marks of AI drafts -------------------------------------------------

  /**
   * The AI drafts of a site's language with their review state (kinds the caller may read).
   * ML-ADMIN-D (D2/D5/D6): each with its source and stored text side by side, whether its source
   * changed since, who imported and reviewed it; plus the publication state of the CMS pages and
   * listings the drafts belong to.
   */
  async review(
    ctx: RequestContext,
    query: Record<string, unknown>,
  ): Promise<TranslationReviewResponse> {
    const a = await this.access.begin(ctx);
    const input = parseBody(TranslationReviewQuerySchema, query);
    const siteId = input.siteId.toLowerCase();
    const target = { scope: "site", siteId } as const;
    const types = (["cms", "catalog", "ui"] as const).filter((t) =>
      a.allows(READ[t].permission, targetOf(READ[t], siteId)),
    );
    if (!types.length) await a.require(READ.cms.permission, target, { type: RESOURCE, id: null });
    if (!a.sites.some((s) => s.id === siteId)) throw new ApiError("NOT_FOUND");
    const env = await TranslationPackagesService.env(a, siteId, input.locale);
    const db = a.db({ siteIds: [siteId], includePlatform: true });
    const kinds = TRANSLATION_UNIT_KINDS.filter((k) =>
      (types as readonly TranslationPackageType[]).includes(translationUnitType(k)),
    );
    const [marks, live] = await Promise.all([
      db.translationReviewMark.findMany({
        where: { siteId, locale: input.locale, kind: { in: [...kinds] } },
        orderBy: [{ kind: "asc" }, { unitKey: "asc" }],
      }),
      liveUnits(db, env, types),
    ]);
    const names = await a.staffNames([
      ...new Set(marks.flatMap((m) => [m.importedById, m.reviewedById ?? m.importedById])),
    ]);
    const actor = (id: string | null) => (id ? { id, name: names.get(id) ?? "Staff user" } : null);
    const byKind = Object.fromEntries(
      kinds.map((k) => [k, { pending: 0, reviewed: 0 }]),
    ) as TranslationReviewResponse["byKind"];
    const counts = { pending: 0, reviewed: 0, edited: 0, sourceChanged: 0, missing: 0 };
    const items: TranslationReviewItem[] = marks.map((m) => {
      const unit = live.get(m.unitKey);
      const now = norm(unit?.current ?? null);
      const edited = !!unit && (now === null ? true : textHash(now) !== m.targetHash);
      const sourceChanged = !!unit && unit.sourceHash !== m.sourceHash;
      const state = m.reviewedAt ? "reviewed" : "pending";
      const kind = m.kind as TranslationUnitKind;
      byKind[kind] = byKind[kind] ?? { pending: 0, reviewed: 0 };
      byKind[kind][state] += 1;
      counts[state] += 1;
      if (edited && state === "pending") counts.edited += 1;
      if (sourceChanged) counts.sourceChanged += 1;
      if (!unit) counts.missing += 1;
      return {
        key: m.unitKey,
        kind,
        entityId: m.entityId,
        field: parseTranslationUnitKey(m.unitKey)?.field ?? "",
        context: unit?.context ?? null,
        origin: m.origin as TranslationReviewItem["origin"],
        state,
        edited,
        missing: !unit,
        importedAt: m.importedAt.toISOString(),
        reviewedAt: m.reviewedAt?.toISOString() ?? null,
        source: unit?.source ?? null,
        current: unit?.current ?? null,
        currentHash: unit?.currentHash ?? null,
        maxLength: unit?.maxLength ?? null,
        multiline: unit?.multiline ?? false,
        sourceChanged,
        importedBy: actor(m.importedById),
        reviewedBy: actor(m.reviewedById),
      };
    });
    const canMark = Object.fromEntries(
      TRANSLATION_UNIT_KINDS.map((k) => {
        const e = EDIT_OF[k];
        return [k, a.allows(e.permission, targetOf(e, siteId))];
      }),
    ) as TranslationReviewResponse["canMark"];
    const canPublish = {
      cms: a.allows("content:publish", target),
      listing: a.allows("product:publish", target),
    };
    const entities = await reviewEntities(db, siteId, input.locale, items);
    return {
      siteId,
      locale: input.locale,
      sourceLocale: env.defaultLocale,
      counts,
      byKind,
      canMark,
      canPublish,
      items,
      entities,
    };
  }

  /** The edit permission of every kind of `keys` (403 before anything is read). */
  private static async requireEdit(
    a: StaffAccess,
    siteId: string,
    keys: readonly string[],
  ): Promise<{ kinds: Set<TranslationUnitKind>; edits: Map<string, Edit> }> {
    const kinds = new Set<TranslationUnitKind>();
    for (const key of keys) {
      const parsed = parseTranslationUnitKey(key);
      if (parsed) kinds.add(parsed.kind);
    }
    const edits = new Map<string, Edit>();
    for (const k of kinds) edits.set(EDIT_OF[k].permission, EDIT_OF[k]);
    for (const e of edits.values()) {
      // ML-ADMIN-D: as the import — a sensitive permission (site:manage) wants a fresh step-up.
      if (a.refusal(e.permission, targetOf(e, siteId)) === "mfa_required") {
        await a.denied(e.permission, { type: RESOURCE, id: null }, "mfa_required");
        throw new ApiError("AUTH_STEP_UP_REQUIRED");
      }
      await a.require(e.permission, targetOf(e, siteId), { type: RESOURCE, id: null });
    }
    if (!a.sites.some((s) => s.id === siteId)) throw new ApiError("NOT_FOUND");
    return { kinds, edits };
  }

  /**
   * Mark pending AI drafts reviewed (edit permission of every key's kind; one audit event).
   * ML-ADMIN-D (D3): the mark records the source and the text the reviewer saw; a key whose text
   * no longer exists (missing) is not marked.
   */
  async markReviewed(ctx: RequestContext, body: unknown): Promise<TranslationReviewMarkResponse> {
    const a = await this.access.begin(ctx);
    const input = parseBody(TranslationReviewMarkRequestSchema, body);
    const siteId = input.siteId.toLowerCase();
    const { kinds, edits } = await TranslationPackagesService.requireEdit(a, siteId, input.keys);
    const env = await TranslationPackagesService.env(a, siteId, input.locale);
    const db = a.db({ siteIds: [siteId], includePlatform: true });
    const types = [...new Set([...kinds].map(translationUnitType))];
    const live = await liveUnits(db, env, types);
    const marked = await markWithLive(a, {
      siteId,
      locale: input.locale,
      keys: input.keys,
      live,
      kinds,
      permission: [...edits.keys()][0] ?? "content:edit",
      now: this.clock.now(),
    });
    return { marked };
  }

  /**
   * ML-ADMIN-D (D4): correct one AI draft — the import of that one unit (built from today's
   * export of its part), so every rule of a package import applies; then, if asked, mark it.
   */
  async editReviewed(ctx: RequestContext, body: unknown): Promise<TranslationReviewEditResponse> {
    const a = await this.access.begin(ctx);
    const input = parseBody(TranslationReviewEditRequestSchema, body);
    const siteId = input.siteId.toLowerCase();
    const parsed = parseTranslationUnitKey(input.key);
    if (!parsed || parsed.kind === "legal") {
      throw new ApiError("VALIDATION_FAILED", [{ path: "key", rule: "not_reviewable" }]);
    }
    const type = translationUnitType(parsed.kind);
    await TranslationPackagesService.requireRead(a, siteId, [type]);
    await TranslationPackagesService.requireEdit(a, siteId, [input.key]);
    const site = a.sites.find((s) => s.id === siteId);
    if (!site) throw new ApiError("NOT_FOUND");
    const env = await TranslationPackagesService.env(a, siteId, input.locale);
    const db = a.db({ siteIds: [siteId], includePlatform: true });
    const mark = await db.translationReviewMark.findFirst({
      where: { siteId, locale: input.locale, unitKey: input.key },
      select: { id: true },
    });
    if (!mark) throw new ApiError("NOT_FOUND");
    const part =
      type === "cms"
        ? await exportCms(db, env)
        : {
            pages: [],
            units:
              type === "catalog" ? await exportCatalog(db, env) : await exportUi(db, uiEnv(env)),
          };
    const unit = part.units.find((u) => u.key === input.key);
    if (!unit) throw new ApiError("NOT_FOUND");
    if (unit.currentHash !== input.currentHash) {
      throw new ApiError("CONFLICT_STATE", [{ path: "currentHash", rule: "stale" }]);
    }
    const pkg: TranslationPackage = {
      format: TRANSLATION_PACKAGE_FORMAT,
      version: TRANSLATION_PACKAGE_VERSION,
      site: { id: siteId, key: site.key as TranslationPackage["site"]["key"] },
      sourceLocale: env.defaultLocale,
      targetLocale: env.targetLocale,
      exportedAt: this.clock.now().toISOString(),
      types: [type],
      pages: part.pages.filter((p) => p.groupId === parsed.id),
      units: [{ ...unit, target: input.text }],
    };
    const report = await this.run(ctx, { package: pkg }, false);
    const result = report.units.find((u) => u.key === input.key);
    const status = result?.status ?? "not_found";
    const rule = result?.rule ?? null;
    if (status !== "create" && status !== "update" && status !== "unchanged") {
      if (status === "conflict") {
        throw new ApiError("CONFLICT_STATE", [{ path: "text", rule: rule ?? "conflict" }]);
      }
      throw new ApiError("VALIDATION_FAILED", [{ path: "text", rule: rule ?? status }]);
    }
    let marked = false;
    if (input.markReviewed) {
      const after = await liveUnits(db, env, [type]);
      marked =
        (await markWithLive(a, {
          siteId,
          locale: input.locale,
          keys: [input.key],
          live: after,
          kinds: new Set([parsed.kind]),
          permission: EDIT_OF[parsed.kind].permission,
          now: this.clock.now(),
        })) > 0;
    }
    return { status, rule, marked };
  }
}

/** Today's units of the parts `types` names, by key (what the review compares the marks with). */
async function liveUnits(
  db: CmsDb,
  env: CmsEnv,
  types: readonly TranslationPackageType[],
): Promise<Map<string, TranslationUnit>> {
  const [cms, catalog, ui] = await Promise.all([
    types.includes("cms") ? exportCms(db, env) : Promise.resolve({ pages: [], units: [] }),
    types.includes("catalog") ? exportCatalog(db, env) : Promise.resolve([]),
    types.includes("ui") ? exportUi(db, uiEnv(env)) : Promise.resolve([]),
  ]);
  return new Map([...cms.units, ...catalog, ...ui].map((u) => [u.key, u]));
}

/**
 * ML-ADMIN-D (D3): marks the pending `keys` that still exist reviewed, recording the source and
 * the text the reviewer saw; one audit event (counts and kinds, never a text).
 */
async function markWithLive(
  a: StaffAccess,
  input: {
    siteId: string;
    locale: string;
    keys: readonly string[];
    live: Map<string, TranslationUnit>;
    kinds: Set<TranslationUnitKind>;
    permission: string;
    now: Date;
  },
): Promise<number> {
  const { siteId, locale, live, now } = input;
  const db = a.db({ siteIds: [siteId], includePlatform: false });
  return db.$transaction(async (tx) => {
    const pending = await tx.translationReviewMark.findMany({
      where: { siteId, locale, unitKey: { in: [...new Set(input.keys)] }, reviewedAt: null },
      select: { id: true, unitKey: true },
    });
    let marked = 0;
    let skipped = 0;
    for (const m of pending) {
      const unit = live.get(m.unitKey);
      const text = unit ? norm(unit.current) : null;
      if (!unit || text === null) {
        skipped += 1;
        continue;
      }
      // An interface text is compared exactly (as the import stores it).
      const shown = unit.kind === "ui" ? (unit.current as string) : text;
      const done = await tx.translationReviewMark.updateMany({
        where: { id: m.id, reviewedAt: null },
        data: {
          reviewedAt: now,
          reviewedById: a.userId,
          sourceHash: unit.sourceHash,
          targetHash: textHash(shown),
        },
      });
      marked += done.count;
    }
    if (marked > 0) {
      await a.audit(tx, {
        action: "translation.review_marked",
        resourceType: RESOURCE,
        resourceId: null,
        siteId,
        permission: input.permission,
        metadata: { locale, marked, skipped, kinds: [...input.kinds].sort() },
      });
    }
    return marked;
  });
}

/**
 * ML-ADMIN-D (D6): the publication state, in `locale`, of the CMS pages and listings the drafts
 * belong to. A CMS page: live when its publication is PUBLISHED, with changes when its draft
 * version is newer than the published revision's. A listing: live when its PUBLISHED snapshot has
 * texts in `locale`, with changes when a listing text of the review differs from them.
 */
async function reviewEntities(
  db: CmsDb,
  siteId: string,
  locale: string,
  items: readonly TranslationReviewItem[],
): Promise<TranslationReviewEntity[]> {
  const groupIds = [...new Set(items.filter((i) => i.kind === "cms").map((i) => i.entityId))];
  const listingIds = [...new Set(items.filter((i) => i.kind === "listing").map((i) => i.entityId))];
  const label = (entityId: string) =>
    (items.find((i) => i.entityId === entityId && i.context)?.context ?? entityId).slice(0, 200);
  const out: TranslationReviewEntity[] = [];
  if (groupIds.length) {
    const pages = await db.cmsPage.findMany({
      where: { siteId, locale, translationGroupId: { in: groupIds } },
      select: { id: true, title: true, version: true, translationGroupId: true },
    });
    // Publications and their revisions are read on their own (site scope: no nested to-one).
    const pubs = pages.length
      ? await db.cmsPagePublication.findMany({
          where: { siteId, pageId: { in: pages.map((p) => p.id) } },
          select: { pageId: true, status: true, version: true, revisionId: true },
        })
      : [];
    const revisions = pubs.length
      ? await db.cmsPageRevision.findMany({
          where: { siteId, id: { in: pubs.map((p) => p.revisionId) } },
          select: { id: true, pageVersion: true },
        })
      : [];
    for (const g of groupIds) {
      const p = pages.find((x) => x.translationGroupId === g);
      const pubRow = p ? pubs.find((x) => x.pageId === p.id) : undefined;
      const live =
        pubRow?.status === "PUBLISHED"
          ? revisions.find((r) => r.id === pubRow.revisionId)
          : undefined;
      out.push({
        type: "cms_page",
        id: g,
        pageId: p?.id ?? null,
        label: (p?.title ?? label(g)).slice(0, 200),
        publication: !live
          ? "not_published"
          : live.pageVersion === p?.version
            ? "published"
            : "changes",
        draftVersion: p?.version ?? null,
        publicationVersion: pubRow?.version ?? null,
      });
    }
  }
  if (listingIds.length) {
    const [listings, pubs] = await Promise.all([
      db.productSiteListing.findMany({
        where: { siteId, id: { in: listingIds } },
        select: { id: true, productId: true },
      }),
      db.productPublication.findMany({
        where: { siteId, listingId: { in: listingIds }, status: "PUBLISHED" },
        select: { listingId: true, snapshot: true },
      }),
    ]);
    for (const l of listings) {
      const pub = pubs.find((p) => p.listingId === l.id);
      const snap = pub ? parseStoredSnapshot(pub.snapshot) : null;
      const texts = snap ? snapshotLocaleTexts(snap, locale) : null;
      const own = items.filter((i) => i.kind === "listing" && i.entityId === l.id);
      out.push({
        type: "listing",
        id: l.id,
        productId: l.productId,
        label: label(l.id),
        publication: !texts
          ? "not_published"
          : own.every((i) => i.missing || norm(i.current) === norm(liveListingText(texts, i.field)))
            ? "published"
            : "changes",
      });
    }
  }
  return out;
}

/** The text of a listing field (package field name) in a snapshot's language. */
function liveListingText(t: SnapshotLocaleTexts, field: string): string | null {
  switch (field) {
    case "title":
      return t.name;
    case "summary":
      return t.summary;
    case "description":
      return t.description;
    case "seo.title":
      return t.seo.title;
    case "seo.description":
      return t.seo.description;
    case "seo.ogTitle":
      return t.seo.ogTitle;
    case "seo.ogDescription":
      return t.seo.ogDescription;
    default:
      return null;
  }
}

/** ML-ADMIN-B: the env of the interface part (the site key decides the form keys). */
const uiEnv = (env: CmsEnv): UiEnv => ({
  siteId: env.siteId,
  defaultLocale: env.defaultLocale,
  targetLocale: env.targetLocale,
  siteKey: env.siteKey as UiEnv["siteKey"],
});

/**
 * NL-1: one review mark per unit an `ai_draft` import verified (written, or already equal to the
 * draft). A mark whose imported text is unchanged stays as it is (a repeated import writes
 * nothing); a new draft text renews it and makes it pending again.
 */
async function recordReviewMarks(
  tx: CmsDb,
  a: StaffAccess,
  input: {
    pkg: TranslationPackage;
    siteId: string;
    origin: "ai_draft";
    now: Date;
    plan: { cms: CmsPlan; catalog: CatalogPlan; ui: UiPlan };
  },
): Promise<number> {
  const { pkg, siteId, origin, now, plan } = input;
  const wanted = new Map<
    string,
    { kind: TranslationUnitKind; id: string; hash: string; src: string }
  >();
  for (const u of pkg.units) {
    // ML-ADMIN-B: legal texts carry no mark (an AI legal text is a draft with `origin` ai_draft,
    // and only the legal approval workflow publishes it).
    if (u.kind === "legal") continue;
    const d =
      plan.cms.decisions.get(u.key) ??
      plan.catalog.decisions.get(u.key) ??
      plan.ui.decisions.get(u.key);
    // An interface text is compared exactly (never trimmed).
    const text = u.kind === "ui" ? (u.target?.trim() ? u.target : null) : norm(u.target);
    const parsed = parseTranslationUnitKey(u.key);
    if (!verified(d) || text === null || !parsed) continue;
    wanted.set(u.key, {
      kind: parsed.kind,
      id: parsed.id,
      hash: textHash(text),
      src: u.sourceHash,
    });
  }
  if (!wanted.size) return 0;
  const db = tx as unknown as Pick<SiteScopedClient, "translationReviewMark">;
  const existing = new Map(
    (
      await db.translationReviewMark.findMany({
        where: { siteId, locale: pkg.targetLocale, unitKey: { in: [...wanted.keys()] } },
        select: { id: true, unitKey: true, targetHash: true },
      })
    ).map((m) => [m.unitKey, m]),
  );
  let n = 0;
  const fresh = [];
  for (const [key, w] of wanted) {
    const old = existing.get(key);
    if (!old) {
      fresh.push({
        siteId,
        locale: pkg.targetLocale,
        unitKey: key,
        kind: w.kind,
        entityId: w.id,
        origin,
        sourceHash: w.src,
        targetHash: w.hash,
        importedAt: now,
        importedById: a.userId,
      });
    } else if (old.targetHash !== w.hash) {
      await db.translationReviewMark.update({
        where: { id: old.id },
        data: {
          origin,
          sourceHash: w.src,
          targetHash: w.hash,
          importedAt: now,
          importedById: a.userId,
          reviewedAt: null,
          reviewedById: null,
        },
      });
      n += 1;
    }
  }
  if (fresh.length) {
    await db.translationReviewMark.createMany({ data: fresh });
    n += fresh.length;
  }
  return n;
}
const EMPTY_WRITTEN = {
  cmsPagesCreated: 0,
  cmsPagesUpdated: 0,
  listings: 0,
  categories: 0,
  specs: 0,
  images: 0,
  uiTexts: 0,
  legalDrafts: 0,
};

function report(input: {
  pkg: TranslationPackage;
  env: CmsEnv;
  digest: string;
  dryRun: boolean;
  missingPermissions: string[];
  cms: CmsPlan;
  catalog: CatalogPlan;
  ui: UiPlan;
  legal: LegalPlan;
  written: TranslationImportReport["written"];
  reviewMarks: number;
}): TranslationImportReport {
  const counts = Object.fromEntries(TRANSLATION_UNIT_STATUSES.map((s) => [s, 0])) as Record<
    TranslationUnitStatus,
    number
  >;
  const units = input.pkg.units.map((u) => {
    const d = input.cms.decisions.get(u.key) ??
      input.catalog.decisions.get(u.key) ??
      input.ui.decisions.get(u.key) ??
      input.legal.decisions.get(u.key) ?? { status: "not_found" as const, rule: null };
    counts[d.status] += 1;
    return { key: u.key, status: d.status, rule: d.rule };
  });
  return {
    dryRun: input.dryRun,
    digest: input.digest,
    siteId: input.env.siteId,
    sourceLocale: input.pkg.sourceLocale,
    targetLocale: input.pkg.targetLocale,
    canImport: input.missingPermissions.length === 0,
    missingPermissions: input.missingPermissions,
    counts,
    pages: input.cms.pages.map((p) => p.page),
    units,
    reviewMarks: input.reviewMarks,
    written: input.written,
  };
}
