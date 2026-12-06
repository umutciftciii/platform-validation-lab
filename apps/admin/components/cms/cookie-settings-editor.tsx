"use client";

/**
 * COOKIE-1 (ADR-035): the editor of a site's cookie settings (`bv.site-cookies`,
 * `corporate.site-cookies`). It replaces the generic field form for these two fragments; saving,
 * publication, history and restore stay the page editor's (one CMS flow, ADR-020), so the site's
 * `content:edit` / `content:publish` permissions and its site scope apply unchanged.
 *
 * What an editor manages here: the consent revision (raised to ask every visitor again), the bar's
 * texts, the button and table labels, the category descriptions and the cookie inventory. Which
 * categories the bar offers follows from the inventory (a category with a cookie in it); the
 * necessary category is always on and the choice cookie (`dp_consent`) is always necessary.
 */
import {
  CONSENT_COOKIE,
  COOKIE_CATEGORY_KEYS,
  cookieConsentRevision,
  optionalCategoriesInUse,
  type CookieBannerLabels,
  type CookieCategoryKey,
  type CookieInventoryItem,
  type CookieSettingsContent,
} from "@dream/contracts";
import type { MessageKey } from "../../lib/i18n/types";
import { Field, FIELD, TEXTAREA } from "../catalog/parts";
import { useT } from "../i18n/locale-provider";
import { Icon } from "../icons";
import { buttonStyles, cx, Panel, StatusPill } from "../ui";
import { IconButton, move } from "./field-form";

type Invalid = (path: string) => true | undefined;

const LABEL_KEYS: readonly (keyof CookieBannerLabels)[] = [
  "acceptAll",
  "rejectOptional",
  "customize",
  "save",
  "alwaysOn",
  "settings",
  "policyLink",
  "saved",
  "inventoryTitle",
  "cookieName",
  "provider",
  "duration",
  "purpose",
  "noOptional",
];
const LONG_LABELS: readonly (keyof CookieBannerLabels)[] = ["saved", "noOptional"];

const newCookie = (category: CookieCategoryKey): CookieInventoryItem => ({
  name: "",
  match: "exact",
  category,
  provider: "",
  party: "first",
  duration: "",
  purpose: "",
});

/** DP-448: the explanation of a refused field, shown under it (role=alert after a save). */
function FieldError({ text }: { text: string | null }) {
  return text ? (
    <p role="alert" className="mt-1 text-xs text-danger">
      {text}
    </p>
  ) : null;
}

