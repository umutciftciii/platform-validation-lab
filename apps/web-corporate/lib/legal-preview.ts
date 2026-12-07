/**
 * DP-496: the staging preview of the legal texts under review (contracts `legal-staging-preview`),
 * read from the API with this site's key (as web-bv). Shown only where `legalStagingPreviewEnabled`
 * allows it (switched on, never production); otherwise every preview address is a 404.
 */
import {
  LEGAL_STAGING_PREVIEW_API,
  LEGAL_STAGING_PREVIEW_LOCALES,
  LegalStagingPreviewResponseSchema,
  legalStagingPreviewEnabled,
  type LegalStagingPreviewResponse,
} from "@dream/contracts";

import { apiGet } from "@/lib/api";

export function legalPreviewEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return legalStagingPreviewEnabled({
    deployEnv: env["DP_DEPLOY_ENV"],
    switch: env["DP_LEGAL_STAGING_PREVIEW"],
  });
}

/** The languages of this site's preview. */
export const LEGAL_PREVIEW_LOCALES: readonly string[] = LEGAL_STAGING_PREVIEW_LOCALES.CORPORATE;

export async function legalPreview(): Promise<LegalStagingPreviewResponse | null> {
  if (!legalPreviewEnabled()) return null;
  const res = await apiGet(LEGAL_STAGING_PREVIEW_API);
  if (!res?.ok) {
    if (res) console.error(`legal preview: the API answered ${res.status}`);
    return null;
  }
  const parsed = LegalStagingPreviewResponseSchema.safeParse(await res.json().catch(() => null));
  if (!parsed.success || parsed.data.site !== "CORPORATE") {
    console.error("legal preview: the response does not match the contract");
    return null;
  }
  return parsed.data;
}
