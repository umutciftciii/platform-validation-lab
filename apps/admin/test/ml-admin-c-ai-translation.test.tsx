// ML-ADMIN-C (DP-438): AI translation of missing texts on Admin > Translations.
//   1. lib/ai-translation-client.ts — the run: batches one after the other, an answer asked for
//      until the operation ended, step-up and stop continue with the same batch and operation, a
//      batch translated meanwhile is skipped, a failed batch stops with its reason, totals and cost;
//   2. the client's contract paths and bodies, refusals by their rule (EN/TR);
//   3. the panel and the page: only with AI on and ai:invoke; blockers link to the AI Center;
//   4. drift guards: every rule and outcome of the contract and the API has a message.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  AI_TRANSLATION_API,
  AI_TRANSLATION_EXCLUDE_RULES,
  AI_TRANSLATION_UNIT_OUTCOMES,
  AiTranslationApplySchema,
  errorBody,
  type AiTranslationApply,
  type AiTranslationPlan,
} from "@dream/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocaleProvider } from "../components/i18n/locale-provider";
import type { AdminLocale } from "../lib/i18n/config";
import { createTranslator } from "../lib/i18n/translate";
import { BV_ID, BV_LOCALES } from "./support/translation-fixtures";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ui = vi.hoisted(() => ({ locale: "en" as AdminLocale }));
const reads = new Map<string, unknown>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (name === "dp-admin-locale" ? { value: ui.locale } : undefined),
    has: () => false,
  }),
  headers: async () => new Headers(),
}));
vi.mock("../lib/server-api", () => ({
  serverRead: async (p: string, schema: { parse(v: unknown): unknown }) =>
    reads.has(p)
      ? { ok: true, data: schema.parse(reads.get(p)) }
      : { ok: false, status: 404, code: "NOT_FOUND" },
}));
const USER = "0190f0a0-0000-7000-8000-0000000000b1";
vi.mock("../lib/server-session", () => ({
  requireStaffSession: async () => ({ user: { id: "0190f0a0-0000-7000-8000-0000000000b1" } }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
}));

const lib = await import("../lib/ai-translation-client");
const pageModule = await import("../app/(console)/translations/page");
const { AiTranslationPanel } = await import("../components/translations/ai-translation-panel");
const EN = createTranslator("en");
const TR = createTranslator("tr");
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replaceAll("&#x27;", "'")
    .replace(/\s+/g, " ");

const H = "a".repeat(64);
const u = (n: number) => ({
  key: `ui:0190f0a0-0000-7000-8000-00000000000${n}:value`,
  sourceHash: H,
});
const PLAN: AiTranslationPlan = {
  siteId: BV_ID,
  sourceLocale: "en",
  targetLocale: "de",
  types: ["ui"],
  totals: { units: 4, missing: 4, selected: 3, excluded: 1 },
  excluded: [{ key: u(9).key, rule: "personal_data", context: "Contact e-mail" }],
  batches: [
    { units: [u(1), u(2)], chars: 20 },
    { units: [u(3)], chars: 10 },
  ],
  missingPermissions: [],
};
const REQ = { siteId: BV_ID, locale: "de", types: ["ui" as const] };
const OP1 = "0190f0a0-0000-7000-8000-0000000000a1";
const OP2 = "0190f0a0-0000-7000-8000-0000000000a2";
const applied = (units: AiTranslationApply["units"], cost = "100"): AiTranslationApply =>
  AiTranslationApplySchema.parse({
    state: "applied",
    operationStatus: "SUCCEEDED",
    rule: null,
    costMicros: cost,
    units,
    imported: units.filter((x) => x.outcome === "imported").length,
  });
const pending: AiTranslationApply = {
  state: "pending",
  operationStatus: "IN_FLIGHT",
  rule: null,
  costMicros: null,
  units: [],
  imported: 0,
};
const ok = <T,>(data: T) => ({ ok: true as const, data });
const refused = (
  message: string,
  extra: { stepUp?: boolean; rule?: string; status?: number } = {},
) => ({
  ok: false as const,
  status: extra.status ?? 409,
  message,
  stepUp: extra.stepUp ?? false,
  ...(extra.rule ? { rule: extra.rule as never } : {}),
});

/** A scripted API: answers in order per step, records every call. */
function scripted(script: { batch: unknown[]; apply: unknown[] }) {
  const calls: { step: string; body: Record<string, unknown> }[] = [];
  const api = {
    plan: async () => ok(PLAN),
    batch: async (body: object) => {
      calls.push({ step: "batch", body: body as Record<string, unknown> });
      return script.batch.shift() as never;
    },
    apply: async (body: object) => {
      calls.push({ step: "apply", body: body as Record<string, unknown> });
      return script.apply.shift() as never;
    },
    wait: async () => undefined,
  };
  return { api, calls };
}

describe("the run", () => {
  it("sends the batches one after the other, asks until each answer is there, adds totals and cost", async () => {
    const { api, calls } = scripted({
      batch: [
        ok({ operationId: OP1, status: "RESERVED", existing: false }),
        ok({ operationId: OP2, status: "RESERVED", existing: false }),
      ],
      apply: [
        ok(pending),
        ok(
          applied([
            { key: u(1).key, outcome: "imported", rule: null, importStatus: "create" },
            { key: u(2).key, outcome: "rejected", rule: "numbers", importStatus: null },
          ]),
        ),
        ok(
          applied([{ key: u(3).key, outcome: "no_answer", rule: null, importStatus: null }], "50"),
        ),
      ],
    });
    const state = lib.newRun(PLAN, "run-test-0001");
    const seen: number[] = [];
    const end = await lib.runAiTranslation(
      api,
      REQ,
      state,
      (s) => seen.push(s.next),
      () => false,
      EN,
    );
    expect(end).toEqual({ kind: "done" });
    expect(calls.map((c) => c.step)).toEqual(["batch", "apply", "apply", "batch", "apply"]);
    expect(calls[0]!.body).toEqual({ ...REQ, units: [u(1), u(2)], runId: "run-test-0001" });
    expect(calls[1]!.body).toEqual({ ...REQ, operationId: OP1, units: [u(1), u(2)] });
    expect(state.totals).toEqual({
      imported: 1,
      failedBatches: 0,
      rejected: 1,
      noAnswer: 1,
      other: 0,
      costMicros: 150n,
    });
    expect(state.problems.map((p) => p.outcome)).toEqual(["rejected", "no_answer"]);
    expect(state.next).toBe(2);
    expect(seen.at(-1)).toBe(2);
  });

  it("texts imported by an apply whose response was lost count as imported, not as problems", async () => {
    const { api } = scripted({
      batch: [
        ok({ operationId: OP1, status: "SUCCEEDED", existing: true }),
        ok({ operationId: OP2, status: "RESERVED", existing: false }),
      ],
      apply: [
        ok(
          applied([
            { key: u(1).key, outcome: "imported_before", rule: null, importStatus: null },
            { key: u(2).key, outcome: "imported_before", rule: null, importStatus: null },
          ]),
        ),
        ok(applied([{ key: u(3).key, outcome: "imported", rule: null, importStatus: "create" }])),
      ],
    });
    const state = lib.newRun(PLAN, "run-test-0003");
    const end = await lib.runAiTranslation(
      api,
      REQ,
      state,
      () => undefined,
      () => false,
      EN,
    );
    expect(end).toEqual({ kind: "done" });
    expect(state.totals.imported).toBe(3);
    expect(state.problems).toEqual([]);
  });

  it("a step-up pauses the run; continuing repeats the same call with the same operation", async () => {
    const { api, calls } = scripted({
      batch: [ok({ operationId: OP1, status: "RESERVED", existing: false })],
      apply: [refused("step-up", { stepUp: true, status: 401 })],
    });
    const state = lib.newRun({ ...PLAN, batches: [PLAN.batches[0]!] }, "run-test-0002");
    expect(
      await lib.runAiTranslation(
        api,
        REQ,
        state,
        () => undefined,
        () => false,
        EN,
      ),
    ).toEqual({
      kind: "stepUp",
    });
    expect(state.operationId).toBe(OP1);
    expect(calls.map((c) => c.step)).toEqual(["batch", "apply"]);
    const again = scripted({
      batch: [],
      apply: [
        ok(applied([{ key: u(1).key, outcome: "imported", rule: null, importStatus: "create" }])),
      ],
    });
    expect(
      await lib.runAiTranslation(
        again.api,
        REQ,
        state,
        () => undefined,
        () => false,
        EN,
      ),
    ).toEqual({ kind: "done" });
    expect(again.calls.map((c) => c.step)).toEqual(["apply"]);
    expect(again.calls[0]!.body.operationId).toBe(OP1);
  });

  it("a batch translated meanwhile is skipped; a refusal stops with its message", async () => {
    const { api } = scripted({
      batch: [
        refused(EN("translationPackages.ai.rules.nothing_to_translate"), {
          rule: "nothing_to_translate",
        }),
        refused(EN("translationPackages.ai.rules.budget_exceeded"), { rule: "budget_exceeded" }),
      ],
      apply: [],
    });
    const state = lib.newRun(PLAN);
    const end = await lib.runAiTranslation(
      api,
      REQ,
      state,
      () => undefined,
      () => false,
      EN,
    );
    expect(end).toEqual({
      kind: "error",
      message: EN("translationPackages.ai.rules.budget_exceeded"),
    });
    expect(state.next).toBe(1);
  });

  it("a failed operation stops the run with the batch and its reason; its cost is counted", async () => {
    const { api } = scripted({
      batch: [ok({ operationId: OP1, status: "RESERVED", existing: false })],
      apply: [
        ok({
          ...pending,
          state: "failed",
          operationStatus: "SUCCEEDED",
          rule: "output_invalid",
          costMicros: "30",
        }),
      ],
    });
    const state = lib.newRun(PLAN);
    const end = await lib.runAiTranslation(
      api,
      REQ,
      state,
      () => undefined,
      () => false,
      TR,
    );
    expect(end).toEqual({
      kind: "error",
      message: TR("translationPackages.ai.batchFailed", {
        batch: 1,
        reason: TR("translationPackages.ai.unitRules.output_invalid"),
      }),
    });
    expect(state.totals.costMicros).toBe(30n);
    expect(state.operationId).toBeNull();
  });

  it("stops between asks when asked to; an answer that never comes pauses as 'waiting'", async () => {
    let stop = false;
    const { api } = scripted({
      batch: [ok({ operationId: OP1, status: "RESERVED", existing: false })],
      apply: Array.from({ length: lib.POLL_LIMIT }, () => ok(pending)),
    });
    api.wait = async () => {
      stop = true;
    };
    const state = lib.newRun(PLAN);
    expect(
      await lib.runAiTranslation(
        api,
        REQ,
        state,
        () => undefined,
        () => stop,
        EN,
      ),
    ).toEqual({ kind: "stopped" });
    expect(state.operationId).toBe(OP1);
    const slow = scripted({
      batch: [],
      apply: Array.from({ length: lib.POLL_LIMIT }, () => ok(pending)),
    });
    expect(
      await lib.runAiTranslation(
        slow.api,
        REQ,
        state,
        () => undefined,
        () => false,
        EN,
      ),
    ).toEqual({ kind: "waiting" });
    expect(slow.calls).toHaveLength(lib.POLL_LIMIT);
  });

  it("a failed or expired batch is counted and sent again only under a new run id", async () => {
    const { api, calls } = scripted({
      batch: [
        ok({ operationId: OP1, status: "RESERVED", existing: false }),
        ok({ operationId: OP2, status: "RESERVED", existing: false }),
      ],
      apply: [
        ok({
          ...pending,
          state: "failed",
          operationStatus: "SUCCEEDED",
          rule: "result_expired",
          costMicros: "40",
        }),
        ok(
          applied(
            [{ key: u(3).key, outcome: "imported", rule: null, importStatus: "create" }],
            "40",
          ),
        ),
      ],
    });
    const plan = { ...PLAN, batches: [PLAN.batches[1]!] };
    const state = lib.newRun(plan, "run-test-0004");
    expect(
      (
        await lib.runAiTranslation(
          api,
          REQ,
          state,
          () => undefined,
          () => false,
          EN,
        )
      ).kind,
    ).toBe("error");
    expect(state).toMatchObject({
      retry: true,
      runId: "run-test-0004",
      next: 0,
      operationId: null,
    });
    expect(state.totals).toMatchObject({ failedBatches: 1, costMicros: 40n });
    // Continue: the same batch under the old run id would be the expired operation again.
    expect(
      await lib.runAiTranslation(
        api,
        REQ,
        state,
        () => undefined,
        () => false,
        EN,
      ),
    ).toEqual({ kind: "done" });
    const runIds = calls.filter((c) => c.step === "batch").map((c) => c.body.runId);
    expect(runIds[0]).toBe("run-test-0004");
    expect(runIds[1]).not.toBe("run-test-0004");
    expect(state).toMatchObject({ retry: false, next: 1 });
    expect(state.totals).toMatchObject({ imported: 1, failedBatches: 1, costMicros: 80n });
  });

  it("keeps the run in the browser: a reload continues the same run id and operation, no AI text", () => {
    const mem = new Map<string, string>();
    const store = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
      removeItem: (k: string) => void mem.delete(k),
    };
    const key = lib.runStoreKey(USER, { ...REQ, types: ["ui", "cms"] });
    expect(key).toBe(`dp-ai-translation:${USER}:${BV_ID}:de:cms,ui`);
    const state = lib.newRun(PLAN, "run-test-0005");
    state.operationId = OP1;
    state.totals.costMicros = 123n;
    lib.saveRun(key, state, 1000, store);
    const raw = mem.get(key)!;
    expect(raw).not.toContain("[de]");
    const back = lib.loadRun(key, 2000, store);
    expect(back).toMatchObject({ runId: "run-test-0005", operationId: OP1, next: 0 });
    expect(back?.totals.costMicros).toBe(123n);
    // Too old, another version or broken: dropped.
    expect(lib.loadRun(key, 1000 + lib.RUN_KEEP_MS + 1, store)).toBeNull();
    expect(mem.has(key)).toBe(false);
    mem.set(key, "{broken");
    expect(lib.loadRun(key, 2000, store)).toBeNull();
    lib.saveRun(key, state, 1000, store);
    lib.clearRun(key, store);
    expect(mem.size).toBe(0);
    // Another user's run is another key.
    expect(lib.runStoreKey("other", REQ)).not.toBe(lib.runStoreKey(USER, REQ));
  });

  it("a new run id each time, in the API's format", () => {
    const a = lib.newRunId();
    expect(a).toMatch(/^[A-Za-z0-9-]{8,40}$/);
    expect(lib.newRunId()).not.toBe(a);
  });
});

