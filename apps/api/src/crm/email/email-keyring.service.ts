/**
 * CRM-EMAIL-UX (ADR-032 D26): the e-mail keyring in the admin panel (CRM → E-mail → Settings →
 * Encryption), for the system owner only.
 *
 * - The keyring is DP_EMAIL_ENC_KEYS (environment, as before) plus the protected key file
 *   (keyring-store.ts, DP_EMAIL_KEYRING_DIR). Only the file is ever written, and only here.
 * - Set-up: only when no key exists anywhere — an existing key is never replaced — and no
 *   encrypted record is waiting for a lost key (that needs the original key restored, not a new
 *   one). The key is made on the server (crypto.randomBytes) or imported (the owner keeps a copy
 *   in a password manager); either way it is written to the file and never returned.
 * - Rotation: a new version is added to the file (the previous file kept as its copy), the
 *   keyring is replaced in this process at once (no restart), and every ciphertext is re-encrypted
 *   with it by compare-and-swap. Old versions stay and keep decrypting: an interrupted or partly
 *   failed re-encryption loses nothing and can be resumed.
 * - Roll-back: the current version, if it came from a rotation in the file, is withdrawn (kept in
 *   the file, still decrypting, no longer encrypting) and its records are re-encrypted with the
 *   previous version. Nothing here ever deletes a key.
 * - Check: the store, the keyring, an encrypt/decrypt round trip per version and every stored
 *   ciphertext decrypted with its additional data — real usability, nothing changed.
 * - Every route: 404 for anyone but the system owner (OwnerService). Changes need
 *   `email_integration:manage` (owner-only, fresh MFA step-up) and a reason; audit events carry
 *   versions and counts, never a key or fingerprint. Requests run one at a time in this process.
 *
 * Restart: the keyring is replaced in place (EmailConfig.keyring is read at use everywhere). Only
 * when the API started with the integration on but without a usable keyring were the adapters and
 * the synchronisation worker not started; the status then says `restartRequired`.
 */
import { createHash, randomBytes } from "node:crypto";
import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  EMAIL_INTEGRATION_MANAGE,
  EmailKeyringKeyInputSchema,
  EmailKeyringReasonInputSchema,
  EmailKeyringRollbackInputSchema,
  type CrmMailboxProvider,
  type EmailKeyringChangeResponse,
  type EmailKeyringRewrite,
  type EmailKeyringStatus,
  type EmailKeyringVerifyResponse,
} from "@dream/contracts";
import {
  decryptSecret,
  encryptSecret,
  SecretBoxError,
  type Keyring,
} from "../../iam/auth/secret-box.js";
import { ApiError, parseBody } from "../../iam/http/api-error.js";
import type { RequestContext } from "../../iam/http/request-context.js";
import type { Db } from "../../iam/db.js";
import { OwnerService, type OwnerContext } from "../../iam/owner/owner.service.js";
import { writeAudit } from "../../iam/staff/audit-writer.js";
import {
  buildEmailKeyring,
  mailboxTokenAad,
  oauthVerifierAad,
  type EmailConfig,
} from "./config.js";
import { sqlKeyringInventory, sqlKeyringRewrite, type KeyringItem } from "./email-sql.js";
import { KeyringFileStore, KeyringStoreError, type StoredKey } from "./keyring-store.js";
import { EmailProviderClients, providerSecretAad } from "./provider-settings.js";
import { EMAIL_CONFIG } from "./providers/registry.js";

export const EMAIL_KEYRING_STORE = Symbol("EMAIL_KEYRING_STORE");

/** The store and what start-up found (built in crm.module.ts before EMAIL_CONFIG). */
export interface KeyringStoreHandle {
  store: KeyringFileStore;
  /** The file could not be read at start-up (its keys are then not in use). */
  bootProblem: "unreadable" | "malformed" | null;
  /** The keys read at start-up (the file as EMAIL_CONFIG was built from it). */
  bootKeys: StoredKey[];
}

const AREA = "email_keyring";
const VERSION_OF = /^v(\d+):/;

