/**
 * COOKIE-1 (ADR-035): the BV site's cookie settings — the published `bv.site-cookies` fragment of a
 * language and the site's cookie policy, read from `GET /api/v1/public/cms/cookie-settings` with
 * this site's proxy key (the API takes the site from the key: Corporate's settings are never read
 * here).
 *
 * One store for the proxy, the pages and the footer (lib/cookie-settings-store.ts): read at request
 * time, never at build time, kept a few seconds. Without an answer (API down, fragment not
 * published, answer off-contract) there are no settings: no banner, nothing optional, no "Cookie
 * settings" link and no cookie policy page (fail closed).
 */
import {
  PUBLIC_COOKIE_SETTINGS_API,
  cookiePolicyPublication,
  privacyDeployEnv,
  type PublicCookieSettings,
} from "@dream/contracts";

import { catalogConfig } from "@/lib/catalog-api";
import { createCookieSettingsStore } from "@/lib/cookie-settings-store";
import { localizeHref, type RouteLocale } from "@/lib/locale-routing";

const TIMEOUT_MS = 5_000;
export const COOKIE_POLICY_PATH = "/cookies";

const store = createCookieSettingsStore(async (locale) => {
  const config = catalogConfig();
  if (!config) return null;
  return fetch(
    `${config.apiUrl}${PUBLIC_COOKIE_SETTINGS_API}?locale=${encodeURIComponent(locale)}`,
    {
      headers: { "X-DP-Proxy-Key": config.proxyKey, Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    },
  );
});

/** The published settings of a language, or null (never throws). */
export function cookieSettings(locale: string): Promise<PublicCookieSettings | null> {
  return store.get(locale);
}

/** The cookie policy gate of this environment for one language (DP-095 rule). */
export async function cookiePolicyGate(
  locale: string,
  env: Record<string, string | undefined> = process.env,
) {
  const settings = await cookieSettings(locale);
  return { settings, gate: cookiePolicyPublication(settings, privacyDeployEnv(env["DP_DEPLOY_ENV"])) };
}

/** Whether `/<locale>/cookies` exists here (proxy; the same store as the pages). */
export async function cookiePolicyAvailable(locale: string): Promise<boolean> {
  return (await cookiePolicyGate(locale)).gate.publish;
}

/** The cookie policy's address in this language, or null where it may not be shown. */
export async function cookiePolicyHref(locale: RouteLocale): Promise<string | null> {
  return (await cookiePolicyAvailable(locale)) ? localizeHref(locale, COOKIE_POLICY_PATH) : null;
}
