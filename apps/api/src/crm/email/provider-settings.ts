/**
 * EMAIL-SETUP E1 (DP-368, ADR-032 D20): the platform's OAuth clients of the e-mail integration,
 * from the database (System administration → E-mail integrations) or the environment.
 *
 * Precedence, per provider:
 *   1. a stored setting (migration email_setup_e1, "EmailProviderSetting" with a client): its
 *      client id, the secret decrypted here with DP_EMAIL_ENC_KEYS (additional data bound to the
 *      provider) and, for Microsoft, its tenant (else the environment's, else "organizations");
 *   2. else the environment's DP_EMAIL_GOOGLE_* / DP_EMAIL_MICROSOFT_* (CRM-6/R3, unchanged);
 *   3. else none ("not configured").
 * A stored secret that does not decrypt (key rotated away) makes the provider NOT configured and
 * is reported (`secret_unreadable`); it never falls back to the environment silently, so the
 * owner sees which client is in use.
 *
 * The effective clients are written into the shared EmailConfig (`google`, `microsoft`) and the
 * live adapters are rebuilt, so every reader (connect, callback, sync, send, overview) keeps using
 * `providerConfigured(config, …)` and `adapters.get(…)`. They are re-read at most every
 * REFRESH_MS (other API instances pick up a change within that time) and at once after a change
 * in this instance. Transport `off`, or a deployment-level problem: nothing is read (unusable).
 */
import { Inject, Injectable, Logger } from "@nestjs/common";
import type { CrmMailboxProvider, CrmOAuthMailboxProvider } from "@dream/contracts";
import { PrismaService } from "../../prisma/prisma.service.js";
import { decryptSecret, encryptSecret, type Keyring } from "../../iam/auth/secret-box.js";
import type { EmailConfig, OAuthClient } from "./config.js";
import { sqlProviderCredentials, type StoredCredential } from "./email-sql.js";
import { EMAIL_CONFIG, MAIL_ADAPTERS, type MailAdapters } from "./providers/registry.js";

export const REFRESH_MS = 30_000;
export const DEFAULT_TENANT = "organizations";

export type ClientSource = "database" | "environment" | "none";
export type ClientProblem = "secret_unreadable" | "keyring_missing";

export interface ProviderResolution {
  source: ClientSource;
  problems: ClientProblem[];
  /** The stored client's version (null: none stored). */
  storedVersion: number | null;
}

/** Binds a stored client secret to its provider. */
export function providerSecretAad(provider: CrmMailboxProvider): string {
  return `email-provider|${provider}`;
}

export function sealClientSecret(
  keyring: Keyring,
  provider: CrmMailboxProvider,
  secret: string,
): string {
  return encryptSecret(keyring, Buffer.from(secret, "utf8"), providerSecretAad(provider));
}

/** "…" and the last four characters (what the owner's page shows of a stored secret). */
export function secretHint(secret: string): string {
  return `…${secret.slice(-4)}`;
}

// --- resolution ------------------------------------------------------------------------------------

/**
 * The effective clients from the stored credentials and the environment's (pure; tested). The
 * Microsoft tenant: the stored one, else the environment's, else "organizations".
 */
