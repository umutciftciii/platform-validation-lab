"use client";

/**
 * The form of a set of CMS field descriptors (S1/S2, ADR-020 D2): text, link, list, group and
 * registered asset fields. Shared by the section editor of TEMPLATE pages and the editor of
 * designed pages and fragments. A form description, not a page builder: no drag and drop, no
 * layout; lists reorder with buttons.
 */
import {
  cmsAssetRequired,
  cmsFieldsOn,
  cmsMediaRef,
  cmsSiteAssets,
  type CmsField,
} from "@dream/contracts";
import type { ReactNode } from "react";
import { cmsText } from "../../lib/cms-text";
import { INTL_LOCALE } from "../../lib/i18n/config";
import { Field, FIELD, TEXTAREA } from "../catalog/parts";
import { useAdminLocale, useT } from "../i18n/locale-provider";
import { Icon } from "../icons";
import { buttonStyles, cx } from "../ui";
import { ChosenMediaPreview, MediaPickerButton, NewerVersionNotice } from "./media-picker";

export type Value = string | LinkValue | ItemValue[] | ItemValue | null;
export interface LinkValue {
  label: string;
  href: string;
}
export type ItemValue = { [key: string]: Value };

/** Form values of a set of fields, from stored content (or empty). */
export function toValues(fields: readonly CmsField[], source: Record<string, unknown>): ItemValue {
  const out: ItemValue = {};
  for (const f of fields) {
    const v = source[f.key];
    switch (f.type) {
      case "text":
      case "asset":
        out[f.key] = typeof v === "string" ? v : "";
        break;
      case "link": {
        const link = v as Partial<LinkValue> | null | undefined;
        out[f.key] = { label: link?.label ?? "", href: link?.href ?? "" };
        break;
      }
      case "group":
        out[f.key] = toValues(f.fields, (v as Record<string, unknown> | null) ?? {});
        break;
      case "list": {
        const items = Array.isArray(v) ? (v as Record<string, unknown>[]) : [];
        out[f.key] = (items.length ? items : Array.from({ length: f.min }, () => ({}))).map(
          (item) => toValues(f.fields, item),
        );
        break;
      }
    }
  }
  return out;
}

/** Request content of a set of fields: blank optional links and link targets become null. */
export function toContent(
  fields: readonly CmsField[],
  values: ItemValue,
  site?: "BV" | "CORPORATE",
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  // COM-7: a field of another site only (`sites`) is not part of this page's content.
  for (const f of cmsFieldsOn(fields, site)) {
    const v = values[f.key];
    switch (f.type) {
      case "text":
        out[f.key] =
          f.format === "href" && (typeof v !== "string" || !v.trim())
            ? null
            : typeof v === "string"
              ? v
              : "";
        break;
      case "asset":
        // COM-2a (DP-320): an image the page's site may leave empty is stored as null.
        out[f.key] = typeof v === "string" && v ? v : cmsAssetRequired(f, site) ? "" : null;
        break;
      case "link": {
        const link = (v as LinkValue | null) ?? { label: "", href: "" };
        out[f.key] = !f.required && !link.label.trim() && !link.href.trim() ? null : link;
        break;
      }
      case "group":
        out[f.key] = toContent(f.fields, (v as ItemValue | null) ?? {}, site);
        break;
      case "list":
        out[f.key] = ((v as ItemValue[]) ?? []).map((item) => toContent(f.fields, item, site));
        break;
    }
  }
  return out;
}

export function move<T>(list: T[], from: number, to: number): T[] {
  if (to < 0 || to >= list.length) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item as T);
  return next;
}

