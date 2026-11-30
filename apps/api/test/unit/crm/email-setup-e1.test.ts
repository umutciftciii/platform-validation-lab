/**
 * EMAIL-SETUP E1 (DP-368, ADR-032 D20): the parts of the central e-mail set-up that need no
 * database — which OAuth client applies (database over environment, a stored secret that does
 * not decrypt is never replaced by the environment's), the secret's provider binding and hint,
 * the live adapters rebuilt after a change, the diagnosis against recorded provider answers (a
 * fake `fetch`; no network), the reply's recipients (never empty for a sent e-mail), the Gmail
 * bulk flag and the staff-safe redirect check. Storing, the owner-only access, the protected
 * audit, the Inbox of unmatched e-mail and mailbox isolation run against the database in
 * leads.int.test.ts ("EMAIL-SETUP E1").
 */
import { describe, expect, it } from "vitest";
import {
  EmailIntegrationSaveInputSchema,
  EmailIntegrationsResponseSchema,
  CrmEmailPersonCreateInputSchema,
} from "@dream/contracts";
import { decryptSecret, parseKeyring } from "../../../src/iam/auth/secret-box.js";
import { loadEmailConfig, providerConfigured } from "../../../src/crm/email/config.js";
import { replyRecipients } from "../../../src/crm/email/email-send.service.js";
import {
  EmailIntegrationsService,
  localhostRedirectHost,
} from "../../../src/crm/email/email-integrations.service.js";
import { toStoreMessage } from "../../../src/crm/email/normalize.js";
import {
  DEFAULT_TENANT,
  EmailProviderClients,
  providerSecretAad,
  resolveClients,
  sealClientSecret,
  secretHint,
} from "../../../src/crm/email/provider-settings.js";
import { gmailMessage } from "../../../src/crm/email/providers/gmail.js";
import { createMailAdapters } from "../../../src/crm/email/providers/registry.js";
import type { StoredCredential } from "../../../src/crm/email/email-sql.js";

const KEY = Buffer.alloc(32, 7).toString("base64url");
const OTHER_KEY = Buffer.alloc(32, 9).toString("base64url");
const keyring = parseKeyring(`1:${KEY}`, "DP_EMAIL_ENC_KEYS");
const otherKeyring = parseKeyring(`1:${OTHER_KEY}`, "DP_EMAIL_ENC_KEYS");
/** Not credentials: placeholders made at run time (no literal for secret scanners). */
const ENV_SECRET = "e".repeat(20);
const DB_SECRET = ["d", "b"].join("").repeat(10) + "WXYZ";
const ADMIN = "https://admin.dream.test";
const env = (v: Record<string, string>) => ({ ...v }) as NodeJS.ProcessEnv;
const live = (more: Record<string, string> = {}) =>
  loadEmailConfig(
    env({
      DP_EMAIL_TRANSPORT: "live",
      DP_EMAIL_ENC_KEYS: `1:${KEY}`,
      ...more,
    }),
    ADMIN,
  );
const envGoogle = {
  DP_EMAIL_GOOGLE_CLIENT_ID: "env-google-id",
  DP_EMAIL_GOOGLE_CLIENT_SECRET: ENV_SECRET,
};

const stored = (over: Partial<StoredCredential> = {}): StoredCredential => ({
  provider: "GMAIL",
  clientId: "db-google-id.apps",
  ciphertext: sealClientSecret(keyring, over.provider ?? "GMAIL", DB_SECRET),
  tenant: null,
  version: 3,
  ...over,
});

