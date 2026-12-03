/**
 * COOKIE-1 (ADR-035 D6): the BV site's cookie settings per language, kept in the server process —
 * no `"use cache"`, so nothing is computed at build time (where the API cannot answer) and served
 * after a deploy: the first request reads the API.
 *
 * - A read is kept for `SETTINGS_TTL_MS` (a publication in the admin shows within seconds);
 *   concurrent requests of one language share one read (proxy, page and footer of one visit).
 * - Fail closed, never stale: an API error, a timeout or an answer off-contract gives no settings
 *   (no banner, nothing optional, no cookie policy) and is remembered for `FAILURE_TTL_MS` only,
 *   so a down API does not make every request wait for the timeout. A last good answer is never
 *   served in its place.
 * - `404` (language not public) and `{ settings: null }` (not published) are answers, not errors.
 *
 * Pure (no Next import) and tested in cookie-settings-store.test.mts; lib/cookie-settings.ts gives
 * it the real API read.
 */
import { PublicCookieSettingsResponseSchema, type PublicCookieSettings } from "@dream/contracts";

export const SETTINGS_TTL_MS = 5_000;
export const FAILURE_TTL_MS = 5_000;

/** What the store needs from an HTTP answer. */
export interface CookieSettingsAnswer {
  status: number;
  json(): Promise<unknown>;
}

/** The settings of an answer, or `undefined` when it is not a valid one (an error). */
export async function settingsOfAnswer(
  answer: CookieSettingsAnswer,
): Promise<PublicCookieSettings | null | undefined> {
  if (answer.status === 404) return null;
  if (answer.status < 200 || answer.status >= 300) return undefined;
  const parsed = PublicCookieSettingsResponseSchema.safeParse(
    await answer.json().catch(() => undefined),
  );
  return parsed.success ? parsed.data.settings : undefined;
}

interface Entry {
  at: number;
  /** undefined: the read failed. */
  settings: PublicCookieSettings | null | undefined;
}

export interface CookieSettingsStore {
  get(locale: string): Promise<PublicCookieSettings | null>;
}

export function createCookieSettingsStore(
  read: (locale: string) => Promise<CookieSettingsAnswer | null>,
  opts: {
    now?: () => number;
    ttlMs?: number;
    failureTtlMs?: number;
    log?: (message: string) => void;
  } = {},
): CookieSettingsStore {
  const now = opts.now ?? Date.now;
  const ttl = opts.ttlMs ?? SETTINGS_TTL_MS;
  const failureTtl = opts.failureTtlMs ?? FAILURE_TTL_MS;
  const log = opts.log ?? ((m: string) => console.error(m));
  const entries = new Map<string, Entry>();
  const inFlight = new Map<string, Promise<PublicCookieSettings | null | undefined>>();

  async function load(locale: string): Promise<PublicCookieSettings | null | undefined> {
    try {
      const answer = await read(locale);
      // No API configured: no settings (an answer, the site simply has none).
      if (!answer) return null;
      const settings = await settingsOfAnswer(answer);
      if (settings === undefined) {
        log(`cookie settings: ${locale} answered ${answer.status} or off-contract`);
      }
      return settings;
    } catch {
      log(`cookie settings: ${locale} request failed (network)`);
      return undefined;
    }
  }

  return {
    async get(locale) {
      const hit = entries.get(locale);
      if (hit && now() - hit.at < (hit.settings === undefined ? failureTtl : ttl)) {
        return hit.settings ?? null;
      }
      let pending = inFlight.get(locale);
      if (!pending) {
        pending = load(locale)
          .then((settings) => {
            entries.set(locale, { at: now(), settings });
            return settings;
          })
          .finally(() => inFlight.delete(locale));
        inFlight.set(locale, pending);
      }
      return (await pending) ?? null;
    },
  };
}
