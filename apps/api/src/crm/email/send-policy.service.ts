/**
 * DP-391 (ADR-032 D24): the platform's send policy — who CRM e-mail may be sent to.
 *
 * - TEST (the default, also while nothing is stored): only allowed recipients — the entries the
 *   system owner saved (System administration → E-mail sending) plus the deployment's
 *   DP_EMAIL_SEND_ALLOWLIST (existing `.env` set-ups keep their list). An address is allowed by
 *   itself or by its `@domain`. An empty list in TEST sends to nobody (never "no list = anyone").
 * - LIVE: any valid address. Every other check of a send stays where it is (own connected mailbox
 *   with sending granted, crm:manage on its site, one send per compose form, provider limits).
 * - `check` is called by every send and retry before anything is recorded — one rule for Gmail,
 *   Microsoft 365 and IMAP / SMTP. The policy is read from the database on every call (two small
 *   SECURITY DEFINER reads in the caller's own session transaction — no unscoped client,
 *   ADR-011): a change applies to the next send of every API instance.
 * - The owner's routes: 404 for anyone but the designated system owner (OwnerService, audited);
 *   changes need `email_integration:manage` with a fresh step-up and a reason and are written to
 *   the protected audit stream (`owner.email_send_mode_changed`, `owner.email_send_allow_added`,
 *   `owner.email_send_allow_removed`): mode, versions, whether an entry is a domain — never an
 *   address.
 */
import { Inject, Injectable } from "@nestjs/common";
import {
  EMAIL_INTEGRATION_MANAGE,
  EmailSendAllowAddInputSchema,
  EmailSendAllowRemoveInputSchema,
  EmailSendModeInputSchema,
  type EmailSendMode,
  type EmailSendPolicyResponse,
} from "@dream/contracts";
import { ApiError, parseBody } from "../../iam/http/api-error.js";
import type { RequestContext } from "../../iam/http/request-context.js";
import type { Db } from "../../iam/db.js";
import { OwnerService, type OwnerContext } from "../../iam/owner/owner.service.js";
import { writeAudit } from "../../iam/staff/audit-writer.js";
import type { EmailConfig } from "./config.js";
import {
  sqlSendAllowAdd,
  sqlSendAllowEntries,
  sqlSendAllowRemove,
  sqlSendModeSet,
  sqlSendPolicy,
  type StoredAllowEntry,
  type StoredSendPolicy,
} from "./email-sql.js";
import { EMAIL_CONFIG } from "./providers/registry.js";

const AREA = "email_send_policy";

const conflict = (rule: string, path: string) => new ApiError("CONFLICT_STATE", [{ path, rule }]);

/** Whether `address` is allowed by `entries` (the address itself or its `@domain`). */
export function allowedBy(entries: readonly string[], address: string): boolean {
  const a = address.trim().toLowerCase();
  const at = a.lastIndexOf("@");
  if (at <= 0) return false;
  return entries.includes(a) || entries.includes(a.slice(at));
}

/**
 * The recipients the policy refuses, in their order: none in LIVE; in TEST every address that
 * neither the platform's nor the environment's list allows.
 */
export function refusedRecipients(
  mode: EmailSendMode,
  entries: readonly string[],
  addresses: readonly string[],
): string[] {
  if (mode === "LIVE") return [];
  return addresses.filter((a) => !allowedBy(entries, a));
}

/** Runs the reads in the caller's session transaction (StaffAccess.staffData, inOwnerContext). */
export type PolicyReader = <T>(fn: (tx: Db) => Promise<T>) => Promise<T>;

export interface SendPolicy {
  mode: EmailSendMode;
  stored: StoredSendPolicy;
  /** The platform's entries (saved by the owner). */
  saved: StoredAllowEntry[];
  /** DP_EMAIL_SEND_ALLOWLIST (lower case), [] when unset. */
  environment: string[];
}

@Injectable()
export class EmailSendPolicyService {
  constructor(
    @Inject(EMAIL_CONFIG) private readonly config: EmailConfig,
    @Inject(OwnerService) private readonly owner: OwnerService,
  ) {}

  /** The policy in force, read in the caller's transaction. */
  async policy(read: PolicyReader): Promise<SendPolicy> {
    const [stored, saved] = await read(
      async (tx) => [await sqlSendPolicy(tx), await sqlSendAllowEntries(tx)] as const,
    );
    return {
      mode: stored.mode,
      stored,
      saved,
      environment: [...(this.config.sendAllowlist ?? [])],
    };
  }

  /** The mode and the recipients it refuses (the send path, every provider). */
  async check(
    read: PolicyReader,
    addresses: readonly string[],
  ): Promise<{ mode: EmailSendMode; refused: string[] }> {
    const p = await this.policy(read);
    const entries = [...p.saved.map((e) => e.entry), ...p.environment];
    return { mode: p.mode, refused: refusedRecipients(p.mode, entries, addresses) };
  }

  // --- the system owner's page ----------------------------------------------------------------

