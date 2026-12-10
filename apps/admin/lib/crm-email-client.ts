/**
 * CRM-6 (ADR-032 D15): the e-mail integration from the browser, through the admin's same-origin
 * proxy. The API decides everything (module on, permissions, consent state, links); refusals map
 * to `crmEmail.rules.*`. No token, code or address is kept in the browser beyond the callback page.
 */
import {
  ADMIN_CRM_COMPANIES_API,
  ADMIN_CRM_EMAIL_API,
  ADMIN_CRM_PEOPLE_API,
  ErrorBodySchema,
  type CrmCompanyListResponse,
  type CrmEmailCallbackResponse,
  type CrmEmailConnectResponse,
  type CrmEmailLinkInput,
  type CrmEmailLinksResponse,
  type CrmEmailPersonCreateInput,
  type CrmEmailPersonCreatedResponse,
  type CrmEmailReadResponse,
  type CrmEmailSendInput,
  type CrmEmailSendResponse,
  type CrmImapConnectResponse,
  type CrmImapDiscoverResponse,
  type CrmImapSettingsInput,
  type CrmImapTestResponse,
  type CrmOAuthMailboxProvider,
  type CrmMailboxResponse,
  type CrmMailboxScopeInput,
  type CrmPeopleListResponse,
  type CrmEmailHistoryDays,
} from "@dream/contracts";
import type { Translate } from "./i18n/types";
import { browserT, codeMessage } from "./staff-client";

const RULES = [
  "consent_denied",
  "oauth_state_invalid",
  "mailbox_taken",
  "provider_not_configured",
  "connect_refused",
  "too_many_pending",
  "already_disconnected",
  "not_here",
  "db_guard",
  "invalid_grant",
  "permission_denied",
  // CRM R3 (sending)
  "send_scope_missing",
  "mailbox_unavailable",
  "reply_not_in_mailbox",
  "record_not_here",
  "recipient_not_allowed",
  "not_retryable",
  "send_refused",
  // EMAIL-SETUP E1 (a new person from an e-mail)
  "possible_duplicate",
  "no_counterpart",
  // EMAIL-SETUP E2 (IMAP / SMTP)
  "server_not_allowed",
] as const;
type EmailRule = (typeof RULES)[number];
const isRule = (r: string): r is EmailRule => (RULES as readonly string[]).includes(r);

export type EmailCall<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      status: number;
      message: string;
      rule: string | null;
      /** EMAIL-SETUP E2: every refusal detail (the IMAP and SMTP checks name their own). */
      details?: { path: string; rule: string }[];
    };

/** The message of a refused call, from the error envelope. */
export function emailErrorMessage(
  json: unknown,
  t: Translate,
  fallback: string,
): { message: string; rule: string | null } {
  const parsed = ErrorBodySchema.safeParse(json);
  if (!parsed.success) return { message: fallback, rule: null };
  const { code, details } = parsed.data.error;
  const detail = details.find(
    (d): d is { path: string; rule: string } =>
      typeof d === "object" && d !== null && "path" in d && "rule" in d,
  );
  const rule = detail ? String(detail.rule) : null;
  if (rule && isRule(rule)) return { message: t(`crmEmail.rules.${rule}`), rule };
  return { message: codeMessage(code, fallback, t), rule };
}

async function call<T>(
  method: "GET" | "POST" | "DELETE",
  url: string,
  body?: unknown,
  fallback?: string,
): Promise<EmailCall<T>> {
  const t = browserT();
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers:
        method === "POST"
          ? { "Content-Type": "application/json", Accept: "application/json" }
          : { Accept: "application/json" },
      ...(method === "POST" ? { body: JSON.stringify(body ?? {}) } : {}),
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    return { ok: false, status: 0, message: t("staff.api.unreachable"), rule: null };
  }
  const json: unknown = await res.json().catch(() => null);
  if (res.ok) return { ok: true, data: json as T };
  const parsed = ErrorBodySchema.safeParse(json);
  const details = parsed.success
    ? parsed.data.error.details
        .filter(
          (d): d is { path: string; rule: string } =>
            typeof d === "object" && d !== null && "path" in d && "rule" in d,
        )
        .map((d) => ({ path: String(d.path), rule: String(d.rule) }))
    : [];
  return {
    ok: false,
    status: res.status,
    ...emailErrorMessage(json, t, fallback ?? t("crmEmail.rules.other")),
    details,
  };
}

const enc = encodeURIComponent;

/**
 * EMAIL-SETUP E3: `historyDays` for a new mailbox (7, 30 or 90); left out when approving an
 * existing one again (its period is kept).
 */
export const startConnect = (
  siteId: string,
  provider: CrmOAuthMailboxProvider,
  historyDays?: CrmEmailHistoryDays,
  /** DP-392: also ask for the permission to change the read state at the provider. */
  readSync?: boolean,
) =>
  call<CrmEmailConnectResponse>("POST", `${ADMIN_CRM_EMAIL_API}/connect`, {
    siteId,
    provider,
    ...(historyDays ? { historyDays } : {}),
    ...(readSync ? { readSync: true } : {}),
  });

