/**
 * CRM-6 (DP-338, ADR-032 D15): the staff side of the e-mail integration.
 *
 * - Overview: transport, which providers are configured, the caller's mailboxes (and, with
 *   email_admin:manage, the other mailboxes of those sites: status only), the review count.
 * - Connecting: `connect` stores a consent (hashed state, encrypted PKCE verifier, 10 minutes)
 *   and answers the provider's consent page; the provider sends the browser back to the admin
 *   callback page, which posts `state` and `code` to `callback`: the state is used up, the code
 *   exchanged (PKCE), the account's address read, the tokens encrypted (bound to site, provider,
 *   address and owner) and the mailbox created or reconnected — all by SECURITY DEFINER functions
 *   in the session's database context. No password is ever asked for.
 * - Disconnecting: the owner or a mailbox manager; the tokens are removed (and the Gmail grant
 *   revoked, best effort), the messages stay.
 * - Messages: a message's page (headers, text, neutralised HTML, attachments' names/types/sizes,
 *   links and suggestions, the readable rest of its conversation), the review list (the caller's
 *   mailboxes' messages that are not linked yet) and the conversations of a company or person.
 *   Row-level security decides what is visible (linked: email:read + crm:read; unlinked: only
 *   the mailbox's owner).
 * - Links: staff with email:link and crm:manage link a message to a person (and their company) or
 *   a company of its site, confirm a suggestion, or remove a link.
 *
 * - CRM R3 (ADR-032 D18): the overview tells the deployment's set-up apart from the module switch
 *   (problems by variable name, the redirect URI to register, providers' missing variables); the
 *   callback records whether the consent granted sending; the owner's inbox and sent folders list
 *   their mailboxes' e-mails (linked or not). Writing and sending: CrmEmailSendService.
 *
 * - DP-392 / DP-393 (ADR-032 D25): every view of an e-mail is of one copy — the copy in one of the
 *   caller's own mailboxes (`mailboxId`): the Inbox shows received copies, Sent sent ones, and
 *   reading or marking changes that copy only (queued for the provider when the mailbox's consent
 *   covers it). A consent asked with read synchronisation records that it covers the read state.
 *
 * Audit events carry ids, counts, providers, outcomes and reason codes — never an address, a
 * subject, a text or a token.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import {
  CRM_EMAIL_DEFAULT_HISTORY_DAYS,
  EMAIL_INTEGRATION_MANAGE,
  CrmEmailPersonCreateInputSchema,
  type CrmEmailPersonCreatedResponse,
  CRM_EMAIL_FOLDER_PAGE_SIZE,
  CRM_EMAIL_REVIEW_COUNT_MAX,
  CRM_EMAIL_REVIEW_PAGE_SIZE,
  CRM_EMAIL_SNIPPET_MAX,
  CRM_EMAIL_UNREAD_COUNT_MAX,
  CRM_EMAIL_THREADS_PAGE_SIZE,
  CRM_MAILBOX_PROVIDERS,
  CrmEmailCallbackInputSchema,
  CrmEmailConnectInputSchema,
  CrmEmailLinkInputSchema,
  CrmEmailReadInputSchema,
  CrmMailboxScopeInputSchema,
  CrmMailboxServerSchema,
  UuidSchema,
  type CrmEmailCallbackResponse,
  type CrmEmailConnectResponse,
  type CrmEmailCopy,
  type CrmEmailFolder,
  type CrmEmailFolderResponse,
  type CrmEmailLink,
  type CrmEmailLinksResponse,
  type CrmEmailMessageResponse,
  type CrmEmailReadResponse,
  type CrmEmailMessageSummary,
  type CrmEmailOverviewResponse,
  type CrmEmailReviewResponse,
  type CrmEmailThread,
  type CrmEmailThreadsResponse,
  type CrmMailbox,
  type CrmMailboxSync,
  type CrmMailboxProvider,
  type CrmMailboxResponse,
  type CrmMailboxServer,
} from "@dream/contracts";
import { decryptSecret, encryptSecret } from "../../iam/auth/secret-box.js";
import { ApiError, parseBody } from "../../iam/http/api-error.js";
import type { RequestContext } from "../../iam/http/request-context.js";
import type { SiteScopedClient } from "../../iam/site-scope.js";
import { StaffAccessService, type StaffAccess } from "../../iam/staff/access.js";
import { CRM_MANAGE, CRM_READ } from "../crm-companies.service.js";
import { CrmManualService } from "../crm-manual.service.js";
import { CrmPeopleService, PERSON_SELECT, type PersonRow } from "../crm-people.service.js";
import {
  oauthVerifierAad,
  providerConfigured,
  providerMissing,
  type EmailConfig,
} from "./config.js";
import {
  sqlMailboxConnect,
  sqlMailboxGrant,
  sqlMailboxGrantRead,
  sqlMailboxDisconnect,
  sqlMailboxSetScope,
  sqlOauthStart,
  sqlMailboxHistoryWindow,
  sqlMessageSetRead,
  sqlOauthTake,
} from "./email-sql.js";
import { openTokens, sealTokens } from "./tokens.js";
import { neutralizeHtml, snippet } from "./html.js";
import { EmailSendPolicyService } from "./send-policy.service.js";
import { EmailProviderClients } from "./provider-settings.js";
import { EMAIL_CONFIG, MAIL_ADAPTERS, type MailAdapters } from "./providers/registry.js";
import { MailProviderError } from "./providers/types.js";

export const EMAIL_READ = "email:read";
export const EMAIL_LINK = "email:link";
export const MAILBOX_CONNECT = "mailbox:connect";
export const MAILBOX_MANAGE = "email_admin:manage";

const FORMER = "Former staff member";
const PROVIDER_TIMEOUT_MS = 20_000;
/** Messages read to build a profile's conversations (newest first). */
const THREAD_SCAN = 300;
const THREAD_MESSAGES_MAX = 50;

/**
 * EMAIL-SETUP E3 (ADR-032 D23): the two streams as the console shows them. The current stream has
 * started once it ran successfully (or a pre-E3 mailbox has a position: its last success).
 */
export function syncOf(
  r: {
    lastSuccessAt: Date | null;
    historyState: string;
    historyWindowDays: number | null;
    historyFrom: Date | null;
    historyUntil: Date | null;
    historyProcessed: number;
    historyTotal: number | null;
    historyReachedAt: Date | null;
    lastCurrentSyncAt: Date | null;
    lastHistorySyncAt: Date | null;
    quotaUntil: Date | null;
    quotaReason: string | null;
  },
  initialDays: number,
  now = Date.now(),
): CrmMailboxSync {
  const iso = (d: Date | null) => d?.toISOString() ?? null;
  const state =
    r.historyState === "RUNNING" ? "running" : r.historyState === "DONE" ? "done" : "none";
  const total = r.historyTotal;
  const percent =
    total !== null && total > 0
      ? Math.min(state === "done" ? 100 : 99, Math.floor((r.historyProcessed * 100) / total))
      : total === 0 && state === "done"
        ? 100
        : null;
  const waiting = r.quotaUntil !== null && r.quotaUntil.getTime() > now;
  const currentSuccess =
    r.lastCurrentSyncAt ?? (r.historyState === "NONE" ? r.lastSuccessAt : null);
  return {
    current: { started: currentSuccess !== null, lastSuccessAt: iso(currentSuccess) },
    history: {
      state,
      windowDays: r.historyWindowDays ?? initialDays,
      windowChosen: r.historyWindowDays !== null,
      from: iso(r.historyFrom),
      until: iso(r.historyUntil),
      processed: r.historyProcessed,
      total,
      percent,
      reachedAt: iso(r.historyReachedAt),
      lastSuccessAt: iso(r.lastHistorySyncAt),
    },
    quota: {
      waiting,
      until: waiting ? iso(r.quotaUntil) : null,
      reason: waiting ? r.quotaReason : null,
    },
  };
}

/** EMAIL-SETUP E3: the sealed consent verifier and the chosen history period. */
export function openVerifier(plain: string): {
  verifier: string;
  historyDays: number | null;
  /** DP-392: the consent page asked for the read-state permission too. */
  readSync: boolean;
} {
  try {
    const o = JSON.parse(plain) as { v?: unknown; d?: unknown; r?: unknown };
    if (o && typeof o.v === "string") {
      const d = o.d === 7 || o.d === 30 || o.d === 90 ? o.d : null;
      return { verifier: o.v, historyDays: d, readSync: o.r === true };
    }
  } catch {
    // A consent started before E3: the verifier alone.
  }
  return { verifier: plain, historyDays: null, readSync: false };
}

