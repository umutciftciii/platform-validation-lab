import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { archivo } from "@/lib/fonts";
import { PREBUILT_LOCALES } from "@/lib/locale-routing";
import { readyLocale } from "@/lib/page-locale";
import "../globals.css";

// DP-207: static defaults only. noindex is the fail-closed default: a page is indexable only when
// its own metadata says so at request time (lib/seo.ts pageMetadata: production, DP_SEO_INDEXING=on
// and a public origin). Canonical URL and Open Graph come per page from the same helper.
export const metadata: Metadata = {
  title: "Dream Petroleum BV",
  applicationName: "Dream Petroleum BV",
  robots: { index: false, follow: false },
};

/**
 * ML-3 (DP-236, ADR-028 D3): the root layout of every page, one per language (`/en`, `/nl`), so
 * `<html lang>` is the page's language. Which language a visitor may see is data (`proxy.ts`
 * answers 404 under a language that is not public); the routes exist for both.
 */
export function generateStaticParams() {
  return PREBUILT_LOCALES.map((locale) => ({ locale }));
}

export default async function LocaleLayout({ children, params }: LayoutProps<"/[locale]">) {
  const { locale } = await params;
  // ML-ADMIN-B (B5): a language made public in the admin is a route language without a deploy
  // (the proxy has already refused it while it is not public).
  if ((await readyLocale(locale)) !== locale) notFound();
  return (
    <html lang={locale} className={`${archivo.variable} antialiased`}>
      <body>{children}</body>
    </html>
  );
}
