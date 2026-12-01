/**
 * ADM-1 / DP-070 (roadmap A2): the console's audit log — the STANDARD audit stream of the sites
 * where the viewer holds `audit:read`, and platform events (no site) when it holds it platform-
 * wide. Read in the staff session's database context, so row-level security (DP-125,
 * audit_event_staff_read) applies the same rule again. The protected stream stays in the owner
 * console. Metadata is never returned (it may name resources the viewer cannot open); events are
 * listed newest first, keyset-paginated on (occurredAt, id).
 */
import { Inject, Injectable } from "@nestjs/common";
import { AUDIT_PAGE_DEFAULT, AuditListQuerySchema, type AuditListResponse } from "@dream/contracts";
import { parseBody } from "../iam/http/api-error.js";
import type { RequestContext } from "../iam/http/request-context.js";
import { StaffAccessService, type StaffAccess } from "../iam/staff/access.js";

/** The audit query's filter type, from the staff-context client (no unscoped Prisma import). */
type Tx = Parameters<Parameters<StaffAccess["staffData"]>[0]>[0];
type AuditWhere = NonNullable<NonNullable<Parameters<Tx["auditEvent"]["findMany"]>[0]>["where"]>;

export const AUDIT_READ = "audit:read";
const PLATFORM = { scope: "platform" } as const;

/** `<occurredAt ISO>_<id>`: the last event of a page. */
function cursorOf(event: { occurredAt: Date; id: string }): string {
  return `${event.occurredAt.toISOString()}_${event.id}`;
}

function parseCursor(cursor: string): { at: Date; id: string } | null {
  const i = cursor.lastIndexOf("_");
  const at = new Date(cursor.slice(0, i));
  return Number.isNaN(at.getTime()) ? null : { at, id: cursor.slice(i + 1) };
}

@Injectable()
export class AdminAuditService {
  constructor(@Inject(StaffAccessService) private readonly access: StaffAccessService) {}

  async list(ctx: RequestContext, rawQuery: Record<string, unknown>): Promise<AuditListResponse> {
    const access = await this.access.begin(ctx);
    const query = parseBody(AuditListQuerySchema, single(rawQuery));
    const siteIds = access.sitesWith(AUDIT_READ);
    const platform = access.allows(AUDIT_READ, PLATFORM);
    if (!siteIds.length && !platform) {
      await access.require(AUDIT_READ, PLATFORM, { type: "audit_event", id: null });
    }
    const sites = access.sites
      .filter((s) => siteIds.includes(s.id))
      .map((s) => ({ id: s.id, key: s.key, name: s.name }));
    // A filter on a site the viewer cannot read answers an empty page (no hint that it exists).
    const scope: AuditWhere =
      query.site === "platform"
        ? platform
          ? { siteId: null }
          : { id: { in: [] } }
        : query.site
          ? siteIds.includes(query.site)
            ? { siteId: query.site }
            : { id: { in: [] } }
          : {
              OR: [{ siteId: { in: siteIds } }, ...(platform ? [{ siteId: null }] : [])],
            };
    const cursor = query.before ? parseCursor(query.before) : null;
    const limit = query.limit ?? AUDIT_PAGE_DEFAULT;
    const where: AuditWhere = {
      AND: [
        { stream: "STANDARD" },
        scope,
        ...(query.outcome ? [{ outcome: query.outcome }] : []),
        ...(query.action ? [{ action: { startsWith: query.action } }] : []),
        ...(cursor
          ? [
              {
                OR: [
                  { occurredAt: { lt: cursor.at } },
                  { occurredAt: cursor.at, id: { lt: cursor.id } },
                ],
              },
            ]
          : []),
      ],
    };
    const rows = await access.staffData((tx) =>
      tx.auditEvent.findMany({
        where,
        orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
        take: limit + 1,
        select: {
          id: true,
          occurredAt: true,
          actorType: true,
          actorUserId: true,
          action: true,
          resourceType: true,
          resourceId: true,
          siteId: true,
          outcome: true,
          reason: true,
        },
      }),
    );
    const page = rows.slice(0, limit);
    const names = await access.staffNames([
      ...new Set(page.map((r) => r.actorUserId).filter((id): id is string => id !== null)),
    ]);
    const last = page[page.length - 1];
    return {
      items: page.map((r) => ({
        id: r.id,
        occurredAt: r.occurredAt.toISOString(),
        actorType: r.actorType,
        actor: r.actorUserId ? (names.get(r.actorUserId) ?? null) : null,
        action: r.action,
        resourceType: r.resourceType,
        resourceId: r.resourceId,
        siteId: r.siteId,
        outcome: r.outcome,
        reason: r.reason,
      })),
      nextBefore: rows.length > limit && last ? cursorOf(last) : null,
      sites,
      platform,
    };
  }
}

/** Query values as single strings (a repeated parameter keeps its first value). */
function single(query: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(query)) out[k] = Array.isArray(v) ? v[0] : v;
  return out;
}
