// A1.2 (DP-215, DP-216): the references the editors and the SEO overview check for redirects.
import { describe, expect, it } from "vitest";
import {
  CmsPageSchema,
  RedirectedReferenceSchema,
  RetiringRedirectSchema,
  SeoRedirectedReferenceSchema,
  contentLinkPaths,
  referencePath,
} from "../src/index.js";

describe("referencePath", () => {
  it("gives the site path without query, fragment or trailing slash", () => {
    expect(referencePath("/about")).toBe("/about");
    expect(referencePath(" /about/ ")).toBe("/about");
    expect(referencePath("/about?x=1#top")).toBe("/about");
    expect(referencePath("/news/old#part")).toBe("/news/old");
    expect(referencePath("/")).toBe("/");
    expect(referencePath("/?utm=1")).toBe("/");
  });

  it("is null for anything that is not a path of the site", () => {
    for (const href of [
      "https://example.com/about",
      "//example.com/about",
      "mailto:info@example.com",
      "tel:+310000000",
      "#top",
      "about",
      "",
    ]) {
      expect(referencePath(href), href).toBeNull();
    }
  });
});

describe("contentLinkPaths", () => {
  it("collects every internal href and menu path target with its field", () => {
    const content = {
      sections: [
        { id: "a", type: "hero", title: "Hi", cta: { label: "Go", href: "/old" } },
        {
          id: "b",
          type: "cards",
          items: [
            { title: "One", link: { label: "More", href: "/one?x=1" } },
            { title: "Two", link: { label: "Out", href: "https://example.com/two" } },
          ],
        },
      ],
      items: [
        { label: "Menu", target: { type: "path", path: "/menu-old" } },
        { label: "Page", target: { type: "page", pageId: "p1" } },
      ],
      note: "/not-a-link",
    };
    expect(contentLinkPaths(content)).toEqual([
      { field: "sections.0.cta.href", path: "/old" },
      { field: "sections.1.items.0.link.href", path: "/one?x=1" },
      { field: "items.0.target.path", path: "/menu-old" },
    ]);
  });

  it("accepts any value and stops at 500 links", () => {
    expect(contentLinkPaths(null)).toEqual([]);
    expect(contentLinkPaths("text")).toEqual([]);
    expect(contentLinkPaths({ href: 3 })).toEqual([]);
    const many = { list: Array.from({ length: 600 }, (_, i) => ({ href: `/p${i}` })) };
    expect(contentLinkPaths(many)).toHaveLength(500);
  });
});

describe("schemas", () => {
  it("parse the warnings and default them for older answers", () => {
    expect(
      RetiringRedirectSchema.parse({ sourcePath: "/a", target: "/b", origin: "IMPORT" }),
    ).toEqual({ sourcePath: "/a", target: "/b", origin: "IMPORT" });
    expect(() =>
      RetiringRedirectSchema.parse({ sourcePath: "/a", target: "/b", origin: "SLUG_CHANGE" }),
    ).toThrow();
    const ref = { kind: "link", field: "sections.0.cta.href", path: "/a", target: "/b" };
    expect(RedirectedReferenceSchema.parse(ref)).toEqual(ref);
    expect(() => RedirectedReferenceSchema.parse({ ...ref, kind: "image" })).toThrow();
    expect(
      SeoRedirectedReferenceSchema.parse({ ...ref, itemId: "x", source: "cms", name: "Page" }),
    ).toMatchObject({ source: "cms" });
    const shape = CmsPageSchema.shape;
    expect(shape.retiringRedirects.parse(undefined)).toEqual([]);
    expect(shape.redirectedReferences.parse(undefined)).toEqual([]);
  });
});
