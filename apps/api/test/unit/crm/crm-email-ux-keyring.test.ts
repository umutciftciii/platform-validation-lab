/**
 * CRM-EMAIL-UX (ADR-032 D26): the e-mail keyring managed from the admin panel — the parts that
 * need no database: the effective keyring (environment + key file), the protected key file
 * (atomic, mode 0600, previous copy, never deleting a key), and the service's set-up, check,
 * rotation, interrupted rotation, resumption and roll-back against an in-memory stand-in of the
 * two SECURITY DEFINER functions (a transaction that rolls back on failure). Owner-only access,
 * the functions themselves and the protected audit run against the database in leads.int.test.ts
 * ("CRM-EMAIL-UX").
 */
import { mkdtempSync, readFileSync, rmSync, statSync, chmodSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  EmailKeyringChangeResponseSchema,
  EmailKeyringKeyInputSchema,
  EmailKeyringStatusSchema,
  EmailKeyringVerifyResponseSchema,
} from "@dream/contracts";
import { decryptSecret, encryptSecret, type Keyring } from "../../../src/iam/auth/secret-box.js";
import {
  buildEmailKeyring,
  loadEmailConfig,
  loadEmailConfigSafe,
  mailboxTokenAad,
  oauthVerifierAad,
  type EmailConfig,
} from "../../../src/crm/email/config.js";
import {
  EmailKeyringService,
  keyFingerprint,
  reencryptItems,
  versionOf,
} from "../../../src/crm/email/email-keyring.service.js";
import type { KeyringItem } from "../../../src/crm/email/email-sql.js";
import {
  KEYRING_FILE,
  KEYRING_PREVIOUS,
  KeyringFileStore,
  type StoredKey,
} from "../../../src/crm/email/keyring-store.js";
import { providerSecretAad } from "../../../src/crm/email/provider-settings.js";

const K1 = Buffer.alloc(32, 1);
const K2 = Buffer.alloc(32, 2);
const IAM = Buffer.alloc(32, 9);
const b64 = (b: Buffer) => b.toString("base64url");
const BASE = "https://admin.example.test";

const stored = (version: number, key: Buffer, withdrawnAt: string | null = null): StoredKey => ({
  version,
  key,
  addedAt: "2026-12-07T10:00:00.000Z",
  origin: "generated",
  withdrawnAt,
});

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "dp-email-keyring-"));
  vi.stubEnv("DP_EMAIL_ENC_KEYS", "");
  vi.stubEnv("IAM_MFA_ENC_KEYS", `1:${b64(IAM)}`);
  vi.stubEnv("DP_AI_ENC_KEYS", "");
  vi.stubEnv("IAM_HMAC_KEY", "");
});
afterEach(() => {
  vi.unstubAllEnvs();
  try {
    chmodSync(dir, 0o700);
  } catch {
    // already gone
  }
  rmSync(dir, { recursive: true, force: true });
});

describe("CRM-EMAIL-UX: the effective keyring", () => {
  it("joins DP_EMAIL_ENC_KEYS and the key file; a shared version must be the same key", () => {
    const env = { DP_EMAIL_ENC_KEYS: `1:${b64(K1)}` };
    const both = buildEmailKeyring(env, [stored(1, K1), stored(2, K2)]);
    expect(both.error).toBeNull();
    expect(both.keyring?.current).toBe(2);
    expect(both.info).toMatchObject({
      state: "ready",
      source: "both",
      environmentVersions: [1],
      fileVersions: [1, 2],
    });
    const clash = buildEmailKeyring(env, [stored(1, K2)]);
    expect(clash.info.state).toBe("conflict");
    expect(clash.keyring).toBeNull();
    expect(clash.error?.message).not.toContain(b64(K2));
    const dup = buildEmailKeyring({}, [stored(1, K1), stored(2, K1)]);
    expect(dup.info.state).toBe("conflict");
  });

  it("a withdrawn version decrypts but never encrypts; a key equal to an IAM key is refused", () => {
    const r = buildEmailKeyring({}, [stored(1, K1), stored(2, K2, "2026-12-07T11:00:00.000Z")]);
    expect(r.keyring?.current).toBe(1);
    expect(r.keyring?.keys.has(2)).toBe(true);
    expect(r.info.withdrawnVersions).toEqual([2]);
    const reused = buildEmailKeyring({ IAM_MFA_ENC_KEYS: `1:${b64(IAM)}` }, [stored(1, IAM)]);
    expect(reused.info.state).toBe("reused");
    expect(buildEmailKeyring({}, []).info.state).toBe("missing");
  });

  it("the transport off still reads the keyring (status ready), and never fails on a bad one", () => {
    const off = loadEmailConfig({ DP_EMAIL_ENC_KEYS: `1:${b64(K1)}` }, BASE);
    expect(off.transport).toBe("off");
    expect(off.keyring?.current).toBe(1);
    expect(off.keyringInfo.state).toBe("ready");
    const bad = loadEmailConfig({ DP_EMAIL_ENC_KEYS: "nonsense" }, BASE);
    expect(bad.keyring).toBeNull();
    expect(bad.keyringInfo.state).toBe("invalid");
    expect(bad.problems).toEqual([]);
    // The key file alone is enough for fake / live.
    const fileOnly = loadEmailConfigSafe({ DP_EMAIL_TRANSPORT: "fake" }, BASE, [stored(1, K1)]);
    expect(fileOnly.problems).toEqual([]);
    expect(fileOnly.keyringInfo.source).toBe("file");
    const none = loadEmailConfigSafe({ DP_EMAIL_TRANSPORT: "fake" }, BASE, []);
    expect(none.problems).toEqual([{ code: "missing", variable: "DP_EMAIL_ENC_KEYS" }]);
    expect(none.keyringInfo.state).toBe("missing");
  });
});

