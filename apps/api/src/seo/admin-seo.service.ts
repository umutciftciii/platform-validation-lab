/**
 * DP-209: the SEO overview of a site for the admin "SEO" section (contract: @dream/contracts
 * `admin/seo-admin.ts`). Read only: the values are edited in the existing editors (CMS page
 * editor, product SEO tab, the `bv.site-seo` / `corporate.site-seo` fragment), so nothing is
 * stored twice.
 *
 * Authorization (existing permissions, none new): CMS pages with `content:read` of the site,
 * products with `product:read` of the site; a caller with neither is refused (403, audited). The
 * answer names what the caller may change, the API checks it again on every change.
 *
 * UX-SCALE-3 (DP-506): the paged overview (`overviewPaged`) reads every row of the site — pages
 * in chunks, their content dropped once its links are noted — and answers one page after the
 * search, filter and sort, with the filter counts. The legacy answer (`overview`) keeps its
 * 2000-row window; both find the site defaults directly instead of among the listed pages.
 */
import { Inject, Injectable } from "@nestjs/common";
import {
  CMS_SITE_SEO_KEYS,
  PublicSiteSeoSettingsSchema,
  SeoOverviewQuerySchema,
  listWindow,
  readSnapshotAddress,
  contentLinkPaths,
  seoIsSelfCanonical,
  seoNeedsAttention,
  seoOverviewMatches,
  type RedirectedReferenceKind,
  type SeoOverviewCounts,
  type SeoOverviewItem,
  type SeoOverviewResponse,
  type SeoOverviewSort,
} from "@dream/contracts";
import type { RequestContext } from "../iam/http/request-context.js";
import { StaffAccessService } from "../iam/staff/access.js";
import { SEO_SELECT, type SeoColumns } from "../cms/cms-content.js";
import { LISTING_TEXT_SELECT } from "../catalog/snapshot.js";
import { ApiError, parseBody } from "../iam/http/api-error.js";
import { kindOf, siteDefaultLocale } from "./public-seo.service.js";
import { keepsOldAddress, redirectedReferences } from "./redirects.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NO_SITE = "00000000-0000-0000-0000-000000000000";
const MAX_ITEMS = 2000;
const MAX_REFERENCES = 500;
/** Pages read at a time in the paged overview (their content is dropped after each chunk). */
const PAGE_CHUNK = 500;

type ReferenceCandidate = {
  itemId: string;
  source: "cms" | "product";
  name: string;
  kind: RedirectedReferenceKind;
  field: string | null;
  path: string;
};

@Injectable()
export class AdminSeoService {
  constructor(@Inject(StaffAccessService) private readonly access: StaffAccessService) {}

  async overview(
    ctx: RequestContext,
    rawSiteId: string,
    part: "all" | "settings" = "all",
  ): Promise<SeoOverviewResponse> {
    const r = await this.collect(ctx, rawSiteId, part, false);
    return {
      site: r.site,
      permissions: r.permissions,
      settings: r.settings,
      liveSettings: r.liveSettings,
      items: r.items.slice(0, MAX_ITEMS),
      redirectedReferences: r.references.slice(0, MAX_REFERENCES),
    };
  }

  /**
   * UX-SCALE-3 (DP-506): one page of the overview. Every row of the site is considered; the
   * search (name, address or SEO title, case and accents ignored), the filter and the sort run
   * here, and `counts` gives each filter's rows after the search. The redirected references
   * cover the whole site, as before.
   */
  async overviewPaged(
    ctx: RequestContext,
    rawSiteId: string,
    rawQuery: Record<string, unknown>,
  ): Promise<SeoOverviewResponse> {
    const query = parseBody(SeoOverviewQuerySchema, rawQuery);
    const r = await this.collect(ctx, rawSiteId, query.part, true);
    const needle = fold(query.q ?? "");
    const searched = needle
      ? r.items.filter((i) => [i.name, i.path, i.title ?? ""].some((v) => fold(v).includes(needle)))
      : r.items;
    const counts: SeoOverviewCounts = {
      all: searched.length,
      attention: 0,
      noindex: 0,
      pending: 0,
      products: 0,
      pages: 0,
      inSitemap: 0,
    };
    for (const i of searched) {
      if (seoNeedsAttention(i)) counts.attention += 1;
      if (i.noindex) counts.noindex += 1;
      if (i.pendingChanges || !i.live) counts.pending += 1;
      if (i.source === "product") counts.products += 1;
      else counts.pages += 1;
      if (i.inSitemap) counts.inSitemap += 1;
    }
    const shown = searched.filter((i) => seoOverviewMatches(i, query.filter));
    shown.sort(compareBy(query.sort));
    const win = listWindow(shown.length, query.page, query.pageSize);
    return {
      site: r.site,
      permissions: r.permissions,
      settings: r.settings,
      liveSettings: r.liveSettings,
      items: shown.slice(win.skip, win.skip + query.pageSize),
      redirectedReferences: r.references.slice(0, MAX_REFERENCES),
      pagination: win.pagination,
      counts,
    };
  }

