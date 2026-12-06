"use client";

import type { CmsHistoryResponse, CmsPageResponse, CmsRestoreRequest } from "@dream/contracts";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { callCms } from "../../lib/cms-client";
import { ADMIN_TIME_ZONE } from "../../lib/i18n/config";
import { dateTimeFormat } from "../../lib/i18n/format";
import { useAdminLocale, useT } from "../i18n/locale-provider";
import { FormMessage } from "../catalog/parts";
import { useNotice } from "../catalog/notices";
import { Panel, StatusPill } from "../ui";
import { ConfirmBox } from "./publication-panel";

const DATE_OPTIONS: Intl.DateTimeFormatOptions = {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: ADMIN_TIME_ZONE,
};

/**
 * DP-020: the publication history of a page (one immutable revision per publication, newest
 * first) and restoring a revision into the draft. A restore is a normal draft save (content:edit,
 * audited); it publishes nothing. Unsaved changes must be saved first.
 */
export function HistoryPanel({
  pageId,
  version,
  dirty,
  canEdit,
  history,
}: {
  pageId: string;
  version: number;
  dirty: boolean;
  canEdit: boolean;
  history: CmsHistoryResponse | null;
}) {
  const t = useT();
  const locale = useAdminLocale();
  const DATE = dateTimeFormat(locale, DATE_OPTIONS);
  const router = useRouter();
  const notify = useNotice();
  const [confirm, setConfirm] = useState<number | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function restore(revisionNumber: number) {
    setPending(true);
    setError(null);
    const body: CmsRestoreRequest = { version, revisionNumber };
    const res = await callCms<CmsPageResponse>(`/pages/${pageId}/restore`, body);
    setPending(false);
    setConfirm(null);
    if (!res.ok) return setError(res.message);
    if (notify) notify(t("content.editor.history.restored", { n: revisionNumber }));
    router.refresh();
  }

  const revisions = history?.revisions ?? [];
  // DP-154: unpublish events sit between the revisions, newest first.
  const entries = [
    ...revisions.map((r) => ({ kind: "revision" as const, at: r.publishedAt, r })),
    ...(history?.unpublishes ?? []).map((u) => ({
      kind: "unpublish" as const,
      at: u.unpublishedAt,
      u,
    })),
  ].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.kind === "unpublish" ? -1 : 1));
  return (
    <Panel
      id="history"
      title={t("content.editor.history.title")}
      description={t("content.editor.history.description")}
    >
      <div className="space-y-3 text-sm">
        {!history ? (
          <p className="text-ink-3">{t("content.editor.history.loadFailed")}</p>
        ) : entries.length === 0 ? (
          <p className="text-ink-3">{t("content.editor.history.empty")}</p>
        ) : (
          <ol className="divide-y divide-line" aria-label={t("content.editor.history.list")}>
            {entries.map((e) => {
              if (e.kind === "unpublish") {
                const u = e.u;
                return (
                  <li key={`off-${u.unpublishedAt}`} className="space-y-1.5 py-2.5 first:pt-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusPill tone="neutral">
                        {t("content.editor.history.unpublished")}
                      </StatusPill>
                    </div>
                    <p className="text-ink-3">
                      {t("content.editor.history.unpublishedMeta", {
                        date: DATE.format(new Date(u.unpublishedAt)),
                        name: u.unpublishedBy.name,
                      })}
                    </p>
                    {u.revisionNumber !== null ? (
                      <p className="text-ink-2">
                        {t("content.editor.history.unpublishedRevision", { n: u.revisionNumber })}
                      </p>
                    ) : null}
                  </li>
                );
              }
              const r = e.r;
              return (
                <li key={r.revisionNumber} className="space-y-1.5 py-2.5 first:pt-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-ink">
                      {t("content.editor.history.revision", { n: r.revisionNumber })}
                    </span>
                    {r.live ? (
                      <StatusPill tone="success">{t("content.editor.history.live")}</StatusPill>
                    ) : null}
                  </div>
                  <p className="text-ink-3">
                    {t("content.editor.history.meta", {
                      date: DATE.format(new Date(r.publishedAt)),
                      name: r.publishedBy.name,
                      version: r.pageVersion,
                    })}
                  </p>
                  <p className="truncate text-ink-2" title={r.title}>
                    {r.title}
                    {r.path ? (
                      <span className="ml-1 font-mono text-xs text-ink-3">{r.path}</span>
                    ) : null}
                  </p>
                  {canEdit ? (
                    <>
                      <button
                        type="button"
                        onClick={() => setConfirm(r.revisionNumber)}
                        disabled={dirty || pending}
                        aria-haspopup="dialog"
                        className="text-sm font-medium text-petrol-strong hover:underline disabled:cursor-not-allowed disabled:text-ink-3 disabled:no-underline"
                      >
                        {t("content.editor.history.restore")}
                      </button>
                      {confirm === r.revisionNumber ? (
                        <ConfirmBox
                          text={t("content.editor.history.confirm", { n: r.revisionNumber })}
                          action={t("content.editor.history.restore")}
                          pending={pending}
                          onConfirm={() => restore(r.revisionNumber)}
                          onCancel={() => setConfirm(null)}
                        />
                      ) : null}
                    </>
                  ) : null}
                </li>
              );
            })}
          </ol>
        )}
        {dirty && revisions.length ? (
          <p className="text-xs text-ink-3">{t("content.editor.history.saveFirst")}</p>
        ) : null}
        {error ? <FormMessage kind="error">{error}</FormMessage> : null}
      </div>
    </Panel>
  );
}
