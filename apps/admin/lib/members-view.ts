/**
 * Presentation helpers of the Members screen (DP-039, ADR-037): filters from the query string,
 * list links and status tones. Pure (tested in test/members-view.test.ts).
 */
import { CUSTOMER_MEMBERSHIP_STATUSES, type CustomerMembershipStatus } from "@dream/contracts";

export interface MemberFilters {
  q: string;
  site: string;
  status: "" | CustomerMembershipStatus;
  page: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

export function readMemberFilters(
  params: Record<string, string | string[] | undefined>,
): MemberFilters {
  const status = one(params["status"]);
  const site = one(params["site"]);
  const page = Number.parseInt(one(params["page"]), 10);
  return {
    q: one(params["q"]).trim().slice(0, 200),
    site: UUID.test(site) ? site.toLowerCase() : "",
    status: (CUSTOMER_MEMBERSHIP_STATUSES as readonly string[]).includes(status)
      ? (status as CustomerMembershipStatus)
      : "",
    page: Number.isFinite(page) && page >= 1 && page <= 10_000 ? page : 1,
  };
}

/** The API query of the filters (`?siteId=&status=&q=&page=`). */
export function memberListQuery(f: MemberFilters): string {
  const p = new URLSearchParams();
  if (f.site) p.set("siteId", f.site);
  if (f.status) p.set("status", f.status);
  if (f.q) p.set("q", f.q);
  if (f.page > 1) p.set("page", String(f.page));
  const s = p.toString();
  return s ? `?${s}` : "";
}

/** A link of the list screen with these filters. */
export function memberListHref(f: Partial<MemberFilters>): string {
  const p = new URLSearchParams();
  if (f.q) p.set("q", f.q);
  if (f.site) p.set("site", f.site);
  if (f.status) p.set("status", f.status);
  if (f.page && f.page > 1) p.set("page", String(f.page));
  const s = p.toString();
  return s ? `/members?${s}` : "/members";
}

export const hasMemberFilters = (f: MemberFilters) => Boolean(f.q || f.site || f.status);

export const MEMBER_STATUS_TONE: Readonly<
  Record<CustomerMembershipStatus, "neutral" | "amber" | "success" | "danger">
> = {
  PENDING_VERIFICATION: "neutral",
  PENDING_APPROVAL: "amber",
  ACTIVE: "success",
  SUSPENDED: "danger",
};
