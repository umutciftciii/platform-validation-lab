/**
 * CRM R3 (DP-353, ADR-032 D18): writing and sending e-mail from the CRM through the author's own
 * connected mailbox (Gmail API / Microsoft Graph).
 *
 * - Who: the mailbox's owner (mailbox:connect on its site, so nothing while the module is off)
 *   with crm:manage on that site (the e-mail is written on CRM records). The database repeats
 *   every check (email_outbound_* functions) and the author alone reads their sends.
 * - Compose: the form starts from a person (their own e-mail, else their newest live lead's), a
 *   company (its general e-mail) or an e-mail answered (its sender; "reply all" the others too,
 *   never the mailbox itself; "Re: …"; the text quoted), with the sending mailboxes of that site.
 * - Send: the send is recorded first (SENDING, one per author and compose form: a repeated
 *   submit never sends twice), then handed to the provider outside any transaction. SENT only
 *   with the provider's answer (its message id); the copy becomes a CRM e-mail of the sending
 *   mailbox, linked to the record and the conversation. A refusal or a missing answer is FAILED
 *   with a reason code; `outcomeUncertain` (timeout, network, 5xx) warns that it may have left —
 *   the sync marks it SENT when it finds the copy by its Message-ID (Graph; Gmail when its
 *   answer came). Retry: the same send again (at most 5 attempts), never a new one.
 * - Tokens: decrypted for this one call (bound to the mailbox), refreshed when they expire
 *   within a minute or the provider refuses them once (stored again, still encrypted). A grant
 *   the provider no longer accepts sets the mailbox to REAUTH_REQUIRED; a consent without
 *   sending clears its send scope (the owner approves again).
 * - DP-391 (ADR-032 D24): the platform's send policy (send-policy.service.ts) decides who may
 *   receive mail — TEST (default): the allowed addresses / domains only (the owner's list plus
 *   DP_EMAIL_SEND_ALLOWLIST); LIVE: any valid address. Checked for every send and retry, for every
 *   provider, before anything is recorded; a refusal names each refused recipient (`to.N`, `cc.N`).
 *
 * Audit events: ids, counts, provider, outcome, reason codes — never an address, subject or text.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import {
  CRM_EMAIL_OUTBOX_PAGE_SIZE,
  CRM_EMAIL_SEND_ATTEMPTS,
  CrmEmailOutboxQuerySchema,
  CrmEmailSendInputSchema,
  listWindow,
  UuidSchema,
  type CrmEmailComposeResponse,
  type CrmEmailOutbound,
  type CrmEmailOutboxResponse,
  type CrmEmailSender,
  type CrmEmailSendResponse,
  type CrmMailboxProvider,
} from "@dream/contracts";
import { ApiError, parseBody } from "../../iam/http/api-error.js";
import type { RequestContext } from "../../iam/http/request-context.js";
import type { SiteScopedClient } from "../../iam/site-scope.js";
import { StaffAccessService, type StaffAccess } from "../../iam/staff/access.js";
import { CRM_MANAGE } from "../crm-companies.service.js";
import { CrmPeopleService, PERSON_SELECT } from "../crm-people.service.js";
import type { EmailConfig } from "./config.js";
import {
  sqlOutboundBegin,
  sqlOutboundFailed,
  sqlOutboundPrepared,
  sqlOutboundRetry,
  sqlOutboundContent,
  sqlOutboundSent,
  sqlOutboundTokens,
  type OutboundStart,
} from "./email-sql.js";
import { MAILBOX_CONNECT } from "./email.service.js";
import { newMessageId, oneLine, replySubject } from "./mime.js";
import { cleanAddress, contentKeyOf } from "./normalize.js";
import { EmailProviderClients } from "./provider-settings.js";
import { EMAIL_CONFIG, MAIL_ADAPTERS, type MailAdapters } from "./providers/registry.js";
import { MailProviderError, needsReauth, type OutgoingMail } from "./providers/types.js";
import { EmailSendPolicyService } from "./send-policy.service.js";
import { openTokens, sealTokens } from "./tokens.js";

/** One deadline for the whole provider exchange of a send (Graph: draft, reply, send). */
export const SEND_TIMEOUT_MS = 45_000;
/** A send left SENDING this long is treated as interrupted (retry allowed, outcome unknown). */
export const STUCK_SENDING_MS = 5 * 60_000;
/** Reason codes after which the e-mail may have left although no answer came. */
export const UNCERTAIN_CODES: ReadonlySet<string> = new Set([
  "timeout",
  "network_error",
  "provider_unavailable",
  "outcome_unknown",
]);
/** Reason codes a retry cannot fix (the e-mail itself, the deployment's allow-list). */
const FINAL_CODES: ReadonlySet<string> = new Set(["message_rejected", "recipient_not_allowed"]);
/** Characters of the answered e-mail quoted under a reply. */
const QUOTE_MAX = 20_000;

