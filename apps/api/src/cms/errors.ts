/**
 * Database refusals of the CMS mapped to the API error model (contracts errors.ts): a taken path
 * is 409 CONFLICT_STATE on `slug`; the path CHECKs (which the contracts already enforce) become
 * 400 VALIDATION_FAILED. Values are never echoed.
 */
import { ApiError } from "../iam/http/api-error.js";
import { redirectDbError } from "../seo/redirects.js";

function errorText(error: unknown): string {
  const parts: string[] = [];
  const seen = new Set<unknown>();
  let e: unknown = error;
  while (e && typeof e === "object" && !seen.has(e)) {
    seen.add(e);
    const msg = (e as { message?: unknown }).message;
    if (typeof msg === "string") parts.push(msg);
    const meta = (e as { meta?: unknown }).meta;
    if (meta) parts.push(JSON.stringify(meta));
    e = (e as { cause?: unknown }).cause;
  }
  return parts.join("\n");
}

export function staleVersion(): ApiError {
  return new ApiError("CONFLICT_STATE", [{ path: "version", rule: "stale" }]);
}

/** Rethrows a known database refusal as an ApiError; anything else unchanged. */
export function mapCmsDbError(error: unknown): never {
  if (error instanceof ApiError) throw error;
  const text = errorText(error);
  // DP-210: the redirect table's guards (chain, first use of a site's lock).
  const redirect = redirectDbError(text);
  if (redirect) throw redirect;
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "P2002" || /unique constraint/i.test(text)) {
    // ML-2: the registry key is per site and language; a group holds one page per language.
    const registry = text.includes("CmsPage_registry_siteId_locale_templateKey_key");
    if (registry) throw new ApiError("CONFLICT_STATE", [{ path: "key", rule: "already_imported" }]);
    if (/CmsPage_translationGroupId_locale_key|translationGroupId.*locale/.test(text)) {
      throw new ApiError("CONFLICT_STATE", [{ path: "locale", rule: "exists" }]);
    }
    if (/CmsPageRevision_pageId_revisionNumber_key/.test(text)) {
      // Two publications of the same page at once: the second reloads.
      throw new ApiError("CONFLICT_STATE", [{ path: "version", rule: "stale" }]);
    }
    throw new ApiError("CONFLICT_STATE", [{ path: "slug", rule: "unique" }]);
  }
  // ML-2: the database rules of translation groups (normally prevented by the service).
  if (/CmsPage_translation_(group|source)/.test(text)) {
    throw new ApiError("CONFLICT_STATE", [{ path: "translationGroupId", rule: "inconsistent" }]);
  }
  // DP-016 (ADR-036): content names a library address that is not an item of the page's site
  // with that kind and size (database trigger; the contracts check the address form already).
  if (/CmsMedia_reference/.test(text)) {
    throw new ApiError("VALIDATION_FAILED", [{ path: "content", rule: "asset" }]);
  }
  if (/CmsPage_(path_format|template_path)/.test(text)) {
    throw new ApiError("VALIDATION_FAILED", [{ path: "slug", rule: "reserved" }]);
  }
  throw error;
}
