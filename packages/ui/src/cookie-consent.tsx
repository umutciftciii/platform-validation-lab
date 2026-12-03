"use client";

/**
 * COOKIE-1 (ADR-035): the cookie consent of both public sites — one component, the site's own
 * styles (`dp-cookie*` classes in each site's globals.css). The rules are in @dream/contracts
 * (cookie-consent.ts); this file only connects them to the page.
 *
 *  - First visit (or a new consent revision): a bar at the bottom of the screen with the banner
 *    text and three buttons of the same look and weight — Accept all, Reject optional, Customize.
 *    Not a modal and no "cookie wall": the page stays usable whatever the visitor does.
 *  - Customize (and "Cookie settings" in the footer): every category with its description and
 *    cookies; necessary is always on, the optional ones are switches that start OFF (or as the
 *    visitor last chose). Save, Accept all and Reject optional are offered there too.
 *  - Nothing optional runs before a grant: the integrations (GA4) start only from the stored choice;
 *    withdrawing stops them at once and removes the first-party cookies of the refused categories.
 *  - A site without an optional category in use never shows the bar; its footer link opens the
 *    panel with the necessary cookies only.
 *  - Rendered on the client only (the stored choice is in the browser; the page may be cached).
 */
import {
  COOKIE_CHOICE_EVENT,
  COOKIE_SETTINGS_OPEN_EVENT,
  NO_GRANTS,
  applyCookieGrants,
  consentCookieAssignment,
  effectiveGrants,
  grantsFor,
  offeredCategories,
  readCookieChoice,
  type CookieConsentEnv,
  type CookieGrants,
  type OptionalCookieCategory,
  type PublicCookieSettings,
} from "@dream/contracts";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

/** Marks the scripts this component adds (optional; removed from the page's control on refusal). */
const SCRIPT_MARK = "dpOptional";

function browserEnv(): CookieConsentEnv {
  return {
    readCookies: () => document.cookie,
    writeCookie: (a) => {
      document.cookie = a;
    },
    hostname: window.location.hostname,
    secure: window.location.protocol === "https:",
    win: window as unknown as Record<string, unknown>,
    addScript: (src) => {
      const s = document.createElement("script");
      s.async = true;
      s.src = src;
      s.dataset[SCRIPT_MARK] = "1";
      document.head.appendChild(s);
    },
    hasScript: (src) =>
      Array.from(document.querySelectorAll<HTMLScriptElement>("script[data-dp-optional]")).some(
        (s) => s.src === src,
      ),
  };
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener(COOKIE_CHOICE_EVENT, onChange);
  return () => window.removeEventListener(COOKIE_CHOICE_EVENT, onChange);
}
/** The raw stored value (a stable string for useSyncExternalStore); null on the server. */
const cookieSnapshot = () => document.cookie;
const serverSnapshot = (): string | null => null;

export interface CookieConsentProps {
  /** The site's published cookie settings in the page's language; null: nothing to show or run. */
  settings: PublicCookieSettings | null;
  /** The cookie policy page where it may be shown in this environment, else null (no link). */
  policyHref: string | null;
  /** GA4 measurement id of the environment (Corporate, COM-6), or null. */
  ga4MeasurementId?: string | null;
}

