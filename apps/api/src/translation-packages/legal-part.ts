/**
 * ML-ADMIN-B (DP-437, docs/i18n/ml-admin-b-design.md B8/B9): the "legal" part of a translation
 * package — the site's form legal texts (`FORM_LEGAL_DOCUMENTS`) in the source language, as the
 * site shows them (its own version, else the shared one). One unit per document:
 * `legal:<source version id>:text`.
 *
 * `current` is the target language's draft of the same document and scope when there is one (what
 * an import would change), else its published text. The import only ever writes DRAFTS: it creates
 * the target language's draft (same scope as the source, `translatesId` = the source version) or
 * changes the existing one (compare-and-set on its revision), with `origin` import / ai_draft. A
 * changed draft loses any approval and approval request (an approval is for exact words). Nothing is
 * published or approved here: publication stays the legal workflow's (submit → approve → publish).
 */
import {
  FORM_LEGAL_DOCUMENTS,
  LEGAL_DOCUMENTS,
  parseTranslationUnitKey,
  TRANSLATION_OTHER_FIELDS,
  type LegalDocumentKey,
  type TranslationPackage,
  type TranslationUnit,
} from "@dream/contracts";

import type { CmsDb } from "../cms/cms-content.js";
import { ApiError } from "../iam/http/api-error.js";
import type { StaffAccess } from "../iam/staff/access.js";
import { evidenceOf } from "../legal/legal-texts.service.js";
import { currentKey, loadPublishedTexts, type PublishedRow } from "../legal/published-texts.js";
import { decideUnit, norm, textHash, textProblem, writes, type UnitDecision } from "./units.js";

type Db = CmsDb;

export interface LegalEnv {
  siteId: string;
  defaultLocale: string;
  targetLocale: string;
}

interface Draft {
  id: string;
  text: string;
  revision: number;
}

interface LegalWrite {
  source: PublishedRow;
  draft: Draft | null;
  text: string;
}

export interface LegalPlan {
  decisions: Map<string, LegalDecision>;
  writes: LegalWrite[];
}
type LegalDecision = UnitDecision;

const FORM: readonly LegalDocumentKey[] = FORM_LEGAL_DOCUMENTS;

async function draftOf(db: Db, src: PublishedRow, locale: string): Promise<Draft | null> {
  const rows = (await db.legalTextVersion.findMany({
    where: { key: src.key, locale, status: "DRAFT", siteId: src.siteId },
    select: { id: true, text: true, revision: true },
    take: 1,
  })) as Draft[];
  return rows[0] ?? null;
}

/** The source versions the site shows in its source language, and the target's published texts. */
async function sources(db: Db, env: LegalEnv) {
  const published = await loadPublishedTexts(db, env.siteId);
  const out: { src: PublishedRow; own: PublishedRow | null }[] = [];
  for (const key of FORM) {
    const src = published.current.get(currentKey(key, env.defaultLocale));
    if (!src) continue;
    out.push({ src, own: published.current.get(currentKey(key, env.targetLocale)) ?? null });
  }
  return out;
}

/**
 * The length limit of a legal unit in a package: the document's own limit, but never above what a
 * package unit carries (TRANSLATION_OTHER_FIELDS.legal.text, 20,000). The privacy policy allows
 * 60,000 characters; exporting that limit made every legal package (and the AI plan) fail its
 * own schema (found in the ML-ADMIN-C staging acceptance).
 */
export function legalUnitMaxLength(key: LegalDocumentKey): number {
  return Math.min(LEGAL_DOCUMENTS[key].maxChars, TRANSLATION_OTHER_FIELDS.legal.text);
}

export async function exportLegal(db: Db, env: LegalEnv): Promise<TranslationUnit[]> {
  const units: TranslationUnit[] = [];
  for (const { src, own } of await sources(db, env)) {
    const draft = await draftOf(db, src, env.targetLocale);
    const current = draft?.text ?? own?.text ?? null;
    const scope = src.siteId === null ? "shared" : "this site";
    units.push({
      key: `legal:${src.id}:text`,
      kind: "legal",
      context: `Legal text ${src.key} ${src.version ?? ""} (${scope}) — imported as a draft only`,
      maxLength: legalUnitMaxLength(src.key),
      multiline: true,
      source: src.text,
      sourceHash: textHash(src.text),
      current,
      currentHash: current === null ? null : textHash(current),
      target: null,
    });
  }
  return units;
}

