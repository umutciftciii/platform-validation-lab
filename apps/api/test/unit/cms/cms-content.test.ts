// CMS S2 (DP-134, ADR-020 D7): the import seeds of the BV site and the signed preview tokens.
import { describe, expect, it } from "vitest";
import {
  CMS_ARTICLE_SECTION_TYPES,
  CMS_DESIGN_TEMPLATES,
  CMS_RESERVED_SLUGS,
  CmsArticleContentSchema,
  type CmsArticleContent,
  cmsArticleContentSchema,
  CmsArticleSlugSchema,
  cmsArticlePath,
  cmsIsArticle,
  cmsSlugOfPath,
  CMS_SITE_REGISTRY,
  CmsSlugSchema,
  CmsTemplateContentSchema,
  cmsAsset,
  cmsPathForSlug,
  cmsFieldsSchema,
  type BvHomeContent,
} from "@dream/contracts";
import {
  PREVIEW_TTL_MS,
  assertSiteImage,
  contentIsValid,
  issuePreviewToken,
  validateContent,
  verifyPreviewToken,
} from "../../../src/cms/cms-content.js";
import { BV_FOOTER_SEED, BV_HOME_SEED, BV_NAV_SEED, CMS_SEEDS } from "../../../src/cms/seed/bv.js";
import { CMS_ARTICLE_SEEDS, CMS_PAGE_SEEDS } from "../../../src/cms/seed/bv-pages.js";
import {
  CORPORATE_FOOTER_SEED,
  CORPORATE_HOME_SEED,
  CORPORATE_NAV_SEED,
  CORPORATE_PRODUCTS_SEED,
  CORPORATE_SEEDS,
  CORPORATE_SITE_SEO_SEED,
} from "../../../src/cms/seed/corporate.js";

/** COM-1: the import sources of both sites (the API merges them the same way). */
const ALL_SEEDS = { ...CMS_SEEDS, ...CORPORATE_SEEDS };