export function CookieConsent({
  settings,
  policyHref,
  ga4MeasurementId = null,
}: CookieConsentProps) {
  const cookies = useSyncExternalStore(subscribe, cookieSnapshot, serverSnapshot);
  const stored = cookies === null ? null : readCookieChoice(cookies);
  const grants = settings && cookies !== null ? effectiveGrants(settings, stored) : null;
  const decided = grants !== null;
  /** Opened from "Cookie settings" (or Customize): the full panel. */
  const [panel, setPanel] = useState(false);
  const [draft, setDraft] = useState<CookieGrants>(NO_GRANTS);
  const [saved, setSaved] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  /** What opened the panel ("Cookie settings", Customize): focus goes back to it on close. */
  const opener = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const ga4 = ga4MeasurementId ?? null;

  // The page follows the stored choice: optional integrations only once granted, stopped and their
  // cookies removed as soon as they are not (also when a new revision asks again).
  const applied = settings && cookies !== null ? JSON.stringify(grants) : null;
  useEffect(() => {
    if (!settings || applied === null) return;
    applyCookieGrants(browserEnv(), settings, JSON.parse(applied) as CookieGrants | null, { ga4 });
  }, [settings, applied, ga4]);

  const openPanel = useCallback(() => {
    const active = document.activeElement;
    opener.current = active instanceof HTMLElement && active !== document.body ? active : null;
    setDraft(grants ?? NO_GRANTS);
    setSaved(false);
    setPanel(true);
  }, [grants]);

  // "Cookie settings" in the footer.
  useEffect(() => {
    window.addEventListener(COOKIE_SETTINGS_OPEN_EVENT, openPanel);
    return () => window.removeEventListener(COOKIE_SETTINGS_OPEN_EVENT, openPanel);
  }, [openPanel]);

  useEffect(() => {
    if (panel) {
      heading.current?.focus();
      return;
    }
    // Closed (Escape or a choice): back to the control that opened it, if it is still there.
    const back = opener.current;
    opener.current = null;
    if (back?.isConnected) back.focus();
  }, [panel]);

  const choose = useCallback(
    (value: CookieGrants) => {
      if (!settings) return;
      const env = browserEnv();
      env.writeCookie(
        consentCookieAssignment(
          {
            revision: settings.revision,
            grants: value,
            decidedAt: Date.now() / 1000,
            policyVersion: settings.policy?.version ?? null,
          },
          env.secure,
        ),
      );
      window.dispatchEvent(new Event(COOKIE_CHOICE_EVENT));
      setPanel(false);
      setSaved(true);
    },
    [settings],
  );

  if (!settings || cookies === null) return null;
  const offered = offeredCategories(settings);
  const visible = panel || (!decided && offered.length > 0);
  if (!visible) {
    return saved ? (
      <p className="dp-cookie-sr" role="status">
        {settings.labels.saved}
      </p>
    ) : null;
  }
  const { labels } = settings;
  const policyLink = policyHref ? (
    <a href={policyHref} className="dp-cookie-link">
      {labels.policyLink}
    </a>
  ) : null;
  const buttons = (extra?: ReactNode) => (
    <div className="dp-cookie-actions">
      {offered.length > 0 ? (
        <>
          <button
            type="button"
            className="dp-cookie-btn"
            onClick={() => choose(grantsFor(settings, true))}
          >
            {labels.acceptAll}
          </button>
          <button
            type="button"
            className="dp-cookie-btn"
            onClick={() => choose(grantsFor(settings, false))}
          >
            {labels.rejectOptional}
          </button>
        </>
      ) : null}
      {extra}
    </div>
  );

  return (
    <section
      className={panel ? "dp-cookie dp-cookie--panel" : "dp-cookie"}
      role="region"
      aria-labelledby={titleId}
      data-dp-cookie={panel ? "panel" : "banner"}
      onKeyDown={(e) => {
        // A panel opened on request closes with Escape (the first-visit bar stays until a choice).
        if (e.key === "Escape" && panel && decided) setPanel(false);
      }}
    >
      <div className="dp-cookie-inner">
        <div className="dp-cookie-text">
          <h2 id={titleId} ref={heading} tabIndex={-1} className="dp-cookie-title">
            {panel ? labels.settings : settings.banner.title}
          </h2>
          <p>
            {settings.banner.text} {policyLink}
          </p>
        </div>
        {panel ? (
          <form
            className="dp-cookie-panel"
            onSubmit={(e) => {
              e.preventDefault();
              choose(draft);
            }}
          >
            {offered.length === 0 ? <p className="dp-cookie-note">{labels.noOptional}</p> : null}
            <ul className="dp-cookie-categories">
              {settings.categories
                .filter((c) => c.required || c.inUse)
                .map((c) => (
                  <CategoryRow
                    key={c.key}
                    settings={settings}
                    category={c.key}
                    title={c.title}
                    description={c.description}
                    required={c.required}
                    checked={c.required || draft[c.key as OptionalCookieCategory]}
                    onChange={(v) => setDraft({ ...draft, [c.key]: v })}
                  />
                ))}
            </ul>
            {buttons(
              <button type="submit" className="dp-cookie-btn">
                {labels.save}
              </button>,
            )}
          </form>
        ) : (
          buttons(
            <button type="button" className="dp-cookie-btn" onClick={openPanel}>
              {labels.customize}
            </button>,
          )
        )}
      </div>
    </section>
  );
}

function CategoryRow({
  settings,
  category,
  title,
  description,
  required,
  checked,
  onChange,
}: {
  settings: PublicCookieSettings;
  category: string;
  title: string;
  description: string;
  required: boolean;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  const id = useId();
  const items = settings.cookies.filter((c) => c.category === category);
  return (
    <li className="dp-cookie-category" data-category={category}>
      <div className="dp-cookie-category-head">
        {required ? (
          <span className="dp-cookie-category-title">{title}</span>
        ) : (
          <label htmlFor={id} className="dp-cookie-category-title">
            {title}
          </label>
        )}
        {required ? (
          <span className="dp-cookie-always">{settings.labels.alwaysOn}</span>
        ) : (
          <input
            id={id}
            type="checkbox"
            role="switch"
            className="dp-cookie-switch"
            checked={checked}
            onChange={(e) => onChange(e.currentTarget.checked)}
          />
        )}
      </div>
      <p className="dp-cookie-category-text">{description}</p>
      {items.length ? (
        <details className="dp-cookie-details">
          <summary>
            {settings.labels.inventoryTitle} ({items.length})
          </summary>
          <CookieInventoryTable settings={settings} category={category} />
        </details>
      ) : null}
    </li>
  );
}

/** The cookie inventory of a site (all, or one category): name, provider, duration, purpose. */
export function CookieInventoryTable({
  settings,
  category,
}: {
  settings: PublicCookieSettings;
  category?: string;
}) {
  const rows = settings.cookies.filter((c) => !category || c.category === category);
  const { labels } = settings;
  return (
    <div className="dp-cookie-table-wrap">
      <table className="dp-cookie-table">
        <thead>
          <tr>
            <th scope="col">{labels.cookieName}</th>
            <th scope="col">{labels.provider}</th>
            <th scope="col">{labels.duration}</th>
            <th scope="col">{labels.purpose}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((c) => (
            <tr key={`${c.match}:${c.name}`}>
              <td>
                <code>{c.match === "prefix" ? `${c.name}*` : c.name}</code>
              </td>
              <td>{c.provider}</td>
              <td>{c.duration}</td>
              <td>{c.purpose}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The footer's "Cookie settings": reopens the choice (CookieConsent listens). */
export function CookieSettingsButton({ label, className }: { label: string; className?: string }) {
  return (
    <button
      type="button"
      className={className ?? "dp-cookie-settings-link"}
      onClick={() => window.dispatchEvent(new Event(COOKIE_SETTINGS_OPEN_EVENT))}
    >
      {label}
    </button>
  );
}
