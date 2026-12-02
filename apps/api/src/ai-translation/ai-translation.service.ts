/**
 * ML-ADMIN-C (DP-438): AI translation of a site's missing texts, between the ML-13 translation
 * packages and the shared AI operation service (ADR-030 D8, ADR-028 D13; @dream/contracts
 * ai-translation.ts).
 *
 * It lives outside src/ai on purpose: src/ai may not touch content (ESLint), and every AI answer is
 * a draft that a person applies. All three steps run in the person's own request, with their own
 * permissions: `plan` exports the package and lists the units without a translation, `batch`
 * starts one TRANSLATION operation for a batch of them, `apply` takes the finished operation's
 * answer (held by the AI service for 15 minutes, for its actor only), checks each text and imports
 * the usable ones as `ai_draft` (review marks, never approved, never published). Nothing of the
 * AI's text is stored here; the operations themselves (cost, status, audit) are the AI service's.
 *
 * Only units WITHOUT a translation are sent: an existing translation (a person's or an earlier AI
 * draft) is never overwritten by this path. A repeated run finds the translated units and sends
 * nothing; a batch sent twice with the same run id is the same operation (idempotency key).
 */
import { createHash } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import {
  AI_TRANSLATION_BATCH_CHARS,
  AI_TRANSLATION_INPUT_FORMAT,
  AI_TRANSLATION_INPUT_VERSION,
  AiTranslationApplyRequestSchema,
  AiTranslationBatchRequestSchema,
  AiTranslationPlanRequestSchema,
  aiTranslationBatches,
  aiTranslationInputText,
  aiTranslationProblem,
  parseAiTranslationOutput,
  parseTranslationUnitKey,
  type AiTranslationApply,
  type AiTranslationBatchStarted,
  type AiTranslationPlan,
  type TranslationPackage,
  type TranslationPackageType,
  type TranslationUnit,
} from "@dream/contracts";
import { AiOperationsService } from "../ai/operations.service.js";
import { personalDataIn } from "../ai/engine/input-policy.js";
import { unitRef } from "./unit-ref.js";
import { ApiError, parseBody } from "../iam/http/api-error.js";
import type { RequestContext } from "../iam/http/request-context.js";
import { TranslationPackagesService } from "../translation-packages/translation-packages.service.js";

type Apply = AiTranslationApply["units"][number];
const PENDING = new Set(["RESERVED", "IN_FLIGHT"]);

@Injectable()
export class AiTranslationService {
  constructor(
    @Inject(TranslationPackagesService) private readonly packages: TranslationPackagesService,
    @Inject(AiOperationsService) private readonly ai: AiOperationsService,
  ) {}

  private exportOf(
    ctx: RequestContext,
    siteId: string,
    locale: string,
    types: readonly TranslationPackageType[],
  ): Promise<TranslationPackage> {
    return this.packages.exportPackage(ctx, { siteId, locale, types: types.join(",") });
  }

  /** The missing units of a site and language, the ones kept from the AI and the batches. */
  async plan(ctx: RequestContext, body: unknown): Promise<AiTranslationPlan> {
    const req = parseBody(AiTranslationPlanRequestSchema, body);
    const pkg = await this.exportOf(ctx, req.siteId, req.locale, req.types);
    const missing = pkg.units.filter((u) => u.current === null);
    const excluded: AiTranslationPlan["excluded"] = [];
    const selected: TranslationUnit[] = [];
    for (const u of missing) {
      // Personal data is never sent (task data policy "none"); such a text stays for a person. The
      // context goes out with the text, so it is checked as well (the AI layer checks the input).
      if (personalDataIn(u.source) || personalDataIn(u.context.slice(0, 400)))
        excluded.push({ key: u.key, rule: "personal_data", context: u.context });
      else if (u.source.length > AI_TRANSLATION_BATCH_CHARS)
        excluded.push({ key: u.key, rule: "too_long", context: u.context });
      else selected.push(u);
    }
    const batches = aiTranslationBatches(selected).map((b) => ({
      units: b.map((u) => ({ key: u.key, sourceHash: u.sourceHash })),
      chars: b.reduce((n, u) => n + u.source.length, 0),
    }));
    // What the import will need (the dry run names the missing edit permissions).
    const dry = await this.packages.dryRun(ctx, { package: pkg });
    return {
      siteId: req.siteId,
      sourceLocale: pkg.sourceLocale,
      targetLocale: pkg.targetLocale,
      types: req.types,
      totals: {
        units: pkg.units.length,
        missing: missing.length,
        selected: selected.length,
        excluded: excluded.length,
      },
      excluded,
      batches,
      missingPermissions: dry.missingPermissions,
    };
  }