describe("BV import seeds", () => {
  it("has exactly one seed per designed template, and each validates unchanged", () => {
    expect(Object.keys(ALL_SEEDS).sort()).toEqual(CMS_DESIGN_TEMPLATES.map((t) => t.key).sort());
    for (const t of CMS_DESIGN_TEMPLATES) {
      const seed = ALL_SEEDS[t.key]!.content;
      const parsed = (t.schema ?? cmsFieldsSchema(t.fields)).safeParse(seed);
      expect(parsed.success, `${t.key}: ${JSON.stringify(parsed.error?.issues.slice(0, 3))}`).toBe(
        true,
      );
      // Validation keeps the content as it was (no trimming or defaults change a word); DP-219:
      // the menus only gain their defaults (visible, same tab, no submenu, no social links).
      if (t.schema) expect(parsed.data).toMatchObject(seed as object);
      else expect(parsed.data).toEqual(seed);
    }
  });

  it("COM-1: the corporate fragments carry only what the live site shows", () => {
    // Every corporate seed is a corporate fragment of the registry (imported into that site only).
    for (const key of Object.keys(CORPORATE_SEEDS)) {
      expect(CMS_DESIGN_TEMPLATES.find((t) => t.key === key)?.site, key).toBe("CORPORATE");
    }
    // COM-5: every link names a page of the corporate import set by its address (the import turns
    // it into a page reference); the parents of submenus have no target of their own.
    const targets = [
      ...CORPORATE_NAV_SEED.items.flatMap((i) => [i, ...(i.children ?? [])]),
      CORPORATE_NAV_SEED.contact,
      ...CORPORATE_FOOTER_SEED.columns.flatMap((c) => c.links),
    ].map((l) => l.target);
    const corporatePaths = new Set(
      CMS_SITE_REGISTRY.filter((e) => e.site === "CORPORATE" && e.path).map((e) => e.path),
    );
    for (const t of targets) {
      if (t.type === "path") expect(corporatePaths.has(t.path), t.path).toBe(true);
      else expect(t.type).toBe("none");
    }
    expect(targets.filter((t) => t.type === "none")).toHaveLength(2);
    expect(CORPORATE_FOOTER_SEED.contact.email.href).toBe("mailto:info@dreampetroleum.com");
    expect(CORPORATE_FOOTER_SEED.contact.phone.href).toBe("tel:+902122181357");
    // No claim of the live site that needs the owner's confirmation (DP-003) is in a fragment.
    expect(JSON.stringify(CORPORATE_SEEDS)).not.toMatch(/Feitian|only official|tek resmi/i);
    // No default image: the corporate site has no media of its own yet.
    expect(CORPORATE_SITE_SEO_SEED.defaultOgImage).toBeNull();
  });

  it("COM-3: the corporate news heading is a valid corporate design seed without claims", () => {
    const key = "corporate.news-index";
    expect(CMS_DESIGN_TEMPLATES.find((x) => x.key === key)).toMatchObject({
      site: "CORPORATE",
      kind: "DESIGN",
      path: "/news",
    });
    expect(validateContent("DESIGN", key, ALL_SEEDS[key]!.content, "CORPORATE")).toEqual(
      ALL_SEEDS[key]!.content,
    );
    expect(ALL_SEEDS[key]!.content).toMatchObject({ eyebrow: "Blogs", title: "News & Insights" });
    expect(JSON.stringify(ALL_SEEDS[key])).not.toMatch(/\d|Feitian|official|leading|guarantee/i);
  });

  it("COM-2b: the corporate home and portfolio carry no unconfirmed claim", () => {
    for (const key of ["corporate.home", "corporate.products"]) {
      const t = CMS_DESIGN_TEMPLATES.find((x) => x.key === key)!;
      expect(t).toMatchObject({ site: "CORPORATE", kind: "DESIGN" });
      // With the corporate site's own rules (COM-7: pictures only from its own registered files).
      expect(validateContent("DESIGN", key, ALL_SEEDS[key]!.content, "CORPORATE")).toEqual(
        ALL_SEEDS[key]!.content,
      );
    }
    // The texts (COM-7: a picture's file name is not a statement).
    const text = JSON.stringify([CORPORATE_HOME_SEED, CORPORATE_PRODUCTS_SEED]).replace(
      /"\/media\/[^"]+"/g,
      '""',
    );
    // Owner decisions 2026-11-27 (DP-003): no distributorship claim, counter, percentage,
    // testimonial or FAQ commitment; no certification, purity or guarantee statement (DP-002).
    for (const claim of [
      /Feitian|official distributor|only official/i,
      /\d+\s*(\+|%|K\+)/,
      /Daniel Foster|Ahmed Al Mansouri|Michael Chen|Business Partner|Procurement Director/,
      /minimum order|MOQ|Letter of Credit|\bLC\b|SGS|Incoterms|\bFOB\b|\bCIF\b|\bDAP\b/,
      /ASTM|\bISO\b|certified|purity|food grade|guarantee|world-class|terminal/i,
    ]) {
      expect(text, String(claim)).not.toMatch(claim);
    }
    // The typical values table stays hidden: no row until its source is approved.
    expect(CORPORATE_PRODUCTS_SEED.typicalValues.rows).toEqual([]);
    // Links lead only to pages of the corporate import set (COM-7: the service pages and the news
    // list exist since COM-5) and to sections of the portfolio that exist.
    const anchors = new Set(CORPORATE_PRODUCTS_SEED.groups.map((g) => g.anchor));
    const hrefs = [...text.matchAll(/"href":"([^"]+)"/g)].map((m) => m[1]!);
    expect(hrefs.length).toBeGreaterThan(0);
    for (const href of hrefs) {
      const [path, anchor] = href.split("#");
      expect(
        CMS_SITE_REGISTRY.some((e) => e.site === "CORPORATE" && e.path === path),
        href,
      ).toBe(true);
      if (anchor) expect(anchors.has(anchor), href).toBe(true);
    }
    expect(CORPORATE_PRODUCTS_SEED.coa.button.href).toBe("/contact");
  });

  it("keeps the claims and disclosures the source documents require", () => {
    const home: BvHomeContent = BV_HOME_SEED;
    expect(home.applications.status).toBe("Pending Technical Validation");
    expect(
      home.applications.scenes.every((s) => s.disclosure.startsWith("AI-generated concept image")),
    ).toBe(true);
    expect(home.hero.applications.at(-1)?.description).toContain("must be confirmed by testing");
    expect(home.productGroups.groups.find((g) => g.anchor === "group-3-plus")?.note).toContain(
      "not a separate API group",
    );
    expect(home.services.disclosure).toContain("do not show Dream Petroleum facilities");
    expect(home.ctl.stages.every((s) => s.disclosure.length > 0)).toBe(true);
  });

  it("uses only registered assets of the right kind", () => {
    const images = [
      ...BV_HOME_SEED.hero.applications.map((a) => a.image),
      ...BV_HOME_SEED.productGroups.groups.map((g) => g.poster),
      ...BV_HOME_SEED.services.items.flatMap((s) => [s.desktopImage, s.mobileImage]),
      ...BV_HOME_SEED.ctl.stages.map((s) => s.image),
      ...BV_HOME_SEED.applications.scenes.flatMap((s) => [s.image, s.imageSmall]),
    ];
    for (const src of images) expect(cmsAsset(src)?.kind, src).toBe("image");
    for (const g of BV_HOME_SEED.productGroups.groups)
      expect(cmsAsset(g.animation)?.kind).toBe("animation");
  });

  it("keeps the official contact details and pending pages as plain text", () => {
    expect(BV_FOOTER_SEED.contact.phone.href).toBe("tel:+31202101350");
    expect(BV_FOOTER_SEED.contact.email.href).toBe("mailto:info@dreampetroleumbv.com");
    const path = (l: { target: unknown } | undefined) =>
      (l?.target as { path?: string } | undefined)?.path ?? null;
    // DP-153: "Blogs" leads to the news list.
    expect(BV_NAV_SEED.items.filter((i) => i.target.type === "none")).toEqual([]);
    expect(path(BV_NAV_SEED.items.find((i) => i.label === "Blogs"))).toBe("/news");
    // DP-155: "Products" leads to the catalogue, with and without JavaScript.
    expect(path(BV_NAV_SEED.items.find((i) => i.label === "Products"))).toBe("/products");
    expect(path(BV_NAV_SEED.noScriptLinks.find((i) => i.label === "Products"))).toBe("/products");
    expect(
      BV_NAV_SEED.noScriptLinks.every((l) => path(l)?.startsWith("/") || path(l) === "#top"),
    ).toBe(true);
  });

  it("DP-513: the optional home sections are valid, optional and carry no counter or claim", () => {
    const { portfolio, markets, partnership, insights, closing, ...before } = BV_HOME_SEED;
    // A stored revision from before these sections (EN and the NL drafts) stays valid; every
    // group is null then and its section hidden.
    expect(contentIsValid("DESIGN", "bv.home", before, "BV")).toBe(true);
    expect(
      contentIsValid(
        "DESIGN",
        "bv.home",
        {
          ...before,
          portfolio: {
            eyebrow: null,
            title: null,
            intro: null,
            items: [],
            cardLink: null,
            all: null,
          },
        },
        "BV",
      ),
    ).toBe(true);
    const text = JSON.stringify({ portfolio, markets, partnership, insights, closing });
    for (const claim of [
      /\d/, // no counter, volume, share, year or quality figure at all
      /leadership|years of|partners worldwide|countries served|trusted by/i,
      /certified|guarantee|world-class|\bleading\b|largest|\bISO\b|ASTM|Rotterdam|Amsterdam/i,
    ]) {
      expect(text, String(claim)).not.toMatch(claim);
    }
    // Links go to pages of the BV registry or to the catalogue.
    const hrefs = [...text.matchAll(/"href":"([^"]+)"/g)].map((m) => m[1]!);
    expect(hrefs.sort()).toEqual(["/contact", "/news", "/products", "/strategic-partnership"]);
    for (const href of hrefs.filter((h) => h !== "/products")) {
      expect(
        CMS_SITE_REGISTRY.some((e) => e.site === "BV" && e.path === href),
        href,
      ).toBe(true);
    }
    // The portfolio names catalogue category slugs only; names and counts come from the API.
    expect(portfolio?.items.map((i) => i.category)).toEqual([
      "base-oil",
      "solvent-oil",
      "white-oil",
      "vaseline",
    ]);
  });

  it("DP-514: a market region may carry library images; its alt text then is required", () => {
    const markets = BV_HOME_SEED.markets!;
    const src = "/cms-media/bv/0b6f1c1e-5a6d-4d43-9c55-1f9a3f5d2a10/1536x1024.webp";
    const small = "/cms-media/bv/1c7a2d2f-6b7e-4e54-8d66-2a0b4a6e3b21/819x1024.webp";
    const home = (regions: unknown[], imageNote: string | null = markets.imageNote ?? null) => ({
      ...BV_HOME_SEED,
      markets: { ...markets, regions, imageNote },
    });
    // A revision saved before the images (regions of name and countries only) stays valid.
    const plain = markets.regions.map(({ name, countries }) => ({ name, countries }));
    expect(contentIsValid("DESIGN", "bv.home", home(plain, null), "BV")).toBe(true);
    const [first, ...rest] = plain;
    const withImage = { ...first, image: src, imageSmall: small, imageAlt: "Illustrative map." };
    expect(contentIsValid("DESIGN", "bv.home", home([withImage, ...rest]), "BV")).toBe(true);
    // An image without its alt text, or a file of the other site, is refused.
    expect(
      contentIsValid("DESIGN", "bv.home", home([{ ...withImage, imageAlt: null }, ...rest]), "BV"),
    ).toBe(false);
    expect(
      contentIsValid(
        "DESIGN",
        "bv.home",
        home([{ ...withImage, image: src.replace("/bv/", "/corporate/") }, ...rest]),
        "BV",
      ),
    ).toBe(false);
    // The note goes with the images: they are illustrative, not the company's operations.
    expect(markets.imageNote).toMatch(/illustrative/i);
    expect(markets.imageNote).toMatch(/do not depict company operations or partnerships/);
  });

  it("DP-515: a partnership point may carry a stage name; content saved before it stays valid", () => {
    const partnership = BV_HOME_SEED.partnership!;
    const home = (points: unknown[]) => ({
      ...BV_HOME_SEED,
      partnership: { ...partnership, points },
    });
    // The seed names the four stages of the connected story, in order.
    expect(partnership.points.map((p) => p.title)).toEqual([
      "Structured Solutions",
      "Risk Management",
      "Reliable Execution",
      "Long-Term Partnerships",
    ]);
    expect(contentIsValid("DESIGN", "bv.home", BV_HOME_SEED, "BV")).toBe(true);
    // A revision saved before the stage names (text only, or a null name) stays valid.
    const plain = partnership.points.map(({ text }) => ({ text }));
    expect(contentIsValid("DESIGN", "bv.home", home(plain), "BV")).toBe(true);
    expect(
      contentIsValid("DESIGN", "bv.home", home(plain.map((p) => ({ ...p, title: null }))), "BV"),
    ).toBe(true);
    // A stage name is a short label.
    const long = [{ title: "x".repeat(61), text: "Structured solutions." }];
    expect(contentIsValid("DESIGN", "bv.home", home(long), "BV")).toBe(false);
    // The closing call is no longer shown on the home page, but a stored one stays valid.
    expect(BV_HOME_SEED.closing?.title).toBeTruthy();
  });

  it("reports invalid content with content.* paths", () => {
    let error: unknown;
    try {
      validateContent("DESIGN", "bv.home", {
        ...BV_HOME_SEED,
        hero: { ...BV_HOME_SEED.hero, brand: "" },
      });
    } catch (e) {
      error = e;
    }
    expect(JSON.stringify(error)).toContain("content.hero.brand");
  });
});

