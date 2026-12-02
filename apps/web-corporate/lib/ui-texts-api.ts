/**
 * ML-ADMIN-B (DP-437, docs/i18n/ml-admin-b-design.md B3): the interface texts of a language, read
 * from `GET /api/v1/public/cms/ui-texts?locale=` with this site's proxy key, and stored as the live
 * dictionary of lib/i18n (`setLiveTexts`).
 *
 * - The pages of this site render per request (its API reads are `no-store`), so the answer is
 *   kept in memory for 30 s per language: an edit in the admin shows within ~30 s, no deploy.
 *   (web-bv, with Cache Components, uses a `"use cache"` function instead.)
 * - Stale-while-error: a failed read keeps the last good answer for the language; the last good
 *   dictionary also stays in lib/i18n. Without any, `dictionary()` answers the
 *   bundled code dictionary of a prebuilt language, and a language without one keeps its forms
 *   closed (`uiFormsComplete`).
 * - The API answers a language only while it is public (404 otherwise: `ensureUi` is false).
 *
 * Pages resolve their language with `readyLocale` (lib/page-locale.ts), which calls `ensureUi`.
 * The corporate twin of apps/web-bv/lib/ui-texts-api.ts.
 */
import {
  PUBLIC_UI_TEXTS_PATH,
  PublicUiTextsResponseSchema,
  type PublicUiTextsResponse,
} from "@dream/contracts";

import { apiConfig } from "@/lib/api";
import { setLiveTexts } from "@/lib/i18n";

const TIMEOUT_MS = 5_000;
const FRESH_MS = 30_000;

/** The last answer per language (null: not public) and when it was read. */
const memo = new Map<string, { at: number; data: PublicUiTextsResponse | null }>();

/** The API's answer; null when the site is not connected or the language is not public. */
async function fetchUiTexts(locale: string): Promise<PublicUiTextsResponse | null> {
  const config = apiConfig();
  if (!config) return null;
  const res = await fetch(
    `${config.apiUrl}${PUBLIC_UI_TEXTS_PATH}?locale=${encodeURIComponent(locale)}`,
    {
      headers: { "X-DP-Proxy-Key": config.proxyKey, Accept: "application/json" },
      cache: "no-store",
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

/** At most one read per language every 30 s; on a failure the last answer stays (if any). */
async function readUiTexts(locale: string): Promise<PublicUiTextsResponse | null> {
  const hit = memo.get(locale);
  if (hit && Date.now() - hit.at < FRESH_MS) return hit.data;
  try {
    const data = await fetchUiTexts(locale);
    memo.set(locale, { at: Date.now(), data });
    return data;
  } catch (e) {
    if (!hit) throw e;
    // Keep the last answer another 30 s rather than waiting for a failing API on every request.
    memo.set(locale, { at: Date.now(), data: hit.data });
    return hit.data;
  }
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
