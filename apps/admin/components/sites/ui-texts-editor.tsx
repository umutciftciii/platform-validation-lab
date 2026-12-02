"use client";
/**
 * ML-ADMIN-B (DP-437 B10): the interface texts of a site in one language — filter (missing /
 * outdated / up to date), search, and edit one text at a time. The API decides everything
 * (`site:manage`, fresh MFA step-up, placeholders, compare-and-set on the revision, audit
 * `site.ui_text_changed`); a saved text is live on the public site within its cache time.
 */
import { useMemo, useState } from "react";
import {
  adminSiteUiTextsApi,
  uiPlaceholders,
  type UiTextRow,
  type UiTextState,
  type UiTextTotals,
  type UiTextUpdateResponse,
} from "@dream/contracts";
import { postJson } from "../../lib/staff-client";
import type { Translate } from "../../lib/i18n/types";
import { FIELD, FormMessage, TEXTAREA } from "../catalog/parts";
import { useT } from "../i18n/locale-provider";
import { StepUpPrompt, useStepUp } from "../owner/owner-actions";
import { buttonStyles, cx, Spinner, StatusPill } from "../ui";

type Filter = "all" | UiTextState;
const FILTERS: readonly Filter[] = ["all", "missing", "outdated", "current"];
const TONE = { missing: "amber", outdated: "amber", current: "success" } as const;
const RULES = ["placeholders", "changed", "blank"] as const;

function uiTextRule(rule: string, t: Translate): string | undefined {
  return (RULES as readonly string[]).includes(rule)
    ? t(`uiTextsPage.rules.${rule as (typeof RULES)[number]}`)
    : undefined;
}

