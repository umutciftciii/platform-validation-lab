/**
 * EMAIL-SETUP E3 (DP-369, ADR-032 D23): the providers' quotas — what kind of limit an answer is,
 * how long the mailbox waits after it, and how far apart history pages run. Pure (no Nest, no
 * database), so the unit tests reach every rule.
 *
 * Gmail (published usage limits, 2026): per user and project 6,000 quota units a minute; a page
 * of the listing costs 5 units, a history page 2, a message read 20 (metadata) or 60 (full).
 * Batch requests are counted per inner request (no quota saved), so none are used. Microsoft
 * Graph: per app and mailbox 10,000 requests in 10 minutes and at most 4 concurrent requests;
 * throttling answers 429 (or 503) with Retry-After. IMAP: no published quota; connections only.
 *
 * Rules:
 *   - the provider's Retry-After is always waited (plus up to 10 % so instances do not return
 *     together); without one, base · 2^strikes with ±50 % jitter (at most 6 h; a daily quota at
 *     least an hour);
 *   - a quota answer is not a failure: no new consent, the error back-off is not raised;
 *   - strikes go up by one per quota answer and down by one per complete page (a single good page
 *     does not forget the history), and each strike halves the history stream's pace (to 1/8);
 *   - requests are never made in parallel to go faster.
 */
import type { CrmMailboxProvider } from "@dream/contracts";
import type { MailProviderError, UsageMeter } from "./providers/types.js";

/** Gmail quota units per method (Gmail API usage limits). */
export const GMAIL_UNITS = {
  profile: 5,
  list: 5,
  history: 2,
  metadata: 20,
  full: 60,
  /** DP-392: messages.modify (the UNREAD label). */
  modify: 5,
} as const;

/** Gmail: per user and project per minute (the provider's limit). */
export const GMAIL_UNITS_PER_MINUTE_LIMIT = 6_000;
/** Gmail: what the history stream plans to use a minute (2/3 of the limit: room for new mail). */
export const GMAIL_UNITS_PER_MINUTE_BUDGET = 4_000;
/** Graph: requests a minute the history stream plans (the limit is 1,000 a minute per mailbox). */
export const GRAPH_REQUESTS_PER_MINUTE_BUDGET = 400;

export type QuotaKind =
  /** Gmail userRateLimitExceeded: the per-user rate. */
  | "user_rate"
  /** Gmail rateLimitExceeded / RESOURCE_EXHAUSTED: the per-minute rate. */
  | "rate"
  /** Too many concurrent requests (Gmail 429, Graph MailboxConcurrency). */
  | "concurrency"
  /** A daily quota (Gmail dailyLimitExceeded / quotaExceeded). */
  | "daily"
  /** Throttled without more detail (Graph 429 / 503 with Retry-After, any other 429). */
  | "throttled";

/** Base wait of a quota answer without Retry-After, seconds (doubled per strike). */
export const QUOTA_BASE_SECONDS: Record<QuotaKind, number> = {
  user_rate: 60,
  rate: 60,
  concurrency: 15,
  throttled: 30,
  daily: 3_600,
};
export const QUOTA_MAX_SECONDS = 21_600;

/** The kind of quota answer, or null when the failure is not one. */
export function quotaKindOf(
  error: Pick<MailProviderError, "code" | "status" | "reason">,
): QuotaKind | null {
  if (error.code !== "rate_limited") return null;
  const r = (error.reason ?? "").toLowerCase();
  if (r.includes("userratelimit")) return "user_rate";
  if (r.includes("daily") || r === "quotaexceeded") return "daily";
  if (r.includes("concurren")) return "concurrency";
  if (r.includes("ratelimit") || r.includes("resource_exhausted")) return "rate";
  return error.status === 403 ? "rate" : "throttled";
}

/**
 * Seconds the mailbox waits after a quota answer. `strikes`: quota answers in a row before this
 * one. `random` in [0, 1).
 */
export function quotaWaitSeconds(
  kind: QuotaKind,
  retryAfter: number | null,
  strikes: number,
  random: () => number = Math.random,
): number {
  if (retryAfter !== null && retryAfter >= 0) {
    // The provider's word: at least that, plus up to 10 % (instances spread out).
    return Math.max(1, Math.ceil(retryAfter * (1 + 0.1 * random())));
  }
  const base = QUOTA_BASE_SECONDS[kind] * 2 ** Math.min(Math.max(strikes, 0), 8);
  const jittered = base * (0.5 + random());
  const floor = kind === "daily" ? QUOTA_BASE_SECONDS.daily : 1;
  return Math.max(floor, Math.min(Math.round(jittered), QUOTA_MAX_SECONDS));
}

/**
 * Seconds before the next history page, from what this page cost: Gmail by quota units, Graph by
 * requests, IMAP not at all — each halved per strike (at most to 1/8).
 */
export function paceSeconds(
  provider: CrmMailboxProvider,
  meter: UsageMeter,
  strikes: number,
  budget: { gmailUnitsPerMinute?: number; graphRequestsPerMinute?: number } = {},
): number {
  const slow = 2 ** Math.min(Math.max(strikes, 0), 3);
  let seconds = 0;
  if (provider === "GMAIL") {
    const perMinute = (budget.gmailUnitsPerMinute ?? GMAIL_UNITS_PER_MINUTE_BUDGET) / slow;
    seconds = (meter.units * 60) / perMinute;
  } else if (provider === "MICROSOFT") {
    const perMinute = (budget.graphRequestsPerMinute ?? GRAPH_REQUESTS_PER_MINUTE_BUDGET) / slow;
    seconds = (meter.requests * 60) / perMinute;
  } else if (strikes > 0) {
    seconds = 5 * slow;
  }
  return Math.min(3_600, Math.ceil(seconds));
}
