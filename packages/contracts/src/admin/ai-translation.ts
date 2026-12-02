/**
 * ML-ADMIN-C (DP-438, ADR-030 D8, ADR-028 D13): AI translation through the shared AI operation
 * service and the ML-13 translation packages.
 *
 * The admin exports the units of a site and language that have no translation yet, sends their
 * source texts to the `TRANSLATION` task in batches (one AI operation each, within the task's input
 * limit, budgets and concurrency), checks every answer and imports the usable ones as `ai_draft`
 * drafts through the package import: the same hash checks, the same review marks, no second store
 * of AI text. The import runs with the person's own permissions (the AI service never writes
 * content); an answer that is not imported within the result's lifetime (15 minutes) is gone and
 * its batch can be run again. A repeated run finds the units translated and sends nothing.
 *
 * This file holds the wire format of the task (input, output), the checks of a translated text
 * (placeholders, numbers, codes, length) and the admin endpoints. Pure: shared by the API, its fake
 * provider and the admin.
 */
import { z } from "zod";

import { AI_OPERATION_STATUSES } from "./ai.js";
import { TRANSLATION_PACKAGE_TYPES, TranslationUnitStatusSchema } from "./translation-packages.js";
import { uiPlaceholders } from "../ui-texts.js";

export const AI_TRANSLATION_API = "/api/v1/admin/ai-translation";
export const AI_TRANSLATION_INPUT_FORMAT = "dream-ai-translation";
export const AI_TRANSLATION_INPUT_VERSION = 2;
/**
 * Characters of source text in one operation. The task accepts 20,000 characters of input; the
 * answer repeats every unit id and a translation is often longer than its source (German), so a
 * batch stays well within the task's default output limit (4,000 tokens, AI Centre > Tasks).
 */
export const AI_TRANSLATION_BATCH_CHARS = 8_000;
/** Units of one batch. */
export const AI_TRANSLATION_BATCH_UNITS = 30;
/** The content types the admin may translate with AI (all package types). */
export const AI_TRANSLATION_TYPES = TRANSLATION_PACKAGE_TYPES;

const Uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const Locale = z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/);
const UnitKey = z.string().min(5).max(200);
/**
 * A unit's id in the task's input and answer: "u" and 12 hex digits of the SHA-256 of its package
 * key (the API makes it), never the key itself. Keys carry CMS paths such as
 * "content.sections.@about-hero.title", which the AI layer's e-mail rule reads as an address and
 * refuses the whole input (staging, DP-438); internal ids also need not leave the platform.
 */
export const AiTranslationUnitRefSchema = z.string().regex(/^u[0-9a-f]{12}$/);
const UnitRef = AiTranslationUnitRefSchema;
const Hash = z.string().regex(/^[0-9a-f]{64}$/);

// --- the task's input and answer ------------------------------------------------------------------

export const AiTranslationInputUnitSchema = z.strictObject({
  /** The unit's reference (AiTranslationUnitRefSchema): the answer names the same id. */
  id: UnitRef,
  text: z.string().min(1).max(20_000),
  /** Characters the translation may have (null: no limit of its own). */
  maxLength: z.number().int().min(1).nullable(),
  /** Where the text is shown, for the translator. */
  context: z.string().max(400),
});
export const AiTranslationInputSchema = z.strictObject({
  format: z.literal(AI_TRANSLATION_INPUT_FORMAT),
  version: z.literal(AI_TRANSLATION_INPUT_VERSION),
  sourceLocale: Locale,
  targetLocale: Locale,
  units: z.array(AiTranslationInputUnitSchema).min(1).max(AI_TRANSLATION_BATCH_UNITS),
});
export type AiTranslationInput = z.infer<typeof AiTranslationInputSchema>;

export const AiTranslationOutputSchema = z.strictObject({
  units: z
    .array(z.strictObject({ id: UnitRef, text: z.string().max(20_000) }))
    .max(AI_TRANSLATION_BATCH_UNITS),
});
export type AiTranslationOutput = z.infer<typeof AiTranslationOutputSchema>;

/** The task's input as sent (stable key order, compact). */
export function aiTranslationInputText(input: AiTranslationInput): string {
  return JSON.stringify(AiTranslationInputSchema.parse(input));
}