const conflict = (rule: string, path = "email") => new ApiError("CONFLICT_STATE", [{ path, rule }]);
const invalid = (path: string, rule = "invalid") =>
  new ApiError("VALIDATION_FAILED", [{ path, rule }]);

const MAILBOX_SELECT = {
  id: true,
  siteId: true,
  // ADR-032 D27: personal or shared, and the optimistic lock of its change.
  scope: true,
  version: true,
  provider: true,
  address: true,
  ownerUserId: true,
  status: true,
  lastSyncAt: true,
  lastSuccessAt: true,
  lastErrorCode: true,
  lastErrorAt: true,
  failures: true,
  nextSyncAt: true,
  messagesStored: true,
  connectedAt: true,
  disconnectedAt: true,
  sendScope: true,
  readScope: true,
  serverSettings: true,
  // EMAIL-SETUP E3: the two streams.
  historyState: true,
  historyWindowDays: true,
  historyFrom: true,
  historyUntil: true,
  historyProcessed: true,
  historyTotal: true,
  historyReachedAt: true,
  lastCurrentSyncAt: true,
  lastHistorySyncAt: true,
  quotaUntil: true,
  quotaReason: true,
} as const;

const SUMMARY_SELECT = {
  id: true,
  siteId: true,
  threadKey: true,
  subject: true,
  fromAddress: true,
  fromName: true,
  toAddresses: true,
  ccAddresses: true,
  sentAt: true,
  bodyText: true,
  attachments: true,
  duplicateOfActivityId: true,
  mailboxes: { select: { direction: true, mailboxId: true } },
} as const;

interface SummaryRow {
  id: string;
  siteId: string;
  threadKey: string;
  subject: string;
  fromAddress: string;
  fromName: string | null;
  toAddresses: string[];
  ccAddresses: string[];
  sentAt: Date;
  bodyText: string;
  attachments: unknown;
  duplicateOfActivityId: string | null;
  mailboxes: { direction: "INBOUND" | "OUTBOUND"; mailboxId: string }[];
}

interface LinkRow {
  id: string;
  personId: string | null;
  companyId: string | null;
  confirmed: boolean;
  reason: CrmEmailLink["reason"];
  matchedAddress: string | null;
  actorUserId: string | null;
  createdAt: Date;
}

const LINK_SELECT = {
  id: true,
  personId: true,
  companyId: true,
  confirmed: true,
  reason: true,
  matchedAddress: true,
  actorUserId: true,
  createdAt: true,
} as const;

function attachmentsOf(raw: unknown): { name: string; contentType: string; size: number }[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((a): a is Record<string, unknown> => !!a && typeof a === "object")
    .map((a) => ({
      name: typeof a["name"] === "string" ? a["name"] : "attachment",
      contentType:
        typeof a["contentType"] === "string" ? a["contentType"] : "application/octet-stream",
      size: typeof a["size"] === "number" && a["size"] >= 0 ? Math.trunc(a["size"]) : 0,
    }));
}

const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");

/** EMAIL-SETUP E2: the stored server settings of an IMAP mailbox (null when unreadable). */
function serverOf(raw: unknown): CrmMailboxServer | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const parsed = CrmMailboxServerSchema.safeParse({
    imap: r["imap"],
    smtp: r["smtp"],
    username: r["username"],
    senderName: r["senderName"] ?? null,
    sentCopy: r["sentCopy"] ?? "append",
  });
  return parsed.success ? parsed.data : null;
}

/**
 * DP-391: "unread" — a received copy in one of the caller's mailboxes, not opened in the CRM, not
 * detached. DP-392 (ADR-032 D25): read state per copy; a copy whose provider state or CRM change
 * is known follows it; a copy never told (stored before DP-392) keeps DP-391's rule: unread only
 * when sent after its mailbox was connected (the history scan's older mail counts as read). Two
 * conditions per mailbox (each has its own connection time); OR them in a message query.
 */
export function unreadWhere(mine: readonly { id: string; connectedAt: string | Date }[]): (
  | {
      sentAt: { gte: Date };
      mailboxes: {
        some: { mailboxId: string; direction: "INBOUND"; readAt: null; detachedAt: null };
      };
    }
  | {
      mailboxes: {
        some: {
          mailboxId: string;
          direction: "INBOUND";
          readAt: null;
          detachedAt: null;
          OR: [{ providerSeen: { not: null } }, { readSync: { not: null } }];
        };
      };
    }
)[] {
  return mine.flatMap((m) => [
    {
      sentAt: { gte: new Date(m.connectedAt) },
      mailboxes: {
        some: {
          mailboxId: m.id,
          direction: "INBOUND" as const,
          readAt: null,
          detachedAt: null,
        },
      },
    },
    {
      mailboxes: {
        some: {
          mailboxId: m.id,
          direction: "INBOUND" as const,
          readAt: null,
          detachedAt: null,
          OR: [{ providerSeen: { not: null } }, { readSync: { not: null } }] as [
            { providerSeen: { not: null } },
            { readSync: { not: null } },
          ],
        },
      },
    },
  ]);
}

/** A copy as the read-state rule needs it. */
export interface CopyState {
  mailboxId: string;
  direction: "INBOUND" | "OUTBOUND";
  readAt: Date | null;
  detachedAt: Date | null;
  providerSeen?: boolean | null;
  readSync?: string | null;
}

/** DP-392: the rule for one copy (`since`: its mailbox's connection time; undefined: not mine). */
export function copyUnread(sentAt: Date, x: CopyState, since: Date | undefined): boolean {
  return (
    since !== undefined &&
    x.direction === "INBOUND" &&
    x.readAt === null &&
    x.detachedAt === null &&
    ((x.providerSeen ?? null) !== null ||
      (x.readSync ?? null) !== null ||
      sentAt.getTime() >= since.getTime())
  );
}

/** DP-391: the same rule for one listed message (its sightings already selected): any copy. */
export function isUnread(
  sentAt: Date,
  sightings: readonly CopyState[],
  connectedAt: ReadonlyMap<string, Date>,
): boolean {
  return sightings.some((x) => copyUnread(sentAt, x, connectedAt.get(x.mailboxId)));
}

/**
 * DP-393: the copy a folder row is of — a copy of the folder's direction in the caller's
 * mailboxes; for the Inbox an unread one first (so the row is unread exactly when the folder
 * counts it, and opening it reads that copy), then the first by mailbox id (stable).
 */
export function folderCopy<T extends CopyState>(
  sentAt: Date,
  sightings: readonly T[],
  connectedAt: ReadonlyMap<string, Date>,
  direction: "INBOUND" | "OUTBOUND",
): T | undefined {
  const own = sightings
    .filter((x) => connectedAt.has(x.mailboxId) && x.direction === direction && !x.detachedAt)
    .sort((a, b) => a.mailboxId.localeCompare(b.mailboxId));
  if (direction === "INBOUND") {
    const unread = own.find((x) => copyUnread(sentAt, x, connectedAt.get(x.mailboxId)));
    if (unread) return unread;
  }
  return own[0];
}

function encodeCursor(at: Date, id: string): string {
  return Buffer.from(JSON.stringify({ t: at.toISOString(), i: id })).toString("base64url");
}
function decodeCursor(raw: string): { at: Date; id: string } {
  try {
    const v = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as {
      t?: unknown;
      i?: unknown;
    };
    const at = new Date(String(v.t));
    if (!Number.isNaN(at.getTime()) && UuidSchema.safeParse(v.i).success) {
      return { at, id: String(v.i).toLowerCase() };
    }
  } catch {
    // fall through
  }
  throw invalid("cursor");
}

@Injectable()
export class CrmEmailService {
  constructor(
    @Inject(StaffAccessService) private readonly access: StaffAccessService,
    @Inject(CrmPeopleService) private readonly people: CrmPeopleService,
    @Inject(EMAIL_CONFIG) private readonly config: EmailConfig,
    @Inject(MAIL_ADAPTERS) private readonly adapters: MailAdapters,
    @Inject(EmailProviderClients) private readonly clients: EmailProviderClients,
    @Inject(CrmManualService) private readonly manual: CrmManualService,
    @Inject(EmailSendPolicyService) private readonly sendPolicy: EmailSendPolicyService,
  ) {}

