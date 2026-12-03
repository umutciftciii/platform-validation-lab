import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";

import { CookieInventoryTable, CookieSettingsButton } from "@dream/ui";
import { CatalogShell } from "@/components/products/catalog-shell";
import { privacyLocale } from "@/lib/catalog-locale";
import { cookiePolicyGate } from "@/lib/cookie-settings";
import { dictionary, interpolate } from "@/lib/i18n";
import { localizeHref, type RouteLocale } from "@/lib/locale-routing";

/**
 * Static: the settings are read per request only (never at build time, ADR-035 D6), so the title
 * is the same word in English and Dutch; the page's heading is the CMS label.
 */
export function generateMetadata(): Metadata {
  return {
    title: "Cookies | Dream Petroleum BV",
    // Like the privacy policy: never indexed while it may still be a draft (DP-095).
    robots: { index: false, follow: false },
  };
}

/**
 * COOKIE-1 (ADR-035): the BV site's cookie policy — BV's own published `COOKIE_POLICY` of the
 * page's language (never Corporate's, never a shared text; its values were filled in and frozen at
 * publication) and the cookie inventory of the published `bv.site-cookies` fragment. A wording
 * without legal approval is a draft: shown locally and on staging with the draft notice, a 404 in
 * production (also decided by the proxy).
 */
export default async function CookiePolicyPage() {
  const locale = await privacyLocale();
  const ui = dictionary(locale);
  return (
    <CatalogShell locale={locale} crumbs={[{ label: ui.common.home, href: localizeHref(locale, "/") }]}>
      <Suspense fallback={<div className="h-96 animate-pulse rounded-2xl bg-glass/[0.03]" />}>
        <CookiePolicy locale={locale} />
      </Suspense>
    </CatalogShell>
  );
}

async function CookiePolicy({ locale }: { locale: RouteLocale }) {
  await connection();
  const { settings, gate } = await cookiePolicyGate(locale);
  if (!gate.publish || !settings?.policy) notFound();
  const ui = dictionary(locale).privacy;
  const policy = settings.policy;
  const paragraphs = policy.text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  const categories = settings.categories.filter((c) =>
    settings.cookies.some((k) => k.category === c.key),
  );
  return (
    <article className="cookie-policy mx-auto max-w-3xl pt-6 lg:pt-10">
      {gate.draft ? (
        <div
          role="note"
          className="mb-8 rounded-2xl border border-amber/40 bg-amber/[0.08] px-5 py-4 text-sm text-glass"
        >
          <p className="font-medium">{ui.draftTitle}</p>
          <p className="mt-1 text-steel">{ui.draftText}</p>
          <ul className="mt-2 list-disc space-y-0.5 pl-5 text-steel">
            {gate.blockers.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <h1 className="text-[clamp(1.75rem,4vw,2.75rem)] font-medium leading-[1.08] [font-stretch:115%]">
        {settings.labels.policyLink}
      </h1>
      <p className="mt-3 text-sm text-steel">{interpolate(ui.version, { version: policy.version })}</p>
      {paragraphs.map((p, i) => (
        <p key={i} className="mt-4 whitespace-pre-line leading-relaxed text-glass/90">
          {p}
        </p>
      ))}
      <h2 className="mt-10 text-xl font-medium text-glass">{settings.labels.inventoryTitle}</h2>
      {categories.map((c) => (
        <section key={c.key} id={`cookies-${c.key}`} className="mt-6">
          <h3 className="text-lg font-medium text-glass">{c.title}</h3>
          <p className="mt-2 leading-relaxed text-glass/90">{c.description}</p>
          <CookieInventoryTable settings={settings} category={c.key} />
        </section>
      ))}
      <p className="mt-8">
        <CookieSettingsButton label={settings.labels.settings} className="dp-cookie-btn" />
      </p>
    </article>
  );
}
