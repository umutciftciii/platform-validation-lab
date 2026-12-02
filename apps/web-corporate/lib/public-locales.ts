/**
 * COM-1 (ADR-028 D2/D14): which languages of the corporate site a visitor may see — data
 * (`SiteLocale.public`), read from `GET /api/v1/public/cms/locales` with this site's key, once per
 * `TTL_MS`. While the API cannot answer only the default language counts (fail closed).
 * ML-ADMIN-A (DP-436): the same answer names the visitor default (`defaultLocale`, switched in the
 * admin), where the root (`/`) leads and the `x-default` of hreflang; `DEFAULT_LOCALE` stays the
 * source language.
 */
import { PUBLIC_CMS_API, PublicSiteLocalesResponseSchema } from "@dream/contracts";

import { apiGet } from "@/lib/api";
import { DEFAULT_LOCALE, registerSiteLocales } from "@/lib/locale-routing";

const TTL_MS = 30_000;
interface LocaleAnswer {
  locales: readonly string[];
  defaultLocale: string;
}

let cached: ({ at: number } & LocaleAnswer) | null = null;

async function fetchPublicLocales(): Promise<LocaleAnswer | null> {
  const res = await apiGet(`${PUBLIC_CMS_API}/locales`);
  if (!res?.ok) return null;
  const parsed = PublicSiteLocalesResponseSchema.safeParse(await res.json().catch(() => null));
  if (!parsed.success) {
    console.error("public locales: the response does not match the contract");
    return null;
  }
  return {
    locales: parsed.data.locales.map((l) => l.locale),
    defaultLocale: parsed.data.defaultLocale,
  };
}

async function answer(now: number): Promise<LocaleAnswer | null> {
  if (cached && now - cached.at < TTL_MS) return cached;
  const fresh = await fetchPublicLocales();
  if (fresh) {
    cached = { at: now, ...fresh };
    // ML-ADMIN-B (B5): a public language is a route language from now on (in this module graph).
    registerSiteLocales(fresh.locales);
  }
  return fresh;
}

/** The public languages (cached); null while the API cannot answer and nothing is cached. */
export async function publicLocales(now = Date.now()): Promise<readonly string[] | null> {
  return (await answer(now))?.locales ?? null;
}

/** ML-ADMIN-A: the visitor default (cached); null while the API cannot answer. */
export async function publicDefaultLocale(now = Date.now()): Promise<string | null> {
  return (await answer(now))?.defaultLocale ?? null;
}

/** For pages: the public languages, the default language alone while the API cannot answer. */
export async function visibleLocales(): Promise<readonly string[]> {
  return (await publicLocales()) ?? [DEFAULT_LOCALE];
}