  // --- helpers ---------------------------------------------------------------------------------

  private siteKey(access: StaffAccess, siteId: string): "BV" | "CORPORATE" {
    return access.sites.find((s) => s.id === siteId)?.key ?? "BV";
  }

  private sitesWith(access: StaffAccess, ...permissions: string[]): string[] {
    return access.sites
      .filter((s) => permissions.every((p) => access.allows(p, { scope: "site", siteId: s.id })))
      .map((s) => s.id);
  }

  /** Any permission of the module on any site, or 403 (audited). */
  private async anyAccess(access: StaffAccess): Promise<void> {
    const held = [EMAIL_READ, EMAIL_LINK, MAILBOX_CONNECT, MAILBOX_MANAGE].some(
      (p) => access.sitesWith(p).length > 0,
    );
    if (!held) {
      await access.require(EMAIL_READ, { scope: "platform" }, { type: "crm_email", id: null });
    }
  }

  private canLink(access: StaffAccess, siteId: string): boolean {
    return (
      access.allows(EMAIL_LINK, { scope: "site", siteId }) &&
      access.allows(CRM_MANAGE, { scope: "site", siteId })
    );
  }

  private async mailboxes(
    access: StaffAccess,
    where: Record<string, unknown>,
  ): Promise<CrmMailbox[]> {
    const connect = new Set(access.sitesWith(MAILBOX_CONNECT));
    const manage = new Set(access.sitesWith(MAILBOX_MANAGE));
    const siteIds = [...new Set([...connect, ...manage])];
    if (siteIds.length === 0) return [];
    const rows = await access.crmData({ siteIds, includePlatform: false }, (tx) =>
      tx.crmMailbox.findMany({
        where: { siteId: { in: siteIds }, ...where },
        select: MAILBOX_SELECT,
        orderBy: [{ connectedAt: "desc" }, { id: "asc" }],
      }),
    );
    // The API's own view: own mailboxes where the caller connects; others only where they manage.
    const visible = rows.filter(
      (r) => (r.ownerUserId === access.userId && connect.has(r.siteId)) || manage.has(r.siteId),
    );
    const names = await access.staffNames([...new Set(visible.map((r) => r.ownerUserId))]);
    return visible.map((r) => {
      const mine = r.ownerUserId === access.userId;
      return {
        id: r.id,
        siteId: r.siteId,
        siteKey: this.siteKey(access, r.siteId),
        provider: r.provider,
        address: r.address,
        owner: {
          id: r.ownerUserId,
          displayName: names.get(r.ownerUserId) ?? FORMER,
          active: names.has(r.ownerUserId),
        },
        mine,
        status: r.status,
        lastSyncAt: r.lastSyncAt?.toISOString() ?? null,
        lastSuccessAt: r.lastSuccessAt?.toISOString() ?? null,
        lastErrorCode: r.lastErrorCode,
        lastErrorAt: r.lastErrorAt?.toISOString() ?? null,
        failures: r.failures,
        nextSyncAt: r.nextSyncAt.toISOString(),
        messagesStored: r.messagesStored,
        connectedAt: r.connectedAt.toISOString(),
        disconnectedAt: r.disconnectedAt?.toISOString() ?? null,
        canDisconnect:
          r.status !== "DISCONNECTED" && ((mine && connect.has(r.siteId)) || manage.has(r.siteId)),
        scope: r.scope,
        canChangeScope: manage.has(r.siteId),
        version: r.version,
        sendScope: r.sendScope,
        // DP-392: IMAP needs no consent for the read state (its password covers it).
        readScope: r.provider === "IMAP" || r.readScope,
        // EMAIL-SETUP E2: an IMAP mailbox's servers, for its owner (who edits them) only.
        server: mine && r.provider === "IMAP" ? serverOf(r.serverSettings) : null,
        sync: syncOf(r, this.config.initialDays),
      } satisfies CrmMailbox;
    });
  }

  /** EMAIL-SETUP E2: one mailbox as the caller sees it (undefined: not visible to them). */
  async mailboxOf(access: StaffAccess, id: string): Promise<CrmMailbox | undefined> {
    const [mailbox] = await this.mailboxes(access, { id });
    return mailbox;
  }

  /**
   * DP-393: `copy` names the caller's mailbox whose copy the view is of (a folder's copy, the
   * message page's chosen copy); else the first of the caller's copies, as before.
   */
  private summary(
    row: SummaryRow,
    access: StaffAccess,
    myMailboxes: ReadonlySet<string>,
    copy?: string | null,
  ): CrmEmailMessageSummary {
    const mine = row.mailboxes.filter((m) => myMailboxes.has(m.mailboxId));
    const chosen = (copy ? mine.find((m) => m.mailboxId === copy) : undefined) ?? mine[0];
    const own = chosen ?? row.mailboxes[0];
    return {
      id: row.id,
      siteKey: this.siteKey(access, row.siteId),
      threadKey: row.threadKey,
      subject: row.subject,
      from: { address: row.fromAddress, name: row.fromName },
      to: row.toAddresses,
      cc: row.ccAddresses,
      sentAt: row.sentAt.toISOString(),
      direction: own?.direction ?? "INBOUND",
      mailboxId: chosen?.mailboxId ?? null,
      snippet: snippet(row.bodyText, CRM_EMAIL_SNIPPET_MAX),
      attachmentCount: attachmentsOf(row.attachments).length,
      possibleDuplicateOf: row.duplicateOfActivityId,
    };
  }

  /** Ids of the caller's own mailboxes (any status) on the given sites. */
  private async myMailboxIds(
    access: StaffAccess,
    siteIds: readonly string[],
  ): Promise<Set<string>> {
    const connect = access.sitesWith(MAILBOX_CONNECT).filter((s) => siteIds.includes(s));
    if (connect.length === 0) return new Set();
    const rows = await access.crmData({ siteIds: connect, includePlatform: false }, (tx) =>
      tx.crmMailbox.findMany({
        where: { siteId: { in: connect }, ownerUserId: access.userId },
        select: { id: true },
      }),
    );
    return new Set(rows.map((r) => r.id));
  }

  private async links(
    tx: SiteScopedClient,
    access: StaffAccess,
    siteId: string,
    rows: readonly LinkRow[],
  ): Promise<CrmEmailLink[]> {
    const personIds = [...new Set(rows.map((r) => r.personId).filter(Boolean))] as string[];
    const companyIds = [...new Set(rows.map((r) => r.companyId).filter(Boolean))] as string[];
    const persons: PersonRow[] = personIds.length
      ? await tx.crmPerson.findMany({
          where: { siteId, id: { in: personIds } },
          select: PERSON_SELECT,
        })
      : [];
    const loaded = new Map(
      (await this.people.loadPeople(tx, [siteId], persons)).map((p) => [p.id, p]),
    );
    const companies = companyIds.length
      ? await tx.crmCompany.findMany({
          where: { siteId, id: { in: companyIds } },
          select: { id: true, name: true },
        })
      : [];
    const companyById = new Map(companies.map((c) => [c.id, c]));
    const names = await access.staffNames([
      ...new Set(rows.map((r) => r.actorUserId).filter(Boolean)),
    ] as string[]);
    return rows
      .map((r) => ({
        id: r.id,
        person: r.personId
          ? { id: r.personId, displayName: loaded.get(r.personId)?.displayName ?? null }
          : null,
        company: r.companyId
          ? companyById.has(r.companyId)
            ? { id: r.companyId, name: companyById.get(r.companyId)?.name ?? "" }
            : null
          : null,
        confirmed: r.confirmed,
        reason: r.reason,
        matchedAddress: r.matchedAddress,
        actor: r.actorUserId
          ? {
              id: r.actorUserId,
              displayName: names.get(r.actorUserId) ?? FORMER,
              active: names.has(r.actorUserId),
            }
          : null,
        createdAt: r.createdAt.toISOString(),
      }))
      .filter((l) => l.person !== null || l.company !== null)
      .sort(
        (a, b) =>
          Number(b.confirmed) - Number(a.confirmed) || a.createdAt.localeCompare(b.createdAt),
      );
  }

