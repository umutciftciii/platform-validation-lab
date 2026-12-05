/**
 * DP-039 (ADR-037): the pure helpers of the member area (no Next.js, no `@/` imports), shared by
 * lib/member-api.ts and the download route and tested with `node --test`.
 */
import { MEMBER_SESSION_COOKIE } from "@dream/contracts";

const TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** Exactly the cookie the API sets or clears (anything else is not relayed to the browser). */
const SET_COOKIE = new RegExp(
  `^${MEMBER_SESSION_COOKIE}=[A-Za-z0-9_-]*; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=\\d+$`,
);

export function isRelayableMemberCookie(header: string): boolean {
  return SET_COOKIE.test(header);
}

/** The member session token of a Cookie header, when well-formed. */
export function memberTokenFrom(cookieHeader: string | null | undefined): string | undefined {
  for (const part of (cookieHeader ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0 && part.slice(0, eq).trim() === MEMBER_SESSION_COOKIE) {
      const value = part.slice(eq + 1).trim();
      return TOKEN.test(value) ? value : undefined;
    }
  }
  return undefined;
}

/** The API language of a page language (the member e-mails exist in English and Dutch). */
export function memberLocale(locale: string): "en" | "nl" {
  return locale === "nl" ? "nl" : "en";
}

/**
 * A same-site path to go back to after signing in: starts with one "/", no scheme, no
 * backslash, no control characters, at most 300 characters; anything else is the fallback.
 */
export function safeNext(raw: string | null | undefined, fallback: string): string {
  if (!raw || raw.length > 300) return fallback;
  if (!raw.startsWith("/") || raw.startsWith("//") || /[\\\u0000-\u001f]/.test(raw)) return fallback;
  return raw;
}

/**
 * Dictionary key of a membership status: UI text keys are camelCase segments (the SiteUiText key
 * CHECK of ML-ADMIN-B refuses underscores), the API's statuses are upper case.
 */
export const STATUS_KEY = {
  PENDING_VERIFICATION: "pendingVerification",
  PENDING_APPROVAL: "pendingApproval",
  ACTIVE: "active",
  SUSPENDED: "suspended",
} as const;