const conflict = (rule: string, path = "email") => new ApiError("CONFLICT_STATE", [{ path, rule }]);
const invalid = (path: string, rule = "invalid") =>
  new ApiError("VALIDATION_FAILED", [{ path, rule }]);

const OUTBOUND_SELECT = {
  id: true,
  siteId: true,
  mailboxId: true,
  status: true,
  toAddresses: true,
  ccAddresses: true,
  subject: true,
  bodyText: true,
  replyToMessageId: true,
  personId: true,
  companyId: true,
  messageId: true,
  attempts: true,
  lastErrorCode: true,
  lastAttemptAt: true,
  sentAt: true,
  createdAt: true,
} as const;

interface OutboundRow {
  id: string;
  siteId: string;
  mailboxId: string;
  status: "SENDING" | "SENT" | "FAILED";
  toAddresses: string[];
  ccAddresses: string[];
  subject: string;
  bodyText: string;
  replyToMessageId: string | null;
  personId: string | null;
  companyId: string | null;
  messageId: string | null;
  attempts: number;
  lastErrorCode: string | null;
  lastAttemptAt: Date | null;
  sentAt: Date | null;
  createdAt: Date;
}

interface MailboxRow {
  id: string;
  siteId: string;
  provider: CrmMailboxProvider;
  address: string;
  status: "CONNECTED" | "ERROR" | "REAUTH_REQUIRED" | "DISCONNECTED";
  sendScope: boolean;
}

const MAILBOX_SELECT = {
  id: true,
  siteId: true,
  provider: true,
  address: true,
  status: true,
  sendScope: true,
} as const;

/**
 * EMAIL-SETUP E1: who a reply goes to, from the copy answered (DP-393: the copy in the mailbox the
 * author answers from — received there or sent from there). A received copy: its sender. A sent
 * one: its recipients (To, else Cc). Never the caller's own addresses. DP-393: when that leaves
 * nobody — the sender of a received copy is one of the caller's own addresses (an e-mail between
 * their own mailboxes), or a sent copy went only to their own addresses — nothing is guessed:
 * "To" stays empty and the participants are offered as `choices` (`own` marks the caller's own).
 * "Reply all" adds the other participants as Cc (none while the author still chooses).
 */
export function replyRecipients(
  m: { fromAddress: string; toAddresses: readonly string[]; ccAddresses: readonly string[] },
  outbound: boolean,
  own: ReadonlySet<string>,
  all: boolean,
): { to: string[]; cc: string[]; choices: { address: string; own: boolean }[] } {
  const uniq = (list: readonly string[]) => [...new Set(list.filter(Boolean))];
  const others = (list: readonly string[]) => uniq(list).filter((a) => !own.has(a));
  const to = outbound
    ? others(m.toAddresses).length
      ? others(m.toAddresses)
      : others(m.ccAddresses)
    : others([m.fromAddress]);
  if (to.length === 0) {
    const everyone = uniq([
      ...(outbound ? [] : [m.fromAddress]),
      ...m.toAddresses,
      ...m.ccAddresses,
    ]);
    return {
      to: [],
      cc: [],
      choices: everyone
        .map((address) => ({ address, own: own.has(address) }))
        .sort((a, b) => Number(a.own) - Number(b.own)),
    };
  }
  const cc = all
    ? others([m.fromAddress, ...m.toAddresses, ...m.ccAddresses]).filter((a) => !to.includes(a))
    : [];
  return { to, cc, choices: [] };
}

function quoteOf(m: { fromAddress: string; sentAt: Date; bodyText: string }): string {
  const text = m.bodyText.length > QUOTE_MAX ? `${m.bodyText.slice(0, QUOTE_MAX)}…` : m.bodyText;
  const quoted = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => (l ? `> ${l}` : ">"))
    .join("\n");
  return `\n\n${m.sentAt.toISOString().slice(0, 16).replace("T", " ")} UTC, ${m.fromAddress}:\n${quoted}`;
}

