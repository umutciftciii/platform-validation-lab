"use client";

/**
 * DP-016 (ADR-036): choosing a file of the site's media library in an asset field of the page
 * editor (section images, article covers, link-preview images). The editor tells the fields which
 * site they belong to (MediaLibraryProvider); without it (or without `media:read` on the site) the
 * fields offer the registered static files only, as before. Editors with `media:upload` may upload
 * a new file from the picker and use it at once. Only this site's files are listed: the API lists
 * one site per request, and the API and the database refuse another site's address on save.
 */
import { cmsMediaRef, type CmsAssetKind, type CmsMediaItem } from "@dream/contracts";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { getMedia, listMedia, mediaFileSrc } from "../../lib/cms-media-client";
import { useT } from "../i18n/locale-provider";
import { FormMessage } from "../catalog/parts";
import { Dialog, DialogBody, DialogFooter } from "../dialog";
import { Icon } from "../icons";
import { buttonStyles, Spinner } from "../ui";
import { MediaGrid, UploadButton } from "./media-library";

export interface MediaLibrarySite {
  siteId: string;
  siteName: string;
}

const MediaLibraryContext = createContext<MediaLibrarySite | null>(null);

export function MediaLibraryProvider({
  site,
  children,
}: {
  site: MediaLibrarySite | null;
  children: ReactNode;
}) {
  return <MediaLibraryContext.Provider value={site}>{children}</MediaLibraryContext.Provider>;
}

export function useMediaLibrarySite(): MediaLibrarySite | null {
  return useContext(MediaLibraryContext);
}

/** The upload types a field accepts: GIF for animations, JPEG/PNG/WebP for images. */
export function acceptFor(kinds: readonly CmsAssetKind[]): string {
  const types: string[] = [];
  if (kinds.includes("image")) types.push("image/jpeg", "image/png", "image/webp");
  if (kinds.includes("animation")) types.push("image/gif");
  return types.join(",");
}

/** Whether a library item fits a field (an image field takes images, an animation field GIFs). */
export function fitsKinds(item: CmsMediaItem, kinds: readonly CmsAssetKind[]): boolean {
  return kinds.includes(item.kind === "ANIMATION" ? "animation" : "image");
}

/**
 * DP-456: when the library file chosen in a field has a newer version, says so and offers to use
 * it (in the draft; the live page changes when the draft is published). Nothing without
 * `media:read` on the site or while the newest version is chosen.
 */
export function NewerVersionNotice({
  src,
  disabled,
  onUse,
}: {
  src: string;
  disabled?: boolean;
  onUse: (src: string) => void;
}) {
  const t = useT();
  const site = useMediaLibrarySite();
  const ref = cmsMediaRef(src);
  const id = ref?.id ?? null;
  // The answer is kept with the address it was asked for, so a changed field never shows the
  // previous address's notice (and no state is reset inside the effect).
  const [found, setNewer] = useState<{ forId: string; src: string; version: number } | null>(null);
  useEffect(() => {
    let live = true;
    if (!site || !id) return;
    void getMedia(id).then((res) => {
      if (!live || !res.ok) return;
      const latest = res.data.versions[0];
      if (latest && latest.id !== res.data.item.id) {
        setNewer({ forId: id, src: latest.src, version: latest.fileVersion });
      }
    });
    return () => {
      live = false;
    };
  }, [site, id]);
  const newer = site && found && found.forId === id ? found : null;
  if (!newer) return null;
  return (
    <div
      className="mt-2 flex flex-wrap items-center gap-2 rounded-lg bg-amber-soft/60 px-3 py-2 text-sm text-ink-2 ring-1 ring-inset ring-line"
      data-testid="media-newer-version"
    >
      <span>{t("content.editor.fields.newerVersion", { version: newer.version })}</span>
      {disabled ? null : (
        <button type="button" className={buttonStyles.secondary} onClick={() => onUse(newer.src)}>
          {t("content.editor.fields.useNewerVersion", { version: newer.version })}
        </button>
      )}
    </div>
  );
}