export const finishConnect = (body: { state: string; code?: string; error?: string }) =>
  call<CrmEmailCallbackResponse>("POST", `${ADMIN_CRM_EMAIL_API}/callback`, body);

export const disconnectMailbox = (mailboxId: string) =>
  call<CrmMailboxResponse>("POST", `${ADMIN_CRM_EMAIL_API}/mailboxes/${enc(mailboxId)}/disconnect`);

/** ADR-032 D27: personal or shared (email_admin:manage on the mailbox's site). */
export const setMailboxScope = (mailboxId: string, body: CrmMailboxScopeInput) =>
  call<CrmMailboxResponse>(
    "POST",
    `${ADMIN_CRM_EMAIL_API}/mailboxes/${enc(mailboxId)}/scope`,
    body,
  );

export const addEmailLink = (messageId: string, body: CrmEmailLinkInput) =>
  call<CrmEmailLinksResponse>(
    "POST",
    `${ADMIN_CRM_EMAIL_API}/messages/${enc(messageId)}/links`,
    body,
  );

export const removeEmailLink = (messageId: string, linkId: string) =>
  call<CrmEmailLinksResponse>(
    "DELETE",
    `${ADMIN_CRM_EMAIL_API}/messages/${enc(messageId)}/links/${enc(linkId)}`,
  );

/** EMAIL-SETUP E1: a new person with the e-mail's counterpart address, the e-mail linked to them. */
export const createPersonFromEmail = (messageId: string, body: CrmEmailPersonCreateInput) =>
  call<CrmEmailPersonCreatedResponse>(
    "POST",
    `${ADMIN_CRM_EMAIL_API}/messages/${enc(messageId)}/person`,
    body,
  );

/** People and companies of one site to link an e-mail to (the CRM lists' own search). */
export const searchPeople = (siteId: string, q: string) =>
  call<CrmPeopleListResponse>(
    "GET",
    `${ADMIN_CRM_PEOPLE_API}?${new URLSearchParams({ siteId, q }).toString()}`,
  );
export const searchCompanies = (siteId: string, q: string) =>
  call<CrmCompanyListResponse>(
    "GET",
    `${ADMIN_CRM_COMPANIES_API}?${new URLSearchParams({ siteId, q }).toString()}`,
  );

// --- CRM R3 (DP-353, ADR-032 D18): sending ------------------------------------------------------

/** Sends a written e-mail (the form's clientKey makes a repeated submit the same send). */
export const sendEmail = (body: CrmEmailSendInput) =>
  call<CrmEmailSendResponse>("POST", `${ADMIN_CRM_EMAIL_API}/send`, body);

/** Sends a failed e-mail again (the same send, never a new one). */
export const retrySend = (outboundId: string) =>
  call<CrmEmailSendResponse>("POST", `${ADMIN_CRM_EMAIL_API}/outbox/${enc(outboundId)}/retry`);

// --- EMAIL-SETUP E2 (DP-373, ADR-032 D21): IMAP / SMTP mailboxes --------------------------------

/** The settings proposed for an address (nothing is stored). */
export const imapDiscover = (siteId: string, address: string) =>
  call<CrmImapDiscoverResponse>("POST", `${ADMIN_CRM_EMAIL_API}/imap/discover`, {
    siteId,
    address,
  });

/** IMAP and SMTP login with the settings (nothing stored, no e-mail sent). */
export const imapTest = (body: CrmImapSettingsInput) =>
  call<CrmImapTestResponse>("POST", `${ADMIN_CRM_EMAIL_API}/imap/test`, body);

/** The same check, then the mailbox connected or its settings saved. */
export const imapConnect = (body: CrmImapSettingsInput) =>
  call<CrmImapConnectResponse>("POST", `${ADMIN_CRM_EMAIL_API}/imap/connect`, body);

// --- DP-391 (ADR-032 D24): the mail client --------------------------------------------------------

/**
 * DP-391: the caller opened a received e-mail. DP-392 (ADR-032 D25): or marks it read / unread —
 * only its copy in `mailboxId` (one of their own mailboxes); sent to the provider when that
 * mailbox's consent covers the read state.
 */
export const markEmailRead = (messageId: string, mailboxId: string, read = true) =>
  call<CrmEmailReadResponse>("POST", `${ADMIN_CRM_EMAIL_API}/messages/${enc(messageId)}/read`, {
    mailboxId,
    read,
  });

/**
 * DP-391: the recipients a send refused because of the TEST send mode, from the refusal's details
 * (`to.N` / `cc.N` with `recipient_not_allowed`), in the order they were sent. [] for any other
 * refusal.
 */
export function blockedRecipients(
  details: readonly { path: string; rule: string }[] | undefined,
  to: readonly string[],
  cc: readonly string[],
): string[] {
  const out: string[] = [];
  for (const d of details ?? []) {
    if (d.rule !== "recipient_not_allowed") continue;
    const m = /^(to|cc)\.(\d+)$/.exec(d.path);
    if (!m) continue;
    const list = m[1] === "to" ? to : cc;
    const address = list[Number(m[2])];
    if (address && !out.includes(address)) out.push(address);
  }
  return out;
}