  private async collect(
    ctx: RequestContext,
    rawSiteId: string,
    part: "all" | "settings",
    every: boolean,
  ) {
    const a = await this.access.begin(ctx);
    const siteId = UUID.test(rawSiteId) ? rawSiteId.toLowerCase() : NO_SITE;
    const has = (permission: string) => a.sitesWith(permission).includes(siteId);
    const permissions = {
      readPages: has("content:read"),
      editPages: has("content:edit"),
      publishPages: has("content:publish"),
      readProducts: has("product:read"),
      editProducts: has("product:edit"),
    };
    if (!permissions.readPages && !permissions.readProducts) {
      // Refused and audited like any other read without the right.
      await a.require(
        "content:read",
        { scope: "site", siteId },
        { type: "seo_overview", id: null },
      );
    }
    const site = a.sites.find((s) => s.id === siteId);
    if (!site) throw new ApiError("NOT_FOUND");
    const db = a.db({ siteIds: [siteId], includePlatform: false });
    // ML-2: the overview shows the site's default language (per-language SEO: ML-5).
    const locale = await siteDefaultLocale({ db, siteId });
    const items: SeoOverviewItem[] = [];
    let settings: SeoOverviewResponse["settings"] = null;
    let liveSettings: SeoOverviewResponse["liveSettings"] = null;
    // DP-215: drafts whose canonical or links point at an active redirect of the site.
    const candidates: ReferenceCandidate[] = [];

    // The site defaults: the site's `*.site-seo` fragment in the default language. The draft is
    // shown to a reader of the pages; the published values are public (the site serves them), so a
    // product editor sees them in the previews without reading the CMS drafts.
    const fragment = await db.cmsPage.findFirst({
      where: {
        siteId,
        locale,
        kind: "FRAGMENT",
        templateKey: { in: Object.values(CMS_SITE_SEO_KEYS) },
      },
      select: { id: true, version: true, content: true },
      orderBy: { id: "asc" },
    });
    if (fragment) {
      const pub = await db.cmsPagePublication.findUnique({
        where: { pageId: fragment.id },
        select: { status: true, revisionId: true },
      });
      const rev =
        pub?.status === "PUBLISHED"
          ? await db.cmsPageRevision.findUnique({
              where: { id: pub.revisionId },
              select: { pageVersion: true, content: true },
            })
          : null;
      const parsed = PublicSiteSeoSettingsSchema.safeParse(rev?.content);
      liveSettings = parsed.success ? parsed.data : null;
      if (permissions.readPages) {
        const live = rev !== null;
        settings = {
          pageId: fragment.id,
          version: fragment.version,
          published: live,
          pendingChanges: live && rev.pageVersion !== fragment.version,
          draft:
            fragment.content &&
            typeof fragment.content === "object" &&
            !Array.isArray(fragment.content)
              ? (fragment.content as Record<string, unknown>)
              : {},
        };
      }
    }

    if (permissions.readPages && part === "all") {
      const pubs = await db.cmsPagePublication.findMany({
        where: { siteId },
        select: { pageId: true, status: true, revisionId: true },
      });
      const revisions = new Map<
        string,
        { pageVersion: number; path: string | null; noindex: boolean; canonicalPath: string | null }
      >();
      for (let i = 0; i < pubs.length; i += 1000) {
        const rows = await db.cmsPageRevision.findMany({
          where: { id: { in: pubs.slice(i, i + 1000).map((p) => p.revisionId) } },
          select: { id: true, pageVersion: true, path: true, noindex: true, canonicalPath: true },
        });
        for (const r of rows) revisions.set(r.id, r);
      }
      const pubOf = new Map(pubs.map((p) => [p.pageId, p]));
      const select = {
        id: true,
        kind: true,
        templateKey: true,
        path: true,
        title: true,
        version: true,
        content: true,
        ...SEO_SELECT,
      } as const;
      const where = { siteId, locale, kind: { not: "FRAGMENT" as const }, path: { not: null } };
      const add = (
        page: SeoColumns & {
          id: string;
          kind: string;
          templateKey: string;
          path: string | null;
          title: string;
          version: number;
          content: unknown;
        },
      ) => {
        if (!page.path) return;
        const pub = pubOf.get(page.id) ?? null;
        const rev = pub ? (revisions.get(pub.revisionId) ?? null) : null;
        const live = pub?.status === "PUBLISHED" && rev !== null;
        const pendingChanges = live && rev.pageVersion !== page.version;
        if (page.canonicalPath) {
          candidates.push({
            itemId: page.id,
            source: "cms",
            name: page.title,
            kind: "canonical",
            field: null,
            path: page.canonicalPath,
          });
        }
        for (const link of contentLinkPaths(page.content)) {
          candidates.push({
            itemId: page.id,
            source: "cms",
            name: page.title,
            kind: "link",
            ...link,
          });
        }
        items.push({
          id: page.id,
          source: "cms",
          kind: kindOf(page.path, page),
          name: page.title,
          path: page.path,
          title: page.seoTitle,
          description: page.seoDescription,
          ogTitle: page.ogTitle,
          ogDescription: page.ogDescription,
          hasOgImage: page.ogImage !== null,
          canonicalPath: page.canonicalPath,
          noindex: page.noindex,
          live,
          pendingChanges,
          inSitemap:
            live &&
            rev.path !== null &&
            !rev.noindex &&
            seoIsSelfCanonical(rev.path, rev.canonicalPath),
        });
      };
      if (!every) {
        const pages = await db.cmsPage.findMany({
          where,
          select,
          orderBy: [{ path: "asc" }, { title: "asc" }],
          take: MAX_ITEMS,
        });
        for (const page of pages) add(page);
      } else {
        // Every page, a chunk at a time: the content of a chunk is dropped once its links are noted.
        let cursor: string | null = null;
        for (;;) {
          const chunk: Parameters<typeof add>[0][] = await db.cmsPage.findMany({
            where,
            select,
            orderBy: { id: "asc" },
            take: PAGE_CHUNK,
            ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
          });
          for (const page of chunk) add(page);
          if (chunk.length < PAGE_CHUNK) break;
          cursor = chunk[chunk.length - 1]!.id;
        }
      }
    }

    if (permissions.readProducts && part === "all") {
      const listings = await db.productSiteListing.findMany({
        where: { siteId },
        select: {
          id: true,
          productId: true,
          visibility: true,
          version: true,
          // ML-8a (DP-214): texts and SEO texts of the default language; canonical, noindex and
          // OG image are language-neutral and stay on the listing.
          texts: { where: { locale }, select: LISTING_TEXT_SELECT },
          seoCanonicalPath: true,
          seoNoindex: true,
          seoOgImageId: true,
        },
        ...(every ? { orderBy: { id: "asc" as const } } : { take: MAX_ITEMS }),
      });
      const ids = listings.map((l) => l.productId);
      const products = new Map<
        string,
        { id: string; slug: string; name: string; status: string }
      >();
      const pubOf = new Map<
        string,
        { productId: string; status: string; listingVersion: number; snapshot: unknown }
      >();
      for (let i = 0; i < ids.length; i += 1000) {
        const slice = ids.slice(i, i + 1000);
        const [rows, pubs] = await Promise.all([
          db.product.findMany({
            where: { id: { in: slice } },
            select: { id: true, slug: true, name: true, status: true },
          }),
          db.productPublication.findMany({
            where: { siteId, productId: { in: slice } },
            select: { productId: true, status: true, listingVersion: true, snapshot: true },
          }),
        ]);
        for (const p of rows) products.set(p.id, p);
        for (const p of pubs) pubOf.set(p.productId, p);
      }
      for (const l of listings) {
        const p = products.get(l.productId);
        if (!p || p.status === "ARCHIVED") continue;
        const pub = pubOf.get(p.id) ?? null;
        const live = pub?.status === "PUBLISHED" && l.visibility === "VISIBLE";
        const published = pub ? readSnapshotAddress(pub.snapshot) : null;
        const path = `/products/${published?.slug ?? p.slug}`;
        const text = l.texts[0];
        if (l.seoCanonicalPath) {
          candidates.push({
            itemId: p.id,
            source: "product",
            name: text?.title ?? p.name,
            kind: "canonical",
            field: null,
            path: l.seoCanonicalPath,
          });
        }
        items.push({
          id: p.id,
          source: "product",
          kind: "product",
          name: l.texts[0]?.title ?? p.name,
          path: `/products/${p.slug}`,
          title: text?.seoTitle ?? null,
          description: text?.seoDescription ?? null,
          ogTitle: text?.seoOgTitle ?? null,
          ogDescription: text?.seoOgDescription ?? null,
          hasOgImage: l.seoOgImageId !== null,
          canonicalPath: l.seoCanonicalPath,
          noindex: l.seoNoindex,
          live,
          pendingChanges: live && pub.listingVersion !== l.version,
          inSitemap:
            live &&
            !(published?.noindex ?? false) &&
            seoIsSelfCanonical(path, published?.canonicalPath ?? null),
        });
      }
    }

    // Redirects exist only on the sites that keep old addresses (DP-210); the editors warn alike.
    const references =
      part === "all" && keepsOldAddress(a.sites, siteId)
        ? await redirectedReferences(db, siteId, candidates)
        : [];

    return {
      site: { id: site.id, key: site.key, name: site.name },
      permissions,
      settings,
      liveSettings,
      items,
      references,
    };
  }
}

/** Lower case without accents, for the search. */
function fold(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase();
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** A total, stable order: every sort ends with the source and the row id. */
function compareBy(sort: SeoOverviewSort) {
  return (x: SeoOverviewItem, y: SeoOverviewItem): number => {
    const bySource = cmp(x.source, y.source); // "cms" before "product"
    const tail = bySource || cmp(x.id, y.id);
    if (sort === "name") return cmp(fold(x.name), fold(y.name)) || cmp(x.path, y.path) || tail;
    if (sort === "path") return cmp(x.path, y.path) || tail;
    return bySource || cmp(x.path, y.path) || cmp(x.name, y.name) || cmp(x.id, y.id);
  };
}
