/**
 * Member sessions on the public sites (DP-039, ADR-037; session policy of ADR-013, CUSTOMER).
 *
 * - The session id is 256 random bits in `__Host-dp_member_session` (Secure, HttpOnly, Path=/,
 *   SameSite=Lax, persistent for the absolute lifetime); only its SHA-256 is stored.
 * - Every request: cookie -> hash -> Session; kind CUSTOMER, the app of the proxy key and that
 *   app's site, not revoked, within idle (7 days) and absolute (30 days) time, same
 *   `securityVersion` as the user, user ACTIVE customer. A staff account never gets a site session
 *   (CHECK + trigger in the database, `mayOpenSession`).
 * - At most ten live sessions per user and site app; an eleventh revokes the oldest.
 * - Rotation on login and on the member's own password change.
 */
import { Inject, Injectable } from "@nestjs/common";
import { MEMBER_SESSION_COOKIE } from "@dream/contracts";
import type { SessionRevokeReason } from "../../generated/prisma/client.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { generateToken, hashToken, isWellFormedToken } from "../auth/tokens.js";
import type { Db } from "../db.js";
import { ApiError } from "../http/api-error.js";
import { Clock } from "../http/clock.js";
import type { AuthAppValue } from "../http/proxy-keys.js";
import type { RequestContext } from "../http/request-context.js";
import { SESSION_POLICIES } from "../session-policy.js";

const POLICY = SESSION_POLICIES.CUSTOMER;
const MINUTE = 60_000;
const TOUCH_INTERVAL_MS = 60_000;

export type SiteApp = Exclude<AuthAppValue, "ADMIN">;

export function memberSessionCookie(value: string, maxAgeSec: number): string {
  return `${MEMBER_SESSION_COOKIE}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${Math.max(0, Math.floor(maxAgeSec))}`;
}

export function clearMemberCookie(): string {
  return `${MEMBER_SESSION_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`;
}

export interface ActiveMemberSession {
  id: string;
  /** The raw token of the presented cookie (the database context of member data). */
  token: string;
  userId: string;
  siteId: string;
  app: SiteApp;
  absoluteExpiresAt: Date;
  user: {
    id: string;
    email: string;
    emailNormalized: string;
    displayName: string | null;
    passwordHash: string | null;
    securityVersion: number;
    lastLoginAt: Date | null;
  };
}

export const memberSessionRequired = () =>
  new ApiError("AUTH_SESSION_REQUIRED", [], {}, [MEMBER_SESSION_COOKIE]);

