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
  TranslationReviewMarkRequestSchema,
  TranslationReviewQuerySchema,
  TRANSLATION_UNIT_KINDS,
  parseTranslationUnitKey,
  translationUnitType,
  type TranslationImportReport,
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

  /** The AI drafts of a site's language with their review state (kinds the caller may read). */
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
    const [marks, cms, catalog, ui] = await Promise.all([
      db.translationReviewMark.findMany({
        where: { siteId, locale: input.locale, kind: { in: [...kinds] } },
        orderBy: [{ kind: "asc" }, { unitKey: "asc" }],
      }),
      types.includes("cms") ? exportCms(db, env) : Promise.resolve({ pages: [], units: [] }),
      types.includes("catalog") ? exportCatalog(db, env) : Promise.resolve([]),
      types.includes("ui") ? exportUi(db, uiEnv(env)) : Promise.resolve([]),
    ]);
    const live = new Map([...cms.units, ...catalog, ...ui].map((u) => [u.key, u]));
    const byKind = Object.fromEntries(
      kinds.map((k) => [k, { pending: 0, reviewed: 0 }]),
    ) as TranslationReviewResponse["byKind"];
    const counts = { pending: 0, reviewed: 0, edited: 0 };
    const items: TranslationReviewItem[] = marks.map((m) => {
      const unit = live.get(m.unitKey);
      const now = norm(unit?.current ?? null);
      const edited = !!unit && (now === null ? true : textHash(now) !== m.targetHash);
      const state = m.reviewedAt ? "reviewed" : "pending";
      const kind = m.kind as TranslationUnitKind;
      byKind[kind] = byKind[kind] ?? { pending: 0, reviewed: 0 };
      byKind[kind][state] += 1;
      counts[state] += 1;
      if (edited && state === "pending") counts.edited += 1;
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
      };
    });
    const canMark = Object.fromEntries(
      TRANSLATION_UNIT_KINDS.map((k) => {
        const e = EDIT_OF[k];
        return [k, a.allows(e.permission, targetOf(e, siteId))];
      }),
    ) as TranslationReviewResponse["canMark"];
    return { siteId, locale: input.locale, counts, byKind, canMark, items };
  }

  /** Mark pending AI drafts reviewed (edit permission of every key's kind; one audit event). */
  async markReviewed(ctx: RequestContext, body: unknown): Promise<TranslationReviewMarkResponse> {
    const a = await this.access.begin(ctx);
    const input = parseBody(TranslationReviewMarkRequestSchema, body);
    const siteId = input.siteId.toLowerCase();
    const kinds = new Set<TranslationUnitKind>();
    for (const key of input.keys) {
      const parsed = parseTranslationUnitKey(key);
      if (parsed) kinds.add(parsed.kind);
    }
    const edits = new Map<string, Edit>();
    for (const k of kinds) edits.set(EDIT_OF[k].permission, EDIT_OF[k]);
    for (const e of edits.values()) {
      const target =
        e.scope === "site"
          ? ({ scope: "site", siteId } as const)
          : ({ scope: "platform" } as const);
      await a.require(e.permission, target, { type: RESOURCE, id: null });
    }
    if (!a.sites.some((s) => s.id === siteId)) throw new ApiError("NOT_FOUND");
    const db = a.db({ siteIds: [siteId], includePlatform: false });
    const now = this.clock.now();
    return db.$transaction(async (tx) => {
      const done = await tx.translationReviewMark.updateMany({
        where: {
          siteId,
          locale: input.locale,
          unitKey: { in: [...new Set(input.keys)] },
          reviewedAt: null,
        },
        data: { reviewedAt: now, reviewedById: a.userId },
      });
      if (done.count > 0) {
        await a.audit(tx, {
          action: "translation.review_marked",
          resourceType: RESOURCE,
          resourceId: null,
          siteId,
          permission: [...edits.keys()][0] ?? "content:edit",
          metadata: { locale: input.locale, marked: done.count, kinds: [...kinds].sort() },
        });
      }
      return { marked: done.count };
    });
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