const conflict = (rule: string, path = "keyring") =>
  new ApiError("CONFLICT_STATE", [{ path, rule }]);

/** "xxxx-xxxx-xxxx": a short hash of a key, to compare with the owner's own copy. */
export function keyFingerprint(key: Buffer): string {
  const h = createHash("sha256").update("dp-email-keyring-fingerprint|").update(key).digest("hex");
  return `${h.slice(0, 4)}-${h.slice(4, 8)}-${h.slice(8, 12)}`;
}

export function versionOf(ciphertext: string): number | null {
  const m = VERSION_OF.exec(ciphertext);
  return m ? Number(m[1]) : null;
}

export function itemAad(item: KeyringItem): string | null {
  if (item.kind === "mailbox") {
    if (!item.siteId || !item.provider || !item.address || !item.ownerUserId) return null;
    return mailboxTokenAad({
      siteId: item.siteId,
      provider: item.provider,
      address: item.address,
      ownerUserId: item.ownerUserId,
    });
  }
  if (item.kind === "oauth_state") return oauthVerifierAad(item.id);
  return providerSecretAad(item.id as CrmMailboxProvider);
}

/**
 * Re-encrypts `items` under `target` (a keyring whose `current` is the wanted version), reading
 * with `reader`. Pure apart from `rewrite` (the compare-and-swap); exported for the unit tests.
 */
export async function reencryptItems(
  items: readonly KeyringItem[],
  reader: Keyring,
  target: Keyring,
  rewrite: (item: KeyringItem, oldCiphertext: string, newCiphertext: string) => Promise<boolean>,
): Promise<EmailKeyringRewrite> {
  const out: EmailKeyringRewrite = {
    rewritten: 0,
    alreadyCurrent: 0,
    changedMeanwhile: 0,
    failed: 0,
  };
  for (const item of items) {
    if (versionOf(item.ciphertext) === target.current) {
      out.alreadyCurrent += 1;
      continue;
    }
    const aad = itemAad(item);
    let plain: Buffer;
    try {
      if (aad === null) throw new SecretBoxError("no additional data");
      plain = decryptSecret(reader, item.ciphertext, aad);
    } catch {
      out.failed += 1;
      continue;
    }
    const next = encryptSecret(target, plain, aad);
    plain.fill(0);
    if (await rewrite(item, item.ciphertext, next)) out.rewritten += 1;
    else out.changedMeanwhile += 1;
  }
  return out;
}

@Injectable()
export class EmailKeyringService {
  private readonly log = new Logger(EmailKeyringService.name);
  private queue: Promise<unknown> = Promise.resolve();
  private stamp: string | null;
  private storeProblem: "unreadable" | "malformed" | null;
  /** The integration was on at start-up but unusable for want of a keyring. */
  private readonly bootWithoutKeyring: boolean;

  constructor(
    @Inject(OwnerService) private readonly owner: OwnerService,
    @Inject(EmailProviderClients) private readonly clients: EmailProviderClients,
    @Inject(EMAIL_CONFIG) private readonly config: EmailConfig,
    @Inject(EMAIL_KEYRING_STORE) private readonly handle: KeyringStoreHandle,
  ) {
    this.stamp = handle.store.stamp();
    this.storeProblem = handle.bootProblem;
    this.bootWithoutKeyring =
      config.transport !== "off" && config.problems.some((p) => p.variable === "DP_EMAIL_ENC_KEYS");
  }

  /** One keyring request at a time in this process. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Applies `keys` (the file) to the shared configuration; throws without changing anything. */
  private apply(keys: readonly StoredKey[]): void {
    const built = buildEmailKeyring(process.env, keys);
    if (built.error || !built.keyring) throw built.error ?? new Error("keyring unusable");
    this.config.keyring = built.keyring;
    this.config.keyringInfo = built.info;
    this.clients.invalidate();
  }