/** A small preview of a library file chosen in a field (admin thumbnail, staff only). */
export function ChosenMediaPreview({ src }: { src: string }) {
  const ref = cmsMediaRef(src);
  if (!ref) return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- private, session-bound bytes
    <img
      src={mediaFileSrc(ref.id, "thumb")}
      alt=""
      className="mt-2 h-24 w-auto max-w-full rounded-lg border border-line bg-surface-2 object-contain"
      data-testid="media-chosen-preview"
    />
  );
}

function PickerDialog({
  site,
  kinds,
  value,
  onChoose,
  onClose,
}: {
  site: MediaLibrarySite;
  kinds: readonly CmsAssetKind[];
  value: string;
  onChoose: (src: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [items, setItems] = useState<CmsMediaItem[] | null>(null);
  const [canManage, setCanManage] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const only = kinds.length === 1 ? kinds[0] : undefined;

  useEffect(() => {
    let live = true;
    void listMedia(site.siteId, only).then((res) => {
      if (!live) return;
      if (res.ok) {
        setItems(res.data.items.filter((i) => fitsKinds(i, kinds)));
        setCanManage(res.data.canManage);
      } else {
        setError(
          res.status === 403
            ? t("content.media.picker.noAccess")
            : t("content.media.picker.failed"),
        );
      }
    });
    return () => {
      live = false;
    };
  }, [site.siteId, only, kinds, t]);

  function choose(item: CmsMediaItem) {
    onChoose(item.src);
    onClose();
  }

  return (
    <Dialog
      title={t("content.media.picker.title", { site: site.siteName })}
      description={
        only === "animation"
          ? t("content.media.picker.animationsOnly")
          : only === "image"
            ? t("content.media.picker.imagesOnly")
            : undefined
      }
      size="lg"
      closeLabel={t("content.media.picker.close")}
      onClose={onClose}
    >
      <DialogBody>
        {canManage ? (
          <UploadButton
            siteId={site.siteId}
            accept={acceptFor(kinds)}
            onUploaded={(item) =>
              setItems((list) =>
                fitsKinds(item, kinds)
                  ? [item, ...(list ?? []).filter((i) => i.id !== item.id)]
                  : list,
              )
            }
          />
        ) : null}
        {error ? <FormMessage kind="error">{error}</FormMessage> : null}
        {items === null && !error ? (
          <p className="flex items-center gap-2 text-sm text-ink-3">
            <Spinner />
            <span>{t("content.media.picker.loading")}</span>
          </p>
        ) : null}
        {items && items.length === 0 ? (
          <p className="text-sm text-ink-3">{t("content.media.picker.empty")}</p>
        ) : null}
        {items && items.length > 0 ? (
          <MediaGrid
            items={items}
            selected={value}
            onOpen={choose}
            actionLabel={(item) => `${t("content.media.picker.use")}: ${item.title}`}
          />
        ) : null}
      </DialogBody>
      <DialogFooter>
        <button type="button" className={buttonStyles.secondary} onClick={onClose}>
          {t("content.media.picker.close")}
        </button>
      </DialogFooter>
    </Dialog>
  );
}

/** The "Choose from the library" button of an asset field (nothing outside a library context). */
export function MediaPickerButton({
  kinds,
  value,
  disabled,
  onChoose,
}: {
  kinds: readonly CmsAssetKind[];
  value: string;
  disabled?: boolean;
  onChoose: (src: string) => void;
}) {
  const t = useT();
  const site = useMediaLibrarySite();
  const [open, setOpen] = useState(false);
  if (!site || disabled) return null;
  return (
    <>
      <button type="button" className={`${buttonStyles.ghost} mt-2`} onClick={() => setOpen(true)}>
        <Icon name="image" size={16} />
        <span>{t("content.media.picker.open")}</span>
      </button>
      {open ? (
        <PickerDialog
          site={site}
          kinds={kinds}
          value={value}
          onChoose={onChoose}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}
