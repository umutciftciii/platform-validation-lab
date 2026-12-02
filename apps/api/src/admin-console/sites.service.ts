/**
 * ADM-1 / DP-316 (roadmap A3): the Sites screen — every site with its domain, languages and
 * defaults. `site:read` is a platform permission (platform administrators); anyone else gets 403
 * (audited). Switching modules stays in the owner console.
 *
 * NL-1 (DP-431): whether visitors see a language (`SiteLocale.public`).
 * ML-ADMIN-A (DP-436, ADR-028 "ML-ADMIN-A as built"): the languages are managed here, without a
 * migration or a deploy — add a language (never public, never a default), open or close it for
 * editing, show or hide it, choose the visitor's default language (`publicDefault`), order the
 * lists, and read how complete each language's content is.
 *
 * Every change: `site:manage` (platform, sensitive: a fresh MFA step-up, AUTH_STEP_UP_REQUIRED
 * otherwise), one transaction, compare-and-set on the values read (a concurrent change answers
 * 409 `locale:changed`), one audit event with the old and new values in the same transaction, no
 * event when nothing changes. The database grants the API exactly these columns (migrations
 * 20270111090000 and 20270112090000) and its CHECKs and deferred consistency trigger hold the same
 * rules (public ⇒ enabled; source and public default enabled and public; exactly one of each).
 *
 * The source language (`isDefault` = `Site.defaultLocale`) is never changed here: every
 * translation is made from it and stored addresses without a prefix are in it.
 */
import { Inject, Injectable } from "@nestjs/common";
import {
  AdminSiteDefaultLocaleRequestSchema,
  AdminSiteLocaleAddRequestSchema,
  AdminSiteLocaleEnabledRequestSchema,
  AdminSiteLocaleOrderRequestSchema,
  AdminSiteLocaleVisibilityRequestSchema,
  LocaleTagSchema,
  MAX_SITE_LOCALES,
  UuidSchema,
  isAddableLocaleTag,
  type AdminSite,
  type AdminSiteChangeResponse,
  type AdminSiteLocaleCompletenessResponse,
  type AdminSitesResponse,
  type SiteLocale,
  type UiSiteKey,
} from "@dream/contracts";
import { siteLocalesOf } from "../cms/site-locales.js";
import { ApiError, parseBody } from "../iam/http/api-error.js";
import type { RequestContext } from "../iam/http/request-context.js";
import { StaffAccessService, type StaffAccess } from "../iam/staff/access.js";
import type { SiteScopedClient } from "../iam/site-scope.js";
import { keepsOldAddress } from "../seo/redirects.js";
import { loadPublishedTexts } from "../legal/published-texts.js";
import { completenessOf } from "../translation-packages/completeness.js";
import { uiMissingCounts } from "../ui-texts/ui-texts.js";

export const SITE_READ = "site:read";
export const SITE_MANAGE = "site:manage";
const PLATFORM = { scope: "platform" } as const;

type Tx = Parameters<Parameters<SiteScopedClient["$transaction"]>[0]>[0];

const conflict = (rule: string) => new ApiError("CONFLICT_STATE", [{ path: "locale", rule }]);

/**
 * ML-ADMIN-B (DP-437 B6): the public site can show the language — its interface dictionary has
 * every key of the source (read inside the change's transaction).
 */
async function uiAvailable(
  tx: Tx,
  site: { id: string; key: string },
  locales: readonly SiteLocale[],
  locale: string,
): Promise<boolean> {
  const source = locales.find((l) => l.isDefault)?.locale;
  if (!source) return false;
  const missing = await uiMissingCounts(tx, site.id, source, [locale], site.key as UiSiteKey);
  return (missing.get(locale) ?? 1) === 0;
}

interface ChangeFrame {
  tx: Tx;
  site: { id: string; key: string };
  locales: SiteLocale[];
  row: SiteLocale | undefined;
  audit: (action: string, metadata: Record<string, unknown>) => Promise<void>;
}

@Injectable()
export class AdminSitesService {
  constructor(@Inject(StaffAccessService) private readonly access: StaffAccessService) {}