  /** Picks up a change another writer made to the file (another instance, the operator). */
  private async refresh(): Promise<StoredKey[]> {
    let keys: StoredKey[];
    try {
      keys = await this.handle.store.read();
      this.storeProblem = null;
    } catch (error) {
      this.storeProblem =
        error instanceof KeyringStoreError && error.code === "malformed"
          ? "malformed"
          : "unreadable";
      return [];
    }
    const stamp = this.handle.store.stamp();
    if (stamp !== this.stamp) {
      this.stamp = stamp;
      const built = buildEmailKeyring(process.env, keys);
      if (!built.error && built.keyring) {
        this.config.keyring = built.keyring;
        this.config.keyringInfo = built.info;
        this.clients.invalidate();
      } else {
        this.config.keyringInfo = built.info;
      }
    }
    return keys;
  }

  private inventory(owner: OwnerContext): Promise<KeyringItem[]> {
    return this.owner.inOwnerContext(owner, (tx) => sqlKeyringInventory(tx));
  }

  private async status(owner: OwnerContext, fileKeys: StoredKey[]): Promise<EmailKeyringStatus> {
    const info = this.config.keyringInfo;
    const store = await this.handle.store.state();
    const items = await this.inventory(owner);
    const counts = new Map<number, number>();
    let unknown = 0;
    const known = this.config.keyring?.keys ?? new Map<number, Buffer>();
    for (const item of items) {
      const v = versionOf(item.ciphertext);
      if (v === null || !known.has(v)) unknown += 1;
      if (v !== null) counts.set(v, (counts.get(v) ?? 0) + 1);
    }
    const envVersions = new Set(info.environmentVersions);
    const byVersion = new Map(fileKeys.map((k) => [k.version, k]));
    const versions = [...known.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([version, key]) => {
        const file = byVersion.get(version) ?? null;
        return {
          version,
          source: (envVersions.has(version) && file ? "both" : file ? "file" : "environment") as
            "environment" | "file" | "both",
          fingerprint: keyFingerprint(key),
          current: version === this.config.keyring?.current,
          withdrawn: file?.withdrawnAt != null,
          addedAt: file?.addedAt ?? null,
          origin: file?.origin ?? null,
          records: counts.get(version) ?? 0,
        };
      });
    const current = this.config.keyring?.current ?? null;
    const notCurrent = items.filter((i) => {
      const v = versionOf(i.ciphertext);
      return v !== null && known.has(v) && v !== current;
    }).length;
    const ready = info.state === "ready" && this.config.keyring !== null;
    const usableStore = store.configured && store.writable && store.problem === null;
    const currentFile = current !== null ? byVersion.get(current) : undefined;
    const fallback = [...known.keys()].some(
      (v) => v !== current && (envVersions.has(v) || byVersion.get(v)?.withdrawnAt === null),
    );
    return {
      state: info.state,
      source: info.source,
      current,
      versions,
      store: { ...store, problem: store.problem ?? this.storeProblem },
      records: { total: items.length, notCurrent, unknownVersion: unknown },
      transport: this.config.transport,
      restartRequired: this.bootWithoutKeyring && ready,
      canSetUp: usableStore && info.state === "missing",
      canRotate: usableStore && ready,
      canRollBack:
        usableStore &&
        ready &&
        currentFile !== undefined &&
        currentFile.withdrawnAt === null &&
        !envVersions.has(current as number) &&
        fallback,
    };
  }

  private audit(
    tx: Db,
    ctx: RequestContext,
    owner: OwnerContext,
    action: string,
    outcome: "SUCCESS" | "FAILURE",
    reason: string | null,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    return writeAudit(tx, {
      actorType: "USER",
      actorUserId: owner.session.userId,
      action,
      resourceType: "email_keyring",
      resourceId: "DP_EMAIL_ENC_KEYS",
      scopeType: "PLATFORM",
      outcome,
      reason,
      metadata: { permission: EMAIL_INTEGRATION_MANAGE, ...metadata },
      requestId: ctx.requestId,
    });
  }