  // --- overview --------------------------------------------------------------------------------

  async overview(ctx: RequestContext): Promise<CrmEmailOverviewResponse> {
    const access = await this.access.begin(ctx);
    await this.anyAccess(access);
    await this.clients.ready();
    // EMAIL-SETUP E1: the platform's OAuth set-up (variable names, redirect URI) is the system
    // owner's; everyone else is told only whether a provider can be chosen, in plain words.
    const setupDetails = access.heldAnywhere().has(EMAIL_INTEGRATION_MANAGE);
    const connect = new Set(access.sitesWith(MAILBOX_CONNECT));
    const manage = new Set(access.sitesWith(MAILBOX_MANAGE));
    const mailboxes = await this.mailboxes(access, {});
    const mine = mailboxes.filter((m) => m.mine);
    let reviewCount = 0;
    const reviewSites = [...connect];
    if (mine.length && reviewSites.length) {
      reviewCount = await access.crmData({ siteIds: reviewSites, includePlatform: false }, (tx) =>
        tx.crmEmailMessage
          .findMany({
            where: {
              siteId: { in: reviewSites },
              mailboxes: { some: { mailboxId: { in: mine.map((m) => m.id) } } },
              links: { none: { confirmed: true } },
            },
            select: { id: true },
            // DP-393: one more than shown, so the console says "100+".
            take: CRM_EMAIL_REVIEW_COUNT_MAX + 1,
          })
          .then((r) => r.length),
      );
    }
    // DP-391: received e-mails of the caller's mailboxes not opened in the CRM yet.
    let unreadCount = 0;
    if (mine.length && reviewSites.length) {
      unreadCount = await access.crmData({ siteIds: reviewSites, includePlatform: false }, (tx) =>
        tx.crmEmailMessage
          .findMany({
            where: { siteId: { in: reviewSites }, OR: unreadWhere(mine) },
            select: { id: true },
            take: CRM_EMAIL_UNREAD_COUNT_MAX + 1,
          })
          .then((r) => r.length),
      );
    }
    const { mode: sendMode } = await this.sendPolicy.policy((fn) => access.staffData(fn));
    let failedSends = 0;
    if (connect.size) {
      failedSends = await access.crmData({ siteIds: [...connect], includePlatform: false }, (tx) =>
        tx.crmEmailOutbound
          .findMany({
            where: { siteId: { in: [...connect] }, ownerUserId: access.userId, status: "FAILED" },
            select: { id: true },
            take: 100,
          })
          .then((r) => r.length),
      );
    }
    await access.audit(access.db({ siteIds: [], includePlatform: true }), {
      action: "email.overview_viewed",
      resourceType: "crm_email",
      resourceId: null,
      siteId: null,
      permission: MAILBOX_CONNECT,
      metadata: {
        mailboxes: mailboxes.length,
        mine: mine.length,
        reviewCount,
        failedSends,
        unreadCount,
        sendMode,
        setupProblems: this.config.problems.length,
      },
    });
    const providers = CRM_MAILBOX_PROVIDERS.map((provider) => {
      const configured = providerConfigured(this.config, provider);
      return {
        provider,
        configured,
        missing: setupDetails ? providerMissing(this.config, provider) : [],
        reason: configured
          ? null
          : this.config.transport === "off"
            ? ("off" as const)
            : this.config.problems.length || this.clients.state(provider).problems.length
              ? ("setup_problem" as const)
              : ("not_configured" as const),
      };
    });
    return {
      transport: this.config.transport,
      providers,
      sites: access.sites
        .filter((s) => connect.has(s.id) || manage.has(s.id))
        .map((s) => ({
          id: s.id,
          key: s.key,
          canConnect: connect.has(s.id),
          canManage: manage.has(s.id),
        })),
      mailboxes: [...mine, ...mailboxes.filter((m) => !m.mine)],
      syncIntervalSeconds: this.config.transport === "off" ? 0 : this.config.syncIntervalSeconds,
      reviewCount,
      setup: {
        ready:
          this.config.transport !== "off" &&
          this.config.problems.length === 0 &&
          providers.some((p) => p.configured),
        problems: setupDetails ? this.config.problems.map((p) => ({ ...p })) : [],
        redirectUri: setupDetails ? this.config.redirectUri : null,
        sendRestricted: sendMode === "TEST",
        sendMode,
        canManageSetup: setupDetails,
      },
      failedSends,
      unreadCount,
    };
  }

  // --- connecting ------------------------------------------------------------------------------

  async connect(ctx: RequestContext, body: unknown): Promise<CrmEmailConnectResponse> {
    const access = await this.access.begin(ctx);
    const input = parseBody(CrmEmailConnectInputSchema, body);
    const siteId = input.siteId.toLowerCase();
    await this.clients.ready();
    await access.require(
      MAILBOX_CONNECT,
      { scope: "site", siteId },
      { type: "crm_mailbox", id: null },
    );
    const adapter = this.adapters.get(input.provider);
    if (!providerConfigured(this.config, input.provider) || !adapter || !this.config.keyring) {
      throw conflict("provider_not_configured", "provider");
    }
    const state = randomBytes(32).toString("base64url");
    const verifier = randomBytes(48).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const stateId = randomUUID();
    // EMAIL-SETUP E3: the chosen history period travels with the verifier (sealed, 10 minutes).
    // DP-392: whether the consent page asks for the read-state permission travels the same way.
    const readSync = input.readSync === true;
    const sealed = encryptSecret(
      this.config.keyring,
      Buffer.from(
        JSON.stringify({
          v: verifier,
          d: input.historyDays ?? null,
          ...(readSync ? { r: true } : {}),
        }),
        "utf8",
      ),
      oauthVerifierAad(stateId),
    );
    const ok = await access.staffData((tx) =>
      sqlOauthStart(tx, {
        id: stateId,
        stateHash: sha256(state),
        siteId,
        provider: input.provider,
        verifier: sealed,
      }),
    );
    if (!ok) throw conflict("too_many_pending", "state");
    await access.audit(access.db({ siteIds: [siteId], includePlatform: false }), {
      action: "email.mailbox_connect_started",
      resourceType: "crm_mailbox",
      resourceId: null,
      siteId,
      permission: MAILBOX_CONNECT,
      metadata: { provider: input.provider, stateId, readSync },
    });
    return {
      authorizeUrl: adapter.authorizeUrl({
        state,
        codeChallenge: challenge,
        redirectUri: this.config.redirectUri,
        ...(readSync ? { readSync } : {}),
      }),
    };
  }