describe("CRM-EMAIL-UX: the protected key file", () => {
  it("writes atomically with mode 0600, keeps the previous copy and reads back", async () => {
    const store = new KeyringFileStore(dir);
    expect(store.readSync()).toEqual([]);
    await store.write([stored(1, K1)]);
    await store.write([stored(1, K1), stored(2, K2)]);
    const file = path.join(dir, KEYRING_FILE);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(path.join(dir, KEYRING_PREVIOUS)).mode & 0o777).toBe(0o600);
    expect((await store.read()).map((k) => k.version)).toEqual([1, 2]);
    expect(store.readSync()[1]?.key.equals(K2)).toBe(true);
    const prev = JSON.parse(readFileSync(path.join(dir, KEYRING_PREVIOUS), "utf8")) as {
      keys: unknown[];
    };
    expect(prev.keys).toHaveLength(1);
    expect(await store.state()).toEqual({
      configured: true,
      writable: true,
      present: true,
      problem: null,
    });
  });

  it("no store without an absolute directory; a damaged file is reported, never used", async () => {
    expect(new KeyringFileStore("").dir).toBeNull();
    expect(new KeyringFileStore("relative/dir").dir).toBeNull();
    expect((await new KeyringFileStore(undefined).state()).configured).toBe(false);
    writeFileSync(path.join(dir, KEYRING_FILE), "{ broken", { mode: 0o600 });
    const store = new KeyringFileStore(dir);
    expect(() => store.readSync()).toThrow(/not JSON/);
    expect((await store.state()).problem).toBe("malformed");
    writeFileSync(
      path.join(dir, KEYRING_FILE),
      JSON.stringify({
        format: "dp-email-keyring/1",
        keys: [
          { version: 1, key: "c2hvcnQ", addedAt: "x", origin: "generated", withdrawnAt: null },
        ],
      }),
    );
    await expect(store.read()).rejects.toThrow(/32 bytes/);
  });
});

// --- the service against an in-memory database --------------------------------------------------

type Row = KeyringItem;