  async list(ctx: RequestContext): Promise<AdminSitesResponse> {
    const access = await this.access.begin(ctx);
    await access.require(SITE_READ, PLATFORM, { type: "site", id: null });
    const ids = access.sites.map((s) => s.id);
    const db = access.db({ siteIds: ids, includePlatform: false });
    const reason = access.refusal(SITE_MANAGE, PLATFORM);
    return {
      sites: await AdminSitesService.sitesOf(db, ids),
      canManage: reason === null || reason === "mfa_required",
    };
  }

  private static async sitesOf(db: SiteScopedClient, ids: readonly string[]): Promise<AdminSite[]> {
    const [rows, locales] = await Promise.all([
      db.site.findMany({
        where: { id: { in: [...ids] } },
        orderBy: { key: "asc" },
        select: { id: true, key: true, name: true, primaryDomain: true, defaultLocale: true },
      }),
      siteLocalesOf(db, ids),
    ]);
    return Promise.all(
      rows.map(async (s) => {
        const list = locales.get(s.id) ?? [];
        const missing = await uiMissingCounts(
          db,
          s.id,
          s.defaultLocale,
          list.map((l) => l.locale),
          s.key as UiSiteKey,
        );
        const legal = new Set((await loadPublishedTexts(db, s.id)).sets.map((x) => x.locale));
        return {
          ...s,
          publicDefaultLocale: list.find((l) => l.publicDefault)?.locale ?? s.defaultLocale,
          locales: list,
          uiLocales: list.filter((l) => missing.get(l.locale) === 0).map((l) => l.locale),
          uiMissing: Object.fromEntries(
            list.map((l) => [l.locale, Math.min(missing.get(l.locale) ?? 0, 100_000)]),
          ),
          legalForms: Object.fromEntries(list.map((l) => [l.locale, legal.has(l.locale)])),
        };
      }),
    );
  }

  // --- changes ---------------------------------------------------------------------------------

  /** NL-1: show or hide a language for visitors. */
  setVisibility(
    ctx: RequestContext,
    siteIdParam: unknown,
    localeParam: unknown,
    body: unknown,
  ): Promise<AdminSiteChangeResponse> {
    return this.change(ctx, siteIdParam, localeParam, async ({ tx, site, locales, row, audit }) => {
      const input = parseBody(AdminSiteLocaleVisibilityRequestSchema, body);
      if (!row) throw new ApiError("NOT_FOUND");
      if (row.public === input.public) return false;
      if (row.publicDefault) throw conflict("is_default");
      if (row.isDefault) throw conflict("is_source");
      if (input.public && !row.enabled) throw conflict("not_enabled");
      if (input.public && !(await uiAvailable(tx, site, locales, row.locale))) {
        throw conflict("ui_unavailable");
      }
      await AdminSitesService.cas(tx, site.id, row, { public: input.public });
      await audit("site.locale_changed", {
        locale: row.locale,
        publicBefore: row.public,
        publicAfter: input.public,
      });
      return true;
    });
  }

  /** ML-ADMIN-A: open or close a language for editing. */
  setEnabled(
    ctx: RequestContext,
    siteIdParam: unknown,
    localeParam: unknown,
    body: unknown,
  ): Promise<AdminSiteChangeResponse> {
    return this.change(ctx, siteIdParam, localeParam, async ({ tx, site, row, audit }) => {
      const input = parseBody(AdminSiteLocaleEnabledRequestSchema, body);
      if (!row) throw new ApiError("NOT_FOUND");
      if (row.enabled === input.enabled) return false;
      if (!input.enabled) {
        if (row.publicDefault) throw conflict("is_default");
        if (row.isDefault) throw conflict("is_source");
        if (row.public) throw conflict("is_public");
      }
      await AdminSitesService.cas(tx, site.id, row, { enabled: input.enabled });
      await audit("site.locale_changed", {
        locale: row.locale,
        enabledBefore: row.enabled,
        enabledAfter: input.enabled,
      });
      return true;
    });
  }