@Injectable()
export class CrmEmailSendService {
  constructor(
    @Inject(StaffAccessService) private readonly access: StaffAccessService,
    @Inject(CrmPeopleService) private readonly people: CrmPeopleService,
    @Inject(EMAIL_CONFIG) private readonly config: EmailConfig,
    @Inject(MAIL_ADAPTERS) private readonly adapters: MailAdapters,
    @Inject(EmailProviderClients) private readonly clients: EmailProviderClients,
    @Inject(EmailSendPolicyService) private readonly policy: EmailSendPolicyService,
  ) {}

  // --- helpers ---------------------------------------------------------------------------------

  /** Sites where the caller sends: mailbox:connect and crm:manage; none at all is a 403. */
  private async sendSites(access: StaffAccess): Promise<string[]> {
    const manage = new Set(access.sitesWith(CRM_MANAGE));
    const ids = access.sitesWith(MAILBOX_CONNECT).filter((s) => manage.has(s));
    if (ids.length === 0) {
      await access.require(MAILBOX_CONNECT, { scope: "platform" }, { type: "crm_email", id: null });
      await access.require(CRM_MANAGE, { scope: "platform" }, { type: "crm_email", id: null });
    }
    return ids;
  }

  private siteKey(access: StaffAccess, siteId: string): "BV" | "CORPORATE" {
    return access.sites.find((s) => s.id === siteId)?.key ?? "BV";
  }

  private sender(m: MailboxRow): CrmEmailSender {
    return {
      id: m.id,
      address: m.address,
      provider: m.provider,
      blocked:
        m.status === "DISCONNECTED" || m.status === "REAUTH_REQUIRED"
          ? "mailbox_unavailable"
          : m.sendScope
            ? null
            : "send_scope_missing",
    };
  }

  /** The caller's own mailboxes (any status but disconnected) on the site. */
  private ownMailboxes(tx: SiteScopedClient, access: StaffAccess, siteId: string) {
    return tx.crmMailbox.findMany({
      where: { siteId, ownerUserId: access.userId, status: { not: "DISCONNECTED" } },
      select: MAILBOX_SELECT,
      orderBy: [{ connectedAt: "desc" }, { id: "asc" }],
    }) as Promise<MailboxRow[]>;
  }

  /** A person's address: their own e-mail, else the newest live lead's. */
  private async personRef(tx: SiteScopedClient, siteId: string, personId: string) {
    const row = await tx.crmPerson.findFirst({
      where: { id: personId, siteId },
      select: PERSON_SELECT,
    });
    if (!row) return null;
    const [shown] = await this.people.loadPeople(tx, [siteId], [row]);
    if (!shown) return null;
    const email = shown.email ?? shown.leads.find((l) => !l.anonymised && l.email)?.email ?? null;
    return { id: shown.id, displayName: shown.displayName, email };
  }