/** The input of an answer's operation, or null when it is not a translation input. */
export function parseAiTranslationInput(text: string): AiTranslationInput | null {
  try {
    const r = AiTranslationInputSchema.safeParse(JSON.parse(text));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

/**
 * The answer of the model, or null when it is not one: a JSON object `{units: [{id, text}]}`,
 * possibly inside a ```json fence (models add one despite the instructions).
 */
export function parseAiTranslationOutput(text: string): AiTranslationOutput | null {
  const t = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(t);
  try {
    const r = AiTranslationOutputSchema.safeParse(JSON.parse(fenced ? (fenced[1] ?? "") : t));
    if (!r.success) return null;
    const ids = new Set<string>();
    for (const u of r.data.units) {
      if (ids.has(u.id)) return null;
      ids.add(u.id);
    }
    return r.data;
  } catch {
    return null;
  }
}

// --- checks of a translated text ------------------------------------------------------------------

/** Brand and product names that are never translated. */
export const AI_TRANSLATION_KEEP_TERMS: readonly string[] = [
  "Dream Petroleum",
  "ICCSYN",
  "Dream Petroleum B.V.",
];

const digits = (s: string): string => (s.match(/\d+/g) ?? []).sort().join(",");
const urls = (s: string): string[] =>
  (s.match(/\b(?:https?:\/\/|mailto:|www\.)[^\s)"'<>]+/gi) ?? []).sort();
/** Tokens mixing letters and digits (SN150, 150N, D445, ISO-VG): product codes and standards. */
const codes = (s: string): string[] =>
  (s.match(/\b(?=[A-Za-z-]*\d)(?=[\d-]*[A-Za-z])[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*\b/g) ?? []).sort();
/** All-capital words (ASTM, ISO, SAE, API, CTL): standards and abbreviations. */
const acronyms = (s: string): string[] => (s.match(/\b[A-Z]{2,}\b/g) ?? []).sort();
const mostlyCapitals = (s: string) => {
  const letters = s.replace(/[^A-Za-z]/g, "");
  return letters.length > 0 && letters.replace(/[^A-Z]/g, "").length / letters.length > 0.6;
};

export const AI_TRANSLATION_CHECK_RULES = [
  "blank",
  "too_long",
  "placeholders",
  "numbers",
  "codes",
  "terms",
  "links",
  "unchanged_source",
] as const;
export type AiTranslationCheckRule = (typeof AI_TRANSLATION_CHECK_RULES)[number];

/**
 * Why a translation cannot be used as a draft, or null: it must be non-blank, within the field's
 * length, keep every `{placeholder}`, every number (digit groups; the decimal separator may change
 * with the language), product codes and standards (letters with digits; all-capital abbreviations
 * unless the source is set in capitals), the brand names and the links.
 */
export function aiTranslationProblem(
  source: string,
  target: string,
  maxLength: number | null,
): AiTranslationCheckRule | null {
  if (!target.trim()) return "blank";
  if (maxLength !== null && target.length > maxLength) return "too_long";
  if (uiPlaceholders(source).join() !== uiPlaceholders(target).join()) return "placeholders";
  if (digits(source) !== digits(target)) return "numbers";
  if (codes(source).join() !== codes(target).join()) return "codes";
  if (!mostlyCapitals(source)) {
    const need = acronyms(source);
    const have = acronyms(target);
    if (need.some((a) => !have.includes(a))) return "codes";
  }
  for (const term of AI_TRANSLATION_KEEP_TERMS) {
    if (source.includes(term) && !target.includes(term)) return "terms";
  }
  if (urls(source).join() !== urls(target).join()) return "links";
  return null;
}

// --- batches --------------------------------------------------------------------------------------

export interface AiTranslationBatchUnit {
  key: string;
  source: string;
  sourceHash: string;
  maxLength: number | null;
  context: string;
}

/** Splits units into batches within the character and unit limits, in the given order. */
export function aiTranslationBatches<T extends AiTranslationBatchUnit>(
  units: readonly T[],
  maxChars = AI_TRANSLATION_BATCH_CHARS,
  maxUnits = AI_TRANSLATION_BATCH_UNITS,
): T[][] {
  const out: T[][] = [];
  let cur: T[] = [];
  let size = 0;
  for (const u of units) {
    const len = u.key.length + u.source.length + u.context.length + 40;
    if (cur.length > 0 && (size + len > maxChars || cur.length >= maxUnits)) {
      out.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(u);
    size += len;
  }
  if (cur.length > 0) out.push(cur);
  return out;
}

// --- admin endpoints ------------------------------------------------------------------------------

const Types = z.array(z.enum(AI_TRANSLATION_TYPES)).min(1).max(AI_TRANSLATION_TYPES.length);

/** POST /ai-translation/plan: what an AI translation of the missing texts would send. */
export const AiTranslationPlanRequestSchema = z.strictObject({
  siteId: Uuid,
  locale: Locale,
  types: Types,
});
export type AiTranslationPlanRequest = z.infer<typeof AiTranslationPlanRequestSchema>;

export const AI_TRANSLATION_EXCLUDE_RULES = ["personal_data", "too_long"] as const;
const BatchUnitRef = z.strictObject({ key: UnitKey, sourceHash: Hash });
export type AiTranslationBatchUnitRef = z.infer<typeof BatchUnitRef>;

export const AiTranslationPlanSchema = z.strictObject({
  siteId: Uuid,
  sourceLocale: Locale,
  targetLocale: Locale,
  types: Types,
  totals: z.strictObject({
    units: z.number().int().min(0),
    /** Units without a translation in the target language. */
    missing: z.number().int().min(0),
    /** Missing units the batches send. */
    selected: z.number().int().min(0),
    /** Missing units kept from the AI (they stay for a person). */
    excluded: z.number().int().min(0),
  }),
  excluded: z.array(
    z.strictObject({
      key: UnitKey,
      rule: z.enum(AI_TRANSLATION_EXCLUDE_RULES),
      context: z.string(),
    }),
  ),
  batches: z.array(z.strictObject({ units: z.array(BatchUnitRef), chars: z.number().int() })),
  /** What the import needs and the person lacks (the run would fail at the import). */
  missingPermissions: z.array(z.string()),
});
export type AiTranslationPlan = z.infer<typeof AiTranslationPlanSchema>;

/** POST /ai-translation/batches: one batch sent to the TRANSLATION task. */
export const AiTranslationBatchRequestSchema = z.strictObject({
  siteId: Uuid,
  locale: Locale,
  types: Types,
  units: z.array(BatchUnitRef).min(1).max(AI_TRANSLATION_BATCH_UNITS),
  /** The run's own id (client-made): with the batch content it forms the idempotency key. */
  runId: z.string().regex(/^[A-Za-z0-9-]{8,40}$/),
});
export type AiTranslationBatchRequest = z.infer<typeof AiTranslationBatchRequestSchema>;
export const AiTranslationBatchStartedSchema = z.strictObject({
  operationId: Uuid,
  status: z.enum(AI_OPERATION_STATUSES),
  existing: z.boolean(),
});
export type AiTranslationBatchStarted = z.infer<typeof AiTranslationBatchStartedSchema>;

/** POST /ai-translation/apply: imports a finished batch's answer as `ai_draft`. */
export const AiTranslationApplyRequestSchema = z.strictObject({
  siteId: Uuid,
  locale: Locale,
  types: Types,
  operationId: Uuid,
  units: z.array(BatchUnitRef).min(1).max(AI_TRANSLATION_BATCH_UNITS),
});
export type AiTranslationApplyRequest = z.infer<typeof AiTranslationApplyRequestSchema>;

export const AI_TRANSLATION_UNIT_OUTCOMES = [
  "imported",
  "unchanged",
  "rejected",
  "no_answer",
  "source_changed",
  "translated_meanwhile",
  /** Already imported from this answer (an earlier apply whose response was lost). */
  "imported_before",
  "not_imported",
] as const;
export const AiTranslationApplySchema = z.strictObject({
  /** pending: the operation is still queued or running; ask again. */
  state: z.enum(["pending", "applied", "failed"]),
  operationStatus: z.enum(AI_OPERATION_STATUSES),
  /** The failure of the operation (or of its answer), when state is failed. */
  rule: z.string().nullable(),
  costMicros: z.string().nullable(),
  units: z.array(
    z.strictObject({
      key: UnitKey,
      outcome: z.enum(AI_TRANSLATION_UNIT_OUTCOMES),
      /** A check rule (rejected) or the import's status (not_imported). */
      rule: z.string().nullable(),
      importStatus: TranslationUnitStatusSchema.nullable(),
    }),
  ),
  imported: z.number().int().min(0),
});
export type AiTranslationApply = z.infer<typeof AiTranslationApplySchema>;
