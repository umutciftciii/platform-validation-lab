/**
 * ML-ADMIN-B (DP-437, docs/i18n/ml-admin-b-design.md B3): the interface texts of a language, read
 * from `GET /api/v1/public/cms/ui-texts?locale=` with this site's proxy key, and stored as the live
 * dictionary of lib/i18n (`setLiveTexts`).
 *
 * - The read is a cached function (`"use cache"`, revalidated every 30 s), so the static shells
 *   of the pages may use the texts too: an edit in the admin shows within ~30 s, no deploy.
 * - Stale-while-error: a failed revalidation throws, and Next keeps serving the last good entry;
 *   the last good dictionary also stays in lib/i18n. Without any, `dictionary()` answers the
 *   bundled code dictionary of a prebuilt language, and a language without one keeps its forms
 *   closed (`uiFormsComplete`).
 * - The API answers a language only while it is public (404 otherwise: `ensureUi` is false).
 *
 * Pages resolve their language with `readyLocale` (lib/page-locale.ts), which calls `ensureUi`.
 */
import { cacheLife } from "next/cache";
import {
  PUBLIC_UI_TEXTS_PATH,
  PublicUiTextsResponseSchema,
  type PublicUiTextsResponse,
} from "@dream/contracts";

import { catalogConfig } from "@/lib/catalog-api";
import { setLiveTexts } from "@/lib/i18n";

const TIMEOUT_MS = 5_000;

/** The API's answer; null when the site is not connected or the language is not public. */
async function readUiTexts(locale: string): Promise<PublicUiTextsResponse | null> {
  "use cache";
  cacheLife({ stale: 30, revalidate: 30, expire: 86_400 });
  const config = catalogConfig();
  if (!config) return null;
  const res = await fetch(
    `${config.apiUrl}${PUBLIC_UI_TEXTS_PATH}?locale=${encodeURIComponent(locale)}`,
    {
      headers: { "X-DP-Proxy-Key": config.proxyKey, Accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    },
  );
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`ui texts: ${locale} answered ${res.status}`);
  const parsed = PublicUiTextsResponseSchema.safeParse(await res.json().catch(() => null));
  if (!parsed.success || parsed.data.locale !== locale) {
    throw new Error("ui texts: the response does not match the contract");
  }
  return parsed.data;
}

/**
 * Makes `dictionary(locale)` current when the API answers; true when it answered the language
 * (it is public). Never throws: on a failure the last good dictionary stays in use.
 */
export async function ensureUi(locale: string): Promise<boolean> {
  try {
    const data = await readUiTexts(locale);
    if (!data) return false;
    setLiveTexts(locale, data.sourceLocale, data.texts, data.source);
    return true;
  } catch (e) {
    console.error(e instanceof Error ? e.message : "ui texts: request failed (network)");
    return false;
  }
}
