"use client";
/**
 * NL-1 (DP-431): the AI drafts of one site language that wait for a human review (marks recorded
 * by a translation package import with `origin: "ai_draft"`). Counts per kind and "Mark reviewed"
 * per kind for those the user may edit. The API decides every permission.
 *
 * ML-ADMIN-D (DP-439, docs/i18n/ml-admin-d-design.md): the drafts next to their source with
 * filters (waiting, reviewed, source changed), correcting a text in place (the import of that one
 * text: same rules, permission and step-up), marking one or the selected texts reviewed, who
 * reviewed what and when, and the publication of the pages and products that carry the drafts.
 * Reviewing never publishes; publishing uses the normal CMS publication (content:publish) and,
 * for products, their own publication step. Editing a text does not mark it reviewed.
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useMemo, useState } from "react";
import {
  CMS_API,
  TRANSLATION_REVIEW_EDIT_API,
  TRANSLATION_REVIEW_MARK_API,
  TRANSLATION_REVIEW_MAX_KEYS,
  TRANSLATION_UNIT_KINDS,
  type TranslationReviewEditResponse,
  type TranslationReviewEntity,
  type TranslationReviewItem,
  type TranslationReviewMarkResponse,
  type TranslationReviewResponse,
  type TranslationUnitKind,
} from "@dream/contracts";
import { ADMIN_TIME_ZONE } from "../../lib/i18n/config";
import { postJson, type StaffCall } from "../../lib/staff-client";
import { FormMessage, TEXTAREA } from "../catalog/parts";
import { ConfirmDialog } from "../dialog";
import { useAdminLocale, useT } from "../i18n/locale-provider";
import { StepUpPrompt, useStepUp } from "../owner/owner-actions";
import { buttonStyles, Spinner, StatusPill } from "../ui";

const PAGE_SIZE = 25;
type StateFilter = "pending" | "reviewed" | "sourceChanged" | "all";
type Message = { kind: "error" | "success"; text: string } | null;
type Busy = TranslationUnitKind | "selected" | null;
type CmsEntity = Extract<TranslationReviewEntity, { type: "cms_page" }>;

export function ReviewPanel({
  siteName,
  review,
}: {
  siteName: string;
  review: TranslationReviewResponse;
}) {
  const router = useRouter();
  const t = useT();
  const [busy, setBusy] = useState<Busy>(null);
  const [message, setMessage] = useState<Message>(null);
  const step = useStepUp();
  const locale = review.locale.toUpperCase();
  const kinds = TRANSLATION_UNIT_KINDS.filter((k) => review.byKind[k]);
  const total = review.counts.pending + review.counts.reviewed;
  const percent = total ? Math.floor((review.counts.reviewed / total) * 100) : 0;
  const progress = t("translationPackages.review.progress", {
    percent,
    reviewed: review.counts.reviewed,
    total,
  });

  /** Marks `keys` reviewed in chunks; true when every chunk went through. */
  async function mark(keys: string[], what: Exclude<Busy, null>): Promise<boolean> {
    if (!keys.length) return true;
    setBusy(what);
    setMessage(null);
    let marked = 0;
    for (let i = 0; i < keys.length; i += TRANSLATION_REVIEW_MAX_KEYS) {
      const chunk = keys.slice(i, i + TRANSLATION_REVIEW_MAX_KEYS);
      const call = () =>
        postJson<TranslationReviewMarkResponse>(TRANSLATION_REVIEW_MARK_API, {
          siteId: review.siteId,
          locale: review.locale,
          keys: chunk,
        });
      const res = await call();
      if (!res.ok) {
        setBusy(null);
        if (res.stepUp) {
          // Interface texts (site:manage) want a fresh step-up; this chunk runs again after it.
          const before = marked;
          await step.run(call, (again) => {
            step.clear();
            setMessage(
              again.ok
                ? {
                    kind: "success",
                    text: t("translationPackages.review.marked", {
                      count: before + again.data.marked,
                    }),
                  }
                : { kind: "error", text: again.message || t("translationPackages.review.failed") },
            );
            router.refresh();
          });
          return false;
        }
        setMessage({ kind: "error", text: res.message || t("translationPackages.review.failed") });
        router.refresh();
        return false;
      }
      marked += res.data.marked;
    }
    setBusy(null);
    setMessage({
      kind: "success",
      text: t("translationPackages.review.marked", { count: marked }),
    });
    router.refresh();
    return true;
  }

  const markKind = (kind: TranslationUnitKind) =>
    mark(
      review.items
        .filter((i) => i.kind === kind && i.state === "pending" && !i.missing)
        .map((i) => i.key),
      kind,
    );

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
          {review.counts.sourceChanged > 0 ? (
            <StatusPill tone="danger">
              {t("translationPackages.review.sourceChanged", {
                count: review.counts.sourceChanged,
              })}
            </StatusPill>
          ) : null}
        </p>
        <div className="space-y-1">
          <p className="text-xs text-ink-3">{progress}</p>
          <div
            className="h-1.5 w-full overflow-hidden rounded-full bg-surface-2"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            aria-label={progress}
          >
            <div className="h-full bg-success" style={{ width: `${percent}%` }} />
          </div>
        </div>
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
      {step.pending ? <StepUpPrompt retry={step.pending} onCancel={step.clear} /> : null}
      {message ? <FormMessage kind={message.kind}>{message.text}</FormMessage> : null}
      <ReviewList review={review} busy={busy} onMark={mark} />
      <PublicationList review={review} />
    </section>
  );
}

