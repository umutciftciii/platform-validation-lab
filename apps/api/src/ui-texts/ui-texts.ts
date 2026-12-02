/**
 * ML-ADMIN-B (DP-437, docs/i18n/ml-admin-b-design.md B1–B6, B9): the public sites' interface
 * texts (`SiteUiText`) — reading a language against its source, the state of each key, the
 * counts the Sites gate and the completeness view use, and the catalogue-sync seed.
 *
 * A key's state in a language that is not the source: `missing` (no row), `outdated` (the row was
 * made from another source text: `sourceHash` ≠ SHA-256 of today's source value) or `current`.
 * Values are compared and hashed exactly as stored (never trimmed: " in {category}").
 *
 * The key inventory is the source rows whose key the running code knows (`knownUiKeys`, the code
 * dictionaries of this build). A key the code no longer has is RETIRED, not deleted: its rows stay
 * (every language, edited values included) and come back unchanged when a build knows the key
 * again (a rollback, a key restored). Retired rows are never counted, served or offered.
 */
import {
  UI_TEXT_SEED,
  isFormKey,
  type UiSiteKey,
  type UiTextState,
  type UiTextTotals,
} from "@dream/contracts";

import type { Db } from "../iam/db.js";
import { textHash } from "../translation-packages/units.js";

/** What a reader of the texts needs (a transaction, a site-scoped client or the owner client). */
export interface UiDb {
  siteUiText: { findMany(args: unknown): Promise<unknown[]> };
}

export interface UiSourceRow {
  id: string;
  key: string;
  value: string;
  /** The source row's own state (its editor edits it with compare-and-set on `revision`). */
  origin: string;
  revision: number;
  updatedAt: Date;
}

export interface UiTargetRow {
  id: string;
  key: string;
  value: string;
  sourceHash: string | null;
  origin: string;
  revision: number;
  updatedAt: Date;
}

export interface UiPair {
  key: string;
  source: UiSourceRow;
  target: UiTargetRow | null;
  state: UiTextState;
}

const SELECT = {
  id: true,
  key: true,
  value: true,
  sourceHash: true,
  origin: true,
  revision: true,
  updatedAt: true,
} as const;

/**
 * The keys this build's code dictionaries have: of one site, or of every site when the caller
 * does not know the site's key (never wider than what some site of this build uses).
 */
export function knownUiKeys(siteKey?: UiSiteKey | null): ReadonlySet<string> {
  const sites = siteKey ? [UI_TEXT_SEED[siteKey]] : Object.values(UI_TEXT_SEED);
  const keys = new Set<string>();
  for (const seed of sites) {
    for (const k of Object.keys(seed.locales[seed.sourceLocale] ?? {})) keys.add(k);
  }
  return keys;
}

/** The site's source rows of the keys this build knows (its key inventory), by key. */
export async function uiSource(
  db: UiDb,
  siteId: string,
  sourceLocale: string,
  siteKey?: UiSiteKey | null,
): Promise<UiSourceRow[]> {
  const rows = (await db.siteUiText.findMany({
    where: { siteId, locale: sourceLocale },
    select: { id: true, key: true, value: true, origin: true, revision: true, updatedAt: true },
    orderBy: { key: "asc" },
  })) as UiSourceRow[];
  const known = knownUiKeys(siteKey);
  return rows.filter((r) => known.has(r.key));
}

export function uiState(
  source: UiSourceRow,
  target: UiTargetRow | null,
  isSource: boolean,
): UiTextState {
  if (isSource) return "current";
  if (!target) return "missing";
  return target.sourceHash === textHash(source.value) ? "current" : "outdated";
}

/** Every source key of the site paired with the language's row (`locale` may be the source). */
export async function uiPairs(
  db: UiDb,
  siteId: string,
  sourceLocale: string,
  locale: string,
  siteKey?: UiSiteKey | null,
): Promise<UiPair[]> {
  const isSource = locale === sourceLocale;
  const [source, targets] = await Promise.all([
    uiSource(db, siteId, sourceLocale, siteKey),
    isSource
      ? Promise.resolve([] as UiTargetRow[])
      : (db.siteUiText.findMany({ where: { siteId, locale }, select: SELECT }) as Promise<
          UiTargetRow[]
        >),
  ]);
  const byKey = new Map(targets.map((t) => [t.key, t]));
  return source.map((s) => {
    const target = isSource ? null : (byKey.get(s.key) ?? null);
    return { key: s.key, source: s, target, state: uiState(s, target, isSource) };
  });
}

