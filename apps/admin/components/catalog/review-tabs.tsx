"use client";

/**
 * The company review page's tabs (DP-189): Content Review, Missing & Verification, Sources and
 * History. Same behaviour as the product page's tabs (DP-187):
 *
 * - every panel is rendered on the server and stays mounted; an inactive panel is only hidden,
 *   so a comment typed in the decision form survives a tab change;
 * - the active tab is in the URL (`?tab=`, replaced, not pushed), so a reload or a shared link
 *   opens the same tab; `#section` links open the tab that holds the section;
 * - arrow keys, Home and End move between tabs (WAI-ARIA tabs pattern);
 * - DP-191: a tab with unsaved changes (the proposal text editor) carries a dot, and leaving the
 *   page (link, reload, close) with unsaved changes asks first, as on the product page.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import {
  REVIEW_TABS,
  reviewHref,
  reviewTabForHash,
  reviewTabLabel,
  type ReviewListFilters,
  type ReviewTabId,
} from "../../lib/review-tabs";
import { useT } from "../i18n/locale-provider";
import { cx } from "../ui";

interface TabsState {
  active: ReviewTabId;
  select: (tab: ReviewTabId, section?: string) => void;
  proposalId: string;
  site: string | undefined;
  /** DP-190: the list filters the page was opened with; kept in the URL on every TAB change. */
  filters: Partial<ReviewListFilters>;
  setUnsaved: (id: string, tab: ReviewTabId | null, unsaved: boolean) => void;
}

const TabsContext = createContext<TabsState | null>(null);
const NO_FILTERS: Partial<ReviewListFilters> = {};
const PanelContext = createContext<ReviewTabId | null>(null);

const tabDomId = (base: string, tab: ReviewTabId) => `${base}-tab-${tab}`;
const panelDomId = (tab: ReviewTabId) => `review-tab-${tab}`;

export interface ReviewTabBadge {
  count?: number;
  /** A short warning on the tab (e.g. conflicts), read out with the label. */
  alert?: string;
}

