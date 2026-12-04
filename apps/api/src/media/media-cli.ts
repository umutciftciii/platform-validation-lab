/**
 * Operator CLI for the media storage (PM-3). Runs from the compiled API inside the API container
 * (it needs the API's storage configuration and volume):
 *
 *   media-cli.js cleanup --confirm-database <name> [--scope products|cms] [--grace-hours <n>]
 *                        [--apply --expect-orphans <n>]
 *       Finds stored objects that no row refers to (orphans) and stray temporary files older than
 *       the grace period (default 24 h). Without --apply it only reports (dry run). Names that
 *       are neither keys nor stray files are reported, never deleted.
 *        - scope products (default, PM-3): `products/`, referenced by ProductImage rows;
 *        - scope cms (DP-453): `cms/`, a directory owned by any CmsMedia row (every version, used
 *          by a draft, a live or an older revision, or unused) is never touched.
 *       --apply needs --expect-orphans with the orphan count of the dry run just before (the
 *       operator has looked at that list); a different count refuses. Each object is checked
 *       against the database once more right before it is removed.
 *
 * Connects with DATABASE_URL (dp_app; it only reads ProductImage / CmsMedia) and refuses to run
 * unless --confirm-database names the database the URL points to. Prints counts and keys (random
 * names), never file contents or credentials.
 */
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client.js";
import { databaseIdentity } from "../iam/bootstrap.js";
import {
  applyCleanup,
  CMS_SCOPE,
  DEFAULT_GRACE_HOURS,
  PRODUCT_SCOPE,
  planCleanup,
  referencedCmsDirs,
  referencedKeys,
} from "./cleanup.js";
import { createMediaStorage } from "./config.js";
import { FilesystemStorage } from "./filesystem.js";

const USAGE =
  "usage: media-cli.js cleanup --confirm-database <db> [--scope products|cms] [--grace-hours <n>] [--apply --expect-orphans <n>]";

function arg(argv: string[], flag: string): string | undefined {
  const i = argv.indexOf(flag);
  return i > -1 ? argv[i + 1] : undefined;
}

async function main(argv: string[]): Promise<void> {
  if (argv[0] !== "cleanup") throw new Error(USAGE);
  const url = process.env["DATABASE_URL"] ?? "";
  let name = "";
  try {
    name = decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
  } catch {
    throw new Error("DATABASE_URL is not set or not a valid URL");
  }
  if (arg(argv, "--confirm-database") !== name) {
    throw new Error(
      `refusing: pass --confirm-database ${name || "<name>"} to act on this database`,
    );
  }
  const graceRaw = arg(argv, "--grace-hours");
  const grace = graceRaw === undefined ? DEFAULT_GRACE_HOURS : Number(graceRaw);
  if (!Number.isFinite(grace) || grace < 1 || grace > 24 * 365) {
    throw new Error("--grace-hours must be a number from 1 to 8760");
  }
  const apply = argv.includes("--apply");
  const scopeName = arg(argv, "--scope") ?? "products";
  if (scopeName !== "products" && scopeName !== "cms") {
    throw new Error("--scope must be products or cms");
  }
  const scope = scopeName === "cms" ? CMS_SCOPE : PRODUCT_SCOPE;
  const expectRaw = arg(argv, "--expect-orphans");
  const expected = expectRaw === undefined ? null : Number(expectRaw);
  if (expected !== null && (!Number.isInteger(expected) || expected < 0)) {
    throw new Error("--expect-orphans must be a whole number");
  }
  if (apply && scopeName === "cms" && expected === null) {
    throw new Error("refusing: --apply on scope cms needs --expect-orphans <count of the dry run>");
  }
  const storage = createMediaStorage(process.env);
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  try {
    const who = await databaseIdentity(prisma);
    if (who.currentUser !== "dp_app") {
      throw new Error(`refusing: cleanup must run as dp_app, got ${who.currentUser}`);
    }
    // Read the rows first, then list: an image committed after this read has young files, and
    // the grace period keeps them.
    const referenced =
      scopeName === "cms"
        ? referencedCmsDirs(
            await prisma.cmsMedia.findMany({
              select: { storageKey: true, displayKey: true, thumbKey: true },
            }),
          )
        : referencedKeys(
            await prisma.productImage.findMany({ select: { storageKey: true, variants: true } }),
          );
    const plan = await planCleanup(storage, referenced, new Date(), grace, scope);
    const report: Record<string, unknown> = {
      mode: apply ? "apply" : "dry-run",
      scope: scopeName,
      storage: storage.kind,
      graceHours: grace,
      scanned: plan.scanned,
      referenced: plan.referenced,
      orphans: plan.orphans.length,
      orphanBytes: plan.orphanBytes,
      young: plan.young,
      unknown: plan.unknown.length,
      orphanKeys: plan.orphans.slice(0, 200).map((o) => `${o.kind}:${o.key}`),
    };
    if (apply && expected !== null && expected !== plan.orphans.length) {
      throw new Error(
        `refusing: ${plan.orphans.length} orphans found, --expect-orphans says ${expected}; run the dry run again`,
      );
    }
    if (apply) {
      // DP-453: the last word is the database's, per object, right before it is removed.
      const stillOrphan =
        scopeName === "cms"
          ? async (key: string) => {
              const dir = CMS_SCOPE.owner(key);
              const owners = await prisma.cmsMedia.count({
                where: {
                  OR: [
                    { storageKey: { startsWith: dir } },
                    { displayKey: { startsWith: dir } },
                    { thumbKey: { startsWith: dir } },
                  ],
                },
              });
              return owners === 0;
            }
          : undefined;
      Object.assign(report, await applyCleanup(storage, plan, stillOrphan));
      if (storage instanceof FilesystemStorage) {
        report["emptyDirsRemoved"] = await storage.pruneEmptyDirs(scope.prefix);
      }
    }
    console.log(JSON.stringify(report));
  } finally {
    await prisma.$disconnect();
  }
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error ? `${error.name}: ${error.message}` : String(error));
  process.exit(1);
});