describe("EMAIL-SETUP E1: which OAuth client applies", () => {
  it("uses the environment's client when nothing is stored (backwards compatible)", () => {
    const c = live(envGoogle);
    const r = resolveClients({ google: c.google, microsoft: c.microsoft }, [], keyring);
    expect(r.google).toEqual({ clientId: "env-google-id", clientSecret: ENV_SECRET });
    expect(r.microsoft).toBeNull();
    expect(r.resolution.GMAIL).toEqual({
      source: "environment",
      problems: [],
      storedVersion: null,
    });
    expect(r.resolution.MICROSOFT.source).toBe("none");
  });

  it("a stored client wins over the environment's, its secret decrypted here", () => {
    const c = live(envGoogle);
    const r = resolveClients({ google: c.google, microsoft: null }, [stored()], keyring);
    expect(r.google).toEqual({ clientId: "db-google-id.apps", clientSecret: DB_SECRET });
    expect(r.resolution.GMAIL).toEqual({ source: "database", problems: [], storedVersion: 3 });
  });

  it("a stored secret that does not decrypt is reported and never replaced by the environment", () => {
    const c = live(envGoogle);
    const r = resolveClients({ google: c.google, microsoft: null }, [stored()], otherKeyring);
    expect(r.google).toBeNull();
    expect(r.resolution.GMAIL.problems).toEqual(["secret_unreadable"]);
    const none = resolveClients({ google: c.google, microsoft: null }, [stored()], null);
    expect(none.google).toBeNull();
    expect(none.resolution.GMAIL.problems).toEqual(["keyring_missing"]);
  });

  it("the Microsoft tenant: stored, else the environment's, else organizations", () => {
    const ms = stored({
      provider: "MICROSOFT",
      clientId: "ms-app-id-123",
      tenant: "contoso.example",
    });
    const fromDb = resolveClients({ google: null, microsoft: null }, [ms], keyring);
    expect(fromDb.microsoft).toMatchObject({
      clientId: "ms-app-id-123",
      tenant: "contoso.example",
    });
    const envMs = { clientId: "env-ms-id-1", clientSecret: ENV_SECRET, tenant: "env-tenant" };
    const noTenant = resolveClients(
      { google: null, microsoft: envMs },
      [{ ...ms, tenant: null }],
      keyring,
    );
    expect(noTenant.microsoft?.tenant).toBe("env-tenant");
    const bare = resolveClients(
      { google: null, microsoft: null },
      [{ ...ms, tenant: null }],
      keyring,
    );
    expect(bare.microsoft?.tenant).toBe(DEFAULT_TENANT);
  });

  it("binds the stored secret to its provider and shows only its last four characters", () => {
    const sealed = sealClientSecret(keyring, "GMAIL", DB_SECRET);
    expect(sealed).not.toContain(DB_SECRET);
    expect(decryptSecret(keyring, sealed, providerSecretAad("GMAIL")).toString("utf8")).toBe(
      DB_SECRET,
    );
    expect(() => decryptSecret(keyring, sealed, providerSecretAad("MICROSOFT"))).toThrow();
    expect(secretHint(DB_SECRET)).toBe("…WXYZ");
    expect(secretHint(DB_SECRET)).not.toContain(DB_SECRET.slice(0, 8));
  });
});

describe("EMAIL-SETUP E1: the shared config and adapters follow a change", () => {
  it("re-reads the stored clients and rebuilds the live adapters (no network)", async () => {
    const config = live();
    const adapters = createMailAdapters(config);
    expect(adapters.get("GMAIL")).toBeNull();
    expect(providerConfigured(config, "GMAIL")).toBe(false);
    let rows: StoredCredential[] = [stored()];
    const prisma = {
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: async () =>
            rows.map((r) => ({
              provider: r.provider,
              client_id: r.clientId,
              secret_ciphertext: r.ciphertext,
              tenant: r.tenant,
              version: r.version,
            })),
        }),
    };
    const clients = new EmailProviderClients(prisma as never, config, adapters);
    await clients.ready(0);
    expect(providerConfigured(config, "GMAIL")).toBe(true);
    expect(adapters.get("GMAIL")).not.toBeNull();
    expect(clients.state("GMAIL").source).toBe("database");
    // Cached: a second call within the refresh time does not read again.
    rows = [];
    await clients.ready();
    expect(clients.state("GMAIL").source).toBe("database");
    // After a change in this instance it reads at once: removed → none (no environment client).
    clients.invalidate();
    await clients.ready();
    expect(clients.state("GMAIL").source).toBe("none");
    expect(adapters.get("GMAIL")).toBeNull();
    expect(providerConfigured(config, "GMAIL")).toBe(false);
  });

  it("reads nothing while the transport is off", async () => {
    const config = loadEmailConfig(env({ DP_EMAIL_TRANSPORT: "off" }), ADMIN);
    let reads = 0;
    const prisma = {
      $transaction: async () => {
        reads++;
        return [];
      },
    };
    const clients = new EmailProviderClients(prisma as never, config, createMailAdapters(config));
    await clients.ready(0);
    expect(reads).toBe(0);
  });
});

/** A fake `fetch` for the token endpoints. */
function tokenEndpoint(status: number, body: unknown) {
  const calls: { url: string; body: string }[] = [];
  const fetchImpl = async (url: string, init: RequestInit) => {
    calls.push({ url, body: String(init.body ?? "") });
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  };
  return { calls, fetchImpl };
}