/** The drafts next to their source: filter, correct, mark one or the selected ones. */
function ReviewList({
  review,
  busy,
  onMark,
}: {
  review: TranslationReviewResponse;
  busy: Busy;
  onMark: (keys: string[], what: "selected") => Promise<boolean>;
}) {
  const t = useT();
  const locale = useAdminLocale();
  const ids = useId();
  const [state, setState] = useState<StateFilter>(review.counts.pending > 0 ? "pending" : "all");
  const [kind, setKind] = useState<TranslationUnitKind | "all">("all");
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<string | null>(null);
  const date = new Intl.DateTimeFormat(locale === "tr" ? "tr-TR" : "en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: ADMIN_TIME_ZONE,
  });
  const kinds = TRANSLATION_UNIT_KINDS.filter((k) => review.byKind[k]);

  const filtered = useMemo(
    () =>
      review.items.filter(
        (i) =>
          (kind === "all" || i.kind === kind) &&
          (state === "all" || (state === "sourceChanged" ? i.sourceChanged : i.state === state)),
      ),
    [review.items, kind, state],
  );
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const current = Math.min(page, pages - 1);
  const shown = filtered.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE);
  const markable = (i: TranslationReviewItem) =>
    review.canMark[i.kind] && i.state === "pending" && !i.missing;
  const pageKeys = shown.filter(markable).map((i) => i.key);
  const chosen = review.items.filter((i) => selected.has(i.key) && markable(i)).map((i) => i.key);

  function toggle(keys: readonly string[], on: boolean) {
    setSelected((s) => {
      const next = new Set(s);
      for (const key of keys) {
        if (on) next.add(key);
        else next.delete(key);
      }
      return next;
    });
  }
  const select = (
    label: string,
    value: string,
    onChange: (v: string) => void,
    options: [string, string][],
  ) => (
    <label className="text-xs text-ink-3" htmlFor={`${ids}-${label}`}>
      {t(`translationPackages.review.list.${label as "state" | "kind"}`)}
      <select
        id={`${ids}-${label}`}
        className="mt-1 block h-9 rounded-lg border border-line-strong bg-surface px-2 text-sm text-ink"
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setPage(0);
        }}
      >
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );

  if (!review.items.length) return null;
  return (
    <details className="text-sm" open={review.counts.pending > 0}>
      <summary className="cursor-pointer font-medium text-petrol-strong">
        {t("translationPackages.review.list.title")}
      </summary>
      <div className="mt-3 space-y-3">
        <div className="flex flex-wrap items-end gap-3">
          {select(
            "state",
            state,
            (v) => setState(v as StateFilter),
            (["pending", "reviewed", "sourceChanged", "all"] as const).map((s) => [
              s,
              t(`translationPackages.review.list.states.${s}`),
            ]),
          )}
          {select("kind", kind, (v) => setKind(v as TranslationUnitKind | "all"), [
            ["all", t("translationPackages.review.list.allKinds")],
            ...kinds.map((k): [string, string] => [k, t(`translationPackages.review.kinds.${k}`)]),
          ])}
          {chosen.length > 0 ? (
            <button
              type="button"
              className={buttonStyles.primary}
              disabled={busy !== null}
              onClick={() =>
                void onMark(chosen, "selected").then((ok) => {
                  if (ok) setSelected(new Set());
                })
              }
            >
              {busy === "selected" ? <Spinner size={14} /> : null}
              <span>
                {t("translationPackages.review.list.markSelected", { count: chosen.length })}
              </span>
            </button>
          ) : null}
        </div>
        {shown.length === 0 ? (
          <p className="text-ink-3">{t("translationPackages.review.list.empty")}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[44rem] table-fixed text-left text-sm">
              <thead className="text-xs text-ink-3">
                <tr>
                  <th scope="col" className="w-8 py-2 pr-2">
                    {pageKeys.length ? (
                      <input
                        type="checkbox"
                        aria-label={t("translationPackages.review.list.selectPage")}
                        checked={pageKeys.every((k) => selected.has(k))}
                        onChange={(e) => toggle(pageKeys, e.target.checked)}
                      />
                    ) : null}
                  </th>
                  <th scope="col" className="w-1/5 py-2 pr-3 font-medium">
                    {t("translationPackages.review.list.text")}
                  </th>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    {t("translationPackages.review.list.source", {
                      locale: review.sourceLocale.toUpperCase(),
                    })}
                  </th>
                  <th scope="col" className="py-2 font-medium">
                    {t("translationPackages.review.list.target", {
                      locale: review.locale.toUpperCase(),
                    })}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line align-top">
                {shown.map((i) => (
                  <ReviewRow
                    key={i.key}
                    review={review}
                    item={i}
                    date={date}
                    selected={selected.has(i.key)}
                    selectable={markable(i)}
                    onSelect={(on) => toggle([i.key], on)}
                    editing={editing === i.key}
                    onEdit={(on) => setEditing(on ? i.key : null)}
                    busy={busy !== null}
                    onMark={() => onMark([i.key], "selected")}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
        {filtered.length > PAGE_SIZE ? (
          <div className="flex items-center justify-between gap-3 text-xs text-ink-3">
            <span>
              {t("translationPackages.review.list.range", {
                from: current * PAGE_SIZE + 1,
                to: Math.min(filtered.length, (current + 1) * PAGE_SIZE),
                total: filtered.length,
              })}
            </span>
            <span className="flex gap-2">
              <button
                type="button"
                className={buttonStyles.secondary}
                disabled={current === 0}
                onClick={() => setPage(current - 1)}
              >
                {t("translationPackages.review.list.previous")}
              </button>
              <button
                type="button"
                className={buttonStyles.secondary}
                disabled={current >= pages - 1}
                onClick={() => setPage(current + 1)}
              >
                {t("translationPackages.review.list.next")}
              </button>
            </span>
          </div>
        ) : null}
      </div>
    </details>
  );
}

function ReviewRow({
  review,
  item: i,
  date,
  selected,
  selectable,
  onSelect,
  editing,
  onEdit,
  busy,
  onMark,
}: {
  review: TranslationReviewResponse;
  item: TranslationReviewItem;
  date: Intl.DateTimeFormat;
  selected: boolean;
  selectable: boolean;
  onSelect: (on: boolean) => void;
  editing: boolean;
  onEdit: (on: boolean) => void;
  busy: boolean;
  onMark: () => Promise<boolean>;
}) {
  const t = useT();
  const context = i.context ?? t("translationPackages.review.noContext");
  const canEdit = review.canMark[i.kind] && !i.missing;
  return (
    <tr>
      <td className="py-2 pr-2">
        {selectable ? (
          <input
            type="checkbox"
            aria-label={t("translationPackages.review.list.select", { context, field: i.field })}
            checked={selected}
            onChange={(e) => onSelect(e.target.checked)}
          />
        ) : null}
      </td>
      <td className="space-y-1 py-2 pr-3 text-ink-2">
        <span className="block break-words">{context}</span>
        <code className="block font-mono text-xs text-ink-3">{i.field}</code>
        <span className="flex flex-wrap gap-1">
          {i.state === "reviewed" ? (
            <StatusPill tone="success">{t("translationPackages.review.reviewedCol")}</StatusPill>
          ) : (
            <StatusPill tone="amber">{t("translationPackages.review.pendingCol")}</StatusPill>
          )}
          {i.sourceChanged ? (
            <span title={t("translationPackages.review.list.sourceChangedHint")}>
              <StatusPill tone="danger">
                {t("translationPackages.review.list.sourceChangedBadge")}
              </StatusPill>
            </span>
          ) : null}
          {i.edited ? (
            <StatusPill tone="neutral">{t("translationPackages.review.editedBadge")}</StatusPill>
          ) : null}
          {i.missing ? (
            <StatusPill tone="neutral">{t("translationPackages.review.missingBadge")}</StatusPill>
          ) : null}
        </span>
      </td>
      <td className="py-2 pr-3 text-ink">
        <p
          className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words"
          lang={review.sourceLocale}
        >
          {i.source ?? t("translationPackages.review.list.emptyTarget")}
        </p>
      </td>
      <td className="space-y-2 py-2 text-ink">
        {editing ? (
          <EditForm review={review} item={i} onClose={() => onEdit(false)} />
        ) : (
          <p
            className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words"
            lang={review.locale}
          >
            {i.current ?? t("translationPackages.review.list.emptyTarget")}
          </p>
        )}
        <p className="text-xs text-ink-3">
          {i.reviewedBy && i.reviewedAt
            ? t("translationPackages.review.list.reviewedBy", {
                name: i.reviewedBy.name,
                date: date.format(new Date(i.reviewedAt)),
              })
            : i.importedBy
              ? t("translationPackages.review.list.importedBy", {
                  name: i.importedBy.name,
                  date: date.format(new Date(i.importedAt)),
                })
              : null}
        </p>
        {!editing && (canEdit || selectable) ? (
          <span className="flex flex-wrap gap-2">
            {canEdit ? (
              <button
                type="button"
                className={buttonStyles.secondary}
                disabled={busy}
                onClick={() => onEdit(true)}
              >
                {t("translationPackages.review.list.edit")}
              </button>
            ) : null}
            {selectable ? (
              <button
                type="button"
                className={buttonStyles.secondary}
                disabled={busy}
                onClick={() => void onMark()}
              >
                {t("translationPackages.review.list.markOne")}
              </button>
            ) : null}
          </span>
        ) : null}
      </td>
    </tr>
  );
}

/** Corrects one text: the import of that one unit (same rules; interface texts want a step-up). */
function EditForm({
  review,
  item: i,
  onClose,
}: {
  review: TranslationReviewResponse;
  item: TranslationReviewItem;
  onClose: () => void;
}) {
  const t = useT();
  const router = useRouter();
  const id = useId();
  const step = useStepUp();
  const [text, setText] = useState(i.current ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  function done(res: StaffCall<TranslationReviewEditResponse>) {
    setBusy(false);
    step.clear();
    if (!res.ok) {
      if (res.status === 409) {
        setError(t("translationPackages.review.list.stale"));
        router.refresh();
        return;
      }
      setError(res.message || t("translationPackages.review.list.editFailed"));
      return;
    }
    if (res.data.status === "unchanged" && !res.data.marked) {
      setNote(t("translationPackages.review.list.unchanged"));
      return;
    }
    onClose();
    router.refresh();
  }

  async function save(andMark: boolean) {
    setBusy(true);
    setError(null);
    setNote(null);
    const call = () =>
      postJson<TranslationReviewEditResponse>(TRANSLATION_REVIEW_EDIT_API, {
        siteId: review.siteId,
        locale: review.locale,
        key: i.key,
        text,
        currentHash: i.currentHash,
        markReviewed: andMark,
      });
    await step.run(call, done);
    setBusy(false);
  }

  const tooLong = i.maxLength !== null && text.length > i.maxLength;
  const fieldClass =
    "block h-control w-full rounded-lg border border-line-strong bg-surface px-3 text-sm text-ink focus:border-petrol focus:outline-none focus:ring-4 focus:ring-petrol/15 aria-invalid:border-danger";
  return (
    <div className="space-y-2">
      <label htmlFor={id} className="sr-only">
        {t("translationPackages.review.list.editLabel", {
          context: i.context ?? "",
          field: i.field,
        })}
      </label>
      {i.multiline || text.length > 120 ? (
        <textarea
          id={id}
          className={TEXTAREA}
          lang={review.locale}
          value={text}
          aria-invalid={tooLong || undefined}
          aria-describedby={`${id}-limit`}
          onChange={(e) => setText(e.target.value)}
        />
      ) : (
        <input
          id={id}
          className={fieldClass}
          lang={review.locale}
          value={text}
          aria-invalid={tooLong || undefined}
          aria-describedby={`${id}-limit`}
          onChange={(e) => setText(e.target.value)}
        />
      )}
      {i.maxLength !== null ? (
        <p id={`${id}-limit`} className={tooLong ? "text-xs text-danger" : "text-xs text-ink-3"}>
          {t("translationPackages.review.list.limit", { max: i.maxLength })} ({text.length})
        </p>
      ) : null}
      {step.pending ? <StepUpPrompt retry={step.pending} onCancel={step.clear} /> : null}
      {error ? <FormMessage kind="error">{error}</FormMessage> : null}
      {note ? <FormMessage kind="success">{note}</FormMessage> : null}
      <span className="flex flex-wrap gap-2">
        <button
          type="button"
          className={buttonStyles.primary}
          disabled={busy || tooLong || !text.trim()}
          onClick={() => void save(true)}
        >
          {busy ? <Spinner size={14} /> : null}
          <span>{t("translationPackages.review.list.saveAndMark")}</span>
        </button>
        <button
          type="button"
          className={buttonStyles.secondary}
          disabled={busy || tooLong || !text.trim()}
          onClick={() => void save(false)}
        >
          {t("translationPackages.review.list.save")}
        </button>
        <button type="button" className={buttonStyles.secondary} disabled={busy} onClick={onClose}>
          {t("translationPackages.review.list.cancel")}
        </button>
      </span>
    </div>
  );
}

/** The pages and products the drafts belong to, with their publication in this language. */
function PublicationList({ review }: { review: TranslationReviewResponse }) {
  const t = useT();
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<Message>(null);
  const [confirm, setConfirm] = useState<null | {
    entity: CmsEntity;
    action: "publish" | "unpublish";
    waiting: number;
  }>(null);
  const locale = review.locale.toUpperCase();
  const waiting = (id: string) =>
    review.items.filter((i) => i.entityId === id && i.state === "pending").length;
  if (!review.entities.length) return null;

  async function run(entity: CmsEntity, action: "publish" | "unpublish") {
    if (!entity.pageId) return;
    setBusy(entity.id);
    setMessage(null);
    const res =
      action === "publish"
        ? await postJson(`${CMS_API}/pages/${entity.pageId}/publish`, {
            version: entity.draftVersion,
          })
        : await postJson(`${CMS_API}/pages/${entity.pageId}/unpublish`, {
            publicationVersion: entity.publicationVersion,
          });
    setBusy(null);
    setConfirm(null);
    setMessage(
      res.ok
        ? {
            kind: "success",
            text: t(
              action === "publish"
                ? "translationPackages.review.publication.published"
                : "translationPackages.review.publication.unpublished",
            ),
          }
        : {
            kind: "error",
            text: res.message || t("translationPackages.review.publication.failed"),
          },
    );
    router.refresh();
  }

  return (
    <details className="text-sm">
      <summary className="cursor-pointer font-medium text-petrol-strong">
        {t("translationPackages.review.publication.title")}
      </summary>
      <div className="mt-3 space-y-3">
        <p className="text-ink-2">{t("translationPackages.review.publication.intro")}</p>
        {message ? <FormMessage kind={message.kind}>{message.text}</FormMessage> : null}
        <ul className="divide-y divide-line">
          {review.entities.map((e) => {
            const w = waiting(e.id);
            return (
              <li key={`${e.type}:${e.id}`} className="flex flex-wrap items-center gap-2 py-2">
                <span className="text-xs text-ink-3">
                  {t(
                    e.type === "cms_page"
                      ? "translationPackages.review.publication.page"
                      : "translationPackages.review.publication.listing",
                  )}
                </span>
                <span className="min-w-0 flex-1 break-words text-ink">{e.label}</span>
                <StatusPill
                  tone={
                    e.publication === "published"
                      ? "success"
                      : e.publication === "changes"
                        ? "amber"
                        : "neutral"
                  }
                >
                  {t(`translationPackages.review.publication.states.${e.publication}`, { locale })}
                </StatusPill>
                {w > 0 ? (
                  <StatusPill tone="amber">
                    {t("translationPackages.review.publication.waiting", { count: w })}
                  </StatusPill>
                ) : null}
                {e.type === "cms_page" && review.canPublish.cms && e.pageId ? (
                  <span className="flex gap-2">
                    {e.publication !== "published" && e.draftVersion ? (
                      <button
                        type="button"
                        className={buttonStyles.secondary}
                        disabled={busy !== null}
                        onClick={() => setConfirm({ entity: e, action: "publish", waiting: w })}
                      >
                        {busy === e.id ? <Spinner size={14} /> : null}
                        <span>
                          {t(
                            e.publication === "changes"
                              ? "translationPackages.review.publication.publishChanges"
                              : "translationPackages.review.publication.publish",
                          )}
                        </span>
                      </button>
                    ) : null}
                    {e.publication !== "not_published" && e.publicationVersion ? (
                      <button
                        type="button"
                        className={buttonStyles.secondary}
                        disabled={busy !== null}
                        onClick={() => setConfirm({ entity: e, action: "unpublish", waiting: w })}
                      >
                        {t("translationPackages.review.publication.unpublish")}
                      </button>
                    ) : null}
                  </span>
                ) : null}
                {e.type === "listing" ? (
                  <Link
                    href={`/products/${e.productId}`}
                    className="text-petrol-strong underline-offset-2 hover:underline"
                  >
                    {t("translationPackages.review.publication.openProduct")}
                  </Link>
                ) : null}
              </li>
            );
          })}
        </ul>
      </div>
      {confirm ? (
        <ConfirmDialog
          title={confirm.entity.label}
          text={
            confirm.action === "unpublish"
              ? t("translationPackages.review.publication.confirmUnpublish", { locale })
              : confirm.waiting > 0
                ? t("translationPackages.review.publication.confirmWaiting", {
                    count: confirm.waiting,
                  })
                : undefined
          }
          confirmLabel={t(
            confirm.action === "publish"
              ? "translationPackages.review.publication.publish"
              : "translationPackages.review.publication.unpublish",
          )}
          cancelLabel={t("translationPackages.review.list.cancel")}
          danger={confirm.action === "unpublish"}
          pending={busy !== null}
          onConfirm={() => void run(confirm.entity, confirm.action)}
          onCancel={() => setConfirm(null)}
        />
      ) : null}
    </details>
  );
}