describe("client calls", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("POSTs to the contract's paths; a refusal carries its rule and message (EN/TR)", async () => {
    const seen: { url: string; body: unknown }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      seen.push({ url, body: JSON.parse(init.body as string) });
      return new Response(
        JSON.stringify(
          errorBody("CONFLICT_STATE", "r1", [{ path: "(root)", rule: "task_disabled" }]),
        ),
        { status: 409, headers: { "content-type": "application/json" } },
      );
    });
    const r = await lib.aiTranslationApi.plan(REQ);
    expect(seen[0]).toEqual({ url: `${AI_TRANSLATION_API}/plan`, body: REQ });
    expect(r).toMatchObject({
      ok: false,
      rule: "task_disabled",
      message: EN("translationPackages.ai.rules.task_disabled"),
    });
    await lib.aiTranslationApi.batch({ ...REQ, units: [u(1)], runId: "run-test-0003" });
    await lib.aiTranslationApi.apply({ ...REQ, operationId: OP1, units: [u(1)] });
    expect(seen.map((s) => s.url)).toEqual([
      `${AI_TRANSLATION_API}/plan`,
      `${AI_TRANSLATION_API}/batches`,
      `${AI_TRANSLATION_API}/apply`,
    ]);
    expect(lib.aiRuleMessage("budget_exceeded", TR)).toBe(
      "AI bütçesi tükendi. Başka bir şey gönderilmiyor.",
    );
    expect(lib.aiUnitReason("something_new", EN)).toBe("something_new");
  });
});