function diagnosisService(config: ReturnType<typeof live>, fetchImpl: never) {
  const adapters = createMailAdapters(config, fetchImpl);
  const audits: Record<string, unknown>[] = [];
  const owner = {
    ownerContext: async () => ({ session: { userId: "owner-id" } }),
    requireOwnerPermission: async () => undefined,
    inOwnerContext: async (_o: unknown, fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        auditEvent: {
          createMany: async ({ data }: { data: Record<string, unknown>[] }) => {
            audits.push(...data);
          },
        },
      }),
    staffNames: async () => new Map(),
  };
  const clients = {
    ready: async () => undefined,
    state: () => ({ source: "environment", problems: [], storedVersion: null }),
    environmentConfigured: () => true,
  };
  const modules = { isEnabled: async () => true };
  const svc = new EmailIntegrationsService(
    owner as never,
    modules as never,
    clients as never,
    config,
    adapters,
  );
  return { svc, audits };
}

const ctx = { requestId: "req-1", cookies: new Map() } as never;

describe("EMAIL-SETUP E1: diagnosis (recorded provider answers)", () => {
  it("an invented code refused with invalid_grant means the client is accepted", async () => {
    const t = tokenEndpoint(400, { error: "invalid_grant" });
    const { svc, audits } = diagnosisService(live(envGoogle), t.fetchImpl as never);
    const d = await svc.diagnose(ctx, "gmail");
    expect(d.checks.find((c) => c.check === "provider")).toEqual({
      check: "provider",
      outcome: "pass",
      code: "client_accepted",
    });
    expect(d.checks.find((c) => c.check === "client")?.code).toBe("environment");
    expect(d.ok).toBe(true);
    // One token call, with an invented code; nothing else.
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0]?.body).toContain("code=dp-diagnosis-");
    // Audited without any value.
    expect(audits[0]?.["action"]).toBe("owner.email_provider_diagnosed");
    expect(JSON.stringify(audits)).not.toContain(ENV_SECRET);
    expect(JSON.stringify(audits)).not.toContain("env-google-id");
  });

  it("invalid_client and redirect_uri_mismatch fail; an unreachable provider fails", async () => {
    const bad = tokenEndpoint(401, { error: "invalid_client" });
    const d1 = await diagnosisService(live(envGoogle), bad.fetchImpl as never).svc.diagnose(
      ctx,
      "GMAIL",
    );
    expect(d1.checks.find((c) => c.check === "provider")?.code).toBe("invalid_client");
    expect(d1.ok).toBe(false);
    const mismatch = tokenEndpoint(400, { error: "redirect_uri_mismatch" });
    const d2 = await diagnosisService(live(envGoogle), mismatch.fetchImpl as never).svc.diagnose(
      ctx,
      "GMAIL",
    );
    expect(d2.checks.find((c) => c.check === "provider")?.code).toBe("redirect_uri_mismatch");
    const down = async () => {
      throw new TypeError("fetch failed");
    };
    const d3 = await diagnosisService(live(envGoogle), down as never).svc.diagnose(ctx, "GMAIL");
    expect(d3.checks.find((c) => c.check === "provider")?.outcome).toBe("fail");
  });

  it("flags a *.localhost redirect for Google and skips the provider without a client", async () => {
    const config = loadEmailConfig(
      env({
        DP_EMAIL_TRANSPORT: "live",
        DP_EMAIL_ENC_KEYS: `1:${KEY}`,
        DP_EMAIL_REDIRECT_BASE_URL: "",
      }),
      "https://admin.localhost:3114",
    );
    const t = tokenEndpoint(400, { error: "invalid_grant" });
    const d = await diagnosisService(config, t.fetchImpl as never).svc.diagnose(ctx, "GMAIL");
    expect(d.checks.find((c) => c.check === "redirect")?.code).toBe("google_localhost");
    expect(d.checks.find((c) => c.check === "client")?.code).toBe("not_configured");
    expect(d.checks.find((c) => c.check === "provider")?.outcome).toBe("skipped");
    expect(t.calls).toHaveLength(0);
    expect(localhostRedirectHost("https://admin.localhost:3114/crm/email/callback")).toBe(
      "admin.localhost",
    );
    expect(localhostRedirectHost("https://localhost:3114/crm/email/callback")).toBeNull();
  });

  it("answers 404 for an unknown provider", async () => {
    const { svc } = diagnosisService(live(envGoogle), tokenEndpoint(400, {}).fetchImpl as never);
    await expect(svc.diagnose(ctx, "yahoo")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("EMAIL-SETUP E1: the owner's inputs", () => {
  it("validates the save input (printable values, a reason, Microsoft tenant format)", () => {
    const ok = EmailIntegrationSaveInputSchema.safeParse({
      clientId: "abc-123456.apps",
      clientSecret: "s3cret-value",
      version: null,
      reason: "First set-up",
    });
    expect(ok.success).toBe(true);
    expect(
      EmailIntegrationSaveInputSchema.safeParse({
        clientId: "has spaces in it",
        version: null,
        reason: "x y z",
      }).success,
    ).toBe(false);
    expect(
      EmailIntegrationSaveInputSchema.safeParse({ clientId: "abc-123456", version: 1, reason: "" })
        .success,
    ).toBe(false);
    expect(
      EmailIntegrationSaveInputSchema.safeParse({
        clientId: "abc-123456",
        tenant: "bad tenant!",
        version: 1,
        reason: "abc",
      }).success,
    ).toBe(false);
  });

  it("the owner's page never carries a secret field", () => {
    const shape = Object.keys(EmailIntegrationsResponseSchema.shape.providers.element.shape);
    expect(shape).not.toContain("clientSecret");
    const storedShape = Object.keys(
      EmailIntegrationsResponseSchema.shape.providers.element.shape.stored.unwrap().shape,
    );
    expect(storedShape).toEqual([
      "clientId",
      "secretHint",
      "tenant",
      "updatedAt",
      "updatedBy",
      "version",
    ]);
  });

  it("a new person from an e-mail needs a first or last name", () => {
    expect(CrmEmailPersonCreateInputSchema.safeParse({}).success).toBe(false);
    expect(CrmEmailPersonCreateInputSchema.safeParse({ lastName: "Kaya" }).success).toBe(true);
  });
});

describe("EMAIL-SETUP E1: who a reply goes to", () => {
  const own = new Set(["sales@dream.test"]);
  it("a received e-mail: its sender; reply all adds the others, never the caller", () => {
    const m = {
      fromAddress: "mira@acme.example",
      toAddresses: ["sales@dream.test", "lab@acme.example"],
      ccAddresses: ["boss@acme.example"],
    };
    expect(replyRecipients(m, false, own, false)).toEqual({
      to: ["mira@acme.example"],
      cc: [],
      choices: [],
    });
    expect(replyRecipients(m, false, own, true)).toEqual({
      to: ["mira@acme.example"],
      cc: ["lab@acme.example", "boss@acme.example"],
      choices: [],
    });
  });

  it("a sent e-mail: its recipients (Cc when To holds only the caller)", () => {
    const m = {
      fromAddress: "sales@dream.test",
      toAddresses: ["mira@acme.example"],
      ccAddresses: [],
    };
    expect(replyRecipients(m, true, own, false).to).toEqual(["mira@acme.example"]);
    expect(
      replyRecipients(
        {
          fromAddress: "sales@dream.test",
          toAddresses: ["sales@dream.test"],
          ccAddresses: ["x@acme.example"],
        },
        true,
        own,
        false,
      ).to,
    ).toEqual(["x@acme.example"]);
  });

  it("an e-mail sent to oneself: nothing is guessed — To stays empty and the author chooses (DP-393)", () => {
    const self = {
      fromAddress: "sales@dream.test",
      toAddresses: ["sales@dream.test"],
      ccAddresses: [],
    };
    expect(replyRecipients(self, true, own, false)).toEqual({
      to: [],
      cc: [],
      choices: [{ address: "sales@dream.test", own: true }],
    });
    // Received from oneself (no SENT label): the sender is the only participant.
    expect(replyRecipients(self, false, own, false)).toEqual({
      to: [],
      cc: [],
      choices: [{ address: "sales@dream.test", own: true }],
    });
  });
});

describe("EMAIL-SETUP E1: provider-classified bulk mail", () => {
  const raw = (labels: string[]) => ({
    id: "m1",
    threadId: "t1",
    labelIds: labels,
    internalDate: String(Date.parse("2026-11-30T10:00:00Z")),
    payload: {
      mimeType: "text/plain",
      headers: [
        { name: "From", value: "news@shop.example" },
        { name: "To", value: "sales@dream.test" },
        { name: "Subject", value: "Offer" },
      ],
      body: { data: Buffer.from("Hi").toString("base64url") },
    },
  });
  it("marks Gmail promotions and social as bulk; the inbox and updates are not", () => {
    const flag = (labels: string[]) =>
      toStoreMessage(gmailMessage(raw(labels) as never)!, "sales@dream.test")?.bulk;
    expect(flag(["INBOX", "CATEGORY_PROMOTIONS"])).toBe(true);
    expect(flag(["INBOX", "CATEGORY_SOCIAL"])).toBe(true);
    expect(flag(["INBOX", "CATEGORY_UPDATES"])).toBe(false);
    expect(flag(["INBOX"])).toBe(false);
  });
});