describe("BV content page seeds (DP-135)", () => {
  const seeds = Object.entries(CMS_PAGE_SEEDS);

  it("has one seed per importable content page of the registry, at the registry path", () => {
    // News articles (DP-206) have their own seeds below.
    const importable = CMS_SITE_REGISTRY.filter(
      (e) => e.kind === "TEMPLATE" && e.importable && !e.path?.startsWith("/news/"),
    );
    expect(seeds.map(([k]) => k).sort()).toEqual(importable.map((e) => e.key).sort());
    for (const [key, seed] of seeds) {
      expect(CmsSlugSchema.parse(seed.slug), key).toBe(seed.slug);
      expect(cmsPathForSlug(seed.slug)).toBe(importable.find((e) => e.key === key)?.path);
    }
  });

  it("validates unchanged as template content, with registered images only", () => {
    for (const [key, seed] of seeds) {
      const parsed = CmsTemplateContentSchema.safeParse(seed.content);
      expect(parsed.success, `${key}: ${JSON.stringify(parsed.error?.issues.slice(0, 3))}`).toBe(
        true,
      );
      expect(parsed.data).toEqual(seed.content);
      for (const s of seed.content.sections) {
        if (s.type === "split") expect(cmsAsset(s["image"] as string)?.kind, key).toBe("image");
      }
    }
  });

  it("keeps the CGI disclosure, drops the leftover brand and the unsourced growth figure", () => {
    const text = JSON.stringify(CMS_PAGE_SEEDS);
    expect(text).not.toContain("Dream Chemicals");
    expect(text).not.toContain("+12%");
    expect(text).not.toContain("contact-us.html");
    // Contact buttons go to the contact page here (DP-150), not to the live site.
    expect(text).not.toContain("dreampetroleumbv.com/en/contact");
    expect(JSON.stringify([BV_HOME_SEED, BV_NAV_SEED, BV_FOOTER_SEED])).not.toContain(
      "dreampetroleumbv.com/en/contact",
    );
    for (const [key, seed] of seeds) {
      for (const s of seed.content.sections.filter((x) => x.type === "split")) {
        // CGI renders on the service pages; the live site's own team image (DP-206).
        expect(s["imageNote"], key).toMatch(/^Illustrative (CGI )?image\./);
      }
    }
  });
});

