/**
 * CRM-EMAIL-UX (ADR-032 D26): the protected secret file of the e-mail keyring.
 *
 * The keys DP_EMAIL_ENC_KEYS names can also live in one file on the server, written by the API
 * when the system owner sets the keyring up or rotates it in the admin panel, so the operator no
 * longer edits `.env` for that. The file is the only place the API ever writes a key to:
 *
 * - The directory is DP_EMAIL_KEYRING_DIR (absolute; a dedicated Docker volume mounted into the
 *   API container only, mode 0700, owned by the API's user). Unset: there is no store — the panel
 *   says so and the environment keyring works exactly as before. The API writes exactly one file
 *   name in it (KEYRING_FILE) and its previous copy (KEYRING_PREVIOUS); no path comes from a request.
 * - Writes are atomic: a new file is created exclusively with mode 0600 next to the target,
 *   written, fsynced and renamed over it; the directory is fsynced. The copy before every change is
 *   kept as KEYRING_PREVIOUS (the way back after a failed change). Nothing in here deletes a key:
 *   a withdrawn version (a rolled-back rotation) stays in the file and keeps decrypting.
 * - Never in the database, never in an API answer, a log line or an audit event: callers get the
 *   parsed entries; errors name the file, never its content.
 *
 * The format (JSON, one object):
 *   {"format":"dp-email-keyring/1","keys":[{"version":1,"key":"<base64url 32 bytes>",
 *     "addedAt":"<ISO>","origin":"generated"|"imported","withdrawnAt":null|"<ISO>"}]}
 */
import { constants as fsConstants, promises as fs, readFileSync, statSync } from "node:fs";
import { randomBytes } from "node:crypto";
import path from "node:path";

export const KEYRING_FILE = "email-keyring.json";
export const KEYRING_PREVIOUS = "email-keyring.previous.json";
export const KEYRING_FORMAT = "dp-email-keyring/1";
export const KEYRING_DIR_VARIABLE = "DP_EMAIL_KEYRING_DIR";

export type KeyOrigin = "generated" | "imported";

export interface StoredKey {
  version: number;
  key: Buffer;
  addedAt: string;
  origin: KeyOrigin;
  /** Set when a rotation was rolled back: no longer used to encrypt, still decrypts. */
  withdrawnAt: string | null;
}

export class KeyringStoreError extends Error {
  override name = "KeyringStoreError";
  constructor(
    message: string,
    /** `unavailable`: no store; `unreadable` / `malformed`: the file; `write_failed`: a change. */
    readonly code: "unavailable" | "unreadable" | "malformed" | "write_failed",
  ) {
    super(message);
  }
}

/** The store's state as the panel shows it (never a key). */
export interface StoreState {
  /** DP_EMAIL_KEYRING_DIR is set to an absolute path. */
  configured: boolean;
  /** The directory exists and the API can write to it. */
  writable: boolean;
  /** The keyring file exists. */
  present: boolean;
  /** Why the file cannot be used (null: fine or absent). */
  problem: "unreadable" | "malformed" | null;
}

const B64URL = /^[A-Za-z0-9_-]+$/;

function parseFile(raw: string): StoredKey[] {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new KeyringStoreError(`${KEYRING_FILE} is not JSON`, "malformed");
  }
  const obj = data as { format?: unknown; keys?: unknown };
  if (!obj || obj.format !== KEYRING_FORMAT || !Array.isArray(obj.keys)) {
    throw new KeyringStoreError(`${KEYRING_FILE} has an unknown format`, "malformed");
  }
  const out: StoredKey[] = [];
  const versions = new Set<number>();
  for (const k of obj.keys as unknown[]) {
    const e = k as Record<string, unknown>;
    const version = e["version"];
    const key = e["key"];
    const addedAt = e["addedAt"];
    const origin = e["origin"];
    const withdrawnAt = e["withdrawnAt"] ?? null;
    if (
      typeof version !== "number" ||
      !Number.isSafeInteger(version) ||
      version < 1 ||
      typeof key !== "string" ||
      !B64URL.test(key) ||
      typeof addedAt !== "string" ||
      (origin !== "generated" && origin !== "imported") ||
      (withdrawnAt !== null && typeof withdrawnAt !== "string") ||
      versions.has(version)
    ) {
      throw new KeyringStoreError(`${KEYRING_FILE} has a malformed entry`, "malformed");
    }
    const bytes = Buffer.from(key, "base64url");
    if (bytes.length !== 32) {
      throw new KeyringStoreError(`${KEYRING_FILE} has a key that is not 32 bytes`, "malformed");
    }
    versions.add(version);
    out.push({ version, key: bytes, addedAt, origin, withdrawnAt });
  }
  return out.sort((a, b) => a.version - b.version);
}