  private views(
    access: StaffAccess,
    tx: SiteScopedClient,
    rows: readonly OutboundRow[],
  ): Promise<CrmEmailOutbound[]> {
    return (async () => {
      if (rows.length === 0) return [];
      const mailboxes = (await tx.crmMailbox.findMany({
        where: { id: { in: [...new Set(rows.map((r) => r.mailboxId))] } },
        select: MAILBOX_SELECT,
      })) as MailboxRow[];
      const boxById = new Map(mailboxes.map((m) => [m.id, m]));
      const personIds = [...new Set(rows.map((r) => r.personId).filter(Boolean))] as string[];
      const companyIds = [...new Set(rows.map((r) => r.companyId).filter(Boolean))] as string[];
      const persons = personIds.length
        ? await tx.crmPerson.findMany({ where: { id: { in: personIds } }, select: PERSON_SELECT })
        : [];
      const siteIds = [...new Set(rows.map((r) => r.siteId))];
      const shown = new Map(
        (await this.people.loadPeople(tx, siteIds, persons)).map((p) => [p.id, p.displayName]),
      );
      const companies = companyIds.length
        ? await tx.crmCompany.findMany({
            where: { id: { in: companyIds } },
            select: { id: true, name: true },
          })
        : [];
      const companyById = new Map(companies.map((c) => [c.id, c.name]));
      const now = Date.now();
      return rows.map((r) => {
        const box = boxById.get(r.mailboxId);
        const stuck =
          r.status === "SENDING" &&
          r.lastAttemptAt !== null &&
          now - r.lastAttemptAt.getTime() > STUCK_SENDING_MS;
        const usable =
          !!box && (box.status === "CONNECTED" || box.status === "ERROR") && box.sendScope;
        const code = r.lastErrorCode;
        return {
          id: r.id,
          siteKey: this.siteKey(access, r.siteId),
          status: r.status,
          mailbox: {
            id: r.mailboxId,
            address: box?.address ?? "",
            provider: box?.provider ?? "GMAIL",
          },
          to: r.toAddresses,
          cc: r.ccAddresses,
          subject: r.subject,
          bodyText: r.bodyText,
          person: r.personId
            ? { id: r.personId, displayName: shown.get(r.personId) ?? null }
            : null,
          company:
            r.companyId && companyById.has(r.companyId)
              ? { id: r.companyId, name: companyById.get(r.companyId) ?? "" }
              : null,
          replyToMessageId: r.replyToMessageId,
          messageId: r.messageId,
          attempts: r.attempts,
          lastErrorCode: code,
          outcomeUncertain: stuck || (r.status === "FAILED" && !!code && UNCERTAIN_CODES.has(code)),
          retryable:
            usable &&
            r.attempts < CRM_EMAIL_SEND_ATTEMPTS &&
            (stuck || (r.status === "FAILED" && !(code && FINAL_CODES.has(code)))),
          createdAt: r.createdAt.toISOString(),
          lastAttemptAt: r.lastAttemptAt?.toISOString() ?? null,
          sentAt: r.sentAt?.toISOString() ?? null,
        } satisfies CrmEmailOutbound;
      });
    })();
  }

  private async view(access: StaffAccess, siteId: string, id: string): Promise<CrmEmailOutbound> {
    const out = await access.crmData({ siteIds: [siteId], includePlatform: false }, async (tx) => {
      const row = (await tx.crmEmailOutbound.findFirst({
        where: { id, siteId, ownerUserId: access.userId },
        select: OUTBOUND_SELECT,
      })) as OutboundRow | null;
      return row ? (await this.views(access, tx, [row]))[0] : undefined;
    });
    if (!out) throw new ApiError("NOT_FOUND");
    return out;
  }

  // --- compose ---------------------------------------------------------------------------------

