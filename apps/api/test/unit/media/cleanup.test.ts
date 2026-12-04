// PM-3: orphan clean-up of the media storage — only unreferenced keys and stray temporary files
// older than the grace period are deleted; anything else is reported and kept.
import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  applyCleanup,
  CMS_SCOPE,
  planCleanup,
  referencedCmsDirs,
  referencedKeys,
} from "../../../src/media/cleanup.js";
import { FilesystemStorage } from "../../../src/media/filesystem.js";
import { parseListObjects } from "../../../src/media/s3.js";
import { newCmsMediaKeys, newImageKeys } from "../../../src/media/storage.js";

const root = mkdtempSync(path.join(tmpdir(), "dp-media-cleanup-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const DAY = 24 * 3_600_000;

function put(rel: string, ageMs: number) {
  const p = path.join(root, rel);
  mkdirSync(path.dirname(p), { recursive: true });
  writeFileSync(p, "x");
  const t = new Date(Date.now() - ageMs);
  utimesSync(p, t, t);
}

describe("media orphan clean-up", () => {
  it("deletes old orphans and strays, keeps referenced, young and unknown files", async () => {
    const live = newImageKeys();
    const orphan = newImageKeys();
    const young = newImageKeys();
    for (const k of Object.values(live)) put(k, 3 * DAY);
    for (const k of Object.values(orphan)) put(k, 3 * DAY);
    put(young.original, 60_000);
    put(`${orphan.original.replace("original", "display.webp")}.0123456789ab.tmp`, 3 * DAY);
    put("products/README.txt", 3 * DAY);
    const storage = new FilesystemStorage(root);
    const referenced = referencedKeys([
      {
        storageKey: live.original,
        variants: { display: { key: live.display }, thumb: { key: live.thumb } },
      },
    ]);
    const plan = await planCleanup(storage, referenced, new Date(), 24);
    expect(plan.referenced).toBe(3);
    expect(plan.young).toBe(1);
    expect(plan.unknown).toEqual(["products/README.txt"]);
    expect(plan.orphans.map((o) => o.kind).sort()).toEqual(["orphan", "orphan", "orphan", "stray"]);
    expect(await applyCleanup(storage, plan)).toEqual({ deleted: 4, failed: 0, skipped: 0 });
    expect(await storage.pruneEmptyDirs()).toBe(1);
    const left = readdirSync(path.join(root, "products")).sort();
    expect(left).toEqual(
      ["README.txt", live.original.split("/")[1]!, young.original.split("/")[1]!].sort(),
    );
    const again = await planCleanup(storage, referenced, new Date(), 24);
    expect(again.orphans).toEqual([]);
  });

  it("DP-453: cleans cms/ only where no item owns the directory; products/ untouched", async () => {
    const item = newCmsMediaKeys(); // an image: three files
    const gifItem = newCmsMediaKeys(); // an animation: original and thumbnail
    const orphan = newCmsMediaKeys();
    for (const k of Object.values(item)) put(k, 3 * DAY);
    put(gifItem.original, 3 * DAY);
    put(gifItem.thumb, 3 * DAY);
    // A left-over display file in an animation's directory is still the item's (never deleted).
    put(gifItem.display, 3 * DAY);
    put(orphan.original, 3 * DAY);
    put(orphan.thumb, 3 * DAY);
    put(`${orphan.display}.0123456789ab.tmp`, 3 * DAY);
    put("cms/notes.txt", 3 * DAY);
    const productKeys = newImageKeys();
    put(productKeys.original, 3 * DAY); // an unreferenced product file: not this scope's business
    const storage = new FilesystemStorage(root);
    const referenced = referencedCmsDirs([
      { storageKey: item.original, displayKey: item.display, thumbKey: item.thumb },
      { storageKey: gifItem.original, displayKey: gifItem.original, thumbKey: gifItem.thumb },
    ]);
    const plan = await planCleanup(storage, referenced, new Date(), 24, CMS_SCOPE);
    expect(plan.scanned).toBe(10);
    expect(plan.referenced).toBe(6);
    expect(plan.unknown).toEqual(["cms/notes.txt"]);
    expect(plan.orphans.map((o) => `${o.kind}:${o.key}`).sort()).toEqual(
      [
        `orphan:${orphan.original}`,
        `orphan:${orphan.thumb}`,
        `stray:${orphan.display}.0123456789ab.tmp`,
      ].sort(),
    );
    // The last check per object decides: refused objects are kept.
    const checked: string[] = [];
    const result = await applyCleanup(storage, plan, async (key) => {
      checked.push(key);
      return key !== orphan.thumb;
    });
    expect(result).toEqual({ deleted: 2, failed: 0, skipped: 1 });
    expect(checked).toHaveLength(3);
    expect(await storage.get(orphan.thumb)).not.toBeNull();
    expect(await storage.get(orphan.original)).toBeNull();
    for (const k of [item.original, item.display, item.thumb, gifItem.original, gifItem.display]) {
      expect(await storage.get(k), k).not.toBeNull();
    }
    expect(await storage.get(productKeys.original)).not.toBeNull();
    expect(await storage.pruneEmptyDirs("cms/")).toBe(0);
  });

  it("refuses to delete a stray name that is not the adapter's own temporary file", async () => {
    const storage = new FilesystemStorage(root);
    await expect(storage.deleteStray("products/README.txt")).rejects.toThrow(/invalid stray/);
    await expect(storage.deleteStray("../etc/passwd")).rejects.toThrow(/invalid stray/);
  });

  it("parses an S3 ListObjectsV2 page", () => {
    const xml = `<?xml version="1.0"?><ListBucketResult><IsTruncated>false</IsTruncated>
      <Contents><Key>products/${"a".repeat(32)}/original</Key><LastModified>2026-11-01T10:00:00.000Z</LastModified><Size>1234</Size></Contents>
      <Contents><Key>products/odd&amp;name</Key><LastModified>2026-11-02T10:00:00.000Z</LastModified><Size>5</Size></Contents>
    </ListBucketResult>`;
    expect(parseListObjects(xml)).toEqual([
      {
        key: `products/${"a".repeat(32)}/original`,
        size: 1234,
        lastModified: new Date("2026-11-01T10:00:00.000Z"),
      },
      { key: "products/odd&name", size: 5, lastModified: new Date("2026-11-02T10:00:00.000Z") },
    ]);
  });
});