export function Fields({
  fields,
  values,
  path,
  idPrefix,
  readOnly,
  invalid,
  onChange,
  site = "BV",
}: {
  fields: readonly CmsField[];
  values: ItemValue;
  path: string;
  idPrefix: string;
  readOnly: boolean;
  invalid: (path: string) => true | undefined;
  onChange: (values: ItemValue) => void;
  site?: "BV" | "CORPORATE";
}) {
  const t = useT();
  const locale = useAdminLocale();
  const lower = (s: string) => s.toLocaleLowerCase(INTL_LOCALE[locale]);
  const set = (key: string, v: Value) => onChange({ ...values, [key]: v });
  return (
    <>
      {cmsFieldsOn(fields, site).map((f) => {
        const id = `${idPrefix}-${f.key}`;
        const fieldPath = `${path}.${f.key}`;
        // ML-12c: labels and hints come from @dream/contracts (content.contract).
        const label = cmsText(f.label, t);
        const fieldHint = cmsText(f.hint, t);
        if (f.type === "text") {
          const v = (values[f.key] as string) ?? "";
          // DP-020: a field required together with a sibling (an image's alt text) is never
          // labelled optional; it is required while the sibling has a value.
          const requiredNow = f.requiredWith ? Boolean(values[f.requiredWith]) : false;
          // COM-5 (DP-327): an optional date is labelled optional like a plain text.
          const optional = !f.required && (!f.format || f.format === "date") && !f.requiredWith;
          const hint =
            fieldHint ??
            (f.format === "href"
              ? t("content.editor.fields.hrefHint")
              : f.multiline
                ? `${v.length}/${f.max}`
                : undefined);
          return (
            <Field
              key={f.key}
              label={optional ? t("content.editor.fields.optional", { label }) : label}
              htmlFor={id}
              hint={hint}
            >
              {f.multiline ? (
                <textarea
                  id={id}
                  maxLength={f.max}
                  rows={f.max > 1000 ? 8 : 3}
                  value={v}
                  readOnly={readOnly}
                  aria-required={requiredNow || undefined}
                  aria-invalid={invalid(fieldPath)}
                  onChange={(e) => set(f.key, e.currentTarget.value)}
                  className={TEXTAREA}
                />
              ) : (
                <input
                  id={id}
                  type={f.format === "date" ? "date" : undefined}
                  maxLength={f.max}
                  value={v}
                  readOnly={readOnly}
                  spellCheck={f.format ? false : undefined}
                  aria-required={requiredNow || undefined}
                  aria-invalid={invalid(fieldPath)}
                  onChange={(e) => set(f.key, e.currentTarget.value)}
                  className={cx(FIELD, f.format ? "font-mono text-sm" : undefined)}
                />
              )}
            </Field>
          );
        }
        if (f.type === "asset") {
          const v = (values[f.key] as string) ?? "";
          // DP-320: only this site's files; an image the site may leave empty can be "none".
          const options = cmsSiteAssets(site).filter((a) => f.kinds.includes(a.kind));
          const optionalImage = !cmsAssetRequired(f, site);
          const chosen = options.find((a) => a.src === v);
          // DP-016: a file of this site's media library (the address carries kind and size).
          const library = cmsMediaRef(v);
          const libraryChosen =
            library && library.site === site && f.kinds.includes(library.kind) ? library : null;
          return (
            <Field
              key={f.key}
              label={label}
              htmlFor={id}
              hint={
                fieldHint ??
                (chosen
                  ? t("content.editor.fields.assetChosen", {
                      width: chosen.width,
                      height: chosen.height,
                    })
                  : libraryChosen
                    ? t("content.editor.fields.assetChosenLibrary", {
                        width: libraryChosen.width,
                        height: libraryChosen.height,
                      })
                    : t("content.editor.fields.assetChoose"))
              }
            >
              <select
                id={id}
                value={v}
                disabled={readOnly}
                aria-invalid={invalid(fieldPath)}
                onChange={(e) => set(f.key, e.currentTarget.value)}
                className={cx(FIELD, "font-mono text-sm")}
              >
                {optionalImage ? (
                  <option value="">{t("content.editor.fields.noImage")}</option>
                ) : null}
                {!chosen && !(optionalImage && !v) ? (
                  <option value={v}>
                    {libraryChosen
                      ? t("content.media.picker.current")
                      : v || t("content.editor.fields.choose")}
                  </option>
                ) : null}
                {options.map((a) => (
                  <option key={a.src} value={a.src}>
                    {a.src.replace(/^\/media\//, "")}
                  </option>
                ))}
              </select>
              {libraryChosen ? <ChosenMediaPreview src={libraryChosen.src} /> : null}
              {libraryChosen ? (
                <NewerVersionNotice
                  src={libraryChosen.src}
                  disabled={readOnly}
                  onUse={(src) => set(f.key, src)}
                />
              ) : null}
              <MediaPickerButton
                kinds={f.kinds}
                value={v}
                disabled={readOnly}
                onChoose={(src) => set(f.key, src)}
              />
            </Field>
          );
        }
        if (f.type === "link") {
          const v = (values[f.key] as LinkValue | null) ?? { label: "", href: "" };
          return (
            <fieldset key={f.key} className="rounded-lg border border-line p-3">
              <legend className="px-1 text-sm font-medium text-ink">
                {f.required ? label : t("content.editor.fields.optional", { label })}
              </legend>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)]">
                <Field label={t("content.editor.fields.linkLabel")} htmlFor={`${id}-label`}>
                  <input
                    id={`${id}-label`}
                    maxLength={80}
                    value={v.label}
                    readOnly={readOnly}
                    aria-invalid={
                      invalid(`${fieldPath}.label`) ??
                      (invalid(fieldPath) && !v.label ? true : undefined)
                    }
                    onChange={(e) => set(f.key, { ...v, label: e.currentTarget.value })}
                    className={FIELD}
                  />
                </Field>
                <Field
                  label={t("content.editor.fields.link")}
                  htmlFor={`${id}-href`}
                  hint={t("content.editor.fields.linkHint")}
                >
                  <input
                    id={`${id}-href`}
                    maxLength={500}
                    value={v.href}
                    readOnly={readOnly}
                    spellCheck={false}
                    aria-invalid={
                      invalid(`${fieldPath}.href`) ??
                      (invalid(fieldPath) && !v.href ? true : undefined)
                    }
                    onChange={(e) => set(f.key, { ...v, href: e.currentTarget.value })}
                    className={cx(FIELD, "font-mono text-sm")}
                  />
                </Field>
              </div>
            </fieldset>
          );
        }
        if (f.type === "group") {
          const v = (values[f.key] as ItemValue | null) ?? {};
          return (
            <fieldset
              key={f.key}
              className={cx(
                "space-y-3 rounded-lg border p-3",
                invalid(fieldPath) ? "border-danger/50" : "border-line",
              )}
            >
              <legend className="px-1 text-sm font-medium text-ink">{label}</legend>
              {fieldHint ? <p className="text-xs text-ink-3">{fieldHint}</p> : null}
              <Fields
                fields={f.fields}
                values={v}
                path={fieldPath}
                idPrefix={id}
                readOnly={readOnly}
                invalid={invalid}
                onChange={(next) => set(f.key, next)}
                site={site}
              />
            </fieldset>
          );
        }
        const items = (values[f.key] as ItemValue[]) ?? [];
        const setItems = (next: ItemValue[]) => set(f.key, next);
        const fixed = f.min === f.max;
        const itemLabel = cmsText(f.itemLabel, t);
        const item = lower(itemLabel);
        return (
          <fieldset key={f.key} className="space-y-3">
            <legend className="text-sm font-medium text-ink">
              {label}{" "}
              <span className="font-normal text-ink-3">
                {fixed
                  ? t("content.editor.fields.listCountExact", { n: items.length, min: f.min })
                  : t("content.editor.fields.listCountRange", {
                      n: items.length,
                      min: f.min,
                      max: f.max,
                    })}
              </span>
            </legend>
            {fieldHint ? <p className="text-xs text-ink-3">{fieldHint}</p> : null}
            <ol className="space-y-3">
              {items.map((entry, j) => (
                <li
                  key={j}
                  className={cx(
                    "rounded-lg border bg-surface-2/50 p-3",
                    invalid(`${fieldPath}.${j}`) ? "border-danger/50" : "border-line",
                  )}
                >
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold uppercase tracking-wide text-ink-3">
                      {t("content.editor.fields.item", { item: itemLabel, n: j + 1 })}
                    </span>
                    {!readOnly ? (
                      <div className="flex items-center gap-1">
                        <IconButton
                          label={t("content.editor.fields.moveUp", { item, n: j + 1 })}
                          disabled={j === 0}
                          onClick={() => setItems(move(items, j, j - 1))}
                        >
                          <Icon name="chevron" size={15} className="-rotate-90" />
                        </IconButton>
                        <IconButton
                          label={t("content.editor.fields.moveDown", { item, n: j + 1 })}
                          disabled={j === items.length - 1}
                          onClick={() => setItems(move(items, j, j + 1))}
                        >
                          <Icon name="chevron" size={15} className="rotate-90" />
                        </IconButton>
                        {!fixed ? (
                          <IconButton
                            label={t("content.editor.fields.remove", { item, n: j + 1 })}
                            disabled={items.length <= f.min}
                            onClick={() => setItems(items.filter((_, k) => k !== j))}
                          >
                            <Icon name="trash" size={15} />
                          </IconButton>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                  <div className="space-y-3">
                    <Fields
                      fields={f.fields}
                      values={entry}
                      path={`${fieldPath}.${j}`}
                      idPrefix={`${id}-${j}`}
                      readOnly={readOnly}
                      invalid={invalid}
                      onChange={(v) => setItems(items.map((x, k) => (k === j ? v : x)))}
                      site={site}
                    />
                  </div>
                </li>
              ))}
            </ol>
            {!readOnly && !fixed ? (
              <button
                type="button"
                disabled={items.length >= f.max}
                onClick={() => setItems([...items, toValues(f.fields, {})])}
                className={buttonStyles.secondary}
              >
                <Icon name="plus" size={16} />
                {t("content.editor.fields.add", { item })}
              </button>
            ) : null}
          </fieldset>
        );
      })}
    </>
  );
}

export function IconButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className={cx(buttonStyles.icon, "size-8")}
    >
      {children}
    </button>
  );
}
