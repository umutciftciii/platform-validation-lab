/**
 * ML-ADMIN-B (DP-437, docs/i18n/ml-admin-b-design.md B1–B4): the public sites' interface texts as
 * data. One `SiteUiText` row per site × language × key; the keys are the dotted paths of the
 * sites' code dictionaries (plurals flattened to `.one` / `.other`), the source-language rows are
 * a site's key inventory. Pure helpers (no I/O): flattening, applying texts to a typed dictionary,
 * placeholder rules, the form sections without fallback, and the API shapes.
 */
import { z } from "zod";

import { LocaleTagSchema } from "./site-locales.js";

export const PUBLIC_UI_TEXTS_PATH = "/api/v1/public/cms/ui-texts";

/** A dotted dictionary key: `nav.openMenu`, `catalogue.count.one`. */
export const UI_TEXT_KEY_PATTERN = /^[a-zA-Z][a-zA-Z0-9]*(\.[a-zA-Z][a-zA-Z0-9]*){0,5}$/;
export const UiTextKeySchema = z.string().max(200).regex(UI_TEXT_KEY_PATTERN);
/** The longest interface text (a guard; the longest seed value is far below). */
export const UI_TEXT_MAX_LENGTH = 2000;

export const UI_TEXT_ORIGINS = ["seed", "manual", "import", "ai_draft"] as const;
export type UiTextOrigin = (typeof UI_TEXT_ORIGINS)[number];

export type UiSiteKey = "BV" | "CORPORATE";

/**
 * B4: sections whose words must exist in the page's language. When one of their keys is missing
 * in a language that is not the source, that language's forms are closed ("not in this
 * language"), never shown half in English.
 */
export const UI_FORM_SECTIONS: Readonly<Record<UiSiteKey, readonly string[]>> = {
  BV: ["common", "leadForm", "contactForm", "documentRequest", "contactSection", "privacy"],
  CORPORATE: ["contactForm", "privacy", "cookies"],
};

export function isFormKey(site: UiSiteKey, key: string): boolean {
  const section = key.split(".")[0] ?? "";
  return UI_FORM_SECTIONS[site].includes(section);
}

/** `{ a: { b: "x" } }` → `{ "a.b": "x" }`; only string leaves (a dictionary has nothing else). */
export function flattenDictionary(value: unknown, prefix = ""): Record<string, string> {
  const out: Record<string, string> = {};
  if (typeof value === "string") {
    out[prefix] = value;
    return out;
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`flattenDictionary: ${prefix || "(root)"} is not a string or a section`);
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    Object.assign(out, flattenDictionary(v, prefix ? `${prefix}.${k}` : k));
  }
  return out;
}

/**
 * The typed dictionary `skeleton` (the code dictionary of the language, or of the source language)
 * with every string replaced by `pick(key, codeValue)`. The shape never changes: a key the
 * database does not have keeps what `pick` returns for it.
 */
export function applyUiTexts<T>(skeleton: T, pick: (key: string, codeValue: string) => string): T {
  const walk = (v: unknown, prefix: string): unknown => {
    if (typeof v === "string") return pick(prefix, v);
    if (v === null || typeof v !== "object" || Array.isArray(v)) return v;
    const out: Record<string, unknown> = {};
    for (const [k, child] of Object.entries(v as Record<string, unknown>)) {
      out[k] = walk(child, prefix ? `${prefix}.${k}` : k);
    }
    return out;
  };
  return walk(skeleton, "") as T;
}

/** The `{name}` placeholders of a text, sorted and without repeats. */
export function uiPlaceholders(text: string): string[] {
  return [
    ...new Set([...text.matchAll(/\{([a-zA-Z][a-zA-Z0-9]*)\}/g)].map((m) => m[1] as string)),
  ].sort();
}

/** B1: a translation uses exactly the placeholders of its source text. */
export function samePlaceholders(source: string, target: string): boolean {
  return uiPlaceholders(source).join() === uiPlaceholders(target).join();
}

// --- public API -------------------------------------------------------------------------------

export const PublicUiTextsResponseSchema = z.object({
  locale: LocaleTagSchema,
  sourceLocale: LocaleTagSchema,
  /** The language's own texts (no fallback applied). */
  texts: z.record(z.string(), z.string()),
  /** The source language's texts (the key inventory). */
  source: z.record(z.string(), z.string()),
});
export type PublicUiTextsResponse = z.infer<typeof PublicUiTextsResponseSchema>;

// --- admin API --------------------------------------------------------------------------------

export const UI_TEXT_STATES = ["missing", "outdated", "current"] as const;
export type UiTextState = (typeof UI_TEXT_STATES)[number];

export const UiTextRowSchema = z.object({
  key: z.string(),
  source: z.string(),
  value: z.string().nullable(),
  state: z.enum(UI_TEXT_STATES),
  /** The source text the translation was made from, when it differs from today's. */
  sourceWhenTranslated: z.string().nullable().optional(),
  form: z.boolean(),
  origin: z.enum(UI_TEXT_ORIGINS).nullable(),
  revision: z.number().int().nullable(),
  updatedAt: z.string().nullable(),
  reviewPending: z.boolean(),
});
export type UiTextRow = z.infer<typeof UiTextRowSchema>;

export const UiTextTotalsSchema = z.object({
  total: z.number().int(),
  missing: z.number().int(),
  outdated: z.number().int(),
  current: z.number().int(),
  formMissing: z.number().int(),
  percent: z.number().int(),
});
export type UiTextTotals = z.infer<typeof UiTextTotalsSchema>;

export const UiTextsResponseSchema = z.object({
  site: z.object({ id: z.string(), key: z.string(), name: z.string() }),
  locale: LocaleTagSchema,
  sourceLocale: LocaleTagSchema,
  isSource: z.boolean(),
  public: z.boolean(),
  totals: UiTextTotalsSchema,
  /** Whether the language's legal form texts are published for this site (B6). */
  legalFormsPublished: z.boolean(),
  rows: z.array(UiTextRowSchema),
  permissions: z.object({ edit: z.boolean() }),
});
export type UiTextsResponse = z.infer<typeof UiTextsResponseSchema>;

export const UiTextUpdateSchema = z.object({
  key: UiTextKeySchema,
  /** Not trimmed: some texts start with a space (" in {category}"); never blank. */
  value: z
    .string()
    .max(UI_TEXT_MAX_LENGTH)
    .refine((v) => v.trim().length > 0, "blank"),
  /** Compare-and-set: the revision the editor saw (null: there was no row). */
  revision: z.number().int().nullable(),
});
export type UiTextUpdate = z.infer<typeof UiTextUpdateSchema>;

export const UiTextUpdateResponseSchema = z.object({
  row: UiTextRowSchema,
  totals: UiTextTotalsSchema,
});
export type UiTextUpdateResponse = z.infer<typeof UiTextUpdateResponseSchema>;

/** `GET` / `POST /api/v1/admin/sites/:siteId/ui-texts/:locale`. */
export const adminSiteUiTextsApi = (siteId: string, locale: string): string =>
  `/api/v1/admin/sites/${encodeURIComponent(siteId)}/ui-texts/${encodeURIComponent(locale)}`;
