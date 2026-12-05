/**
 * ML-6 (DP-138, ADR-028 D11): the site UI dictionaries and the locale formats of the BV site.
 *
 * Dependency-free and pure (no Next.js, no `@/` imports, no "use client"): server components,
 * client components and `node --test` import it as is. Client components get their part of the
 * dictionary as a prop (plain strings) plus the page's locale for plural rules and formats.
 *
 *  - `dictionary(locale)`: the typed dictionary of a language (`en` is the source of the type).
 *  - `interpolate("…{name}…", { name })`: fills placeholders; an unknown placeholder stays visible
 *    as written (never an empty string), so a missing value shows up in review.
 *  - `plural(locale, { one, other }, count)`: CLDR plural rules (`Intl.PluralRules`), `{count}`
 *    filled with the locale's number format.
 *  - `intlLocale` / `formatDate` / `formatTime` / `formatNumber` / `countryOptions` /
 *    `formatRelative`: `en-GB` and `nl-NL`; dates in Europe/Amsterdam.
 *
 * ML-ADMIN-B (DP-437, docs/i18n/ml-admin-b-design.md B3/B4): the texts are data (`SiteUiText`).
 * The server reads them per language (lib/ui-texts-api.ts `ensureUi`, 30 s cache) and stores the
 * built dictionary here (`setLiveTexts`); `dictionary(locale)` then answers the live one, else the
 * bundled code dictionary of the language, else English. The code dictionaries stay the typed
 * shape and the emergency fallback. `uiFormsComplete(locale)` is false while a form key is missing
 * in the language (B4: its forms are closed, never half in English).
 */
import { en, type Dictionary } from "./en.ts";
import { nl } from "./nl.ts";
import type { SiteLocale } from "./format.ts";

export type { Dictionary } from "./en.ts";
export * from "./format.ts";

const DICTIONARIES: Record<SiteLocale, Dictionary> = { en, nl };

/** B4: the sections whose words must exist in the page's language (as `UI_FORM_SECTIONS.BV`). */
export const FORM_SECTIONS: readonly string[] = [
  "common",
  "leadForm",
  "contactForm",
  "documentRequest",
  "contactSection",
  "privacy",
];

interface Live {
  dictionary: Dictionary;
  formsComplete: boolean;
}

const live = new Map<string, Live>();

/** The typed `skeleton` with every string replaced by `pick(dotted key, code value)`. */
function rebuild<T>(skeleton: T, pick: (key: string, code: string) => string, prefix = ""): T {
  if (typeof skeleton === "string") return pick(prefix, skeleton) as T;
  if (skeleton === null || typeof skeleton !== "object") return skeleton;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(skeleton as Record<string, unknown>)) {
    out[k] = rebuild(v, pick, prefix ? `${prefix}.${k}` : k);
  }
  return out as T;
}

/**
 * Builds and stores a language's live dictionary from the API's answer: its own text, else the
 * source text, else the code text. Returns whether every form key has its own text (always true
 * for the source language).
 */
export function setLiveTexts(
  locale: string,
  sourceLocale: string,
  texts: Readonly<Record<string, string>>,
  source: Readonly<Record<string, string>>,
): boolean {
  const isSource = locale === sourceLocale;
  const own = isSource ? source : texts;
  const skeleton = DICTIONARIES[locale as SiteLocale] ?? en;
  const dict = rebuild(skeleton, (key, code) => own[key] ?? source[key] ?? code);
  const formsComplete =
    isSource ||
    Object.keys(source).every((key) => !FORM_SECTIONS.includes(key.split(".")[0] ?? "") || key in texts);
  live.set(locale, { dictionary: dict, formsComplete });
  return formsComplete;
}

/** For tests: forget the live dictionaries. */
export function clearLiveTexts(): void {
  live.clear();
}

/** The UI dictionary of a language: live, else bundled, else English. */
export function dictionary(locale: string): Dictionary {
  return live.get(locale)?.dictionary ?? DICTIONARIES[locale as SiteLocale] ?? en;
}

/**
 * B4: whether the language's forms may be shown. A bundled language without a live answer has its
 * complete code dictionary; any other language without its own form texts has none.
 */
export function uiFormsComplete(locale: string): boolean {
  const l = live.get(locale);
  if (l) return l.formsComplete;
  return locale in DICTIONARIES;
}

/** The words of the document request form (a client component gets them as one prop). */
export function leadFormUi(locale: string) {
  const d = dictionary(locale);
  const { select, sending, website, readPrivacyPolicy } = d.common;
  return { ...d.leadForm, select, sending, website, readPrivacyPolicy };
}
export type LeadFormUi = ReturnType<typeof leadFormUi>;

/** The words of the contact form (a client component gets them as one prop). */
export function contactFormUi(locale: string) {
  const d = dictionary(locale);
  const { select, sending, website, readPrivacyPolicy } = d.common;
  return { ...d.contactForm, select, sending, website, readPrivacyPolicy };
}
export type ContactFormUi = ReturnType<typeof contactFormUi>;

/** DP-039: the words of the member area forms (a client component gets them as one prop). */
export function memberUi(locale: string) {
  const d = dictionary(locale);
  const { select, sending, readPrivacyPolicy } = d.common;
  return { ...d.member, select, sending, readPrivacyPolicy };
}
export type MemberUi = ReturnType<typeof memberUi>;
