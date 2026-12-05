import type { Metadata } from "next";
import type { ReactNode } from "react";

import { CatalogShell } from "@/components/products/catalog-shell";
import { dictionary } from "@/lib/i18n";
import { localizeHref, type RouteLocale } from "@/lib/locale-routing";

/**
 * DP-039 (ADR-037): the frame of the member area pages — the site's navigation and footer
 * (CatalogShell), a breadcrumb, the page title and intro. Member pages are never indexed.
 */
export function memberMetadata(title: string): Metadata {
  return { title, robots: { index: false, follow: false } };
}

export function MemberFrame({
  locale,
  path,
  title,
  intro,
  children,
}: {
  locale: RouteLocale;
  path: string;
  title: string;
  intro?: string;
  children: ReactNode;
}) {
  const ui = dictionary(locale);
  return (
    <CatalogShell
      locale={locale}
      path={path}
      crumbs={[{ label: ui.common.home, href: localizeHref(locale, "/") }, { label: ui.member.eyebrow }]}
    >
      <section className="member-page">
        <h1 className="member-page-title">{title}</h1>
        {intro ? <p className="member-page-intro">{intro}</p> : <div className="mb-7" />}
        {children}
      </section>
    </CatalogShell>
  );
}

export function MemberFallback() {
  return <div className="h-72 animate-pulse rounded-2xl bg-glass/[0.03]" />;
}