export function ReviewTabs({
  proposalId,
  site,
  filters = NO_FILTERS,
  initialTab,
  badges,
  children,
}: {
  proposalId: string;
  site: string | undefined;
  filters?: Partial<ReviewListFilters>;
  initialTab: ReviewTabId;
  badges: Partial<Record<ReviewTabId, ReviewTabBadge>>;
  children: ReactNode;
}) {
  const t = useT();
  const [active, setActive] = useState<ReviewTabId>(initialTab);
  const [lastInitial, setLastInitial] = useState(initialTab);
  if (initialTab !== lastInitial) {
    setLastInitial(initialTab);
    setActive(initialTab);
  }
  const pendingSection = useRef<string | null>(null);
  // Bumped on every selection, so a link to a section of the active tab still scrolls to it.
  const [jump, setJump] = useState(0);
  const topRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const base = useId();
  const [unsaved, setUnsavedMap] = useState<Readonly<Record<string, ReviewTabId | null>>>({});
  const anyUnsaved = Object.keys(unsaved).length > 0;
  const unsavedTabs = new Set(Object.values(unsaved));

  const setUnsaved = useCallback((id: string, tab: ReviewTabId | null, value: boolean) => {
    setUnsavedMap((map) => {
      if (value === id in map) return map;
      const next = { ...map };
      if (value) next[id] = tab;
      else delete next[id];
      return next;
    });
  }, []);

  // Leaving with unsaved changes: reload/close, and in-app links (back link, menu, other pages).
  const leaveText = t("companyReview.tabs.leave");
  useEffect(() => {
    if (!anyUnsaved) return;
    const beforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    const click = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)
        return;
      const a = (e.target as Element | null)?.closest?.("a[href]");
      if (!(a instanceof HTMLAnchorElement)) return;
      if (a.dataset["tabLink"] !== undefined || a.hasAttribute("download")) return;
      if (a.target && a.target !== "_self") return;
      const url = new URL(a.href, window.location.href);
      const here = window.location;
      if (url.pathname === here.pathname && url.search === here.search) return;
      if (!window.confirm(leaveText)) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener("beforeunload", beforeUnload);
    document.addEventListener("click", click, true);
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      document.removeEventListener("click", click, true);
    };
  }, [anyUnsaved, leaveText]);

  const select = useCallback(
    (tab: ReviewTabId, section?: string) => {
      pendingSection.current = section ?? null;
      setActive(tab);
      setJump((n) => n + 1);
      window.history.replaceState(null, "", reviewHref(proposalId, site, tab, filters));
    },
    [proposalId, site, filters],
  );

  // After a tab change: scroll to the asked-for section, else back to the tab bar if the page
  // was scrolled past it; keep the active tab visible inside the scrolling tab bar (phones).
  useEffect(() => {
    const section = pendingSection.current;
    pendingSection.current = null;
    if (section) {
      const el = document.getElementById(section);
      if (el instanceof HTMLDetailsElement) el.open = true;
      el?.scrollIntoView({ block: "start" });
    } else if (topRef.current && topRef.current.getBoundingClientRect().top < 0) {
      topRef.current.scrollIntoView({ block: "start" });
    }
    listRef.current
      ?.querySelector<HTMLElement>('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active, jump]);

  // `#section` links (the former one-page layout, bookmarks): open the tab holding the section.
  useEffect(() => {
    const open = () => {
      const tab = reviewTabForHash(window.location.hash);
      if (tab) select(tab, window.location.hash.slice(1));
    };
    const frame = window.requestAnimationFrame(open);
    window.addEventListener("hashchange", open);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("hashchange", open);
    };
  }, [select]);

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const i = REVIEW_TABS.findIndex((t) => t.id === active);
    let next = -1;
    if (e.key === "ArrowRight") next = (i + 1) % REVIEW_TABS.length;
    else if (e.key === "ArrowLeft") next = (i - 1 + REVIEW_TABS.length) % REVIEW_TABS.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = REVIEW_TABS.length - 1;
    if (next < 0) return;
    e.preventDefault();
    const tab = REVIEW_TABS[next]!.id;
    select(tab);
    document.getElementById(tabDomId(base, tab))?.focus();
  }

  const state = useMemo<TabsState>(
    () => ({ active, select, proposalId, site, filters, setUnsaved }),
    [active, select, proposalId, site, filters, setUnsaved],
  );

  return (
    <TabsContext.Provider value={state}>
      <div ref={topRef} className="scroll-mt-32" />
      <div className="sticky top-14 z-10 -mx-4 border-b border-line bg-bg px-4 sm:top-16 sm:mx-0 sm:px-0">
        <div
          ref={listRef}
          role="tablist"
          aria-label={t("companyReview.tabs.label")}
          onKeyDown={onKeyDown}
          className="-mb-px flex gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {REVIEW_TABS.map((tab) => {
            const selected = tab.id === active;
            const badge = badges[tab.id];
            const dirty = unsavedTabs.has(tab.id);
            return (
              <button
                key={tab.id}
                id={tabDomId(base, tab.id)}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={panelDomId(tab.id)}
                tabIndex={selected ? 0 : -1}
                onClick={() => select(tab.id)}
                className={cx(
                  "relative inline-flex h-11 shrink-0 items-center gap-2 whitespace-nowrap border-b-2 px-3 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-petrol/40 focus-visible:ring-inset",
                  selected
                    ? "border-petrol text-ink"
                    : "border-transparent text-ink-3 hover:border-line-strong hover:text-ink",
                )}
              >
                {reviewTabLabel(tab.id, t)}
                {badge?.count !== undefined ? (
                  <span className="tabular rounded-full bg-surface-2 px-1.5 text-xs text-ink-3 ring-1 ring-line">
                    {badge.count}
                  </span>
                ) : null}
                {badge?.alert ? (
                  <span
                    className="tabular rounded-full bg-danger-soft px-1.5 text-xs font-semibold text-danger ring-1 ring-inset ring-danger/25"
                    title={badge.alert}
                  >
                    !<span className="sr-only">, {badge.alert}</span>
                  </span>
                ) : null}
                {dirty ? (
                  <span
                    className="inline-flex items-center"
                    title={t("companyReview.tabs.unsaved")}
                  >
                    <span aria-hidden="true" className="size-2 rounded-full bg-amber" />
                    <span className="sr-only">{t("companyReview.tabs.unsavedSr")}</span>
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>
      <div className="pt-1">{children}</div>
    </TabsContext.Provider>
  );
}

/** One tab's content; stays mounted (hidden) while another tab is active. */
export function ReviewTabPanel({ tab, children }: { tab: ReviewTabId; children: ReactNode }) {
  const t = useT();
  const tabs = useContext(TabsContext);
  const hidden = tabs ? tabs.active !== tab : false;
  return (
    <PanelContext.Provider value={tab}>
      <div
        id={panelDomId(tab)}
        role="tabpanel"
        aria-label={reviewTabLabel(tab, t)}
        hidden={hidden}
        className="space-y-6 sm:space-y-8"
      >
        {children}
      </div>
    </PanelContext.Provider>
  );
}

/**
 * DP-191: reports whether the calling form has unsaved changes: marks its tab and guards leaving
 * the page. A no-op outside the review tabs.
 */
export function useReviewUnsaved(unsaved: boolean): void {
  const tabs = useContext(TabsContext);
  const tab = useContext(PanelContext);
  const id = useId();
  const setUnsaved = tabs?.setUnsaved;
  useEffect(() => {
    setUnsaved?.(id, tab, unsaved);
  }, [setUnsaved, id, tab, unsaved]);
  useEffect(() => () => setUnsaved?.(id, tab, false), [setUnsaved, id, tab]);
}

/** A link to a tab (and a section in it) of this proposal page. */
export function ReviewTabLink({
  tab,
  section,
  className,
  children,
}: {
  tab: ReviewTabId;
  section?: string;
  className?: string;
  children: ReactNode;
}) {
  const tabs = useContext(TabsContext);
  if (!tabs) return <span className={className}>{children}</span>;
  const href = `${reviewHref(tabs.proposalId, tabs.site, tab, tabs.filters)}${section ? `#${section}` : ""}`;
  return (
    <a
      href={href}
      data-tab-link=""
      className={className}
      onClick={(e: ReactMouseEvent<HTMLAnchorElement>) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        tabs.select(tab, section);
      }}
    >
      {children}
    </a>
  );
}