  /** A new key: made here, or the owner's (refused when it equals any platform key). */
  private newKey(input: { mode: "generate" } | { mode: "import"; key: string }): {
    key: Buffer;
    origin: "generated" | "imported";
  } {
    if (input.mode === "generate") return { key: randomBytes(32), origin: "generated" };
    const key = Buffer.from(input.key.replace(/=+$/, ""), "base64url");
    if (key.length !== 32) {
      throw new ApiError("VALIDATION_FAILED", [{ path: "key", rule: "invalid_key" }]);
    }
    return { key, origin: "imported" };
  }

  private requireStore(status: EmailKeyringStatus): void {
    if (!status.store.configured) throw conflict("store_unavailable");
    if (!status.store.writable) throw conflict("store_not_writable");
    if (status.store.problem) throw conflict("store_damaged");
  }

  private async write(keys: StoredKey[]): Promise<void> {
    try {
      await this.handle.store.write(keys);
    } catch (error) {
      this.log.error(`e-mail keyring: ${(error as Error).message}`);
      throw conflict("write_failed");
    }
    this.stamp = this.handle.store.stamp();
  }

  private async rewriteAll(
    ctx: RequestContext,
    owner: OwnerContext,
    target: Keyring,
  ): Promise<EmailKeyringRewrite> {
    const reader = this.config.keyring;
    if (!reader) throw conflict("not_configured");
    const items = await this.inventory(owner);
    try {
      return await this.owner.inOwnerContext(owner, (tx) =>
        reencryptItems(items, reader, target, (item, before, after) =>
          sqlKeyringRewrite(tx, item, before, after),
        ),
      );
    } catch (error) {
      // The transaction rolled back: every record is as it was, and every key still decrypts.
      this.log.error(`e-mail keyring: re-encryption failed (${(error as Error).name})`);
      await this.owner.inOwnerContext(owner, (tx) =>
        this.audit(tx, ctx, owner, "owner.email_keyring_reencrypted", "FAILURE", "rewrite_failed", {
          target: target.current,
          records: items.length,
        }),
      );
      throw conflict("rewrite_failed");
    }
  }

  // --- routes -------------------------------------------------------------------------------------

  async get(ctx: RequestContext): Promise<EmailKeyringStatus> {
    const owner = await this.owner.ownerContext(ctx, AREA);
    return this.serial(async () => this.status(owner, await this.refresh()));
  }

  async verify(ctx: RequestContext): Promise<EmailKeyringVerifyResponse> {
    const owner = await this.owner.ownerContext(ctx, AREA);
    return this.serial(async () => {
      const fileKeys = await this.refresh();
      const status = await this.status(owner, fileKeys);
      const checks: EmailKeyringVerifyResponse["checks"] = [];
      checks.push(
        !status.store.configured
          ? { check: "store", outcome: "warn", code: "not_configured" }
          : status.store.problem
            ? { check: "store", outcome: "fail", code: status.store.problem }
            : status.store.writable
              ? { check: "store", outcome: "pass", code: "writable" }
              : { check: "store", outcome: "fail", code: "not_writable" },
      );
      const ring = this.config.keyring;
      checks.push(
        ring && status.state === "ready"
          ? { check: "keyring", outcome: "pass", code: status.source }
          : { check: "keyring", outcome: "fail", code: status.state },
      );
      let roundtrip = ring !== null;
      if (ring) {
        for (const v of ring.keys.keys()) {
          const one: Keyring = { current: v, keys: ring.keys };
          const probe = randomBytes(32);
          try {
            const back = decryptSecret(
              one,
              encryptSecret(one, probe, "email-keyring|probe"),
              "email-keyring|probe",
            );
            if (!back.equals(probe)) roundtrip = false;
          } catch {
            roundtrip = false;
          }
        }
      }
      checks.push(
        !ring
          ? { check: "roundtrip", outcome: "skipped", code: "no_keyring" }
          : roundtrip
            ? { check: "roundtrip", outcome: "pass", code: "ok" }
            : { check: "roundtrip", outcome: "fail", code: "failed" },
      );
      const items = await this.inventory(owner);
      const kinds = ["mailbox", "oauth_state", "provider_secret"] as const;
      const records = kinds.map((kind) => ({ kind, total: 0, readable: 0 }));
      for (const item of items) {
        const row = records.find((r) => r.kind === item.kind);
        if (!row) continue;
        row.total += 1;
        const aad = itemAad(item);
        if (!ring || aad === null) continue;
        try {
          decryptSecret(ring, item.ciphertext, aad).fill(0);
          row.readable += 1;
        } catch {
          // counted as unreadable
        }
      }
      const unreadable = records.reduce((n, r) => n + r.total - r.readable, 0);
      checks.push(
        items.length === 0
          ? { check: "records", outcome: "pass", code: "none" }
          : unreadable === 0
            ? { check: "records", outcome: "pass", code: "all_readable" }
            : { check: "records", outcome: "fail", code: "unreadable" },
      );
      const ok = checks.every(
        (c) => c.outcome === "pass" || (c.check === "store" && c.outcome === "warn"),
      );
      await this.owner.inOwnerContext(owner, (tx) =>
        this.audit(tx, ctx, owner, "owner.email_keyring_verified", "SUCCESS", null, {
          ok,
          checks: checks.map((c) => `${c.check}:${c.outcome}:${c.code}`),
          records: items.length,
          unreadable,
        }),
      );
      return { checkedAt: new Date().toISOString(), ok, checks, records };
    });
  }