  /** Starts the TRANSLATION operation of one batch (still missing, sources unchanged). */
  async batch(ctx: RequestContext, body: unknown): Promise<AiTranslationBatchStarted> {
    const req = parseBody(AiTranslationBatchRequestSchema, body);
    const pkg = await this.exportOf(ctx, req.siteId, req.locale, req.types);
    const byKey = new Map(pkg.units.map((u) => [u.key, u]));
    const units: { ref: string; unit: TranslationUnit }[] = [];
    for (const ref of req.units) {
      const u = byKey.get(ref.key);
      if (!u || u.sourceHash !== ref.sourceHash) {
        throw new ApiError("CONFLICT_STATE", [{ path: "units", rule: "source_changed" }]);
      }
      if (u.current !== null) continue; // translated meanwhile: not sent again
      if (personalDataIn(u.source) || personalDataIn(u.context.slice(0, 400))) {
        throw new ApiError("VALIDATION_FAILED", [{ path: "units", rule: "personal_data" }]);
      }
      // The id sent is a hash of the key, not the key (CMS keys look like e-mail addresses to the
      // AI layer's input check, and stay inside the platform); apply maps it back.
      units.push({ ref: unitRef(u.key), unit: u });
    }
    if (units.length === 0) {
      throw new ApiError("CONFLICT_STATE", [{ path: "units", rule: "nothing_to_translate" }]);
    }
    const input = aiTranslationInputText({
      format: AI_TRANSLATION_INPUT_FORMAT,
      version: AI_TRANSLATION_INPUT_VERSION,
      sourceLocale: pkg.sourceLocale,
      targetLocale: pkg.targetLocale,
      units: units.map(({ ref, unit: u }) => ({
        id: ref,
        text: u.source,
        maxLength: u.maxLength,
        context: u.context.slice(0, 400),
      })),
    });
    const digest = createHash("sha256")
      .update(units.map(({ unit: u }) => `${u.key}=${u.sourceHash}`).join("\n"))
      .digest("hex")
      .slice(0, 40);
    const run = (idempotencyKey: string) =>
      this.ai.run(ctx, { task: "TRANSLATION", siteId: req.siteId, input, idempotencyKey });
    // The first send of a batch's content is keyed by the content only: a new run of the same
    // texts (another tab or browser, cleared storage) gets the same operation while it runs or its
    // answer is held, and pays nothing twice. Only when that answer is gone (expired after 15
    // minutes, failed, cancelled) is the batch sent again, keyed by the run (a repeated request of
    // that run is again the same operation).
    const first = await run(`tr:${digest}`);
    if (!first.existing) return first;
    if (PENDING.has(first.status)) return first;
    if (first.status === "SUCCEEDED" && (await this.ai.get(ctx, first.operationId)).result) {
      return first;
    }
    return run(`tr:${req.runId}:${digest}`);
  }

