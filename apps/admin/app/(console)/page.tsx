import type { Metadata } from "next";
import { Suspense } from "react";
import { ActivityFeed, ActivityFeedSkeleton } from "../../components/dashboard/activity-feed";
import { KpiStrip, KpiStripSkeleton } from "../../components/dashboard/kpi-strip";
import { MastheadSummary } from "../../components/dashboard/masthead-summary";
import { QuickActionsLive, WritePageButton } from "../../components/dashboard/quick-actions";
import {
  ProductReviewPanel,
  ProductReviewSkeleton,
} from "../../components/dashboard/product-review";
import { SessionCard } from "../../components/dashboard/session-card";
import { SiteStatusPanel, SiteStatusSkeleton } from "../../components/dashboard/site-status";
import { RingMotif } from "../../components/icons";
import { formatLongDate, greeting } from "../../lib/format";
import { ADMIN_TIME_ZONE } from "../../lib/i18n/config";
import { getAdminLocale, getTranslator } from "../../lib/i18n/server";
import { requireStaffSession } from "../../lib/server-session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return { title: t("dashboard.overview.title") };
}

export default async function OverviewPage() {
  // The layout checks too, but a layout is not re-rendered on client navigation.
  const session = await requireStaffSession();
  const now = new Date();
  const [t, locale] = [await getTranslator(), await getAdminLocale()];
  const screens = session.features?.screens;
  const firstName =
    session.user.displayName?.split(/\s+/)[0] ?? session.user.email.split("@")[0] ?? "";

  return (
    <div className="space-y-5 sm:space-y-6">
      {/* Masthead: the brand navy and ring motif of the sign-in page, so the console opens in the
          Dream Petroleum identity rather than a generic white page. */}
      <header className="on-rail relative isolate overflow-hidden rounded-2xl bg-masthead px-5 py-5 text-rail-ink shadow-panel ring-1 ring-inset ring-white/5 sm:px-8 sm:py-8">
        <RingMotif
          size={300}
          className="pointer-events-none absolute -right-4 -top-4 -z-10 hidden sm:block"
        />
        <RingMotif
          size={150}
          rings={4}
          className="pointer-events-none absolute -right-2 -top-2 -z-10 sm:hidden"
        />
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between sm:gap-6">
          <div className="min-w-0">
            <p className="type-eyebrow flex items-center gap-2 text-rail-ink-dim">
              <span className="h-px w-4 bg-brand" aria-hidden="true" />
              {formatLongDate(now, ADMIN_TIME_ZONE, locale)}
            </p>
            <h1 className="type-display-title mt-2 text-white">
              {t("dashboard.overview.greeting", {
                greeting: greeting(now, ADMIN_TIME_ZONE, locale),
                name: firstName,
              })}
            </h1>
            <p className="mt-1.5 hidden max-w-[60ch] text-sm text-rail-ink-dim sm:block">
              {t("dashboard.overview.intro")}
            </p>
            <Suspense fallback={null}>
              <MastheadSummary />
            </Suspense>
          </div>
          {/* DP-489: only for a viewer who may create a page (streams; nothing while unknown). */}
          <Suspense fallback={null}>
            <WritePageButton screens={screens} />
          </Suspense>
        </div>
      </header>

      {/* ADM-1 / DP-083: live figures of the sites the viewer reads; each part streams in its own
          boundary with its own loading, empty and error states. */}
      <Suspense fallback={<KpiStripSkeleton t={t} />}>
        <KpiStrip />
      </Suspense>

      {/* DP-489: the actions depend on the viewer's capabilities, so nothing shows until known. */}
      <Suspense fallback={null}>
        <QuickActionsLive screens={screens} />
      </Suspense>

      {/* UI-1: the 12-column grid of the design system, 8 + 4. */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <div className="space-y-5 lg:col-span-8">
          <Suspense fallback={<ProductReviewSkeleton t={t} />}>
            <ProductReviewPanel now={now} />
          </Suspense>
          <Suspense fallback={<ActivityFeedSkeleton t={t} />}>
            <ActivityFeed now={now} />
          </Suspense>
        </div>
        <div className="space-y-5 lg:col-span-4">
          <SessionCard session={session} now={now} t={t} locale={locale} />
          <Suspense fallback={<SiteStatusSkeleton t={t} />}>
            <SiteStatusPanel />
          </Suspense>
        </div>
      </div>
    </div>
  );
}
