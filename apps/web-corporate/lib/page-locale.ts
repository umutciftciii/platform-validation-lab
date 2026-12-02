/**
 * ML-ADMIN-B (DP-437, docs/i18n/ml-admin-b-design.md B3/B5): the language of an address segment,
 * made ready for rendering — its interface texts are current (`dictionary(locale)` answers them)
 * and, as the API answers texts only for a public language, a language made public in the admin
 * becomes a route language without a deploy. Anything else is the default language. Every entry
 * (layout, page, metadata, not-found) resolves its language here: they render in parallel.
 * The corporate twin of apps/web-bv/lib/page-locale.ts.
 */
import {
  DEFAULT_LOCALE,
  isLocaleTag,
  isRouteLocale,
  registerSiteLocales,
  type RouteLocale,
} from "@/lib/locale-routing";
import { ensureUi } from "@/lib/ui-texts-api";

export async function readyLocale(value: string | null | undefined): Promise<RouteLocale> {
  if (isLocaleTag(value) && (await ensureUi(value))) registerSiteLocales([value]);
  if (isRouteLocale(value)) return value;
  await ensureUi(DEFAULT_LOCALE);
  return DEFAULT_LOCALE;
}
