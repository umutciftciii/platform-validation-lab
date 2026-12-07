/**
 * DP-496: the staging preview of the legal texts under review (contracts `legal-staging-preview`),
 * read from the API with this site's key. Shown only where `legalStagingPreviewEnabled` allows it
 * (switched on, never production); otherwise every preview address is a 404. Never cached; a
 * failed read shows nothing (fail closed).
 */
import {
  LEGAL_STAGING_PREVIEW_API,
  LEGAL_STAGING_PREVIEW_LOCALES,
  LegalStagingPreviewResponseSchema,
  legalStagingPreviewEnabled,
  type LegalStagingPreviewResponse,
} from "@dream/contracts";

import { catalogConfig } from "@/lib/catalog-api";

const TIMEOUT_MS = 5_000;

export function legalPreviewEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return legalStagingPreviewEnabled({
    deployEnv: env["DP_DEPLOY_ENV"],
    switch: env["DP_LEGAL_STAGING_PREVIEW"],
  });
}

/** The languages of this site's preview. */
export const LEGAL_PREVIEW_LOCALES: readonly string[] = LEGAL_STAGING_PREVIEW_LOCALES.BV;

export async function legalPreview(): Promise<LegalStagingPreviewResponse | null> {
  if (!legalPreviewEnabled()) return null;
  const config = catalogConfig();
  if (!config) return null;
  try {
    const res = await fetch(`${config.apiUrl}${LEGAL_STAGING_PREVIEW_API}`, {
      headers: { "X-DP-Proxy-Key": config.proxyKey, Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      console.error(`legal preview: the API answered ${res.status}`);
      return null;
    }
    const parsed = LegalStagingPreviewResponseSchema.safeParse(await res.json().catch(() => null));
    if (!parsed.success || parsed.data.site !== "BV") {
      console.error("legal preview: the response does not match the contract");
      return null;
    }
    return parsed.data;
  } catch {
    console.error("legal preview: request failed (network)");
    return null;
  }
}