export function resolveClients(
  env: { google: OAuthClient | null; microsoft: (OAuthClient & { tenant: string }) | null },
  stored: readonly StoredCredential[],
  keyring: Keyring | null,
): {
  google: OAuthClient | null;
  microsoft: (OAuthClient & { tenant: string }) | null;
  resolution: Record<CrmOAuthMailboxProvider, ProviderResolution>;
} {
  const pick = (provider: CrmMailboxProvider, fromEnv: OAuthClient | null) => {
    const row = stored.find((s) => s.provider === provider);
    if (!row) {
      return {
        client: fromEnv,
        res: {
          source: fromEnv ? "environment" : "none",
          problems: [],
          storedVersion: null,
        } as ProviderResolution,
        tenant: null as string | null,
      };
    }
    if (!keyring) {
      return {
        client: null,
        res: {
          source: "database",
          problems: ["keyring_missing"],
          storedVersion: row.version,
        } as ProviderResolution,
        tenant: row.tenant,
      };
    }
    try {
      const secret = decryptSecret(keyring, row.ciphertext, providerSecretAad(provider)).toString(
        "utf8",
      );
      return {
        client: { clientId: row.clientId, clientSecret: secret },
        res: { source: "database", problems: [], storedVersion: row.version } as ProviderResolution,
        tenant: row.tenant,
      };
    } catch {
      return {
        client: null,
        res: {
          source: "database",
          problems: ["secret_unreadable"],
          storedVersion: row.version,
        } as ProviderResolution,
        tenant: row.tenant,
      };
    }
  };
  const g = pick("GMAIL", env.google);
  const m = pick("MICROSOFT", env.microsoft);
  const tenant =
    m.res.source === "database"
      ? m.tenant || env.microsoft?.tenant || DEFAULT_TENANT
      : env.microsoft?.tenant || DEFAULT_TENANT;
  return {
    google: g.client,
    microsoft: m.client ? { ...m.client, tenant } : null,
    resolution: { GMAIL: g.res, MICROSOFT: m.res },
  };
}

@Injectable()
export class EmailProviderClients {
  private readonly logger = new Logger("EmailProviderClients");
  /** The environment's clients as loaded at start-up (the fall-back). */
  private readonly env: {
    google: OAuthClient | null;
    microsoft: (OAuthClient & { tenant: string }) | null;
  };
  private loadedAt = Number.NEGATIVE_INFINITY;
  private loading: Promise<void> | null = null;
  private resolution: Record<CrmOAuthMailboxProvider, ProviderResolution>;

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(EMAIL_CONFIG) private readonly config: EmailConfig,
    @Inject(MAIL_ADAPTERS) private readonly adapters: MailAdapters,
  ) {
    this.env = { google: config.google, microsoft: config.microsoft };
    const fromEnv = (c: OAuthClient | null): ProviderResolution => ({
      source: c ? "environment" : "none",
      problems: [],
      storedVersion: null,
    });
    this.resolution = { GMAIL: fromEnv(config.google), MICROSOFT: fromEnv(config.microsoft) };
  }

  /** Whether the stored settings matter here (an unusable deployment reads nothing). */
  private get applies(): boolean {
    return this.config.transport !== "off" && this.config.problems.length === 0;
  }

  /** The environment's client of a provider is complete (values never leave this class). */
  environmentConfigured(provider: CrmMailboxProvider): boolean {
    return provider === "GMAIL" ? this.env.google !== null : this.env.microsoft !== null;
  }

  /** Where each provider's client comes from now (after `ready`). */
  state(provider: CrmMailboxProvider): ProviderResolution {
    // EMAIL-SETUP E2: IMAP has no platform application (nothing to resolve).
    if (provider === "IMAP") return { source: "none", problems: [], storedVersion: null };
    return this.resolution[provider];
  }

  /** The effective clients, re-read when older than `maxAgeMs` (0: now). Never throws. */
  async ready(maxAgeMs = REFRESH_MS): Promise<void> {
    if (!this.applies) return;
    if (Date.now() - this.loadedAt < maxAgeMs) return;
    if (!this.loading) {
      this.loading = this.load().finally(() => {
        this.loading = null;
      });
    }
    await this.loading;
  }

  /** After a change in this instance: the next `ready` reads again. */
  invalidate(): void {
    this.loadedAt = Number.NEGATIVE_INFINITY;
  }

  private async load(): Promise<void> {
    let stored: StoredCredential[];
    try {
      stored = await this.prisma.$transaction((tx) => sqlProviderCredentials(tx), {
        timeout: 10_000,
      });
    } catch (error) {
      // Keep the last known clients; try again on the next call.
      this.logger.error(`credentials read failed: ${(error as Error).name ?? "Error"}`);
      return;
    }
    const r = resolveClients(this.env, stored, this.config.keyring);
    this.config.google = r.google;
    this.config.microsoft = r.microsoft;
    this.resolution = r.resolution;
    this.adapters.reload(this.config);
    this.loadedAt = Date.now();
  }
}