  async compose(
    ctx: RequestContext,
    query: {
      personId?: string | undefined;
      companyId?: string | undefined;
      replyTo?: string | undefined;
      all?: string | undefined;
      siteId?: string | undefined;
      /** DP-393: the copy answered — the caller's mailbox it was received in or sent from. */
      mailboxId?: string | undefined;
    },
  ): Promise<CrmEmailComposeResponse> {
    const access = await this.access.begin(ctx);
    const sites = await this.sendSites(access);
    const { mode } = await this.policy.policy((fn) => access.staffData(fn));
    const uuid = (v: string | undefined, path: string) => {
      if (v === undefined) return null;
      if (!UuidSchema.safeParse(v).success) throw invalid(path);
      return v.toLowerCase();
    };
    const personId = uuid(query.personId, "personId");
    const companyId = uuid(query.companyId, "companyId");
    const replyTo = uuid(query.replyTo, "replyTo");
    const wanted = uuid(query.siteId, "siteId");
    const copyOf = uuid(query.mailboxId, "mailboxId");
    if (copyOf && !replyTo) throw invalid("mailboxId", "reply_only");
    if ([personId, companyId, replyTo].filter(Boolean).length > 1) throw invalid("replyTo", "one");
    const out = await access.crmData({ siteIds: sites, includePlatform: false }, async (tx) => {
      let siteId = wanted && sites.includes(wanted) ? wanted : (sites[0] as string);
      let to: string[] = [];
      let cc: string[] = [];
      let subject = "";
      let quote = "";
      let person: CrmEmailComposeResponse["person"] = null;
      let company: CrmEmailComposeResponse["company"] = null;
      let reply: CrmEmailComposeResponse["replyTo"] = null;
      let replyMailboxes: Set<string> | null = null;
      let replyCopies: CrmEmailComposeResponse["replyCopies"] = [];
      let recipientChoices: CrmEmailComposeResponse["recipientChoices"] = [];
      if (replyTo) {
        const mineAll = await tx.crmMailbox.findMany({
          where: { siteId: { in: sites }, ownerUserId: access.userId },
          select: { id: true },
        });
        const m = await tx.crmEmailMessage.findFirst({
          where: {
            id: replyTo,
            siteId: { in: sites },
            mailboxes: { some: { mailboxId: { in: mineAll.map((b) => b.id) } } },
          },
          select: {
            id: true,
            siteId: true,
            subject: true,
            fromAddress: true,
            toAddresses: true,
            ccAddresses: true,
            sentAt: true,
            bodyText: true,
            mailboxes: { select: { mailboxId: true, direction: true } },
          },
        });
        if (!m) return null;
        siteId = m.siteId;
        const own = await this.ownMailboxes(tx, access, siteId);
        const ownAddresses = new Set(own.map((b) => b.address));
        const inMine = m.mailboxes
          .filter((x) => own.some((b) => b.id === x.mailboxId))
          .sort((a, b) => a.mailboxId.localeCompare(b.mailboxId));
        if (inMine.length === 0) return null;
        subject = replySubject(m.subject);
        quote = quoteOf(m);
        // DP-393: the copy answered. Named: that one (or not found). Not named: the only copy,
        // or copies all received / all sent (the same recipients; the author picks the sender
        // among those mailboxes). Received in one of the caller's mailboxes and sent from another:
        // the author chooses first — nothing is filled in from a guess.
        const chosen = copyOf ? inMine.filter((x) => x.mailboxId === copyOf) : inMine;
        if (chosen.length === 0) return null;
        if (new Set(chosen.map((x) => x.direction)).size > 1) {
          replyCopies = chosen.map((x) => ({
            mailboxId: x.mailboxId,
            address: own.find((b) => b.id === x.mailboxId)?.address ?? "",
            direction: x.direction,
          }));
          replyMailboxes = new Set();
        } else {
          const first = chosen[0]!;
          replyMailboxes = new Set(chosen.map((x) => x.mailboxId));
          const r = replyRecipients(
            m,
            first.direction === "OUTBOUND",
            ownAddresses,
            query.all === "1",
          );
          to = r.to;
          cc = r.cc;
          recipientChoices = r.choices;
          reply = { id: m.id, subject: m.subject, mailboxId: first.mailboxId };
        }
      } else if (personId) {
        const p = await tx.crmPerson.findFirst({
          where: { id: personId, siteId: { in: sites } },
          select: { siteId: true },
        });
        if (!p) return null;
        siteId = p.siteId;
        const ref = await this.personRef(tx, siteId, personId);
        if (!ref) return null;
        person = { id: ref.id, displayName: ref.displayName };
        if (ref.email) to = [ref.email];
      } else if (companyId) {
        const c = await tx.crmCompany.findFirst({
          where: { id: companyId, siteId: { in: sites } },
          select: { id: true, siteId: true, name: true, email: true },
        });
        if (!c) return null;
        siteId = c.siteId;
        company = { id: c.id, name: c.name };
        if (c.email) to = [c.email];
      }
      const own = await this.ownMailboxes(tx, access, siteId);
      const senders = own
        .filter((b) => replyMailboxes === null || replyMailboxes.has(b.id))
        .map((b) => this.sender(b));
      return {
        siteId,
        siteKey: this.siteKey(access, siteId),
        senders,
        to,
        cc,
        subject,
        quote,
        person,
        company,
        replyTo: reply,
        replyCopies,
        recipientChoices,
        noAddress: to.length === 0 && recipientChoices.length === 0 && replyCopies.length === 0,
        sendRestricted: mode === "TEST",
        sendMode: mode,
      } satisfies CrmEmailComposeResponse;
    });
    if (!out) {
      const id = replyTo ?? personId ?? companyId;
      await access.denied(
        MAILBOX_CONNECT,
        { type: replyTo ? "crm_email_message" : personId ? "crm_person" : "crm_company", id },
        "not_found_or_other_site",
      );
      throw new ApiError("NOT_FOUND");
    }
    await access.audit(access.db({ siteIds: [out.siteId], includePlatform: false }), {
      action: "email.compose_opened",
      resourceType: "crm_email",
      resourceId: replyTo ?? personId ?? companyId,
      siteId: out.siteId,
      permission: MAILBOX_CONNECT,
      metadata: {
        kind: replyTo ? "reply" : personId ? "person" : companyId ? "company" : "new",
        senders: out.senders.length,
        prefilled: out.to.length + out.cc.length,
        // DP-393: the author had to choose the copy / the recipient (counts only).
        replyCopies: out.replyCopies.length,
        recipientChoices: out.recipientChoices.length,
      },
    });
    return out;
  }