  /** ML-ADMIN-A: add a language (not public, not a default; enabled unless asked otherwise). */
  addLocale(
    ctx: RequestContext,
    siteIdParam: unknown,
    body: unknown,
  ): Promise<AdminSiteChangeResponse> {
    return this.change(ctx, siteIdParam, null, async ({ tx, site, locales, audit }) => {
      const input = parseBody(AdminSiteLocaleAddRequestSchema, body);
      const locale = input.locale;
      if (!isAddableLocaleTag(locale)) throw conflict("invalid_tag");
      if (locales.some((l) => l.locale === locale)) throw conflict("exists");
      if (locales.length >= MAX_SITE_LOCALES) throw conflict("too_many");
      const enabled = input.enabled ?? true;
      const sortOrder = Math.min(1000, Math.max(0, ...locales.map((l) => l.sortOrder)) + 10);
      try {
        await tx.siteLocale.create({
          data: { siteId: site.id, locale, enabled, sortOrder },
          select: { locale: true },
        });
      } catch (e) {
        // A concurrent add of the same language (primary key).
        if ((e as { code?: string }).code === "P2002") throw conflict("exists");
        throw e;
      }
      await audit("site.locale_added", { locale, enabled, sortOrder });
      return true;
    });
  }

  /** ML-ADMIN-A: the language a visitor gets at the site's root (and hreflang x-default). */
  setDefault(
    ctx: RequestContext,
    siteIdParam: unknown,
    body: unknown,
  ): Promise<AdminSiteChangeResponse> {
    return this.change(ctx, siteIdParam, null, async ({ tx, site, locales, audit }) => {
      const input = parseBody(AdminSiteDefaultLocaleRequestSchema, body);
      const row = locales.find((l) => l.locale === input.locale);
      if (!row) throw new ApiError("NOT_FOUND");
      if (row.publicDefault) return false;
      if (!row.enabled) throw conflict("not_enabled");
      if (!row.public) throw conflict("not_public");
      if (!(await uiAvailable(tx, site, locales, row.locale))) throw conflict("ui_unavailable");
      const current = locales.find((l) => l.publicDefault);
      // Old default off, new default on: the partial unique index allows this order, and the
      // deferred trigger checks "exactly one" at commit.
      if (current) await AdminSitesService.cas(tx, site.id, current, { publicDefault: false });
      await AdminSitesService.cas(tx, site.id, row, { publicDefault: true });
      await audit("site.default_locale_changed", {
        before: current?.locale ?? null,
        after: row.locale,
        sourceLocale: locales.find((l) => l.isDefault)?.locale ?? null,
      });
      return true;
    });
  }

  /** ML-ADMIN-A: the order of the language lists (every language of the site exactly once). */
  setOrder(
    ctx: RequestContext,
    siteIdParam: unknown,
    body: unknown,
  ): Promise<AdminSiteChangeResponse> {
    return this.change(ctx, siteIdParam, null, async ({ tx, site, locales, audit }) => {
      const input = parseBody(AdminSiteLocaleOrderRequestSchema, body);
      const wanted = input.locales;
      const same =
        wanted.length === locales.length &&
        new Set(wanted).size === wanted.length &&
        wanted.every((w) => locales.some((l) => l.locale === w));
      if (!same) throw conflict("order");
      const before = [...locales].sort(
        (a, b) => a.sortOrder - b.sortOrder || a.locale.localeCompare(b.locale, "en"),
      );
      let changed = false;
      for (const [i, locale] of wanted.entries()) {
        const row = locales.find((l) => l.locale === locale)!;
        const sortOrder = Math.min(1000, i * 10);
        if (row.sortOrder === sortOrder) continue;
        await AdminSitesService.cas(tx, site.id, row, { sortOrder });
        changed = true;
      }
      if (!changed) return false;
      await audit("site.locale_order_changed", {
        before: before.map((l) => l.locale),
        after: wanted,
      });
      return true;
    });
  }

  // --- completeness ------------------------------------------------------------------------------

