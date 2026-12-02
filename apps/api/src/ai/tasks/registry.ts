/**
 * DP-291 (ADR-030 D8): the tasks the shared AI operation service can run. A task fixes its system
 * message, how long its input may be and how its answer is checked; the caller gives only the
 * input. AI-1 has the connectivity check `DIAGNOSTIC_PING`; ML-ADMIN-C (DP-438) adds `TRANSLATION`
 * (the ML-13 package units of a site and language, as JSON; @dream/contracts ai-translation.ts).
 * SEO and content tasks (AI-2, DP-255) are registered but not available until their own PR.
 *
 * Every answer is a DRAFT: the service hands it back to the person who asked; nothing here (or
 * anywhere in src/ai) can write or publish content (ESLint boundary). A person applies a draft
 * through the existing editors and import/approval paths with their own permissions.
 *
 * DP-298 (ADR-031 D6): every task declares its `dataPolicy`. AI-1 tasks handle no personal data
 * (`none`); a later CRM task may declare `personal_data` with its purposes and exact fields and
 * then runs only through the personal-data gate (engine/personal-data-gate.ts).
 */
import { AI_TRANSLATION_KEEP_TERMS, parseAiTranslationOutput } from "@dream/contracts";
import type { AiTask } from "../ledger-sql.js";
import {
  NO_PERSONAL_DATA,
  dataPolicyProblem,
  type AiTaskDataPolicy,
} from "../engine/personal-data-gate.js";

export interface AiTaskDefinition {
  task: AiTask;
  /** False until the task's own PR (AI-2) defines it. */
  available: boolean;
  system: string;
  /** Characters of input (after trimming). */
  maxInputChars: number;
  /** The checked draft text, or null when the answer is not usable. */
  checkOutput(text: string): string | null;
  /** DP-298: whether (and which) personal data the task may send. */
  dataPolicy: AiTaskDataPolicy;
}

const unavailable = (task: AiTask): AiTaskDefinition => ({
  task,
  available: false,
  system: "",
  maxInputChars: 0,
  checkOutput: () => null,
  dataPolicy: NO_PERSONAL_DATA,
});

export const AI_TASKS: Readonly<Record<AiTask, AiTaskDefinition>> = {
  DIAGNOSTIC_PING: {
    task: "DIAGNOSTIC_PING",
    available: true,
    system:
      "You are a connectivity check of a content platform. Reply with the single word: pong. " +
      "Do not add anything else.",
    maxInputChars: 500,
    checkOutput: (text) => {
      const t = text.trim();
      return t.length > 0 && t.length <= 200 ? t : null;
    },
    dataPolicy: NO_PERSONAL_DATA,
  },
  TRANSLATION: {
    task: "TRANSLATION",
    available: true,
    system: [
      "You translate website texts of a B2B base oil and lubricants company.",
      "The input is a JSON object: sourceLocale, targetLocale (BCP 47 language tags) and units, each",
      "with an id, the source text, its maxLength (characters, or null) and its context (where the",
      "text is shown). Translate every unit's text from sourceLocale into targetLocale.",
      "Rules:",
      '- Answer with JSON only, no prose and no code fence: {"units":[{"id":"...","text":"..."}]},',
      "  one entry per input unit, with the unit's id unchanged.",
      "- Keep every {placeholder} exactly, every number and unit of measure, product codes and",
      "  grades (for example SN150, 150N, Group II), standards (ASTM D445, ISO, SAE, API), links,",
      `  e-mail addresses and these names untranslated: ${AI_TRANSLATION_KEEP_TERMS.join(", ")}.`,
      "- Keep line breaks, Markdown and HTML markup as they are.",
      "- Stay within maxLength. Do not add, remove or strengthen claims (technical, quality,",
      "  environmental, commercial); translate them as written. Do not add notes.",
      "- Use the register of a professional company website in the target language.",
    ].join("\n"),
    // The admin sends batches of at most 8,000 characters of text (ai-translation.ts).
    maxInputChars: 20_000,
    checkOutput: (text) => {
      const out = parseAiTranslationOutput(text);
      return out ? JSON.stringify(out) : null;
    },
    dataPolicy: NO_PERSONAL_DATA,
  },
  SEO_META: unavailable("SEO_META"),
  CONTENT_DRAFT: unavailable("CONTENT_DRAFT"),
};

/** DP-298: a registry whose personal-data declarations are incoherent never starts (fail closed). */
export function assertTaskRegistry(tasks: Readonly<Record<string, AiTaskDefinition>>): void {
  for (const [task, def] of Object.entries(tasks)) {
    const problem = dataPolicyProblem(def.dataPolicy);
    if (problem) throw new Error(`AI task ${task}: invalid data policy (${problem})`);
  }
}
assertTaskRegistry(AI_TASKS);
