/**
 * DP-039 (ADR-037): the pure helpers of the member area (no Next.js, no `@/` imports), shared by
 * lib/member-api.ts and the download route and tested with `node --test`.
 */
import {
  DOWNLOAD_OPERATION_KEY_PATTERN,
  MEMBER_DOWNLOAD_NOTICE_REQUIRED,
  MEMBER_DOWNLOAD_PROFILE_INCOMPLETE,
  MEMBER_SESSION_COOKIE,
} from "@dream/contracts";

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

/**
 * DP-468 (ADR-039 D6): the operation key of one download click (`?op=` of the download link),
 * when well-formed; the download route forwards it to the API, which delivers a technical repeat
 * of the same operation without a second record.
 */
export function downloadOpFrom(raw: string | null | undefined): string | undefined {
  return raw && DOWNLOAD_OPERATION_KEY_PATTERN.test(raw) ? raw : undefined;
}

/** A download link with a fresh operation key (`op`), keeping its other query parameters. */
export function withDownloadOp(href: string, op: string): string {
  const hash = href.indexOf("#");
  const base = hash < 0 ? href : href.slice(0, hash);
  const clean = base
    .replace(/([?&])op=[^&]*(&|$)/, (_m, lead: string, tail: string) => (tail ? lead : ""))
    .replace(/[?&]$/, "");
  return `${clean}${clean.includes("?") ? "&" : "?"}op=${encodeURIComponent(op)}${hash < 0 ? "" : href.slice(hash)}`;
}

/** A new operation key: 32 hex characters from the browser's or Node's crypto. */
export function newDownloadOp(): string {
  return crypto.randomUUID().replaceAll("-", "");
}

export type MemberDownloadBlock = "notice" | "profile";

/**
 * DP-466: why the API refused an ACTIVE member's download before anything was written (409
 * CONFLICT_STATE with the detail of contracts' MEMBER_DOWNLOAD_*), or null for anything else.
 */
export function memberDownloadBlock(body: unknown): MemberDownloadBlock | null {
  const details = (body as { error?: { code?: unknown; details?: unknown } } | null)?.error;
  if (!details || details.code !== "CONFLICT_STATE" || !Array.isArray(details.details)) return null;
  const has = (d: { path: string; rule: string }) =>
    (details.details as unknown[]).some(
      (x) =>
        typeof x === "object" &&
        x !== null &&
        (x as { path?: unknown }).path === d.path &&
        (x as { rule?: unknown }).rule === d.rule,
    );
  if (has(MEMBER_DOWNLOAD_NOTICE_REQUIRED)) return "notice";
  if (has(MEMBER_DOWNLOAD_PROFILE_INCOMPLETE)) return "profile";
  return null;
}

/** Where a refused member download sends the member: the account page, which explains it. */
export function memberDownloadBlockTarget(locale: string, block: MemberDownloadBlock): string {
  return `/${memberLocale(locale)}/account?download=${block}#member-downloads`;
}
