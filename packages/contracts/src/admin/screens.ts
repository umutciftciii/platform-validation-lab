/**
 * RBAC-1a (DP-433): which permission opens which admin screen. One list for the API (the session
 * tells the admin which screens the user may open), the admin menu (hides the others) and the
 * generated RBAC matrix (role × screen). Presentation only: every route still decides on its own
 * (deny by default); nothing here grants anything.
 *
 * A screen is open when the user holds at least one of `anyOf` — a SITE permission on at least
 * one site, a PLATFORM permission on the platform. Screens that are always open (overview,
 * account settings) and screens with their own switch (owner console, AI Center, legal texts,
 * e-mail and calendar integrations) are not listed: they keep their existing rules.
 */
import { z } from "zod";

export const ADMIN_SCREEN_IDS = [
  "content",
  "products",
  "translations",
  "seo",
  "companyReview",
  "leads",
  "members",
  "crm",
  "sites",
  "staff",
  "audit",
] as const;
export type AdminScreenId = (typeof ADMIN_SCREEN_IDS)[number];
export const AdminScreenIdSchema = z.enum(ADMIN_SCREEN_IDS);

export interface AdminScreenRule {
  /** Permission keys of the IAM catalogue (apps/api/src/iam/catalog.ts); a unit test checks them. */
  anyOf: readonly string[];
}

export const ADMIN_SCREENS: Readonly<Record<AdminScreenId, AdminScreenRule>> = {
  content: { anyOf: ["content:read"] },
  products: { anyOf: ["product:read"] },
  // ML-13 / ML-ADMIN-D: each part is read with its own permission (legal texts: legal_text:edit).
  translations: { anyOf: ["content:read", "product:read", "legal_text:edit"] },
  // DP-209: pages with content:read, products with product:read.
  seo: { anyOf: ["content:read", "product:read"] },
  // RBAC-1a (owner decision, PR #240): reviewers decide; product editors (product:edit) revise the
  // proposed text there (DP-191). product:read alone does not open it; the API keeps deciding who
  // may approve or request changes (product_proposal:review only).
  companyReview: { anyOf: ["product_proposal:review", "product:edit"] },
  leads: { anyOf: ["lead:read"] },
  // DP-039 (ADR-037): customer memberships of the public sites.
  members: { anyOf: ["membership:read"] },
  crm: { anyOf: ["crm:read"] },
  sites: { anyOf: ["site:read"] },
  staff: { anyOf: ["user:read", "role_assignment:read"] },
  audit: { anyOf: ["audit:read"] },
};