  // --- send ------------------------------------------------------------------------------------

  async send(ctx: RequestContext, body: unknown): Promise<CrmEmailSendResponse> {
    const access = await this.access.begin(ctx);
    await this.clients.ready();
    const input = parseBody(CrmEmailSendInputSchema, body);
    const sites = await this.sendSites(access);
    const clean = (list: readonly string[], path: string) =>
      [
        ...new Set(
          list.map((a) => {
            const c = cleanAddress(a);
            if (!c) throw invalid(path);
            return c;
          }),
        ),
      ] as string[];
    const to = clean(input.to, "to");
    const cc = clean(input.cc, "cc").filter((a) => !to.includes(a));
    await this.applyPolicy(access, to, cc);
    const mailboxId = input.mailboxId.toLowerCase();
    const box = (await access.crmData({ siteIds: sites, includePlatform: false }, (tx) =>
      tx.crmMailbox.findFirst({
        where: { id: mailboxId, siteId: { in: sites }, ownerUserId: access.userId },
        select: MAILBOX_SELECT,
      }),
    )) as MailboxRow | null;
    if (!box) {
      await access.denied(
        MAILBOX_CONNECT,
        { type: "crm_mailbox", id: mailboxId },
        "not_found_or_other_site",
      );
      throw new ApiError("NOT_FOUND");
    }
    // Audited 403 when crm:manage is missing on the mailbox's site (sendSites took any site).
    await access.require(
      CRM_MANAGE,
      { scope: "site", siteId: box.siteId },
      {
        type: "crm_mailbox",
        id: box.id,
      },
    );
    const id = randomUUID();
    const start = await access.staffData((tx) =>
      sqlOutboundBegin(tx, {
        id,
        clientKey: input.clientKey.toLowerCase(),
        mailboxId,
        to,
        cc,
        subject: oneLine(input.subject),
        bodyText: input.bodyText.replace(/\r\n?/g, "\n"),
        replyToMessageId: input.replyToMessageId?.toLowerCase() ?? null,
        personId: input.personId?.toLowerCase() ?? null,
        companyId: input.companyId?.toLowerCase() ?? null,
      }),
    );
    return this.afterStart(access, start, box.siteId, {
      to,
      cc,
      subject: oneLine(input.subject),
      bodyText: input.bodyText.replace(/\r\n?/g, "\n"),
      kind: input.replyToMessageId ? "reply" : "new",
    });
  }

  /**
   * DP-391: the send policy, the same for every provider. A refusal (409) names each refused
   * recipient by its field and position (`to.0`, `cc.1`, …) so the form can point at it; the audit
   * event counts them (never an address).
   */
  private async applyPolicy(
    access: StaffAccess,
    to: readonly string[],
    cc: readonly string[],
  ): Promise<void> {
    const { mode, refused } = await this.policy.check((fn) => access.staffData(fn), [...to, ...cc]);
    if (refused.length === 0) return;
    const blocked = new Set(refused);
    await access.denied(MAILBOX_CONNECT, { type: "crm_email", id: null }, "recipient_not_allowed");
    throw new ApiError("CONFLICT_STATE", [
      ...to.flatMap((a, i) =>
        blocked.has(a) ? [{ path: `to.${i}`, rule: "recipient_not_allowed" }] : [],
      ),
      ...cc.flatMap((a, i) =>
        blocked.has(a) ? [{ path: `cc.${i}`, rule: "recipient_not_allowed" }] : [],
      ),
      { path: "sendMode", rule: mode === "TEST" ? "test_mode" : "live_mode" },
    ]);
  }

  async retry(ctx: RequestContext, rawId: string): Promise<CrmEmailSendResponse> {
    const access = await this.access.begin(ctx);
    await this.clients.ready();
    const sites = await this.sendSites(access);
    const id = this.people.id(rawId);
    const row = (await access.crmData({ siteIds: sites, includePlatform: false }, (tx) =>
      tx.crmEmailOutbound.findFirst({
        where: { id, siteId: { in: sites }, ownerUserId: access.userId },
        select: OUTBOUND_SELECT,
      }),
    )) as OutboundRow | null;
    if (!row) {
      await access.denied(
        MAILBOX_CONNECT,
        { type: "crm_email_outbound", id },
        "not_found_or_other_site",
      );
      throw new ApiError("NOT_FOUND");
    }
    if (row.lastErrorCode && FINAL_CODES.has(row.lastErrorCode)) {
      throw conflict("not_retryable", "outbound");
    }
    await this.applyPolicy(access, row.toAddresses, row.ccAddresses);
    const start = await access.staffData((tx) => sqlOutboundRetry(tx, id));
    return this.afterStart(access, start, row.siteId, {
      to: row.toAddresses,
      cc: row.ccAddresses,
      subject: row.subject,
      bodyText: row.bodyText,
      kind: "retry",
    });
  }