  async callback(ctx: RequestContext, body: unknown): Promise<CrmEmailCallbackResponse> {
    const access = await this.access.begin(ctx);
    await this.anyAccess(access);
    const input = parseBody(CrmEmailCallbackInputSchema, body);
    await this.clients.ready();
    // The state is used up first, whatever happens next (a code is never tried twice).
    const taken = await access.staffData((tx) => sqlOauthTake(tx, sha256(input.state)));
    if (!taken) {
      await access.denied(
        MAILBOX_CONNECT,
        { type: "crm_mailbox", id: null },
        "oauth_state_invalid",
      );
      throw conflict("oauth_state_invalid", "state");
    }
    const fail = async (rule: string): Promise<never> => {
      await access.audit(access.db({ siteIds: [taken.siteId], includePlatform: false }), {
        action: "email.mailbox_connect_failed",
        resourceType: "crm_mailbox",
        resourceId: null,
        siteId: taken.siteId,
        permission: MAILBOX_CONNECT,
        failure: { reason: rule },
        metadata: { provider: taken.provider, stateId: taken.stateId },
      });
      throw conflict(rule, "provider");
    };
    if (input.error !== undefined || !input.code) return fail("consent_denied");
    const adapter = this.adapters.get(taken.provider);
    if (!adapter || !this.config.keyring || !providerConfigured(this.config, taken.provider)) {
      return fail("provider_not_configured");
    }
    const { verifier, historyDays, readSync } = openVerifier(
      decryptSecret(this.config.keyring, taken.verifier, oauthVerifierAad(taken.stateId)).toString(
        "utf8",
      ),
    );
    const signal = AbortSignal.timeout(PROVIDER_TIMEOUT_MS);
    let address: string;
    let sealed: string;
    let canSend = false;
    let canMarkRead = false;
    try {
      const {
        canSend: granted,
        canMarkRead: readGranted,
        ...tokens
      } = await adapter.exchangeCode(
        {
          code: input.code,
          codeVerifier: verifier,
          redirectUri: this.config.redirectUri,
          ...(readSync ? { readSync } : {}),
        },
        { signal },
      );
      canSend = granted;
      // DP-392: only a consent the owner asked for with read synchronisation counts.
      canMarkRead = readSync && readGranted;
      address = (await adapter.account(tokens.accessToken, { signal })).toLowerCase();
      sealed = sealTokens(
        this.config,
        { siteId: taken.siteId, provider: taken.provider, address, ownerUserId: access.userId },
        tokens,
      );
    } catch (error) {
      return fail(error instanceof MailProviderError ? error.code : "oauth_failed");
    }
    const newId = randomUUID();
    // CRM R3: the mailbox and whether this consent granted sending, in one transaction.
    const result = await access.staffData(async (tx) => {
      const r = await sqlMailboxConnect(tx, {
        stateId: taken.stateId,
        newId,
        address,
        ciphertext: sealed,
      });
      if (r.mailboxId && (r.outcome === "connected" || r.outcome === "reconnected")) {
        await sqlMailboxGrant(tx, { stateId: taken.stateId, mailboxId: r.mailboxId, canSend });
        await sqlMailboxGrantRead(tx, {
          stateId: taken.stateId,
          mailboxId: r.mailboxId,
          canMarkRead,
        });
        // EMAIL-SETUP E3: the period applies only before the mailbox's first run (a mailbox
        // approved again keeps its position and its period).
        // A new mailbox without a choice: 7 days (CRM_EMAIL_DEFAULT_HISTORY_DAYS).
        const days =
          historyDays ?? (r.outcome === "connected" ? CRM_EMAIL_DEFAULT_HISTORY_DAYS : null);
        if (days !== null) await sqlMailboxHistoryWindow(tx, r.mailboxId, days);
      }
      return r;
    });
    if (result.outcome === "taken") return fail("mailbox_taken");
    if (result.outcome === "refused" || !result.mailboxId) return fail("connect_refused");
    const mailboxId = result.mailboxId;
    await access.audit(access.db({ siteIds: [taken.siteId], includePlatform: false }), {
      action: "email.mailbox_connected",
      resourceType: "crm_mailbox",
      resourceId: mailboxId,
      siteId: taken.siteId,
      permission: MAILBOX_CONNECT,
      metadata: {
        provider: taken.provider,
        outcome: result.outcome,
        sendScope: canSend,
        readSyncAsked: readSync,
        readScope: canMarkRead,
      },
    });
    const [mailbox] = await this.mailboxes(access, { id: mailboxId });
    if (!mailbox) throw new ApiError("NOT_FOUND");
    return { outcome: result.outcome, mailbox };
  }

  async disconnect(ctx: RequestContext, rawId: string): Promise<CrmMailboxResponse> {
    const access = await this.access.begin(ctx);
    await this.anyAccess(access);
    const id = this.people.id(rawId);
    const [current] = await this.mailboxes(access, { id });
    if (!current) {
      await access.denied(MAILBOX_CONNECT, { type: "crm_mailbox", id }, "not_found_or_other_site");
      throw new ApiError("NOT_FOUND");
    }
    if (!current.mine) {
      // Someone else's mailbox: email_admin:manage on its site (sensitive: fresh step-up).
      await access.require(
        MAILBOX_MANAGE,
        { scope: "site", siteId: current.siteId },
        { type: "crm_mailbox", id },
      );
    }
    if (current.status === "DISCONNECTED") throw conflict("already_disconnected", "mailbox");
    await this.clients.ready();
    const gone = await access.staffData((tx) => sqlMailboxDisconnect(tx, id));
    if (!gone) throw conflict("already_disconnected", "mailbox");
    // Best effort: revoke the grant at the provider (Gmail); the tokens are gone either way.
    let revoked = false;
    const adapter = this.adapters.get(gone.provider);
    if (adapter && gone.ciphertext && this.config.keyring) {
      try {
        const tokens = openTokens(this.config, gone, gone.ciphertext);
        revoked = await adapter.revoke(tokens.refreshToken, {
          signal: AbortSignal.timeout(10_000),
        });
      } catch {
        revoked = false;
      }
    }
    await access.audit(access.db({ siteIds: [gone.siteId], includePlatform: false }), {
      action: "email.mailbox_disconnected",
      resourceType: "crm_mailbox",
      resourceId: id,
      siteId: gone.siteId,
      permission: current.mine ? MAILBOX_CONNECT : MAILBOX_MANAGE,
      metadata: { provider: gone.provider, ownMailbox: current.mine, revokedAtProvider: revoked },
    });
    const [mailbox] = await this.mailboxes(access, { id });
    if (!mailbox) throw new ApiError("NOT_FOUND");
    return { mailbox };
  }

  /**
   * ADR-032 D27 (P0 CRM EMAIL PRIVACY): personal or shared. Only email_admin:manage on the
   * mailbox's site (sensitive: fresh step-up), never the owner alone — sharing a mailbox with the
   * site's readers is a company decision. Audited with the old and new scope.
   */
  async setScope(ctx: RequestContext, rawId: string, body: unknown): Promise<CrmMailboxResponse> {
    const access = await this.access.begin(ctx);
    await this.anyAccess(access);
    const id = this.people.id(rawId);
    const input = parseBody(CrmMailboxScopeInputSchema, body);
    const [current] = await this.mailboxes(access, { id });
    if (!current) {
      await access.denied(MAILBOX_MANAGE, { type: "crm_mailbox", id }, "not_found_or_other_site");
      throw new ApiError("NOT_FOUND");
    }
    await access.require(
      MAILBOX_MANAGE,
      { scope: "site", siteId: current.siteId },
      { type: "crm_mailbox", id },
    );
    const result = await access.staffData((tx) =>
      sqlMailboxSetScope(tx, id, input.scope, input.version),
    );
    if (result.outcome === "refused") throw new ApiError("NOT_FOUND");
    if (result.outcome === "stale") throw conflict("stale_version", "version");
    if (result.outcome === "changed") {
      await access.audit(access.db({ siteIds: [current.siteId], includePlatform: false }), {
        action: "email.mailbox_scope_changed",
        resourceType: "crm_mailbox",
        resourceId: id,
        siteId: current.siteId,
        permission: MAILBOX_MANAGE,
        metadata: { from: result.oldScope, to: input.scope, ownMailbox: current.mine },
      });
    }
    const [mailbox] = await this.mailboxes(access, { id });
    if (!mailbox) throw new ApiError("NOT_FOUND");
    return { mailbox };
  }

  // --- messages --------------------------------------------------------------------------------

  /** Sites where the caller may see e-mails at all (linked ones, or their own mailboxes'). */
  private messageSites(access: StaffAccess): string[] {
    const read = new Set(this.sitesWith(access, EMAIL_READ, CRM_READ));
    for (const s of access.sitesWith(MAILBOX_CONNECT)) read.add(s);
    return [...read];
  }

  async review(
    ctx: RequestContext,
    rawCursor: string | undefined,
  ): Promise<CrmEmailReviewResponse> {
    const access = await this.access.begin(ctx);
    const siteIds = access.sitesWith(MAILBOX_CONNECT);
    if (siteIds.length === 0) {
      await access.require(MAILBOX_CONNECT, { scope: "platform" }, { type: "crm_email", id: null });
    }
    const cursor = rawCursor ? decodeCursor(rawCursor) : null;
    const mine = await this.myMailboxIds(access, siteIds);
    const page = mine.size
      ? await access.crmData({ siteIds, includePlatform: false }, async (tx) => {
          const rows: (SummaryRow & { links: LinkRow[] })[] = await tx.crmEmailMessage.findMany({
            where: {
              siteId: { in: siteIds },
              mailboxes: { some: { mailboxId: { in: [...mine] } } },
              links: { none: { confirmed: true } },
              ...(cursor
                ? {
                    OR: [
                      { sentAt: { lt: cursor.at } },
                      { sentAt: cursor.at, id: { lt: cursor.id } },
                    ],
                  }
                : {}),
            },
            orderBy: [{ sentAt: "desc" }, { id: "desc" }],
            take: CRM_EMAIL_REVIEW_PAGE_SIZE + 1,
            select: { ...SUMMARY_SELECT, links: { select: LINK_SELECT } },
          });
          const items = [];
          for (const r of rows.slice(0, CRM_EMAIL_REVIEW_PAGE_SIZE)) {
            items.push({
              message: this.summary(r, access, mine),
              suggestions: await this.links(tx, access, r.siteId, r.links),
            });
          }
          const last = rows[CRM_EMAIL_REVIEW_PAGE_SIZE - 1];
          return {
            items,
            nextCursor:
              rows.length > CRM_EMAIL_REVIEW_PAGE_SIZE && last
                ? encodeCursor(last.sentAt, last.id)
                : null,
          };
        })
      : { items: [], nextCursor: null };
    await access.audit(access.db({ siteIds: [], includePlatform: true }), {
      action: "email.review_listed",
      resourceType: "crm_email",
      resourceId: null,
      siteId: null,
      permission: MAILBOX_CONNECT,
      metadata: { count: page.items.length, paged: cursor !== null },
    });
    return page;
  }

