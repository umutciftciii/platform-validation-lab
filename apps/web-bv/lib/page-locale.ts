/**
 * ML-3 (DP-236): the language of the page being rendered, for server components and metadata.
 *
 * Every page of the site lives under `app/[locale]`, so `locale` is a root parameter
 * (`next/root-params`). Routes outside it (the signed previews under `app/(preview)`) have no
 * language in their address: there the default language is used for fixed links (the preview's
 * own CMS links already carry their language, ML-2).
 */
import { locale as rootLocale } from "next/root-params";

import {
  DEFAULT_LOCALE,
  isLocaleTag,
  isRouteLocale,
  localizeHref,
  registerSiteLocales,
  type RouteLocale,
} from "@/lib/locale-routing";
import { ensureUi } from "@/lib/ui-texts-api";

/**
 * ML-ADMIN-B (DP-437, B3/B5): the language of an address segment, made ready for rendering — its
 * interface texts are current (`dictionary(locale)` answers them) and, as the API answers texts
 * only for a public language, a language made public in the admin becomes a route language here
 * without a deploy. Anything else is the default language. Every entry (layout, page, metadata,
 * not-found) resolves its language through here: layouts and pages render in parallel.
 */
export async function readyLocale(value: string | null | undefined): Promise<RouteLocale> {
  if (isLocaleTag(value) && (await ensureUi(value))) registerSiteLocales([value]);
  if (isRouteLocale(value)) return value;
  await ensureUi(DEFAULT_LOCALE);
  return DEFAULT_LOCALE;
}

export async function pageLocale(): Promise<RouteLocale> {
  return readyLocale(await rootLocale());
}

/** `localizeHref` for the page being rendered. */
export async function pageHref(href: string): Promise<string> {
  return localizeHref(await pageLocale(), href);
}
