/**
 * Customer membership on the public sites: registration, e-mail verification, sign-in and
 * sign-out, password reset and change, and the member's own profile (DP-039, ADR-037).
 *
 * Rules (ADR-037; session policy ADR-013 CUSTOMER):
 *  - A registration creates a CUSTOMER user (never staff: the kind is immutable) and a
 *    PENDING_VERIFICATION membership of the proxy key's site. The answer is the same 202 whether
 *    the address is new, already a member, a staff account or anything else (no enumeration);
 *    only the e-mail that follows differs (verification link, "already registered" notice, none).
 *  - Verifying the e-mail activates the user (ACTIVE, emailVerifiedAt) and moves the membership
 *    to PENDING_APPROVAL; staff decide the rest (activate, suspend, reopen). A member may sign in
 *    while the membership waits or is suspended (the site shows the status) but member-only
 *    content opens only for ACTIVE memberships.
 *  - Sign-in follows the staff rules without a second factor (MFA is optional for customers and
 *    not offered yet): progressive delay first, the same 401 for every failure, one 409
 *    CONFLICT_STATE (detail email/unverified) only after a correct password.
 *  - Password reset: a 30-minute link of this site; the new password bumps the security version
 *    (every session and token dies). Password change: the current password, then rotation.
 *  - Customer actions are audited as SYSTEM events about the customer (USER events are staff
 *    events, DP-125 K2); e-mail addresses are masked, passwords and tokens never logged.
 */
import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  MEMBER_PRIVACY_NOTICE_VERSION,
  MEMBER_UNVERIFIED_DETAIL,
  MemberEmailRequestSchema,
  MemberNoticeAcknowledgeRequestSchema,
  memberNoticePublishable,
  MemberLoginRequestSchema,
  MemberPasswordChangeRequestSchema,
  MemberPasswordResetRequestSchema,
  MemberProfileUpdateRequestSchema,
  MemberRegisterRequestSchema,
  MemberTokenRequestSchema,
  type MemberAcceptedResponse,
  type MemberLocale,
  type MemberSessionResponse,
} from "@dream/contracts";
import type { Prisma } from "../../generated/prisma/client.js";
import {
  MAIL_SENDER,
  MailDeliveryError,
  type MailMessage,
  type MailSender,
} from "../../notifications/mail.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { maskEmail } from "../audit.js";
import {
  dummyVerify,
  hashPassword,
  passwordPolicyProblems,
  verifyPassword,
} from "../auth/password.js";
import { AuthThrottleService, throttledVerify, throttleKeys } from "../auth/throttle.js";
import type { Db } from "../db.js";
import { API_CONFIG, type ApiConfig } from "../http/api-config.js";
import { ApiError, parseBody } from "../http/api-error.js";
import { Clock } from "../http/clock.js";
import type { RequestContext } from "../http/request-context.js";
import { setMemberContext } from "../member-data.js";
import { ipSubject, PublicRateLimitService } from "../public-rate-limit.js";
import { PublicSiteService } from "../public-site.js";
import { SESSION_POLICIES } from "../session-policy.js";
import { writeAudit } from "../staff/audit-writer.js";
import { consumeToken, recordTokenFailure } from "../staff/credentials.js";
import { memberMail, memberSignInLink } from "./mail.js";
import {
  clearMemberCookie,
  memberSessionCookie,
  memberSessionRequired,
  MemberSessionService,
  type ActiveMemberSession,
  type SiteApp,
} from "./sessions.js";
import { findLiveMemberToken, issueMemberToken, memberLink } from "./tokens.js";
import {
  currentNoticeAcknowledgement,
  memberProfileComplete,
  recordNoticeAcknowledgement,
} from "./member-notice.js";

export interface MemberResult<T> {
  body: T;
  setCookies: string[];
}

/** Public form limits (ADR-037 D7), in the spirit of ADR-016 D7. */
export const MEMBER_RATE_LIMITS = {
  registerPerIp: { limit: 10, windowSec: 3600 },
  registerPerEmail: { limit: 5, windowSec: 3600 },
  emailPerIp: { limit: 10, windowSec: 3600 },
  emailPerAddress: { limit: 5, windowSec: 3600 },
  tokenPerIp: { limit: 30, windowSec: 600 },
} as const;