function Row({
  row,
  siteId,
  locale,
  isSource,
  canEdit,
  onSaved,
}: {
  row: UiTextRow;
  siteId: string;
  locale: string;
  isSource: boolean;
  canEdit: boolean;
  onSaved: (row: UiTextRow, totals: UiTextTotals) => void;
}) {
  const t = useT();
  const step = useStepUp();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(row.value ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const holes = uiPlaceholders(row.source);
  const id = `ui-${row.key.replace(/\./g, "-")}`;

  async function save() {
    if (!value.trim()) {
      setError(t("uiTextsPage.rules.blank"));
      return;
    }
    setBusy(true);
    setError(null);
    await step.run(
      () =>
        postJson<UiTextUpdateResponse>(
          adminSiteUiTextsApi(siteId, locale),
          { key: row.key, value, revision: row.revision },
          uiTextRule,
        ),
      (res) => {
        step.clear();
        if (!res.ok) {
          setError(res.message || t("uiTextsPage.rules.changed"));
          return;
        }
        setEditing(false);
        setSaved(true);
        onSaved(res.data.row, res.data.totals);
      },
    );
    setBusy(false);
  }

  return (
    <li className="space-y-2 border-b border-line py-3 last:border-b-0">
      <div className="flex flex-wrap items-center gap-2">
        <code className="font-mono text-xs text-ink-2">{row.key}</code>
        {isSource ? null : (
          <StatusPill tone={TONE[row.state]}>{t(`uiTextsPage.row.states.${row.state}`)}</StatusPill>
        )}
        {row.form ? <StatusPill tone="neutral">{t("uiTextsPage.row.form")}</StatusPill> : null}
        {row.reviewPending ? (
          <StatusPill tone="petrol">{t("uiTextsPage.row.aiDraft")}</StatusPill>
        ) : null}
        {saved ? (
          <span role="status" className="text-xs text-ink-3">
            {t("uiTextsPage.row.saved")}
          </span>
        ) : null}
      </div>
      {isSource ? null : (
        <p className="text-sm text-ink-3">
          <span className="font-medium">{t("uiTextsPage.row.source")}:</span>{" "}
          <span lang="en" className="whitespace-pre-wrap">
            {row.source}
          </span>
        </p>
      )}
      {row.state === "outdated" && row.sourceWhenTranslated ? (
        <p className="text-xs text-ink-3">
          {t("uiTextsPage.row.sourceWas", { text: row.sourceWhenTranslated })}
        </p>
      ) : null}
      {editing ? (
        <div className="space-y-2">
          <label htmlFor={id} className="sr-only">
            {t("uiTextsPage.row.editLabel", { key: row.key })}
          </label>
          <textarea
            id={id}
            lang={locale}
            rows={Math.min(6, Math.max(2, Math.ceil(row.source.length / 70)))}
            maxLength={2000}
            className={TEXTAREA}
            value={value}
            aria-describedby={holes.length ? `${id}-holes` : undefined}
            aria-invalid={error ? true : undefined}
            onChange={(e) => setValue(e.target.value)}
          />
          {holes.length ? (
            <p id={`${id}-holes`} className="text-xs text-ink-3">
              {t("uiTextsPage.row.placeholders", { list: holes.map((h) => `{${h}}`).join(" ") })}
            </p>
          ) : null}
          {error ? <FormMessage kind="error">{error}</FormMessage> : null}
          {step.pending ? (
            <StepUpPrompt retry={step.pending} onCancel={step.clear} />
          ) : (
            <div className="flex gap-2">
              <button
                type="button"
                className={buttonStyles.primary}
                disabled={busy}
                onClick={() => void save()}
              >
                {busy ? <Spinner size={14} /> : null}
                <span>{t("uiTextsPage.row.save")}</span>
              </button>
              <button
                type="button"
                className={buttonStyles.secondary}
                onClick={() => {
                  setEditing(false);
                  setError(null);
                  setValue(row.value ?? "");
                }}
              >
                {t("uiTextsPage.row.cancel")}
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="flex flex-wrap items-start gap-2">
          <p lang={locale} className="min-w-0 flex-1 whitespace-pre-wrap text-sm text-ink">
            {row.value ?? <span className="text-ink-3">—</span>}
          </p>
          {canEdit ? (
            <button
              type="button"
              className={cx(buttonStyles.ghost, "h-8 px-2 text-sm")}
              aria-label={t("uiTextsPage.row.editLabel", { key: row.key })}
              onClick={() => {
                setSaved(false);
                setValue(row.value ?? "");
                setEditing(true);
              }}
            >
              {t("uiTextsPage.row.edit")}
            </button>
          ) : null}
        </div>
      )}
    </li>
  );
}

export function UiTextsEditor({
  siteId,
  locale,
  isSource,
  canEdit,
  initialRows,
  initialTotals,
}: {
  siteId: string;
  locale: string;
  isSource: boolean;
  canEdit: boolean;
  initialRows: UiTextRow[];
  initialTotals: UiTextTotals;
}) {
  const t = useT();
  const [rows, setRows] = useState(initialRows);
  const [totals, setTotals] = useState(initialTotals);
  const [filter, setFilter] = useState<Filter>(
    isSource || initialTotals.missing === 0 ? "all" : "missing",
  );
  const [query, setQuery] = useState("");
  const [formsOnly, setFormsOnly] = useState(false);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter(
      (r) =>
        (filter === "all" || r.state === filter) &&
        (!formsOnly || r.form) &&
        (!q ||
          r.key.toLowerCase().includes(q) ||
          r.source.toLowerCase().includes(q) ||
          (r.value ?? "").toLowerCase().includes(q)),
    );
  }, [rows, filter, query, formsOnly]);

  const counts: Record<Filter, number> = {
    all: totals.total,
    missing: totals.missing,
    outdated: totals.outdated,
    current: totals.current,
  };

  return (
    <div className="space-y-4">
      {canEdit ? null : <p className="text-sm text-ink-3">{t("uiTextsPage.row.readOnly")}</p>}
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
        {isSource ? null : (
          <fieldset className="flex flex-wrap gap-1">
            <legend className="mb-1 text-xs text-ink-3">{t("uiTextsPage.filters.label")}</legend>
            {FILTERS.map((f) => (
              <button
                key={f}
                type="button"
                aria-pressed={filter === f}
                className={cx(
                  buttonStyles.ghost,
                  "h-8 px-2 text-sm",
                  filter === f && "bg-surface-2 font-semibold text-ink",
                )}
                onClick={() => setFilter(f)}
              >
                {t(`uiTextsPage.filters.${f}`)} ({counts[f]})
              </button>
            ))}
          </fieldset>
        )}
        <label className="flex min-w-0 flex-col gap-1 text-xs text-ink-3 sm:w-64">
          {t("uiTextsPage.filters.search")}
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className={cx(FIELD, "h-9")}
          />
        </label>
        <label className="flex items-center gap-2 text-sm text-ink">
          <input
            type="checkbox"
            checked={formsOnly}
            onChange={(e) => setFormsOnly(e.target.checked)}
          />
          {t("uiTextsPage.filters.formsOnly")}
        </label>
      </div>
      <p className="text-xs text-ink-3" aria-live="polite">
        {t("uiTextsPage.filters.count", { shown: shown.length, total: rows.length })}
      </p>
      {shown.length ? (
        <ul>
          {shown.map((r) => (
            <Row
              key={r.key}
              row={r}
              siteId={siteId}
              locale={locale}
              isSource={isSource}
              canEdit={canEdit}
              onSaved={(next, nextTotals) => {
                setRows((all) => all.map((x) => (x.key === next.key ? next : x)));
                setTotals(nextTotals);
              }}
            />
          ))}
        </ul>
      ) : (
        <p className="text-sm text-ink-3">{t("uiTextsPage.filters.none")}</p>
      )}
    </div>
  );
}
