/**
 * ML-ADMIN-C (DP-438): the AI translation of a site's missing texts from Admin > Translations
 * (contracts `admin/ai-translation.ts`, API `src/ai-translation`). The browser drives the run:
 *
 *  1. `plan`: the missing texts of the chosen parts, the texts kept from the AI (personal data,
 *     too long) and the batches;
 *  2. per batch, one after the other: `batches` starts one TRANSLATION operation (AI Center: model,
 *     budget, limits, audit), then `apply` is asked until the operation has ended; its usable
 *     answers are imported as AI drafts (review marks, nothing published).
 *
 * The run keeps its position (`AiRunState`): after a step-up, a stop or a wait that ran out it
 * continues with the same batch and the same operation (the run id makes a repeated batch the same
 * operation; an imported text is never sent again). The position is also kept in the browser's
 * local storage (`saveRun`), so a reload or a reopened tab continues the same run instead of
 * paying for the same batch again. Only after an operation failed or its answer expired is the
 * batch sent as a new operation (new run id, charged again; the screen says so first). Nothing of
 * the AI's text is kept here or in the storage: keys, hashes, counts and the operation id only.
 */
import {
  AI_TRANSLATION_API,
  type AiTranslationApply,
  type AiTranslationBatchStarted,
  type AiTranslationPlan,
  type TranslationPackageType,
} from "@dream/contracts";
import type { Translate } from "./i18n/types";
import { postJson, type StaffCall } from "./staff-client";

/** API rules of this run with their own message (`translationPackages.ai.rules.<rule>`). */
export const AI_TRANSLATION_RULES = [
  "transport_off",
  "task_disabled",
  "task_not_available",
  "model_not_enabled",
  "provider_disabled",
  "no_active_credential",
  "price_missing",
  "input_too_large",
  "output_too_large",
  "op_cost_limit",
  "concurrency_limit",
  "budget_missing",
  "budget_exceeded",
  "source_changed",
  "personal_data",
  "nothing_to_translate",
  "idempotency_conflict",
] as const;
export type AiTranslationRule = (typeof AI_TRANSLATION_RULES)[number];
const isRule = (r: string): r is AiTranslationRule =>
  (AI_TRANSLATION_RULES as readonly string[]).includes(r);

/** Why an answer was not imported, or why a batch failed (`translationPackages.ai.unitRules`). */
export const AI_TRANSLATION_UNIT_RULES = [
  "blank",
  "too_long",
  "placeholders",
  "numbers",
  "codes",
  "terms",
  "links",
  "result_expired",
  "output_invalid",
  "overrun",
] as const;

export const aiRuleMessage = (rule: string, t: Translate): string | undefined =>
  isRule(rule) ? t(`translationPackages.ai.rules.${rule}`) : undefined;

/** A unit's or a failed batch's reason; an unknown rule is shown as its code. */
export function aiUnitReason(rule: string | null, t: Translate): string {
  if (!rule) return "";
  if ((AI_TRANSLATION_UNIT_RULES as readonly string[]).includes(rule)) {
    return t(
      `translationPackages.ai.unitRules.${rule as (typeof AI_TRANSLATION_UNIT_RULES)[number]}`,
    );
  }
  return aiRuleMessage(rule, t) ?? rule;
}

export interface AiRunRequest {
  siteId: string;
  locale: string;
  types: TranslationPackageType[];
}
type BatchRef = AiTranslationPlan["batches"][number];

/** A call's answer; a refusal also names its first rule of this run (if any). */
export type AiCall<T> = StaffCall<T> & { rule?: AiTranslationRule };

export interface AiTranslationApi {
  plan(req: AiRunRequest): Promise<AiCall<AiTranslationPlan>>;
  batch(
    req: AiRunRequest & { units: BatchRef["units"]; runId: string },
  ): Promise<AiCall<AiTranslationBatchStarted>>;
  apply(
    req: AiRunRequest & { operationId: string; units: BatchRef["units"] },
  ): Promise<AiCall<AiTranslationApply>>;
  wait(ms: number): Promise<void>;
}

