"use client";
/**
 * ML-ADMIN-C (DP-438): "Translate missing texts with AI" on Admin > Translations. Shown when AI is
 * on (the AI Center's overview answers) and the user holds ai:invoke. It checks which texts of a
 * site language have no translation yet, sends them in batches through the AI Center's TRANSLATION
 * task (its model, budget and limits) and imports the usable answers as AI drafts: they wait for
 * review in the panel above and are never published by this. Existing translations are never
 * overwritten; texts with personal data are never sent. An unfinished run is kept in the browser
 * (no AI text) and offered again after a reload or in a reopened tab, so its batches are not paid
 * twice.
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { AiBlocker, AiTranslationPlan, TranslationPackageType } from "@dream/contracts";
import {
  aiTranslationApi,
  aiUnitReason,
  clearRun,
  keptRunRaw,
  newRun,
  parseRun,
  runAiTranslation,
  runStoreKey,
  saveRun,
  subscribeRuns,
  type AiRunEnd,
  type AiRunRequest,
  type AiRunState,
} from "../../lib/ai-translation-client";
import { formatUsd } from "../../lib/ai-view";
import { readableTypes, type TranslationSite } from "../../lib/translation-packages";
import { FormMessage } from "../catalog/parts";
import { useAdminLocale, useT } from "../i18n/locale-provider";
import { Icon } from "../icons";
import { StepUpPrompt } from "../owner/owner-actions";
import { buttonStyles, cx, Spinner, StatusPill } from "../ui";

export interface AiReadiness {
  callsPossible: boolean;
  blockers: AiBlocker[];
}

/** The site languages the AI can translate into (enabled, not the default). */
function targetsOf(sites: readonly TranslationSite[]) {
  return sites.filter((s) => s.targets.length > 0);
}