  /**
   * DP-391: the caller opened a received e-mail. DP-392 (ADR-032 D25): or marks it read / unread —
   * only the copy in the named mailbox (one of the caller's own; email_message_set_read checks
   * ownership, site and direction) changes, and the change is queued for the provider when the
   * mailbox's consent covers it. Not audited per message (opening it is: email.message_viewed).
   */
  async markRead(ctx: RequestContext, rawId: string, body: unknown): Promise<CrmEmailReadResponse> {
    const access = await this.access.begin(ctx);
    if (access.sitesWith(MAILBOX_CONNECT).length === 0) {
      await access.require(MAILBOX_CONNECT, { scope: "platform" }, { type: "crm_email", id: null });
    }
    const id = this.people.id(rawId);
    const input = parseBody(CrmEmailReadInputSchema, body ?? {});
    const mailboxId = input.mailboxId.toLowerCase();
    const result = await access.staffData((tx) =>
      sqlMessageSetRead(tx, { messageId: id, mailboxId, read: input.read }),
    );
    if (result.outcome === "not_found") {
      await access.denied(MAILBOX_CONNECT, { type: "crm_email_message", id }, "copy_not_found");
      throw new ApiError("NOT_FOUND");
    }
    const siteIds = access.sitesWith(MAILBOX_CONNECT);
    const [copy] = await access.crmData({ siteIds, includePlatform: false }, (tx) =>
      this.copies(tx, id, new Set([mailboxId])),
    );
    if (!copy) throw new ApiError("NOT_FOUND");
    return {
      outcome: result.outcome,
      updated: result.outcome === "updated" ? 1 : 0,
      copy,
    };
  }

  /**
   * DP-392 / DP-393: the copies of one e-mail in the given mailboxes of the caller (not
   * detached), received ones first, each with its read state and what became of its last change
   * at the provider.
   */
  private async copies(
    tx: SiteScopedClient,
    messageId: string,
    mine: ReadonlySet<string>,
  ): Promise<CrmEmailCopy[]> {
    if (mine.size === 0) return [];
    // Two plain reads (the site scope refuses to-one relations into site-bound models).
    const rows: (CopyState & {
      providerSeen: boolean | null;
      readSync: string | null;
      readSyncError: string | null;
    })[] = await tx.crmEmailMailboxMessage.findMany({
      where: { messageId, mailboxId: { in: [...mine] }, detachedAt: null },
      select: {
        mailboxId: true,
        direction: true,
        readAt: true,
        detachedAt: true,
        providerSeen: true,
        readSync: true,
        readSyncError: true,
      },
    });
    if (rows.length === 0) return [];
    const [message, boxes] = await Promise.all([
      tx.crmEmailMessage.findFirst({ where: { id: messageId }, select: { sentAt: true } }),
      tx.crmMailbox.findMany({
        where: { id: { in: rows.map((r) => r.mailboxId) } },
        select: { id: true, address: true, provider: true, readScope: true, connectedAt: true },
      }),
    ]);
    if (!message) return [];
    const byId = new Map(boxes.map((b) => [b.id, b]));
    return rows
      .filter((r) => byId.has(r.mailboxId))
      .map((r) => {
        const b = byId.get(r.mailboxId)!;
        return {
          mailboxId: r.mailboxId,
          address: b.address,
          provider: b.provider,
          direction: r.direction,
          read: r.direction === "INBOUND" ? !copyUnread(message.sentAt, r, b.connectedAt) : null,
          readSync: (r.readSync as CrmEmailCopy["readSync"]) ?? null,
          readSyncError: r.readSyncError,
          readScope: b.provider === "IMAP" || b.readScope,
        } satisfies CrmEmailCopy;
      })
      .sort(
        (a, b) =>
          Number(b.direction === "INBOUND") - Number(a.direction === "INBOUND") ||
          a.mailboxId.localeCompare(b.mailboxId),
      );
  }

  /**
   * One e-mail. DP-393: as the copy in `mailboxId` (one of the caller's mailboxes) when named;
   * else an unread received copy, a received one, or the first of the caller's copies.
   */
  async message(
    ctx: RequestContext,
    rawId: string,
    query: { mailboxId?: string | undefined } = {},
  ): Promise<CrmEmailMessageResponse> {
    const access = await this.access.begin(ctx);
    await this.anyAccess(access);
    const id = this.people.id(rawId);
    const wanted = query.mailboxId ? this.people.id(query.mailboxId) : null;
    const siteIds = this.messageSites(access);
    const mine = await this.myMailboxIds(access, siteIds);
    const found = siteIds.length
      ? await access.crmData({ siteIds, includePlatform: false }, async (tx) => {
          const row = await tx.crmEmailMessage.findFirst({
            where: { id, siteId: { in: siteIds } },
            select: { ...SUMMARY_SELECT, bodyHtml: true, links: { select: LINK_SELECT } },
          });
          if (!row) return null;
          const thread: SummaryRow[] = await tx.crmEmailMessage.findMany({
            where: { siteId: row.siteId, threadKey: row.threadKey, id: { not: row.id } },
            orderBy: [{ sentAt: "asc" }, { id: "asc" }],
            take: THREAD_MESSAGES_MAX,
            select: SUMMARY_SELECT,
          });
          const copies = await this.copies(tx, row.id, mine);
          return {
            row,
            thread,
            links: await this.links(tx, access, row.siteId, row.links),
            copies,
          };
        })
      : null;
    if (!found) {
      await access.denied(EMAIL_READ, { type: "crm_email_message", id }, "not_found_or_other_site");
      throw new ApiError("NOT_FOUND");
    }
    const { row } = found;
    await access.audit(access.db({ siteIds: [row.siteId], includePlatform: false }), {
      action: "email.message_viewed",
      resourceType: "crm_email_message",
      resourceId: row.id,
      siteId: row.siteId,
      permission: EMAIL_READ,
      metadata: {
        links: found.links.filter((l) => l.confirmed).length,
        suggestions: found.links.filter((l) => !l.confirmed).length,
        ownMailbox: found.copies.length > 0,
        accessAssignmentIds: access.grantRefs(EMAIL_READ, [row.siteId]),
      },
    });
    const copy =
      (wanted ? found.copies.find((c) => c.mailboxId === wanted) : undefined) ??
      found.copies.find((c) => c.direction === "INBOUND" && c.read === false) ??
      found.copies[0] ??
      null;
    return {
      siteId: row.siteId,
      message: {
        ...this.summary(row, access, mine, copy?.mailboxId),
        bodyText: row.bodyText,
        bodyHtml: row.bodyHtml ? neutralizeHtml(row.bodyHtml) : null,
        attachments: attachmentsOf(row.attachments),
      },
      links: found.links,
      // DP-402: the conversation as seen from the shown copy's mailbox (its own copy of each
      // e-mail there: received → its sender, sent → its recipients); else the first own copy.
      thread: found.thread.map((t) => this.summary(t, access, mine, copy?.mailboxId)),
      canLink: this.canLink(access, row.siteId),
      inMyMailboxes: found.copies.map((c) => ({ id: c.mailboxId, address: c.address })),
      copies: found.copies,
      copy,
    };
  }

  // --- CRM R3: the owner's folders ---------------------------------------------------------