describe("corporate contact page (COM-4)", () => {
  it("imports the contact page with a contact section, valid on the corporate site, no claim", () => {
    const seed = CMS_PAGE_SEEDS["corporate.contact"]!;
    expect(seed.slug).toBe("contact");
    // COM-5: the live contact page's heading and introduction above the contact section.
    expect(seed.content.sections.map((s) => s.type)).toEqual(["hero", "contact"]);
    expect(contentIsValid("TEMPLATE", "standard", seed.content, "CORPORATE")).toBe(true);
    expect(CMS_SITE_REGISTRY.find((e) => e.key === "corporate.contact")).toMatchObject({
      site: "CORPORATE",
      kind: "TEMPLATE",
      path: "/contact",
      importable: true,
    });
    expect(JSON.stringify(seed)).not.toMatch(/\d+\s*(\+|%)|Feitian|official|guarantee|B\.V\./i);
  });
});

describe("BV company pages and blog post of the live site (DP-206)", () => {
  it("imports the three company pages from the live site", () => {
    for (const key of ["bv.strategic-partnership", "bv.sustainability", "bv.our-team"]) {
      const sections = CMS_PAGE_SEEDS[key]!.content.sections;
      expect(sections[0]?.type, key).toBe("hero");
      expect(sections.at(-1)?.type, key).toBe("cta");
    }
    // The live counters show 0: left out, never shown as figures.
    expect(JSON.stringify(CMS_PAGE_SEEDS["bv.our-team"])).not.toMatch(/Trading Team Experts/);
  });

  it("has one article seed per news entry of the registry, valid as article content", () => {
    const entries = CMS_SITE_REGISTRY.filter((e) => e.path?.startsWith("/news/"));
    expect(Object.keys(CMS_ARTICLE_SEEDS).sort()).toEqual(entries.map((e) => e.key).sort());
    for (const [key, seed] of Object.entries(CMS_ARTICLE_SEEDS)) {
      expect(CmsArticleSlugSchema.parse(seed.slug), key).toBe(seed.slug);
      expect(cmsArticlePath(seed.slug)).toBe(entries.find((e) => e.key === key)?.path);
      const site = key.startsWith("corporate.") ? "CORPORATE" : "BV";
      const parsed = cmsArticleContentSchema(site).safeParse(seed.content);
      expect(parsed.success, `${key}: ${JSON.stringify(parsed.error?.issues.slice(0, 3))}`).toBe(
        true,
      );
      // COM-5 (DP-327): an article without an original date stores null.
      expect(parsed.data).toEqual({ originalDate: null, ...seed.content });
      // BV's live post has its cover; the corporate posts have none until their rights are
      // confirmed (DP-326).
      if (site === "BV") expect(cmsAsset(seed.content.coverImage!)?.kind, key).toBe("image");
      else expect(seed.content.coverImage, key).toBeNull();
      // Publishable: a summary and at least one body section (DP-020).
      expect(seed.content.excerpt.length).toBeGreaterThan(0);
      expect(seed.content.sections.length).toBeGreaterThan(0);
    }
  });

  it("points the footer's company links at the pages here, not at the live site", () => {
    const footer = JSON.stringify(BV_FOOTER_SEED);
    expect(footer).not.toContain("dreampetroleumbv.com/en/");
    for (const href of ["/strategic-partnership", "/sustainability", "/our-team", "/news"]) {
      expect(footer).toContain(`"path":"${href}"`);
    }
  });
});

