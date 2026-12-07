/**
 * LEGAL-FOOTER (2026-12-07): the company's legal texts for BV and Corporate, prepared from the two
 * Word documents Dream Petroleum supplied (DP_BV_Legal_Texts_dreampetroleumbv.docx,
 * DP_Hukuki_Metinler_dreampetroleum.com_1.docx), as site DRAFTS of the Legal texts screen.
 *
 * The files live in `packages/contracts/legal-drafts/<bv|corporate>/<KEY>.<locale>.txt`, in the
 * languages of the source (BV en/nl, Corporate tr/en), in the editor's form (the policy in its
 * `## Title {#id}` markup, every other text plain). Open legal points stay in the words as
 * `[[LEGAL-REVIEW: …]]` markers (see `openReviewMarkers`): a draft that carries one cannot be
 * approved, and production never publishes it.
 *
 * `tools/legal/import-drafts.mjs` creates each file as a site draft through the admin API, never
 * over an existing draft and never published (`planLegalDrafts`).
 */
import {
  LEGAL_DOCUMENTS,
  LegalDocumentKeySchema,
  openReviewMarkers,
  policyFromMarkup,
  type LegalDocumentKey,
} from "./admin/legal-texts.js";
import { placeholderProblem, policyPlaceholderProblem } from "./legal-placeholders.js";

export const LEGAL_DRAFT_SITES = { bv: "BV", corporate: "CORPORATE" } as const;
export type LegalDraftFolder = keyof typeof LEGAL_DRAFT_SITES;
export type LegalDraftSiteKey = (typeof LEGAL_DRAFT_SITES)[LegalDraftFolder];

/** The languages of each site's source document (never translated here). */
export const LEGAL_DRAFT_LOCALES: Readonly<Record<LegalDraftSiteKey, readonly string[]>> = {
  BV: ["en", "nl"],
  CORPORATE: ["tr", "en"],
};

export interface LegalDraft {
  site: LegalDraftSiteKey;
  key: LegalDocumentKey;
  locale: string;
  text: string;
}

const FILE = /^([A-Z_]+)\.([a-z]{2})\.txt$/;

/** `<folder>/<KEY>.<locale>.txt` → the draft it names; null for any other file. */
export function legalDraftFromFile(folder: string, file: string, raw: string): LegalDraft | null {
  if (!(folder in LEGAL_DRAFT_SITES)) return null;
  const m = FILE.exec(file);
  if (!m) return null;
  const key = LegalDocumentKeySchema.safeParse(m[1]);
  if (!key.success) return null;
  return {
    site: LEGAL_DRAFT_SITES[folder as LegalDraftFolder],
    key: key.data,
    locale: m[2] as string,
    text: raw.replace(/\r\n?/g, "\n").trim(),
  };
}

/**
 * Why the API would refuse this draft (the same rules as its draft save: length, the policy's
 * markup, the placeholders this document may use), or null.
 */
export function legalDraftProblem(d: LegalDraft): string | null {
  if (d.text.length === 0) return "required";
  if (d.text.length > LEGAL_DOCUMENTS[d.key].maxChars) return "too_long";
  if (!LEGAL_DRAFT_LOCALES[d.site].includes(d.locale)) return "locale_not_in_source";
  if (d.key !== "PRIVACY_POLICY") return placeholderProblem(d.key, d.text);
  const parsed = policyFromMarkup(d.text);
  if (!parsed.ok) return `${parsed.rule}:${parsed.line}`;
  return policyPlaceholderProblem(parsed.sections);
}

/** The open legal points of a draft (its `[[LEGAL-REVIEW: …]]` markers). */
export const legalDraftOpenPoints = (d: LegalDraft): string[] => openReviewMarkers(d.text);

export interface LegalDraftPlan {
  create: LegalDraft[];
  /** A draft of that site, document and language exists already: never replaced. */
  skip: { draft: LegalDraft; reason: "draft_exists" }[];
}

/**
 * What an import does: create a site draft where none exists; leave an existing draft alone
 * (the API keeps one draft per site, document and language and refuses a second). Published
 * versions are never touched: a new draft is a proposal next to them.
 */
export function planLegalDrafts(
  drafts: readonly LegalDraft[],
  existingDraft: (d: LegalDraft) => boolean,
): LegalDraftPlan {
  const plan: LegalDraftPlan = { create: [], skip: [] };
  for (const d of drafts) {
    if (existingDraft(d)) plan.skip.push({ draft: d, reason: "draft_exists" });
    else plan.create.push(d);
  }
  return plan;
}
