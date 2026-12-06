import type { ReactNode } from "react";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { ProposalContextResponseSchema } from "@dream/contracts";
import { AppShell } from "../../components/shell/app-shell";
import { COMPANY_REVIEW_PATH, reviewOnlyAllows } from "../../lib/proposals-view";
import { serverRead } from "../../lib/server-api";
import { requireStaffSession } from "../../lib/server-session";
import { getTranslator } from "../../lib/i18n/server";
import { PATHNAME_HEADER } from "../../lib/route-guard";
import { consoleNotFound } from "../../lib/console-not-found";

// Every console route depends on the request's session cookie.
export const dynamic = "force-dynamic";

const ENVIRONMENTS = ["local", "staging", "production"] as const;
type Environment = (typeof ENVIRONMENTS)[number];
const isEnvironment = (value: string): value is Environment =>
  (ENVIRONMENTS as readonly string[]).includes(value);

export default async function ConsoleLayout({ children }: { children: ReactNode }) {
  const session = await requireStaffSession();
  const t = await getTranslator();
  const deployEnv = process.env["DP_DEPLOY_ENV"]?.trim() || "local";
  const user = {
    name: session.user.displayName ?? session.user.email.split("@")[0] ?? session.user.email,
    email: session.user.email,
  };
  // DP-172: a company reviewer (review-only permissions) sees and opens only the company review.
  // Presentation only: the API refuses every other module for that role anyway.
  const scope = await serverRead(
    "/api/v1/admin/catalog/proposals/context",
    ProposalContextResponseSchema,
  );
  const reviewOnly = scope.ok && scope.data.reviewOnly;
  const pathname = (await headers()).get(PATHNAME_HEADER) ?? "";
  if (reviewOnly && !reviewOnlyAllows(pathname)) redirect(COMPANY_REVIEW_PATH);
  // DP-296: decided before the page streams, so these addresses answer a real 404.
  if (
    pathname &&
    consoleNotFound(pathname, {
      isSystemOwner: session.isSystemOwner === true,
      features: session.features,
    })
  ) {
    notFound();
  }
  return (
    <AppShell
      user={user}
      environmentLabel={isEnvironment(deployEnv) ? t(`shell.environments.${deployEnv}`) : deployEnv}
      isOwner={session.isSystemOwner === true}
      reviewOnly={reviewOnly}
      features={{
        aiCenter: session.features?.aiCenter === true,
        // DP-298 (ADR-031): from the session (legal_text:edit or :publish); presentation only.
        legalTexts: session.features?.legalTexts === true,
        // RBAC-1a (DP-433): screens the user may open; presentation only.
        screens: session.features?.screens,
      }}
    >
      {children}
    </AppShell>
  );
}
