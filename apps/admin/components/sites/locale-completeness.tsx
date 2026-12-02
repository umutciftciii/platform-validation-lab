"use client";
/**
 * ML-ADMIN-A (DP-436): how much of a language is translated, read on demand
 * (`GET …/locales/:locale/completeness`, site:read) — counting walks every page and product of the
 * site, so the screen does not pay for it on every load. Read only.
 */
import { useState } from "react";
import {
  AdminSiteLocaleCompletenessResponseSchema,
  adminSiteLocaleCompletenessApi,
  type AdminSiteLocaleCompletenessResponse,
  type CompletenessCounts,
} from "@dream/contracts";
import { getJson } from "../../lib/owner-client";
import { useT } from "../i18n/locale-provider";
import { buttonStyles, cx, Spinner } from "../ui";

const COLUMNS = ["total", "current", "outdated", "missing", "reviewPending", "reviewed"] as const;

export function LocaleCompleteness({
  siteId,
  siteName,
  locale,
}: {
  siteId: string;
  siteName: string;
  locale: string;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<AdminSiteLocaleCompletenessResponse | null>(null);
  const vars = { locale: locale.toUpperCase(), site: siteName };
  const panel = `completeness-${siteId}-${locale}`;

  async function load() {
    setBusy(true);
    setError(null);
    const res = await getJson<unknown>(adminSiteLocaleCompletenessApi(siteId, locale));
    const parsed = res.ok ? AdminSiteLocaleCompletenessResponseSchema.safeParse(res.data) : null;
    if (parsed?.success) setData(parsed.data);
    else setError(t("sitesPage.completeness.failed"));
    setBusy(false);
  }

  const row = (label: string, c: CompletenessCounts, strong = false) => (
    <tr key={label} className={cx("border-t border-line", strong && "font-medium")}>
      <th scope="row" className="py-1 pr-3 text-left font-normal text-ink">
        {label}
      </th>
      {COLUMNS.map((k) => (
        <td key={k} className="py-1 pr-3 text-right tabular-nums text-ink-2">
          {c[k]}
        </td>
      ))}
    </tr>
  );

  return (
    <div className="w-full">
      <button
        type="button"
        className={cx(buttonStyles.ghost, "h-8 px-2 text-sm")}
        aria-expanded={open}
        aria-controls={panel}
        aria-label={open ? undefined : t("sitesPage.completeness.showLabel", vars)}
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next && !data && !busy) void load();
        }}
      >
        {open ? t("sitesPage.completeness.hide") : t("sitesPage.completeness.show")}
      </button>
      {open ? (
        <div id={panel} className="mt-2 rounded-xl border border-line bg-surface-2 p-3 text-sm">
          {busy ? (
            <p key="loading" role="status" className="flex items-center gap-2 text-ink-3">
              <Spinner size={14} />
              <span>{t("sitesPage.completeness.loading")}</span>
            </p>
          ) : error ? (
            <p key="error" role="alert" className="text-danger">
              {error}
            </p>
          ) : data ? (
            <div key="data">
              <p className="mb-2 text-ink">
                {t("sitesPage.completeness.summary", {
                  percent: String(data.percent),
                  current: String(data.totals.current),
                  total: String(data.totals.total),
                })}
              </p>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[34rem] text-xs">
                  <caption className="sr-only">{t("sitesPage.completeness.table", vars)}</caption>
                  <thead>
                    <tr className="text-ink-3">
                      <th scope="col" className="py-1 pr-3 text-left font-normal">
                        {t("sitesPage.completeness.kind")}
                      </th>
                      {COLUMNS.map((k) => (
                        <th key={k} scope="col" className="py-1 pr-3 text-right font-normal">
                          {t(`sitesPage.completeness.${k}`)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {data.kinds.map((k) =>
                      row(t(`sitesPage.completeness.kinds.${k.kind}`), k.counts),
                    )}
                    {row(t("sitesPage.completeness.total"), data.totals, true)}
                  </tbody>
                </table>
              </div>
              {data.notCovered.length ? (
                <p className="mt-2 text-xs text-ink-3">
                  {t("sitesPage.completeness.notCovered", {
                    kinds: data.notCovered
                      .map((k) => t(`sitesPage.completeness.kinds.${k}`))
                      .join(", "),
                  })}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
