"use client";
/**
 * NL-1 (DP-431): the AI drafts of one site language that wait for a human review (marks recorded
 * by a translation package import with `origin: "ai_draft"`). Counts per kind, the waiting texts
 * with their context, and "Mark reviewed" per kind for those the user may edit. The API decides
 * every permission; editing a text in its editor does not mark it reviewed (shown as "edited").
 */
import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  TRANSLATION_REVIEW_MARK_API,
  TRANSLATION_REVIEW_MAX_KEYS,
  TRANSLATION_UNIT_KINDS,
  type TranslationReviewMarkResponse,
  type TranslationReviewResponse,
  type TranslationUnitKind,
} from "@dream/contracts";
import { postJson } from "../../lib/staff-client";
import { FormMessage } from "../catalog/parts";
import { useT } from "../i18n/locale-provider";
import { buttonStyles, Spinner, StatusPill } from "../ui";

export function ReviewPanel({
  siteName,
  review,
}: {
  siteName: string;
  review: TranslationReviewResponse;
}) {
  const router = useRouter();
  const t = useT();
  const [busy, setBusy] = useState<TranslationUnitKind | null>(null);
  const [message, setMessage] = useState<{ kind: "error" | "success"; text: string } | null>(null);
  const locale = review.locale.toUpperCase();
  const kinds = TRANSLATION_UNIT_KINDS.filter((k) => review.byKind[k]);

  async function markKind(kind: TranslationUnitKind) {
    const keys = review.items
      .filter((i) => i.kind === kind && i.state === "pending")
      .map((i) => i.key);
    if (!keys.length) return;
    setBusy(kind);
    setMessage(null);
    let marked = 0;
    for (let i = 0; i < keys.length; i += TRANSLATION_REVIEW_MAX_KEYS) {
      const res = await postJson<TranslationReviewMarkResponse>(TRANSLATION_REVIEW_MARK_API, {
        siteId: review.siteId,
        locale: review.locale,
        keys: keys.slice(i, i + TRANSLATION_REVIEW_MAX_KEYS),
      });
      if (!res.ok) {
        setBusy(null);
        setMessage({ kind: "error", text: res.message || t("translationPackages.review.failed") });
        router.refresh();
        return;
      }
      marked += res.data.marked;
    }
    setBusy(null);
    setMessage({
      kind: "success",
      text: t("translationPackages.review.marked", { count: marked }),
    });
    router.refresh();
  }

  return (
    <section
      aria-labelledby={`review-${review.siteId}-${review.locale}`}
      className="space-y-4 rounded-2xl bg-surface p-4 ring-1 ring-inset ring-amber/30 sm:p-6"
    >
      <div className="space-y-2">
        <h2
          id={`review-${review.siteId}-${review.locale}`}
          className="text-base font-semibold text-ink"
        >
          {t("translationPackages.review.title", { site: siteName, locale })}
        </h2>
        <p className="text-sm text-ink-2">{t("translationPackages.review.intro", { locale })}</p>
        <p className="flex flex-wrap gap-2">
          <StatusPill tone="amber">
            {t("translationPackages.review.pending", { count: review.counts.pending })}
          </StatusPill>
          <StatusPill tone="success">
            {t("translationPackages.review.reviewed", { count: review.counts.reviewed })}
          </StatusPill>
          {review.counts.edited > 0 ? (
            <StatusPill tone="neutral">
              {t("translationPackages.review.edited", { count: review.counts.edited })}
            </StatusPill>
          ) : null}
        </p>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[28rem] text-left text-sm">
          <thead className="text-xs text-ink-3">
            <tr>
              <th scope="col" className="py-2 pr-3 font-medium">
                {t("translationPackages.review.kind")}
              </th>
              <th scope="col" className="py-2 pr-3 text-right font-medium">
                {t("translationPackages.review.pendingCol")}
              </th>
              <th scope="col" className="py-2 pr-3 text-right font-medium">
                {t("translationPackages.review.reviewedCol")}
              </th>
              <th scope="col" className="py-2 font-medium">
                <span className="sr-only">
                  {t("translationPackages.review.markAll", { count: 0 })}
                </span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {kinds.map((k) => {
              const c = review.byKind[k] ?? { pending: 0, reviewed: 0 };
              const label = t(`translationPackages.review.kinds.${k}`);
              return (
                <tr key={k}>
                  <th scope="row" className="py-2 pr-3 font-medium text-ink">
                    {label}
                  </th>
                  <td className="py-2 pr-3 text-right tabular-nums">{c.pending}</td>
                  <td className="py-2 pr-3 text-right tabular-nums">{c.reviewed}</td>
                  <td className="py-2 text-right">
                    {review.canMark[k] && c.pending > 0 ? (
                      <button
                        type="button"
                        className={buttonStyles.secondary}
                        disabled={busy !== null}
                        onClick={() => void markKind(k)}
                        aria-label={t("translationPackages.review.markAllLabel", {
                          count: c.pending,
                          kind: label,
                        })}
                      >
                        {busy === k ? <Spinner size={14} /> : null}
                        <span>{t("translationPackages.review.markAll", { count: c.pending })}</span>
                      </button>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {message ? <FormMessage kind={message.kind}>{message.text}</FormMessage> : null}
      {review.counts.pending > 0 ? (
        <details className="text-sm">
          <summary className="cursor-pointer font-medium text-petrol-strong">
            {t("translationPackages.review.show")}
          </summary>
          <ul className="mt-3 max-h-96 space-y-1 overflow-y-auto pr-2">
            {review.items
              .filter((i) => i.state === "pending")
              .map((i) => (
                <li key={i.key} className="flex flex-wrap items-center gap-2 text-ink-2">
                  <span className="min-w-0 break-words">
                    {i.context ?? t("translationPackages.review.noContext")}
                  </span>
                  <code className="font-mono text-xs text-ink-3">{i.field}</code>
                  {i.edited ? (
                    <StatusPill tone="neutral">
                      {t("translationPackages.review.editedBadge")}
                    </StatusPill>
                  ) : null}
                  {i.missing ? (
                    <StatusPill tone="neutral">
                      {t("translationPackages.review.missingBadge")}
                    </StatusPill>
                  ) : null}
                </li>
              ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}