  private async afterStart(
    access: StaffAccess,
    start: OutboundStart,
    siteId: string,
    mail: {
      to: string[];
      cc: string[];
      subject: string;
      bodyText: string;
      kind: "new" | "reply" | "retry";
    },
  ): Promise<CrmEmailSendResponse> {
    if (start.outcome === "existing" && start.outboundId) {
      return { outcome: "existing", outbound: await this.view(access, siteId, start.outboundId) };
    }
    if (start.outcome !== "started" || !start.outboundId || !start.mailbox) {
      const rule = start.outcome === "started" ? "refused" : start.outcome;
      await access.denied(
        MAILBOX_CONNECT,
        { type: "crm_email_outbound", id: start.outboundId },
        rule,
        { scope: "site", siteId },
      );
      throw conflict(rule === "refused" ? "send_refused" : rule, "outbound");
    }
    const outboundId = start.outboundId;
    const box = start.mailbox;
    await access.audit(access.db({ siteIds: [siteId], includePlatform: false }), {
      action: "email.send_started",
      resourceType: "crm_email_outbound",
      resourceId: outboundId,
      siteId,
      permission: MAILBOX_CONNECT,
      metadata: {
        provider: box.provider,
        kind: mail.kind,
        recipients: mail.to.length + mail.cc.length,
      },
    });
    const outcome = await this.dispatch(access, outboundId, siteId, box, start.reply, mail);
    return { outcome, outbound: await this.view(access, siteId, outboundId) };
  }

  /** The provider exchange of one attempt; records SENT or FAILED. */
  private async dispatch(
    access: StaffAccess,
    outboundId: string,
    siteId: string,
    box: NonNullable<OutboundStart["mailbox"]>,
    reply: OutboundStart["reply"],
    mail: { to: string[]; cc: string[]; subject: string; bodyText: string },
  ): Promise<"sent" | "failed"> {
    const adapter = this.adapters.get(box.provider);
    const ref = {
      siteId,
      provider: box.provider,
      address: box.address,
      ownerUserId: box.ownerUserId,
    };
    const signal = AbortSignal.timeout(SEND_TIMEOUT_MS);
    const outgoing: OutgoingMail = {
      from: box.address,
      to: mail.to,
      cc: mail.cc,
      subject: mail.subject,
      bodyText: mail.bodyText,
      messageId: newMessageId(outboundId, box.address, randomBytes(6).toString("hex")),
      reply,
    };
    // DP-381: what is sent, as the sync will see its copy (text only: no HTML, no attachment).
    const identity = contentKeyOf({
      fromAddress: box.address,
      to: mail.to,
      cc: mail.cc,
      subject: mail.subject,
      bodyText: mail.bodyText,
    });
    let refreshed = false;
    try {
      if (!adapter || !this.config.keyring) throw new MailProviderError("not_configured");
      // Recorded before the send: a lost answer is reconciled only with a copy of this content.
      await access.staffData((tx) => sqlOutboundContent(tx, outboundId, identity.key));
      let tokens = openTokens(this.config, ref, box.ciphertext);
      const refresh = async () => {
        tokens = await adapter.refresh(tokens.refreshToken, { signal });
        refreshed = true;
        const sealed = sealTokens(this.config, ref, tokens);
        await access.staffData((tx) => sqlOutboundTokens(tx, outboundId, sealed));
      };
      if (tokens.expiresAt - Date.now() < 60_000) await refresh();
      const prepared = async (imid: string) => {
        await access.staffData((tx) => sqlOutboundPrepared(tx, outboundId, imid));
      };
      let sent;
      try {
        sent = await adapter.send(tokens.accessToken, outgoing, { signal, prepared });
      } catch (error) {
        // An access token refused once: refreshed and tried again (nothing was sent: 401).
        if (error instanceof MailProviderError && error.code === "token_revoked" && !refreshed) {
          await refresh();
          sent = await adapter.send(tokens.accessToken, outgoing, { signal, prepared });
        } else {
          throw error;
        }
      }
      const messageId = await access.staffData((tx) =>
        sqlOutboundSent(tx, {
          id: outboundId,
          providerMessageId: sent.providerMessageId,
          providerThreadId: sent.providerThreadId,
          internetMessageId: sent.internetMessageId,
          sentAt: new Date(),
          contentKey: identity.key,
          contentShareable: identity.shareable,
        }),
      );
      await access.audit(access.db({ siteIds: [siteId], includePlatform: false }), {
        action: "email.sent",
        resourceType: "crm_email_outbound",
        resourceId: outboundId,
        siteId,
        permission: MAILBOX_CONNECT,
        // EMAIL-SETUP E2: what went wrong after the acceptance (Sent copy, refused recipients).
        metadata: { provider: box.provider, messageId, refreshed, warnings: sent.warnings ?? [] },
      });
      return "sent";
    } catch (error) {
      const code =
        error instanceof MailProviderError
          ? error.code
          : (error as Error)?.name === "SecretBoxError"
            ? "token_unreadable"
            : (error as Error)?.name === "MimeError"
              ? "message_rejected"
              : "send_failed";
      const reauth =
        (error instanceof MailProviderError &&
          needsReauth(error.code) &&
          error.code !== "permission_denied") ||
        code === "token_unreadable";
      await access
        .staffData((tx) =>
          sqlOutboundFailed(tx, {
            id: outboundId,
            code,
            reauth,
            scopeMissing: code === "scope_missing",
          }),
        )
        .catch(() => undefined);
      await access.audit(access.db({ siteIds: [siteId], includePlatform: false }), {
        action: "email.send_failed",
        resourceType: "crm_email_outbound",
        resourceId: outboundId,
        siteId,
        permission: MAILBOX_CONNECT,
        failure: { reason: code },
        metadata: {
          provider: box.provider,
          reauth,
          uncertain: UNCERTAIN_CODES.has(code),
          // DP-366: the provider's own reason code and status (never its message).
          httpStatus: error instanceof MailProviderError ? error.status : null,
          providerReason: error instanceof MailProviderError ? error.reason : null,
        },
      });
      return "failed";
    }
  }

