"use client";

/**
 * DP-016 (ADR-036): the media library of one site (Content › Media) and the parts the editor's
 * picker shares (thumbnail grid, upload button). Browsing needs `media:read` on the site; upload,
 * rename and delete `media:upload` (the API decides; `canManage` only hides what would be refused).
 * A file used by any draft or revision cannot be deleted: the button is disabled with the reason,
 * and the API refuses it as well.
 *
 * DP-456: an item has file versions (a family). The grid shows the newest version of each; the
 * details list every version with its own usage and offer "Upload new version" (same site and
 * kind). DP-452: the details say whether the site serves the file (live content uses it).
 */
import {
  CMS_MEDIA_MIME_TYPES,
  type CmsMediaItem,
  type CmsMediaListResponse,
  type CmsMediaResponse,
} from "@dream/contracts";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, type FormEvent } from "react";
import {
  deleteMedia,
  formatBytes,
  getMedia,
  mediaFileSrc,
  updateMedia,
  uploadMedia,
} from "../../lib/cms-media-client";
import { mediaListHref, type MediaListState } from "../../lib/media-list";
import { ListPager } from "../list-pager";
import { ADMIN_TIME_ZONE, INTL_LOCALE } from "../../lib/i18n/config";
import { useAdminLocale, useT } from "../i18n/locale-provider";
import { useNotice } from "../catalog/notices";
import { Field, FIELD, FormMessage, TEXTAREA } from "../catalog/parts";
import { ConfirmDialog, Dialog, DialogBody, DialogFooter } from "../dialog";
import { Icon } from "../icons";
import { buttonStyles, cx, EmptyState, Spinner, StatusPill } from "../ui";

export type KindFilter = "all" | "image" | "animation";

/** The items a filter shows. */
export function filterItems(items: readonly CmsMediaItem[], kind: KindFilter): CmsMediaItem[] {
  if (kind === "all") return [...items];
  return items.filter((i) => (kind === "animation") === (i.kind === "ANIMATION"));
}

/** A file input and button that uploads each chosen file in turn; `onUploaded` per success. */
export function UploadButton({
  siteId,
  accept = CMS_MEDIA_MIME_TYPES.join(","),
  onUploaded,
  className,
}: {
  siteId: string;
  accept?: string;
  onUploaded: (item: CmsMediaItem) => void;
  className?: string;
}) {
  const t = useT();
  const notify = useNotice();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function send(files: FileList | null) {
    if (!files?.length) return;
    setError(null);
    const errors: string[] = [];
    for (const file of Array.from(files)) {
      setBusy(file.name);
      const res = await uploadMedia(siteId, file);
      if (res.ok) {
        onUploaded(res.data);
        notify?.(t("content.media.upload.done", { name: file.name }));
      } else {
        errors.push(t("content.media.upload.failed", { name: file.name, reason: res.message }));
      }
    }
    setBusy(null);
    if (input.current) input.current.value = "";
    if (errors.length) setError(errors.join(" "));
  }

  return (
    <div className={cx("space-y-2", className)}>
      <input
        ref={input}
        type="file"
        accept={accept}
        multiple
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        data-testid="media-upload-input"
        onChange={(e) => void send(e.currentTarget.files)}
      />
      <button
        type="button"
        className={buttonStyles.primary}
        disabled={busy !== null}
        onClick={() => input.current?.click()}
      >
        {busy ? <Spinner /> : <Icon name="upload" size={16} />}
        <span>
          {busy ? t("content.media.upload.busy", { name: busy }) : t("content.media.upload.button")}
        </span>
      </button>
      {error ? <FormMessage kind="error">{error}</FormMessage> : null}
    </div>
  );
}