describe("preview tokens", () => {
  const key = Buffer.alloc(32, 7);
  const page = "0190f2a1-0000-7000-8000-000000000000";
  const now = new Date("2026-11-13T12:00:00Z");

  it("verifies for its page and site within 15 minutes", () => {
    const { token, expiresAt } = issuePreviewToken(key, page, "BV", now);
    expect(expiresAt.getTime() - now.getTime()).toBe(PREVIEW_TTL_MS);
    expect(verifyPreviewToken(key, token, "BV", now)).toBe(page);
    expect(verifyPreviewToken(key, token, "BV", new Date(now.getTime() + PREVIEW_TTL_MS - 1))).toBe(
      page,
    );
  });

  it("refuses another site, expiry, another key and any change", () => {
    const { token } = issuePreviewToken(key, page, "BV", now);
    expect(verifyPreviewToken(key, token, "CORPORATE", now)).toBeNull();
    expect(
      verifyPreviewToken(key, token, "BV", new Date(now.getTime() + PREVIEW_TTL_MS)),
    ).toBeNull();
    expect(verifyPreviewToken(Buffer.alloc(32, 8), token, "BV", now)).toBeNull();
    const other = token.replace(page, "0190f2a1-0000-7000-8000-000000000001");
    expect(verifyPreviewToken(key, other, "BV", now)).toBeNull();
    const longer = token.replace(/\.(\d+)\./, (_m, exp: string) => `.${Number(exp) + 86_400_000}.`);
    expect(verifyPreviewToken(key, longer, "BV", now)).toBeNull();
    expect(verifyPreviewToken(key, "v1.x", "BV", now)).toBeNull();
  });
});