  private async view(policy: SendPolicy): Promise<EmailSendPolicyResponse> {
    const ids = [
      ...new Set(
        [policy.stored.updatedById, ...policy.saved.map((e) => e.createdById)].filter(
          (x): x is string => typeof x === "string",
        ),
      ),
    ];
    const names = await this.owner.staffNames(ids);
    const savedSet = new Set(policy.saved.map((e) => e.entry));
    return {
      mode: policy.mode,
      version: policy.stored.version,
      updatedAt: policy.stored.updatedAt?.toISOString() ?? null,
      updatedBy: policy.stored.updatedById ? (names.get(policy.stored.updatedById) ?? null) : null,
      entries: [
        ...policy.saved.map((e) => ({
          entry: e.entry,
          source: "database" as const,
          createdAt: e.createdAt.toISOString(),
          createdBy: names.get(e.createdById) ?? null,
        })),
        ...policy.environment
          .filter((e) => !savedSet.has(e))
          .map((e) => ({
            entry: e,
            source: "environment" as const,
            createdAt: null,
            createdBy: null,
          })),
      ],
      transport: this.config.transport,
    };
  }

  private async audit(
    tx: Db,
    ctx: RequestContext,
    owner: OwnerContext,
    action: string,
    outcome: "SUCCESS" | "FAILURE",
    reason: string | null,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    await writeAudit(tx, {
      actorType: "USER",
      actorUserId: owner.session.userId,
      action,
      resourceType: "email_send_policy",
      resourceId: "platform",
      scopeType: "PLATFORM",
      outcome,
      reason,
      metadata: { permission: EMAIL_INTEGRATION_MANAGE, ...metadata },
      requestId: ctx.requestId,
    });
  }

  private ownerReader(owner: OwnerContext): PolicyReader {
    return (fn) => this.owner.inOwnerContext(owner, fn);
  }

  async overview(ctx: RequestContext): Promise<EmailSendPolicyResponse> {
    const owner = await this.owner.ownerContext(ctx, AREA);
    return this.view(await this.policy(this.ownerReader(owner)));
  }

  async setMode(ctx: RequestContext, body: unknown): Promise<EmailSendPolicyResponse> {
    const owner = await this.owner.ownerContext(ctx, AREA);
    await this.owner.requireOwnerPermission(ctx, owner, EMAIL_INTEGRATION_MANAGE);
    const input = parseBody(EmailSendModeInputSchema, body);
    const before = await this.policy(this.ownerReader(owner));
    const result = await this.owner.inOwnerContext(owner, async (tx) => {
      const r = await sqlSendModeSet(tx, input.mode, input.version);
      await this.audit(
        tx,
        ctx,
        owner,
        "owner.email_send_mode_changed",
        r.outcome === "saved" || r.outcome === "unchanged" ? "SUCCESS" : "FAILURE",
        r.outcome === "saved" || r.outcome === "unchanged" ? null : r.outcome,
        {
          from: before.mode,
          to: input.mode,
          changed: r.outcome === "saved",
          previousVersion: input.version,
          version: r.version,
          platformEntries: before.saved.length,
          environmentEntries: before.environment.length,
          reasonGiven: input.reason,
        },
      );
      return r;
    });
    if (result.outcome === "stale") throw conflict("stale_version", "version");
    if (result.outcome === "refused") throw new ApiError("NOT_FOUND");
    return this.view(await this.policy(this.ownerReader(owner)));
  }

  async addEntry(ctx: RequestContext, body: unknown): Promise<EmailSendPolicyResponse> {
    const owner = await this.owner.ownerContext(ctx, AREA);
    await this.owner.requireOwnerPermission(ctx, owner, EMAIL_INTEGRATION_MANAGE);
    const input = parseBody(EmailSendAllowAddInputSchema, body);
    const outcome = await this.owner.inOwnerContext(owner, async (tx) => {
      const o = await sqlSendAllowAdd(tx, input.entry);
      await this.audit(
        tx,
        ctx,
        owner,
        "owner.email_send_allow_added",
        o === "added" ? "SUCCESS" : "FAILURE",
        o === "added" ? null : o,
        { domain: input.entry.startsWith("@"), reasonGiven: input.reason },
      );
      return o;
    });
    if (outcome === "exists") throw conflict("entry_exists", "entry");
    if (outcome === "full") throw conflict("list_full", "entry");
    if (outcome === "invalid")
      throw new ApiError("VALIDATION_FAILED", [{ path: "entry", rule: "invalid" }]);
    if (outcome !== "added") throw new ApiError("NOT_FOUND");
    return this.view(await this.policy(this.ownerReader(owner)));
  }

  async removeEntry(ctx: RequestContext, body: unknown): Promise<EmailSendPolicyResponse> {
    const owner = await this.owner.ownerContext(ctx, AREA);
    await this.owner.requireOwnerPermission(ctx, owner, EMAIL_INTEGRATION_MANAGE);
    const input = parseBody(EmailSendAllowRemoveInputSchema, body);
    const outcome = await this.owner.inOwnerContext(owner, async (tx) => {
      const o = await sqlSendAllowRemove(tx, input.entry);
      await this.audit(
        tx,
        ctx,
        owner,
        "owner.email_send_allow_removed",
        o === "removed" ? "SUCCESS" : "FAILURE",
        o === "removed" ? null : o,
        { domain: input.entry.startsWith("@"), reasonGiven: input.reason },
      );
      return o;
    });
    if (outcome === "none") throw conflict("entry_not_saved", "entry");
    if (outcome !== "removed") throw new ApiError("NOT_FOUND");
    return this.view(await this.policy(this.ownerReader(owner)));
  }
}