  /**
   * The caller's received (`inbox`) or sent (`sent`) e-mails across their own mailboxes (one
   * mailbox with `mailboxId`), linked or not, newest first. EMAIL-SETUP E1: the sync keeps every
   * received e-mail (except provider-classified bulk mail), linked when it matches a record and
   * "not linked" otherwise; sent e-mails when they concern a record or were sent from the CRM.
   * One row per e-mail: a copy found in two of the caller's mailboxes is listed once.
   */
  async folder(
    ctx: RequestContext,
    folder: CrmEmailFolder,
    query: { cursor?: string | undefined; mailboxId?: string | undefined },
  ): Promise<CrmEmailFolderResponse> {
    const access = await this.access.begin(ctx);
    const siteIds = access.sitesWith(MAILBOX_CONNECT);
    if (siteIds.length === 0) {
      await access.require(MAILBOX_CONNECT, { scope: "platform" }, { type: "crm_email", id: null });
    }
    const cursor = query.cursor ? decodeCursor(query.cursor) : null;
    let mine = await this.myMailboxIds(access, siteIds);
    if (query.mailboxId) {
      const only = this.people.id(query.mailboxId);
      mine = new Set([...mine].filter((m) => m === only));
    }
    const direction = folder === "inbox" ? "INBOUND" : "OUTBOUND";
    const page = mine.size
      ? await access.crmData({ siteIds, includePlatform: false }, async (tx) => {
          const boxes: { id: string; connectedAt: Date }[] = await tx.crmMailbox.findMany({
            where: { id: { in: [...mine] } },
            select: { id: true, connectedAt: true },
          });
          const since = new Map(boxes.map((b) => [b.id, b.connectedAt]));
          const rows: (Omit<SummaryRow, "mailboxes"> & {
            mailboxes: {
              direction: "INBOUND" | "OUTBOUND";
              mailboxId: string;
              readAt: Date | null;
              detachedAt: Date | null;
              providerSeen: boolean | null;
              readSync: string | null;
            }[];
            links: { confirmed: boolean }[];
            sentFromCrm: boolean;
          })[] = await tx.crmEmailMessage.findMany({
            where: {
              siteId: { in: siteIds },
              mailboxes: { some: { mailboxId: { in: [...mine] }, direction } },
              ...(cursor
                ? {
                    OR: [
                      { sentAt: { lt: cursor.at } },
                      { sentAt: cursor.at, id: { lt: cursor.id } },
                    ],
                  }
                : {}),
            },
            orderBy: [{ sentAt: "desc" }, { id: "desc" }],
            take: CRM_EMAIL_FOLDER_PAGE_SIZE + 1,
            select: {
              ...SUMMARY_SELECT,
              mailboxes: {
                select: {
                  direction: true,
                  mailboxId: true,
                  readAt: true,
                  detachedAt: true,
                  providerSeen: true,
                  readSync: true,
                },
              },
              links: { select: { confirmed: true } },
              sentFromCrm: true,
            },
          });
          const last = rows[CRM_EMAIL_FOLDER_PAGE_SIZE - 1];
          return {
            items: rows.slice(0, CRM_EMAIL_FOLDER_PAGE_SIZE).map((r) => {
              // DP-393: the row is the copy of the folder's direction (the Inbox: a received
              // copy, its real sender; Sent: a sent copy, its real recipients).
              const copy = folderCopy(r.sentAt, r.mailboxes, since, direction);
              return {
                message: this.summary(r, access, mine, copy?.mailboxId),
                linked: r.links.some((l) => l.confirmed),
                suggestions: r.links.filter((l) => !l.confirmed).length,
                sentFromCrm: r.sentFromCrm,
                unread:
                  folder === "inbox" &&
                  copy !== undefined &&
                  copyUnread(r.sentAt, copy, since.get(copy.mailboxId)),
              };
            }),
            nextCursor:
              rows.length > CRM_EMAIL_FOLDER_PAGE_SIZE && last
                ? encodeCursor(last.sentAt, last.id)
                : null,
          };
        })
      : { items: [], nextCursor: null };
    await access.audit(access.db({ siteIds: [], includePlatform: true }), {
      action: "email.folder_listed",
      resourceType: "crm_email",
      resourceId: null,
      siteId: null,
      permission: MAILBOX_CONNECT,
      metadata: { folder, count: page.items.length, paged: cursor !== null },
    });
    return page;
  }

  // --- links -----------------------------------------------------------------------------------

  private async linkTarget(access: StaffAccess, rawId: string) {
    const id = this.people.id(rawId);
    const siteIds = this.messageSites(access).filter((s) => this.canLink(access, s));
    if (siteIds.length === 0) {
      await access.require(EMAIL_LINK, { scope: "platform" }, { type: "crm_email_message", id });
    }
    const row = await access.crmData({ siteIds, includePlatform: false }, (tx) =>
      tx.crmEmailMessage.findFirst({
        where: { id, siteId: { in: siteIds } },
        select: { id: true, siteId: true },
      }),
    );
    if (!row) {
      await access.denied(EMAIL_LINK, { type: "crm_email_message", id }, "not_found_or_other_site");
      throw new ApiError("NOT_FOUND");
    }
    return row;
  }

  private async writeLinks<T>(
    access: StaffAccess,
    message: { id: string; siteId: string },
    fn: (tx: SiteScopedClient) => Promise<T>,
  ): Promise<T> {
    try {
      return await access.crmData({ siteIds: [message.siteId], includePlatform: false }, fn);
    } catch (error) {
      if (error instanceof ApiError) throw error;
      const text = JSON.stringify(error, Object.getOwnPropertyNames(error ?? {})) + String(error);
      if (
        /row-level security|e-mail links: |violates (check|foreign key|unique) constraint|42501|23514|23503|P2002|P2003|P2025/.test(
          text,
        )
      ) {
        await access.denied(EMAIL_LINK, { type: "crm_email_message", id: message.id }, "db_guard", {
          scope: "site",
          siteId: message.siteId,
        });
        throw conflict("db_guard", "link");
      }
      throw error;
    }
  }

  private async currentLinks(
    tx: SiteScopedClient,
    access: StaffAccess,
    message: { id: string; siteId: string },
  ) {
    const rows: LinkRow[] = await tx.crmEmailLink.findMany({
      where: { siteId: message.siteId, messageId: message.id },
      select: LINK_SELECT,
    });
    return this.links(tx, access, message.siteId, rows);
  }

  async addLink(ctx: RequestContext, rawId: string, body: unknown): Promise<CrmEmailLinksResponse> {
    const access = await this.access.begin(ctx);
    await this.anyAccess(access);
    const message = await this.linkTarget(access, rawId);
    const input = parseBody(CrmEmailLinkInputSchema, body);
    const siteId = message.siteId;
    const links = await this.writeLinks(access, message, async (tx) => {
      const targets: { personId: string | null; companyId: string | null }[] = [];
      if ("personId" in input) {
        const person = await tx.crmPerson.findFirst({
          where: { id: input.personId.toLowerCase(), siteId },
          select: PERSON_SELECT,
        });
        const shown = person
          ? (await this.people.loadPeople(tx, [siteId], [person]))[0]
          : undefined;
        if (!person || !shown) throw invalid("personId", "not_here");
        targets.push({ personId: person.id, companyId: null });
        // The person's current company is linked with them (as the sync does).
        if (person.companyId) targets.push({ personId: null, companyId: person.companyId });
      } else {
        const company = await tx.crmCompany.findFirst({
          where: { id: input.companyId.toLowerCase(), siteId },
          select: { id: true },
        });
        if (!company) throw invalid("companyId", "not_here");
        targets.push({ personId: null, companyId: company.id });
      }
      for (const t of targets) {
        const existing = await tx.crmEmailLink.findFirst({
          where: { siteId, messageId: message.id, personId: t.personId, companyId: t.companyId },
          select: { id: true, confirmed: true },
        });
        if (existing?.confirmed) continue;
        if (existing) {
          // Confirming a suggestion: the guard records the staff member (reason STAFF).
          await tx.crmEmailLink.update({
            where: { id: existing.id },
            data: { confirmed: true, reason: "STAFF", actorUserId: access.userId },
            select: { id: true },
          });
        } else {
          await tx.crmEmailLink.create({
            data: {
              siteId,
              messageId: message.id,
              personId: t.personId,
              companyId: t.companyId,
              confirmed: true,
              reason: "STAFF",
              actorUserId: access.userId,
            },
            select: { id: true },
          });
        }
      }
      await access.audit(tx, {
        action: "email.link_added",
        resourceType: "crm_email_message",
        resourceId: message.id,
        siteId,
        permission: EMAIL_LINK,
        metadata: {
          personId: targets.find((t) => t.personId)?.personId ?? null,
          companyIds: targets.map((t) => t.companyId).filter(Boolean),
          accessAssignmentIds: access.grantRefs(EMAIL_LINK, [siteId]),
        },
      });
      return this.currentLinks(tx, access, message);
    });
    return { links };
  }

