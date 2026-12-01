/**
 * ADM-1 / DP-070: the audit log's filters as URL parameters (a GET form, no client code) and the
 * API path they become. Unknown or malformed values are dropped, so a hand-edited URL never
 * reaches the API as a 400.
 */
import { ADMIN_AUDIT_API, AuditListQuerySchema, type AuditOutcome } from "@dream/contracts";

export interface AuditFilters {
  site: string;
  outcome: AuditOutcome | "";
  action: string;
  before: string;
}

const first = (v: string | string[] | undefined): string =>
  (Array.isArray(v) ? v[0] : v)?.trim() ?? "";

export function readAuditFilters(
  params: Record<string, string | string[] | undefined>,
): AuditFilters {
  const raw = {
    site: first(params["site"]),
    outcome: first(params["outcome"]),
    action: first(params["action"]).toLowerCase(),
    before: first(params["before"]),
  };
  const keep = <K extends keyof typeof raw>(key: K) =>
    raw[key] && AuditListQuerySchema.shape[key].safeParse(raw[key]).success ? raw[key] : "";
  return {
    site: keep("site"),
    outcome: keep("outcome") as AuditOutcome | "",
    action: keep("action"),
    before: keep("before"),
  };
}

/** The query string of the filters (without empty values); `before` only when asked. */
export function auditQuery(filters: AuditFilters, withCursor = true): string {
  const q = new URLSearchParams();
  if (filters.site) q.set("site", filters.site);
  if (filters.outcome) q.set("outcome", filters.outcome);
  if (filters.action) q.set("action", filters.action);
  if (withCursor && filters.before) q.set("before", filters.before);
  const s = q.toString();
  return s ? `?${s}` : "";
}

export const auditApiPath = (filters: AuditFilters): string =>
  `${ADMIN_AUDIT_API}${auditQuery(filters)}`;
