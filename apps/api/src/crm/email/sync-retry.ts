/**
 * CRM-6 / DP-366: when a failed synchronisation run of a mailbox is tried again. Pure (no Nest,
 * no database) so the unit tests reach it directly.
 */

/** Base retry of a failed run (doubled per failure in a row by the database, ≤ 6 h). */
export const RETRY_SECONDS: Record<string, number> = { rate_limited: 300, provider_refused: 900 };
export const DEFAULT_RETRY_SECONDS = 120;

/**
 * DP-366: the base retry of a failed run: the code's own, or the provider's Retry-After when it
 * asks for longer (the database doubles the base per failure in a row, so the wait is never
 * shorter than Retry-After; at most 6 h).
 */
export function retrySecondsFor(code: string, retryAfter: number | null): number {
  const base = RETRY_SECONDS[code] ?? DEFAULT_RETRY_SECONDS;
  return retryAfter !== null ? Math.max(base, Math.min(retryAfter, 21_600)) : base;
}