async function post<T>(step: "plan" | "batches" | "apply", body: unknown): Promise<AiCall<T>> {
  let rule: AiTranslationRule | undefined;
  const res = await postJson<T>(`${AI_TRANSLATION_API}/${step}`, body, (r, t) => {
    if (!rule && isRule(r)) rule = r;
    return aiRuleMessage(r, t);
  });
  return res.ok || !rule ? res : { ...res, rule };
}

export const aiTranslationApi: AiTranslationApi = {
  plan: (req) => post("plan", req),
  batch: (req) => post("batches", req),
  apply: (req) => post("apply", req),
  wait: (ms) => new Promise((r) => setTimeout(r, ms)),
};

/** A new run id (the API accepts 8–40 of [A-Za-z0-9-]). */
export function newRunId(): string {
  const c = globalThis.crypto;
  return c?.randomUUID
    ? c.randomUUID()
    : `run-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export const POLL_MS = 1500;
/** About three minutes per batch; then the run pauses and can continue. */
export const POLL_LIMIT = 120;

export interface AiRunTotals {
  imported: number;
  /** Batches whose operation failed or whose answer expired (each one charged). */
  failedBatches: number;
  rejected: number;
  noAnswer: number;
  /** source changed, translated meanwhile, unchanged, not imported. */
  other: number;
  costMicros: bigint;
}
export interface AiRunState {
  runId: string;
  plan: AiTranslationPlan;
  /** The batch the run is at (= the number of finished batches). */
  next: number;
  /** The operation of batch `next`, once started. */
  operationId: string | null;
  totals: AiRunTotals;
  /** Every answered unit that was not imported, with its reason. */
  problems: AiTranslationApply["units"];
  /** The batch `next` is sent again as a new operation (its operation failed or expired). */
  retry: boolean;
}

export function newRun(plan: AiTranslationPlan, runId = newRunId()): AiRunState {
  return {
    runId,
    plan,
    next: 0,
    operationId: null,
    totals: { imported: 0, failedBatches: 0, rejected: 0, noAnswer: 0, other: 0, costMicros: 0n },
    problems: [],
    retry: false,
  };
}

export type AiRunEnd =
  | { kind: "done" }
  | { kind: "stepUp" }
  | { kind: "stopped" }
  | { kind: "waiting" }
  | { kind: "error"; message: string };

function addResult(state: AiRunState, res: AiTranslationApply): void {
  if (res.costMicros) state.totals.costMicros += BigInt(res.costMicros);
  for (const u of res.units) {
    // imported_before: imported by an apply of this answer whose response never arrived.
    if (u.outcome === "imported" || u.outcome === "imported_before") state.totals.imported += 1;
    else {
      if (u.outcome === "rejected") state.totals.rejected += 1;
      else if (u.outcome === "no_answer") state.totals.noAnswer += 1;
      else state.totals.other += 1;
      state.problems.push(u);
    }
  }
}

/**
 * Runs the batches from `state.next` on, one at a time; `state` is updated in place and handed
 * to `progress` after each step. Ends at the last batch, at a step-up (the same call is repeated
 * when continued), at `stop()`, when a batch's answer is not there after `POLL_LIMIT` asks, or at
 * a refusal (budget, transport, a changed source: the message says what to do).
 */
export async function runAiTranslation(
  api: AiTranslationApi,
  req: AiRunRequest,
  state: AiRunState,
  progress: (s: AiRunState) => void,
  stop: () => boolean,
  t: Translate,
): Promise<AiRunEnd> {
  while (state.next < state.plan.batches.length) {
    if (stop()) return { kind: "stopped" };
    const batch = state.plan.batches[state.next] as BatchRef;
    if (!state.operationId) {
      if (state.retry) {
        // The same batch under the old run id is the old (failed or expired) operation.
        state.runId = newRunId();
        state.retry = false;
      }
      const started = await api.batch({ ...req, units: batch.units, runId: state.runId });
      if (!started.ok) {
        if (started.stepUp) return { kind: "stepUp" };
        if (started.rule === "nothing_to_translate") {
          state.next += 1; // translated meanwhile: nothing to send
          progress(state);
          continue;
        }
        return { kind: "error", message: started.message };
      }
      state.operationId = started.data.operationId;
      progress(state);
    }
    let answered = false;
    for (let i = 0; i < POLL_LIMIT; i += 1) {
      if (i > 0) {
        if (stop()) return { kind: "stopped" };
        await api.wait(POLL_MS);
      }
      const res = await api.apply({ ...req, operationId: state.operationId, units: batch.units });
      if (!res.ok) {
        if (res.stepUp) return { kind: "stepUp" };
        return { kind: "error", message: res.message };
      }
      if (res.data.state === "pending") continue;
      if (res.data.state === "failed") {
        if (res.data.costMicros) state.totals.costMicros += BigInt(res.data.costMicros);
        state.totals.failedBatches += 1;
        state.operationId = null;
        state.retry = true;
        progress(state);
        return {
          kind: "error",
          message: t("translationPackages.ai.batchFailed", {
            batch: state.next + 1,
            reason: aiUnitReason(res.data.rule, t),
          }),
        };
      }
      addResult(state, res.data);
      answered = true;
      break;
    }
    if (!answered) return { kind: "waiting" };
    state.next += 1;
    state.operationId = null;
    progress(state);
  }
  return { kind: "done" };
}

// --- the run kept in the browser ------------------------------------------------------------------

const STORE_PREFIX = "dp-ai-translation:";
const STORE_VERSION = 1;
/** A kept run older than this is dropped (its answers expired long ago). */
export const RUN_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_KEPT_PROBLEMS = 300;

/** One run per user, site, target language and parts. */
export function runStoreKey(userId: string, req: AiRunRequest): string {
  return `${STORE_PREFIX}${userId}:${req.siteId}:${req.locale}:${[...req.types].sort().join(",")}`;
}

interface StoredRun {
  v: number;
  savedAt: number;
  state: Omit<AiRunState, "totals"> & {
    totals: Omit<AiRunTotals, "costMicros"> & { costMicros: string };
  };
}

type Storage = Pick<globalThis.Storage, "getItem" | "setItem" | "removeItem">;
function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** Keeps the run's position (no AI text); a full or blocked storage is ignored. */
export function saveRun(key: string, state: AiRunState, now = Date.now(), store = storage()): void {
  if (!store) return;
  const kept: StoredRun = {
    v: STORE_VERSION,
    savedAt: now,
    state: {
      ...state,
      problems: state.problems.slice(0, MAX_KEPT_PROBLEMS),
      totals: { ...state.totals, costMicros: state.totals.costMicros.toString() },
    },
  };
  try {
    store.setItem(key, JSON.stringify(kept));
  } catch {
    /* storage full or blocked: the run still works, only a reload loses its position */
  }
}

/** The kept run as stored (a string, so a screen can subscribe to it), or null. */
export function keptRunRaw(key: string, store = storage()): string | null {
  try {
    return store?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** A stored run, if it is readable, of this version and not older than `RUN_KEEP_MS`. */
export function parseRun(raw: string | null, now = Date.now()): AiRunState | null {
  if (!raw) return null;
  try {
    const kept = JSON.parse(raw) as StoredRun;
    if (kept.v !== STORE_VERSION || now - kept.savedAt > RUN_KEEP_MS) return null;
    const s = kept.state;
    if (!/^[A-Za-z0-9-]{8,40}$/.test(s.runId) || !Array.isArray(s.plan?.batches)) return null;
    return { ...s, totals: { ...s.totals, costMicros: BigInt(s.totals.costMicros) } };
  } catch {
    return null;
  }
}

/** The kept run of `key`; an unreadable or too old one is removed. */
export function loadRun(key: string, now = Date.now(), store = storage()): AiRunState | null {
  const raw = keptRunRaw(key, store);
  const run = parseRun(raw, now);
  if (raw && !run) clearRun(key, store);
  return run;
}

/** Notifies when another tab changes a kept run (the `storage` event). */
export function subscribeRuns(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  window.addEventListener("storage", onChange);
  return () => window.removeEventListener("storage", onChange);
}

export function clearRun(key: string, store = storage()): void {
  try {
    store?.removeItem(key);
  } catch {
    /* ignored */
  }
}