@Injectable()
export class MemberSessionService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(Clock) private readonly clock: Clock,
  ) {}

  /** Opens a session for a customer on one site; returns the raw token. */
  async open(
    db: Db,
    input: {
      userId: string;
      securityVersion: number;
      siteId: string;
      app: SiteApp;
      ctx: RequestContext;
      now: Date;
    },
  ): Promise<{ token: string; absoluteExpiresAt: Date }> {
    const { now } = input;
    const live = await db.session.findMany({
      where: {
        userId: input.userId,
        app: input.app,
        revokedAt: null,
        idleExpiresAt: { gt: now },
        absoluteExpiresAt: { gt: now },
      },
      orderBy: { createdAt: "asc" },
      select: { id: true },
    });
    const excess = live.length - (POLICY.maxConcurrentSessions - 1);
    if (excess > 0) {
      await db.session.updateMany({
        where: { id: { in: live.slice(0, excess).map((s) => s.id) }, revokedAt: null },
        data: { revokedAt: now, revokedReason: "LIMIT_EXCEEDED" },
      });
    }
    const absolute = new Date(now.getTime() + POLICY.absoluteTimeoutMinutes * MINUTE);
    const idle = new Date(
      Math.min(now.getTime() + POLICY.idleTimeoutMinutes * MINUTE, absolute.getTime()),
    );
    const token = generateToken();
    await db.session.create({
      data: {
        tokenHash: hashToken(token),
        userId: input.userId,
        kind: "CUSTOMER",
        app: input.app,
        siteId: input.siteId,
        securityVersion: input.securityVersion,
        createdAt: now,
        lastSeenAt: now,
        idleExpiresAt: idle,
        absoluteExpiresAt: absolute,
        mfaVerifiedAt: null,
        persistent: true,
        ipPrefix: input.ctx.ipPrefix,
        userAgent: input.ctx.userAgent,
      },
    });
    return { token, absoluteExpiresAt: absolute };
  }

  /** The valid member session of this request on `siteId`, or null. */
  async find(ctx: RequestContext, siteId: string): Promise<ActiveMemberSession | null> {
    if (ctx.app === "ADMIN") return null;
    const raw = ctx.cookies.get(MEMBER_SESSION_COOKIE);
    if (!raw || !isWellFormedToken(raw)) return null;
    const now = this.clock.now();
    const row = await this.prisma.session.findUnique({
      where: { tokenHash: hashToken(raw) },
      select: {
        id: true,
        userId: true,
        kind: true,
        app: true,
        siteId: true,
        securityVersion: true,
        lastSeenAt: true,
        idleExpiresAt: true,
        absoluteExpiresAt: true,
        revokedAt: true,
        user: {
          select: {
            id: true,
            email: true,
            emailNormalized: true,
            displayName: true,
            kind: true,
            status: true,
            passwordHash: true,
            securityVersion: true,
            lastLoginAt: true,
          },
        },
      },
    });
    if (
      !row ||
      row.revokedAt !== null ||
      row.kind !== "CUSTOMER" ||
      row.app !== ctx.app ||
      row.siteId !== siteId ||
      row.idleExpiresAt.getTime() <= now.getTime() ||
      row.absoluteExpiresAt.getTime() <= now.getTime() ||
      row.securityVersion !== row.user.securityVersion ||
      row.user.kind !== "CUSTOMER" ||
      row.user.status !== "ACTIVE"
    ) {
      return null;
    }
    if (now.getTime() - row.lastSeenAt.getTime() >= TOUCH_INTERVAL_MS) {
      const idleExpiresAt = new Date(
        Math.min(
          now.getTime() + POLICY.idleTimeoutMinutes * MINUTE,
          row.absoluteExpiresAt.getTime(),
        ),
      );
      await this.prisma.session.updateMany({
        where: { id: row.id, revokedAt: null },
        data: { lastSeenAt: now, idleExpiresAt },
      });
    }
    return {
      id: row.id,
      token: raw,
      userId: row.userId,
      siteId,
      app: ctx.app,
      absoluteExpiresAt: row.absoluteExpiresAt,
      user: {
        id: row.user.id,
        email: row.user.email,
        emailNormalized: row.user.emailNormalized,
        displayName: row.user.displayName,
        passwordHash: row.user.passwordHash,
        securityVersion: row.user.securityVersion,
        lastLoginAt: row.user.lastLoginAt,
      },
    };
  }

  async require(ctx: RequestContext, siteId: string): Promise<ActiveMemberSession> {
    const s = await this.find(ctx, siteId);
    if (!s) throw memberSessionRequired();
    return s;
  }

  /** The presented session row (any state), for logout and rotation. */
  async presented(ctx: RequestContext): Promise<{ id: string; userId: string } | null> {
    const raw = ctx.cookies.get(MEMBER_SESSION_COOKIE);
    if (!raw || !isWellFormedToken(raw)) return null;
    const row = await this.prisma.session.findUnique({
      where: { tokenHash: hashToken(raw) },
      select: { id: true, userId: true, kind: true },
    });
    return row && row.kind === "CUSTOMER" ? { id: row.id, userId: row.userId } : null;
  }

  async revoke(db: Db, id: string, reason: SessionRevokeReason, now: Date): Promise<boolean> {
    const { count } = await db.session.updateMany({
      where: { id, revokedAt: null },
      data: { revokedAt: now, revokedReason: reason },
    });
    return count === 1;
  }

  async revokeAll(
    db: Db,
    userId: string,
    reason: SessionRevokeReason,
    now: Date,
    exceptId?: string,
  ): Promise<number> {
    const { count } = await db.session.updateMany({
      where: { userId, revokedAt: null, ...(exceptId ? { id: { not: exceptId } } : {}) },
      data: { revokedAt: now, revokedReason: reason },
    });
    return count;
  }
}