describe("news articles (DP-020)", () => {
  const text = { id: "sec-text-0001", type: "text", title: null, body: "Body." };
  const valid = {
    excerpt: "Summary.",
    coverImage: "/media/services-showcase/logistics-desktop.webp",
    coverAlt: "Tank terminal",
    sections: [text],
  };

  it("accepts an article with or without a cover; blank optional fields become null", () => {
    expect(CmsArticleContentSchema.parse(valid)).toEqual({ ...valid, originalDate: null });
    expect(
      CmsArticleContentSchema.parse({ ...valid, coverImage: "", coverAlt: " ", sections: [] }),
    ).toEqual({
      excerpt: "Summary.",
      coverImage: null,
      coverAlt: null,
      originalDate: null,
      sections: [],
    });
  });

  it("COM-5 (DP-327): keeps a real original date and refuses anything else", () => {
    expect(CmsArticleContentSchema.parse({ ...valid, originalDate: "2026-04-16" })).toMatchObject({
      originalDate: "2026-04-16",
    });
    const blank = CmsArticleContentSchema.parse({
      ...valid,
      originalDate: "",
    }) as CmsArticleContent;
    expect(blank.originalDate).toBeNull();
    for (const bad of ["2026-02-30", "16.04.2026", "2026-4-16", "1989-12-31", "x"]) {
      expect(CmsArticleContentSchema.safeParse({ ...valid, originalDate: bad }).success, bad).toBe(
        false,
      );
    }
  });

  it("requires a summary, alt text with a cover, registered images and body section types", () => {
    expect(CmsArticleContentSchema.safeParse({ ...valid, excerpt: " " }).success).toBe(false);
    expect(CmsArticleContentSchema.safeParse({ ...valid, coverAlt: null }).success).toBe(false);
    expect(
      CmsArticleContentSchema.safeParse({ ...valid, coverImage: "/media/unknown.webp" }).success,
    ).toBe(false);
    for (const type of ["hero", "contact"]) {
      expect(CMS_ARTICLE_SECTION_TYPES).not.toContain(type);
      expect(
        CmsArticleContentSchema.safeParse({ ...valid, sections: [{ id: "sec-x-00001", type }] })
          .success,
      ).toBe(false);
    }
    expect(CmsArticleContentSchema.safeParse({ ...valid, category: "x" }).success).toBe(false);
  });

  it("puts articles under /news/ and keeps news away from template page slugs", () => {
    expect(cmsArticlePath(CmsArticleSlugSchema.parse(" Market-Update "))).toBe(
      "/news/market-update",
    );
    expect(CmsArticleSlugSchema.safeParse("a/b").success).toBe(false);
    expect(cmsSlugOfPath("/news/market-update")).toBe("market-update");
    expect(cmsSlugOfPath("/about-us")).toBe("about-us");
    expect(CMS_RESERVED_SLUGS).toContain("news");
    expect(CmsSlugSchema.safeParse("account").success).toBe(false); // DP-039 member area
    expect(CmsSlugSchema.safeParse("news").success).toBe(false);
    expect(cmsIsArticle({ kind: "TEMPLATE", templateKey: "article" })).toBe(true);
    expect(cmsIsArticle({ kind: "TEMPLATE", templateKey: "standard" })).toBe(false);
    expect(validateContent("TEMPLATE", "article", valid)).toEqual({ ...valid, originalDate: null });
  });
});

