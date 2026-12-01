/**
 * ADM-1 / DP-316 (roadmap A3): the Sites screen — every site with its domain, default language and
 * languages, read-only. `site:read` is a platform permission (platform administrators); anyone
 * else gets 403 (audited). Changing a site's languages stays in Content (ADR-028), switching
 * modules in the owner console; this endpoint changes nothing.
 */
import { Inject, Injectable } from "@nestjs/common";
import type { AdminSitesResponse } from "@dream/contracts";
import { siteLocalesOf } from "../cms/site-locales.js";
import type { RequestContext } from "../iam/http/request-context.js";
import { StaffAccessService } from "../iam/staff/access.js";

export const SITE_READ = "site:read";

@Injectable()
export class AdminSitesService {
  constructor(@Inject(StaffAccessService) private readonly access: StaffAccessService) {}

  async list(ctx: RequestContext): Promise<AdminSitesResponse> {
    const access = await this.access.begin(ctx);
    await access.require(SITE_READ, { scope: "platform" }, { type: "site", id: null });
    const ids = access.sites.map((s) => s.id);
    const db = access.db({ siteIds: ids, includePlatform: false });
    const [rows, locales] = await Promise.all([
      db.site.findMany({
        where: { id: { in: ids } },
        orderBy: { key: "asc" },
        select: { id: true, key: true, name: true, primaryDomain: true, defaultLocale: true },
      }),
      siteLocalesOf(db, ids),
    ]);
    return { sites: rows.map((s) => ({ ...s, locales: locales.get(s.id) ?? [] })) };
  }
}