  async removeLink(
    ctx: RequestContext,
    rawId: string,
    rawLinkId: string,
  ): Promise<CrmEmailLinksResponse> {
    const access = await this.access.begin(ctx);
    await this.anyAccess(access);
    const message = await this.linkTarget(access, rawId);
    const linkId = this.people.id(rawLinkId);
    const links = await this.writeLinks(access, message, async (tx) => {
      const link = await tx.crmEmailLink.findFirst({
        where: { id: linkId, siteId: message.siteId, messageId: message.id },
        select: { id: true, personId: true, companyId: true, confirmed: true },
      });
      if (!link) throw new ApiError("NOT_FOUND");
      await tx.crmEmailLink.delete({ where: { id: link.id }, select: { id: true } });
      await access.audit(tx, {
        action: "email.link_removed",
        resourceType: "crm_email_message",
        resourceId: message.id,
        siteId: message.siteId,
        permission: EMAIL_LINK,
        metadata: {
          linkId: link.id,
          personId: link.personId,
          companyId: link.companyId,
          wasSuggestion: !link.confirmed,
          accessAssignmentIds: access.grantRefs(EMAIL_LINK, [message.siteId]),
        },
      });
      return this.currentLinks(tx, access, message);
    });
    return { links };
  }

  /**
   * EMAIL-SETUP E1: a new person from an e-mail — created on the e-mail's site with the
   * counterpart's address (CRM-5 rules: crm:manage there, 409 `possible_duplicate` until
   * confirmed) and the e-mail linked to them (STAFF; the person's company with them). Two steps
   * with their own audit events; a refused link leaves the person (shown as such).
   */
  async createPerson(
    ctx: RequestContext,
    rawId: string,
    body: unknown,
  ): Promise<CrmEmailPersonCreatedResponse> {
    const access = await this.access.begin(ctx);
    await this.anyAccess(access);
    const input = parseBody(CrmEmailPersonCreateInputSchema, body);
    const message = await this.linkTarget(access, rawId);
    const row = await access.crmData({ siteIds: [message.siteId], includePlatform: false }, (tx) =>
      tx.crmEmailMessage.findFirst({
        where: { id: message.id, siteId: message.siteId },
        select: {
          fromAddress: true,
          toAddresses: true,
          ccAddresses: true,
          mailboxes: { select: { mailboxId: true, direction: true } },
        },
      }),
    );
    if (!row) throw new ApiError("NOT_FOUND");
    const mine = await this.myMailboxIds(access, [message.siteId]);
    const own = row.mailboxes.find((m) => mine.has(m.mailboxId)) ?? row.mailboxes[0];
    const ownAddresses = new Set(
      (
        await access.crmData({ siteIds: [message.siteId], includePlatform: false }, (tx) =>
          tx.crmMailbox.findMany({
            where: { siteId: message.siteId, id: { in: [...mine] } },
            select: { address: true },
          }),
        )
      ).map((b) => b.address),
    );
    const counterpart =
      own?.direction === "OUTBOUND"
        ? [...row.toAddresses, ...row.ccAddresses].find((a) => !ownAddresses.has(a))
        : row.fromAddress;
    if (!counterpart) throw conflict("no_counterpart", "email");
    const created = await this.manual.create(ctx, {
      siteId: message.siteId,
      firstName: input.firstName ?? null,
      lastName: input.lastName ?? null,
      email: counterpart,
      ...(input.companyId ? { companyId: input.companyId } : {}),
      ...(input.confirmDistinct ? { confirmDistinct: true } : {}),
    });
    const { links } = await this.addLink(ctx, message.id, { personId: created.person.id });
    return {
      person: { id: created.person.id, displayName: created.person.displayName ?? null },
      links,
    };
  }

  // --- conversations of a company or person ----------------------------------------------------

  private async threads(
    access: StaffAccess,
    siteId: string,
    where: Record<string, unknown>,
    resource: { type: "crm_company" | "crm_person"; id: string },
  ): Promise<CrmEmailThreadsResponse> {
    if (!access.allows(EMAIL_READ, { scope: "site", siteId })) {
      await access.require(EMAIL_READ, { scope: "site", siteId }, resource);
    }
    const mine = await this.myMailboxIds(access, [siteId]);
    const rows: SummaryRow[] = await access.crmData(
      { siteIds: [siteId], includePlatform: false },
      (tx) =>
        tx.crmEmailMessage.findMany({
          where: { siteId, links: { some: { confirmed: true, ...where } } },
          orderBy: [{ sentAt: "desc" }, { id: "desc" }],
          take: THREAD_SCAN + 1,
          select: SUMMARY_SELECT,
        }),
    );
    const byThread = new Map<string, SummaryRow[]>();
    for (const r of rows.slice(0, THREAD_SCAN)) {
      byThread.set(r.threadKey, [...(byThread.get(r.threadKey) ?? []), r]);
    }
    const threads: CrmEmailThread[] = [...byThread.entries()]
      .slice(0, CRM_EMAIL_THREADS_PAGE_SIZE)
      .map(([threadKey, list]) => ({
        threadKey,
        subject: list[list.length - 1]?.subject || list[0]?.subject || "",
        lastAt: (list[0] as SummaryRow).sentAt.toISOString(),
        count: list.length,
        messages: list.slice(0, THREAD_MESSAGES_MAX).map((r) => this.summary(r, access, mine)),
      }));
    const truncated = rows.length > THREAD_SCAN || byThread.size > CRM_EMAIL_THREADS_PAGE_SIZE;
    await access.audit(access.db({ siteIds: [siteId], includePlatform: false }), {
      action:
        resource.type === "crm_company"
          ? "email.company_threads_viewed"
          : "email.person_threads_viewed",
      resourceType: resource.type,
      resourceId: resource.id,
      siteId,
      permission: EMAIL_READ,
      metadata: {
        threads: threads.length,
        messages: threads.reduce((n, t) => n + t.count, 0),
        truncated,
        accessAssignmentIds: access.grantRefs(EMAIL_READ, [siteId]),
      },
    });
    return { threads, truncated };
  }

  async companyThreads(ctx: RequestContext, rawId: string): Promise<CrmEmailThreadsResponse> {
    const access = await this.access.begin(ctx);
    const siteIds = await this.people.readSites(access);
    const company = await this.people.companyIn(access, siteIds, rawId);
    const peopleIds = await access.crmData(
      { siteIds: [company.siteId], includePlatform: false },
      (tx) =>
        tx.crmPerson
          .findMany({
            where: { siteId: company.siteId, companyId: company.id },
            select: { id: true },
          })
          .then((r) => r.map((p) => p.id)),
    );
    return this.threads(
      access,
      company.siteId,
      {
        OR: [
          { companyId: company.id },
          ...(peopleIds.length ? [{ personId: { in: peopleIds } }] : []),
        ],
      },
      { type: "crm_company", id: company.id },
    );
  }

  async personThreads(ctx: RequestContext, rawId: string): Promise<CrmEmailThreadsResponse> {
    const access = await this.access.begin(ctx);
    const siteIds = await this.people.readSites(access);
    const id = this.people.id(rawId);
    const person = await access.crmData({ siteIds, includePlatform: false }, (tx) =>
      tx.crmPerson.findFirst({
        where: { id, siteId: { in: siteIds } },
        select: { id: true, siteId: true },
      }),
    );
    if (!person) return this.people.notFound(access, "crm_person", id);
    return this.threads(
      access,
      person.siteId,
      { personId: person.id },
      { type: "crm_person", id: person.id },
    );
  }

  /** The provider names, for tests and the controller. */
  static readonly PROVIDERS: readonly CrmMailboxProvider[] = CRM_MAILBOX_PROVIDERS;
}