// --- the panel and the page ---------------------------------------------------------------------

const SITE = {
  id: BV_ID,
  key: "BV" as const,
  name: "Dream Petroleum BV",
  sourceLocale: "en",
  targets: [{ locale: "de", public: false }],
  read: { cms: true, catalog: true, ui: true, legal: false },
};
const panel = (callsPossible: boolean, locale: AdminLocale = "en") =>
  renderToStaticMarkup(
    <LocaleProvider locale={locale}>
      <AiTranslationPanel
        sites={[SITE]}
        readiness={{ callsPossible, blockers: callsPossible ? [] : ["no_enabled_task"] }}
        userId={USER}
      />
    </LocaleProvider>,
  );

describe("the panel", () => {
  it("offers site, target language, the readable parts (interface texts ticked) and the check", () => {
    const html = panel(true);
    const t = text(html);
    expect(t).toContain(EN("translationPackages.ai.title"));
    expect(t).toContain(EN("translationPackages.ai.intro"));
    expect(html).toContain(`<option value="${BV_ID}" selected="">Dream Petroleum BV</option>`);
    expect(t).toContain(`DE · ${EN("translationPackages.ai.notPublic")}`);
    expect((html.match(/type="checkbox"/g) ?? []).length).toBe(3);
    expect(html.match(/<input type="checkbox" checked=""/g)).toHaveLength(1);
    expect(t).toContain(EN("translationPackages.ai.check"));
    expect(t).not.toContain(EN("translationPackages.ai.notReady"));
  });

  it("not ready: names what the AI Center misses and links to it", () => {
    const html = panel(false);
    expect(text(html)).toContain(EN("translationPackages.ai.notReady"));
    expect(text(html)).toContain(EN("ai.blockers.no_enabled_task"));
    expect(html).toContain('href="/ai"');
  });

  it("is Turkish in a Turkish console", () => {
    const t = text(panel(false, "tr"));
    for (const s of [
      "Eksik metinleri AI ile çevir",
      "Eksik metinleri bul",
      "AI Merkezi'ni aç",
      "Hedef dil",
    ]) {
      expect(t).toContain(s);
    }
    expect(t).not.toContain("Find missing texts");
  });

  it("nothing is rendered without a site that has a target language", () => {
    const html = renderToStaticMarkup(
      <LocaleProvider locale="en">
        <AiTranslationPanel
          sites={[{ ...SITE, targets: [] }]}
          readiness={{ callsPossible: true, blockers: [] }}
          userId={USER}
        />
      </LocaleProvider>,
    );
    expect(html).toBe("");
  });
});

