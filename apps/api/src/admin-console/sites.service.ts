/**
 * ADM-1 / DP-316 (roadmap A3): the Sites screen — every site with its domain, default language and
 * languages. `site:read` is a platform permission (platform administrators); anyone else gets 403
 * (audited). Switching modules stays in the owner console.
 *
 * NL-1 (DP-431, ADR-028 D14 "NL-1 as built"): the only change this screen makes — whether visitors
 * see a language (`SiteLocale.public`). `site:manage` (platform, sensitive: a fresh MFA step-up,
 * AUTH_STEP_UP_REQUIRED otherwise), one audit event `site.locale_changed` with the old and new
 * flag in the same transaction. The default language is always public (409 `locale:is_default`);
 * a disabled language cannot be made public (409 `locale:not_enabled`). The database grants the
 * API the `public` column only (migration 20270111090000), and its CHECKs hold the same rules.
 * Enabling a language, the default language and the order stay migration/sync data.
 */
import { Inject, Injectable } from "@nestjs/common";
import {
  AdminSiteLocaleVisibilityRequestSchema,
  LocaleTagSchema,
  UuidSchema,
  type AdminSite,
  type AdminSiteLocaleVisibilityResponse,
  type AdminSitesResponse,
} from "@dream/contracts";
import { siteLocalesOf } from "../cms/site-locales.js";
import { ApiError, parseBody } from "../iam/http/api-error.js";
import type { RequestContext } from "../iam/http/request-context.js";
import { StaffAccessService, type StaffAccess } from "../iam/staff/access.js";
import type { SiteScopedClient } from "../iam/site-scope.js";

export const SITE_READ = "site:read";
export const SITE_MANAGE = "site:manage";
const PLATFORM = { scope: "platform" } as const;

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
    return rows.map((s) => ({ ...s, locales: locales.get(s.id) ?? [] }));
  }

  async setVisibility(
    ctx: RequestContext,
    siteIdParam: unknown,
    localeParam: unknown,
    body: unknown,
  ): Promise<AdminSiteLocaleVisibilityResponse> {
    const access = await this.access.begin(ctx);
    const siteId = UuidSchema.safeParse(siteIdParam);
    const locale = LocaleTagSchema.safeParse(localeParam);
    const resource = { type: "site_locale", id: siteId.success ? siteId.data : null };
    await AdminSitesService.requireManage(access, resource);
    if (!siteId.success || !locale.success) throw new ApiError("NOT_FOUND");
    const input = parseBody(AdminSiteLocaleVisibilityRequestSchema, body);
    const id = siteId.data.toLowerCase();
    if (!access.sites.some((s) => s.id === id)) throw new ApiError("NOT_FOUND");
    const db = access.db({ siteIds: [id], includePlatform: false });
    const changed = await db.$transaction(async (tx) => {
      const row = (await siteLocalesOf(tx, [id])).get(id)?.find((l) => l.locale === locale.data);
      if (!row) throw new ApiError("NOT_FOUND");
      if (row.public === input.public) return false;
      if (row.isDefault) {
        throw new ApiError("CONFLICT_STATE", [{ path: "locale", rule: "is_default" }]);
      }
      if (input.public && !row.enabled) {
        throw new ApiError("CONFLICT_STATE", [{ path: "locale", rule: "not_enabled" }]);
      }
      // Compare-and-set: a concurrent switch to the same value makes this a no-op (count 0).
      const done = await tx.siteLocale.updateMany({
        where: { siteId: id, locale: locale.data, public: row.public },
        data: { public: input.public },
      });
      if (done.count !== 1) {
        throw new ApiError("CONFLICT_STATE", [{ path: "locale", rule: "changed" }]);
      }
      await access.audit(tx, {
        action: "site.locale_changed",
        resourceType: "site_locale",
        resourceId: id,
        siteId: id,
        permission: SITE_MANAGE,
        metadata: { locale: locale.data, publicBefore: row.public, publicAfter: input.public },
      });
      return true;
    });
    const [site] = await AdminSitesService.sitesOf(db, [id]);
    if (!site) throw new ApiError("NOT_FOUND");
    return { site, changed };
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