function serialise(keys: readonly StoredKey[]): string {
  return `${JSON.stringify(
    {
      format: KEYRING_FORMAT,
      keys: [...keys]
        .sort((a, b) => a.version - b.version)
        .map((k) => ({
          version: k.version,
          key: k.key.toString("base64url"),
          addedAt: k.addedAt,
          origin: k.origin,
          withdrawnAt: k.withdrawnAt,
        })),
    },
    null,
    2,
  )}\n`;
}

export class KeyringFileStore {
  /** Null: DP_EMAIL_KEYRING_DIR is unset or not absolute (no store). */
  readonly dir: string | null;

  constructor(dir: string | undefined) {
    const d = (dir ?? "").trim();
    this.dir = d && path.isAbsolute(d) ? path.normalize(d) : null;
  }

  static fromEnv(env: NodeJS.ProcessEnv): KeyringFileStore {
    return new KeyringFileStore(env[KEYRING_DIR_VARIABLE]);
  }

  private file(name: string): string {
    if (!this.dir) throw new KeyringStoreError("no keyring store", "unavailable");
    return path.join(this.dir, name);
  }

  /**
   * Start-up: the stored keys, synchronously (the API's configuration is built before Nest
   * resolves anything asynchronous). Absent file or no store: []. A broken file throws.
   */
  readSync(): StoredKey[] {
    if (!this.dir) return [];
    let raw: string;
    try {
      raw = readFileSync(this.file(KEYRING_FILE), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw new KeyringStoreError(`${KEYRING_FILE} cannot be read`, "unreadable");
    }
    return parseFile(raw);
  }

  async read(): Promise<StoredKey[]> {
    if (!this.dir) return [];
    let raw: string;
    try {
      raw = await fs.readFile(this.file(KEYRING_FILE), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw new KeyringStoreError(`${KEYRING_FILE} cannot be read`, "unreadable");
    }
    return parseFile(raw);
  }

  /** A cheap fingerprint of the file (size + modification time) to notice another writer. */
  stamp(): string | null {
    if (!this.dir) return null;
    try {
      const s = statSync(this.file(KEYRING_FILE));
      return `${s.size}:${s.mtimeMs}`;
    } catch {
      return null;
    }
  }

  async state(): Promise<StoreState> {
    if (!this.dir) return { configured: false, writable: false, present: false, problem: null };
    let writable = false;
    try {
      const s = await fs.stat(this.dir);
      if (s.isDirectory()) {
        await fs.access(this.dir, fsConstants.W_OK | fsConstants.X_OK);
        writable = true;
      }
    } catch {
      writable = false;
    }
    let present = false;
    let problem: StoreState["problem"] = null;
    try {
      await fs.access(this.file(KEYRING_FILE), fsConstants.F_OK);
      present = true;
      await this.read();
    } catch (error) {
      if (present) {
        problem =
          error instanceof KeyringStoreError && error.code === "malformed"
            ? "malformed"
            : "unreadable";
      }
    }
    return { configured: true, writable, present, problem };
  }

  /**
   * Replaces the file with `keys` atomically. The current file (if any) is first copied to
   * KEYRING_PREVIOUS the same way. Throws `write_failed` (the file is then unchanged).
   */
  async write(keys: readonly StoredKey[]): Promise<void> {
    if (!this.dir) throw new KeyringStoreError("no keyring store", "unavailable");
    try {
      let current: string | null = null;
      try {
        current = await fs.readFile(this.file(KEYRING_FILE), "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      if (current !== null) await this.atomic(KEYRING_PREVIOUS, current);
      await this.atomic(KEYRING_FILE, serialise(keys));
    } catch (error) {
      if (error instanceof KeyringStoreError) throw error;
      throw new KeyringStoreError(`${KEYRING_FILE} cannot be written`, "write_failed");
    }
  }

  private async atomic(name: string, content: string): Promise<void> {
    const target = this.file(name);
    const tmp = this.file(`.${name}.${randomBytes(6).toString("hex")}.tmp`);
    const handle = await fs.open(
      tmp,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL,
      0o600,
    );
    try {
      await handle.writeFile(content, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await fs.rename(tmp, target);
    } catch (error) {
      await fs.rm(tmp, { force: true });
      throw error;
    }
    const dir = await fs.open(this.dir as string, fsConstants.O_RDONLY);
    try {
      await dir.sync();
    } catch {
      // Some file systems refuse fsync on a directory; the rename is still atomic.
    } finally {
      await dir.close();
    }
  }
}