function harness(opts: { env?: string; fileKeys?: StoredKey[]; store?: string | null } = {}) {
  if (opts.env) vi.stubEnv("DP_EMAIL_ENC_KEYS", opts.env);
  const store = new KeyringFileStore(opts.store === null ? undefined : (opts.store ?? dir));
  const bootKeys = opts.fileKeys ?? [];
  const config: EmailConfig = loadEmailConfigSafe(process.env, BASE, bootKeys);
  const rows: Row[] = [];
  const audits: Record<string, unknown>[] = [];
  let failAfter = Infinity;
  const owner = {
    ownerContext: async () => ({ session: { userId: "owner-id" }, token: "t" }),
    requireOwnerPermission: async () => undefined,
    // A transaction: changes are applied only when `fn` resolves (like the database would).
    inOwnerContext: async (_o: unknown, fn: (tx: unknown) => Promise<unknown>) => {
      const pending: { row: Row; ciphertext: string }[] = [];
      let writes = 0;
      const tx = {
        auditEvent: {
          createMany: async ({ data }: { data: Record<string, unknown>[] }) => {
            audits.push(...data);
          },
        },
        $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
          const sql = strings.join("?");
          if (sql.includes("email_keyring_inventory")) {
            return rows.map((r) => ({
              kind: r.kind,
              id: r.id,
              site_id: r.siteId,
              provider: r.provider,
              address: r.address,
              owner_user_id: r.ownerUserId,
              ciphertext: r.ciphertext,
            }));
          }
          if (sql.includes("email_keyring_rewrite")) {
            const [kind, id, before, after] = values as string[];
            writes += 1;
            if (writes > failAfter) throw new Error("connection lost");
            const row = rows.find((r) => r.kind === kind && r.id === id);
            if (!row || row.ciphertext !== before) return [{ ok: false }];
            pending.push({ row, ciphertext: after as string });
            return [{ ok: true }];
          }
          throw new Error(`unexpected SQL ${sql}`);
        },
      };
      const out = await fn(tx);
      for (const p of pending) p.row.ciphertext = p.ciphertext;
      return out;
    },
  };
  const clients = { invalidate: vi.fn() };
  const svc = new EmailKeyringService(owner as never, clients as never, config, {
    store,
    bootKeys,
    bootProblem: null,
  });
  const addMailbox = (ring: Keyring, id: string, secret: string) => {
    const item = {
      kind: "mailbox" as const,
      id,
      siteId: "site-1",
      provider: "GMAIL" as const,
      address: `${id}@example.test`,
      ownerUserId: "user-1",
    };
    rows.push({
      ...item,
      ciphertext: encryptSecret(ring, Buffer.from(secret), mailboxTokenAad(item as never)),
    });
  };
  const addProvider = (ring: Keyring, secret: string) =>
    rows.push({
      kind: "provider_secret",
      id: "GMAIL",
      siteId: null,
      provider: "GMAIL",
      address: null,
      ownerUserId: null,
      ciphertext: encryptSecret(ring, Buffer.from(secret), providerSecretAad("GMAIL")),
    });
  const addState = (ring: Keyring, id: string) =>
    rows.push({
      kind: "oauth_state",
      id,
      siteId: "site-1",
      provider: "GMAIL",
      address: null,
      ownerUserId: "user-1",
      ciphertext: encryptSecret(ring, Buffer.from("verifier"), oauthVerifierAad(id)),
    });
  const readAll = () =>
    rows.map((r) => {
      const aad =
        r.kind === "mailbox"
          ? mailboxTokenAad(r as never)
          : r.kind === "oauth_state"
            ? oauthVerifierAad(r.id)
            : providerSecretAad("GMAIL");
      return decryptSecret(config.keyring as Keyring, r.ciphertext, aad).toString();
    });
  return {
    svc,
    config,
    rows,
    audits,
    clients,
    addMailbox,
    addProvider,
    addState,
    readAll,
    failRewritesAfter: (n: number) => {
      failAfter = n;
    },
  };
}

const ctx = { requestId: "req-1", cookies: new Map() } as never;
const ring1: Keyring = { current: 1, keys: new Map([[1, K1]]) };