const ACCEPTED: MemberAcceptedResponse = { accepted: true };

type MembershipRow = {
  id: string;
  status: "PENDING_VERIFICATION" | "PENDING_APPROVAL" | "ACTIVE" | "SUSPENDED";
  company: string | null;
  jobTitle: string | null;
  phone: string | null;
  country: string | null;
  locale: string;
  createdAt: Date;
  activatedAt: Date | null;
};

const MEMBERSHIP_SELECT = {
  id: true,
  status: true,
  company: true,
  jobTitle: true,
  phone: true,
  country: true,
  locale: true,
  createdAt: true,
  activatedAt: true,
} as const;

function asLocale(value: string): MemberLocale {
  return value === "nl" ? "nl" : "en";
}

function isUniqueViolation(e: unknown): boolean {
  const code = (e as { code?: unknown }).code;
  return code === "P2002" || /unique constraint/i.test(e instanceof Error ? e.message : "");
}

@Injectable()
export class MemberAuthService {
  private readonly log = new Logger("MemberAuth");
  private readonly throttle: AuthThrottleService;

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(Clock) private readonly clock: Clock,
    @Inject(API_CONFIG) private readonly config: ApiConfig,
    @Inject(PublicSiteService) private readonly sites: PublicSiteService,
    @Inject(PublicRateLimitService) private readonly limits: PublicRateLimitService,
    @Inject(MemberSessionService) private readonly sessions: MemberSessionService,
    @Inject(MAIL_SENDER) private readonly mail: MailSender,
  ) {
    this.throttle = new AuthThrottleService(prisma);
  }

  private async site(ctx: RequestContext): Promise<{ siteId: string; app: SiteApp }> {
    const site = await this.sites.begin(ctx);
    return { siteId: site.siteId, app: ctx.app as SiteApp };
  }

  private baseUrl(app: SiteApp): string {
    return this.config.siteBaseUrls[app];
  }

  /** Sends after commit; a failure is audited with a reason code and never reaches the client. */
  private async deliver(
    message: MailMessage,
    audit: { siteId: string; userId: string; kind: string; requestId: string },
  ): Promise<void> {
    try {
      await this.mail.send(message);
    } catch (e) {
      const code = e instanceof MailDeliveryError ? e.code : "mail_error";
      this.log.warn(`member e-mail not sent (${audit.kind}, ${code})`);
      await writeAudit(this.prisma, {
        actorType: "SYSTEM",
        action: "member.mail_failed",
        resourceType: "user",
        resourceId: audit.userId,
        scopeType: "SITE",
        siteId: audit.siteId,
        outcome: "FAILURE",
        reason: code,
        metadata: { kind: audit.kind },
        requestId: audit.requestId,
      }).catch(() => undefined);
    }
  }

  private async membershipFor(
    tx: Prisma.TransactionClient,
    userId: string,
    siteId: string,
  ): Promise<MembershipRow | null> {
    return (await tx.customerMembership.findUnique({
      where: { userId_siteId: { userId, siteId } },
      select: MEMBERSHIP_SELECT,
    })) as MembershipRow | null;
  }

  // --- registration -------------------------------------------------------------------------

  async register(ctx: RequestContext, body: unknown): Promise<MemberAcceptedResponse> {
    const req = parseBody(MemberRegisterRequestSchema, body);
    const { siteId, app } = await this.site(ctx);
    await this.limits.consume([
      { name: "member_register_ip", subject: ipSubject(ctx), ...MEMBER_RATE_LIMITS.registerPerIp },
      {
        name: "member_register_email",
        subject: `${siteId}\0${req.email}`,
        ...MEMBER_RATE_LIMITS.registerPerEmail,
      },
    ]);
    const problems = passwordPolicyProblems(req.password, {
      kind: "CUSTOMER",
      hasMfa: false,
      email: req.email,
      displayName: req.displayName,
    });
    if (problems.length) throw new ApiError("AUTH_PASSWORD_POLICY", problems);
    // Hashed before the lookup, whatever the address: the same work for every answer.
    const passwordHash = await hashPassword(req.password);
    const now = this.clock.now();
    const profile = {
      company: req.company,
      jobTitle: req.jobTitle,
      phone: req.phone,
      country: req.country,
      locale: req.locale,
    };

    type Outcome =
      | { kind: "verify"; userId: string; token: string; membershipId: string; created: boolean }
      | { kind: "already"; userId: string }
      | { kind: "none"; reason: string; userId: string | null };

    const run = async (): Promise<Outcome> =>
      this.prisma.$transaction(async (tx) => {
        let user = await tx.user.findUnique({
          where: { emailNormalized: req.email },
          select: { id: true, kind: true, status: true, securityVersion: true },
        });
        let created = false;
        if (!user) {
          user = await tx.user.create({
            data: {
              email: req.email,
              emailNormalized: req.email,
              kind: "CUSTOMER",
              status: "PENDING",
              displayName: req.displayName,
              passwordHash,
              passwordUpdatedAt: now,
            },
            select: { id: true, kind: true, status: true, securityVersion: true },
          });
          created = true;
        }
        if (user.kind !== "CUSTOMER") return { kind: "none", reason: "staff", userId: null };
        if (user.status === "SUSPENDED" || user.status === "DEACTIVATED") {
          return { kind: "none", reason: `user_${user.status.toLowerCase()}`, userId: user.id };
        }
        await setMemberContext(tx, { kind: "public", siteId, email: req.email });
        let membership = await this.membershipFor(tx, user.id, siteId);
        if (membership && membership.status !== "PENDING_VERIFICATION") {
          return { kind: "already", userId: user.id };
        }
        if (!membership) {
          const row = await tx.customerMembership.create({
            data: { userId: user.id, siteId, ...profile },
            select: MEMBERSHIP_SELECT,
          });
          membership = row as MembershipRow;
        }
        // DP-466 (ADR-039 D3): the current notice confirmed with the registration is its evidence
        // (an older version sent by a stale page is not: the member confirms once later).
        if (
          req.privacyNoticeVersion === MEMBER_PRIVACY_NOTICE_VERSION &&
          memberNoticePublishable(this.config.deployEnv)
        ) {
          await recordNoticeAcknowledgement(tx, {
            membershipId: membership.id,
            siteId,
            locale: req.privacyNoticeLocale ?? req.locale,
            source: "REGISTRATION",
            requestId: ctx.requestId,
          });
        }
        const issued = await issueMemberToken(tx, {
          userId: user.id,
          purpose: "EMAIL_VERIFICATION",
          securityVersion: user.securityVersion,
          app,
          siteId,
          now,
        });
        await writeAudit(tx, {
          actorType: "SYSTEM",
          action: created ? "member.registered" : "member.verification_issued",
          resourceType: "customer_membership",
          resourceId: membership.id,
          scopeType: "SITE",
          siteId,
          outcome: "SUCCESS",
          metadata: {
            email: maskEmail(req.email),
            locale: req.locale,
            privacyNoticeVersion: req.privacyNoticeVersion,
            ipPrefix: ctx.ipPrefix,
          },
          requestId: ctx.requestId,
        });
        return {
          kind: "verify",
          userId: user.id,
          token: issued.token,
          membershipId: membership.id,
          created,
        };
      });

    let outcome: Outcome;
    try {
      outcome = await run();
    } catch (e) {
      // A parallel registration of the same address won the insert: answer as for an existing one.
      if (!isUniqueViolation(e)) throw e;
      outcome = await run();
    }

    if (outcome.kind === "verify") {
      await this.deliver(
        memberMail(
          "verify",
          req.locale,
          req.email,
          memberLink(this.baseUrl(app), req.locale, "verify", outcome.token),
        ),
        { siteId, userId: outcome.userId, kind: "verify", requestId: ctx.requestId },
      );
    } else if (outcome.kind === "already") {
      await this.deliver(
        memberMail(
          "already_registered",
          req.locale,
          req.email,
          memberSignInLink(this.baseUrl(app), req.locale),
        ),
        { siteId, userId: outcome.userId, kind: "already_registered", requestId: ctx.requestId },
      );
    } else {
      await writeAudit(this.prisma, {
        actorType: "SYSTEM",
        action: "member.registration_ignored",
        resourceType: "user",
        resourceId: outcome.userId,
        scopeType: "SITE",
        siteId,
        outcome: "DENIED",
        reason: outcome.reason,
        metadata: { email: maskEmail(req.email), ipPrefix: ctx.ipPrefix },
        requestId: ctx.requestId,
      });
    }
    return ACCEPTED;
  }

  /** A new verification link for a pending registration of this site (always 202). */
  async resendVerification(ctx: RequestContext, body: unknown): Promise<MemberAcceptedResponse> {
    const req = parseBody(MemberEmailRequestSchema, body);
    const { siteId, app } = await this.site(ctx);
    await this.limits.consume([
      { name: "member_email_ip", subject: ipSubject(ctx), ...MEMBER_RATE_LIMITS.emailPerIp },
      {
        name: "member_email_address",
        subject: `${siteId}\0${req.email}`,
        ...MEMBER_RATE_LIMITS.emailPerAddress,
      },
    ]);
    const now = this.clock.now();
    const issued = await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({
        where: { emailNormalized: req.email },
        select: { id: true, kind: true, status: true, securityVersion: true },
      });
      if (!user || user.kind !== "CUSTOMER") return null;
      if (user.status !== "PENDING" && user.status !== "ACTIVE") return null;
      await setMemberContext(tx, { kind: "public", siteId, email: req.email });
      const m = await this.membershipFor(tx, user.id, siteId);
      if (!m || m.status !== "PENDING_VERIFICATION") return null;
      const t = await issueMemberToken(tx, {
        userId: user.id,
        purpose: "EMAIL_VERIFICATION",
        securityVersion: user.securityVersion,
        app,
        siteId,
        now,
      });
      await writeAudit(tx, {
        actorType: "SYSTEM",
        action: "member.verification_issued",
        resourceType: "customer_membership",
        resourceId: m.id,
        scopeType: "SITE",
        siteId,
        outcome: "SUCCESS",
        metadata: { resend: true },
        requestId: ctx.requestId,
      });
      return { token: t.token, userId: user.id, locale: asLocale(m.locale) };
    });
    if (issued) {
      await this.deliver(
        memberMail(
          "verify",
          req.locale,
          req.email,
          memberLink(this.baseUrl(app), req.locale, "verify", issued.token),
        ),
        { siteId, userId: issued.userId, kind: "verify", requestId: ctx.requestId },
      );
    }
    return ACCEPTED;
  }

  /** Confirms the address of a registration (the link's token); 204. */
  async verify(ctx: RequestContext, body: unknown): Promise<void> {
    const req = parseBody(MemberTokenRequestSchema, body);
    const { siteId, app } = await this.site(ctx);
    await this.limits.consume([
      { name: "member_token_ip", subject: ipSubject(ctx), ...MEMBER_RATE_LIMITS.tokenPerIp },
    ]);
    const now = this.clock.now();
    const token = await findLiveMemberToken(
      this.prisma,
      req.token,
      "EMAIL_VERIFICATION",
      app,
      siteId,
      now,
    );
    if (!token) throw new ApiError("AUTH_TOKEN_INVALID");
    await this.prisma.$transaction(async (tx) => {
      if (!(await consumeToken(tx, token.id, now))) throw new ApiError("AUTH_TOKEN_INVALID");
      if (token.user.status === "PENDING" || token.user.emailVerifiedAt === null) {
        await tx.user.update({
          where: { id: token.user.id },
          data: {
            emailVerifiedAt: token.user.emailVerifiedAt ?? now,
            status: "ACTIVE",
          },
        });
      }
      await setMemberContext(tx, { kind: "public", siteId, email: token.user.emailNormalized });
      const m = await this.membershipFor(tx, token.user.id, siteId);
      if (!m) throw new ApiError("AUTH_TOKEN_INVALID");
      if (m.status === "PENDING_VERIFICATION") {
        await tx.customerMembership.update({
          where: { id: m.id },
          data: { status: "PENDING_APPROVAL" },
        });
      }
      await writeAudit(tx, {
        actorType: "SYSTEM",
        action: "member.email_verified",
        resourceType: "customer_membership",
        resourceId: m.id,
        scopeType: "SITE",
        siteId,
        outcome: "SUCCESS",
        requestId: ctx.requestId,
      });
    });
  }

  // --- sign-in ------------------------------------------------------------------------------

  async login(ctx: RequestContext, body: unknown): Promise<MemberResult<MemberSessionResponse>> {
    const req = parseBody(MemberLoginRequestSchema, body);
    const { siteId, app } = await this.site(ctx);
    const now = this.clock.now();
    const keys = throttleKeys(this.config.secrets.hmacKey, req.email, ctx.ipPrefix ?? "unknown");
    let user: {
      id: string;
      kind: string;
      status: string;
      passwordHash: string | null;
      securityVersion: number;
      emailVerifiedAt: Date | null;
    } | null = null;
    let failure = "unknown_user";
    let unverified = false;
    let rehash = false;
    const result = await throttledVerify(
      this.throttle,
      keys,
      SESSION_POLICIES.CUSTOMER.throttle,
      now,
      async () => {
        user = await this.prisma.user.findUnique({
          where: { emailNormalized: req.email },
          select: {
            id: true,
            kind: true,
            status: true,
            passwordHash: true,
            securityVersion: true,
            emailVerifiedAt: true,
          },
        });
        if (!user?.passwordHash) {
          await dummyVerify(req.password);
          failure = user ? "no_password" : "unknown_user";
          return false;
        }
        const verified = await verifyPassword(user.passwordHash, req.password);
        if (!verified.ok) failure = "wrong_password";
        else if (user.kind !== "CUSTOMER") failure = "not_customer";
        else if (user.status === "PENDING") {
          // The password was right: telling the owner to verify reveals nothing to a guesser.
          unverified = true;
          return true;
        } else if (user.status !== "ACTIVE") failure = `status_${user.status.toLowerCase()}`;
        else {
          rehash = verified.needsRehash;
          return true;
        }
        return false;
      },
    );
    const found = user as { id: string; securityVersion: number } | null;
    if (result.outcome === "throttled") {
      throw new ApiError("RATE_LIMITED", [], { "Retry-After": String(result.retryAfterSec) });
    }
    if (result.outcome === "failed" || !found) {
      await writeAudit(this.prisma, {
        actorType: "SYSTEM",
        action: "member.login_failed",
        resourceType: "user",
        resourceId: found?.id ?? null,
        scopeType: "SITE",
        siteId,
        outcome: "DENIED",
        reason: failure,
        metadata: { email: maskEmail(req.email), ipPrefix: ctx.ipPrefix },
        requestId: ctx.requestId,
      });
      throw new ApiError("AUTH_INVALID_CREDENTIALS");
    }
    if (unverified) throw new ApiError("CONFLICT_STATE", [MEMBER_UNVERIFIED_DETAIL]);
    if (rehash) {
      await this.prisma.user.update({
        where: { id: found.id },
        data: { passwordHash: await hashPassword(req.password) },
      });
    }

    const presented = await this.sessions.presented(ctx);
    const opened = await this.prisma.$transaction(async (tx) => {
      if (presented) {
        await this.sessions.revoke(
          tx,
          presented.id,
          presented.userId === found.id ? "ROTATED" : "LOGOUT",
          now,
        );
      }
      const session = await this.sessions.open(tx, {
        userId: found.id,
        securityVersion: found.securityVersion,
        siteId,
        app,
        ctx,
        now,
      });
      await setMemberContext(tx, { kind: "member", sessionToken: session.token });
      const m = await this.membershipFor(tx, found.id, siteId);
      // A customer of another site only, or not yet verified for this one: no session here.
      if (!m) throw new ApiError("AUTH_INVALID_CREDENTIALS");
      if (m.status === "PENDING_VERIFICATION") {
        throw new ApiError("CONFLICT_STATE", [MEMBER_UNVERIFIED_DETAIL]);
      }
      const u = await tx.user.update({
        where: { id: found.id },
        data: { lastLoginAt: now },
        select: { email: true, displayName: true },
      });
      await writeAudit(tx, {
        actorType: "SYSTEM",
        action: "member.login_succeeded",
        resourceType: "customer_membership",
        resourceId: m.id,
        scopeType: "SITE",
        siteId,
        outcome: "SUCCESS",
        metadata: { ipPrefix: ctx.ipPrefix },
        requestId: ctx.requestId,
      });
      const ack = await currentNoticeAcknowledgement(tx, m.id);
      return { session, body: this.sessionBody(u, m, ack !== null) };
    });
    return {
      body: opened.body,
      setCookies: [
        memberSessionCookie(
          opened.session.token,
          this.cookieMaxAge(opened.session.absoluteExpiresAt, now),
        ),
      ],
    };
  }

  private cookieMaxAge(absoluteExpiresAt: Date, now: Date): number {
    return Math.floor((absoluteExpiresAt.getTime() - now.getTime()) / 1000);
  }

  async logout(ctx: RequestContext): Promise<MemberResult<undefined>> {
    const now = this.clock.now();
    const presented = await this.sessions.presented(ctx);
    if (presented && (await this.sessions.revoke(this.prisma, presented.id, "LOGOUT", now))) {
      const { siteId } = await this.site(ctx);
      await writeAudit(this.prisma, {
        actorType: "SYSTEM",
        action: "member.logout",
        resourceType: "session",
        resourceId: presented.id,
        scopeType: "SITE",
        siteId,
        outcome: "SUCCESS",
        requestId: ctx.requestId,
      });
    }
    return { body: undefined, setCookies: [clearMemberCookie()] };
  }

  // --- session and profile ------------------------------------------------------------------

  private sessionBody(
    user: { email: string; displayName: string | null },
    m: MembershipRow,
    noticeAcknowledged: boolean,
  ): MemberSessionResponse {
    return {
      member: {
        email: user.email,
        displayName: user.displayName,
        company: m.company,
        jobTitle: m.jobTitle,
        phone: m.phone,
        country: m.country,
        locale: asLocale(m.locale),
        status: m.status,
        memberSince: m.createdAt.toISOString(),
        activatedAt: m.activatedAt?.toISOString() ?? null,
      },
      access: m.status === "ACTIVE",
      downloads: {
        open: memberNoticePublishable(this.config.deployEnv),
        noticeVersion: MEMBER_PRIVACY_NOTICE_VERSION,
        noticeAcknowledged,
        profileComplete: memberProfileComplete(user.displayName, m),
      },
    };
  }

  /** The member session of this request with its membership (in the member's own context). */
  private async current(
    ctx: RequestContext,
  ): Promise<{ s: ActiveMemberSession; m: MembershipRow; siteId: string; acknowledged: boolean }> {
    const { siteId } = await this.site(ctx);
    const s = await this.sessions.require(ctx, siteId);
    const found = await this.prisma.$transaction(async (tx) => {
      await setMemberContext(tx, { kind: "member", sessionToken: s.token });
      const m = await this.membershipFor(tx, s.userId, siteId);
      return m
        ? { m, acknowledged: (await currentNoticeAcknowledgement(tx, m.id)) !== null }
        : null;
    });
    if (!found) throw memberSessionRequired();
    return { s, m: found.m, siteId, acknowledged: found.acknowledged };
  }

  async session(ctx: RequestContext): Promise<MemberSessionResponse> {
    const { s, m, acknowledged } = await this.current(ctx);
    return this.sessionBody(s.user, m, acknowledged);
  }

  /**
   * DP-466 (ADR-039 D3): the member confirms the current member notice (once; a repeat writes
   * nothing). 409 CONFLICT_STATE `version/stale` for an older version (the page was stale); 404
   * in production while the notice is not approved (DP-465). Any membership status may confirm.
   */
  async acknowledgeNotice(ctx: RequestContext, body: unknown): Promise<void> {
    const req = parseBody(MemberNoticeAcknowledgeRequestSchema, body);
    if (!memberNoticePublishable(this.config.deployEnv)) throw new ApiError("NOT_FOUND");
    if (req.version !== MEMBER_PRIVACY_NOTICE_VERSION) {
      throw new ApiError("CONFLICT_STATE", [{ path: "version", rule: "stale" }]);
    }
    const { s, m, siteId } = await this.current(ctx);
    const write = () =>
      this.prisma.$transaction(async (tx) => {
        await setMemberContext(tx, { kind: "member", sessionToken: s.token });
        const written = await recordNoticeAcknowledgement(tx, {
          membershipId: m.id,
          siteId,
          locale: req.locale,
          source: req.source,
          requestId: ctx.requestId,
        });
        if (written) {
          await writeAudit(tx, {
            actorType: "SYSTEM",
            action: "member.notice_acknowledged",
            resourceType: "customer_membership",
            resourceId: m.id,
            scopeType: "SITE",
            siteId,
            outcome: "SUCCESS",
            metadata: { version: `${req.version}.${req.locale}`, source: req.source },
            requestId: ctx.requestId,
          });
        }
      });
    try {
      await write();
    } catch (e) {
      // Two confirmations at once: the other one stored it.
      if (!isUniqueViolation(e)) throw e;
    }
  }

  async updateProfile(ctx: RequestContext, body: unknown): Promise<MemberSessionResponse> {
    const req = parseBody(MemberProfileUpdateRequestSchema, body);
    const { s, m, siteId, acknowledged } = await this.current(ctx);
    return this.prisma.$transaction(async (tx) => {
      const u = await tx.user.update({
        where: { id: s.userId },
        data: { displayName: req.displayName },
        select: { email: true, displayName: true },
      });
      await setMemberContext(tx, { kind: "member", sessionToken: s.token });
      const updated = (await tx.customerMembership.update({
        where: { id: m.id },
        data: {
          company: req.company,
          jobTitle: req.jobTitle,
          phone: req.phone,
          country: req.country,
          locale: req.locale,
        },
        select: MEMBERSHIP_SELECT,
      })) as MembershipRow;
      const changed = (["company", "jobTitle", "phone", "country", "locale"] as const).filter(
        (k) => updated[k] !== m[k],
      );
      if (u.displayName !== s.user.displayName) changed.unshift("displayName" as never);
      await writeAudit(tx, {
        actorType: "SYSTEM",
        action: "member.profile_updated",
        resourceType: "customer_membership",
        resourceId: m.id,
        scopeType: "SITE",
        siteId,
        outcome: "SUCCESS",
        metadata: { fields: changed },
        requestId: ctx.requestId,
      });
      return this.sessionBody(u, updated, acknowledged);
    });
  }

  // --- passwords ----------------------------------------------------------------------------

  async changePassword(ctx: RequestContext, body: unknown): Promise<MemberResult<undefined>> {
    const req = parseBody(MemberPasswordChangeRequestSchema, body);
    const { s, m, siteId } = await this.current(ctx);
    const now = this.clock.now();
    const keys = throttleKeys(
      this.config.secrets.hmacKey,
      s.user.emailNormalized,
      ctx.ipPrefix ?? "unknown",
    );
    const result = await throttledVerify(
      this.throttle,
      keys,
      SESSION_POLICIES.CUSTOMER.throttle,
      now,
      async () =>
        s.user.passwordHash
          ? (await verifyPassword(s.user.passwordHash, req.currentPassword)).ok
          : dummyVerify(req.currentPassword),
    );
    if (result.outcome === "throttled") {
      throw new ApiError("RATE_LIMITED", [], { "Retry-After": String(result.retryAfterSec) });
    }
    if (result.outcome === "failed") throw new ApiError("AUTH_INVALID_CREDENTIALS");
    const problems = passwordPolicyProblems(req.newPassword, {
      kind: "CUSTOMER",
      hasMfa: false,
      email: s.user.email,
      displayName: s.user.displayName,
    });
    if (problems.length) throw new ApiError("AUTH_PASSWORD_POLICY", problems);
    const passwordHash = await hashPassword(req.newPassword);
    const opened = await this.prisma.$transaction(async (tx) => {
      const u = await tx.user.update({
        where: { id: s.userId },
        data: { passwordHash, passwordUpdatedAt: now, securityVersion: { increment: 1 } },
        select: { securityVersion: true },
      });
      await this.sessions.revokeAll(tx, s.userId, "SECURITY_VERSION", now);
      await tx.userCredentialToken.updateMany({
        where: { userId: s.userId, consumedAt: null, invalidatedAt: null },
        data: { invalidatedAt: now },
      });
      const session = await this.sessions.open(tx, {
        userId: s.userId,
        securityVersion: u.securityVersion,
        siteId,
        app: s.app,
        ctx,
        now,
      });
      await writeAudit(tx, {
        actorType: "SYSTEM",
        action: "member.password_changed",
        resourceType: "customer_membership",
        resourceId: m.id,
        scopeType: "SITE",
        siteId,
        outcome: "SUCCESS",
        requestId: ctx.requestId,
      });
      return session;
    });
    return {
      body: undefined,
      setCookies: [
        memberSessionCookie(opened.token, this.cookieMaxAge(opened.absoluteExpiresAt, now)),
      ],
    };
  }

  /** A reset link for a verified member of this site (always 202). */
  async forgotPassword(ctx: RequestContext, body: unknown): Promise<MemberAcceptedResponse> {
    const req = parseBody(MemberEmailRequestSchema, body);
    const { siteId, app } = await this.site(ctx);
    await this.limits.consume([
      { name: "member_email_ip", subject: ipSubject(ctx), ...MEMBER_RATE_LIMITS.emailPerIp },
      {
        name: "member_email_address",
        subject: `${siteId}\0${req.email}`,
        ...MEMBER_RATE_LIMITS.emailPerAddress,
      },
    ]);
    const now = this.clock.now();
    const issued = await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({
        where: { emailNormalized: req.email },
        select: { id: true, kind: true, status: true, securityVersion: true },
      });
      if (!user || user.kind !== "CUSTOMER" || user.status !== "ACTIVE") return null;
      await setMemberContext(tx, { kind: "public", siteId, email: req.email });
      const m = await this.membershipFor(tx, user.id, siteId);
      if (!m || m.status === "PENDING_VERIFICATION") return null;
      const t = await issueMemberToken(tx, {
        userId: user.id,
        purpose: "PASSWORD_RESET",
        securityVersion: user.securityVersion,
        app,
        siteId,
        now,
      });
      await writeAudit(tx, {
        actorType: "SYSTEM",
        action: "member.password_reset_issued",
        resourceType: "customer_membership",
        resourceId: m.id,
        scopeType: "SITE",
        siteId,
        outcome: "SUCCESS",
        metadata: { ipPrefix: ctx.ipPrefix },
        requestId: ctx.requestId,
      });
      return { token: t.token, userId: user.id };
    });
    if (issued) {
      await this.deliver(
        memberMail(
          "reset",
          req.locale,
          req.email,
          memberLink(this.baseUrl(app), req.locale, "reset", issued.token),
        ),
        { siteId, userId: issued.userId, kind: "reset", requestId: ctx.requestId },
      );
    }
    return ACCEPTED;
  }

  /** Sets a new password with a reset link; every session and token of the user ends. 204. */
  async resetPassword(ctx: RequestContext, body: unknown): Promise<void> {
    const req = parseBody(MemberPasswordResetRequestSchema, body);
    const { siteId, app } = await this.site(ctx);
    await this.limits.consume([
      { name: "member_token_ip", subject: ipSubject(ctx), ...MEMBER_RATE_LIMITS.tokenPerIp },
    ]);
    const now = this.clock.now();
    const token = await findLiveMemberToken(
      this.prisma,
      req.token,
      "PASSWORD_RESET",
      app,
      siteId,
      now,
    );
    if (!token || token.user.status !== "ACTIVE") throw new ApiError("AUTH_TOKEN_INVALID");
    const problems = passwordPolicyProblems(req.password, {
      kind: "CUSTOMER",
      hasMfa: false,
      email: token.user.email,
      displayName: token.user.displayName,
    });
    if (problems.length) {
      await recordTokenFailure(this.prisma, token.id, now);
      throw new ApiError("AUTH_PASSWORD_POLICY", problems);
    }
    const passwordHash = await hashPassword(req.password);
    await this.prisma.$transaction(async (tx: Db) => {
      if (!(await consumeToken(tx, token.id, now))) throw new ApiError("AUTH_TOKEN_INVALID");
      await tx.user.update({
        where: { id: token.user.id },
        data: { passwordHash, passwordUpdatedAt: now, securityVersion: { increment: 1 } },
      });
      await this.sessions.revokeAll(tx, token.user.id, "SECURITY_VERSION", now);
      await tx.userCredentialToken.updateMany({
        where: { userId: token.user.id, consumedAt: null, invalidatedAt: null },
        data: { invalidatedAt: now },
      });
      await writeAudit(tx, {
        actorType: "SYSTEM",
        action: "member.password_reset",
        resourceType: "user",
        resourceId: token.user.id,
        scopeType: "SITE",
        siteId,
        outcome: "SUCCESS",
        requestId: ctx.requestId,
      });
    });
    // The account buckets of the address start over: the owner proved the mailbox.
    await this.throttle.recordSuccess(
      throttleKeys(
        this.config.secrets.hmacKey,
        token.user.emailNormalized,
        ctx.ipPrefix ?? "unknown",
      ),
    );
  }
}