  async completeness(
    ctx: RequestContext,
    siteIdParam: unknown,
    localeParam: unknown,
  ): Promise<AdminSiteLocaleCompletenessResponse> {
    const access = await this.access.begin(ctx);
    await access.require(SITE_READ, PLATFORM, { type: "site", id: null });
    const siteId = UuidSchema.safeParse(siteIdParam);
    const locale = LocaleTagSchema.safeParse(localeParam);
    if (!siteId.success || !locale.success) throw new ApiError("NOT_FOUND");
    const id = siteId.data.toLowerCase();
    const site = access.sites.find((s) => s.id === id);
    if (!site) throw new ApiError("NOT_FOUND");
    const db = access.db({ siteIds: [id], includePlatform: true });
    const locales = (await siteLocalesOf(db, [id])).get(id) ?? [];
    const source = locales.find((l) => l.isDefault);
    if (!source) throw new ApiError("INTERNAL_ERROR");
    if (!locales.some((l) => l.locale === locale.data)) throw new ApiError("NOT_FOUND");
    if (locale.data === source.locale) throw conflict("is_source");
    const result = await completenessOf(db, {
      siteId: id,
      siteKey: site.key as "BV" | "CORPORATE",
      locales,
      sourceLocale: source.locale,
      locale: locale.data,
      keepsOldAddress: keepsOldAddress(access.sites, id),
    });
    return {
      siteId: id,
      locale: locale.data,
      sourceLocale: source.locale,
      ...result,
      notCovered: [],
    };
  }

  // --- shared ----------------------------------------------------------------------------------

  /**
   * The frame of every change: permission (403 / step-up), site and language checks (404), one
   * transaction with the site's languages read inside it, and the site as it is afterwards.
   * `localeParam` null: a change of the site's languages as a whole (add, default, order).
   */
  private async change(
    ctx: RequestContext,
    siteIdParam: unknown,
    localeParam: unknown,
    run: (c: ChangeFrame) => Promise<boolean>,
  ): Promise<AdminSiteChangeResponse> {
    const access = await this.access.begin(ctx);
    const siteId = UuidSchema.safeParse(siteIdParam);
    const locale = localeParam === null ? null : LocaleTagSchema.safeParse(localeParam);
    const resource = { type: "site_locale", id: siteId.success ? siteId.data : null };
    await AdminSitesService.requireManage(access, resource);
    if (!siteId.success || (locale !== null && !locale.success)) throw new ApiError("NOT_FOUND");
    const id = siteId.data.toLowerCase();
    const site = access.sites.find((s) => s.id === id);
    if (!site) throw new ApiError("NOT_FOUND");
    const db = access.db({ siteIds: [id], includePlatform: false });
    const changed = await db.$transaction(async (tx) => {
      const locales = (await siteLocalesOf(tx, [id])).get(id) ?? [];
      const row = locale?.success ? locales.find((l) => l.locale === locale.data) : undefined;
      if (locale !== null && !row) throw new ApiError("NOT_FOUND");
      return run({
        tx,
        site: { id, key: site.key },
        locales,
        row,
        audit: (action, metadata) =>
          access.audit(tx, {
            action,
            resourceType: "site_locale",
            resourceId: id,
            siteId: id,
            permission: SITE_MANAGE,
            metadata,
          }),
      });
    });
    const [after] = await AdminSitesService.sitesOf(db, [id]);
    if (!after) throw new ApiError("NOT_FOUND");
    return { site: after, changed };
  }

  /**
   * Compare-and-set of one language row: the update applies only while the row still has the
   * values read in this transaction; otherwise a concurrent change won (409 `locale:changed`).
   */
  private static async cas(
    tx: Tx,
    siteId: string,
    row: SiteLocale,
    data: Partial<Pick<SiteLocale, "enabled" | "public" | "publicDefault" | "sortOrder">>,
  ): Promise<void> {
    const done = await tx.siteLocale.updateMany({
      where: {
        siteId,
        locale: row.locale,
        enabled: row.enabled,
        public: row.public,
        publicDefault: row.publicDefault,
        sortOrder: row.sortOrder,
      },
      data,
    });
    if (done.count !== 1) throw conflict("changed");
  }

  /** `site:manage` or 403 (audited); held but without a fresh MFA → AUTH_STEP_UP_REQUIRED. */
  private static async requireManage(
    access: StaffAccess,
    resource: { type: string; id: string | null },
  ): Promise<void> {
    if (access.refusal(SITE_MANAGE, PLATFORM) === "mfa_required") {
      await access.denied(SITE_MANAGE, resource, "mfa_required");
      throw new ApiError("AUTH_STEP_UP_REQUIRED");
    }
    await access.require(SITE_MANAGE, PLATFORM, resource);
  }
}