export function uiTotals(siteKey: UiSiteKey, pairs: readonly UiPair[]): UiTextTotals {
  const count = (st: UiTextState) => pairs.filter((p) => p.state === st).length;
  const total = pairs.length;
  const current = count("current");
  return {
    total,
    missing: count("missing"),
    outdated: count("outdated"),
    current,
    formMissing: pairs.filter((p) => p.state === "missing" && isFormKey(siteKey, p.key)).length,
    percent: total === 0 ? 0 : Math.floor((current * 100) / total),
  };
}

/**
 * B6: the number of source keys without a row in each language (0 for the source). A site whose
 * source has no rows at all (not seeded) counts every other language as incomplete (fail closed).
 */
export async function uiMissingCounts(
  db: UiDb,
  siteId: string,
  sourceLocale: string,
  locales: readonly string[],
  siteKey?: UiSiteKey | null,
): Promise<Map<string, number>> {
  const rows = (await db.siteUiText.findMany({
    where: { siteId, locale: { in: [...new Set([sourceLocale, ...locales])] } },
    select: { locale: true, key: true },
  })) as { locale: string; key: string }[];
  const known = knownUiKeys(siteKey);
  const sourceKeys = new Set(
    rows.filter((r) => r.locale === sourceLocale && known.has(r.key)).map((r) => r.key),
  );
  const out = new Map<string, number>();
  for (const locale of locales) {
    if (locale === sourceLocale) {
      out.set(locale, 0);
      continue;
    }
    if (sourceKeys.size === 0) {
      out.set(locale, Number.MAX_SAFE_INTEGER);
      continue;
    }
    const have = new Set(rows.filter((r) => r.locale === locale).map((r) => r.key));
    let missing = 0;
    for (const k of sourceKeys) if (!have.has(k)) missing += 1;
    out.set(locale, missing);
  }
  return out;
}

// --- catalogue-sync seed (B2) ------------------------------------------------------------------

export interface UiSeedResult {
  uiTextsAdded: number;
  /** Rows of keys the code no longer has: kept (retired), never deleted. */
  uiTextsRetired: number;
}

/**
 * Inserts the code dictionaries' rows a site does not have yet (never changes an existing value),
 * for the languages the site has. Never deletes: rows of keys the code no longer has stay (retired,
 * see the top of this file) and are only counted here.
 * A translation seeded here was made from the code's source text, so its `sourceHash` is that
 * text's hash (an edited source then shows it as outdated, correctly).
 */
export async function seedUiTexts(db: Db): Promise<UiSeedResult> {
  let added = 0;
  let retired = 0;
  for (const [siteKey, seed] of Object.entries(UI_TEXT_SEED)) {
    const site = await db.site.findUnique({
      where: { key: siteKey as "BV" | "CORPORATE" },
      select: { id: true, defaultLocale: true },
    });
    if (!site) continue;
    if (site.defaultLocale !== seed.sourceLocale) {
      console.warn(
        `ui texts: ${siteKey} source is ${site.defaultLocale}, the seed's ${seed.sourceLocale}; not seeded`,
      );
      continue;
    }
    const sourceSeed = seed.locales[seed.sourceLocale] ?? {};
    const have = await db.siteLocale.findMany({
      where: { siteId: site.id },
      select: { locale: true },
    });
    for (const [locale, texts] of Object.entries(seed.locales)) {
      if (!have.some((l) => l.locale === locale)) continue;
      const isSource = locale === seed.sourceLocale;
      const made = await db.siteUiText.createMany({
        data: Object.entries(texts).map(([key, value]) => ({
          siteId: site.id,
          locale,
          key,
          value,
          origin: "seed",
          sourceHash: isSource ? null : textHash(sourceSeed[key] ?? ""),
        })),
        skipDuplicates: true,
      });
      added += made.count;
    }
    retired += await db.siteUiText.count({
      where: { siteId: site.id, key: { notIn: Object.keys(sourceSeed) } },
    });
  }
  return { uiTextsAdded: added, uiTextsRetired: retired };
}
