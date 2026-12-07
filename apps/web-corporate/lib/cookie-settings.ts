/**
 * COOKIE-1 (ADR-035): the corporate site's cookie settings — the published `corporate.site-cookies`
 * fragment of the page's language and the site's cookie policy, read from the API with this site's
 * key (never BV's: the API takes the site from the key). Read once per request (React `cache`), no
 * longer: a publication shows on the next page.
 *
 * Fail closed: while the API cannot answer, the fragment is not published in the language or the
 * answer does not match the contract, there are no settings — no banner, nothing optional runs,
 * no "Cookie settings" link and no cookie policy page.
 *
 * DP-498: the settings are those of this environment (`cookieSettingsForEnvironment`): while
 * `DP_GA4_MEASUREMENT_ID_CORPORATE` is empty the GA4 cookies are left out of the banner, the
 * settings dialog and the cookie policy's inventory.
 */
import { cache } from "react";
import {
  PUBLIC_COOKIE_SETTINGS_API,
  PublicCookieSettingsResponseSchema,
  cookiePolicyPublication,
  cookieSettingsForEnvironment,
  ga4MeasurementId,
  privacyDeployEnv,
  type PublicCookieSettings,
} from "@dream/contracts";

import { apiGet } from "@/lib/api";
import { localePath, type RouteLocale } from "@/lib/locale-routing";

export const COOKIE_POLICY_PATH = "/cookies";

export const cookieSettings = cache(
  async (locale: RouteLocale): Promise<PublicCookieSettings | null> => {
    const res = await apiGet(`${PUBLIC_COOKIE_SETTINGS_API}?locale=${encodeURIComponent(locale)}`);
    if (!res?.ok) {
      if (res) console.error(`cookie settings: the API answered ${res.status}`);
      return null;
    }
    const parsed = PublicCookieSettingsResponseSchema.safeParse(await res.json().catch(() => null));
    if (!parsed.success) {
      console.error("cookie settings: the response does not match the contract");
      return null;
    }
    // DP-498: without a GA4 measurement id the GA4 cookies are never set: not listed, not asked
    // for, and the banner does not name Google Analytics.
    const settings = parsed.data.settings;
    return settings ? cookieSettingsForEnvironment(settings, { ga4: ga4Id() !== null }) : null;
  },
);

/** The cookie policy gate of this environment for one language (DP-095 rule). */
export async function cookiePolicyGate(
  locale: RouteLocale,
  env: Record<string, string | undefined> = process.env,
) {
  const settings = await cookieSettings(locale);
  return {
    settings,
    gate: cookiePolicyPublication(settings, privacyDeployEnv(env["DP_DEPLOY_ENV"])),
  };
}

/** Whether `/<locale>/cookies` exists here (proxy). */
export async function cookiePolicyAvailable(locale: RouteLocale): Promise<boolean> {
  return (await cookiePolicyGate(locale)).gate.publish;
}

/** The cookie policy's address in this language, or null where it may not be shown. */
export async function cookiePolicyHref(locale: RouteLocale): Promise<string | null> {
  return (await cookiePolicyAvailable(locale)) ? localePath(locale, COOKIE_POLICY_PATH) : null;
}

/** COM-6: GA4 is configured per environment, never in code (null: no GA4 at all). */
export function ga4Id(env: Record<string, string | undefined> = process.env): string | null {
  return ga4MeasurementId(env["DP_GA4_MEASUREMENT_ID_CORPORATE"]);
}