describe("the page", () => {
  const OVERVIEW = "/api/v1/admin/ai/overview";
  const overview = (invoke: boolean) => ({
    enabled: true,
    callsPossible: true,
    blockers: [],
    transport: "fake",
    permissions: {
      usageRead: true,
      providerManage: false,
      modelManage: false,
      budgetManage: false,
      invoke,
      auditRead: false,
    },
    sites: [],
  });
  beforeEach(() => {
    reads.clear();
    reads.set("/api/v1/admin/cms/context", {
      sites: [
        {
          id: BV_ID,
          key: "BV",
          name: "Dream Petroleum BV",
          locale: "en",
          canEdit: true,
          canPublish: true,
          locales: BV_LOCALES,
        },
      ],
    });
    reads.set("/api/v1/admin/catalog/context", {
      sites: [],
      canEditMaster: false,
      canApprove: false,
    });
  });
  const render = async () =>
    renderToStaticMarkup(
      <LocaleProvider locale="en">{(await pageModule.default()) as ReactElement}</LocaleProvider>,
    );

  it("shows the panel with AI on and ai:invoke; not while AI is off (404) or without ai:invoke", async () => {
    expect(text(await render())).not.toContain(EN("translationPackages.ai.title"));
    reads.set(OVERVIEW, overview(false));
    expect(text(await render())).not.toContain(EN("translationPackages.ai.title"));
    reads.set(OVERVIEW, overview(true));
    expect(text(await render())).toContain(EN("translationPackages.ai.title"));
  });
});