  /** Checks a finished batch's answer and imports the usable texts as AI drafts. */
  async apply(ctx: RequestContext, body: unknown): Promise<AiTranslationApply> {
    const req = parseBody(AiTranslationApplyRequestSchema, body);
    const op = await this.ai.get(ctx, req.operationId);
    if (!op.own || op.operation.task !== "TRANSLATION") throw new ApiError("NOT_FOUND");
    const base = {
      operationStatus: op.operation.status,
      costMicros: op.operation.actualMicros ?? null,
    };
    if (PENDING.has(op.operation.status)) {
      return { ...base, state: "pending", rule: null, units: [], imported: 0 };
    }
    if (op.operation.status !== "SUCCEEDED") {
      return {
        ...base,
        state: "failed",
        rule: op.operation.errorCode ?? op.operation.status.toLowerCase(),
        units: [],
        imported: 0,
      };
    }
    if (!op.result) {
      // The answer is gone (15 minutes). If every text of the batch is translated by now (often by
      // an apply of this answer whose response was lost), nothing is missing: no failed batch and
      // no charged resend.
      const now = await this.exportOf(ctx, req.siteId, req.locale, req.types);
      const have = new Map(now.units.map((u) => [u.key, u.current !== null]));
      if (req.units.every((r) => have.get(r.key) === true)) {
        return {
          ...base,
          state: "applied",
          rule: null,
          units: req.units.map((r) => ({
            key: r.key,
            outcome: "translated_meanwhile" as const,
            rule: null,
            importStatus: null,
          })),
          imported: 0,
        };
      }
      return { ...base, state: "failed", rule: "result_expired", units: [], imported: 0 };
    }
    const answer = parseAiTranslationOutput(op.result.text);
    if (!answer)
      return { ...base, state: "failed", rule: "output_invalid", units: [], imported: 0 };
    // Answer ids are hashes of the asked keys (unitRef); unknown ids are ignored.
    const keyOf = new Map(req.units.map((u) => [unitRef(u.key), u.key]));
    const texts = new Map(
      answer.units.flatMap((u) => {
        const key = keyOf.get(u.id);
        return key === undefined ? [] : [[key, u.text] as const];
      }),
    );

    const pkg = await this.exportOf(ctx, req.siteId, req.locale, req.types);
    const byKey = new Map(pkg.units.map((u) => [u.key, u]));
    const results = new Map<string, Apply>();
    const targets = new Map<string, string>();
    for (const ref of req.units) {
      const u = byKey.get(ref.key);
      const done = (outcome: Apply["outcome"], rule: string | null = null) =>
        results.set(ref.key, { key: ref.key, outcome, rule, importStatus: null });
      if (!u || u.sourceHash !== ref.sourceHash) done("source_changed");
      // Imported by an earlier apply of this answer whose response was lost: not a new text.
      else if (u.current !== null && u.current === texts.get(ref.key)) done("imported_before");
      else if (u.current !== null) done("translated_meanwhile");
      else if (!texts.has(ref.key)) done("no_answer");
      else {
        const text = texts.get(ref.key) as string;
        const problem = aiTranslationProblem(u.source, text, u.maxLength);
        if (problem) done("rejected", problem);
        else targets.set(ref.key, text);
      }
    }
    let imported = 0;
    if (targets.size > 0) {
      const groups = new Set(
        [...targets.keys()]
          .map((k) => parseTranslationUnitKey(k))
          .filter((k) => k?.kind === "cms")
          .map((k) => k?.id),
      );
      const report = await this.packages.importPackage(ctx, {
        origin: "ai_draft",
        package: {
          ...pkg,
          pages: pkg.pages.filter((p) => groups.has(p.groupId)),
          units: pkg.units
            .filter((u) => targets.has(u.key))
            .map((u) => ({ ...u, target: targets.get(u.key) ?? null })),
        },
      });
      const status = new Map(report.units.map((u) => [u.key, u]));
      for (const key of targets.keys()) {
        const s = status.get(key);
        const ok = s?.status === "create" || s?.status === "update";
        if (ok) imported += 1;
        results.set(key, {
          key,
          outcome: ok ? "imported" : s?.status === "unchanged" ? "unchanged" : "not_imported",
          rule: ok || s?.status === "unchanged" ? null : (s?.rule ?? s?.status ?? "missing"),
          importStatus: s?.status ?? null,
        });
      }
    }
    return {
      ...base,
      state: "applied",
      rule: null,
      units: req.units.map((r) => results.get(r.key) as Apply),
      imported,
    };
  }
}