  async setUp(ctx: RequestContext, body: unknown): Promise<EmailKeyringChangeResponse> {
    const owner = await this.owner.ownerContext(ctx, AREA);
    await this.owner.requireOwnerPermission(ctx, owner, EMAIL_INTEGRATION_MANAGE);
    const input = parseBody(EmailKeyringKeyInputSchema, body);
    return this.serial(async () => {
      const fileKeys = await this.refresh();
      const before = await this.status(owner, fileKeys);
      this.requireStore(before);
      // An existing key is never replaced (and a damaged one is never silently superseded).
      if (before.state !== "missing") throw conflict("already_configured");
      // Encrypted records without any key: only their original key reads them.
      if (before.records.total > 0) throw conflict("orphaned_records");
      const made = this.newKey(input);
      const version = Math.max(0, ...fileKeys.map((k) => k.version)) + 1;
      const next: StoredKey[] = [
        ...fileKeys,
        {
          version,
          key: made.key,
          addedAt: new Date().toISOString(),
          origin: made.origin,
          withdrawnAt: null,
        },
      ];
      const check = buildEmailKeyring(process.env, next);
      if (check.error)
        throw conflict(check.info.state === "reused" ? "key_reused" : "invalid_key", "key");
      await this.write(next);
      this.apply(next);
      await this.owner.inOwnerContext(owner, (tx) =>
        this.audit(tx, ctx, owner, "owner.email_keyring_set_up", "SUCCESS", null, {
          version,
          origin: made.origin,
          reasonGiven: input.reason,
        }),
      );
      const fingerprint = keyFingerprint(made.key);
      return { status: await this.status(owner, next), rewrite: null, fingerprint };
    });
  }