  // --- the author's sends ----------------------------------------------------------------------

  /**
   * The caller's sends, newest first. UX-SCALE-3 (DP-506): with a paging query, one page of them
   * with the pagination and the number of failed sends (so a failed send is never out of sight).
   */
  async outbox(
    ctx: RequestContext,
    rawQuery: Record<string, unknown> | null = null,
  ): Promise<CrmEmailOutboxResponse> {
    const access = await this.access.begin(ctx);
    const siteIds = access.sitesWith(MAILBOX_CONNECT);
    if (siteIds.length === 0) {
      await access.require(MAILBOX_CONNECT, { scope: "platform" }, { type: "crm_email", id: null });
    }
    const query = rawQuery ? parseBody(CrmEmailOutboxQuerySchema, rawQuery) : null;
    const where = { siteId: { in: siteIds }, ownerUserId: access.userId };
    const { items, pagination, failed } = await access.crmData(
      { siteIds, includePlatform: false },
      async (tx) => {
        const [total, failedCount] = query
          ? await Promise.all([
              tx.crmEmailOutbound.count({ where }),
              tx.crmEmailOutbound.count({ where: { ...where, status: "FAILED" } }),
            ])
          : [null, null];
        const win = query && total !== null ? listWindow(total, query.page, query.pageSize) : null;
        const rows = (await tx.crmEmailOutbound.findMany({
          where,
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          skip: win?.skip ?? 0,
          take: query?.pageSize ?? CRM_EMAIL_OUTBOX_PAGE_SIZE,
          select: OUTBOUND_SELECT,
        })) as OutboundRow[];
        return {
          items: await this.views(access, tx, rows),
          pagination: win?.pagination ?? null,
          failed: failedCount,
        };
      },
    );
    await access.audit(access.db({ siteIds: [], includePlatform: true }), {
      action: "email.outbox_listed",
      resourceType: "crm_email",
      resourceId: null,
      siteId: null,
      permission: MAILBOX_CONNECT,
      metadata: {
        count: items.length,
        failed: items.filter((i) => i.status === "FAILED").length,
      },
    });
    return {
      items,
      ...(pagination ? { pagination } : {}),
      ...(failed !== null ? { failed } : {}),
    };
  }
}
