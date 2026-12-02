/**
 * ML-ADMIN-B (DP-437, docs/i18n/ml-admin-b-design.md B9): the "ui" part of a translation package —
 * a site's interface texts (`SiteUiText`). One unit per source key: `ui:<source row id>:value`.
 *
 * Values are compared exactly as stored (never trimmed: " in {category}"); a blank translation is
 * "empty". A translation must keep exactly the placeholders of its source (`placeholders`). The
 * import writes the target language's rows (live on the site within its cache time, like an edit
 * in Admin > Sites > Interface texts) with `origin` import or ai_draft and the source text's hash
 * it was made from; a concurrent change of a row makes the whole import stale (409).
 */
import {
  UI_TEXT_MAX_LENGTH,
  isFormKey,
  parseTranslationUnitKey,
  samePlaceholders,
  type TranslationPackage,
  type TranslationUnit,
  type UiSiteKey,
} from "@dream/contracts";

import type { CmsDb } from "../cms/cms-content.js";
import { ApiError } from "../iam/http/api-error.js";
import type { StaffAccess } from "../iam/staff/access.js";
import { knownUiKeys, uiPairs } from "../ui-texts/ui-texts.js";
import { decideUnit, textHash, textProblem, writes, type UnitDecision } from "./units.js";

type Db = CmsDb;

export interface UiEnv {
  siteId: string;
  defaultLocale: string;
  targetLocale: string;
  siteKey?: UiSiteKey | undefined;
}

interface UiWrite {
  key: string;
  ownId: string | null;
  revision: number | null;
  value: string;
  sourceHash: string;
}

export interface UiPlan {
  decisions: Map<string, UnitDecision>;
  writes: UiWrite[];
}

export async function exportUi(db: Db, env: UiEnv): Promise<TranslationUnit[]> {
  const pairs = await uiPairs(db, env.siteId, env.defaultLocale, env.targetLocale, env.siteKey);
  return pairs.map((p) => {
    const current = p.target?.value ?? null;
    const form = env.siteKey ? isFormKey(env.siteKey, p.key) : false;
    return {
      key: `ui:${p.source.id}:value`,
      kind: "ui" as const,
      context: `Interface text ${p.key}${form ? " (form)" : ""}`.slice(0, 400),
      maxLength: UI_TEXT_MAX_LENGTH,
      multiline: false,
      source: p.source.value,
      sourceHash: textHash(p.source.value),
      current,
      currentHash: current === null ? null : textHash(current),
      target: null,
    };
  });
}

export async function planUi(db: Db, env: UiEnv, pkg: TranslationPackage): Promise<UiPlan> {
  const plan: UiPlan = { decisions: new Map(), writes: [] };
  const units = pkg.units.filter((u) => u.kind === "ui");
  if (!units.length) return plan;
  const ids = units.map((u) => parseTranslationUnitKey(u.key)?.id ?? "").filter(Boolean);
  const sources = (await db.siteUiText.findMany({
    where: { siteId: env.siteId, locale: env.defaultLocale, id: { in: ids } },
    select: { id: true, key: true, value: true },
  })) as { id: string; key: string; value: string }[];
  // Retired keys (the code no longer has them) are not offered, so not written either.
  const known = knownUiKeys(env.siteKey);
  const byId = new Map(sources.filter((s) => known.has(s.key)).map((s) => [s.id, s]));
  const own = (await db.siteUiText.findMany({
    where: {
      siteId: env.siteId,
      locale: env.targetLocale,
      key: { in: sources.map((s) => s.key) },
    },
    select: { id: true, key: true, value: true, revision: true },
  })) as { id: string; key: string; value: string; revision: number }[];
  const ownByKey = new Map(own.map((o) => [o.key, o]));
  for (const u of units) {
    const id = parseTranslationUnitKey(u.key)?.id ?? "";
    const src = byId.get(id);
    if (!src) {
      plan.decisions.set(u.key, { status: "not_found", rule: null });
      continue;
    }
    const mine = ownByKey.get(src.key) ?? null;
    const target = u.target !== null && u.target.trim() !== "" ? u.target : null;
    const problem =
      target === null
        ? null
        : (textProblem(target, UI_TEXT_MAX_LENGTH) ??
          (samePlaceholders(src.value, target) ? null : "placeholders"));
    const decision = decideUnit({
      sourceHash: u.sourceHash,
      sourceNow: src.value,
      target,
      problem,
      currentHash: u.currentHash,
      currentNow: mine?.value ?? null,
    });
    plan.decisions.set(u.key, decision);
    if (writes(decision) && target !== null) {
      plan.writes.push({
        key: src.key,
        ownId: mine?.id ?? null,
        revision: mine?.revision ?? null,
        value: target,
        sourceHash: textHash(src.value),
      });
    }
  }
  return plan;
}

const stale = () => new ApiError("CONFLICT_STATE", [{ path: "ui_text", rule: "changed" }]);

export async function applyUi(
  tx: Db,
  a: StaffAccess,
  env: UiEnv,
  plan: UiPlan,
  o: { digest: string; origin: "import" | "ai_draft"; now: Date },
): Promise<number> {
  for (const w of plan.writes) {
    if (w.ownId === null) {
      try {
        await tx.siteUiText.create({
          data: {
            siteId: env.siteId,
            locale: env.targetLocale,
            key: w.key,
            value: w.value,
            sourceHash: w.sourceHash,
            origin: o.origin,
            updatedById: a.userId,
          },
          select: { id: true },
        });
      } catch (e) {
        if ((e as { code?: string }).code === "P2002") throw stale();
        throw e;
      }
      continue;
    }
    const done = await tx.siteUiText.updateMany({
      where: { id: w.ownId, revision: w.revision ?? -1 },
      data: {
        value: w.value,
        sourceHash: w.sourceHash,
        origin: o.origin,
        revision: (w.revision ?? 0) + 1,
        updatedAt: o.now,
        updatedById: a.userId,
      },
    });
    if (done.count !== 1) throw stale();
  }
  if (plan.writes.length) {
    await a.audit(tx, {
      action: "site.ui_texts_imported",
      resourceType: "site_ui_text",
      resourceId: env.siteId,
      siteId: env.siteId,
      permission: "site:manage",
      metadata: {
        locale: env.targetLocale,
        written: plan.writes.length,
        origin: o.origin,
        digest: o.digest,
      },
    });
  }
  return plan.writes.length;
}