// --- drift guards -------------------------------------------------------------------------------

describe("drift guards", () => {
  const contract = readFileSync(
    path.join(ROOT, "../../packages/contracts/src/admin/ai-translation.ts"),
    "utf8",
  );
  const service = readFileSync(
    path.join(ROOT, "../api/src/ai-translation/ai-translation.service.ts"),
    "utf8",
  );
  it("every outcome, excluded rule and answer check of the contract has a message (EN/TR)", () => {
    for (const o of AI_TRANSLATION_UNIT_OUTCOMES) {
      expect(EN(`translationPackages.ai.outcomes.${o}`)).not.toBe(
        TR(`translationPackages.ai.outcomes.${o}`),
      );
    }
    for (const r of AI_TRANSLATION_EXCLUDE_RULES) {
      expect(EN(`translationPackages.ai.excludedRules.${r}`)).not.toBe(
        TR(`translationPackages.ai.excludedRules.${r}`),
      );
    }
    const checks = [...contract.matchAll(/return "([a-z_]+)";/g)].map((x) => x[1]!);
    expect(checks.length).toBeGreaterThan(4);
    for (const c of checks) expect(lib.AI_TRANSLATION_UNIT_RULES).toContain(c);
  });
  it("every rule the API service names is a rule of the run with a message (EN/TR)", () => {
    const rules = [...service.matchAll(/rule: "([a-z_]+)"/g)].map((x) => x[1]!);
    const states = [...service.matchAll(/rule: "([a-z_]+)", units/g)].map((x) => x[1]!);
    for (const r of rules) {
      if (states.includes(r)) expect(lib.AI_TRANSLATION_UNIT_RULES).toContain(r);
      else if (r === "too_long")
        expect(EN("translationPackages.ai.excludedRules.too_long")).toBeTruthy();
      else expect(lib.AI_TRANSLATION_RULES).toContain(r);
    }
    for (const r of lib.AI_TRANSLATION_RULES) {
      expect(EN(`translationPackages.ai.rules.${r}`)).not.toBe(
        TR(`translationPackages.ai.rules.${r}`),
      );
    }
  });
  it("writes no English UI text in the panel's code (dictionary only)", () => {
    const src = readFileSync(
      path.join(ROOT, "components/translations/ai-translation-panel.tsx"),
      "utf8",
    );
    const jsx = src.slice(src.indexOf("return ("));
    expect(jsx).not.toMatch(/>\s*[A-Z][a-z]+ [a-z]+[^<{]*</);
  });
});