describe("site-scoped media (COM-2a, DP-320)", () => {
  const BV_IMAGE = "/media/services-showcase/logistics-desktop.webp";
  const page = (image: string | null, imageAlt: string | null) => ({
    sections: [
      {
        id: "sec-com2a-01",
        type: "split",
        eyebrow: null,
        title: "Logistics",
        body: "Sea and road.",
        image,
        imageAlt,
        imageNote: null,
      },
    ],
  });

  it("refuses a BV file on a corporate page (400 content.<path> asset)", () => {
    expect(() =>
      validateContent("TEMPLATE", "standard", page(BV_IMAGE, "Alt"), "CORPORATE"),
    ).toThrow(expect.objectContaining({ code: "VALIDATION_FAILED" }));
    expect(validateContent("TEMPLATE", "standard", page(BV_IMAGE, "Alt"), "BV")).toBeTruthy();
  });

  it("a corporate split section without an image is valid; on BV it is not", () => {
    expect(contentIsValid("TEMPLATE", "standard", page(null, null), "CORPORATE")).toBe(true);
    expect(contentIsValid("TEMPLATE", "standard", page(null, null), "BV")).toBe(false);
  });

  it("the link-preview image is the page's own site's file", () => {
    expect(() => assertSiteImage(BV_IMAGE, "BV")).not.toThrow();
    expect(() => assertSiteImage(null, "CORPORATE")).not.toThrow();
    expect(() => assertSiteImage(BV_IMAGE, "CORPORATE")).toThrow(
      expect.objectContaining({ code: "VALIDATION_FAILED" }),
    );
  });

  it("every import seed uses its own site's files only", () => {
    for (const [key, seed] of Object.entries(ALL_SEEDS)) {
      const site = key.startsWith("corporate.") ? "CORPORATE" : "BV";
      const t = CMS_DESIGN_TEMPLATES.find((x) => x.key === key);
      if (!t) continue;
      expect(contentIsValid(t.kind, key, seed.content, site), key).toBe(true);
    }
    // COM-7: the corporate content pages (COM-5) are validated as the corporate site's.
    for (const [key, seed] of Object.entries(CMS_PAGE_SEEDS)) {
      const site = key.startsWith("corporate.") ? "CORPORATE" : "BV";
      expect(contentIsValid("TEMPLATE", "standard", seed.content, site), key).toBe(true);
    }
  });
});