  async rotate(ctx: RequestContext, body: unknown): Promise<EmailKeyringChangeResponse> {
    const owner = await this.owner.ownerContext(ctx, AREA);
    await this.owner.requireOwnerPermission(ctx, owner, EMAIL_INTEGRATION_MANAGE);
    const input = parseBody(EmailKeyringKeyInputSchema, body);
    return this.serial(async () => {
      const fileKeys = await this.refresh();
      const before = await this.status(owner, fileKeys);
      this.requireStore(before);
      if (!before.canRotate || !this.config.keyring) throw conflict("not_configured");
      const made = this.newKey(input);
      const version =
        Math.max(0, ...fileKeys.map((k) => k.version), ...this.config.keyring.keys.keys()) + 1;
      const next: StoredKey[] = [
        ...fileKeys,
        {
          version,
          key: made.key,
          addedAt: new Date().toISOString(),
          origin: made.origin,
          withdrawnAt: null,
        },
      ];
      const check = buildEmailKeyring(process.env, next);
      if (check.error || !check.keyring) {
        throw conflict(check.info.state === "reused" ? "key_reused" : "invalid_key", "key");
      }
      const previous = this.config.keyring.current;
      const target = check.keyring;
      // 1. the new version is written (the old file kept as its copy) and used at once; 2. every
      // record is re-encrypted with it. The old versions stay: nothing becomes unreadable.
      await this.write(next);
      this.apply(next);
      const rewrite = await this.rewriteAll(ctx, owner, target);
      await this.owner.inOwnerContext(owner, (tx) =>
        this.audit(
          tx,
          ctx,
          owner,
          "owner.email_keyring_rotated",
          rewrite.failed === 0 ? "SUCCESS" : "FAILURE",
          rewrite.failed === 0 ? null : "records_unreadable",
          {
            previousVersion: previous,
            version,
            origin: made.origin,
            ...rewrite,
            reasonGiven: input.reason,
          },
        ),
      );
      const fingerprint = keyFingerprint(made.key);
      return { status: await this.status(owner, next), rewrite, fingerprint };
    });
  }

  async reencrypt(ctx: RequestContext, body: unknown): Promise<EmailKeyringChangeResponse> {
    const owner = await this.owner.ownerContext(ctx, AREA);
    await this.owner.requireOwnerPermission(ctx, owner, EMAIL_INTEGRATION_MANAGE);
    const input = parseBody(EmailKeyringReasonInputSchema, body);
    return this.serial(async () => {
      const fileKeys = await this.refresh();
      const ring = this.config.keyring;
      if (!ring || this.config.keyringInfo.state !== "ready") throw conflict("not_configured");
      const rewrite = await this.rewriteAll(ctx, owner, ring);
      await this.owner.inOwnerContext(owner, (tx) =>
        this.audit(
          tx,
          ctx,
          owner,
          "owner.email_keyring_reencrypted",
          rewrite.failed === 0 ? "SUCCESS" : "FAILURE",
          rewrite.failed === 0 ? null : "records_unreadable",
          { version: ring.current, ...rewrite, reasonGiven: input.reason },
        ),
      );
      return { status: await this.status(owner, fileKeys), rewrite, fingerprint: null };
    });
  }

  async rollBack(ctx: RequestContext, body: unknown): Promise<EmailKeyringChangeResponse> {
    const owner = await this.owner.ownerContext(ctx, AREA);
    await this.owner.requireOwnerPermission(ctx, owner, EMAIL_INTEGRATION_MANAGE);
    const input = parseBody(EmailKeyringRollbackInputSchema, body);
    return this.serial(async () => {
      const fileKeys = await this.refresh();
      const before = await this.status(owner, fileKeys);
      this.requireStore(before);
      if (!before.canRollBack || before.current !== input.version) {
        throw conflict("nothing_to_roll_back", "version");
      }
      // 1. the version is withdrawn (kept in the file, still decrypting), so new secrets use the
      // previous version at once; 2. its records go back to the previous version.
      const now = new Date().toISOString();
      const next = fileKeys.map((k) =>
        k.version === input.version ? { ...k, withdrawnAt: now } : k,
      );
      const check = buildEmailKeyring(process.env, next);
      if (check.error || !check.keyring || check.keyring.current === input.version) {
        throw conflict("nothing_to_roll_back", "version");
      }
      const target = check.keyring;
      await this.write(next);
      this.apply(next);
      const rewrite = await this.rewriteAll(ctx, owner, target);
      await this.owner.inOwnerContext(owner, (tx) =>
        this.audit(
          tx,
          ctx,
          owner,
          "owner.email_keyring_rolled_back",
          rewrite.failed === 0 ? "SUCCESS" : "FAILURE",
          rewrite.failed === 0 ? null : "records_unreadable",
          {
            withdrawnVersion: input.version,
            version: target.current,
            ...rewrite,
            reasonGiven: input.reason,
          },
        ),
      );
      return { status: await this.status(owner, next), rewrite, fingerprint: null };
    });
  }
}