export function CookieSettingsEditor({
  value,
  readOnly,
  invalid,
  explain = () => null,
  onChange,
}: {
  value: CookieSettingsContent;
  readOnly: boolean;
  invalid: Invalid;
  /** DP-448: the explanation of the last save's issue on exactly this path, if any. */
  explain?: (path: string) => string | null;
  onChange: (value: CookieSettingsContent) => void;
}) {
  const t = useT();
  // Keys built from the contract's category and label names (all present in both dictionaries).
  const tk = t as unknown as (key: MessageKey) => string;
  const inUse = optionalCategoriesInUse(value.cookies);
  const categoryKeys = value.categories.map((c) => c.key);
  const missing = COOKIE_CATEGORY_KEYS.filter((k) => !categoryKeys.includes(k));
  const categoryName = (k: CookieCategoryKey) =>
    tk(`content.editor.page.cookies.category.${k}` as MessageKey);
  const setCookie = (i: number, patch: Partial<CookieInventoryItem>) =>
    onChange({
      ...value,
      cookies: value.cookies.map((c, j) => (j === i ? { ...c, ...patch } : c)),
    });

  return (
    <div className="space-y-6">
      <Panel
        id="cookie-consent"
        title={t("content.editor.page.cookies.consent.title")}
        description={t("content.editor.page.cookies.consent.description")}
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field
            label={t("content.editor.page.cookies.consent.revision")}
            htmlFor="cookie-revision"
            hint={t("content.editor.page.cookies.consent.revisionHint")}
          >
            <input
              id="cookie-revision"
              type="number"
              min={1}
              max={999}
              step={1}
              value={value.consentRevision}
              readOnly={readOnly}
              // i18n-ignore: the field's path in the API's validation issues
              aria-invalid={invalid("content.consentRevision")}
              onChange={(e) =>
                onChange({ ...value, consentRevision: Number(e.currentTarget.value) || 1 })
              }
              className={FIELD}
            />
          </Field>
          <div className="space-y-2 text-sm">
            <p className="font-medium text-ink">{t("content.editor.page.cookies.consent.inUse")}</p>
            <p className="flex flex-wrap gap-1.5">
              <StatusPill tone="neutral">{categoryName("necessary")}</StatusPill>
              {inUse.map((k) => (
                <StatusPill key={k} tone="amber">
                  {categoryName(k)}
                </StatusPill>
              ))}
            </p>
            <p className="text-ink-3">
              {inUse.length
                ? t("content.editor.page.cookies.consent.bannerShown")
                : t("content.editor.page.cookies.consent.bannerHidden")}
            </p>
            <p className="text-xs text-ink-3">
              {t("content.editor.page.cookies.consent.stored", {
                revision: cookieConsentRevision(value),
              })}
            </p>
          </div>
        </div>
      </Panel>

      <Panel
        id="cookie-banner"
        title={t("content.editor.page.cookies.banner.title")}
        description={t("content.editor.page.cookies.banner.description")}
      >
        <div className="space-y-4">
          <Field
            label={t("content.editor.page.cookies.banner.heading")}
            htmlFor="cookie-banner-title"
          >
            <input
              id="cookie-banner-title"
              maxLength={120}
              value={value.banner.title}
              readOnly={readOnly}
              aria-invalid={invalid("content.banner.title")}
              onChange={(e) =>
                onChange({ ...value, banner: { ...value.banner, title: e.currentTarget.value } })
              }
              className={FIELD}
            />
          </Field>
          <Field label={t("content.editor.page.cookies.banner.text")} htmlFor="cookie-banner-text">
            <textarea
              id="cookie-banner-text"
              rows={4}
              maxLength={800}
              value={value.banner.text}
              readOnly={readOnly}
              aria-invalid={invalid("content.banner.text")}
              onChange={(e) =>
                onChange({ ...value, banner: { ...value.banner, text: e.currentTarget.value } })
              }
              className={TEXTAREA}
            />
          </Field>
        </div>
      </Panel>

      <Panel
        id="cookie-labels"
        title={t("content.editor.page.cookies.labels.title")}
        description={t("content.editor.page.cookies.labels.description")}
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {LABEL_KEYS.map((k) => (
            <div key={k} className={LONG_LABELS.includes(k) ? "sm:col-span-2" : undefined}>
              <Field
                label={tk(`content.editor.page.cookies.labels.${k}` as MessageKey)}
                htmlFor={`cookie-label-${k}`}
              >
                <input
                  id={`cookie-label-${k}`}
                  maxLength={LONG_LABELS.includes(k) ? 300 : 60}
                  value={value.labels[k]}
                  readOnly={readOnly}
                  aria-invalid={invalid(`content.labels.${k}`)}
                  onChange={(e) =>
                    onChange({ ...value, labels: { ...value.labels, [k]: e.currentTarget.value } })
                  }
                  className={FIELD}
                />
              </Field>
            </div>
          ))}
        </div>
      </Panel>

      <Panel
        id="cookie-categories"
        title={t("content.editor.page.cookies.categories.title")}
        description={t("content.editor.page.cookies.categories.description")}
      >
        <FieldError text={explain("content.categories")} />
        <ol className="space-y-4">
          {value.categories.map((c, i) => (
            <li key={c.key} className="space-y-3 rounded-xl border border-line p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="flex items-center gap-2 text-sm font-semibold text-ink">
                  {categoryName(c.key)}
                  <span className="font-mono text-xs font-normal text-ink-3">{c.key}</span>
                  {c.key === "necessary" ? (
                    <StatusPill tone="neutral">
                      {t("content.editor.page.cookies.categories.alwaysOn")}
                    </StatusPill>
                  ) : inUse.includes(c.key) ? (
                    <StatusPill tone="amber">
                      {t("content.editor.page.cookies.categories.offered")}
                    </StatusPill>
                  ) : (
                    <StatusPill tone="neutral">
                      {t("content.editor.page.cookies.categories.notOffered")}
                    </StatusPill>
                  )}
                </p>
                {!readOnly && c.key !== "necessary" ? (
                  <IconButton
                    label={t("content.editor.page.cookies.categories.remove", {
                      category: categoryName(c.key),
                    })}
                    disabled={value.cookies.some((k) => k.category === c.key)}
                    onClick={() =>
                      onChange({ ...value, categories: value.categories.filter((_, j) => j !== i) })
                    }
                  >
                    <Icon name="trash" size={16} />
                  </IconButton>
                ) : null}
              </div>
              <FieldError text={explain(`content.categories.${i}.key`)} />
              <Field
                label={t("content.editor.page.cookies.categories.name")}
                htmlFor={`cookie-cat-${c.key}-title`}
              >
                <input
                  id={`cookie-cat-${c.key}-title`}
                  maxLength={80}
                  value={c.title}
                  readOnly={readOnly}
                  aria-invalid={invalid(`content.categories.${i}.title`)}
                  onChange={(e) =>
                    onChange({
                      ...value,
                      categories: value.categories.map((x, j) =>
                        j === i ? { ...x, title: e.currentTarget.value } : x,
                      ),
                    })
                  }
                  className={FIELD}
                />
              </Field>
              <Field
                label={t("content.editor.page.cookies.categories.text")}
                htmlFor={`cookie-cat-${c.key}-text`}
              >
                <textarea
                  id={`cookie-cat-${c.key}-text`}
                  rows={2}
                  maxLength={600}
                  value={c.description}
                  readOnly={readOnly}
                  aria-invalid={invalid(`content.categories.${i}.description`)}
                  onChange={(e) =>
                    onChange({
                      ...value,
                      categories: value.categories.map((x, j) =>
                        j === i ? { ...x, description: e.currentTarget.value } : x,
                      ),
                    })
                  }
                  className={TEXTAREA}
                />
              </Field>
            </li>
          ))}
        </ol>
        {!readOnly && missing.length ? (
          <div className="mt-4 flex flex-wrap gap-2">
            {missing.map((k) => (
              <button
                key={k}
                type="button"
                className={cx(buttonStyles.secondary, "h-9 px-3 text-sm")}
                onClick={() =>
                  onChange({
                    ...value,
                    categories: [
                      ...value.categories,
                      { key: k, title: categoryName(k), description: "" },
                    ],
                  })
                }
              >
                <Icon name="plus" size={16} />
                <span>
                  {t("content.editor.page.cookies.categories.add", { category: categoryName(k) })}
                </span>
              </button>
            ))}
          </div>
        ) : null}
      </Panel>

      <Panel
        id="cookie-inventory"
        title={t("content.editor.page.cookies.inventory.title")}
        description={t("content.editor.page.cookies.inventory.description", {
          count: value.cookies.length,
        })}
      >
        {value.cookies.length === 0 ? (
          <p className="rounded-xl border border-dashed border-line-strong px-4 py-6 text-center text-sm text-ink-3">
            {t("content.editor.page.cookies.inventory.empty")}
          </p>
        ) : (
          <ol className="space-y-4">
            {value.cookies.map((c, i) => {
              const id = `cookie-${i}`;
              const consent = c.match === "exact" && c.name === CONSENT_COOKIE;
              return (
                <li key={i} className="space-y-3 rounded-xl border border-line p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-mono text-sm font-semibold text-ink">
                      {c.name ? (c.match === "prefix" ? `${c.name}*` : c.name) : "—"}
                    </p>
                    {!readOnly ? (
                      <div className="flex gap-1">
                        <IconButton
                          label={t("content.editor.page.cookies.inventory.up")}
                          disabled={i === 0}
                          onClick={() =>
                            onChange({ ...value, cookies: move(value.cookies, i, i - 1) })
                          }
                        >
                          <Icon name="chevron" size={16} className="-rotate-90" />
                        </IconButton>
                        <IconButton
                          label={t("content.editor.page.cookies.inventory.down")}
                          disabled={i === value.cookies.length - 1}
                          onClick={() =>
                            onChange({ ...value, cookies: move(value.cookies, i, i + 1) })
                          }
                        >
                          <Icon name="chevron" size={16} className="rotate-90" />
                        </IconButton>
                        <IconButton
                          label={t("content.editor.page.cookies.inventory.remove")}
                          disabled={consent}
                          onClick={() =>
                            onChange({ ...value, cookies: value.cookies.filter((_, j) => j !== i) })
                          }
                        >
                          <Icon name="trash" size={16} />
                        </IconButton>
                      </div>
                    ) : null}
                  </div>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                    <Field
                      label={t("content.editor.page.cookies.inventory.name")}
                      htmlFor={`${id}-name`}
                      hint={t("content.editor.page.cookies.inventory.nameHint")}
                    >
                      <input
                        id={`${id}-name`}
                        maxLength={100}
                        spellCheck={false}
                        value={c.name}
                        readOnly={readOnly || consent}
                        aria-invalid={invalid(`content.cookies.${i}.name`)}
                        onChange={(e) => setCookie(i, { name: e.currentTarget.value })}
                        className={cx(FIELD, "font-mono")}
                      />
                      <FieldError text={explain(`content.cookies.${i}.name`)} />
                    </Field>
                    <Field
                      label={t("content.editor.page.cookies.inventory.match")}
                      htmlFor={`${id}-match`}
                    >
                      <select
                        id={`${id}-match`}
                        value={c.match}
                        disabled={readOnly || consent}
                        onChange={(e) =>
                          setCookie(i, {
                            match: e.currentTarget.value as CookieInventoryItem["match"],
                          })
                        }
                        className={FIELD}
                      >
                        <option value="exact">
                          {t("content.editor.page.cookies.inventory.exact")}
                        </option>
                        <option value="prefix">
                          {t("content.editor.page.cookies.inventory.prefix")}
                        </option>
                      </select>
                    </Field>
                    <Field
                      label={t("content.editor.page.cookies.inventory.category")}
                      htmlFor={`${id}-category`}
                    >
                      <select
                        id={`${id}-category`}
                        value={c.category}
                        disabled={readOnly || consent}
                        aria-invalid={invalid(`content.cookies.${i}.category`)}
                        onChange={(e) =>
                          setCookie(i, { category: e.currentTarget.value as CookieCategoryKey })
                        }
                        className={FIELD}
                      >
                        {categoryKeys.map((k) => (
                          <option key={k} value={k}>
                            {categoryName(k)}
                          </option>
                        ))}
                      </select>
                      <FieldError text={explain(`content.cookies.${i}.category`)} />
                    </Field>
                    <Field
                      label={t("content.editor.page.cookies.inventory.provider")}
                      htmlFor={`${id}-provider`}
                    >
                      <input
                        id={`${id}-provider`}
                        maxLength={120}
                        value={c.provider}
                        readOnly={readOnly}
                        aria-invalid={invalid(`content.cookies.${i}.provider`)}
                        onChange={(e) => setCookie(i, { provider: e.currentTarget.value })}
                        className={FIELD}
                      />
                    </Field>
                    <Field
                      label={t("content.editor.page.cookies.inventory.party")}
                      htmlFor={`${id}-party`}
                    >
                      <select
                        id={`${id}-party`}
                        value={c.party}
                        disabled={readOnly}
                        onChange={(e) =>
                          setCookie(i, {
                            party: e.currentTarget.value as CookieInventoryItem["party"],
                          })
                        }
                        className={FIELD}
                      >
                        <option value="first">
                          {t("content.editor.page.cookies.inventory.first")}
                        </option>
                        <option value="third">
                          {t("content.editor.page.cookies.inventory.third")}
                        </option>
                      </select>
                    </Field>
                    <Field
                      label={t("content.editor.page.cookies.inventory.duration")}
                      htmlFor={`${id}-duration`}
                    >
                      <input
                        id={`${id}-duration`}
                        maxLength={80}
                        value={c.duration}
                        readOnly={readOnly}
                        aria-invalid={invalid(`content.cookies.${i}.duration`)}
                        onChange={(e) => setCookie(i, { duration: e.currentTarget.value })}
                        className={FIELD}
                      />
                    </Field>
                  </div>
                  <Field
                    label={t("content.editor.page.cookies.inventory.purpose")}
                    htmlFor={`${id}-purpose`}
                  >
                    <textarea
                      id={`${id}-purpose`}
                      rows={2}
                      maxLength={400}
                      value={c.purpose}
                      readOnly={readOnly}
                      aria-invalid={invalid(`content.cookies.${i}.purpose`)}
                      onChange={(e) => setCookie(i, { purpose: e.currentTarget.value })}
                      className={TEXTAREA}
                    />
                  </Field>
                </li>
              );
            })}
          </ol>
        )}
        {!readOnly ? (
          <button
            type="button"
            className={cx(buttonStyles.secondary, "mt-4 h-9 px-3 text-sm")}
            disabled={value.cookies.length >= 80}
            onClick={() =>
              onChange({ ...value, cookies: [...value.cookies, newCookie("necessary")] })
            }
          >
            <Icon name="plus" size={16} />
            <span>{t("content.editor.page.cookies.inventory.add")}</span>
          </button>
        ) : null}
      </Panel>
    </div>
  );
}