/** A thumbnail grid; `onOpen` is called with the item a card was activated for. */
export function MediaGrid({
  items,
  selected,
  onOpen,
  actionLabel,
}: {
  items: readonly CmsMediaItem[];
  /** The src of the file in use (the picker marks it). */
  selected?: string | null;
  onOpen: (item: CmsMediaItem) => void;
  /** Accessible name of a card's button (default: "Show details of {title}"). */
  actionLabel?: (item: CmsMediaItem) => string;
}) {
  const t = useT();
  return (
    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4" data-testid="media-grid">
      {items.map((item) => {
        const isSelected = selected === item.src;
        return (
          <li key={item.id}>
            <button
              type="button"
              onClick={() => onOpen(item)}
              aria-label={
                actionLabel
                  ? actionLabel(item)
                  : t("content.media.card.open", { title: item.title })
              }
              aria-pressed={selected !== undefined ? isSelected : undefined}
              className={cx(
                "group block w-full overflow-hidden rounded-xl border bg-surface text-left transition-colors focus:outline-none focus-visible:ring-4 focus-visible:ring-petrol/25",
                isSelected
                  ? "border-petrol ring-2 ring-petrol/40"
                  : "border-line hover:border-ink-3",
              )}
            >
              <span className="relative block aspect-[4/3] bg-surface-2">
                {/* eslint-disable-next-line @next/next/no-img-element -- private, session-bound bytes */}
                <img
                  src={mediaFileSrc(item.id, "thumb")}
                  alt=""
                  loading="lazy"
                  className="size-full object-contain"
                />
                {item.kind === "ANIMATION" ? (
                  <span className="absolute left-2 top-2">
                    <StatusPill tone="petrol">{t("content.media.card.animation")}</StatusPill>
                  </span>
                ) : null}
              </span>
              <span className="block space-y-0.5 border-t border-line px-3 py-2">
                <span className="block truncate text-sm font-medium text-ink">{item.title}</span>
                <span className="tabular block text-xs text-ink-3">
                  {t("content.media.card.size", {
                    width: item.displayWidth,
                    height: item.displayHeight,
                  })}
                </span>
                <span className="block text-xs text-ink-3">
                  {isSelected
                    ? t("content.media.picker.chosen")
                    : item.usageCount > 0
                      ? t("content.media.card.used", { count: item.usageCount })
                      : t("content.media.card.unused")}
                </span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

const STATE_TONE = { DRAFT: "amber", LIVE: "success", HISTORY: "neutral" } as const;

/** DP-456: a button that uploads a new version of `item` (same site and kind). */
function NewVersionButton({
  item,
  onUploaded,
}: {
  item: CmsMediaItem;
  onUploaded: (item: CmsMediaItem) => void;
}) {
  const t = useT();
  const notify = useNotice();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const accept = CMS_MEDIA_MIME_TYPES.filter(
    (m) => (m === "image/gif") === (item.kind === "ANIMATION"),
  ).join(",");

  async function send(files: FileList | null) {
    const file = files?.[0];
    if (!file) return;
    setError(null);
    setBusy(file.name);
    const res = await uploadMedia(item.siteId, file, item.id);
    setBusy(null);
    if (input.current) input.current.value = "";
    if (!res.ok) return setError(res.message);
    notify?.(t("content.media.detail.newVersionDone", { version: res.data.fileVersion }));
    onUploaded(res.data);
  }

  return (
    <div className="space-y-2">
      <input
        ref={input}
        type="file"
        accept={accept}
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        data-testid="media-version-input"
        onChange={(e) => void send(e.currentTarget.files)}
      />
      <button
        type="button"
        className={buttonStyles.secondary}
        disabled={busy !== null}
        onClick={() => input.current?.click()}
      >
        {busy ? <Spinner /> : <Icon name="upload" size={16} />}
        <span>
          {busy
            ? t("content.media.detail.newVersionBusy", { name: busy })
            : t("content.media.detail.newVersion")}
        </span>
      </button>
      {error ? <FormMessage kind="error">{error}</FormMessage> : null}
    </div>
  );
}

/** The details of one item: preview, facts, usage, versions, title/alt text form, delete. */
export function MediaDetails({
  detail,
  onClose,
  onChanged,
  onDeleted,
  onVersionUploaded,
  onOpenVersion,
}: {
  detail: CmsMediaResponse;
  onClose: () => void;
  onChanged: (item: CmsMediaResponse) => void;
  onDeleted: (id: string) => void;
  onVersionUploaded: (item: CmsMediaItem) => void;
  onOpenVersion: (id: string) => void;
}) {
  const t = useT();
  const locale = useAdminLocale();
  const notify = useNotice();
  const formId = useId();
  const { item, usage, versions, canManage } = detail;
  const [title, setTitle] = useState(item.title);
  const [alt, setAlt] = useState(item.altText ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const dirty = title !== item.title || alt !== (item.altText ?? "");
  const DATE = new Intl.DateTimeFormat(INTL_LOCALE[locale], {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: ADMIN_TIME_ZONE,
  });

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await updateMedia(item.id, { title, altText: alt || null, version: item.version });
    setBusy(false);
    if (!res.ok) return setError(res.message);
    onChanged(res.data);
    notify?.(t("content.media.detail.saved"));
  }

  async function remove() {
    setBusy(true);
    setError(null);
    const res = await deleteMedia(item.id, item.version);
    setBusy(false);
    if (!res.ok) {
      setConfirm(false);
      return setError(res.message);
    }
    notify?.(t("content.media.detail.deleted", { title: item.title }));
    onDeleted(item.id);
  }

  const facts: [string, string][] = [
    [t("content.media.detail.file"), item.originalFilename],
    [t("content.media.detail.type"), item.mimeType],
    [
      t("content.media.detail.uploaded"),
      t("content.media.card.size", { width: item.width, height: item.height }),
    ],
    [
      t("content.media.detail.served"),
      t("content.media.card.size", { width: item.displayWidth, height: item.displayHeight }),
    ],
    [t("content.media.detail.bytes"), formatBytes(item.byteSize, INTL_LOCALE[locale])],
    [t("content.media.detail.by"), item.createdBy.name],
    [t("content.media.detail.at"), DATE.format(new Date(item.createdAt))],
    [t("content.media.detail.address"), item.src],
    [
      t("content.media.detail.fileVersion"),
      t("content.media.detail.fileVersionOf", {
        version: item.fileVersion,
        latest: item.latestVersion,
      }),
    ],
    [
      t("content.media.detail.public"),
      item.live ? t("content.media.detail.publicYes") : t("content.media.detail.publicNo"),
    ],
  ];

  return (
    <>
      <Dialog
        title={item.title}
        size="lg"
        busy={busy}
        dirty={dirty}
        closeLabel={t("content.media.detail.close")}
        onClose={onClose}
      >
        <DialogBody>
          <figure className="overflow-hidden rounded-xl border border-line bg-surface-2">
            {/* eslint-disable-next-line @next/next/no-img-element -- private, session-bound bytes */}
            <img
              src={mediaFileSrc(item.id, "display")}
              alt={t("content.media.detail.previewAlt", { title: item.title })}
              className="mx-auto max-h-72 w-auto max-w-full object-contain"
            />
          </figure>
          <dl className="grid grid-cols-1 gap-x-4 gap-y-1.5 text-sm sm:grid-cols-[10rem_minmax(0,1fr)]">
            {facts.map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-ink-3">{k}</dt>
                <dd className="min-w-0 break-all text-ink">{v}</dd>
              </div>
            ))}
          </dl>
          {item.id !== item.latestId ? (
            <p
              className="rounded-lg bg-surface-2 px-3 py-2 text-sm text-ink-2 ring-1 ring-inset ring-line"
              data-testid="media-older-version"
            >
              {t("content.media.detail.olderVersion", {
                version: item.fileVersion,
                latest: item.latestVersion,
              })}
            </p>
          ) : null}
          <section aria-labelledby={`${formId}-usage`} className="space-y-2">
            <h3 id={`${formId}-usage`} className="text-sm font-semibold text-ink">
              {t("content.media.detail.usage")}
            </h3>
            {usage.length === 0 ? (
              <p className="text-sm text-ink-3">{t("content.media.detail.usageNone")}</p>
            ) : (
              <ul
                className="divide-y divide-line rounded-lg border border-line"
                data-testid="media-usage"
              >
                {usage.map((u) => (
                  <li
                    key={u.pageId}
                    className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm"
                  >
                    <Link
                      href={`/content/${u.pageId}`}
                      className="font-medium text-petrol-strong hover:underline"
                    >
                      {u.title}
                    </Link>
                    <span className="text-xs uppercase text-ink-3">{u.locale}</span>
                    <span className="flex flex-wrap gap-1">
                      {u.states.map((s) => (
                        <StatusPill key={s} tone={STATE_TONE[s]}>
                          {t(`content.media.detail.states.${s}`)}
                        </StatusPill>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section aria-labelledby={`${formId}-versions`} className="space-y-2">
            <h3 id={`${formId}-versions`} className="text-sm font-semibold text-ink">
              {t("content.media.detail.versions")}
            </h3>
            <ul
              className="divide-y divide-line rounded-lg border border-line"
              data-testid="media-versions"
            >
              {versions.map((v) => (
                <li key={v.id} className="space-y-1 px-3 py-2 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    {v.id === item.id ? (
                      <span className="font-medium text-ink" aria-current="true">
                        {t("content.media.detail.versionLabel", { version: v.fileVersion })}
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="font-medium text-petrol-strong hover:underline"
                        onClick={() => onOpenVersion(v.id)}
                      >
                        {t("content.media.detail.versionLabel", { version: v.fileVersion })}
                      </button>
                    )}
                    {v.id === item.latestId ? (
                      <StatusPill tone="petrol">
                        {t("content.media.detail.versionNewest")}
                      </StatusPill>
                    ) : null}
                    {v.live ? (
                      <StatusPill tone="success">
                        {t("content.media.detail.states.LIVE")}
                      </StatusPill>
                    ) : null}
                    <span className="tabular text-xs text-ink-3">
                      {t("content.media.card.size", {
                        width: v.displayWidth,
                        height: v.displayHeight,
                      })}{" "}
                      · {DATE.format(new Date(v.createdAt))} · {v.createdBy.name}
                    </span>
                  </div>
                  {v.usage.length === 0 ? (
                    <p className="text-xs text-ink-3">
                      {t("content.media.detail.versionUsageNone")}
                    </p>
                  ) : (
                    <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
                      {v.usage.map((u) => (
                        <li key={u.pageId} className="flex items-center gap-1">
                          <Link
                            href={`/content/${u.pageId}`}
                            className="text-petrol-strong hover:underline"
                          >
                            {u.title}
                          </Link>
                          <span className="uppercase text-ink-3">{u.locale}</span>
                          <span className="text-ink-3">
                            ({u.states.map((s) => t(`content.media.detail.states.${s}`)).join(", ")}
                            )
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
            {canManage ? (
              <>
                <p className="text-xs text-ink-3">{t("content.media.detail.newVersionHint")}</p>
                <NewVersionButton item={item} onUploaded={onVersionUploaded} />
              </>
            ) : null}
          </section>
          {canManage ? (
            <form id={formId} onSubmit={save} className="space-y-3" noValidate>
              <Field label={t("content.media.detail.title")} htmlFor={`${formId}-title`}>
                <input
                  id={`${formId}-title`}
                  value={title}
                  maxLength={120}
                  required
                  onChange={(e) => setTitle(e.currentTarget.value)}
                  className={FIELD}
                />
              </Field>
              <Field
                label={t("content.media.detail.alt")}
                htmlFor={`${formId}-alt`}
                hint={t("content.media.detail.altHint")}
              >
                <textarea
                  id={`${formId}-alt`}
                  value={alt}
                  maxLength={300}
                  rows={2}
                  onChange={(e) => setAlt(e.currentTarget.value)}
                  className={TEXTAREA}
                />
              </Field>
            </form>
          ) : (
            <p className="text-sm text-ink-3">{t("content.media.detail.notManage")}</p>
          )}
          {usage.length > 0 && canManage ? (
            <p className="text-sm text-ink-3" id={`${formId}-blocked`}>
              {t("content.media.detail.deleteBlocked")}
            </p>
          ) : null}
          {error ? <FormMessage kind="error">{error}</FormMessage> : null}
        </DialogBody>
        <DialogFooter>
          {canManage ? (
            <button
              type="button"
              className={buttonStyles.secondary}
              disabled={busy || usage.length > 0}
              aria-describedby={usage.length > 0 ? `${formId}-blocked` : undefined}
              onClick={() => setConfirm(true)}
            >
              <Icon name="trash" size={16} />
              <span>{t("content.media.detail.delete")}</span>
            </button>
          ) : null}
          {canManage ? (
            <button
              type="submit"
              form={formId}
              className={buttonStyles.primary}
              disabled={busy || !dirty || !title.trim()}
            >
              {busy ? <Spinner /> : null}
              <span>{t("content.media.detail.save")}</span>
            </button>
          ) : null}
        </DialogFooter>
      </Dialog>
      {confirm ? (
        <ConfirmDialog
          title={t("content.media.detail.delete")}
          text={t("content.media.detail.deleteConfirm", { title: item.title })}
          confirmLabel={t("content.media.detail.deleteYes")}
          cancelLabel={t("content.media.detail.cancel")}
          danger
          pending={busy}
          onConfirm={() => void remove()}
          onCancel={() => setConfirm(false)}
        />
      ) : null}
    </>
  );
}

/**
 * Content › Media: the library of one site.
 * UX-SCALE-3 (DP-506): one page from the server (`initial`); kind, search, sort and page are
 * links and a GET form on the address. After an upload, a new version or a delete the page is
 * read again (`router.refresh`); a title or alt text change updates its card in place.
 */
export function MediaLibrary({
  siteId,
  siteParam,
  state,
  initial,
}: {
  siteId: string;
  siteParam: string;
  state: MediaListState;
  initial: CmsMediaListResponse;
}) {
  const t = useT();
  const router = useRouter();
  const [edited, setEdited] = useState<ReadonlyMap<string, CmsMediaItem>>(new Map());
  const [detail, setDetail] = useState<CmsMediaResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const shown = initial.items.map((i) => edited.get(i.id) ?? i);
  const counts = initial.counts;
  const pagination = initial.pagination ?? {
    page: 1,
    pageSize: state.pageSize,
    total: shown.length,
    totalPages: 1,
  };
  const hrefFor = (s: Partial<MediaListState>) => mediaListHref(siteParam, { ...state, ...s });

  async function open(item: Pick<CmsMediaItem, "id">) {
    setError(null);
    const res = await getMedia(item.id);
    if (res.ok) setDetail(res.data);
    else setError(res.message);
  }

  const filters: { key: MediaListState["kind"]; label: string; count: number | undefined }[] = [
    { key: "", label: t("content.media.filter.all"), count: counts?.all },
    { key: "image", label: t("content.media.filter.image"), count: counts?.image },
    { key: "animation", label: t("content.media.filter.animation"), count: counts?.animation },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <p className="max-w-2xl text-sm text-ink-3">{t("content.media.upload.hint")}</p>
        {initial.canManage ? (
          <UploadButton siteId={siteId} onUploaded={() => router.refresh()} />
        ) : null}
      </div>
      {initial.canManage ? null : (
        <p className="rounded-lg bg-surface-2 px-3 py-2 text-sm text-ink-2 ring-1 ring-inset ring-line">
          {t("content.media.readOnly")}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav aria-label={t("content.media.filter.label")} className="flex flex-wrap gap-1">
          {filters.map((f) => (
            <Link
              key={f.key || "all"}
              href={hrefFor({ kind: f.key, page: 1 })}
              aria-current={state.kind === f.key ? "page" : undefined}
              className={cx(
                "rounded-full px-3 py-1.5 text-sm font-medium transition-colors",
                state.kind === f.key
                  ? "bg-petrol-soft text-petrol-strong"
                  : "text-ink-3 hover:text-ink",
              )}
            >
              {f.count === undefined
                ? f.label
                : t("content.media.list.filterCount", { label: f.label, count: f.count })}
            </Link>
          ))}
        </nav>
        <span className="tabular text-sm text-ink-3">
          {t("content.media.count", { count: pagination.total })}
        </span>
      </div>
      <form
        method="get"
        action="/content/media"
        role="search"
        aria-label={t("content.media.list.searchLabel")}
        className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_auto]"
      >
        <input type="hidden" name="site" value={siteParam} />
        {state.kind ? <input type="hidden" name="kind" value={state.kind} /> : null}
        {state.pageSize !== 25 ? (
          <input type="hidden" name="pageSize" value={state.pageSize} />
        ) : null}
        <label className="relative block">
          <span className="sr-only">{t("content.media.list.search")}</span>
          <Icon
            name="search"
            size={17}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-3"
          />
          <input
            type="search"
            name="q"
            defaultValue={state.q}
            maxLength={100}
            placeholder={t("content.media.list.searchPlaceholder")}
            className={cx(FIELD, "pl-9")}
          />
        </label>
        <label>
          <span className="sr-only">{t("content.media.list.sort")}</span>
          <select name="sort" defaultValue={state.sort} className={FIELD}>
            <option value="newest">{t("content.media.list.sorts.newest")}</option>
            <option value="oldest">{t("content.media.list.sorts.oldest")}</option>
            <option value="title">{t("content.media.list.sorts.title")}</option>
          </select>
        </label>
        <div className="flex items-center gap-3">
          <button type="submit" className={cx(buttonStyles.primary, "shrink-0")}>
            {t("content.media.list.apply")}
          </button>
          {state.q ? (
            <Link
              href={hrefFor({ q: "", page: 1 })}
              className="whitespace-nowrap text-sm font-medium text-petrol-strong hover:underline"
            >
              {t("content.media.list.clear")}
            </Link>
          ) : null}
        </div>
      </form>
      {error ? <FormMessage kind="error">{error}</FormMessage> : null}
      {shown.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-line-strong bg-surface">
          <EmptyState icon="image" title={t("content.media.empty.title")}>
            {state.q
              ? t("content.media.list.noMatch")
              : (counts?.all ?? 0) === 0
                ? t("content.media.empty.body")
                : t("content.media.empty.filtered")}
          </EmptyState>
        </div>
      ) : (
        <>
          <MediaGrid items={shown} onOpen={(item) => void open(item)} />
          {initial.pagination ? (
            <ListPager
              pagination={pagination}
              hrefFor={(page, pageSize) => hrefFor({ page, pageSize })}
              t={t}
              label={t("content.media.list.pagerLabel")}
            />
          ) : null}
        </>
      )}
      {detail ? (
        <MediaDetails
          key={`${detail.item.id}-${detail.item.version}`}
          detail={detail}
          onClose={() => setDetail(null)}
          onChanged={(d) => {
            setDetail(d);
            setEdited((m) => new Map(m).set(d.item.id, d.item));
          }}
          onDeleted={() => {
            setDetail(null);
            router.refresh();
          }}
          onVersionUploaded={(item) => {
            // DP-456: the grid shows the family's newest version (read again from the server).
            router.refresh();
            void open(item);
          }}
          onOpenVersion={(id) => void open({ id })}
        />
      ) : null}
    </div>
  );
}