export function AiTranslationPanel({
  sites,
  readiness,
  userId,
}: {
  sites: TranslationSite[];
  readiness: AiReadiness;
  /** The signed-in user: a kept run belongs to them only. */
  userId: string;
}) {
  const t = useT();
  const locale = useAdminLocale();
  const router = useRouter();
  const id = useId();
  const usable = targetsOf(sites);
  const [siteId, setSiteId] = useState(usable[0]?.id ?? "");
  const site = usable.find((s) => s.id === siteId) ?? usable[0];
  const [target, setTarget] = useState(site?.targets[0]?.locale ?? "");
  const types = site ? readableTypes(site) : [];
  const [chosen, setChosen] = useState<TranslationPackageType[]>(["ui"]);
  const [plan, setPlan] = useState<AiTranslationPlan | null>(null);
  const [run, setRun] = useState<AiRunState | null>(null);
  const [end, setEnd] = useState<AiRunEnd | null>(null);
  const [busy, setBusy] = useState<"plan" | "run" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stepUp, setStepUp] = useState<null | "plan" | "run">(null);
  /** Re-reads the kept run after this screen changed it (other tabs: the storage event). */
  const [, setStoreTick] = useState(0);
  const stopRef = useRef(false);

  const req: AiRunRequest = {
    siteId: site?.id ?? "",
    locale: target,
    types: chosen.filter((c) => types.includes(c)),
  };
  const storeKey = runStoreKey(userId, req);
  // An unfinished run of this selection kept in the browser (after a reload or in a new tab);
  // nothing on the server render.
  const keptRaw = useSyncExternalStore(
    subscribeRuns,
    () => keptRunRaw(storeKey),
    () => null,
  );
  const kept = useMemo(() => parseRun(keptRaw), [keptRaw]);

  if (!site) return null;

  function reset() {
    setPlan(null);
    setRun(null);
    setEnd(null);
    setError(null);
    setStepUp(null);
  }

  async function check() {
    setBusy("plan");
    reset();
    const res = await aiTranslationApi.plan(req);
    setBusy(null);
    if (res.ok) setPlan(res.data);
    else if (res.stepUp) setStepUp("plan");
    else setError(res.message);
  }

  async function go(state: AiRunState) {
    stopRef.current = false;
    setBusy("run");
    setEnd(null);
    setError(null);
    if (!plan) setPlan(state.plan);
    saveRun(storeKey, state);
    const result = await runAiTranslation(
      aiTranslationApi,
      req,
      state,
      (s) => {
        saveRun(storeKey, s);
        setRun({ ...s, totals: { ...s.totals }, problems: [...s.problems] });
      },
      () => stopRef.current,
      t,
    );
    if (result.kind === "done") clearRun(storeKey);
    else saveRun(storeKey, state);
    setRun({ ...state, totals: { ...state.totals }, problems: [...state.problems] });
    setBusy(null);
    if (result.kind === "stepUp") setStepUp("run");
    else setEnd(result);
    if (state.totals.imported > 0) router.refresh();
  }

  function start() {
    if (!plan) return;
    const state = newRun(plan);
    setRun(state);
    void go(state);
  }

  function discard() {
    clearRun(storeKey);
    setStoreTick((n) => n + 1);
  }

  const blocked = !readiness.callsPossible;
  const total = plan?.batches.length ?? 0;
  const finished = run?.next ?? 0;
  const canStart =
    plan !== null &&
    plan.totals.selected > 0 &&
    plan.missingPermissions.length === 0 &&
    !blocked &&
    kept === null &&
    busy === null;

  return (
    <section
      aria-labelledby={`${id}-title`}
      className="space-y-4 rounded-2xl bg-surface p-4 ring-1 ring-inset ring-line sm:p-6"
    >
      <div className="space-y-2">
        <h2 id={`${id}-title`} className="flex items-center gap-2 text-base font-semibold text-ink">
          <Icon name="translate" size={18} className="text-petrol-strong" />
          {t("translationPackages.ai.title")}
        </h2>
        <p className="text-sm text-ink-2">{t("translationPackages.ai.intro")}</p>
      </div>

      {blocked ? (
        <div className="space-y-2 rounded-xl bg-surface-2 px-4 py-3 text-sm ring-1 ring-inset ring-line">
          <p className="font-medium text-ink">{t("translationPackages.ai.notReady")}</p>
          <ul className="list-disc space-y-1 pl-5 text-ink-2">
            {readiness.blockers.map((b) => (
              <li key={b}>{t(`ai.blockers.${b}`)}</li>
            ))}
          </ul>
          <Link href="/ai" className="font-medium text-petrol-strong underline">
            {t("translationPackages.ai.openCenter")}
          </Link>
        </div>
      ) : null}

      <div className="flex flex-wrap items-end gap-4">
        <label className="space-y-1 text-sm">
          <span className="block font-medium text-ink">{t("translationPackages.ai.site")}</span>
          <select
            className="rounded-lg border border-line-strong bg-surface px-3 py-2"
            value={site.id}
            disabled={busy !== null}
            onChange={(e) => {
              const next = usable.find((s) => s.id === e.target.value);
              setSiteId(e.target.value);
              setTarget(next?.targets[0]?.locale ?? "");
              reset();
            }}
          >
            {usable.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-sm">
          <span className="block font-medium text-ink">{t("translationPackages.ai.target")}</span>
          <select
            className="rounded-lg border border-line-strong bg-surface px-3 py-2"
            value={target}
            disabled={busy !== null}
            onChange={(e) => {
              setTarget(e.target.value);
              reset();
            }}
          >
            {site.targets.map((l) => (
              <option key={l.locale} value={l.locale}>
                {l.locale.toUpperCase()}
                {l.public ? "" : ` · ${t("translationPackages.ai.notPublic")}`}
              </option>
            ))}
          </select>
        </label>
        <fieldset className="space-y-1 text-sm">
          <legend className="font-medium text-ink">{t("translationPackages.ai.parts")}</legend>
          <div className="flex flex-wrap gap-3">
            {types.map((ty) => (
              <label key={ty} className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={chosen.includes(ty)}
                  disabled={busy !== null}
                  onChange={(e) => {
                    setChosen(e.target.checked ? [...chosen, ty] : chosen.filter((c) => c !== ty));
                    reset();
                  }}
                />
                <span>{t(`translationPackages.types.${ty}`)}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <button
          type="button"
          className={buttonStyles.secondary}
          disabled={busy !== null || req.types.length === 0 || !target}
          onClick={() => void check()}
        >
          {busy === "plan" ? <Spinner size={14} /> : null}
          <span>{t("translationPackages.ai.check")}</span>
        </button>
      </div>

      {kept && !run ? (
        <div
          role="status"
          className="space-y-2 rounded-xl bg-surface-2 px-4 py-3 text-sm ring-1 ring-inset ring-amber/30"
        >
          <p className="font-medium text-ink">
            {t("translationPackages.ai.kept", {
              done: kept.next,
              total: kept.plan.batches.length,
            })}
          </p>
          <p className="text-ink-2">
            {kept.operationId
              ? t("translationPackages.ai.keptPending")
              : t("translationPackages.ai.keptIdle")}
          </p>
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              className={buttonStyles.primary}
              disabled={blocked || busy !== null}
              onClick={() => {
                setRun(kept);
                void go(kept);
              }}
            >
              {t("translationPackages.ai.continueKept")}
            </button>
            <button
              type="button"
              className={buttonStyles.secondary}
              disabled={busy !== null}
              onClick={discard}
            >
              {t("translationPackages.ai.discardKept")}
            </button>
          </div>
        </div>
      ) : null}

      {stepUp ? (
        <StepUpPrompt
          retry={async () => {
            const what = stepUp;
            setStepUp(null);
            if (what === "plan") await check();
            else if (run) await go(run);
          }}
          onCancel={() => setStepUp(null)}
        />
      ) : null}
      {error ? <FormMessage kind="error">{error}</FormMessage> : null}

      {plan ? (
        <div className="space-y-3">
          <p className="flex flex-wrap gap-2">
            <StatusPill tone="neutral">
              {t("translationPackages.ai.missing", { count: plan.totals.missing })}
            </StatusPill>
            <StatusPill tone="amber">
              {t("translationPackages.ai.selected", { count: plan.totals.selected })}
            </StatusPill>
            {plan.totals.excluded > 0 ? (
              <StatusPill tone="neutral">
                {t("translationPackages.ai.excluded", { count: plan.totals.excluded })}
              </StatusPill>
            ) : null}
            <StatusPill tone="neutral">
              {t("translationPackages.ai.batches", { count: plan.batches.length })}
            </StatusPill>
          </p>
          {plan.totals.missing === 0 ? (
            <FormMessage kind="success">{t("translationPackages.ai.nothingMissing")}</FormMessage>
          ) : null}
          {plan.missingPermissions.length > 0 ? (
            <FormMessage kind="error">
              {t("translationPackages.ai.missingPermissions", {
                permissions: plan.missingPermissions.join(", "),
              })}
            </FormMessage>
          ) : null}
          {plan.excluded.length > 0 ? (
            <details className="text-sm">
              <summary className="cursor-pointer font-medium text-petrol-strong">
                {t("translationPackages.ai.showExcluded")}
              </summary>
              <ul className="mt-2 max-h-64 space-y-1 overflow-y-auto pr-2 text-ink-2">
                {plan.excluded.map((x) => (
                  <li key={x.key}>
                    <span className="break-words">{x.context}</span>{" "}
                    <StatusPill tone="neutral">
                      {t(`translationPackages.ai.excludedRules.${x.rule}`)}
                    </StatusPill>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
          <p className="text-sm text-ink-2">{t("translationPackages.ai.startNote")}</p>
          <div className="flex flex-wrap gap-3">
            {busy === "run" ? (
              <button
                type="button"
                className={buttonStyles.secondary}
                onClick={() => {
                  stopRef.current = true;
                }}
              >
                <Spinner size={14} />
                <span>{t("translationPackages.ai.stop")}</span>
              </button>
            ) : run && end && end.kind !== "done" ? (
              <button
                type="button"
                className={buttonStyles.primary}
                disabled={blocked}
                onClick={() => void go(run)}
              >
                {t("translationPackages.ai.continue")}
              </button>
            ) : (
              <button
                type="button"
                className={buttonStyles.primary}
                disabled={!canStart}
                onClick={start}
              >
                {t("translationPackages.ai.start", { count: plan.totals.selected })}
              </button>
            )}
          </div>
        </div>
      ) : null}

      {run ? (
        <div className="space-y-3" aria-live="polite">
          <div
            className="h-2 overflow-hidden rounded-full bg-surface-2"
            role="progressbar"
            aria-label={t("translationPackages.ai.progressLabel")}
            aria-valuemin={0}
            aria-valuemax={total}
            aria-valuenow={finished}
          >
            <div
              className={cx("h-full bg-petrol-strong transition-all")}
              style={{ width: `${total ? Math.round((finished / total) * 100) : 0}%` }}
            />
          </div>
          <p className="text-sm text-ink-2">
            {t("translationPackages.ai.progress", { done: finished, total })}
          </p>
          <p className="flex flex-wrap gap-2">
            <StatusPill tone="success">
              {t("translationPackages.ai.imported", { count: run.totals.imported })}
            </StatusPill>
            {run.totals.rejected > 0 ? (
              <StatusPill tone="amber">
                {t("translationPackages.ai.rejected", { count: run.totals.rejected })}
              </StatusPill>
            ) : null}
            {run.totals.noAnswer > 0 ? (
              <StatusPill tone="amber">
                {t("translationPackages.ai.noAnswer", { count: run.totals.noAnswer })}
              </StatusPill>
            ) : null}
            {run.totals.failedBatches > 0 ? (
              <StatusPill tone="danger">
                {t("translationPackages.ai.failedBatches", { count: run.totals.failedBatches })}
              </StatusPill>
            ) : null}
            {run.totals.other > 0 ? (
              <StatusPill tone="neutral">
                {t("translationPackages.ai.other", { count: run.totals.other })}
              </StatusPill>
            ) : null}
            <StatusPill tone="neutral">
              {t("translationPackages.ai.cost", {
                cost: formatUsd(run.totals.costMicros, locale),
              })}
            </StatusPill>
          </p>
          {end?.kind === "done" ? (
            <FormMessage kind="success">{t("translationPackages.ai.done")}</FormMessage>
          ) : null}
          {end?.kind === "stopped" ? (
            <FormMessage kind="error">{t("translationPackages.ai.stopped")}</FormMessage>
          ) : null}
          {end?.kind === "waiting" ? (
            <FormMessage kind="error">{t("translationPackages.ai.waiting")}</FormMessage>
          ) : null}
          {end?.kind === "error" ? <FormMessage kind="error">{end.message}</FormMessage> : null}
          {end && end.kind !== "done" && run.retry ? (
            <p className="text-sm text-ink-2">{t("translationPackages.ai.retryNote")}</p>
          ) : null}
          {run.problems.length > 0 ? (
            <details className="text-sm">
              <summary className="cursor-pointer font-medium text-petrol-strong">
                {t("translationPackages.ai.showProblems")}
              </summary>
              <ul className="mt-2 max-h-64 space-y-1 overflow-y-auto pr-2 text-ink-2">
                {run.problems.map((u) => (
                  <li key={u.key} className="flex flex-wrap items-center gap-2">
                    <code className="font-mono text-xs text-ink-3">{u.key}</code>
                    <StatusPill tone="neutral">
                      {t(`translationPackages.ai.outcomes.${u.outcome}`)}
                    </StatusPill>
                    {u.rule ? <span>{aiUnitReason(u.rule, t)}</span> : null}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
