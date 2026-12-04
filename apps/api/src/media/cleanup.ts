/**
 * Orphan clean-up of the media storage (PM-3). An object is an orphan when no ProductImage row
 * refers to it (as its original or a derived variant). Orphans appear when deleting a file after
 * its row failed, or when the process stopped between writing the files of an upload and
 * committing its row (the upload itself removes its files on every handled failure).
 *
 * Safety rules:
 *  - only valid keys (KEY_PATTERN) and the adapter's own temporary names (STRAY_PATTERN) are
 *    ever deleted; any other name is reported and left alone;
 *  - objects younger than the grace period (default 24 h) are skipped: an upload in progress has
 *    written its files but not yet committed its row;
 *  - the default is a dry run; deleting needs `apply`.
 *
 * The referenced keys come from the database (media-cli.ts); this module only compares.
 *
 * DP-453: the same clean-up for the CMS media library (`cms/`, scope "cms"). There an object is an
 * orphan when no CmsMedia row — of any version, used or not, by a draft, a live or an older
 * revision — owns its directory (`cms/<random>/`): a row protects every file of its directory, so
 * an item's files are only ever removed by deleting the item. Items that older revisions use are
 * rows like any other and are never touched (no retention rule deletes them). Deleting further
 * needs `--expect-orphans <n>` equal to the dry run's count, and each object is checked against
 * the database once more right before it is removed (`stillOrphan`).
 */
import {
  CMS_KEY_PATTERN,
  KEY_PATTERN,
  STRAY_PATTERN,
  type ListPrefix,
  type MediaStorage,
  type StoredObject,
} from "./storage.js";

export const DEFAULT_GRACE_HOURS = 24;

/** What one clean-up run looks at: a prefix, its keys, and whether a key is referenced. */
export interface CleanupScope {
  prefix: ListPrefix;
  keyPattern: RegExp;
  /** The key's owner as the referenced set names it (the key itself, or its directory). */
  owner: (key: string) => string;
}

export const PRODUCT_SCOPE: CleanupScope = {
  prefix: "products/",
  keyPattern: KEY_PATTERN,
  owner: (key) => key,
};

/** DP-453: a CMS item owns its whole directory `cms/<random>/`. */
export const CMS_SCOPE: CleanupScope = {
  prefix: "cms/",
  keyPattern: CMS_KEY_PATTERN,
  owner: (key) => key.slice(0, key.lastIndexOf("/") + 1),
};

export interface CleanupPlan {
  scanned: number;
  referenced: number;
  /** Unreferenced keys and stray temporary files older than the grace period. */
  orphans: (StoredObject & { kind: "orphan" | "stray" })[];
  /** Unreferenced, but younger than the grace period. */
  young: number;
  /** Names that are neither keys nor stray files: never deleted. */
  unknown: string[];
  orphanBytes: number;
}

export async function planCleanup(
  storage: MediaStorage,
  referenced: ReadonlySet<string>,
  now: Date,
  graceHours = DEFAULT_GRACE_HOURS,
  scope: CleanupScope = PRODUCT_SCOPE,
): Promise<CleanupPlan> {
  const cutoff = now.getTime() - graceHours * 3_600_000;
  const plan: CleanupPlan = {
    scanned: 0,
    referenced: 0,
    orphans: [],
    young: 0,
    unknown: [],
    orphanBytes: 0,
  };
  for await (const obj of storage.list(scope.prefix)) {
    plan.scanned++;
    const inScope = obj.key.startsWith(scope.prefix);
    const isKey = inScope && scope.keyPattern.test(obj.key);
    const isStray = inScope && !isKey && STRAY_PATTERN.test(obj.key);
    if (!isKey && !isStray) {
      plan.unknown.push(obj.key);
      continue;
    }
    // Temporary files are never referenced (written next to a key, then renamed).
    if (isKey && referenced.has(scope.owner(obj.key))) {
      plan.referenced++;
      continue;
    }
    if (obj.lastModified.getTime() > cutoff) {
      plan.young++;
      continue;
    }
    plan.orphans.push({ ...obj, kind: isKey ? "orphan" : "stray" });
    plan.orphanBytes += obj.size;
  }
  return plan;
}

export interface CleanupResult {
  deleted: number;
  failed: number;
}

export async function applyCleanup(
  storage: MediaStorage,
  plan: CleanupPlan,
  /** DP-453: a last check per object right before it is removed (false: skipped, kept). */
  stillOrphan: (key: string) => Promise<boolean> = () => Promise.resolve(true),
): Promise<CleanupResult & { skipped: number }> {
  const result = { deleted: 0, failed: 0, skipped: 0 };
  for (const o of plan.orphans) {
    try {
      if (!(await stillOrphan(o.key))) {
        result.skipped++;
        continue;
      }
      if (o.kind === "orphan") await storage.delete(o.key);
      else await storage.deleteStray(o.key);
      result.deleted++;
    } catch {
      result.failed++;
    }
  }
  return result;
}

/** Every key a ProductImage row refers to: its original and its derived variants. */
export function referencedKeys(
  rows: readonly { storageKey: string; variants: unknown }[],
): Set<string> {
  const keys = new Set<string>();
  for (const r of rows) {
    keys.add(r.storageKey);
    const v = r.variants;
    if (v && typeof v === "object") {
      for (const entry of Object.values(v as Record<string, unknown>)) {
        const key = (entry as { key?: unknown } | null)?.key;
        if (typeof key === "string") keys.add(key);
      }
    }
  }
  return keys;
}

/** DP-453: the directories (`cms/<random>/`) that CmsMedia rows own: every key of every row. */
export function referencedCmsDirs(
  rows: readonly { storageKey: string; displayKey: string; thumbKey: string }[],
): Set<string> {
  const dirs = new Set<string>();
  for (const r of rows) {
    for (const key of [r.storageKey, r.displayKey, r.thumbKey]) dirs.add(CMS_SCOPE.owner(key));
  }
  return dirs;
}
