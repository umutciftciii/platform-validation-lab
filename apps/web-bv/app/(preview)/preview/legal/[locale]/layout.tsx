import type { Metadata } from "next";

import { archivo } from "@/lib/fonts";
import { LEGAL_PREVIEW_LOCALES } from "@/lib/legal-preview";
import "../../../../globals.css";

export const metadata: Metadata = {
  title: "TEST · Legal texts · Dream Petroleum BV",
  robots: { index: false, follow: false, nocache: true },
  referrer: "no-referrer",
};

/**
 * DP-496: the root layout of the legal texts' staging preview (`/preview/legal/<locale>/…`). A
 * technical address (the proxy only decides its real 404s), never indexed or cached (next.config
 * headers,
 * robots.txt disallows everything on staging). The pages answer 404 unless the preview is switched
 * on outside production.
 */
/** The preview's languages are known at build time (a root parameter; others are a 404). */
export function generateStaticParams() {
  return LEGAL_PREVIEW_LOCALES.map((locale) => ({ locale }));
}

export default async function LegalPreviewLayout({
  children,
  params,
}: LayoutProps<"/preview/legal/[locale]">) {
  const { locale } = await params;
  const lang = LEGAL_PREVIEW_LOCALES.includes(locale) ? locale : "en";
  return (
    <html lang={lang} className={`${archivo.variable} antialiased`}>
      <body>{children}</body>
    </html>
  );
}
