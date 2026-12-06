/**
 * A1.2 (DP-215, DP-216): what the editors and the SEO overview say about redirects that content
 * runs into. Information only: publishing behaves as before (live content takes its address back,
 * DP-210 rule 1) and published content never changes by itself; a reference is updated through
 * the usual draft → publish flow (audit, revision).
 *
 *  - DP-216 `RetiringRedirect`: an active manual (DP-211) or imported (DP-212) redirect whose
 *    source is the address the next publication uses; publishing switches it off
 *    (`seo.redirect_retired`).
 *  - DP-215 `RedirectedReference`: a canonical override or a content link of a draft that points
 *    at the source of an active redirect, so the site's canonical names a redirect and a visitor
 *    takes an extra 301 step; the redirect's target is the address to use instead.
 */
import { z } from "zod";

export const RETIRING_REDIRECT_ORIGINS = ["MANUAL", "IMPORT"] as const;

export const RetiringRedirectSchema = z.object({
  sourcePath: z.string(),
  target: z.string(),
  origin: z.enum(RETIRING_REDIRECT_ORIGINS),
});
export type RetiringRedirect = z.infer<typeof RetiringRedirectSchema>;

export const REDIRECTED_REFERENCE_KINDS = ["canonical", "link"] as const;
export type RedirectedReferenceKind = (typeof REDIRECTED_REFERENCE_KINDS)[number];

export const RedirectedReferenceSchema = z.object({
  kind: z.enum(REDIRECTED_REFERENCE_KINDS),
  /** The content field of a link (`sections.2.cta.href`); null for the canonical override. */
  field: z.string().max(300).nullable(),
  /** The path as written in the draft (query and fragment included). */
  path: z.string().max(500),
  /** Where the redirect leads (a path of the site or an https URL). */
  target: z.string().max(500),
});
export type RedirectedReference = z.infer<typeof RedirectedReferenceSchema>;

/** The SEO overview's list (DP-215): a reference with the page or product that holds it. */
export const SeoRedirectedReferenceSchema = RedirectedReferenceSchema.extend({
  itemId: z.string(),
  source: z.enum(["cms", "product"]),
  name: z.string(),
});
export type SeoRedirectedReference = z.infer<typeof SeoRedirectedReferenceSchema>;

/**
 * The site path a link names, without query and fragment, or null when it is not a path of the
 * site (external address, mail, phone, fragment only, protocol-relative).
 */
export function referencePath(href: string): string | null {
  const v = href.trim();
  if (!v.startsWith("/") || v.startsWith("//")) return null;
  const end = v.search(/[?#]/);
  const path = end === -1 ? v : v.slice(0, end);
  return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

/** The internal links of content: every `href` string and every menu `{ type: "path" }` target. */
export function contentLinkPaths(content: unknown): { field: string; path: string }[] {
  const out: { field: string; path: string }[] = [];
  const walk = (value: unknown, at: string) => {
    if (out.length >= 500) return;
    if (Array.isArray(value)) {
      value.forEach((v, i) => walk(v, at ? `${at}.${i}` : String(i)));
      return;
    }
    if (!value || typeof value !== "object") return;
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const field = at ? `${at}.${k}` : k;
      if (k === "href" && typeof v === "string") {
        if (referencePath(v) !== null) out.push({ field, path: v.trim() });
      } else if (
        k === "target" &&
        v &&
        typeof v === "object" &&
        (v as { type?: unknown }).type === "path" &&
        typeof (v as { path?: unknown }).path === "string"
      ) {
        const p = ((v as { path: string }).path ?? "").trim();
        if (referencePath(p) !== null) out.push({ field: `${field}.path`, path: p });
      } else walk(v, field);
    }
  };
  walk(content, "");
  return out;
}