describe("CRM-EMAIL-UX: set-up", () => {
  it("makes the first key on the server, writes only the key file, never returns the key", async () => {
    const h = harness();
    const before = EmailKeyringStatusSchema.parse(await h.svc.get(ctx));
    expect(before).toMatchObject({ state: "missing", canSetUp: true, canRotate: false });
    const res = EmailKeyringChangeResponseSchema.parse(
      await h.svc.setUp(ctx, { mode: "generate", reason: "first set-up" }),
    );
    expect(res.status).toMatchObject({
      state: "ready",
      source: "file",
      current: 1,
      canSetUp: false,
      canRotate: true,
    });
    const key = new KeyringFileStore(dir).readSync()[0]?.key as Buffer;
    expect(key).toHaveLength(32);
    expect(res.fingerprint).toBe(keyFingerprint(key));
    // The key appears nowhere but the file: not in the answer, not in the audit.
    expect(JSON.stringify(res)).not.toContain(b64(key));
    expect(JSON.stringify(h.audits)).not.toContain(b64(key));
    expect(JSON.stringify(h.audits)).not.toContain(res.fingerprint as string);
    expect(h.audits[0]).toMatchObject({ action: "owner.email_keyring_set_up", outcome: "SUCCESS" });
    // Used at once in this process (no restart): the shared configuration has it.
    expect(h.config.keyring?.keys.get(1)?.equals(key)).toBe(true);
    expect(h.clients.invalidate).toHaveBeenCalled();
  });

  it("imports the owner's key; refuses an IAM key and a malformed one", async () => {
    const h = harness();
    const res = await h.svc.setUp(ctx, { mode: "import", key: b64(K2), reason: "own key" });
    expect(res.fingerprint).toBe(keyFingerprint(K2));
    expect(h.config.keyring?.keys.get(1)?.equals(K2)).toBe(true);
    const h2 = harness();
    rmSync(path.join(dir, KEYRING_FILE));
    await expect(
      h2.svc.setUp(ctx, { mode: "import", key: b64(IAM), reason: "own key" }),
    ).rejects.toMatchObject({
      code: "CONFLICT_STATE",
      details: [{ path: "key", rule: "key_reused" }],
    });
    expect(
      EmailKeyringKeyInputSchema.safeParse({ mode: "import", key: "short", reason: "abc" }).success,
    ).toBe(false);
  });

  it("never replaces an existing key, never supersedes lost data, needs a store", async () => {
    const env = harness({ env: `1:${b64(K1)}` });
    await expect(env.svc.setUp(ctx, { mode: "generate", reason: "again" })).rejects.toMatchObject({
      details: [{ rule: "already_configured" }],
    });
    vi.stubEnv("DP_EMAIL_ENC_KEYS", "");
    const orphan = harness();
    orphan.addMailbox(ring1, "a", "token-a");
    await expect(
      orphan.svc.setUp(ctx, { mode: "generate", reason: "lost key" }),
    ).rejects.toMatchObject({
      details: [{ rule: "orphaned_records" }],
    });
    const nostore = harness({ store: null });
    const st = await nostore.svc.get(ctx);
    expect(st).toMatchObject({ canSetUp: false, store: { configured: false } });
    await expect(
      nostore.svc.setUp(ctx, { mode: "generate", reason: "no store" }),
    ).rejects.toMatchObject({
      details: [{ rule: "store_unavailable" }],
    });
  });

  it("a failed write changes nothing", async () => {
    const h = harness();
    chmodSync(dir, 0o500);
    if (statSync(dir).mode & 0o200 || process.getuid?.() === 0) return; // root ignores modes
    await expect(h.svc.setUp(ctx, { mode: "generate", reason: "x-write" })).rejects.toMatchObject({
      details: [{ rule: "store_not_writable" }],
    });
    expect(h.config.keyring).toBeNull();
  });
});

describe("CRM-EMAIL-UX: check", () => {
  it("decrypts every stored ciphertext with its additional data and reports unreadable ones", async () => {
    const h = harness({ env: `1:${b64(K1)}` });
    h.addMailbox(ring1, "a", "token-a");
    h.addProvider(ring1, "client-secret");
    h.addState(ring1, "11111111-1111-1111-1111-111111111111");
    const ok = EmailKeyringVerifyResponseSchema.parse(await h.svc.verify(ctx));
    expect(ok.ok).toBe(true);
    expect(ok.records).toEqual([
      { kind: "mailbox", total: 1, readable: 1 },
      { kind: "oauth_state", total: 1, readable: 1 },
      { kind: "provider_secret", total: 1, readable: 1 },
    ]);
    // A record under a key nobody has.
    h.addMailbox({ current: 7, keys: new Map([[7, Buffer.alloc(32, 7)]]) }, "b", "token-b");
    const bad = await h.svc.verify(ctx);
    expect(bad.ok).toBe(false);
    expect(bad.checks.find((c) => c.check === "records")).toEqual({
      check: "records",
      outcome: "fail",
      code: "unreadable",
    });
    expect((await h.svc.get(ctx)).records.unknownVersion).toBe(1);
  });
});