/** Why a translated legal text cannot be a draft (the editor's rules), else null. */
function legalProblem(key: LegalDocumentKey, text: string): string | null {
  const basic = textProblem(text, LEGAL_DOCUMENTS[key].maxChars);
  if (basic) return basic;
  try {
    evidenceOf(key, text);
    return null;
  } catch (e) {
    const first = e instanceof ApiError ? e.details[0] : undefined;
    const rule = first && typeof first === "object" ? first.rule : null;
    return (rule ?? "invalid_text").slice(0, 60);
  }
}

export async function planLegal(
  db: Db,
  env: LegalEnv,
  pkg: TranslationPackage,
): Promise<LegalPlan> {
  const plan: LegalPlan = { decisions: new Map(), writes: [] };
  const units = pkg.units.filter((u) => u.kind === "legal");
  if (!units.length) return plan;
  const byId = new Map((await sources(db, env)).map((s) => [s.src.id, s]));
  for (const u of units) {
    const id = parseTranslationUnitKey(u.key)?.id ?? "";
    const found = byId.get(id);
    if (!found) {
      // Not the version the site shows in its source language any more (or never was).
      plan.decisions.set(u.key, { status: "not_found", rule: null });
      continue;
    }
    const { src, own } = found;
    const draft = await draftOf(db, src, env.targetLocale);
    const currentNow = draft?.text ?? own?.text ?? null;
    const target = norm(u.target);
    const decision = decideUnit({
      sourceHash: u.sourceHash,
      sourceNow: src.text,
      target,
      problem: target === null ? null : legalProblem(src.key, target),
      currentHash: u.currentHash,
      currentNow,
    });
    plan.decisions.set(u.key, decision);
    if (writes(decision) && target !== null) plan.writes.push({ source: src, draft, text: target });
  }
  return plan;
}

const stale = () => new ApiError("CONFLICT_STATE", [{ path: "legal_text", rule: "changed" }]);

/** The policy's sections as stored JSON (plain data from the parser); none for a notice. */
const jsonOf = (sections: unknown[] | null) =>
  sections === null ? undefined : (JSON.parse(JSON.stringify(sections)) as object[]);

export async function applyLegal(
  tx: Db,
  a: StaffAccess,
  env: LegalEnv,
  plan: LegalPlan,
  o: { digest: string; origin: "import" | "ai_draft"; now: Date },
): Promise<number> {
  for (const w of plan.writes) {
    const ev = evidenceOf(w.source.key, w.text);
    let id: string;
    if (w.draft === null) {
      try {
        const created = await tx.legalTextVersion.create({
          data: {
            key: w.source.key,
            locale: env.targetLocale,
            siteId: w.source.siteId,
            text: ev.text,
            sections: jsonOf(ev.sections),
            sha256: ev.sha256,
            translatesId: w.source.id,
            origin: o.origin,
            createdById: a.userId,
          },
          select: { id: true },
        });
        id = created.id;
      } catch (e) {
        if ((e as { code?: string }).code === "P2002") throw stale();
        throw e;
      }
    } else {
      const done = await tx.legalTextVersion.updateMany({
        where: { id: w.draft.id, status: "DRAFT", revision: w.draft.revision },
        data: {
          text: ev.text,
          sections: jsonOf(ev.sections),
          sha256: ev.sha256,
          translatesId: w.source.id,
          origin: o.origin,
          revision: w.draft.revision + 1,
          updatedAt: o.now,
          // An approval is for exact words; a changed text is not the one sent for approval.
          legalReview: "REQUIRED",
          reviewApprovedAt: null,
          reviewApprovedById: null,
          reviewRequestedAt: null,
          reviewRequestedById: null,
        },
      });
      if (done.count !== 1) throw stale();
      id = w.draft.id;
    }
    await a.audit(tx, {
      action: w.draft === null ? "legal_text.draft_created" : "legal_text.draft_updated",
      resourceType: "legal_text",
      resourceId: id,
      siteId: w.source.siteId,
      permission: "legal_text:edit",
      metadata: {
        key: w.source.key,
        locale: env.targetLocale,
        translatesId: w.source.id,
        origin: o.origin,
        digest: o.digest,
      },
    });
  }
  return plan.writes.length;
}
