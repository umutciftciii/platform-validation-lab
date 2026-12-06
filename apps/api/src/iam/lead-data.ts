/**
 * The only way into the lead tables for the API (DP-103; ADR-012B, lead data).
 *
 * "Lead", "LeadDocumentRequest", "DocumentDownloadGrant", "LeadDocumentDownload" and (DP-151)
 * "LeadContactMessage" have row-level security for dp_app (migration 20261123090000_dp_103_lead_row_level_security): without a
 * context of the current transaction they show no row. `inLeadContext` opens ONE interactive
 * transaction, sets the context with `set_config(..., true)` (transaction-local: it ends with the
 * transaction, so nothing leaks to the next user of the pooled connection) and hands the callback
 * the usual site-scoped client of that transaction. The site scope stays the first line; RLS is
 * the second one, decided by the database:
 *
 *  - staff: the raw admin session token. The database hashes it, checks the session and finds
 *    the sites where the user holds `lead:read` (or is the system owner). A site id from the
 *    request never widens what the database opens.
 *  - public: the site of the proxy key plus the visitor's own key, the form's e-mail and/or the
 *    download token. Only rows of that e-mail or that token become visible.
 *
 * Any lead-table query outside `inLeadContext` sees nothing (fail closed) instead of failing
 * loudly; the integration tests cover every caller.
 */
import type { PrismaClient } from "../generated/prisma/client.js";
import {
  siteScopedExtension,
  withoutRaw,
  type SiteScope,
  type SiteScopedClient,
} from "./site-scope.js";

export type LeadDataContext =
  | { kind: "staff"; sessionToken: string }
  | {
      kind: "public";
      siteId: string;
      /** Normalised e-mail of the submitted form: opens that lead and its requests. */
      leadEmail?: string | null;
      /** Raw download token: opens its grant, request and downloads. */
      grantToken?: string | null;
      /**
       * DP-466 (ADR-039): the raw member session token of a signed-in member's download. Sets the
       * member context in the same transaction: the database then checks that a MEMBER request
       * names that session's ACTIVE membership, and the CRM link of DP-467 may run.
       */
      memberSessionToken?: string | null;
    };

/** DP-467: what `crm_member_lead_autolink` did (migration 20270119090000). */
export type MemberLeadAutolinkOutcome =
  "refused" | "already_linked" | "linked" | "ambiguous" | "created";

/** Database calls of a lead transaction that are not table queries. */
export interface LeadContextTools {
  /**
   * DP-467 (ADR-039 D4): links the lead of the member of this transaction to its CRM person (the
   * database decides; nothing is linked outside a member context: "refused").
   */
  memberLeadAutolink(leadId: string): Promise<MemberLeadAutolinkOutcome>;
}

export interface LeadTransactionOptions {
  /** Interactive transaction timeout in ms (Prisma default 5000). */
  timeout?: number;
}

export async function inLeadContext<T>(
  prisma: PrismaClient,
  scope: SiteScope,
  context: LeadDataContext,
  fn: (db: SiteScopedClient, tools: LeadContextTools) => Promise<T>,
  options: LeadTransactionOptions = {},
): Promise<T> {
  const client = siteScopedExtension(prisma, scope);
  return client.$transaction(
    async (tx) => {
      if (context.kind === "staff") {
        await tx.$executeRaw`SELECT leads_rls_set_staff_context(${context.sessionToken})`;
      } else {
        await tx.$executeRaw`SELECT leads_rls_set_public_context(${context.siteId}::uuid,
          ${context.leadEmail ?? ""}, ${context.grantToken ?? ""})`;
        // DP-466: the member part after the lead part (each setter keeps the other's settings).
        if (context.memberSessionToken) {
          await tx.$executeRaw`SELECT members_rls_set_member_context(${context.memberSessionToken})`;
        }
      }
      const siteId = context.kind === "public" ? context.siteId : null;
      const tools: LeadContextTools = {
        memberLeadAutolink: async (leadId) => {
          if (!siteId || context.kind !== "public" || !context.memberSessionToken) return "refused";
          const rows = await tx.$queryRaw<{ outcome: string }[]>`
            SELECT crm_member_lead_autolink(${leadId}::uuid, ${siteId}::uuid) AS outcome`;
          return (rows[0]?.outcome ?? "refused") as MemberLeadAutolinkOutcome;
        },
      };
      return fn(withoutRaw(tx) as unknown as SiteScopedClient, tools);
    },
    options.timeout ? { timeout: options.timeout } : undefined,
  );
}