describe("CRM-EMAIL-UX: rotation, interruption, resumption, roll-back", () => {
  it("rotates: a new version in the file, every record re-encrypted, the old key kept", async () => {
    const h = harness({ env: `1:${b64(K1)}` });
    h.addMailbox(ring1, "a", "token-a");
    h.addMailbox(ring1, "b", "token-b");
    h.addProvider(ring1, "client-secret");
    const res = await h.svc.rotate(ctx, { mode: "generate", reason: "yearly rotation" });
    expect(res.rewrite).toEqual({
      rewritten: 3,
      alreadyCurrent: 0,
      changedMeanwhile: 0,
      failed: 0,
    });
    expect(res.status).toMatchObject({
      current: 2,
      source: "both",
      records: { total: 3, notCurrent: 0 },
    });
    expect(h.rows.every((r) => versionOf(r.ciphertext) === 2)).toBe(true);
    expect(h.readAll()).toEqual(["token-a", "token-b", "client-secret"]);
    expect(h.config.keyring?.keys.has(1)).toBe(true);
    expect(res.status.canRollBack).toBe(true);
    expect(h.audits.at(-1)).toMatchObject({
      action: "owner.email_keyring_rotated",
      outcome: "SUCCESS",
    });
    const key2 = new KeyringFileStore(dir).readSync()[0]?.key as Buffer;
    expect(JSON.stringify(res)).not.toContain(b64(key2));
  });

  it("an interrupted re-encryption rolls back in the database; nothing becomes unreadable; resumable", async () => {
    const h = harness({ env: `1:${b64(K1)}` });
    for (const id of ["a", "b", "c"]) h.addMailbox(ring1, id, `token-${id}`);
    h.failRewritesAfter(1);
    await expect(h.svc.rotate(ctx, { mode: "generate", reason: "rotation" })).rejects.toMatchObject(
      {
        details: [{ rule: "rewrite_failed" }],
      },
    );
    // The transaction rolled back: all on v1, v2 is current and v1 still decrypts.
    expect(h.rows.every((r) => versionOf(r.ciphertext) === 1)).toBe(true);
    expect(h.config.keyring?.current).toBe(2);
    expect(h.readAll()).toEqual(["token-a", "token-b", "token-c"]);
    const st = await h.svc.get(ctx);
    expect(st.records).toEqual({ total: 3, notCurrent: 3, unknownVersion: 0 });
    expect(
      h.audits.some(
        (a) => a["action"] === "owner.email_keyring_reencrypted" && a["outcome"] === "FAILURE",
      ),
    ).toBe(true);
    h.failRewritesAfter(Infinity);
    const resumed = await h.svc.reencrypt(ctx, { reason: "resume" });
    expect(resumed.rewrite?.rewritten).toBe(3);
    expect(resumed.status.records.notCurrent).toBe(0);
  });

  it("rolls a rotation back: the version withdrawn (kept), records back on the previous one", async () => {
    const h = harness({ env: `1:${b64(K1)}` });
    h.addMailbox(ring1, "a", "token-a");
    h.addState(ring1, "22222222-2222-2222-2222-222222222222");
    await h.svc.rotate(ctx, { mode: "import", key: b64(K2), reason: "rotation" });
    const back = await h.svc.rollBack(ctx, { version: 2, reason: "provider trouble" });
    expect(back.rewrite?.rewritten).toBe(2);
    expect(back.status).toMatchObject({ current: 1, canRollBack: false });
    expect(back.status.versions.find((v) => v.version === 2)).toMatchObject({
      withdrawn: true,
      records: 0,
    });
    expect(h.rows.every((r) => versionOf(r.ciphertext) === 1)).toBe(true);
    // The withdrawn key is still in the file (nothing deletes a key) and still decrypts.
    const file = new KeyringFileStore(dir).readSync();
    expect(file.find((k) => k.version === 2)?.key.equals(K2)).toBe(true);
    expect(h.config.keyring?.keys.get(2)?.equals(K2)).toBe(true);
    expect(h.readAll()).toEqual(["token-a", "verifier"]);
    // An environment version cannot be rolled back.
    await expect(h.svc.rollBack(ctx, { version: 1, reason: "nope" })).rejects.toMatchObject({
      details: [{ rule: "nothing_to_roll_back" }],
    });
  });

  it("reencryptItems leaves records the synchronisation changed meanwhile and unreadable ones", async () => {
    const two: Keyring = {
      current: 2,
      keys: new Map([
        [1, K1],
        [2, K2],
      ]),
    };
    const item = {
      kind: "provider_secret" as const,
      id: "GMAIL",
      siteId: null,
      provider: "GMAIL" as const,
      address: null,
      ownerUserId: null,
    };
    const items = [
      { ...item, ciphertext: encryptSecret(ring1, Buffer.from("s"), providerSecretAad("GMAIL")) },
      {
        ...item,
        id: "MICROSOFT",
        ciphertext: encryptSecret(ring1, Buffer.from("s"), providerSecretAad("GMAIL")),
      },
      { ...item, ciphertext: encryptSecret(two, Buffer.from("s"), providerSecretAad("GMAIL")) },
    ];
    const out = await reencryptItems(items, two, two, async () => false);
    expect(out).toEqual({ rewritten: 0, alreadyCurrent: 1, changedMeanwhile: 1, failed: 1 });
  });
});
