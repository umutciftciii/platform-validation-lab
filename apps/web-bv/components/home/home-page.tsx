import ApplicationsShowcase from "@/components/ui/applications-showcase";
import CtlTechnology from "@/components/ui/ctl-technology";
import ProductGroupsShowcase from "@/components/ui/product-groups-showcase";
import ServicesShowcase from "@/components/ui/services-showcase";
import { HashScroll } from "@/components/hash-scroll";
import {
  HomeInsights,
  HomeMarkets,
  HomePartnership,
  HomePortfolio,
} from "@/components/home/home-extras";
import SiteFooter from "@/components/ui/site-footer";
import SiteNav from "@/components/ui/site-nav";
import SpatialDepthHero from "@/components/ui/spatial-depth-hero";
import type { CmsPageView, HomeFeeds } from "@/lib/cms-home";
import { dictionary } from "@/lib/i18n";
import { DEFAULT_LOCALE, type RouteLocale } from "@/lib/locale-routing";

/**
 * The BV home page (CMS S2): the same components, order and markup as the former
 * /demo/iccsyn-hero-products, filled from one CMS view. A fragment that is not published
 * (navigation, footer) is left out; nothing is filled from code. DP-513: the optional sections
 * (portfolio, partnership, markets, insights, closing call) sit between them, each hidden without
 * its CMS group; `feeds` are the live catalogue categories and published articles they list.
 * DP-515: the CMS closing call is no longer rendered: the footer's call closes the page.
 */
export function HomePage({
  view,
  feeds = { categories: [], articles: [] },
}: {
  view: CmsPageView;
  feeds?: HomeFeeds;
}) {
  const { home } = view;
  const { extras } = home;
  return (
    <>
      {view.preview ? <PreviewBanner locale={view.locale} /> : null}
      {view.nav ? <SiteNav content={view.nav} /> : null}
      <main>
        <SpatialDepthHero content={home.hero} />
        <ProductGroupsShowcase {...home.productGroups} />
        <HomePortfolio section={extras.portfolio} categories={feeds.categories} locale={view.locale} />
        <ServicesShowcase {...home.services} />
        <HomePartnership section={extras.partnership} />
        <CtlTechnology {...home.ctl} />
        <ApplicationsShowcase {...home.applications} />
        <HomeMarkets section={extras.markets} />
        <HomeInsights section={extras.insights} articles={feeds.articles} locale={view.locale} />
      </main>
      {/* DP-515: the footer's call is the home page's one closing call, staged larger here. */}
      {view.footer ? <SiteFooter content={view.footer} variant="home" /> : null}
      <HashScroll />
    </>
  );
}

/** Fixed at the bottom so it never moves the page's own layout (preview only). */
export function PreviewBanner({ locale = DEFAULT_LOCALE }: { locale?: RouteLocale }) {
  return (
    <div
      role="status"
      className="fixed inset-x-0 bottom-0 z-[100] flex items-center justify-center gap-2 bg-amber px-4 py-2 text-center text-sm font-medium text-ink"
    >
      {dictionary(locale).home.previewBanner}
    </div>
  );
}

/** Shown when the home page is not published or cannot be read: never the old content. */
export function HomeUnavailable({
  reason,
  locale = DEFAULT_LOCALE,
}: {
  reason: "not_found" | "unavailable";
  locale?: RouteLocale;
}) {
  const ui = dictionary(locale).home.unavailable;
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center bg-ink px-6 text-center">
      <p className="text-xs font-medium uppercase tracking-[0.2em] text-amber">Dream Petroleum BV</p>
      <h1 className="mt-4 text-[clamp(1.75rem,4vw,2.75rem)] font-medium text-glass [font-stretch:115%]">
        {reason === "not_found" ? ui.notFoundTitle : ui.errorTitle}
      </h1>
      <p className="mt-3 max-w-[48ch] text-steel">
        {reason === "not_found" ? ui.notFoundText : ui.errorText}
      </p>
    </main>
  );
}

export function HomeSkeleton() {
  return <main aria-busy="true" className="min-h-dvh bg-ink" />;
}
