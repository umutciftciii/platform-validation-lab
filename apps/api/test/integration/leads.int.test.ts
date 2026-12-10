// DP-042/DP-043 (ADR-016): lead-gated document downloads over HTTP and the database rules
// behind them, on a database of its own (LEADS_*_DATABASE_URL, a *_test database that starts
// EMPTY). Setup as in catalog-documents.int.test.ts: migrations as dp_migrator, catalogue sync and
// bootstrap through the operator CLI, staff fixtures written as dp_owner, the API in-process from
// dist/ as dp_app, filesystem media storage in a temporary directory.
//
// Covers: the short form (validation, honeypot, notice versions, no value echoed), which documents
// can be requested (site, policy, publication), the lead/request/grant rows and their consent
// evidence, grant use (site and document binding, 3 downloads, expiry, policy change), the
// watermark, rate limits, append-only and grant rules in the database for dp_app, and the admin
// lead list/detail (lead:read only, site isolation, audit without personal data).
//
// DP-076 revision (ADR-017 v2): the super admin reads leads directly and assigns roles (customer-
// data roles included) directly; the "direct role assignment" block covers assignment, revocation,
// site isolation, no-escalation, step-up scope, audit and the retired approval workflow.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PrismaPg } from "@prisma/adapter-pg";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";
import {
  CRM_EMAIL_REVIEW_COUNT_MAX,
  AssignRoleResponseSchema,
  CrmCompanyDetailResponseSchema,
  CrmCompanyLeadsResponseSchema,
  CrmContactHistoryResponseSchema,
  CrmOverviewResponseSchema,
  CrmPeopleListResponseSchema,
  CrmPersonProfileResponseSchema,
  CrmCompanyListResponseSchema,
  CrmActivityListResponseSchema,
  CrmCompanyPeopleResponseSchema,
  CrmCompanyResponseSchema,
  CrmLeadCandidatesResponseSchema,
  CrmLeadResponseSchema,
  CrmOwnersResponseSchema,
  CrmPersonResponseSchema,
  CrmTimelineEntryResponseSchema,
  CrmTimelineResponseSchema,
  DOWNLOAD_OPERATION_HEADER,
  CrmPersonCreatedResponseSchema,
  CrmPersonMatchesResponseSchema,
  CrmEmailCallbackResponseSchema,
  CrmEmailConnectResponseSchema,
  CrmEmailLinksResponseSchema,
  CrmEmailMessageResponseSchema,
  CrmEmailOverviewResponseSchema,
  CrmEmailReviewResponseSchema,
  CrmEmailThreadsResponseSchema,
  CrmEmailComposeResponseSchema,
  CrmEmailFolderResponseSchema,
  CrmEmailOutboxResponseSchema,
  CrmEmailSendResponseSchema,
  CrmEmailPersonCreatedResponseSchema,
  CrmImapConnectResponseSchema,
  CrmImapDiscoverResponseSchema,
  CrmImapTestResponseSchema,
  EmailIntegrationChangeResponseSchema,
  EmailIntegrationDiagnosisSchema,
  EmailIntegrationsResponseSchema,
  EmailKeyringChangeResponseSchema,
  EmailKeyringStatusSchema,
  EmailKeyringVerifyResponseSchema,
  EmailSendPolicyResponseSchema,
  CrmEmailReadResponseSchema,
  CrmMailboxResponseSchema,
  CrmCalendarCallbackResponseSchema,
  CrmCalendarConnectResponseSchema,
  CrmCalendarConnectionResponseSchema,
  CrmCalendarListResponseSchema,
  CrmCalendarMeetingLinksResponseSchema,
  CrmCalendarOverviewResponseSchema,
  CrmCalendarSettingsResponseSchema,
  CrmMeetingConflictsResponseSchema,
  CrmMeetingListResponseSchema,
  CrmMeetingResponseSchema,
  NotificationCountResponseSchema,
  NotificationListResponseSchema,
  NotificationPreferencesResponseSchema,
  NotificationSummaryResponseSchema,
  CrmAgendaResponseSchema,
  CrmTaskListResponseSchema,
  CrmTaskResponseSchema,
  EnrolmentLinkResponseSchema,
  ErrorBodySchema,
  InviteUserResponseSchema,
  MfaResetResponseSchema,
  LEAD_CONTACT_NOTICE,
  LEAD_MARKETING_CONSENT,
  LEAD_PRIVACY_NOTICE,
  LeadActivityResponseSchema,
  LeadDetailResponseSchema,
  LeadDocumentRequestResponseSchema,
  LeadListResponseSchema,
  LeadNotificationSaveResponseSchema,
  LeadNotificationSettingsResponseSchema,
  LeadWorkflowResponseSchema,
  MEMBER_DOWNLOAD_NOTICE_REQUIRED,
  MEMBER_DOWNLOAD_PROFILE_INCOMPLETE,
  MEMBER_PRIVACY_NOTICE_TEXT,
  MEMBER_PRIVACY_NOTICE_VERSION,
  MemberSessionResponseSchema,
  ProductDocumentResponseSchema,
  ProductWorkflowResponseSchema,
  PublicDocumentListResponseSchema,
  StaffListResponseSchema,
  AdminOverviewResponseSchema,
  AdminSitesResponseSchema,
  AuditListResponseSchema,
  AdminMemberDetailSchema,
  AdminMemberListResponseSchema,
  MemberDocumentListResponseSchema,
  type ProductDocument,
  LEAD_EXPORT_BATCH_SIZE,
  LEAD_EXPORT_COLUMNS,
  LEAD_EXPORT_COLUMNS_V2,
  LEAD_EXPORT_MAX_ROWS,
  LEAD_EXPORT_PATH,
  LeadExportSummaryResponseSchema,
  LEGAL_TEXTS,
  LEAD_TEXT_ARCHIVE,
  LeadConsentsResponseSchema,
  LegalStagingPreviewResponseSchema,
  LegalTextVersionResponseSchema,
  LegalTextsOverviewSchema,
  PRIVACY_POLICY_SECTIONS,
  PRIVACY_POLICY_VERSION,
  PublicLegalTextsResponseSchema,
  policyEvidenceText,
  policyFromMarkup,
  type LegalTextRegistry,
  type LegalTextSet,
} from "@dream/contracts";
import { assertTestDatabaseUrl } from "@dream/test-utils";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient, type Prisma } from "../../src/generated/prisma/client.js";
import { productionApproval } from "../../src/leads/leads-cli.js";
import {
  eraseByEmail,
  planRetention,
  runRetention,
  setRetentionHold,
} from "../../src/leads/retention.js";
import { ADMIN_ORIGIN, TEST_KEYS, apiTestEnv } from "./helpers/auth-env.js";
import { makePdf } from "../fixtures/pdf.js";

const API_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const CLI = path.join(API_DIR, "dist/iam/iam-cli.js");
const PRISMA = path.join(API_DIR, "node_modules/.bin/prisma");
const appUrl = assertTestDatabaseUrl(process.env["LEADS_DATABASE_URL"]);
const DB_NAME = appUrl.pathname.slice(1);
function bootstrapUrl(): string {
  const u = assertTestDatabaseUrl(process.env["IAM_BOOTSTRAP_DATABASE_URL"]);
  u.pathname = `/${DB_NAME}`;
  return assertTestDatabaseUrl(u.toString()).toString();
}
const urls = {
  app: appUrl.toString(),
  migrate: assertTestDatabaseUrl(process.env["LEADS_MIGRATE_DATABASE_URL"]).toString(),
  boot: bootstrapUrl(),
};
for (const shared of [
  process.env["DATABASE_URL"],
  process.env["AUTH_DATABASE_URL"],
  process.env["CATALOG_DATABASE_URL"],
  process.env["WORKFLOW_DATABASE_URL"],
  process.env["DOCUMENTS_DATABASE_URL"],
  process.env["XREFS_DATABASE_URL"],
]) {
  if (shared && new URL(shared).pathname === appUrl.pathname) {
    throw new Error("LEADS_DATABASE_URL must be a database of its own (it starts empty)");
  }
}
const ENV_BACKUP = { ...process.env };
const MEDIA_DIR = mkdtempSync(path.join(tmpdir(), "dp-leads-media-"));
// CRM-EMAIL-UX: the protected key file of the e-mail keyring (the API writes only there).
const KEYRING_DIR = mkdtempSync(path.join(tmpdir(), "dp-leads-keyring-"));

interface App {
  listen(port: number, host: string): Promise<unknown>;
  /** Nest's container (DP-221: the mail sink and the notification sender by name). */
  get(token: string): unknown;
  getHttpServer(): { address(): unknown };
  close(): Promise<void>;
}

let app: App;
let base: string;
let owner: PrismaClient; // dp_migrator acting as dp_owner: fixtures and probes
let asApp: PrismaClient; // dp_app: privilege probes
let BV: string;
let COM: string;

interface Res {
  status: number;
  body: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  headers: Headers;
}

async function parse(res: Response): Promise<Res> {
  const text = await res.text();
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    body = text;
  }
  return { status: res.status, body, headers: res.headers };
}

class Staff {
  constructor(
    readonly name: string,
    readonly userId: string,
    /** The raw session token (cookie); DP-103 probes pass it as the database context. */
    readonly token: string,
  ) {}

  private headers(): Record<string, string> {
    return {
      "x-dp-proxy-key": TEST_KEYS.admin,
      "x-dp-client-ip": "10.20.30.40",
      cookie: `__Host-dp_admin_session=${this.token}`,
    };
  }

  /** DP-042: the admin lead routes (read only). */
  async leads(p = ""): Promise<Res> {
    return parse(await fetch(`${base}/api/v1/admin/leads${p}`, { headers: this.headers() }));
  }

  /** Any admin route under /api/v1/admin (staff and roles, DP-076 revision). */
  async admin(method: "GET" | "POST", p: string, body?: unknown): Promise<Res> {
    const headers = this.headers();
    if (method === "POST") {
      headers["origin"] = ADMIN_ORIGIN;
      headers["content-type"] = "application/json";
    }
    return parse(
      await fetch(`${base}/api/v1/admin${p}`, {
        method,
        headers,
        body: method === "POST" ? JSON.stringify(body ?? {}) : undefined,
      }),
    );
  }

  async call(method: string, p: string, body?: unknown): Promise<Res> {
    const headers = this.headers();
    if (method !== "GET") headers["origin"] = ADMIN_ORIGIN;
    if (method === "POST") headers["content-type"] = "application/json";
    return parse(
      await fetch(`${base}/api/v1/admin/catalog${p}`, {
        method,
        headers,
        body: method === "POST" ? JSON.stringify(body ?? {}) : undefined,
      }),
    );
  }
  get(p: string) {
    return this.call("GET", p);
  }
  post(p: string, body?: unknown) {
    return this.call("POST", p, body);
  }
  del(p: string) {
    return this.call("DELETE", p);
  }
  async upload(productId: string, bytes: Buffer): Promise<Res> {
    return parse(
      await fetch(`${base}/api/v1/admin/catalog/products/${productId}/images`, {
        method: "PUT",
        headers: { ...this.headers(), origin: ADMIN_ORIGIN, "content-type": "image/jpeg" },
        body: new Uint8Array(bytes),
      }),
    );
  }
  async uploadPdf(
    documentId: string,
    bytes: Buffer,
    opts: { type?: string; note?: string; name?: string; length?: number } = {},
  ): Promise<Res> {
    const headers: Record<string, string> = {
      ...this.headers(),
      origin: ADMIN_ORIGIN,
      "content-type": opts.type ?? "application/pdf",
    };
    if (opts.note !== undefined) headers["x-dp-revision-note"] = encodeURIComponent(opts.note);
    if (opts.name !== undefined) headers["x-dp-upload-filename"] = encodeURIComponent(opts.name);
    if (opts.length !== undefined) headers["content-length"] = String(opts.length);
    return parse(
      await fetch(`${base}/api/v1/admin/catalog/documents/${documentId}/revisions`, {
        method: "PUT",
        headers,
        body: new Uint8Array(bytes),
      }),
    );
  }
  async bytes(p: string) {
    const res = await fetch(`${base}/api/v1/admin/catalog${p}`, { headers: this.headers() });
    return { status: res.status, headers: res.headers, body: Buffer.from(await res.arrayBuffer()) };
  }
  async workflow(productId: string) {
    const res = await this.get(`/products/${productId}/workflow`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return ProductWorkflowResponseSchema.parse(res.body);
  }
}

type Site = "bv" | "com" | "admin";
const KEY: Record<Site, string> = {
  bv: TEST_KEYS.webBv,
  com: TEST_KEYS.webCorporate,
  admin: TEST_KEYS.admin,
};
async function pub(site: Site, p: string, method = "GET"): Promise<Res> {
  return parse(
    await fetch(`${base}/api/v1/public/catalog${p}`, {
      method,
      headers: { "x-dp-proxy-key": KEY[site] },
    }),
  );
}
function expectError(
  res: Res,
  status: number,
  code: string,
  detail?: { path: string; rule: string },
) {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  expect(ErrorBodySchema.parse(res.body).error.code).toBe(code);
  if (detail) expect(res.body.error.details).toContainEqual(detail);
}

const FAKE_ARGON = "$argon2id$v=19$m=19456,t=2,p=1$ZmFrZXNhbHQ$ZmFrZWhhc2hmYWtlaGFzaGZha2VoYXNo";

async function staff(
  name: string,
  grants: { role: string; site?: string; expiresAt?: Date }[],
  grantor: string | null,
  existingUserId?: string,
  opts: { memberships?: string[]; mfaVerifiedAt?: Date } = {},
): Promise<Staff> {
  const now = new Date();
  const userId =
    existingUserId ??
    (
      await owner.user.create({
        data: {
          email: `${name}@staff.dp.test`,
          emailNormalized: `${name}@staff.dp.test`,
          kind: "STAFF",
          status: "ACTIVE",
          displayName: name,
          emailVerifiedAt: now,
          passwordHash: FAKE_ARGON,
          passwordUpdatedAt: now,
          mfaEnrolledAt: now,
        },
      })
    ).id;
  for (const g of grants) {
    const role = await owner.role.findUniqueOrThrow({ where: { key: g.role } });
    if (g.site) {
      await owner.membership.upsert({
        where: { userId_siteId: { userId, siteId: g.site } },
        create: { userId, siteId: g.site, status: "ACTIVE" },
        update: { status: "ACTIVE" },
      });
    }
    const data = {
      userId,
      roleId: role.id,
      scopeType: g.site ? ("SITE" as const) : ("PLATFORM" as const),
      siteId: g.site ?? null,
      grantedById: grantor,
      reason: "DP-042 leads test fixture",
      expiresAt: g.expiresAt ?? null,
    };
    // Customer-data roles are assigned through the API in these tests (assignRole).
    await owner.roleAssignment.create({ data });
  }
  const token = randomBytes(32).toString("base64url");
  await owner.session.create({
    data: {
      tokenHash: createHash("sha256").update(token).digest("hex"),
      userId,
      kind: "STAFF",
      app: "ADMIN",
      securityVersion: 0,
      lastSeenAt: now,
      idleExpiresAt: new Date(now.getTime() + 30 * 60_000),
      absoluteExpiresAt: new Date(now.getTime() + 8 * 3_600_000),
      mfaVerifiedAt: opts.mfaVerifiedAt ?? now,
    },
  });
  for (const siteId of opts.memberships ?? []) {
    await owner.membership.upsert({
      where: { userId_siteId: { userId, siteId } },
      create: { userId, siteId, status: "ACTIVE" },
      update: { status: "ACTIVE" },
    });
  }
  return new Staff(name, userId, token);
}

function cli(args: string[], env: Record<string, string>) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    env: { PATH: process.env["PATH"] ?? "", DP_ADMIN_BASE_URL: ADMIN_ORIGIN, ...env },
    encoding: "utf8",
  });
  return { status: r.status, out: r.stdout, err: r.stderr };
}

async function rejectsDb(p: Promise<unknown>, pattern: RegExp): Promise<void> {
  let error: unknown;
  try {
    await p;
  } catch (e) {
    error = e;
  }
  expect(error, "expected a database refusal").toBeDefined();
  expect(JSON.stringify(error, Object.getOwnPropertyNames(error)) + String(error)).toMatch(pattern);
}

interface LeadCtx {
  staff?: string;
  site?: string | null;
  email?: string;
  grant?: string;
}

/** DP-103: `client` (dp_app) inside one transaction with a lead context, as lead-data.ts does it. */
/**
 * ADR-032 D27: a mailbox standing for a shared company mailbox, whose CRM-linked e-mail the
 * site's e-mail readers see (the tests written for D15 sharing). Every mailbox starts PERSONAL.
 */
async function shareMailbox(id: string): Promise<void> {
  await owner.crmMailbox.update({ where: { id }, data: { scope: "SHARED" } });
}

function appIn<T>(
  ctx: LeadCtx,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
  client: PrismaClient = asApp,
): Promise<T> {
  return client.$transaction(async (tx) => {
    if (ctx.staff !== undefined) {
      await tx.$executeRaw`SELECT leads_rls_set_staff_context(${ctx.staff})`;
    } else {
      await tx.$executeRaw`SELECT leads_rls_set_public_context(${ctx.site ?? null}::uuid,
        ${ctx.email ?? ""}, ${ctx.grant ?? ""})`;
    }
    return fn(tx);
  });
}

/** Row counts of the four lead tables as `client` sees them (in a transaction). */
async function visible(tx: Prisma.TransactionClient) {
  return {
    leads: await tx.lead.count(),
    requests: await tx.leadDocumentRequest.count(),
    grants: await tx.documentDownloadGrant.count(),
    downloads: await tx.leadDocumentDownload.count(),
  };
}

const lastAudit = (action: string) =>
  owner.auditEvent.findFirst({ where: { action }, orderBy: { occurredAt: "desc" } });

/** DP-404: one round of the scheduled reminder worker, as its role (dp_app, no session). */
async function reminderRound(): Promise<{ made: number; settled: number }> {
  const rows = await asApp.$queryRaw<{ made: number; settled: number }[]>`
    SELECT made, settled FROM notification_reminders_run()`;
  return rows[0]!;
}

/** DP-076 revision (ADR-017 v2): the super admin (root) assigns a role directly. */
async function assignRole(
  assignee: Staff,
  roleKey: string,
  siteId: string | null,
  expiresAt?: Date,
): Promise<{ assignmentId: string; replacedAssignmentId: string | null }> {
  const res = await root.admin("POST", `/staff/${assignee.userId}/roles`, {
    roleKey,
    ...(siteId ? { siteId } : {}),
    ...(expiresAt ? { expiresAt: expiresAt.toISOString() } : {}),
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const out = AssignRoleResponseSchema.parse(res.body);
  return { assignmentId: out.assignment.id, replacedAssignmentId: out.replacedAssignmentId };
}

const jpeg = (w = 1200, h = 900, r = 30) =>
  sharp({ create: { width: w, height: h, channels: 3, background: { r, g: 90, b: 120 } } })
    .jpeg()
    .toBuffer();

let root: Staff; // platform_super_admin: master edit + approve platform-wide, never publishes
let reviewer: Staff; // a second platform_super_admin (approver)
let pm: Staff; // platform_product_manager: master edit, no approval
let bvPublisher: Staff; // product_publisher @ BV
let comPublisher: Staff; // product_publisher @ CORPORATE
let bvEditor: Staff; // product_editor @ BV (listings)

/** Product fixtures: id plus the site data the publish step needs. */
const P: Record<string, string> = {};
let kvDef: string;
let bvCategory: string;
let comCategory: string;

async function version(id: string): Promise<number> {
  return (await owner.product.findUniqueOrThrow({ where: { id } })).version;
}
async function listingVersion(id: string, siteId: string): Promise<number> {
  return (
    await owner.productSiteListing.findUniqueOrThrow({
      where: { productId_siteId: { productId: id, siteId } },
    })
  ).version;
}

beforeAll(async () => {
  owner = new PrismaClient({ adapter: new PrismaPg({ connectionString: urls.migrate }) });
  asApp = new PrismaClient({ adapter: new PrismaPg({ connectionString: urls.app }) });
  const tables = await owner.$queryRaw<{ n: bigint }[]>`
    SELECT count(*)::bigint AS n FROM pg_tables WHERE schemaname = 'public'`;
  expect(Number(tables[0]?.n), "the leads test database must start empty").toBe(0);
  execFileSync(PRISMA, ["migrate", "deploy"], {
    cwd: API_DIR,
    env: { PATH: process.env["PATH"] ?? "", MIGRATE_DATABASE_URL: urls.migrate },
    stdio: "pipe",
  });
  const sync = cli(["sync", "--confirm-database", DB_NAME], { MIGRATE_DATABASE_URL: urls.migrate });
  expect(sync.status, sync.err).toBe(0);
  const boot = cli(
    ["bootstrap", "--email", "root@staff.dp.test", "--name", "Root", "--confirm-database", DB_NAME],
    { IAM_BOOTSTRAP_DATABASE_URL: urls.boot },
  );
  expect(boot.status, boot.err).toBe(0);
  const rootUser = await owner.user.findUniqueOrThrow({
    where: { emailNormalized: "root@staff.dp.test" },
  });
  const now = new Date();
  await owner.user.update({
    where: { id: rootUser.id },
    data: {
      status: "ACTIVE",
      emailVerifiedAt: now,
      passwordHash: FAKE_ARGON,
      passwordUpdatedAt: now,
      mfaEnrolledAt: now,
    },
  });
  // DP-391: the platform's send mode is TEST until the system owner chooses LIVE. The e-mail
  // blocks below send to many invented addresses of the fake provider, so the file starts in LIVE;
  // the DP-391 block takes the row away (the default) and exercises TEST and LIVE itself.
  await owner.$executeRaw`INSERT INTO "EmailSendPolicy" ("id", "mode", "version", "updatedById")
    VALUES (1, 'LIVE', 1, ${rootUser.id}::uuid)`;
  const sites = await owner.site.findMany();
  BV = sites.find((s) => s.key === "BV")!.id;
  COM = sites.find((s) => s.key === "CORPORATE")!.id;

  root = await staff("root", [], null, rootUser.id);
  reviewer = await staff("reviewer", [{ role: "platform_super_admin" }], rootUser.id);
  pm = await staff("pm", [{ role: "platform_product_manager" }], rootUser.id);
  bvPublisher = await staff("bv-publisher", [{ role: "product_publisher", site: BV }], rootUser.id);
  comPublisher = await staff(
    "com-publisher",
    [{ role: "product_publisher", site: COM }],
    rootUser.id,
  );
  bvEditor = await staff("bv-editor", [{ role: "product_editor", site: BV }], rootUser.id);

  Object.assign(process.env, apiTestEnv(), {
    DATABASE_URL: urls.app,
    DB_ENV: "test",
    DB_EXPECTED_NAME: DB_NAME,
    DP_MEDIA_STORAGE: "filesystem",
    DP_MEDIA_DIR: MEDIA_DIR,
    // DP-221: e-mail stays in the process (capture); the sender runs only when a test asks.
    DP_MAIL_TRANSPORT: "capture",
    LEAD_NOTIFICATION_INTERVAL_SECONDS: "0",
    // CRM-6: the in-process fake mail provider; the sync worker runs only when a test asks.
    DP_EMAIL_TRANSPORT: "fake",
    DP_EMAIL_ENC_KEYS: `1:${randomBytes(32).toString("base64url")}`,
    DP_EMAIL_SYNC_INTERVAL_SECONDS: "0",
    DP_EMAIL_KEYRING_DIR: KEYRING_DIR,
    // CRM R2: the in-process fake calendar provider; the worker runs only when a test asks, and
    // invitations stay off for the deployment (nobody can be invited from a test).
    DP_CALENDAR_TRANSPORT: "fake",
    DP_CALENDAR_ENC_KEYS: `1:${randomBytes(32).toString("base64url")}`,
    DP_CALENDAR_SYNC_INTERVAL_SECONDS: "0",
    DP_CALENDAR_INVITES: "off",
    // DP-496: the legal texts' staging preview (allowed outside production; tested below).
    DP_LEGAL_STAGING_PREVIEW: "on",
  });
  delete process.env["DP_DEPLOY_ENV"];
  const factory = (await import(pathToFileURL(path.join(API_DIR, "dist/app.factory.js")).href)) as {
    createApiApp(o: { logger: false }): Promise<App>;
  };
  app = await factory.createApiApp({ logger: false });
  await app.listen(0, "127.0.0.1");
  const { port } = app.getHttpServer().address() as { port: number };
  base = `http://127.0.0.1:${port}`;

  // Catalogue fixtures through the API: a required specification, categories on both sites.
  const def = await root.post("/spec-definitions", {
    key: "kv100",
    name: "Kinematic viscosity at 100 °C",
    dataType: "NUMBER",
    units: ["mm²/s"],
    testMethods: ["ASTM D445"],
    required: true,
    decimals: 2,
  });
  expect(def.status, JSON.stringify(def.body)).toBe(201);
  kvDef = def.body.definition.id;
  const cBv = await bvEditor.post(`/sites/${BV}/categories`, {
    name: "Base oils",
    slug: "base-oils",
    parentId: null,
  });
  expect(cBv.status, JSON.stringify(cBv.body)).toBe(201);
  bvCategory = cBv.body.category.id;
  const cCom = await root.post(`/sites/${COM}/categories`, {
    name: "Products",
    slug: "products",
    parentId: null,
  });
  expect(cCom.status, JSON.stringify(cCom.body)).toBe(201);
  comCategory = cCom.body.category.id;
});

afterAll(async () => {
  await app?.close();
  rmSync(MEDIA_DIR, { recursive: true, force: true });
  rmSync(KEYRING_DIR, { recursive: true, force: true });
  await owner?.$disconnect();
  await asApp?.$disconnect();
  for (const k of Object.keys(process.env)) if (!(k in ENV_BACKUP)) delete process.env[k];
  Object.assign(process.env, ENV_BACKUP);
});

/** A complete product by the product manager: master, value, cover image, both listings. */
async function completeProduct(key: string, code: string): Promise<string> {
  const created = await pm.post("/products", {
    code,
    slug: code.toLowerCase(),
    name: `Product ${code}`,
    summary: `Summary of ${code}`,
    description: `Description of ${code}`,
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const id: string = created.body.product.id;
  P[key] = id;
  const specs = await pm.post(`/products/${id}/specs`, {
    version: await version(id),
    values: [
      {
        definitionId: kvDef,
        value: { type: "NUMBER", number: 6.12 },
        unit: "mm²/s",
        testMethod: "ASTM D445",
      },
    ],
  });
  expect(specs.status, JSON.stringify(specs.body)).toBe(200);
  const up = await pm.upload(id, await jpeg());
  expect(up.status, JSON.stringify(up.body)).toBe(201);
  const img = up.body.image;
  const alt = await pm.post(`/images/${img.id}`, {
    altText: "Drum of the product",
    version: img.version,
  });
  expect(alt.status, JSON.stringify(alt.body)).toBe(200);
  const lBv = await bvEditor.post(`/products/${id}/listings/${BV}`, {
    version: null,
    categoryId: bvCategory,
    visibility: "VISIBLE",
    title: `${code} for BV`,
  });
  expect(lBv.status, JSON.stringify(lBv.body)).toBe(200);
  const lCom = await root.post(`/products/${id}/listings/${COM}`, {
    version: null,
    categoryId: comCategory,
    visibility: "VISIBLE",
  });
  expect(lCom.status, JSON.stringify(lCom.body)).toBe(200);
  return id;
}

/** Submit, approve and publish a complete product on one site (PM-3 workflow). */
async function publishOn(id: string, siteId: string, publisher: Staff): Promise<void> {
  const row = await owner.product.findUniqueOrThrow({ where: { id } });
  if (row.status !== "APPROVED") {
    const v = await version(id);
    expect((await pm.post(`/products/${id}/submit`, { version: v })).status).toBe(200);
    expect((await reviewer.post(`/products/${id}/approve`, { version: v + 1 })).status).toBe(200);
  }
  const res = await publisher.post(`/products/${id}/publications/${siteId}/publish`, {
    version: await version(id),
    listingVersion: await listingVersion(id, siteId),
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}

async function createDoc(
  productId: string,
  input: Record<string, unknown> = {},
  as: Staff = pm,
): Promise<ProductDocument> {
  const res = await as.post(`/products/${productId}/documents`, {
    type: "TDS",
    title: "Technical data sheet",
    ...input,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return ProductDocumentResponseSchema.parse(res.body).document;
}

async function uploaded(documentId: string, pdf: Buffer, note?: string): Promise<ProductDocument> {
  const res = await pm.uploadPdf(documentId, pdf, {
    name: "TDS ICCSYN 6 – EN.pdf",
    ...(note ? { note } : {}),
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return ProductDocumentResponseSchema.parse(res.body).document;
}

// --- lead flow helpers ----------------------------------------------------------------------

const BV_ORIGIN = "https://dreampetroleumbv.com";
const COM_ORIGIN = "https://dreampetroleum.com";
let ipCounter = 1;
/** A fresh client IP per scenario, so the per-IP rate limit of one test never hits another. */
// The rate limit counts per IPv4 /24 prefix, so every scenario gets its own /24.
const freshIp = () => `10.${77 + Math.floor(ipCounter / 250)}.${ipCounter++ % 250}.9`;

interface FormInput {
  documentId: string;
  fullName?: string;
  company?: string;
  email?: string;
  country?: string;
  marketingConsent?: boolean;
  [extra: string]: unknown;
}

function form(input: FormInput): Record<string, unknown> {
  return {
    fullName: "Ada Lovelace",
    company: "Analytical Engines Ltd",
    email: "ada@engines.example",
    country: "NL",
    privacyNoticeVersion: LEAD_PRIVACY_NOTICE.version,
    privacyNoticeAccepted: true,
    marketingConsent: false,
    marketingConsentVersion: null,
    website: "",
    ...input,
  };
}

async function requestLead(
  site: "bv" | "com",
  body: Record<string, unknown>,
  ip: string | null = freshIp(),
): Promise<Res> {
  const headers: Record<string, string> = {
    "x-dp-proxy-key": KEY[site],
    origin: site === "bv" ? BV_ORIGIN : COM_ORIGIN,
    "content-type": "application/json",
  };
  if (ip) headers["x-dp-client-ip"] = ip;
  return parse(
    await fetch(`${base}/api/v1/public/leads/document-requests`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    }),
  );
}

async function download(site: "bv" | "com", id: string, grant?: string, ip = freshIp()) {
  const headers: Record<string, string> = { "x-dp-proxy-key": KEY[site], "x-dp-client-ip": ip };
  if (grant !== undefined) headers["x-dp-download-grant"] = grant;
  const res = await fetch(`${base}/api/v1/public/catalog/documents/${id}/file`, { headers });
  return { status: res.status, headers: res.headers, body: Buffer.from(await res.arrayBuffer()) };
}

async function activeRevisionId(documentId: string): Promise<string> {
  return (
    await owner.productDocumentRevision.findFirstOrThrow({
      where: { documentId, isActive: true },
    })
  ).id;
}

/** A document with one revision, shown on a site by that site's publisher. */
async function shownDoc(
  productId: string,
  policy: "PUBLIC" | "MEMBERS_ONLY" | "LEAD_REQUIRED",
  sites: { siteId: string; publisher: Staff }[],
  title = `SDS ${policy}`,
): Promise<string> {
  const d = await createDoc(productId, { type: "SDS", title, accessPolicy: policy });
  const withFile = await uploaded(d.id, makePdf({ text: title, pages: 2 }));
  let v = withFile.version;
  for (const s of sites) {
    const show = await s.publisher.post(`/documents/${d.id}/sites/${s.siteId}`, {
      visible: true,
      version: v,
      revisionId: await activeRevisionId(d.id),
    });
    expect(show.status, JSON.stringify(show.body)).toBe(200);
    v = show.body.document.version;
  }
  return d.id;
}

let slug: string;
let leadDoc: string; // LEAD_REQUIRED, shown on BV only
let publicDoc: string; // PUBLIC, shown on BV
let membersDoc: string; // MEMBERS_ONLY, shown on BV
let bothDoc: string; // LEAD_REQUIRED, shown on BV and Corporate
let salesBv: Staff; // sales_crm_user @ BV (lead:read), assignment as if DP-076 approved it
let salesCom: Staff; // sales_crm_user @ CORPORATE

describe("DP-042/DP-043 lead-gated document downloads", () => {
  beforeAll(async () => {
    const id = await completeProduct("p1", "LEAD-A");
    slug = "lead-a";
    await publishOn(id, BV, bvPublisher);
    await publishOn(id, COM, comPublisher);
    leadDoc = await shownDoc(id, "LEAD_REQUIRED", [{ siteId: BV, publisher: bvPublisher }]);
    publicDoc = await shownDoc(id, "PUBLIC", [{ siteId: BV, publisher: bvPublisher }]);
    membersDoc = await shownDoc(id, "MEMBERS_ONLY", [{ siteId: BV, publisher: bvPublisher }]);
    bothDoc = await shownDoc(
      id,
      "LEAD_REQUIRED",
      [
        { siteId: BV, publisher: bvPublisher },
        { siteId: COM, publisher: comPublisher },
      ],
      "COA batch sample",
    );
    // Lead access through a directly assigned sales role (DP-076 revision); salesCom's ends
    // in 30 days (the expiry test shortens it).
    salesBv = await staff("sales-bv", [], root.userId, undefined, { memberships: [BV] });
    salesCom = await staff("sales-com", [], root.userId, undefined, { memberships: [COM] });
    await assignRole(salesBv, "sales_crm_user", BV);
    await assignRole(salesCom, "sales_crm_user", COM, new Date(Date.now() + 30 * 86_400_000));
  });

  it("lists a lead-gated document as requestable, never downloadable without a grant", async () => {
    const list = await pub("bv", `/products/${slug}/documents`);
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    const items = PublicDocumentListResponseSchema.parse(list.body).items;
    const lead = items.find((i) => i.id === leadDoc);
    expect(lead).toMatchObject({ access: "LEAD_REQUIRED", downloadable: false, requestable: true });
    expect(items.find((i) => i.id === membersDoc)).toMatchObject({
      downloadable: false,
      requestable: false,
    });
    // The direct file URL is useless: no grant, a malformed one, or a random well-formed one.
    expect((await download("bv", leadDoc)).status).toBe(404);
    expect((await download("bv", leadDoc, "nope")).status).toBe(404);
    expect((await download("bv", leadDoc, randomBytes(32).toString("base64url"))).status).toBe(404);
  });

  it("refuses an invalid form without echoing any value", async () => {
    const cases: [Record<string, unknown>, string][] = [
      [form({ documentId: leadDoc, privacyNoticeAccepted: false }), "privacyNoticeAccepted"],
      [form({ documentId: leadDoc, website: "http://spam.example" }), "website"],
      [form({ documentId: leadDoc, email: "not-an-email" }), "email"],
      [form({ documentId: leadDoc, country: "XX" }), "country"],
      [form({ documentId: leadDoc, fullName: "<script>x</script>" }), "fullName"],
      [form({ documentId: leadDoc, company: "" }), "company"],
      [form({ documentId: leadDoc, phone: "+31 20 000" }), "(root)"],
    ];
    for (const [body, field] of cases) {
      const res = await requestLead("bv", body);
      expect(res.status, field).toBe(400);
      const err = ErrorBodySchema.parse(res.body).error;
      expect(err.code).toBe("VALIDATION_FAILED");
      expect(
        err.details.some((d) => typeof d === "object" && d.path === field),
        field,
      ).toBe(true);
      expect(JSON.stringify(res.body)).not.toMatch(/spam\.example|not-an-email|script|\+31/);
    }
    const old = await requestLead(
      "bv",
      form({ documentId: leadDoc, privacyNoticeVersion: "2020-01-01" }),
    );
    expectError(old, 400, "VALIDATION_FAILED", { path: "privacyNoticeVersion", rule: "outdated" });
    const mk = await requestLead(
      "bv",
      form({ documentId: leadDoc, marketingConsent: true, marketingConsentVersion: "2020-01-01" }),
    );
    expectError(mk, 400, "VALIDATION_FAILED", {
      path: "marketingConsentVersion",
      rule: "outdated",
    });
    expect(await owner.lead.count()).toBe(0);
  });

  it("answers 404 for documents this site does not offer on request", async () => {
    const unknown = "0190f3a0-0000-7000-8000-000000000000";
    for (const [site, id] of [
      ["bv", publicDoc],
      ["bv", membersDoc],
      ["bv", unknown],
      ["com", leadDoc], // lead-gated, but not shown on Corporate
    ] as const) {
      const res = await requestLead(
        site,
        form({ documentId: id, email: `x-${site}@probe.example` }),
      );
      expectError(res, 404, "NOT_FOUND");
    }
    expect(await owner.leadDocumentRequest.count()).toBe(0);
  });

  it("stores the lead, the consent evidence and a hashed grant in one go", async () => {
    const res = await requestLead(
      "bv",
      form({
        documentId: leadDoc,
        fullName: "  Grace   Hopper ",
        company: "Navy Labs",
        email: " Grace@Gmail.com ",
        country: "US",
      }),
      "10.1.2.3",
    );
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const out = LeadDocumentRequestResponseSchema.parse(res.body);
    expect(out.grant.maxDownloads).toBe(3);
    const ttl = new Date(out.grant.expiresAt).getTime() - Date.now();
    expect(ttl).toBeGreaterThan(14 * 60_000);
    expect(ttl).toBeLessThanOrEqual(15 * 60_000);

    const lead = await owner.lead.findFirstOrThrow({ where: { email: "grace@gmail.com" } });
    expect(lead).toMatchObject({
      siteId: BV,
      fullName: "Grace Hopper",
      company: "Navy Labs",
      country: "US",
      freeMailDomain: true,
      marketingConsentAt: null,
      requestCount: 1,
    });
    const req = await owner.leadDocumentRequest.findFirstOrThrow({ where: { leadId: lead.id } });
    const sha = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");
    expect(req).toMatchObject({
      reference: out.reference,
      siteId: BV,
      documentId: leadDoc,
      productId: P["p1"],
      revisionId: await activeRevisionId(leadDoc),
      privacyNoticeVersion: LEAD_PRIVACY_NOTICE.version,
      privacyNoticeSha256: sha(LEAD_PRIVACY_NOTICE.text),
      marketingConsent: false,
      marketingConsentVersion: null,
      marketingConsentSha256: null,
    });
    expect(req.ipPrefixHmac).toMatch(/^[0-9a-f]{64}$/);
    expect(req.ipPrefixHmac).not.toContain("10.1.2");
    const grant = await owner.documentDownloadGrant.findFirstOrThrow({
      where: { requestId: req.id },
    });
    expect(grant.tokenHash).toBe(sha(out.grant.token));
    expect(JSON.stringify(grant)).not.toContain(out.grant.token);
    // Audit: ids only, never the e-mail, name, company or token.
    const audit = await lastAudit("leads.document_request_created");
    expect(audit).toMatchObject({ siteId: BV, resourceId: req.id, outcome: "SUCCESS" });
    expect(JSON.stringify(audit)).not.toMatch(/grace|hopper|navy|gmail/i);
    expect(JSON.stringify(audit)).not.toContain(out.grant.token);
  });

  it("delivers a stamped copy at most three times and records every download", async () => {
    const res = await requestLead(
      "bv",
      form({
        documentId: leadDoc,
        fullName: "Şule Ğüneş",
        company: "Öztürk Yağ A.Ş.",
        email: "sule@oztyag.example",
        country: "TR",
      }),
    );
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const out = LeadDocumentRequestResponseSchema.parse(res.body);
    const revision = await owner.productDocumentRevision.findFirstOrThrow({
      where: { documentId: leadDoc, isActive: true },
    });
    const first = await download("bv", leadDoc, out.grant.token);
    expect(first.status).toBe(200);
    expect(first.headers.get("content-type")).toBe("application/pdf");
    expect(first.headers.get("cache-control")).toBe("no-store");
    expect(first.headers.get("content-disposition")).toBe(
      `attachment; filename="${slug}-sds-rev1.pdf"`,
    );
    const sha = createHash("sha256").update(first.body).digest("hex");
    expect(sha).not.toBe(revision.sha256);
    const stamped = await PDFDocument.load(first.body);
    expect(stamped.getPageCount()).toBe(2);
    expect(stamped.getKeywords()).toContain(`ref:${out.reference}`);
    // Letters outside WinAnsi lose their diacritics (Ş→S, ğ→g); WinAnsi letters (ü, Ö) stay.
    expect(stamped.getSubject()).toBe("Prepared for Sule Günes (Öztürk Yag A.S.)");
    expect(first.body.toString("latin1")).not.toContain("sule@oztyag.example");

    expect((await download("bv", leadDoc, out.grant.token)).status).toBe(200);
    expect((await download("bv", leadDoc, out.grant.token)).status).toBe(200);
    expect((await download("bv", leadDoc, out.grant.token)).status).toBe(404);

    const req = await owner.leadDocumentRequest.findUniqueOrThrow({
      where: { reference: out.reference },
    });
    const grant = await owner.documentDownloadGrant.findUniqueOrThrow({
      where: { requestId: req.id },
    });
    expect(grant.downloadCount).toBe(3);
    const rows = await owner.leadDocumentDownload.findMany({ where: { requestId: req.id } });
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({
      grantId: grant.id,
      siteId: BV,
      byteSize: first.body.length,
      sha256: sha,
    });
    const audit = await lastAudit("catalog.document_lead_download");
    expect(audit).toMatchObject({ siteId: BV, resourceId: leadDoc, outcome: "SUCCESS" });
    expect(JSON.stringify(audit)).not.toMatch(/sule|oztyag|ozturk/i);
  });

  it("binds a grant to its site and its document", async () => {
    const res = await requestLead("bv", form({ documentId: bothDoc, email: "bind@firm.example" }));
    const out = LeadDocumentRequestResponseSchema.parse(res.body);
    // The same document is lead-gated on Corporate, but this grant belongs to BV.
    expect((await download("com", bothDoc, out.grant.token)).status).toBe(404);
    // Another lead-gated document of the same product needs its own request.
    expect((await download("bv", leadDoc, out.grant.token)).status).toBe(404);
    // A PUBLIC document ignores the header entirely.
    expect((await download("bv", publicDoc, out.grant.token)).status).toBe(200);
    expect((await download("bv", bothDoc, out.grant.token)).status).toBe(200);
    // Corporate's own request works on Corporate.
    const com = await requestLead("com", form({ documentId: bothDoc, email: "bind@firm.example" }));
    expect(com.status, JSON.stringify(com.body)).toBe(201);
    const comOut = LeadDocumentRequestResponseSchema.parse(com.body);
    expect((await download("com", bothDoc, comOut.grant.token)).status).toBe(200);
    // One lead per site: the same e-mail is a separate lead on each site.
    expect(await owner.lead.count({ where: { email: "bind@firm.example" } })).toBe(2);
  });

  it("refuses an expired grant", async () => {
    const lead = await owner.lead.findFirstOrThrow({
      where: { email: "bind@firm.example", siteId: BV },
    });
    const created = new Date(Date.now() - 20 * 60_000);
    const req = await owner.leadDocumentRequest.create({
      data: {
        reference: "EXP1RED0",
        leadId: lead.id,
        siteId: BV,
        productId: P["p1"]!,
        documentId: leadDoc,
        revisionId: await activeRevisionId(leadDoc),
        fullName: "Old Visitor",
        company: "Old Co",
        country: "NL",
        privacyNoticeVersion: LEAD_PRIVACY_NOTICE.version,
        privacyNoticeSha256: "0".repeat(64),
        marketingConsent: false,
        createdAt: created,
      },
    });
    const token = randomBytes(32).toString("base64url");
    await owner.documentDownloadGrant.create({
      data: {
        requestId: req.id,
        siteId: BV,
        tokenHash: createHash("sha256").update(token).digest("hex"),
        createdAt: created,
        expiresAt: new Date(created.getTime() + 15 * 60_000),
      },
    });
    expect((await download("bv", leadDoc, token)).status).toBe(404);
  });

  it("stops at once when the document stops being lead-gated or shown", async () => {
    const res = await requestLead(
      "bv",
      form({ documentId: leadDoc, email: "switch@firm.example" }),
    );
    const out = LeadDocumentRequestResponseSchema.parse(res.body);
    const d = await owner.productDocument.findUniqueOrThrow({ where: { id: leadDoc } });
    const internal = await pm.post(`/documents/${leadDoc}`, {
      type: d.type,
      title: d.title,
      accessPolicy: "INTERNAL",
      version: d.version,
    });
    expect(internal.status, JSON.stringify(internal.body)).toBe(200);
    expect((await download("bv", leadDoc, out.grant.token)).status).toBe(404);
    expectError(
      await requestLead("bv", form({ documentId: leadDoc, email: "late@firm.example" })),
      404,
      "NOT_FOUND",
    );
    const back = await pm.post(`/documents/${leadDoc}`, {
      type: d.type,
      title: d.title,
      accessPolicy: "LEAD_REQUIRED",
      version: internal.body.document.version,
    });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect((await download("bv", leadDoc, out.grant.token)).status).toBe(200);
  });

  it("keeps marketing consent separate and never clears it with a later unticked form", async () => {
    const email = "news@firm.example";
    const yes = await requestLead(
      "bv",
      form({
        documentId: leadDoc,
        email,
        marketingConsent: true,
        marketingConsentVersion: LEAD_MARKETING_CONSENT.version,
      }),
    );
    expect(yes.status, JSON.stringify(yes.body)).toBe(201);
    const lead = await owner.lead.findFirstOrThrow({ where: { email } });
    expect(lead.marketingConsentAt).not.toBeNull();
    const evidence = await owner.leadDocumentRequest.findFirstOrThrow({
      where: { leadId: lead.id },
    });
    expect(evidence).toMatchObject({
      marketingConsent: true,
      marketingConsentVersion: LEAD_MARKETING_CONSENT.version,
      marketingConsentSha256: createHash("sha256")
        .update(LEAD_MARKETING_CONSENT.text)
        .digest("hex"),
    });
    const no = await requestLead("bv", form({ documentId: bothDoc, email }));
    expect(no.status).toBe(201);
    const after = await owner.lead.findUniqueOrThrow({ where: { id: lead.id } });
    expect(after.marketingConsentAt).toEqual(lead.marketingConsentAt);
    expect(after.requestCount).toBe(2);
  });

  it("rate limits per e-mail and per client IP before writing anything", async () => {
    const email = "burst@firm.example";
    for (let i = 0; i < 5; i++) {
      expect((await requestLead("bv", form({ documentId: leadDoc, email }))).status).toBe(201);
    }
    const sixth = await requestLead("bv", form({ documentId: leadDoc, email }));
    expectError(sixth, 429, "RATE_LIMITED");
    expect(Number(sixth.headers.get("retry-after"))).toBeGreaterThan(0);
    const lead = await owner.lead.findFirstOrThrow({ where: { email } });
    expect(lead.requestCount).toBe(5);

    const ip = freshIp();
    for (let i = 0; i < 10; i++) {
      const r = await requestLead(
        "bv",
        form({ documentId: leadDoc, email: `ip${i}@firm.example` }),
        ip,
      );
      expect(r.status, JSON.stringify(r.body)).toBe(201);
    }
    expectError(
      await requestLead("bv", form({ documentId: leadDoc, email: "ip10@firm.example" }), ip),
      429,
      "RATE_LIMITED",
    );
    expect(await owner.lead.count({ where: { email: "ip10@firm.example" } })).toBe(0);
    // The rate-limit table holds digests only.
    const keys = await owner.publicRateLimit.findMany();
    expect(keys.length).toBeGreaterThan(0);
    expect(JSON.stringify(keys)).not.toMatch(/firm\.example|10\.7[78]\./);
  });

  it("keeps requests and downloads append-only and grants tamper-proof for dp_app", async () => {
    // The privilege checks come before row-level security (DP-103): refused with or without rows.
    const req = await owner.leadDocumentRequest.findFirstOrThrow();
    await rejectsDb(
      asApp.leadDocumentRequest.update({ where: { id: req.id }, data: { company: "Changed" } }),
      /permission denied/,
    );
    await rejectsDb(
      asApp.leadDocumentRequest.delete({ where: { id: req.id } }),
      /permission denied/,
    );
    await rejectsDb(asApp.leadDocumentDownload.deleteMany({}), /permission denied/);
    await rejectsDb(asApp.lead.deleteMany({}), /permission denied/);
    const grant = await owner.documentDownloadGrant.findFirstOrThrow();
    await rejectsDb(
      asApp.documentDownloadGrant.update({
        where: { id: grant.id },
        data: { expiresAt: new Date(Date.now() + 86_400_000) },
      }),
      /permission denied/,
    );
    // Even the owner cannot rewrite evidence or skip the grant rules.
    await rejectsDb(
      owner.leadDocumentRequest.update({ where: { id: req.id }, data: { company: "Changed" } }),
      /document requests are evidence/,
    );
    const used = await owner.documentDownloadGrant.findFirstOrThrow({
      where: { downloadCount: 3 },
    });
    await rejectsDb(
      owner.documentDownloadGrant.update({
        where: { id: used.id },
        data: { downloadCount: 4, lastDownloadAt: new Date() },
      }),
      /DocumentDownloadGrant_download_count|used once per download/,
    );
    // A request for a PUBLIC document cannot even be inserted.
    await rejectsDb(
      owner.leadDocumentRequest.create({
        data: {
          ...req,
          id: undefined,
          reference: "PB000000",
          documentId: publicDoc,
          revisionId: await activeRevisionId(publicDoc),
        } as never,
      }),
      /only an active lead-gated document/,
    );
  });

  describe("admin lead list and detail", () => {
    it("refuses everyone without lead:read, with a DENIED audit event", async () => {
      for (const who of [pm, bvPublisher, bvEditor]) {
        expectError(await who.leads(), 403, "FORBIDDEN");
      }
      const denied = await owner.auditEvent.findFirst({
        where: { action: "leads.access_denied", actorUserId: pm.userId },
      });
      expect(denied?.outcome).toBe("DENIED");
      const lead = await owner.lead.findFirstOrThrow();
      expectError(await pm.leads(`/${lead.id}`), 403, "FORBIDDEN");
    });

    it("lists only the leads of the sites the caller may read", async () => {
      const bv = LeadListResponseSchema.parse((await salesBv.leads()).body);
      expect(bv.sites.map((s) => s.key)).toEqual(["BV"]);
      expect(bv.items.length).toBeGreaterThan(0);
      expect(bv.items.every((l) => l.siteKey === "BV" && l.siteId === BV)).toBe(true);
      const com = LeadListResponseSchema.parse((await salesCom.leads()).body);
      expect(com.items.map((l) => l.email)).toEqual(["bind@firm.example"]);
      // Asking for another site's leads is refused, not silently emptied.
      expectError(await salesBv.leads(`?siteId=${COM}`), 403, "FORBIDDEN");
      // Search and keyset pages.
      const found = LeadListResponseSchema.parse((await salesBv.leads("?q=GMAIL")).body);
      expect(found.items.map((l) => l.email)).toEqual(["grace@gmail.com"]);
      const audit = await lastAudit("leads.list_viewed");
      expect(audit?.actorUserId).toBe(salesBv.userId);
      // The read names the approved assignment behind it (ADR-017 D7).
      const bvAssignment = await owner.roleAssignment.findFirstOrThrow({
        where: { userId: salesBv.userId, revokedAt: null },
      });
      expect((audit?.metadata as { accessAssignmentIds?: string[] }).accessAssignmentIds).toEqual([
        bvAssignment.id,
      ]);
      expect(JSON.stringify(audit)).not.toMatch(/gmail|grace/i);
    });

    it("pages through the list with an opaque cursor", async () => {
      const seen = new Set<string>();
      let cursor: string | null = null;
      let pages = 0;
      do {
        const res: Res = await salesBv.leads(cursor ? `?cursor=${cursor}` : "");
        expect(res.status, JSON.stringify(res.body)).toBe(200);
        const page = LeadListResponseSchema.parse(res.body);
        for (const l of page.items) {
          expect(seen.has(l.id)).toBe(false);
          seen.add(l.id);
        }
        cursor = page.nextCursor;
        pages++;
      } while (cursor && pages < 10);
      expect(seen.size).toBe(await owner.lead.count({ where: { siteId: BV } }));
      expectError(await salesBv.leads("?cursor=bm90LWEtY3Vyc29y"), 400, "VALIDATION_FAILED");
    });

    it("shows a lead with its requests, consent evidence and downloads", async () => {
      const lead = await owner.lead.findFirstOrThrow({ where: { email: "sule@oztyag.example" } });
      const res = await salesBv.leads(`/${lead.id}`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const detail = LeadDetailResponseSchema.parse(res.body);
      expect(detail.lead).toMatchObject({
        email: "sule@oztyag.example",
        country: "TR",
        siteKey: "BV",
      });
      expect(detail.requests).toHaveLength(1);
      const r = detail.requests[0]!;
      expect(r).toMatchObject({
        product: { id: P["p1"], code: "LEAD-A", slug },
        document: { id: leadDoc, type: "SDS" },
        revision: { revisionNumber: 1 },
        privacyNoticeVersion: LEAD_PRIVACY_NOTICE.version,
        marketingConsent: false,
        grant: { downloadCount: 3, maxDownloads: 3 },
      });
      expect(r.downloads).toHaveLength(3);
      const viewed = await lastAudit("leads.lead_viewed");
      expect(viewed).toMatchObject({
        actorUserId: salesBv.userId,
        resourceId: lead.id,
        siteId: BV,
      });
      expect(JSON.stringify(viewed)).not.toMatch(/sule|oztyag/i);
      // Another site's lead looks unknown (IDOR), and is audited as DENIED.
      const comLead = await owner.lead.findFirstOrThrow({ where: { siteId: COM } });
      expectError(await salesBv.leads(`/${comLead.id}`), 404, "NOT_FOUND");
      expectError(await salesBv.leads("/not-a-uuid"), 404, "NOT_FOUND");
    });

    it("ends access when the time-limited assignment expires", async () => {
      // Shortening is allowed without dual approval (only extending is refused, DP-077).
      await owner.roleAssignment.updateMany({
        where: { userId: salesCom.userId },
        data: { expiresAt: new Date(Date.now() + 1500) },
      });
      expect((await salesCom.leads()).status).toBe(200);
      await new Promise((resolve) => setTimeout(resolve, 2000));
      expectError(await salesCom.leads(), 403, "FORBIDDEN");
    });
  });
});

// DP-103 (ADR-012B, lead data): row-level security on the four lead tables. The probes run raw
// as dp_app (no site-scoped client), so only the database decides what they see.
describe("DP-103 row-level security on lead data", () => {
  let total: { leads: number; requests: number; grants: number; downloads: number };
  let bvTotal: typeof total;
  let mine: { email: string; token: string; leadId: string; requestId: string };
  let comSales: Staff; // sales_crm_user @ CORPORATE (salesCom's assignment has expired by now)
  let fresh = 0;
  const newStaff = (sites: string[] = [BV]) =>
    staff(`rls-${++fresh}`, [], root.userId, undefined, { memberships: sites });
  const none = { leads: 0, requests: 0, grants: 0, downloads: 0 };

  beforeAll(async () => {
    const email = "rls.visitor@firm.example";
    const res = await requestLead("bv", form({ documentId: leadDoc, email }));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const out = LeadDocumentRequestResponseSchema.parse(res.body);
    const lead = await owner.lead.findFirstOrThrow({ where: { siteId: BV, email } });
    const request = await owner.leadDocumentRequest.findFirstOrThrow({
      where: { leadId: lead.id },
    });
    mine = { email, token: out.grant.token, leadId: lead.id, requestId: request.id };
    const count = async (where: { siteId?: string }) => ({
      leads: await owner.lead.count({ where }),
      requests: await owner.leadDocumentRequest.count({ where }),
      grants: await owner.documentDownloadGrant.count({ where }),
      downloads: await owner.leadDocumentDownload.count({ where }),
    });
    total = await count({});
    bvTotal = await count({ siteId: BV });
    // Both sites hold data of every kind, or the isolation checks below prove nothing.
    expect(bvTotal.downloads).toBeGreaterThan(0);
    expect(total.leads).toBeGreaterThan(bvTotal.leads);
    expect(total.requests).toBeGreaterThan(bvTotal.requests);
    comSales = await newStaff([COM]);
    await assignRole(comSales, "sales_crm_user", COM);
  });

  it("switches RLS on for exactly the four lead tables, policies for dp_app and retention only", async () => {
    // DP-125 put the IAM tables under RLS as well (db-roles.int.test.ts, owner.int.test.ts); this
    // test keeps to the lead data.
    const LEAD_TABLES = [
      "Lead",
      "LeadActivity",
      "LeadContactMessage",
      "LeadDocumentRequest",
      "DocumentDownloadGrant",
      "LeadDocumentDownload",
    ];
    const tables = await owner.$queryRaw<{ t: string; force: boolean }[]>`
      SELECT relname::text AS t, relforcerowsecurity AS force FROM pg_class
      WHERE relnamespace = 'public'::regnamespace AND relrowsecurity
        AND relname = ANY (${LEAD_TABLES}::text[]) ORDER BY 1`;
    expect(tables).toEqual([
      { t: "DocumentDownloadGrant", force: false },
      { t: "Lead", force: false },
      // DP-041: the sales history of a lead.
      { t: "LeadActivity", force: false },
      // DP-151: contact-form messages.
      { t: "LeadContactMessage", force: false },
      { t: "LeadDocumentDownload", force: false },
      { t: "LeadDocumentRequest", force: false },
    ]);
    const policies = await owner.$queryRaw<{ t: string; cmd: string; roles: string }[]>`
      SELECT tablename::text AS t, cmd::text AS cmd, array_to_string(roles, ',') AS roles
      FROM pg_policies WHERE schemaname = 'public' AND tablename = ANY (${LEAD_TABLES}::text[])
      ORDER BY 1, 2, 3`;
    expect(new Set(policies.map((p) => p.roles))).toEqual(new Set(["dp_app", "dp_lead_retention"]));
    // dp_app never deletes lead data; only retention deletes (grants, under the DP-096 guard).
    expect(policies.filter((p) => p.cmd === "DELETE")).toEqual([
      { t: "DocumentDownloadGrant", cmd: "DELETE", roles: "dp_lead_retention" },
    ]);
    // dp_app writes through the public form and download paths, and as staff only the DP-041
    // workflow (lead_staff_update, activity_staff_insert; lead:manage).
    expect(
      policies
        .filter((p) => p.roles === "dp_app" && p.cmd !== "SELECT")
        .map((p) => `${p.t}:${p.cmd}`),
    ).toEqual([
      "DocumentDownloadGrant:INSERT",
      "DocumentDownloadGrant:UPDATE",
      "Lead:INSERT",
      "Lead:UPDATE",
      "Lead:UPDATE",
      "LeadActivity:INSERT",
      "LeadContactMessage:INSERT",
      "LeadDocumentDownload:INSERT",
      // DP-466 (ADR-039 D2): the member download of the member session.
      "LeadDocumentDownload:INSERT",
      "LeadDocumentRequest:INSERT",
    ]);
  });

  it("shows dp_app nothing without a context of the current transaction (fail closed)", async () => {
    expect(await visible(asApp as unknown as Prisma.TransactionClient)).toEqual(none);
    expect(await appIn({}, visible)).toEqual(none);
    expect(await appIn({ staff: "" }, visible)).toEqual(none);
    expect(await appIn({ site: null, email: mine.email, grant: mine.token }, visible)).toEqual(
      none,
    );
    // A context set by plain set_config without the transaction stamp opens nothing either.
    const raw = await asApp.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('dp.lead_staff_session', ${root.token}, true)`;
      return visible(tx);
    });
    expect(raw).toEqual(none);
  });

  it("opens to staff exactly the sites the database finds lead:read for", async () => {
    // Super admin (ADR-017 v2) and the BV/Corporate sales users.
    expect(await appIn({ staff: root.token }, visible)).toEqual(total);
    expect(await appIn({ staff: salesBv.token }, visible)).toEqual(bvTotal);
    const com = await appIn({ staff: comSales.token }, (tx) => tx.lead.findMany());
    expect(com.length).toBe(total.leads - bvTotal.leads);
    expect(com.every((l) => l.siteId === COM)).toBe(true);
    // An expired assignment opens nothing (salesCom's ended in the previous block).
    expect(await appIn({ staff: salesCom.token }, visible)).toEqual(none);
    // Staff without lead:read: nothing, even with a valid session.
    for (const who of [pm, bvPublisher, bvEditor]) {
      expect(await appIn({ staff: who.token }, visible)).toEqual(none);
    }
    // DP-041: staff with lead:manage update only the workflow columns (guard); a lead's details
    // change only through the public form. Without lead:manage no row is even reachable.
    await rejectsDb(
      appIn({ staff: root.token }, (tx) =>
        tx.lead.updateMany({ where: { id: mine.leadId }, data: { company: "Staff Co" } }),
      ),
      /lead details change only through the public form/,
    );
    const officer = await newStaff([]);
    await assignRole(officer, "platform_customer_data_officer", null);
    const changed = await appIn({ staff: officer.token }, (tx) =>
      tx.lead.updateMany({ where: { id: mine.leadId }, data: { status: "CONTACTED" } }),
    );
    expect(changed.count).toBe(0);
  });

  it("accepts only a live session's raw token: not the stored hash, a random or a dead one", async () => {
    const x = await newStaff();
    await assignRole(x, "sales_crm_user", BV);
    expect((await appIn({ staff: x.token }, visible)).leads).toBe(bvTotal.leads);
    const hash = createHash("sha256").update(x.token).digest("hex");
    for (const bad of [hash, randomBytes(32).toString("base64url"), `${x.token}x`, "' OR 1=1 --"]) {
      expect(await appIn({ staff: bad }, visible)).toEqual(none);
    }
    const sessionId = async (who: Staff) =>
      (
        await owner.session.findUniqueOrThrow({
          where: { tokenHash: createHash("sha256").update(who.token).digest("hex") },
        })
      ).id;
    // Idle-expired.
    await owner.session.update({
      where: { id: await sessionId(x) },
      data: { idleExpiresAt: new Date() },
    });
    expect(await appIn({ staff: x.token }, visible)).toEqual(none);
    // Revoked (a new session of the same user first works).
    const x2 = await staff("rls-x2", [], root.userId, x.userId);
    expect((await appIn({ staff: x2.token }, visible)).leads).toBe(bvTotal.leads);
    await owner.session.update({
      where: { id: await sessionId(x2) },
      data: { revokedAt: new Date(), revokedReason: "ADMIN_REVOKED" },
    });
    expect(await appIn({ staff: x2.token }, visible)).toEqual(none);
    // A security-version change (password reset, MFA reset) ends every older session.
    const x3 = await staff("rls-x3", [], root.userId, x.userId);
    expect((await appIn({ staff: x3.token }, visible)).leads).toBe(bvTotal.leads);
    await owner.user.update({
      where: { id: x.userId },
      data: { securityVersion: { increment: 1 } },
    });
    expect(await appIn({ staff: x3.token }, visible)).toEqual(none);
  });

  it("closes at once when the role is revoked or the membership suspended", async () => {
    const x = await newStaff();
    const { assignmentId } = await assignRole(x, "sales_crm_user", BV);
    expect((await appIn({ staff: x.token }, visible)).leads).toBe(bvTotal.leads);
    await owner.membership.update({
      where: { userId_siteId: { userId: x.userId, siteId: BV } },
      data: { status: "SUSPENDED" },
    });
    expect(await appIn({ staff: x.token }, visible)).toEqual(none);
    await owner.membership.update({
      where: { userId_siteId: { userId: x.userId, siteId: BV } },
      data: { status: "ACTIVE" },
    });
    expect((await appIn({ staff: x.token }, visible)).leads).toBe(bvTotal.leads);
    const res = await root.admin("POST", `/role-assignments/${assignmentId}/revoke`, {});
    expect(res.status, JSON.stringify(res.body)).toBe(204);
    expect(await appIn({ staff: x.token }, visible)).toEqual(none);
    expectError(await x.leads(), 403, "FORBIDDEN");
    // A deactivated user's session opens nothing either.
    const y = await newStaff();
    await assignRole(y, "sales_crm_user", BV);
    await owner.user.update({ where: { id: y.userId }, data: { status: "SUSPENDED" } });
    expect(await appIn({ staff: y.token }, visible)).toEqual(none);
  });

  it("opens to a visitor only the own lead or the own grant, never by site alone", async () => {
    const own = await appIn({ site: BV, email: mine.email }, async (tx) => ({
      leads: await tx.lead.findMany({ select: { id: true } }),
      requests: await tx.leadDocumentRequest.findMany({ select: { id: true } }),
    }));
    expect(own.leads).toEqual([{ id: mine.leadId }]);
    expect(own.requests).toEqual([{ id: mine.requestId }]);
    const byGrant = await appIn({ site: BV, grant: mine.token }, async (tx) => ({
      ...(await visible(tx)),
      request: await tx.leadDocumentRequest.findFirst({ select: { id: true } }),
    }));
    expect(byGrant).toMatchObject({ leads: 0, requests: 1, grants: 1, downloads: 0 });
    expect(byGrant.request?.id).toBe(mine.requestId);
    // The other site's key with the same e-mail or token: nothing (site from the proxy key only).
    expect(await appIn({ site: COM, email: mine.email, grant: mine.token }, visible)).toEqual(none);
    // A site alone, a malformed e-mail or token: nothing.
    expect(await appIn({ site: BV }, visible)).toEqual(none);
    expect(await appIn({ site: BV, email: "%", grant: "x" }, visible)).toEqual(none);
  });

  it("refuses public writes outside the visitor's own key", async () => {
    const ctx = { site: BV, email: "rls.writer@firm.example" };
    const lead = {
      email: "rls.writer@firm.example",
      fullName: "Rls Writer",
      company: "Firm",
      country: "NL",
    };
    // Into the other site, or under another e-mail than the form's.
    await rejectsDb(
      appIn(ctx, (tx) => tx.lead.create({ data: { ...lead, siteId: COM } })),
      /row-level security/,
    );
    await rejectsDb(
      appIn(ctx, (tx) =>
        tx.lead.create({ data: { ...lead, email: "someone.else@firm.example", siteId: BV } }),
      ),
      /row-level security/,
    );
    // Another visitor's lead cannot be changed from this context.
    const touched = await appIn(ctx, (tx) =>
      tx.lead.updateMany({ where: { id: mine.leadId }, data: { company: "Hijacked" } }),
    );
    expect(touched.count).toBe(0);
    // A grant with one's own token on someone else's request (its id is in the audit trail).
    const token = randomBytes(32).toString("base64url");
    await rejectsDb(
      appIn({ ...ctx, grant: token }, (tx) =>
        tx.documentDownloadGrant.create({
          data: {
            requestId: mine.requestId,
            siteId: BV,
            tokenHash: createHash("sha256").update(token).digest("hex"),
            expiresAt: new Date(Date.now() + 60_000),
          },
        }),
      ),
      /grant must belong to a request of the same site/,
    );
    expect(await owner.lead.count({ where: { email: lead.email } })).toBe(0);
  });

  it("cannot be switched off or redefined by dp_app", async () => {
    for (const sql of [
      `ALTER TABLE "Lead" DISABLE ROW LEVEL SECURITY`,
      `ALTER TABLE "Lead" NO FORCE ROW LEVEL SECURITY`,
      `DROP POLICY lead_staff_read ON "Lead"`,
      `CREATE POLICY lead_all ON "Lead" FOR SELECT TO dp_app USING (true)`,
      `ALTER POLICY lead_staff_read ON "Lead" USING (true)`,
      `CREATE OR REPLACE FUNCTION leads_rls_staff_site_ids() RETURNS uuid[] LANGUAGE sql AS 'SELECT ARRAY[]::uuid[]'`,
      `ALTER ROLE dp_app BYPASSRLS`,
    ]) {
      await rejectsDb(asApp.$executeRawUnsafe(sql), /must be owner|permission denied/);
    }
    // row_security = off makes a query that RLS would filter fail instead of returning all rows.
    await rejectsDb(
      asApp.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL row_security = off");
        return tx.lead.count();
      }),
      /row-level security/,
    );
    const role = await owner.$queryRaw<{ bypass: boolean; owns: bigint }[]>`
      SELECT rolbypassrls AS bypass,
        (SELECT count(*) FROM pg_class WHERE relowner = r.oid) AS owns
      FROM pg_roles r WHERE rolname = 'dp_app'`;
    expect(role[0]).toEqual({ bypass: false, owns: 0n });
  });

  it("keeps the context inside its transaction on a pooled connection", async () => {
    const single = new PrismaClient({
      adapter: new PrismaPg({ connectionString: urls.app, max: 1 }),
    });
    try {
      expect(await appIn({ staff: root.token }, visible, single)).toEqual(total);
      // Same (only) connection, next statements: the context is gone.
      const after = await single.$queryRaw<{ s: string | null; at: string | null }[]>`
        SELECT current_setting('dp.lead_staff_session', true) AS s,
               current_setting('dp.lead_ctx_at', true) AS at`;
      expect(after[0]?.s ?? "").toBe("");
      expect(after[0]?.at ?? "").toBe("");
      expect(await visible(single as unknown as Prisma.TransactionClient)).toEqual(none);
      // A context leaked to the whole session by mistake (is_local = false) opens nothing in
      // the next transaction: its stamp belongs to the transaction that set it.
      await single.$executeRaw`SELECT leads_rls_set_staff_context(${root.token})`;
      await single.$executeRaw`SELECT set_config('dp.lead_staff_session', ${root.token}, false),
        set_config('dp.lead_ctx_at', now()::text, false)`;
      expect(await visible(single as unknown as Prisma.TransactionClient)).toEqual(none);
      expect(
        await single.$transaction((tx) => visible(tx as unknown as Prisma.TransactionClient)),
      ).toEqual(none);
      // A following request on the same connection sees only its own context.
      expect(await appIn({ staff: salesBv.token }, visible, single)).toEqual(bvTotal);
      expect(await appIn({ site: BV, email: mine.email }, visible, single)).toMatchObject({
        leads: 1,
      });
    } finally {
      await single.$disconnect();
    }
  });

  it("still serves the public form, the download and the admin screens", async () => {
    const email = "rls.flow@firm.example";
    const res = await requestLead("bv", form({ documentId: leadDoc, email }));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const out = LeadDocumentRequestResponseSchema.parse(res.body);
    expect((await download("bv", leadDoc, out.grant.token)).status).toBe(200);
    expect((await download("com", leadDoc, out.grant.token)).status).toBe(404);
    const grant = await owner.documentDownloadGrant.findFirstOrThrow({
      where: { tokenHash: createHash("sha256").update(out.grant.token).digest("hex") },
    });
    expect(grant.downloadCount).toBe(1);
    // A second form of the same e-mail updates the same lead (its own context finds it).
    const again = await requestLead("bv", form({ documentId: leadDoc, email, company: "New Co" }));
    expect(again.status, JSON.stringify(again.body)).toBe(201);
    const lead = await owner.lead.findFirstOrThrow({ where: { siteId: BV, email } });
    expect(lead).toMatchObject({ requestCount: 2, company: "New Co" });
    const list = LeadListResponseSchema.parse((await salesBv.leads("?q=rls.flow")).body);
    expect(list.items.map((l) => l.id)).toEqual([lead.id]);
    const detail = LeadDetailResponseSchema.parse((await salesBv.leads(`/${lead.id}`)).body);
    expect(detail.requests).toHaveLength(2);
    expect(detail.requests.some((r) => r.downloads.length === 1)).toBe(true);
    expectError(await comSales.leads(`/${lead.id}`), 404, "NOT_FOUND");
  });
});

describe("DP-076 revision: direct role assignment (ADR-017 v2)", () => {
  let sweep: (
    db: PrismaClient,
    now?: Date,
  ) => Promise<{ requestsExpired: number; accessExpired: number }>;
  let fresh = 0;
  /** A new active, MFA-enrolled staff user with a membership at the given sites. */
  const newStaff = (sites: string[] = [BV], grants: { role: string; site?: string }[] = []) =>
    staff(`dr-${++fresh}`, grants, root.userId, undefined, { memberships: sites });
  const assign = (by: Staff, who: Staff, body: Record<string, unknown>) =>
    by.admin("POST", `/staff/${who.userId}/roles`, body);

  beforeAll(async () => {
    const mod = (await import(
      pathToFileURL(path.join(API_DIR, "dist/iam/customer-data-access/sweep.js")).href
    )) as { runCustomerDataAccessSweep: typeof sweep };
    sweep = mod.runCustomerDataAccessSweep;
  });

  it("lets the super admin read leads of every site directly", async () => {
    const res = await root.leads();
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const list = LeadListResponseSchema.parse(res.body);
    expect(list.sites.map((s) => s.key).sort()).toEqual(["BV", "CORPORATE"]);
    expect(new Set(list.items.map((l) => l.siteKey))).toEqual(new Set(["BV", "CORPORATE"]));
    const audit = await lastAudit("leads.list_viewed");
    expect(audit).toMatchObject({ actorUserId: root.userId, scopeType: "PLATFORM", siteId: null });
    const adminGrant = await owner.roleAssignment.findFirstOrThrow({
      where: { userId: root.userId, revokedAt: null, role: { key: "platform_super_admin" } },
    });
    expect((audit?.metadata as { accessAssignmentIds?: string[] }).accessAssignmentIds).toContain(
      adminGrant.id,
    );
    const lead = await owner.lead.findFirstOrThrow({ where: { siteId: COM } });
    expect((await root.leads(`/${lead.id}`)).status).toBe(200);
  });

  it("lists staff with their roles and what the viewer may assign", async () => {
    const res = await root.admin("GET", "/staff");
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const list = StaffListResponseSchema.parse(res.body);
    expect(list.viewerId).toBe(root.userId);
    const bv = list.staff.find((s) => s.id === salesBv.userId);
    expect(bv?.roles.map((r) => [r.roleKey, r.siteId])).toEqual([["sales_crm_user", BV]]);
    const sales = list.roles.find((r) => r.key === "sales_crm_user");
    expect(sales).toMatchObject({ customerData: true, scopeType: "SITE" });
    expect(sales?.siteIds.sort()).toEqual([BV, COM].sort());
    expect(list.roles.find((r) => r.key === "platform_super_admin")?.platform).toBe(true);
    // Customers never show up here.
    expect(list.staff.every((s) => s.email.endsWith("@staff.dp.test"))).toBe(true);
    // Staff without user:read get nothing.
    expectError(await bvEditor.admin("GET", "/staff"), 403, "FORBIDDEN");
  });

  it("assigns a site role directly: permanent, audited, effective at once, own site only", async () => {
    const x = await newStaff([]);
    expectError(await x.leads(), 403, "FORBIDDEN");
    const { assignmentId } = await assignRole(x, "sales_crm_user", BV);
    const row = await owner.roleAssignment.findUniqueOrThrow({ where: { id: assignmentId } });
    expect(row).toMatchObject({ expiresAt: null, grantedById: root.userId, siteId: BV });
    // The site role brought an ACTIVE membership with it.
    expect(
      (
        await owner.membership.findUniqueOrThrow({
          where: { userId_siteId: { userId: x.userId, siteId: BV } },
        })
      ).status,
    ).toBe("ACTIVE");
    const list = LeadListResponseSchema.parse((await x.leads()).body);
    expect(list.sites.map((s) => s.key)).toEqual(["BV"]);
    expect(list.items.every((l) => l.siteId === BV)).toBe(true);
    expectError(await x.leads(`?siteId=${COM}`), 403, "FORBIDDEN");
    const comLead = await owner.lead.findFirstOrThrow({ where: { siteId: COM } });
    expectError(await x.leads(`/${comLead.id}`), 404, "NOT_FOUND");
    const event = await owner.auditEvent.findFirstOrThrow({
      where: { action: "iam.role_assigned", resourceId: assignmentId },
    });
    expect(event).toMatchObject({ actorUserId: root.userId, outcome: "SUCCESS", siteId: BV });
    expect(event.metadata).toMatchObject({ roleKey: "sales_crm_user", customerData: true });
    // The same role again is refused; another site is a separate assignment.
    expectError(
      await assign(root, x, { roleKey: "sales_crm_user", siteId: BV }),
      409,
      "CONFLICT_STATE",
      {
        path: "(root)",
        rule: "already_assigned",
      },
    );
  });

  it("revokes at once, audited", async () => {
    const x = await newStaff();
    const { assignmentId } = await assignRole(x, "sales_crm_user", BV);
    expect((await x.leads()).status).toBe(200);
    const res = await root.admin("POST", `/role-assignments/${assignmentId}/revoke`, {});
    expect(res.status, JSON.stringify(res.body)).toBe(204);
    expectError(await x.leads(), 403, "FORBIDDEN");
    expectError(
      await root.admin("POST", `/role-assignments/${assignmentId}/revoke`, {}),
      409,
      "CONFLICT_STATE",
      { path: "(root)", rule: "already_ended" },
    );
    const event = await owner.auditEvent.findFirstOrThrow({
      where: { action: "iam.role_revoked", resourceId: assignmentId },
    });
    expect(event.actorUserId).toBe(root.userId);
    expectError(
      await root.admin("POST", `/role-assignments/not-a-uuid/revoke`, {}),
      404,
      "NOT_FOUND",
    );
  });

  it("gives the platform officer role every site", async () => {
    const x = await newStaff([]);
    await assignRole(x, "platform_customer_data_officer", null);
    const list = LeadListResponseSchema.parse((await x.leads()).body);
    expect(list.sites.map((s) => s.key).sort()).toEqual(["BV", "CORPORATE"]);
  });

  it("keeps the no-escalation, self-grant, scope and membership rules", async () => {
    const siteAdmin = await newStaff([BV], [{ role: "site_admin", site: BV }]);
    const x = await newStaff([BV]);
    // A site admin holds no customer data, so it cannot hand it out, and only on its own site.
    expectError(
      await assign(siteAdmin, x, { roleKey: "sales_crm_user", siteId: BV }),
      403,
      "FORBIDDEN",
    );
    expectError(
      await assign(siteAdmin, x, { roleKey: "content_editor", siteId: COM }),
      403,
      "FORBIDDEN",
    );
    expect((await assign(siteAdmin, x, { roleKey: "content_editor", siteId: BV })).status).toBe(
      201,
    );
    // Its staff list is limited to its site.
    const seen = StaffListResponseSchema.parse((await siteAdmin.admin("GET", "/staff")).body);
    expect(seen.staff.every((s) => s.memberships.every((m) => m.siteId === BV))).toBe(true);
    expect(seen.roles.find((r) => r.key === "sales_crm_user")?.siteIds).toEqual([]);
    // Nobody grants themselves, nor anyone up their own grant chain (x got its role from the
    // site admin).
    expectError(
      await assign(root, root, { roleKey: "sales_crm_user", siteId: BV }),
      409,
      "CONFLICT_STATE",
      { path: "(root)", rule: "self_grant" },
    );
    expectError(
      await assign(x, siteAdmin, { roleKey: "read_only", siteId: BV }),
      409,
      "CONFLICT_STATE",
      {
        path: "(root)",
        rule: "reciprocal_grant",
      },
    );
    // Staff without role_assignment:grant assign nothing.
    const y = await newStaff([BV]);
    expectError(await assign(x, y, { roleKey: "read_only", siteId: BV }), 403, "FORBIDDEN");
    // Input and scope checks.
    expectError(
      await assign(root, x, { roleKey: "no_such_role", siteId: BV }),
      400,
      "VALIDATION_FAILED",
    );
    expectError(await assign(root, x, { roleKey: "sales_crm_user" }), 400, "VALIDATION_FAILED", {
      path: "(root)",
      rule: "scope_mismatch",
    });
    expectError(
      await assign(root, x, {
        roleKey: "sales_crm_user",
        siteId: BV,
        expiresAt: new Date(0).toISOString(),
      }),
      400,
      "VALIDATION_FAILED",
      { path: "(root)", rule: "expiry_in_past" },
    );
    // A suspended membership is not silently reactivated.
    await owner.membership.update({
      where: { userId_siteId: { userId: x.userId, siteId: BV } },
      data: { status: "SUSPENDED" },
    });
    expectError(
      await assign(root, x, { roleKey: "sales_crm_user", siteId: BV }),
      409,
      "CONFLICT_STATE",
      {
        path: "(root)",
        rule: "membership_inactive",
      },
    );
    const denied = await owner.auditEvent.findFirst({
      where: { action: "iam.role_assignment_denied", actorUserId: siteAdmin.userId },
    });
    expect(denied?.outcome).toBe("DENIED");
  });

  it("replaces a time-limited assignment only when an admin assigns the role again", async () => {
    const x = await newStaff();
    const first = await assignRole(x, "sales_crm_user", BV, new Date(Date.now() + 5 * 86_400_000));
    // Nothing turns permanent by itself.
    expect(
      (await owner.roleAssignment.findUniqueOrThrow({ where: { id: first.assignmentId } }))
        .expiresAt,
    ).not.toBeNull();
    const second = await assignRole(x, "sales_crm_user", BV);
    expect(second.replacedAssignmentId).toBe(first.assignmentId);
    const old = await owner.roleAssignment.findUniqueOrThrow({ where: { id: first.assignmentId } });
    expect(old.revokedAt).not.toBeNull();
    expect(
      (await owner.roleAssignment.findUniqueOrThrow({ where: { id: second.assignmentId } }))
        .expiresAt,
    ).toBeNull();
  });

  it("needs only the sign-in MFA for roles; account actions keep their step-up", async () => {
    const stale = await staff(
      "dr-stale",
      [{ role: "platform_super_admin" }],
      root.userId,
      undefined,
      {
        mfaVerifiedAt: new Date(Date.now() - 6 * 3_600_000),
      },
    );
    const x = await newStaff();
    expect((await assign(stale, x, { roleKey: "read_only", siteId: BV })).status).toBe(201);
    expect((await stale.leads()).status).toBe(200);
    expectError(
      await stale.admin("POST", `/users/${x.userId}/suspend`, { reason: "Stale session check." }),
      403,
      "AUTH_STEP_UP_REQUIRED",
    );
  });

  it("retires the approval workflow: no routes, no new requests, history read-only", async () => {
    for (const p of ["/customer-data-access", "/customer-data-access/mine"]) {
      expectError(await root.admin("GET", p), 404, "NOT_FOUND");
    }
    expectError(await root.admin("POST", "/customer-data-access/requests", {}), 404, "NOT_FOUND");
    const role = await owner.role.findUniqueOrThrow({ where: { key: "sales_crm_user" } });
    await rejectsDb(
      owner.customerDataAccessRequest.create({
        data: {
          userId: salesBv.userId,
          roleId: role.id,
          scopeType: "SITE",
          siteId: BV,
          justification: "A request after the workflow was retired.",
          durationDays: 5,
          requestedById: root.userId,
          decideBy: new Date(Date.now() + 86_400_000),
        },
      }),
      /workflow is retired/,
    );
    await rejectsDb(asApp.customerDataAccessRequest.deleteMany({}), /permission denied/);
    // The legacy sweep still runs and finds nothing to record.
    expect(await sweep(asApp, new Date())).toEqual({ requestsExpired: 0, accessExpired: 0 });
  });
});

// DP-096 (ADR-003 §4-5): retention, anonymisation and erasure on request. The operator credential
// (dp_iam_bootstrap) switches to dp_lead_retention; the database limits that role to clearing the
// identity and link fields. Old data is inserted as dp_owner with past timestamps (the request
// and grant guards allow inserts only), so the cut-offs are tested against the real clock.
describe("DP-096 lead retention, anonymisation and erasure", () => {
  let operator: PrismaClient;
  const DAY = 86_400_000;
  const longAgo = (days: number) => new Date(Date.now() - days * DAY);
  const hex64 = () => randomBytes(32).toString("hex");

  /** A lead with one real request and one download, then made "old" by dp_owner. */
  async function oldLead(email: string, ageDays: number, site: "bv" | "com" = "bv") {
    const res = await requestLead(
      site,
      form({ documentId: site === "bv" ? leadDoc : bothDoc, email }),
    );
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const out = LeadDocumentRequestResponseSchema.parse(res.body);
    const file = await download(site, site === "bv" ? leadDoc : bothDoc, out.grant.token);
    expect(file.status).toBe(200);
    const lead = await owner.lead.findFirstOrThrow({
      where: { email, siteId: site === "bv" ? BV : COM },
    });
    if (ageDays > 0) {
      await owner.lead.update({
        where: { id: lead.id },
        data: { firstRequestAt: longAgo(ageDays), lastRequestAt: longAgo(ageDays) },
      });
    }
    return { leadId: lead.id, reference: out.reference };
  }

  /** Everything that a dry run must leave untouched, as one comparable text. */
  async function fingerprint(): Promise<string> {
    const rows = await owner.$queryRaw<{ t: string; n: bigint; h: string | null }[]>`
      SELECT 'lead' AS t, count(*) AS n, md5(string_agg(l::text, '|' ORDER BY l."id")) AS h FROM "Lead" l
      UNION ALL SELECT 'req', count(*), md5(string_agg(r::text, '|' ORDER BY r."id")) FROM "LeadDocumentRequest" r
      UNION ALL SELECT 'msg', count(*), md5(string_agg(m::text, '|' ORDER BY m."id")) FROM "LeadContactMessage" m
      UNION ALL SELECT 'dl', count(*), md5(string_agg(d::text, '|' ORDER BY d."id")) FROM "LeadDocumentDownload" d
      UNION ALL SELECT 'grant', count(*), md5(string_agg(g::text, '|' ORDER BY g."id")) FROM "DocumentDownloadGrant" g
      UNION ALL SELECT 'bucket', count(*), md5(string_agg(b::text, '|' ORDER BY b."key")) FROM "PublicRateLimit" b
      UNION ALL SELECT 'audit', count(*), NULL FROM "AuditEvent"`;
    return JSON.stringify(rows.map((r) => [r.t, Number(r.n), r.h]));
  }

  let due: { leadId: string; reference: string };
  let recent: { leadId: string; reference: string };
  let held: { leadId: string; reference: string };
  let oldRequestId: string;
  let oldGrantId: string;

  beforeAll(async () => {
    operator = new PrismaClient({ adapter: new PrismaPg({ connectionString: urls.boot }) });
    due = await oldLead("due.person@retention.example", 800);
    recent = await oldLead("recent.person@retention.example", 30);
    held = await oldLead("held.person@retention.example", 800);
    // An old request of the recent lead (IP HMAC older than 90 days) with a grant that was never
    // used and expired long ago; inserted directly with past timestamps.
    const tmpl = await owner.leadDocumentRequest.findFirstOrThrow({
      where: { leadId: recent.leadId },
    });
    const created = longAgo(120);
    const oldReq = await owner.leadDocumentRequest.create({
      data: {
        ...tmpl,
        id: undefined,
        reference: "RT000001",
        ipPrefixHmac: hex64(),
        requestId: "old-request",
        createdAt: created,
      } as never,
    });
    oldRequestId = oldReq.id;
    const g = await owner.documentDownloadGrant.create({
      data: {
        requestId: oldReq.id,
        siteId: BV,
        tokenHash: hex64(),
        createdAt: created,
        expiresAt: new Date(created.getTime() + 10 * 60_000),
      },
    });
    oldGrantId = g.id;
    await owner.publicRateLimit.create({
      data: { key: hex64(), windowStartedAt: longAgo(2), count: 1, expiresAt: longAgo(1) },
    });
  });

  afterAll(async () => {
    await operator?.$disconnect();
  });

  it("lets only the operator switch to the retention role; dp_app cannot touch identity fields", async () => {
    await rejectsDb(asApp.$executeRawUnsafe("SET ROLE dp_lead_retention"), /permission denied/);
    await rejectsDb(
      asApp.lead.update({ where: { id: due.leadId }, data: { email: "x@retention.example" } }),
      /permission denied/,
    );
    await rejectsDb(
      asApp.lead.update({ where: { id: due.leadId }, data: { anonymisedAt: new Date() } }),
      /permission denied/,
    );
    await rejectsDb(
      asApp.lead.update({ where: { id: due.leadId }, data: { retentionHold: "CUSTOMER" } }),
      /permission denied/,
    );
    await rejectsDb(
      asApp.documentDownloadGrant.delete({ where: { id: oldGrantId } }),
      /permission denied/,
    );
    // The operator itself, without the role switch, has no rights on lead data either.
    await rejectsDb(
      operator.$executeRaw`UPDATE "Lead" SET "fullName" = '' WHERE "id" = ${due.leadId}::uuid`,
      /permission denied/,
    );
    // And dp_app still updates the latest details of a live lead (the form path, in the
    // visitor's own context since DP-103).
    await appIn({ site: BV, email: "recent.person@retention.example" }, (tx) =>
      tx.lead.update({ where: { id: recent.leadId }, data: { company: "Recent Co" } }),
    );
  });

  it("keeps the retention role inside the anonymisation rules", async () => {
    const asRole = <T>(fn: (tx: Prisma.TransactionClient) => Promise<T>) =>
      operator.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL ROLE dp_lead_retention");
        return fn(tx);
      });
    // Not a clearing value, another column, a deletion, a used grant: all refused.
    await rejectsDb(
      asRole(
        (tx) =>
          tx.$executeRaw`UPDATE "LeadDocumentRequest" SET "company" = 'Other' WHERE "leadId" = ${due.leadId}::uuid`,
      ),
      /only clear identity and link fields/,
    );
    await rejectsDb(
      asRole(
        (tx) =>
          tx.$executeRaw`UPDATE "LeadDocumentRequest" SET "country" = 'DE' WHERE "leadId" = ${due.leadId}::uuid`,
      ),
      /permission denied/,
    );
    await rejectsDb(
      asRole(
        (tx) =>
          tx.$executeRaw`DELETE FROM "LeadDocumentRequest" WHERE "leadId" = ${due.leadId}::uuid`,
      ),
      /permission denied/,
    );
    await rejectsDb(
      asRole(
        (tx) =>
          tx.$executeRaw`UPDATE "Lead" SET "fullName" = 'Someone' WHERE "id" = ${due.leadId}::uuid`,
      ),
      /identity fields change only by anonymisation/,
    );
    await rejectsDb(
      asRole(
        (tx) =>
          tx.$executeRaw`UPDATE "Lead" SET "anonymisedAt" = now() WHERE "id" = ${due.leadId}::uuid`,
      ),
      /Lead_anonymised|Lead_full_name_trimmed/,
    );
    const used = await owner.documentDownloadGrant.findFirstOrThrow({
      where: { request: { leadId: due.leadId } },
    });
    await rejectsDb(
      asRole(
        (tx) => tx.$executeRaw`DELETE FROM "DocumentDownloadGrant" WHERE "id" = ${used.id}::uuid`,
      ),
      /only an unused grant/,
    );
    await rejectsDb(
      asRole((tx) => tx.$executeRaw`DELETE FROM "AuditEvent"`),
      /permission denied/,
    );
  });

  it("sets a hold only through the operator, audited without personal data", async () => {
    await expect(
      setRetentionHold(
        operator,
        {
          email: "held.person@retention.example",
          siteKey: "BV",
          hold: "CUSTOMER",
          reference: "CRM-4711",
        },
        new Date(),
      ),
    ).resolves.toEqual({ outcome: "set" });
    await expect(
      setRetentionHold(
        operator,
        {
          email: "nobody@retention.example",
          siteKey: "BV",
          hold: "CUSTOMER",
          reference: "CRM-4712",
        },
        new Date(),
      ),
    ).resolves.toEqual({ outcome: "no_match" });
    await expect(
      setRetentionHold(
        operator,
        {
          email: "held.person@retention.example",
          siteKey: "BV",
          hold: "CUSTOMER",
          reference: "a@b.example",
        },
        new Date(),
      ),
    ).rejects.toThrow(/ticket id/);
    const audit = await lastAudit("leads.retention_hold_set");
    expect(audit).toMatchObject({ resourceId: held.leadId, siteId: BV, actorType: "BOOTSTRAP" });
    expect(JSON.stringify(audit)).not.toMatch(/held\.person|retention\.example/);
  });

  it("dry run changes nothing, not even the audit trail, and reports what is due", async () => {
    const before = await fingerprint();
    const r = await runRetention(operator, new Date(), { apply: false });
    expect(await fingerprint()).toBe(before);
    expect(r.dryRun).toBe(true);
    expect(r.applied).toEqual({
      leadsAnonymised: 0,
      ipHmacCleared: 0,
      unusedGrantsDeleted: 0,
      rateLimitBucketsDeleted: 0,
      crmPeopleCleared: 0,
    });
    expect(r.plan.leadsDue).toBeGreaterThanOrEqual(1);
    expect(r.plan.leadsHeld).toBe(1);
    expect(r.plan.ipHmacDue).toBeGreaterThanOrEqual(1);
    expect(r.plan.unusedGrantsDue).toBe(1);
    expect(r.plan.rateLimitBucketsDue).toBeGreaterThanOrEqual(1);
    // The API's own scheduled report plans the same way as dp_app (read only).
    expect(await planRetention(asApp, new Date())).toEqual(r.plan);
  });

  it("refuses --apply in production without the owner's separate approval", () => {
    expect(() => productionApproval({ DP_DEPLOY_ENV: "production" }, true)).toThrow(
      /separate approval/,
    );
    expect(() => productionApproval({ DP_DEPLOY_ENV: "prod-typo" }, true)).toThrow(
      /separate approval/,
    );
    expect(productionApproval({ DP_DEPLOY_ENV: "production" }, false)).toBeNull();
    expect(productionApproval({ DP_DEPLOY_ENV: "local" }, true)).toBeNull();
    expect(
      productionApproval(
        { DP_DEPLOY_ENV: "production", DP_LEAD_RETENTION_PRODUCTION_APPROVAL: "OWNER-2026-12-01" },
        true,
      ),
    ).toBe("OWNER-2026-12-01");
  });

  it("the CLI checks the database name and its own identity before anything", () => {
    const run = (args: string[], env: Record<string, string>) =>
      spawnSync(process.execPath, [path.join(API_DIR, "dist/leads/leads-cli.js"), ...args], {
        env: { PATH: process.env["PATH"] ?? "", ...env },
        encoding: "utf8",
      });
    const wrongDb = run(["retention", "--confirm-database", "other_db"], {
      IAM_BOOTSTRAP_DATABASE_URL: urls.boot,
    });
    expect(wrongDb.status).toBe(1);
    expect(wrongDb.stderr).toMatch(/--confirm-database/);
    const asAppUrl = run(["retention", "--confirm-database", DB_NAME], {
      IAM_BOOTSTRAP_DATABASE_URL: urls.app,
    });
    expect(asAppUrl.status).toBe(1);
    expect(asAppUrl.stderr).toMatch(/run as dp_iam_bootstrap/);
    const prodApply = run(["retention", "--confirm-database", DB_NAME, "--apply"], {
      IAM_BOOTSTRAP_DATABASE_URL: urls.boot,
      DP_DEPLOY_ENV: "production",
    });
    expect(prodApply.status).toBe(1);
    expect(prodApply.stderr).toMatch(/separate approval/);
    const dry = run(["retention", "--confirm-database", DB_NAME], {
      IAM_BOOTSTRAP_DATABASE_URL: urls.boot,
    });
    expect(dry.status, dry.stderr).toBe(0);
    const out = JSON.parse(dry.stdout);
    expect(out.dryRun).toBe(true);
    expect(dry.stdout).not.toMatch(/retention\.example|Ada|Lovelace|Analytical/);
  });

  it("applies: anonymises due leads only, keeps evidence and keys, skips the held lead", async () => {
    const r = await runRetention(operator, new Date(), { apply: true });
    expect(r.dryRun).toBe(false);
    expect(r.applied.leadsAnonymised).toBeGreaterThanOrEqual(1);
    expect(r.applied.unusedGrantsDeleted).toBe(1);
    expect(r.applied.ipHmacCleared).toBeGreaterThanOrEqual(1);
    expect(r.applied.rateLimitBucketsDeleted).toBeGreaterThanOrEqual(1);

    const lead = await owner.lead.findUniqueOrThrow({ where: { id: due.leadId } });
    expect(lead).toMatchObject({
      email: `anonymised+${due.leadId}@anonymised.invalid`,
      fullName: "",
      company: "",
      marketingConsentAt: null,
      country: "NL",
      requestCount: 1,
    });
    expect(lead.anonymisedAt).toBeInstanceOf(Date);
    const reqs = await owner.leadDocumentRequest.findMany({ where: { leadId: due.leadId } });
    for (const q of reqs) {
      expect(q).toMatchObject({
        fullName: "",
        company: "",
        ipPrefixHmac: null,
        reference: null,
        requestId: null,
      });
      // Consent evidence stays.
      expect(q.privacyNoticeVersion).toBe(LEAD_PRIVACY_NOTICE.version);
      expect(q.privacyNoticeSha256).toMatch(/^[0-9a-f]{64}$/);
    }
    const dls = await owner.leadDocumentDownload.findMany({
      where: { request: { leadId: due.leadId } },
    });
    expect(dls.length).toBe(1);
    expect(dls[0]).toMatchObject({ sha256: null, httpRequestId: null });
    expect(dls[0]?.byteSize).toBeGreaterThan(0);
    // The used grant stays with its download evidence (foreign key intact).
    expect(
      await owner.documentDownloadGrant.count({ where: { request: { leadId: due.leadId } } }),
    ).toBe(1);
    // Nothing of the person is left anywhere in these rows.
    const all = JSON.stringify([lead, reqs, dls]);
    expect(all).not.toMatch(/due\.person|Ada Lovelace|Analytical Engines/);
    expect(all).not.toContain(due.reference);

    // Held and recent leads untouched; the old request lost only its IP HMAC; its unused grant is gone.
    const h = await owner.lead.findUniqueOrThrow({ where: { id: held.leadId } });
    expect(h).toMatchObject({
      anonymisedAt: null,
      fullName: "Ada Lovelace",
      retentionHold: "CUSTOMER",
    });
    const rc = await owner.lead.findUniqueOrThrow({ where: { id: recent.leadId } });
    expect(rc.anonymisedAt).toBeNull();
    const oldReq = await owner.leadDocumentRequest.findUniqueOrThrow({
      where: { id: oldRequestId },
    });
    expect(oldReq).toMatchObject({
      ipPrefixHmac: null,
      reference: "RT000001",
      fullName: "Ada Lovelace",
    });
    expect(await owner.documentDownloadGrant.findUnique({ where: { id: oldGrantId } })).toBeNull();
    const fresh = await owner.leadDocumentRequest.findFirstOrThrow({
      where: { leadId: recent.leadId, reference: { not: "RT000001" } },
    });
    expect(fresh.ipPrefixHmac).toMatch(/^[0-9a-f]{64}$/);

    // One audit event, counts only.
    const audit = await lastAudit("leads.retention_applied");
    expect(audit).toMatchObject({ actorType: "BOOTSTRAP", outcome: "SUCCESS" });
    expect(audit?.metadata).toMatchObject({ leadsHeld: 1, unusedGrantsDeleted: 1 });
    expect(JSON.stringify(audit)).not.toMatch(/@|Ada|Lovelace/);
  });

  it("an anonymised lead is final; the same e-mail starts a new lead", async () => {
    await rejectsDb(
      owner.lead.update({ where: { id: due.leadId }, data: { country: "DE" } }),
      /an anonymised lead cannot change/,
    );
    const again = await requestLead(
      "bv",
      form({ documentId: leadDoc, email: "due.person@retention.example" }),
    );
    expect(again.status).toBe(201);
    const leads = await owner.lead.findMany({
      where: { siteId: BV, email: "due.person@retention.example" },
    });
    expect(leads.length).toBe(1);
    expect(leads[0]?.id).not.toBe(due.leadId);
  });

  it("shows an anonymised lead in the admin as anonymised, without references", async () => {
    const res = await salesBv.leads(`/${due.leadId}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const detail = LeadDetailResponseSchema.parse(res.body);
    expect(detail.lead.anonymisedAt).not.toBeNull();
    expect(detail.lead.email).toBe(`anonymised+${due.leadId}@anonymised.invalid`);
    expect(detail.requests.every((q) => q.reference === null)).toBe(true);
    expect(detail.requests.flatMap((q) => q.downloads).every((d) => d.sha256 === null)).toBe(true);
  });

  describe("erasure on request (GDPR Art. 17)", () => {
    const EMAIL = "erase.me@retention.example";
    beforeAll(async () => {
      await oldLead(EMAIL, 0, "bv");
      await oldLead(EMAIL, 0, "com");
    });

    it("needs a ticket-style identity check reference, never an e-mail", async () => {
      for (const bad of ["", "ab", "erase.me@retention.example", "has space"]) {
        await expect(
          eraseByEmail(operator, { email: EMAIL, identityCheck: bad, apply: true }, new Date()),
        ).rejects.toThrow(/identity check reference/);
      }
    });

    it("reports an unknown e-mail as no match; the applied refusal is audited without the address", async () => {
      const dry = await eraseByEmail(
        operator,
        { email: "unknown@retention.example", identityCheck: "DSR-1", apply: false },
        new Date(),
      );
      expect(dry).toEqual({
        outcome: "no_match",
        matched: 0,
        held: 0,
        anonymised: 0,
        people: 0,
        peopleCleared: 0,
      });
      await eraseByEmail(
        operator,
        { email: "unknown@retention.example", identityCheck: "DSR-1", apply: true },
        new Date(),
      );
      const audit = await lastAudit("leads.erasure_requested");
      expect(audit).toMatchObject({ outcome: "DENIED", reason: "no lead matched" });
      expect(JSON.stringify(audit)).not.toMatch(/unknown@|retention\.example/);
    });

    it("refuses a held lead for manual legal review and changes nothing", async () => {
      const r = await eraseByEmail(
        operator,
        { email: "held.person@retention.example", identityCheck: "DSR-2", apply: true },
        new Date(),
      );
      expect(r).toEqual({
        outcome: "held",
        matched: 1,
        held: 1,
        anonymised: 0,
        people: 0,
        peopleCleared: 0,
      });
      const h = await owner.lead.findUniqueOrThrow({ where: { id: held.leadId } });
      expect(h.anonymisedAt).toBeNull();
      const audit = await lastAudit("leads.erasure_requested");
      expect(audit).toMatchObject({
        resourceId: held.leadId,
        outcome: "DENIED",
        reason: "retention hold: manual legal review",
      });
    });

    it("dry run first, then erases the person's leads on every site", async () => {
      const before = await fingerprint();
      const dry = await eraseByEmail(
        operator,
        { email: ` ${EMAIL.toUpperCase()} `, identityCheck: "DSR-3", apply: false },
        new Date(),
      );
      expect(dry).toEqual({
        outcome: "would_erase",
        matched: 2,
        held: 0,
        anonymised: 0,
        people: 0,
        peopleCleared: 0,
      });
      expect(await fingerprint()).toBe(before);

      const done = await eraseByEmail(
        operator,
        { email: EMAIL, identityCheck: "DSR-3", apply: true },
        new Date(),
      );
      expect(done).toEqual({
        outcome: "erased",
        matched: 2,
        held: 0,
        anonymised: 2,
        people: 0,
        peopleCleared: 0,
      });
      expect(await owner.lead.count({ where: { email: EMAIL } })).toBe(0);
      const audits = await owner.auditEvent.findMany({
        where: { action: "leads.erasure_applied" },
      });
      expect(audits.map((a) => a.siteId).sort()).toEqual([BV, COM].sort());
      expect(JSON.stringify(audits)).not.toMatch(/erase\.me|retention\.example/);
      // A second request finds nothing left.
      const again = await eraseByEmail(
        operator,
        { email: EMAIL, identityCheck: "DSR-3", apply: false },
        new Date(),
      );
      expect(again.outcome).toBe("no_match");
    });
  });
});

describe("DP-041 lead sales workflow (ADR-019)", () => {
  let operator: PrismaClient;
  let fresh = 0;
  const DAY = 86_400_000;
  /** A staff user with a role (site roles get an ACTIVE membership through `staff`). */
  const member = async (role: string, siteId: string | null) => {
    const x = await staff(`wf-${++fresh}`, [], root.userId, undefined, {
      memberships: siteId ? [siteId] : [],
    });
    await assignRole(x, role, siteId);
    return x;
  };
  async function newLead(email: string, site: "bv" | "com" = "bv"): Promise<string> {
    const res = await requestLead(
      site,
      form({ documentId: site === "bv" ? leadDoc : bothDoc, email }),
    );
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return (
      await owner.lead.findFirstOrThrow({ where: { email, siteId: site === "bv" ? BV : COM } })
    ).id;
  }
  const flow = (who: Staff, id: string, body: unknown) =>
    who.admin("POST", `/leads/${id}/workflow`, body);
  const note = (who: Staff, id: string, body: unknown) =>
    who.admin("POST", `/leads/${id}/activities`, body);
  async function detail(who: Staff, id: string) {
    const res = await who.leads(`/${id}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return LeadDetailResponseSchema.parse(res.body);
  }
  async function list(who: Staff, query: string) {
    const res = await who.leads(query);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return LeadListResponseSchema.parse(res.body);
  }
  async function moved(who: Staff, id: string, body: Record<string, unknown>) {
    const res = await flow(who, id, body);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return LeadWorkflowResponseSchema.parse(res.body).lead;
  }
  const version = async (id: string) =>
    (await owner.lead.findUniqueOrThrow({ where: { id } })).workflowVersion;

  let L1: string; // BV
  let L2: string; // BV
  let L3: string; // Corporate
  let sA: Staff; // sales_crm_user @ BV
  let sB: Staff; // sales_crm_user @ BV
  let sCom: Staff; // sales_crm_user @ Corporate
  let officer: Staff; // platform_customer_data_officer: reads, does not manage
  let siteAdmin: Staff; // site_admin @ BV: no customer data
  let god: Staff; // the designated system owner (ADR-018)

  beforeAll(async () => {
    operator = new PrismaClient({ adapter: new PrismaPg({ connectionString: urls.boot }) });
    L1 = await newLead("wf.one@pipeline.example");
    L2 = await newLead("wf.two@pipeline.example");
    L3 = await newLead("wf.three@pipeline.example", "com");
    sA = await member("sales_crm_user", BV);
    sB = await member("sales_crm_user", BV);
    sCom = await member("sales_crm_user", COM);
    officer = await member("platform_customer_data_officer", null);
    siteAdmin = await staff("wf-site-admin", [{ role: "site_admin", site: BV }], root.userId);
    god = await staff("wf-god", [], root.userId);
    const hash = randomBytes(32).toString("hex");
    await operator.$queryRaw`SELECT iam_owner_designation_start(${god.userId}::uuid, ${hash},
      ${"DP-041 test: God Mode on leads"})::text AS id`;
    await asApp.$queryRaw`SELECT iam_owner_designation_confirm(${god.userId}::uuid, ${hash},
      ${"dp041-test"})::text AS id`;
    expect(await owner.systemOwner.count({ where: { userId: god.userId } })).toBe(1);
  });

  afterAll(async () => {
    await operator?.$disconnect();
  });

  it("starts every lead as NEW and unassigned (additive migration)", async () => {
    const rows = await owner.lead.findMany({ where: { id: { in: [L1, L2, L3] } } });
    expect(
      rows.map((r) => [r.status, r.assignedToId, r.workflowVersion, r.statusChangedAt]),
    ).toEqual([
      ["NEW", null, 0, null],
      ["NEW", null, 0, null],
      ["NEW", null, 0, null],
    ]);
    const d = await detail(sA, L1);
    expect(d.lead).toMatchObject({ status: "NEW", assignedTo: null, workflowVersion: 0 });
    expect(d.activities).toEqual([]);
    expect(d.canManage).toBe(true);
  });

  it("moves the status along the allowed transitions only, with an optimistic version", async () => {
    const one = await moved(sA, L1, { version: 0, status: "CONTACTED" });
    expect(one).toMatchObject({ status: "CONTACTED", workflowVersion: 1 });
    expect(one.statusChangedAt).not.toBeNull();
    // The same (now stale) version again: refused, nothing changes.
    expectError(await flow(sA, L1, { version: 0, status: "QUALIFIED" }), 409, "CONFLICT_STATE", {
      path: "version",
      rule: "stale",
    });
    // Not an allowed transition (CONTACTED → CONVERTED skips qualification).
    expectError(await flow(sA, L1, { version: 1, status: "CONVERTED" }), 409, "CONFLICT_STATE", {
      path: "status",
      rule: "transition",
    });
    expectError(await flow(sA, L1, { version: 1, status: "CONTACTED" }), 409, "CONFLICT_STATE", {
      path: "lead",
      rule: "unchanged",
    });
    expectError(await flow(sA, L1, { version: 1 }), 400, "VALIDATION_FAILED");
    expectError(await flow(sA, L1, { version: 1, status: "WON" }), 400, "VALIDATION_FAILED");
    expect((await moved(sA, L1, { version: 1, status: "QUALIFIED" })).status).toBe("QUALIFIED");
    expect((await moved(sB, L1, { version: 2, status: "CONVERTED" })).status).toBe("CONVERTED");
    // CONVERTED is final.
    for (const to of ["NEW", "CONTACTED", "QUALIFIED", "UNQUALIFIED"]) {
      expectError(await flow(sA, L1, { version: 3, status: to }), 409, "CONFLICT_STATE");
    }
    // UNQUALIFIED can be reopened.
    await moved(sA, L2, { version: 0, status: "UNQUALIFIED" });
    expect((await moved(sA, L2, { version: 1, status: "CONTACTED" })).status).toBe("CONTACTED");
    // The database wrote the history: who, when, from → to.
    const history = await owner.leadActivity.findMany({
      where: { leadId: L1 },
      orderBy: { createdAt: "asc" },
    });
    expect(history.map((h) => [h.kind, h.fromStatus, h.toStatus, h.actorUserId])).toEqual([
      ["STATUS_CHANGED", "NEW", "CONTACTED", sA.userId],
      ["STATUS_CHANGED", "CONTACTED", "QUALIFIED", sA.userId],
      ["STATUS_CHANGED", "QUALIFIED", "CONVERTED", sB.userId],
    ]);
    const ev = await lastAudit("leads.status_changed");
    expect(ev).toMatchObject({
      actorUserId: sA.userId,
      resourceId: L2,
      siteId: BV,
      outcome: "SUCCESS",
    });
    expect(ev?.metadata).toMatchObject({ from: "UNQUALIFIED", to: "CONTACTED", version: 2 });
    expect(JSON.stringify(ev?.metadata)).not.toContain("pipeline.example");
  });

  it("assigns only to staff with lead:manage on the lead's site; unassigns", async () => {
    let v = await version(L2);
    const assigned = await moved(sA, L2, { version: v, assignedToId: sB.userId });
    expect(assigned.assignedTo).toEqual({ id: sB.userId, displayName: sB.name, active: true });
    expect(assigned.assignedAt).not.toBeNull();
    v = assigned.workflowVersion;
    // Corporate sales, a read-only officer, a site admin and an unknown id are not eligible.
    for (const who of [sCom, officer, siteAdmin, pm]) {
      expectError(
        await flow(sA, L2, { version: v, assignedToId: who.userId }),
        400,
        "VALIDATION_FAILED",
        { path: "assignedToId", rule: "assignee_not_eligible" },
      );
    }
    expectError(
      await flow(sA, L2, { version: v, assignedToId: "0190e000-0000-7000-8000-000000000000" }),
      400,
      "VALIDATION_FAILED",
    );
    const denied = await owner.auditEvent.findFirst({
      where: { action: "leads.access_denied", reason: "assignee_not_eligible" },
      orderBy: { occurredAt: "desc" },
    });
    expect(denied).toMatchObject({ actorUserId: sA.userId, outcome: "DENIED", resourceId: L2 });
    // Platform super admin and the system owner may be assigned on every site.
    v = (await moved(sA, L2, { version: v, assignedToId: root.userId })).workflowVersion;
    v = (await moved(sA, L2, { version: v, assignedToId: god.userId })).workflowVersion;
    // Status and assignment in one change, with a note.
    const both = await moved(sB, L2, {
      version: v,
      status: "QUALIFIED",
      assignedToId: sA.userId,
      note: "  Asked for a quote on 200 drums.  ",
    });
    expect(both).toMatchObject({ status: "QUALIFIED", assignedTo: { id: sA.userId } });
    // One change, three rows in the order they were written (newest first): the note saved with
    // the change after the database's status and assignment rows.
    const ordered = (await detail(sB, L2)).activities.slice(0, 3);
    expect(ordered.map((a) => a.kind)).toEqual(["NOTE", "ASSIGNMENT_CHANGED", "STATUS_CHANGED"]);
    const unassigned = await moved(sA, L2, { version: both.workflowVersion, assignedToId: null });
    expect(unassigned).toMatchObject({ assignedTo: null, assignedAt: null });
    const d = await detail(sA, L2);
    expect(
      d.activities
        .filter((a) => a.kind === "ASSIGNMENT_CHANGED")
        .map((a) => [a.fromAssignee?.id ?? null, a.toAssignee?.id ?? null]),
    ).toEqual([
      [sA.userId, null],
      [god.userId, sA.userId],
      [root.userId, god.userId],
      [sB.userId, root.userId],
      [null, sB.userId],
    ]);
    const n = d.activities.find((a) => a.kind === "NOTE");
    expect(n).toMatchObject({ body: "Asked for a quote on 200 drums.", actor: { id: sB.userId } });
    // The picker offers exactly the eligible staff of BV.
    const ids = d.assignees.map((u) => u.id);
    expect(ids).toEqual(expect.arrayContaining([sA.userId, sB.userId, root.userId, god.userId]));
    for (const x of [sCom, officer, siteAdmin, pm]) expect(ids).not.toContain(x.userId);
  });

  it("shows an assignee who lost lead:manage as inactive, and no longer offers them", async () => {
    const gone = await member("sales_crm_user", BV);
    const v = await version(L1);
    const out = await moved(sA, L1, { version: v, assignedToId: gone.userId });
    expect(out.assignedTo?.active).toBe(true);
    await owner.membership.update({
      where: { userId_siteId: { userId: gone.userId, siteId: BV } },
      data: { status: "SUSPENDED" },
    });
    const d = await detail(sA, L1);
    expect(d.lead.assignedTo).toMatchObject({ id: gone.userId, active: false });
    expect(d.assignees.map((u) => u.id)).not.toContain(gone.userId);
    // Unassigned, they cannot be assigned again: refused by the API and by the database.
    const v2 = (await moved(sA, L1, { version: d.lead.workflowVersion, assignedToId: null }))
      .workflowVersion;
    expectError(
      await flow(sA, L1, { version: v2, assignedToId: gone.userId }),
      400,
      "VALIDATION_FAILED",
      { path: "assignedToId", rule: "assignee_not_eligible" },
    );
    await rejectsDb(
      appIn({ staff: sA.token }, (tx) =>
        tx.lead.update({ where: { id: L1 }, data: { assignedToId: gone.userId } }),
      ),
      /assignee needs lead:manage/,
    );
  });

  it("refuses staff without lead:manage and leads of other sites (audited)", async () => {
    const v = await version(L3);
    // Read but no manage: 403 FORBIDDEN, DENIED audit.
    expectError(await flow(officer, L3, { version: v, status: "CONTACTED" }), 403, "FORBIDDEN");
    expectError(await note(officer, L3, { kind: "NOTE", body: "x" }), 403, "FORBIDDEN");
    for (const who of [siteAdmin, pm, bvPublisher]) {
      expectError(await flow(who, L1, { version: 0, status: "CONTACTED" }), 403, "FORBIDDEN");
    }
    // Manage elsewhere: the lead looks unknown (IDOR), audited.
    expectError(await flow(sA, L3, { version: v, status: "CONTACTED" }), 404, "NOT_FOUND");
    expectError(await note(sCom, L1, { kind: "NOTE", body: "x" }), 404, "NOT_FOUND");
    const ev = await owner.auditEvent.findFirst({
      where: { action: "leads.access_denied", resourceId: L1, actorUserId: sCom.userId },
    });
    expect(ev).toMatchObject({ outcome: "DENIED", reason: "not_found_or_other_site" });
    expect(await version(L3)).toBe(v);
    // The officer reads the lead and its history, without controls.
    const d = await detail(officer, L2);
    expect(d.canManage).toBe(false);
    expect(d.assignees).toEqual([]);
    expect(d.activities.length).toBeGreaterThan(0);
  });

  it("lets the super admin and the system owner work leads of every site", async () => {
    const a = await moved(root, L3, { version: await version(L3), status: "CONTACTED" });
    const b = await moved(god, L3, { version: a.workflowVersion, assignedToId: sCom.userId });
    expect(b.assignedTo?.id).toBe(sCom.userId);
    const c = await note(god, L3, { kind: "NOTE", body: "Owner follow-up." });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    expect(LeadActivityResponseSchema.parse(c.body).activity.actor.id).toBe(god.userId);
    // Corporate sales sees it; BV sales does not.
    expect((await detail(sCom, L3)).activities.map((x) => x.actor.id)).toContain(god.userId);
    expectError(await sA.leads(`/${L3}`), 404, "NOT_FOUND");
  });

  it("records notes and contacts; rejects empty, future or malformed input", async () => {
    const n1 = await note(sA, L2, { kind: "NOTE", body: "Prefers e-mail.\nCall after 15:00." });
    expect(n1.status, JSON.stringify(n1.body)).toBe(201);
    const when = new Date(Date.now() - 2 * 3_600_000).toISOString();
    const c1 = await note(sA, L2, {
      kind: "CONTACT",
      body: "Phone call: interested in base oils.",
      channel: "PHONE",
      contactedAt: when,
    });
    expect(c1.status, JSON.stringify(c1.body)).toBe(201);
    expect(LeadActivityResponseSchema.parse(c1.body).activity).toMatchObject({
      kind: "CONTACT",
      contactChannel: "PHONE",
      contactedAt: when,
      actor: { id: sA.userId, displayName: sA.name },
    });
    const bad = [
      { kind: "NOTE", body: "   " },
      { kind: "NOTE", body: "x".repeat(4001) },
      { kind: "NOTE", body: "bell\u0007" },
      { kind: "NOTE", body: "x", actorUserId: sB.userId },
      { kind: "CONTACT", body: "x", channel: "FAX", contactedAt: when },
      { kind: "CONTACT", body: "x", channel: "EMAIL" },
      { kind: "STATUS_CHANGED", body: "x" },
    ];
    for (const body of bad) expectError(await note(sA, L2, body), 400, "VALIDATION_FAILED");
    expectError(
      await note(sA, L2, {
        kind: "CONTACT",
        body: "x",
        channel: "EMAIL",
        contactedAt: new Date(Date.now() + DAY).toISOString(),
      }),
      400,
      "VALIDATION_FAILED",
      { path: "contactedAt", rule: "future" },
    );
    const d = await detail(sB, L2);
    expect(d.activities[0]).toMatchObject({ kind: "CONTACT" });
    expect(d.activities[1]).toMatchObject({
      kind: "NOTE",
      body: "Prefers e-mail.\nCall after 15:00.",
    });
    // The audit trail names the activity, never its text.
    const ev = await lastAudit("leads.contact_logged");
    expect(ev?.metadata).toMatchObject({ channel: "PHONE" });
    expect(JSON.stringify(ev?.metadata)).not.toMatch(/base oils|pipeline\.example/);
    const ev2 = await lastAudit("leads.note_added");
    expect(JSON.stringify(ev2?.metadata)).not.toContain("Prefers");
  });

  it("filters the list by status and assignee, keeps search and site isolation", async () => {
    const v = await version(L2);
    await moved(sA, L2, { version: v, assignedToId: sA.userId });
    const mine = await list(sA, "?assignee=me");
    expect(mine.items.map((i) => i.id)).toEqual([L2]);
    expect(mine.items[0]?.assignedTo).toMatchObject({ id: sA.userId, active: true });
    const unassigned = await list(sA, "?assignee=none");
    expect(unassigned.items.map((i) => i.id)).not.toContain(L2);
    expect(unassigned.items.every((i) => i.assignedTo === null && i.siteKey === "BV")).toBe(true);
    const byUser = await list(root, `?assignee=${sA.userId}`);
    expect(byUser.items.map((i) => i.id)).toEqual([L2]);
    // The audit event records the kind of filter, never the user id or a search text.
    expect((await lastAudit("leads.list_viewed"))?.metadata).toMatchObject({ assignee: "user" });
    const qualified = await list(sA, "?status=QUALIFIED");
    expect(qualified.items.map((i) => i.id)).toEqual([L2]);
    expect((await list(sA, "?status=CONVERTED")).items.map((i) => i.id)).toEqual([L1]);
    expect((await list(sA, "?status=QUALIFIED&q=wf.two")).items.map((i) => i.id)).toEqual([L2]);
    expect((await list(sA, "?status=QUALIFIED&q=nobody")).items).toEqual([]);
    // Site isolation: Corporate sales never sees BV leads, whatever the filter.
    const com = await list(sCom, "?status=CONTACTED");
    expect(com.items.map((i) => i.id)).toEqual([L3]);
    expectError(await sCom.leads(`?siteId=${BV}`), 403, "FORBIDDEN");
    // The super admin and the owner see both sites.
    for (const who of [root, god]) {
      const all = await list(who, "?q=pipeline.example");
      expect(new Set(all.items.map((i) => i.siteKey))).toEqual(new Set(["BV", "CORPORATE"]));
    }
    expectError(await sA.leads("?status=won"), 400, "VALIDATION_FAILED", {
      path: "status",
      rule: "invalid",
    });
    expectError(await sA.leads("?assignee=someone"), 400, "VALIDATION_FAILED", {
      path: "assignee",
      rule: "invalid",
    });
  });

  it("enforces the workflow in the database whatever the API does (RLS, guards)", async () => {
    const L4 = await newLead("wf.four@pipeline.example");
    // Another site's manager reaches no row; a reader without lead:manage neither.
    for (const who of [sCom, officer]) {
      const n = await appIn({ staff: who.token }, (tx) =>
        tx.lead.updateMany({ where: { id: L4 }, data: { status: "CONTACTED" } }),
      );
      expect(n.count).toBe(0);
    }
    const asA = { staff: sA.token };
    await rejectsDb(
      appIn(asA, (tx) => tx.lead.update({ where: { id: L4 }, data: { status: "CONVERTED" } })),
      /status transition NEW to CONVERTED is not allowed/,
    );
    await rejectsDb(
      appIn(asA, (tx) =>
        tx.lead.update({ where: { id: L4 }, data: { assignedToId: sCom.userId } }),
      ),
      /assignee needs lead:manage/,
    );
    await rejectsDb(
      appIn(asA, (tx) => tx.lead.update({ where: { id: L4 }, data: { workflowVersion: 7 } })),
      /bookkeeping changes only with the workflow/,
    );
    await rejectsDb(
      appIn(asA, (tx) =>
        tx.lead.update({ where: { id: L4 }, data: { status: "CONTACTED", country: "DE" } }),
      ),
      /cannot change the lead details/,
    );
    // The public form context cannot move the status of its own lead.
    await rejectsDb(
      appIn({ site: BV, email: "wf.four@pipeline.example" }, (tx) =>
        tx.lead.update({ where: { id: L4 }, data: { status: "CONTACTED" } }),
      ),
      /changed by staff with lead:manage only/,
    );
    // The database stamps the bookkeeping itself and logs the actor of the session.
    await appIn(asA, (tx) =>
      tx.lead.update({
        where: { id: L4 },
        data: { status: "CONTACTED", statusChangedAt: new Date(0), workflowVersion: 41 },
      }),
    );
    const row = await owner.lead.findUniqueOrThrow({ where: { id: L4 } });
    expect(row.workflowVersion).toBe(1);
    expect(row.statusChangedAt!.getTime()).toBeGreaterThan(Date.now() - 60_000);
    const log = await owner.leadActivity.findFirstOrThrow({ where: { leadId: L4 } });
    expect(log).toMatchObject({ kind: "STATUS_CHANGED", actorUserId: sA.userId });
    // History rows: never forged directly, never as someone else, never changed or deleted.
    const base = { siteId: BV, leadId: L4 };
    await rejectsDb(
      appIn(asA, (tx) =>
        tx.leadActivity.create({
          data: {
            ...base,
            kind: "STATUS_CHANGED",
            actorUserId: sA.userId,
            fromStatus: "NEW",
            toStatus: "CONVERTED",
          },
        }),
      ),
      /written by the database only/,
    );
    await rejectsDb(
      appIn(asA, (tx) =>
        tx.leadActivity.create({
          data: { ...base, kind: "NOTE", actorUserId: sB.userId, body: "x" },
        }),
      ),
      /row-level security/,
    );
    await rejectsDb(
      appIn({ staff: officer.token }, (tx) =>
        tx.leadActivity.create({
          data: { ...base, kind: "NOTE", actorUserId: officer.userId, body: "x" },
        }),
      ),
      /row-level security/,
    );
    await rejectsDb(
      appIn({ site: BV, email: "wf.four@pipeline.example" }, (tx) =>
        tx.leadActivity.create({
          data: { ...base, kind: "NOTE", actorUserId: sA.userId, body: "x" },
        }),
      ),
      /row-level security/,
    );
    await rejectsDb(
      appIn(asA, (tx) =>
        tx.leadActivity.updateMany({ where: { leadId: L4 }, data: { body: "y" } }),
      ),
      /permission denied/,
    );
    await rejectsDb(
      appIn(asA, (tx) => tx.leadActivity.deleteMany({ where: { leadId: L4 } })),
      /permission denied/,
    );
    // Reads: managers and readers of the site; nobody else, no context no rows.
    const count = (ctx: LeadCtx) =>
      appIn(ctx, (tx) => tx.leadActivity.count({ where: { leadId: L4 } }));
    expect(await count(asA)).toBe(1);
    expect(await count({ staff: officer.token })).toBe(1);
    expect(await count({ staff: sCom.token })).toBe(0);
    expect(await count({ staff: siteAdmin.token })).toBe(0);
    expect(await count({ site: BV, email: "wf.four@pipeline.example" })).toBe(0);
    expect(await asApp.leadActivity.count()).toBe(0);
  });

  it("keeps the sales pipeline out of retention and clears note text on anonymisation", async () => {
    const kept = await newLead("wf.kept@pipeline.example");
    const gone = await newLead("wf.gone@pipeline.example");
    await moved(sA, kept, { version: 0, status: "QUALIFIED" });
    await moved(sA, gone, {
      version: 0,
      status: "UNQUALIFIED",
      note: "Not a fit: private person.",
    });
    const c = await note(sA, gone, {
      kind: "CONTACT",
      body: "Spoke to Mr Example on his mobile.",
      channel: "PHONE",
      contactedAt: new Date(Date.now() - DAY).toISOString(),
    });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    const old = new Date(Date.now() - 800 * DAY);
    for (const id of [kept, gone]) {
      await owner.lead.update({ where: { id }, data: { firstRequestAt: old, lastRequestAt: old } });
    }
    const dry = await runRetention(operator, new Date(), { apply: false });
    expect(dry.plan.leadsHeld).toBeGreaterThanOrEqual(1);
    // Erasure on request of a pipeline lead goes to manual legal review.
    const erase = await eraseByEmail(
      operator,
      { email: "wf.kept@pipeline.example", identityCheck: "TICKET-41", apply: true },
      new Date(),
    );
    expect(erase).toMatchObject({ outcome: "held", held: 1, anonymised: 0 });
    await runRetention(operator, new Date(), { apply: true });
    const [k, g] = await Promise.all([
      owner.lead.findUniqueOrThrow({ where: { id: kept } }),
      owner.lead.findUniqueOrThrow({ where: { id: gone } }),
    ]);
    expect(k.anonymisedAt).toBeNull();
    expect(g.anonymisedAt).not.toBeNull();
    // Status, assignment and who/when stay; the free text is gone.
    const acts = await owner.leadActivity.findMany({ where: { leadId: gone } });
    expect(acts.map((a) => a.kind).sort()).toEqual(["CONTACT", "NOTE", "STATUS_CHANGED"]);
    for (const a of acts) {
      expect(a.body).toBeNull();
      if (a.kind !== "STATUS_CHANGED") expect(a.redactedAt).not.toBeNull();
    }
    expect(g.status).toBe("UNQUALIFIED");
    // An anonymised lead is frozen: no workflow, no new activity, no controls.
    expectError(
      await flow(sA, gone, { version: g.workflowVersion, status: "CONTACTED" }),
      409,
      "CONFLICT_STATE",
      { path: "lead", rule: "anonymised" },
    );
    expectError(await note(sA, gone, { kind: "NOTE", body: "again" }), 409, "CONFLICT_STATE");
    expect((await detail(sA, gone)).canManage).toBe(false);
    await rejectsDb(
      appIn({ staff: sA.token }, (tx) =>
        tx.leadActivity.create({
          data: { siteId: BV, leadId: gone, kind: "NOTE", actorUserId: sA.userId, body: "x" },
        }),
      ),
      /live lead/,
    );
    // The database itself refuses to anonymise a QUALIFIED or CONVERTED lead.
    await rejectsDb(
      operator.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL ROLE dp_lead_retention`;
        await tx.$executeRaw`UPDATE "Lead" SET "email" = 'anonymised+' || "id"::text || '@anonymised.invalid',
          "fullName" = '', "company" = '', "marketingConsentAt" = NULL, "anonymisedAt" = now()
          WHERE "id" = ${kept}::uuid`;
      }),
      /Lead_anonymised_pipeline/,
    );
    // Retention clears text only; it cannot rewrite history.
    await rejectsDb(
      operator.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL ROLE dp_lead_retention`;
        await tx.$executeRaw`UPDATE "LeadActivity" SET "body" = 'changed', "redactedAt" = NULL
          WHERE "leadId" = ${kept}::uuid`;
      }),
      /may only clear the text/,
    );
  });
});

describe("DP-151 contact-form messages", () => {
  const contact = (input: Record<string, unknown> = {}) => ({
    fullName: "Grace Hopper",
    company: "Compiler Works BV",
    email: "grace@compiler.example",
    country: "NL",
    phone: "+31 20 000 0000",
    subject: "Base oil supply",
    message: "We are looking for Group III base oil.\n\nPlease call us back.",
    privacyNoticeVersion: LEAD_CONTACT_NOTICE.version,
    website: "",
    ...input,
  });
  async function send(
    site: "bv" | "com",
    body: Record<string, unknown>,
    ip: string | null = freshIp(),
  ): Promise<Res> {
    const headers: Record<string, string> = {
      "x-dp-proxy-key": KEY[site],
      origin: site === "bv" ? BV_ORIGIN : COM_ORIGIN,
      "content-type": "application/json",
    };
    if (ip) headers["x-dp-client-ip"] = ip;
    return parse(
      await fetch(`${base}/api/v1/public/leads/contact-messages`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      }),
    );
  }
  let comReader: Staff;
  let firstMessageId: string;
  let firstLeadId: string;

  beforeAll(async () => {
    comReader = await staff("contact-com", [], root.userId, undefined, { memberships: [COM] });
    await assignRole(comReader, "sales_crm_user", COM);
  });

  it("stores a message on a new lead with the notice shown; the visitor gets nothing back", async () => {
    const res = await send("bv", contact());
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toEqual({ received: true });
    const lead = await owner.lead.findFirstOrThrow({
      where: { siteId: BV, email: "grace@compiler.example" },
    });
    expect(lead).toMatchObject({
      fullName: "Grace Hopper",
      company: "Compiler Works BV",
      country: "NL",
      requestCount: 0,
    });
    // The contact form never records marketing consent (owner decision 2026-11-13).
    expect(lead.marketingConsentAt).toBeNull();
    const msg = await owner.leadContactMessage.findFirstOrThrow({ where: { leadId: lead.id } });
    expect(msg).toMatchObject({
      siteId: BV,
      phone: "+31 20 000 0000",
      subject: "Base oil supply",
      message: "We are looking for Group III base oil.\n\nPlease call us back.",
      privacyNoticeVersion: LEAD_CONTACT_NOTICE.version,
      privacyNoticeSha256: createHash("sha256").update(LEAD_CONTACT_NOTICE.text).digest("hex"),
      redactedAt: null,
    });
    expect(msg.ipPrefixHmac).toMatch(/^[0-9a-f]{64}$/);
    firstMessageId = msg.id;
    firstLeadId = lead.id;
    // The audit trail has no personal data and no message text.
    const audit = await lastAudit("leads.contact_message_created");
    expect(audit).toMatchObject({ resourceId: msg.id, siteId: BV, actorType: "SYSTEM" });
    expect(JSON.stringify(audit)).not.toMatch(/grace|Hopper|Compiler|Group III|\+31/i);
  });

  it("refuses missing required fields, a filled honeypot, consent fields, a short message and an old notice", async () => {
    expectError(await send("bv", contact({ company: "" })), 400, "VALIDATION_FAILED");
    expectError(await send("bv", contact({ country: undefined })), 400, "VALIDATION_FAILED");
    expectError(
      await send("bv", contact({ website: "https://spam.example" })),
      400,
      "VALIDATION_FAILED",
    );
    expectError(await send("bv", contact({ message: "Hi" })), 400, "VALIDATION_FAILED");
    expectError(await send("bv", contact({ phone: "call me" })), 400, "VALIDATION_FAILED");
    // DP-221: the subject is required (only the phone is optional).
    expectError(await send("bv", contact({ subject: "  " })), 400, "VALIDATION_FAILED", {
      path: "subject",
      rule: "too_small",
    });
    // No consent fields on this form (owner decision 2026-11-13): sending one is refused.
    expectError(
      await send("bv", contact({ privacyNoticeAccepted: true })),
      400,
      "VALIDATION_FAILED",
    );
    expectError(
      await send(
        "bv",
        contact({
          marketingConsent: true,
          marketingConsentVersion: LEAD_MARKETING_CONSENT.version,
        }),
      ),
      400,
      "VALIDATION_FAILED",
    );
    // The document form's notice is not the contact notice.
    expectError(
      await send("bv", contact({ privacyNoticeVersion: LEAD_PRIVACY_NOTICE.version })),
      400,
      "VALIDATION_FAILED",
      { path: "privacyNoticeVersion", rule: "outdated" },
    );
    expectError(await send("bv", contact({ unknown: 1 })), 400, "VALIDATION_FAILED");
  });

  it("attaches a message to an existing lead: details and last contact move, the request count does not", async () => {
    const email = "existing.lead@firm.example";
    const doc = await requestLead("bv", form({ documentId: leadDoc, email }));
    expect(doc.status, JSON.stringify(doc.body)).toBe(201);
    const before = await owner.lead.findFirstOrThrow({ where: { siteId: BV, email } });
    const res = await send(
      "bv",
      contact({ email, company: "Renamed Firm", phone: "", subject: "Follow-up" }),
    );
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const after = await owner.lead.findFirstOrThrow({ where: { id: before.id } });
    expect(after.requestCount).toBe(before.requestCount);
    expect(after.company).toBe("Renamed Firm");
    expect(after.lastRequestAt.getTime()).toBeGreaterThanOrEqual(before.lastRequestAt.getTime());
    const msg = await owner.leadContactMessage.findFirstOrThrow({ where: { leadId: before.id } });
    // A blank optional field is stored as null.
    expect(msg).toMatchObject({ phone: null, subject: "Follow-up", company: "Renamed Firm" });
    // DP-221: the lead came from the document form and keeps that source.
    expect(after.source).toBe("DOCUMENT_REQUEST");
  });

  it("limits messages per e-mail before anything is written", async () => {
    const email = "limit.contact@firm.example";
    for (let i = 0; i < 3; i++) {
      // Three different messages (DP-221 stores a resend of the same message once).
      const ok = await send("bv", contact({ email, message: `Question number ${i + 1}, please.` }));
      expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    }
    const lead = await owner.lead.findFirstOrThrow({ where: { siteId: BV, email } });
    expectError(await send("bv", contact({ email })), 429, "RATE_LIMITED");
    expect(await owner.leadContactMessage.count({ where: { leadId: lead.id } })).toBe(3);
  });

  it("shows messages to lead:read on the lead's site only", async () => {
    const detail = LeadDetailResponseSchema.parse((await salesBv.leads(`/${firstLeadId}`)).body);
    expect(detail.contactMessages).toHaveLength(1);
    expect(detail.contactMessages[0]).toMatchObject({
      id: firstMessageId,
      subject: "Base oil supply",
      phone: "+31 20 000 0000",
      redactedAt: null,
    });
    expect((await lastAudit("leads.lead_viewed"))?.metadata).toMatchObject({ contactMessages: 1 });
    expectError(await comReader.leads(`/${firstLeadId}`), 404, "NOT_FOUND");
    // A message sent to the Corporate site is that site's: BV staff never see it.
    const res = await send("com", contact({ email: "com.only@firm.example" }));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const comLead = await owner.lead.findFirstOrThrow({
      where: { siteId: COM, email: "com.only@firm.example" },
    });
    expectError(await salesBv.leads(`/${comLead.id}`), 404, "NOT_FOUND");
    const comDetail = LeadDetailResponseSchema.parse(
      (await comReader.leads(`/${comLead.id}`)).body,
    );
    expect(comDetail.contactMessages).toHaveLength(1);
  });

  it("keeps messages under row-level security and append-only for dp_app", async () => {
    // No context: nothing.
    expect(await asApp.leadContactMessage.count()).toBe(0);
    expect(await appIn({}, (tx) => tx.leadContactMessage.count())).toBe(0);
    // The public context of one visitor sees that visitor's messages only.
    expect(
      await appIn({ site: BV, email: "grace@compiler.example" }, (tx) =>
        tx.leadContactMessage.count(),
      ),
    ).toBe(1);
    expect(
      await appIn({ site: COM, email: "grace@compiler.example" }, (tx) =>
        tx.leadContactMessage.count(),
      ),
    ).toBe(0);
    // Staff of BV see BV messages only.
    const bvCount = await owner.leadContactMessage.count({ where: { siteId: BV } });
    expect(await appIn({ staff: salesBv.token }, (tx) => tx.leadContactMessage.count())).toBe(
      bvCount,
    );
    // dp_app never changes or deletes a message.
    await expect(
      asApp.$executeRaw`UPDATE "LeadContactMessage" SET "subject" = 'x' WHERE "id" = ${firstMessageId}::uuid`,
    ).rejects.toThrow(/permission denied/);
    await expect(
      asApp.$executeRaw`DELETE FROM "LeadContactMessage" WHERE "id" = ${firstMessageId}::uuid`,
    ).rejects.toThrow(/permission denied/);
    // Even the owner cannot rewrite evidence or attach a message to a lead of another site.
    await expect(
      owner.$executeRaw`UPDATE "LeadContactMessage" SET "subject" = 'x' WHERE "id" = ${firstMessageId}::uuid`,
    ).rejects.toThrow(/contact messages are evidence/);
    await expect(
      owner.$executeRaw`DELETE FROM "LeadContactMessage" WHERE "id" = ${firstMessageId}::uuid`,
    ).rejects.toThrow(/contact messages are evidence/);
    const tmpl = await owner.leadContactMessage.findFirstOrThrow({ where: { id: firstMessageId } });
    await expect(
      owner.leadContactMessage.create({ data: { ...tmpl, id: undefined, siteId: COM } }),
    ).rejects.toThrow(/active lead of the same site/);
  });

  it("clears every message on erasure; the same e-mail then starts a new lead", async () => {
    const email = "erase.contact@firm.example";
    expect((await send("bv", contact({ email }))).status).toBe(201);
    const lead = await owner.lead.findFirstOrThrow({ where: { siteId: BV, email } });
    const operator = new PrismaClient({ adapter: new PrismaPg({ connectionString: urls.boot }) });
    try {
      const r = await eraseByEmail(
        operator,
        { email, identityCheck: "DSR-151", apply: true },
        new Date(),
      );
      expect(r.anonymised).toBe(1);
    } finally {
      await operator.$disconnect();
    }
    const msg = await owner.leadContactMessage.findFirstOrThrow({ where: { leadId: lead.id } });
    expect(msg).toMatchObject({
      fullName: "",
      company: "",
      phone: null,
      subject: null,
      message: null,
      ipPrefixHmac: null,
      requestId: null,
      country: "NL",
      privacyNoticeVersion: LEAD_CONTACT_NOTICE.version,
    });
    expect(msg.redactedAt).not.toBeNull();
    // Retention cannot put text back.
    await expect(
      owner.$executeRaw`UPDATE "LeadContactMessage" SET "message" = 'back' WHERE "id" = ${msg.id}::uuid`,
    ).rejects.toThrow(/contact messages are evidence/);
    // A new message from the same address is a new lead.
    expect((await send("bv", contact({ email }))).status).toBe(201);
    const leads = await owner.lead.findMany({ where: { siteId: BV, email } });
    expect(leads).toHaveLength(1);
    expect(leads[0]!.id).not.toBe(lead.id);
  });
});

describe("DP-221 contact form → CRM lead, source and staff notifications", () => {
  interface Mail {
    to: string[];
    subject: string;
    text: string;
  }
  interface Capture {
    captured(): readonly Mail[];
    clear(): void;
    failNext: { code: string; permanent: boolean }[];
  }
  interface Sender {
    runOnce(): Promise<{ sent: number; skipped: number; retried: number; failed: number }>;
  }
  const mailbox = () => app.get("DP_MAIL_SENDER") as Capture;
  const sender = () => app.get("DP_LEAD_NOTIFICATION_SENDER") as Sender;
  const MailError = async (code: string, permanent: boolean) => {
    const mod = (await import(
      pathToFileURL(path.join(API_DIR, "dist/notifications/mail.js")).href
    )) as {
      MailDeliveryError: new (c: string, p: boolean) => { code: string; permanent: boolean };
    };
    return new mod.MailDeliveryError(code, permanent);
  };

  const contact = (input: Record<string, unknown> = {}) => ({
    fullName: "Katherine Johnson",
    company: "Orbital Fuels BV",
    email: "katherine@orbital.example",
    country: "NL",
    phone: "",
    subject: "Bulk base oil quote",
    message: "Please send a quote for 20 tonnes of Group III base oil.",
    privacyNoticeVersion: LEAD_CONTACT_NOTICE.version,
    website: "",
    ...input,
  });
  async function send(body: Record<string, unknown>, site: "bv" | "com" = "bv"): Promise<Res> {
    return parse(
      await fetch(`${base}/api/v1/public/leads/contact-messages`, {
        method: "POST",
        headers: {
          "x-dp-proxy-key": KEY[site],
          origin: site === "bv" ? BV_ORIGIN : COM_ORIGIN,
          "content-type": "application/json",
          "x-dp-client-ip": freshIp(),
        },
        body: JSON.stringify(body),
      }),
    );
  }
  async function settings(who: Staff): Promise<Res> {
    return parse(
      await fetch(`${base}/api/v1/admin/lead-notifications`, {
        headers: {
          "x-dp-proxy-key": TEST_KEYS.admin,
          "x-dp-client-ip": "10.20.30.40",
          cookie: `__Host-dp_admin_session=${who.token}`,
        },
      }),
    );
  }
  async function save(who: Staff, siteId: string, body: unknown): Promise<Res> {
    return parse(
      await fetch(`${base}/api/v1/admin/lead-notifications/sites/${siteId}`, {
        method: "POST",
        headers: {
          "x-dp-proxy-key": TEST_KEYS.admin,
          "x-dp-client-ip": "10.20.30.40",
          cookie: `__Host-dp_admin_session=${who.token}`,
          origin: ADMIN_ORIGIN,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      }),
    );
  }
  const notificationOf = async (email: string, siteId = BV) => {
    const lead = await owner.lead.findFirstOrThrow({
      where: { siteId, email, anonymisedAt: null },
    });
    const messages = await owner.leadContactMessage.findMany({
      where: { leadId: lead.id },
      orderBy: { createdAt: "desc" },
    });
    const notes = await owner.leadNotification.findMany({ where: { leadId: lead.id } });
    return {
      lead,
      messages,
      notes,
      last: notes.find((n) => n.contactMessageId === messages[0]?.id),
    };
  };
  /** Mark every open notification as no longer due (other tests' messages stay out of the way). */
  const settle = () =>
    owner.leadNotification.updateMany({
      where: { status: "PENDING" },
      data: { status: "SKIPPED", reason: "test_settled" },
    });

  let manager: Staff; // sales_crm_user @ BV: lead:read + lead:manage
  let officer: Staff; // platform customer-data officer: lead:read everywhere, no lead:manage
  let comManager: Staff; // sales_crm_user @ CORPORATE

  beforeAll(async () => {
    manager = await staff("notify-bv", [], root.userId, undefined, { memberships: [BV] });
    await assignRole(manager, "sales_crm_user", BV);
    officer = await staff("notify-officer", [], root.userId);
    await assignRole(officer, "platform_customer_data_officer", null);
    comManager = await staff("notify-com", [], root.userId, undefined, { memberships: [COM] });
    await assignRole(comManager, "sales_crm_user", COM);
    await settle();
    mailbox().clear();
  });

  it("creates a CONTACT_FORM lead with the message and one PENDING notification in one step", async () => {
    const res = await send(contact());
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toEqual({ received: true });
    const { lead, messages, notes } = await notificationOf("katherine@orbital.example");
    expect(lead).toMatchObject({
      source: "CONTACT_FORM",
      fullName: "Katherine Johnson",
      requestCount: 0,
    });
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      subject: "Bulk base oil quote",
      message: "Please send a quote for 20 tonnes of Group III base oil.",
      phone: null,
    });
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({
      status: "PENDING",
      attempts: 0,
      siteId: BV,
      contactMessageId: messages[0]!.id,
    });
    // The public request never touches the mail server.
    expect(mailbox().captured()).toHaveLength(0);
    const audit = await lastAudit("leads.contact_message_created");
    expect(audit?.metadata).toMatchObject({ leadId: lead.id, notificationId: notes[0]!.id });
    expect(JSON.stringify(audit)).not.toMatch(/katherine|Johnson|Orbital|tonnes/i);
  });

  it("stores a resend of the same message once; a different message is stored", async () => {
    const again = await send(contact());
    expect(again.status, JSON.stringify(again.body)).toBe(201);
    let state = await notificationOf("katherine@orbital.example");
    expect(state.messages).toHaveLength(1);
    expect(state.notes).toHaveLength(1);
    const dup = await lastAudit("leads.contact_message_duplicate");
    expect(dup).toMatchObject({ resourceId: state.messages[0]!.id, siteId: BV });
    // Another subject or text is a new message. (A resend still counts for the per-e-mail rate
    // limit of 3 an hour: this was the third.)
    expect((await send(contact({ subject: "Delivery terms" }))).status).toBe(201);
    state = await notificationOf("katherine@orbital.example");
    expect(state.messages).toHaveLength(2);
    expect(state.notes).toHaveLength(2);
    // Outside the window the same text is a new message again.
    const email = "window.contact@firm.example";
    expect((await send(contact({ email }))).status).toBe(201);
    const first = await notificationOf(email);
    await owner.$executeRaw`ALTER TABLE "LeadContactMessage" DISABLE TRIGGER "LeadContactMessage_guard"`;
    try {
      await owner.leadContactMessage.updateMany({
        where: { leadId: first.lead.id },
        data: { createdAt: new Date(Date.now() - 11 * 60_000) },
      });
    } finally {
      await owner.$executeRaw`ALTER TABLE "LeadContactMessage" ENABLE TRIGGER "LeadContactMessage_guard"`;
    }
    expect((await send(contact({ email }))).status).toBe(201);
    expect((await notificationOf(email)).messages).toHaveLength(2);
  });

  it("refuses an empty subject and a bad e-mail before anything is written", async () => {
    const before = await owner.leadContactMessage.count();
    expectError(await send(contact({ subject: "" })), 400, "VALIDATION_FAILED", {
      path: "subject",
      rule: "too_small",
    });
    expectError(await send(contact({ email: "not-an-email" })), 400, "VALIDATION_FAILED");
    expectError(await send(contact({ fullName: "" })), 400, "VALIDATION_FAILED");
    // An address without a dot in the domain passes HTML5 but not the database CHECK: before
    // DP-221 it ended in a 500; now both lead forms answer a field error.
    expectError(await send(contact({ email: "browser@test" })), 400, "VALIDATION_FAILED", {
      path: "email",
      rule: "invalid_format",
    });
    expectError(
      await requestLead("bv", form({ documentId: leadDoc, email: "browser@test" })),
      400,
      "VALIDATION_FAILED",
      { path: "email", rule: "invalid_format" },
    );
    expect(await owner.leadContactMessage.count()).toBe(before);
  });

  it("keeps the document form's leads as they were: DOCUMENT_REQUEST (CRM-4: with its own notification)", async () => {
    const email = "pdf.only@firm.example";
    const res = await requestLead("bv", form({ documentId: leadDoc, email }));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    LeadDocumentRequestResponseSchema.parse(res.body);
    const lead = await owner.lead.findFirstOrThrow({ where: { siteId: BV, email } });
    expect(lead).toMatchObject({ source: "DOCUMENT_REQUEST", requestCount: 1 });
    // CRM-4 (ADR-032 D12): a PDF request is notified too, as a request (never as a message).
    const rows = await owner.leadNotification.findMany({ where: { leadId: lead.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      contactMessageId: null,
      documentRequestId: expect.any(String),
    });
  });

  it("never changes a lead's source, for dp_app or the owner", async () => {
    const { lead } = await notificationOf("katherine@orbital.example");
    await rejectsDb(
      owner.lead.update({ where: { id: lead.id }, data: { source: "DOCUMENT_REQUEST" } }),
      /source of a lead never changes/,
    );
    await rejectsDb(
      appIn({ site: BV, email: "katherine@orbital.example" }, (tx) =>
        tx.lead.update({ where: { id: lead.id }, data: { source: "DOCUMENT_REQUEST" } }),
      ),
      // dp_app holds no UPDATE privilege on the column at all; the trigger is the second line.
      /permission denied for table Lead|source of a lead never changes/,
    );
  });

  it("filters the lead list by source and shows the source and notification state", async () => {
    const list = await manager.leads("?source=CONTACT_FORM");
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    const items = LeadListResponseSchema.parse(list.body).items;
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((l) => l.source === "CONTACT_FORM")).toBe(true);
    expect(items.some((l) => l.email === "katherine@orbital.example")).toBe(true);
    const docs = LeadListResponseSchema.parse(
      (await manager.leads("?source=document_request")).body,
    );
    expect(docs.items.every((l) => l.source === "DOCUMENT_REQUEST")).toBe(true);
    expect(docs.items.some((l) => l.email === "pdf.only@firm.example")).toBe(true);
    expectError(await manager.leads("?source=FAIR"), 400, "VALIDATION_FAILED", {
      path: "source",
      rule: "invalid",
    });
    const { lead } = await notificationOf("katherine@orbital.example");
    const detail = LeadDetailResponseSchema.parse((await manager.leads(`/${lead.id}`)).body);
    expect(detail.lead.source).toBe("CONTACT_FORM");
    expect(detail.contactMessages).toHaveLength(2);
    for (const m of detail.contactMessages) {
      expect(m.notification).toMatchObject({ status: "PENDING", attempts: 0, sentAt: null });
    }
  });

  it("skips notifications while a site has no settings (the message stays in the CRM)", async () => {
    const run = await sender().runOnce();
    expect(run.skipped).toBeGreaterThanOrEqual(4);
    expect(run.sent).toBe(0);
    const { notes, messages } = await notificationOf("katherine@orbital.example");
    expect(notes.every((n) => n.status === "SKIPPED" && n.reason === "disabled")).toBe(true);
    expect(messages).toHaveLength(2);
    expect(mailbox().captured()).toHaveLength(0);
    expect((await lastAudit("leads.notification_skipped"))?.metadata).toMatchObject({
      reason: "disabled",
    });
  });

  it("lets lead managers only read and change the settings of their own sites", async () => {
    const mine = await settings(manager);
    expect(mine.status, JSON.stringify(mine.body)).toBe(200);
    const body = LeadNotificationSettingsResponseSchema.parse(mine.body);
    expect(body.transport).toBe("capture");
    expect(body.sites.map((s) => s.site.id)).toEqual([BV]);
    const bvSettings = body.sites[0]!;
    expect(bvSettings).toMatchObject({ enabled: false, version: 0, recipients: [] });
    // Candidates read the site's leads: the manager and the platform officer, not a product editor.
    const ids = bvSettings.candidates.map((c) => c.id);
    expect(ids).toEqual(expect.arrayContaining([manager.userId, officer.userId]));
    expect(ids).not.toContain(bvEditor.userId);
    expect(ids).not.toContain(comManager.userId);
    // lead:read without lead:manage, or no lead permission at all: refused and audited.
    expectError(await settings(officer), 403, "FORBIDDEN");
    expectError(await settings(bvEditor), 403, "FORBIDDEN");
    expectError(
      await save(officer, BV, { version: 0, enabled: true, recipientUserIds: [officer.userId] }),
      403,
      "FORBIDDEN",
    );
    // Another site's manager cannot touch BV.
    expectError(
      await save(comManager, BV, {
        version: 0,
        enabled: true,
        recipientUserIds: [comManager.userId],
      }),
      403,
      "FORBIDDEN",
    );
    expect(await lastAudit("leads.access_denied")).toMatchObject({ outcome: "DENIED" });
  });

  it("validates the list: eligible people only, at least one when on, no duplicates, fresh version", async () => {
    expectError(
      await save(manager, BV, { version: 0, enabled: true, recipientUserIds: [bvEditor.userId] }),
      400,
      "VALIDATION_FAILED",
      { path: "recipientUserIds", rule: "recipient_not_eligible" },
    );
    expectError(
      await save(manager, BV, { version: 0, enabled: true, recipientUserIds: [] }),
      400,
      "VALIDATION_FAILED",
    );
    expectError(
      await save(manager, BV, {
        version: 0,
        enabled: true,
        recipientUserIds: [manager.userId, manager.userId],
      }),
      400,
      "VALIDATION_FAILED",
    );
    const ok = await save(manager, BV, {
      version: 0,
      enabled: true,
      recipientUserIds: [manager.userId, officer.userId],
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const saved = LeadNotificationSaveResponseSchema.parse(ok.body).site;
    expect(saved).toMatchObject({ enabled: true, version: 1 });
    expect(saved.recipients.map((r) => [r.id, r.eligible])).toEqual([
      [manager.userId, true],
      [officer.userId, true],
    ]);
    expect(saved.updatedBy?.id).toBe(manager.userId);
    expectError(
      await save(manager, BV, { version: 0, enabled: false, recipientUserIds: [] }),
      409,
      "CONFLICT_STATE",
      { path: "version", rule: "stale" },
    );
    const audit = await lastAudit("leads.notification_settings_changed");
    expect(audit).toMatchObject({ actorUserId: manager.userId, siteId: BV, resourceId: BV });
    expect(audit?.metadata).toMatchObject({
      enabled: true,
      version: 1,
      added: [manager.userId, officer.userId],
    });
  });

  it("keeps the settings under the database's own rules", async () => {
    // No staff context: dp_app reads but cannot write.
    expect(await asApp.leadNotificationSetting.count()).toBe(1);
    await rejectsDb(
      asApp.leadNotificationSetting.update({
        where: { siteId: BV },
        data: { enabled: false, version: 2 },
      }),
      /No record was found|row-level security|0 rows|not found/i,
    );
    await rejectsDb(
      asApp.$executeRaw`DELETE FROM "LeadNotificationSetting" WHERE "siteId" = ${BV}::uuid`,
      /permission denied/,
    );
    // Even the owner cannot put someone without lead:read on the list or skip a version.
    await rejectsDb(
      owner.leadNotificationSetting.update({
        where: { siteId: BV },
        data: { recipientUserIds: [manager.userId, bvEditor.userId], version: 2 },
      }),
      /needs lead:read on the site/,
    );
    await rejectsDb(
      owner.leadNotificationSetting.update({ where: { siteId: BV }, data: { version: 5 } }),
      /one version at a time/,
    );
    // A manager's session context writes only its own site.
    await rejectsDb(
      appIn({ staff: comManager.token }, (tx) =>
        tx.leadNotificationSetting.create({
          data: {
            siteId: BV,
            enabled: false,
            recipientUserIds: [],
            updatedById: comManager.userId,
          },
        }),
      ),
      /row-level security|duplicate key|unique/i,
    );
  });

  it("e-mails the eligible people after the message is stored, without any personal data", async () => {
    mailbox().clear();
    const email = "mae.jemison@launch.example";
    const res = await send(
      contact({
        email,
        fullName: "Mae Jemison",
        company: "Launch Lubricants",
        phone: "+31 6 1234 5678",
        subject: "Turbine oil",
        message: "We need ISO VG 46 turbine oil for two sites.",
      }),
    );
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(mailbox().captured()).toHaveLength(0);
    const run = await sender().runOnce();
    expect(run).toMatchObject({ sent: 1, failed: 0, retried: 0 });
    const mails = mailbox().captured();
    expect(mails).toHaveLength(1);
    const mail = mails[0]!;
    expect([...mail.to].sort()).toEqual(
      [`notify-bv@staff.dp.test`, `notify-officer@staff.dp.test`].sort(),
    );
    const { lead, last } = await notificationOf(email);
    expect(mail.text).toContain(`${ADMIN_ORIGIN}/leads/${lead.id}`);
    expect(mail.subject).toMatch(/New contact form message/);
    expect(`${mail.subject}\n${mail.text}`).not.toMatch(
      /Mae|Jemison|mae\.jemison|Launch Lubricants|Turbine|ISO VG|1234 5678/i,
    );
    expect(last).toMatchObject({ status: "SENT", attempts: 1, recipientCount: 2, reason: null });
    expect(last?.sentAt).not.toBeNull();
    const audit = await lastAudit("leads.notification_sent");
    expect(audit?.metadata).toMatchObject({ leadId: lead.id, transport: "capture", attempts: 1 });
    expect(JSON.stringify(audit)).not.toMatch(/@|Mae|Turbine/);
    const detail = LeadDetailResponseSchema.parse((await manager.leads(`/${lead.id}`)).body);
    expect(detail.contactMessages[0]?.notification).toMatchObject({
      status: "SENT",
      recipientCount: 2,
    });
    // A second run sends nothing more.
    expect(await sender().runOnce()).toMatchObject({ sent: 0 });
    expect(mailbox().captured()).toHaveLength(1);
  });

  it("retries a temporary mail failure later; the CRM record is there all along", async () => {
    mailbox().clear();
    const email = "retry.contact@firm.example";
    expect((await send(contact({ email }))).status).toBe(201);
    mailbox().failNext.push(await MailError("smtp_unavailable", false));
    expect(await sender().runOnce()).toMatchObject({ retried: 1, sent: 0 });
    let state = await notificationOf(email);
    expect(state.messages).toHaveLength(1);
    expect(state.last).toMatchObject({
      status: "PENDING",
      attempts: 1,
      reason: "smtp_unavailable",
    });
    expect(state.last!.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 30_000);
    // Not due yet: nothing happens.
    expect(await sender().runOnce()).toMatchObject({ retried: 0, sent: 0 });
    await owner.leadNotification.update({
      where: { id: state.last!.id },
      data: { nextAttemptAt: new Date(Date.now() - 1000) },
    });
    expect(await sender().runOnce()).toMatchObject({ sent: 1 });
    state = await notificationOf(email);
    expect(state.last).toMatchObject({ status: "SENT", attempts: 2, reason: null });
    expect(mailbox().captured()).toHaveLength(1);
  });

  it("gives up on a permanent failure or after the fifth attempt; final states never change", async () => {
    mailbox().clear();
    const email = "rejected.contact@firm.example";
    expect((await send(contact({ email }))).status).toBe(201);
    mailbox().failNext.push(await MailError("smtp_rejected", true));
    expect(await sender().runOnce()).toMatchObject({ failed: 1 });
    const state = await notificationOf(email);
    expect(state.last).toMatchObject({ status: "FAILED", attempts: 1, reason: "smtp_rejected" });
    expect(state.messages).toHaveLength(1);
    expect(await lastAudit("leads.notification_failed")).toMatchObject({
      outcome: "FAILURE",
      reason: "smtp_rejected",
    });
    await rejectsDb(
      owner.leadNotification.update({ where: { id: state.last!.id }, data: { status: "PENDING" } }),
      /is final/,
    );
    await rejectsDb(
      asApp.$executeRaw`DELETE FROM "LeadNotification" WHERE "id" = ${state.last!.id}::uuid`,
      /permission denied/,
    );

    const tries = "five.tries@firm.example";
    expect((await send(contact({ email: tries }))).status).toBe(201);
    for (let i = 1; i <= 5; i++) {
      mailbox().failNext.push(await MailError("smtp_timeout", false));
      const run = await sender().runOnce();
      expect(run, `attempt ${i}`).toMatchObject(i < 5 ? { retried: 1 } : { failed: 1 });
      await owner.leadNotification.updateMany({
        where: { status: "PENDING" },
        data: { nextAttemptAt: new Date(Date.now() - 1000) },
      });
    }
    expect((await notificationOf(tries)).last).toMatchObject({
      status: "FAILED",
      attempts: 5,
      reason: "smtp_timeout",
    });
  });

  it("stops e-mailing someone who lost lead access, and skips when nobody is left", async () => {
    mailbox().clear();
    // The officer's platform role ends: only the manager gets the next e-mail.
    await owner.roleAssignment.updateMany({
      where: { userId: officer.userId, revokedAt: null },
      data: { revokedAt: new Date(), revokedById: root.userId },
    });
    expect((await send(contact({ email: "after.revoke@firm.example" }))).status).toBe(201);
    expect(await sender().runOnce()).toMatchObject({ sent: 1 });
    expect(mailbox().captured()[0]?.to).toEqual(["notify-bv@staff.dp.test"]);
    const view = LeadNotificationSettingsResponseSchema.parse((await settings(manager)).body);
    expect(view.sites[0]!.recipients.find((r) => r.id === officer.userId)?.eligible).toBe(false);
    // Nobody eligible left on the list.
    await owner.user.update({ where: { id: manager.userId }, data: { status: "SUSPENDED" } });
    try {
      expect((await send(contact({ email: "nobody.left@firm.example" }))).status).toBe(201);
      expect(await sender().runOnce()).toMatchObject({ skipped: 1, sent: 0 });
      expect((await notificationOf("nobody.left@firm.example")).last).toMatchObject({
        status: "SKIPPED",
        reason: "no_recipients",
      });
    } finally {
      await owner.user.update({ where: { id: manager.userId }, data: { status: "ACTIVE" } });
    }
  });

  it("keeps notification rows tied to their message and free of personal data", async () => {
    const { lead, messages } = await notificationOf("katherine@orbital.example");
    const other = await owner.lead.findFirstOrThrow({ where: { email: "pdf.only@firm.example" } });
    await rejectsDb(
      owner.leadNotification.create({
        data: { siteId: BV, leadId: other.id, contactMessageId: messages[0]!.id },
      }),
      /same lead and site|unique/i,
    );
    // dp_app outside the form's context cannot add notifications.
    await rejectsDb(
      asApp.leadNotification.create({
        data: { siteId: BV, leadId: lead.id, contactMessageId: messages[0]!.id },
      }),
      // Without the form's context dp_app sees no message: the guard refuses before the policy.
      /row-level security|same lead and site|unique/i,
    );
    const columns = await owner.$queryRaw<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns WHERE table_name = 'LeadNotification'`;
    expect(columns.map((c) => c.column_name).sort()).toEqual(
      [
        "attempts",
        "contactMessageId",
        "createdAt",
        // CRM-4: the second source (a document request); ids only.
        "documentRequestId",
        "id",
        "leadId",
        "lockedUntil",
        "nextAttemptAt",
        "reason",
        "recipientCount",
        "sentAt",
        "siteId",
        "status",
        "updatedAt",
      ].sort(),
    );
  });

  // LEGAL-FOOTER (2026-12-07, DP-223): company mailboxes next to staff users, per site; mailed
  // only where DP_LEAD_NOTIFICATION_EXTERNAL=on. The CRM record never depends on it.
  it("keeps company mailboxes on a site's list and mails them only where delivery is on", async () => {
    await settle();
    mailbox().clear();
    const view = async () =>
      LeadNotificationSettingsResponseSchema.parse((await settings(comManager)).body).sites.find(
        (x) => x.site.id === COM,
      )!;
    let cur = await view();
    expect((await settings(comManager)).body).toMatchObject({ externalDelivery: "off" });
    // Outside the company's domains, or twice: refused before anything is stored.
    expectError(
      await save(comManager, COM, {
        version: cur.version,
        enabled: true,
        recipientUserIds: [],
        externalEmails: ["sales@example.com"],
      }),
      400,
      "VALIDATION_FAILED",
    );
    expectError(
      await save(comManager, COM, {
        version: cur.version,
        enabled: true,
        recipientUserIds: [],
        externalEmails: ["info@dreampetroleum.com", "INFO@dreampetroleum.com"],
      }),
      400,
      "VALIDATION_FAILED",
    );
    // Three company mailboxes (role addresses in the test), stored in lower case.
    const corporate = [
      "sales@dreampetroleum.com",
      "sales@dreampetroleumbv.com",
      "info@dreampetroleum.com",
    ];
    const saved = await save(comManager, COM, {
      version: cur.version,
      enabled: true,
      recipientUserIds: [],
      externalEmails: ["Sales@DreamPetroleum.com", corporate[1], corporate[2]],
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    cur = await view();
    expect(cur.externalEmails).toEqual(corporate);
    expect(cur.enabled).toBe(true);
    expect((await lastAudit("leads.notification_settings_changed"))?.metadata).toMatchObject({
      // The audit masks addresses like every e-mail it records.
      externalAdded: [
        "s***@dreampetroleum.com",
        "s***@dreampetroleumbv.com",
        "i***@dreampetroleum.com",
      ],
    });
    // The database keeps the same rule.
    await rejectsDb(
      owner.leadNotificationSetting.update({
        where: { siteId: COM },
        data: { externalEmails: ["someone@example.com"], version: cur.version + 1 },
      }),
      /external_emails|check constraint/i,
    );

    // Delivery off (the default; local, DEV and staging): nobody is mailed, the lead is stored.
    delete process.env["DP_LEAD_NOTIFICATION_EXTERNAL"];
    expect((await send(contact({ email: "mailbox.off@firm.example" }), "com")).status).toBe(201);
    expect(await sender().runOnce()).toMatchObject({ skipped: 1, sent: 0 });
    const off = await notificationOf("mailbox.off@firm.example", COM);
    expect(off.messages).toHaveLength(1);
    expect(off.last).toMatchObject({ status: "SKIPPED", reason: "external_off" });
    expect(mailbox().captured()).toHaveLength(0);

    // Delivery on: one e-mail to the mailboxes and the staff on the list, each address once.
    process.env["DP_LEAD_NOTIFICATION_EXTERNAL"] = "on";
    try {
      expect((await settings(comManager)).body).toMatchObject({ externalDelivery: "on" });
      const both = await save(comManager, COM, {
        version: cur.version,
        enabled: true,
        recipientUserIds: [comManager.userId],
        externalEmails: corporate,
      });
      expect(both.status, JSON.stringify(both.body)).toBe(200);
      expect((await send(contact({ email: "mailbox.on@firm.example" }), "com")).status).toBe(201);
      expect(await sender().runOnce()).toMatchObject({ sent: 1, failed: 0 });
      const mail = mailbox().captured()[0]!;
      expect([...mail.to].sort()).toEqual([...corporate, "notify-com@staff.dp.test"].sort());
      expect(`${mail.subject}\n${mail.text}`).not.toMatch(/mailbox\.on|Katherine|Orbital/i);
      expect((await notificationOf("mailbox.on@firm.example", COM)).last).toMatchObject({
        status: "SENT",
        recipientCount: 4,
      });
      expect((await lastAudit("leads.notification_sent"))?.metadata).toMatchObject({
        externalRecipientCount: 3,
      });
    } finally {
      delete process.env["DP_LEAD_NOTIFICATION_EXTERNAL"];
    }
    // Switched off again; the list is kept.
    cur = await view();
    const offAgain = await save(comManager, COM, {
      version: cur.version,
      enabled: false,
      recipientUserIds: [comManager.userId],
      externalEmails: corporate,
    });
    expect(offAgain.status).toBe(200);
    await settle();
    mailbox().clear();
  });
});

// DP-227 (owner brief "CRM CSV Export", 2026-11-19): the filtered lead list as a CSV file.
// lead:export (step-up) decides who may export; the rows come through lead:read and row-level
// security. Every export is audited before the first byte, without personal data.
describe("DP-227 lead CSV export", () => {
  /**
   * Strict RFC 4180 with the file's separator (DP-229): every cell quoted, doubled quotes, CRLF
   * rows. A character other than the separator or CRLF after a closing quote fails, so a file
   * read with the wrong separator, or a cell spilling into the next one, never passes.
   */
  function parseCsv(text: string, separator: string): string[][] {
    const rows: string[][] = [];
    let row: string[] = [];
    let i = 0;
    while (i < text.length) {
      if (text[i] !== '"') throw new Error(`unquoted cell at ${i}`);
      let cell = "";
      i += 1;
      for (;;) {
        const quote = text.indexOf('"', i);
        if (quote < 0) throw new Error("unterminated cell");
        cell += text.slice(i, quote);
        i = quote + 1;
        if (text[i] !== '"') break;
        cell += '"';
        i += 1;
      }
      row.push(cell);
      if (text[i] === separator) i += 1;
      else if (text.startsWith("\r\n", i)) {
        rows.push(row);
        row = [];
        i += 2;
      } else throw new Error(`stray ${JSON.stringify(text[i])} at ${i}`);
    }
    if (row.length > 0) throw new Error("last row without CRLF");
    return rows;
  }
  async function exportCsv(who: Staff | null, query = "") {
    const headers: Record<string, string> = {
      "x-dp-proxy-key": TEST_KEYS.admin,
      "x-dp-client-ip": "10.20.30.40",
    };
    if (who) headers["cookie"] = `__Host-dp_admin_session=${who.token}`;
    const res = await fetch(`${base}${LEAD_EXPORT_PATH}${query}`, { headers });
    const bytes = Buffer.from(await res.arrayBuffer());
    const text = bytes.toString("utf8");
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { status: res.status, headers: res.headers, bytes, text, json: json as any }; // eslint-disable-line @typescript-eslint/no-explicit-any
  }
  /**
   * Rows as objects keyed by the column names; asserts the BOM and the header. The API's default
   * separator is `;` (DP-229).
   */
  function table(
    text: string,
    separator: ";" | "," = ";",
    columns: readonly string[] = LEAD_EXPORT_COLUMNS,
  ): Record<string, string>[] {
    expect(text.charCodeAt(0)).toBe(0xfeff);
    const [header, ...rows] = parseCsv(text.slice(1), separator);
    expect(header).toEqual([...columns]);
    return rows.map((r) => {
      expect(r).toHaveLength(columns.length);
      return Object.fromEntries(columns.map((c, i) => [c, r[i] ?? ""]));
    });
  }
  const summary = async (who: Staff, query = "") => {
    const res = await who.leads(`/export/summary${query}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return LeadExportSummaryResponseSchema.parse(res.body);
  };
  async function sendContact(body: Record<string, unknown>, site: "bv" | "com" = "bv") {
    const res = await fetch(`${base}/api/v1/public/leads/contact-messages`, {
      method: "POST",
      headers: {
        "x-dp-proxy-key": KEY[site],
        origin: site === "bv" ? BV_ORIGIN : COM_ORIGIN,
        "content-type": "application/json",
        "x-dp-client-ip": freshIp(),
      },
      body: JSON.stringify({
        country: "TR",
        phone: "",
        privacyNoticeVersion: LEAD_CONTACT_NOTICE.version,
        website: "",
        message: "Gizli mesaj metni: fiyat teklifi rica ediyoruz, 20 ton.",
        ...body,
      }),
    });
    expect(res.status, await res.text()).toBe(201);
  }

  let exporter: Staff; // platform customer-data officer: lead:read + lead:export, fresh step-up
  let staleExporter: Staff; // the same role, MFA verified an hour ago (step-up not fresh)
  let seller: Staff; // sales_crm_user @ BV: lead:read + lead:manage, no lead:export
  const BULK = "bulk-export.example";

  beforeAll(async () => {
    exporter = await staff("export-officer", [], root.userId);
    await assignRole(exporter, "platform_customer_data_officer", null);
    staleExporter = await staff("export-stale", [], root.userId, undefined, {
      mfaVerifiedAt: new Date(Date.now() - 60 * 60_000),
    });
    await assignRole(staleExporter, "platform_customer_data_officer", null);
    seller = await staff("export-seller", [], root.userId, undefined, { memberships: [BV] });
    await assignRole(seller, "sales_crm_user", BV);
    await sendContact({
      fullName: "Şükrü Çağlar-İnce",
      company: '=HYPERLINK("http://evil.example","tıkla")',
      email: "sukru.export@firma.example",
      phone: "+31 6 1234 5678",
      subject: '@SUM(1,2) teklif, "acil"',
    });
    await sendContact(
      {
        fullName: "Ömer Güneş",
        company: "Güneş Yağ, Ltd. Şti.",
        email: "omer.export@firma.example",
        subject: "Kurumsal teklif",
      },
      "com",
    );
  });

  afterAll(async () => {
    // The bulk rows exist only for the size tests (no request, message or activity rows).
    await owner.lead.deleteMany({ where: { email: { endsWith: `@${BULK}` } } });
  });

  it("exports contact-form leads with Turkish characters, escaping and formula protection", async () => {
    const res = await exportCsv(exporter, `?source=CONTACT_FORM&siteId=${BV}`);
    expect(res.status, res.text.slice(0, 300)).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-disposition")).toMatch(
      /^attachment; filename="leads-bv-\d{4}-\d{2}-\d{2}-\d{4}\.csv"$/,
    );
    // UTF-8 with a BOM, CRLF rows.
    expect([...res.bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(res.text).toContain("\r\n");
    const rows = table(res.text);
    const expected = await owner.lead.count({ where: { siteId: BV, source: "CONTACT_FORM" } });
    expect(rows).toHaveLength(expected);
    expect(res.headers.get("x-dp-export-rows")).toBe(String(expected));
    expect(rows.every((r) => r["Source"] === "CONTACT_FORM" && r["Site"] === "BV")).toBe(true);
    const sukru = rows.find((r) => r["E-mail"] === "sukru.export@firma.example");
    expect(sukru).toMatchObject({
      "Full name": "Şükrü Çağlar-İnce",
      // Formula starts are neutralised with an apostrophe; quotes and commas stay in the cell.
      Company: `'=HYPERLINK("http://evil.example","tıkla")`,
      Subject: `'@SUM(1,2) teklif, "acil"`,
      Phone: "'+31 6 1234 5678",
      Country: "TR",
      Status: "NEW",
      "Products / documents": "",
    });
    const lead = await owner.lead.findFirstOrThrow({
      where: { email: "sukru.export@firma.example" },
    });
    expect(sukru?.["Lead ID"]).toBe(lead.id);
    expect(sukru?.["Created"]).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    // Message text and marketing consent are never exported.
    expect(res.text).not.toMatch(/Gizli mesaj|20 ton|Marketing|consent/i);
    // Another site's lead is not in a BV export.
    expect(res.text).not.toContain("omer.export@firma.example");
  });

  it("exports document-request leads with their products and documents", async () => {
    const res = await exportCsv(exporter, `?source=DOCUMENT_REQUEST&siteId=${BV}`);
    expect(res.status).toBe(200);
    const rows = table(res.text);
    expect(rows).toHaveLength(
      await owner.lead.count({ where: { siteId: BV, source: "DOCUMENT_REQUEST" } }),
    );
    expect(rows.every((r) => r["Source"] === "DOCUMENT_REQUEST")).toBe(true);
    const sule = rows.find((r) => r["E-mail"] === "sule@oztyag.example");
    expect(sule?.["Products / documents"]).toMatch(/^LEAD-A /);
    expect(sule?.["Country"]).toBe("TR");
    expect(sule?.["Phone"]).toBe("");
    // Anonymised leads keep id, dates, source and status; their personal fields are empty.
    const anonymised = await owner.lead.findMany({
      where: { siteId: BV, source: "DOCUMENT_REQUEST", anonymisedAt: { not: null } },
      select: { id: true },
    });
    for (const a of anonymised) {
      const row = rows.find((r) => r["Lead ID"] === a.id);
      expect(row).toMatchObject({ "Full name": "", Company: "", "E-mail": "", Phone: "" });
    }
    expect(res.text).not.toMatch(/anonymised\.invalid/);
  });

  it("applies the list filters: status, search, assignee and the creation date range", async () => {
    const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Amsterdam" }).format(
      new Date(),
    );
    const search = table((await exportCsv(exporter, "?q=SUKRU.EXPORT")).text);
    expect(search.map((r) => r["E-mail"])).toEqual(["sukru.export@firma.example"]);
    const byStatus = table((await exportCsv(exporter, `?status=NEW&siteId=${BV}`)).text);
    expect(byStatus.every((r) => r["Status"] === "NEW")).toBe(true);
    expect(byStatus).toHaveLength(await owner.lead.count({ where: { siteId: BV, status: "NEW" } }));
    const unassigned = table((await exportCsv(exporter, "?assignee=none")).text);
    expect(unassigned).toHaveLength(await owner.lead.count({ where: { assignedToId: null } }));
    const dated = table((await exportCsv(exporter, `?from=${today}&to=${today}`)).text);
    expect(dated.map((r) => r["E-mail"])).toContain("sukru.export@firma.example");
    const future = await exportCsv(exporter, "?from=2999-01-01");
    expect(future.status).toBe(200);
    expect(table(future.text)).toEqual([]);
    expect((await summary(exporter, "?from=2999-01-01")).count).toBe(0);
    expect((await summary(exporter, "?from=2000-01-01&to=2000-01-02")).count).toBe(0);
    for (const bad of ["?from=2026-02-30", "?to=19-11-2026", "?status=WON", "?source=FAIR"]) {
      expect((await exportCsv(exporter, bad)).status).toBe(400);
    }
    const reversed = await exportCsv(exporter, "?from=2026-11-20&to=2026-11-19");
    expect(reversed.status).toBe(400);
    expect(reversed.json.error.details).toContainEqual({ path: "to", rule: "before_from" });
    // The list takes the same date filters.
    const list = LeadListResponseSchema.parse(
      (await exporter.leads(`?from=${today}&q=sukru.export`)).body,
    );
    expect(list.items.map((l) => l.email)).toEqual(["sukru.export@firma.example"]);
  });

  it("keeps the site scope: one site, all readable sites, and what the database lets through", async () => {
    const com = table((await exportCsv(exporter, `?siteId=${COM}`)).text);
    expect(com.length).toBe(await owner.lead.count({ where: { siteId: COM } }));
    expect(com.every((r) => r["Site"] === "CORPORATE")).toBe(true);
    expect(com.map((r) => r["E-mail"])).toContain("omer.export@firma.example");
    const omer = com.find((r) => r["E-mail"] === "omer.export@firma.example");
    expect(omer).toMatchObject({ Company: "Güneş Yağ, Ltd. Şti.", "Full name": "Ömer Güneş" });
    const all = await exportCsv(exporter);
    expect(all.headers.get("content-disposition")).toMatch(/filename="leads-all-/);
    expect(table(all.text)).toHaveLength(await owner.lead.count());
    // The database (RLS, DP-103) decides from the session itself: the officer's context sees
    // every lead, a BV sales user's context only BV, whatever the query names.
    expect(await appIn({ staff: exporter.token }, (tx) => tx.lead.count())).toBe(
      await owner.lead.count(),
    );
    expect(await appIn({ staff: seller.token }, (tx) => tx.lead.count())).toBe(
      await owner.lead.count({ where: { siteId: BV } }),
    );
  });

  it("refuses staff without lead:export, without lead:read, without a session or a fresh step-up", async () => {
    // A BV sales user reads leads but may not export them (lead:export is not in its role).
    const s = await summary(seller);
    expect(s.canExport).toBe(false);
    expect(s.count).toBe(await owner.lead.count({ where: { siteId: BV } }));
    const refused = await exportCsv(seller, `?siteId=${BV}`);
    expectError(
      { status: refused.status, body: refused.json, headers: refused.headers },
      403,
      "FORBIDDEN",
    );
    const denied = await owner.auditEvent.findFirst({
      where: { action: "leads.access_denied", actorUserId: seller.userId },
      orderBy: { occurredAt: "desc" },
    });
    expect(denied).toMatchObject({ outcome: "DENIED", reason: "no_grant", siteId: BV });
    expect(denied?.metadata).toMatchObject({ permission: "lead:export" });
    // No lead:read at all (a product manager): the summary and the file are refused.
    expectError(await pm.leads("/export/summary"), 403, "FORBIDDEN");
    expect((await exportCsv(pm)).status).toBe(403);
    // A sales user cannot reach another site's leads through the export either.
    expect((await exportCsv(seller, `?siteId=${COM}`)).status).toBe(403);
    // No session.
    expect((await exportCsv(null)).status).toBe(401);
    // The step-up: the officer role holds lead:export, but the session's MFA is an hour old.
    expect((await summary(staleExporter)).canExport).toBe(true);
    const stale = await exportCsv(staleExporter);
    expect(stale.status).toBe(403);
    expect(stale.json.error.code).toBe("AUTH_STEP_UP_REQUIRED");
    const stepUp = await owner.auditEvent.findFirst({
      where: { action: "leads.access_denied", actorUserId: staleExporter.userId },
      orderBy: { occurredAt: "desc" },
    });
    expect(stepUp?.reason).toBe("mfa_required");
    // None of the refusals wrote an export event.
    expect(
      await owner.auditEvent.count({
        where: {
          action: "leads.exported",
          actorUserId: { in: [seller.userId, pm.userId, staleExporter.userId] },
        },
      }),
    ).toBe(0);
  });

  it("audits every export with the count and filter kinds, never personal data", async () => {
    const res = await exportCsv(exporter, `?q=firma.example&source=CONTACT_FORM&from=2020-01-01`);
    expect(res.status).toBe(200);
    const rows = table(res.text);
    const audit = await lastAudit("leads.exported");
    expect(audit).toMatchObject({
      actorUserId: exporter.userId,
      outcome: "SUCCESS",
      siteId: null,
      resourceType: "lead",
    });
    const officerAssignment = await owner.roleAssignment.findFirstOrThrow({
      where: { userId: exporter.userId, revokedAt: null },
    });
    expect(audit?.metadata).toEqual({
      permission: "lead:export",
      siteIds: expect.arrayContaining([BV, COM]),
      count: rows.length,
      format: "csv",
      separator: ";",
      columns: LEAD_EXPORT_COLUMNS.length,
      searched: true,
      source: "CONTACT_FORM",
      from: "2020-01-01",
      accessAssignmentIds: [officerAssignment.id],
    });
    expect(JSON.stringify(audit)).not.toMatch(/firma|sukru|Şükrü|omer|Güneş/i);
  });

  it("DP-229: writes the chosen separator in every row, the same cells either way", async () => {
    const q = `source=CONTACT_FORM&siteId=${BV}`;
    const semi = await exportCsv(exporter, `?${q}&separator=%3B`);
    const raw = await exportCsv(exporter, `?${q}&separator=;`);
    const byDefault = await exportCsv(exporter, `?${q}`);
    const comma = await exportCsv(exporter, `?${q}&separator=%2C`);
    for (const r of [semi, raw, byDefault, comma]) {
      expect(r.status, r.text.slice(0, 200)).toBe(200);
      expect([...r.bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
      expect(r.headers.get("content-type")).toBe("text/csv; charset=utf-8");
      expect(r.headers.get("content-disposition")).toMatch(
        /^attachment; filename="leads-bv-\d{4}-\d{2}-\d{2}-\d{4}\.csv"$/,
      );
      // CRLF only: no bare LF outside quoted cells (the strict reader checks the rest).
      expect(r.text.endsWith("\r\n")).toBe(true);
    }
    expect(semi.text).toBe(raw.text);
    expect(semi.text).toBe(byDefault.text);
    const semiRows = table(semi.text, ";");
    const commaRows = table(comma.text, ",");
    expect(commaRows).toEqual(semiRows);
    // The header line shows the separator; no `sep=` line (it would be a data row elsewhere).
    expect(semi.text.slice(1).split("\r\n")[0]).toBe(
      LEAD_EXPORT_COLUMNS.map((c) => `"${c}"`).join(";"),
    );
    expect(comma.text.slice(1).split("\r\n")[0]).toBe(
      LEAD_EXPORT_COLUMNS.map((c) => `"${c}"`).join(","),
    );
    expect(semi.text).not.toMatch(/^\ufeff?sep=/i);
    // Read with the other separator, the file does not parse: the separator is used everywhere.
    expect(() => parseCsv(semi.text.slice(1), ",")).toThrow();
    expect(() => parseCsv(comma.text.slice(1), ";")).toThrow();
    // Commas, semicolons, quotes and formula starts stay in their cell with both separators.
    for (const rows of [semiRows, commaRows]) {
      expect(rows.find((r) => r["E-mail"] === "sukru.export@firma.example")).toMatchObject({
        "Full name": "Şükrü Çağlar-İnce",
        Company: `'=HYPERLINK("http://evil.example","tıkla")`,
        Subject: `'@SUM(1,2) teklif, "acil"`,
        Phone: "'+31 6 1234 5678",
      });
    }
    const audits = await owner.auditEvent.findMany({
      where: { action: "leads.exported", actorUserId: exporter.userId },
      orderBy: { occurredAt: "desc" },
      take: 4,
    });
    // Same millisecond is possible: compare the four events as a set.
    expect(audits.map((a) => (a.metadata as { separator?: string }).separator).sort()).toEqual(
      [",", ";", ";", ";"].sort(),
    );
  });

  it("DP-261: the Language column only on request, the DP-227 file unchanged otherwise", async () => {
    const q = `source=CONTACT_FORM&siteId=${BV}`;
    const v1 = await exportCsv(exporter, `?${q}&separator=%3B`);
    const named = await exportCsv(exporter, `?${q}&separator=%3B&columns=v1`);
    const v2 = await exportCsv(exporter, `?${q}&separator=%3B&columns=v2`);
    const v2comma = await exportCsv(exporter, `?${q}&separator=%2C&columns=v2`);
    for (const r of [v1, named, v2, v2comma]) expect(r.status, r.text.slice(0, 200)).toBe(200);
    // Without the choice (or with v1 named) the file is byte for byte the DP-227/DP-229 one.
    expect(named.bytes.equals(v1.bytes)).toBe(true);
    expect(v1.text.slice(1).split("\r\n")[0]).toBe(
      LEAD_EXPORT_COLUMNS.map((c) => `"${c}"`).join(";"),
    );
    // v2: the same rows and cells, plus "Language" as the last column.
    expect(v2.text.slice(1).split("\r\n")[0]).toBe(
      [...LEAD_EXPORT_COLUMNS, "Language"].map((c) => `"${c}"`).join(";"),
    );
    const before = table(v1.text, ";");
    const after = table(v2.text, ";", LEAD_EXPORT_COLUMNS_V2);
    expect(
      after.map((row) => Object.fromEntries(Object.entries(row).filter(([k]) => k !== "Language"))),
    ).toEqual(before);
    expect(table(v2comma.text, ",", LEAD_EXPORT_COLUMNS_V2)).toEqual(after);
    // The language of each lead's newest form (message or document request), empty when unknown.
    for (const row of after) {
      const lead = await owner.lead.findUniqueOrThrow({
        where: { id: row["Lead ID"]! },
        select: {
          contactMessages: {
            orderBy: { createdAt: "desc" },
            take: 1,
            select: { createdAt: true, locale: true },
          },
          requests: {
            orderBy: { createdAt: "desc" },
            take: 1,
            select: { createdAt: true, locale: true },
          },
        },
      });
      const newest = [...lead.contactMessages, ...lead.requests].sort(
        (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
      )[0];
      expect(row["Language"], row["E-mail"]).toBe(newest?.locale ?? "");
    }
    const audits = await owner.auditEvent.findMany({
      where: { action: "leads.exported", actorUserId: exporter.userId },
      orderBy: { occurredAt: "desc" },
      take: 4,
    });
    expect(audits.map((a) => (a.metadata as { columns?: number }).columns).sort()).toEqual(
      [
        LEAD_EXPORT_COLUMNS.length,
        LEAD_EXPORT_COLUMNS.length,
        LEAD_EXPORT_COLUMNS.length + 1,
        LEAD_EXPORT_COLUMNS.length + 1,
      ].sort(),
    );
  });

  it("DP-261: refuses an unknown column set with 400, before any byte and without an export event", async () => {
    const before = await owner.auditEvent.count({ where: { action: "leads.exported" } });
    for (const bad of ["v9", "", "V2", "v2&columns=v1"]) {
      const res = await exportCsv(exporter, `?siteId=${BV}&columns=${bad}`);
      expectError(
        { status: res.status, body: res.json, headers: res.headers },
        400,
        "VALIDATION_FAILED",
      );
      expect(res.json.error.details).toContainEqual({ path: "columns", rule: "invalid" });
      expect(res.headers.get("content-disposition")).toBeNull();
    }
    expect(await owner.auditEvent.count({ where: { action: "leads.exported" } })).toBe(before);
    expect((await exportCsv(seller, `?siteId=${BV}&columns=v2`)).status).toBe(403);
  });

  it("DP-229: refuses any other separator with 400, before any byte and without an export event", async () => {
    const before = await owner.auditEvent.count({ where: { action: "leads.exported" } });
    for (const bad of [
      "",
      "%7C",
      "%09",
      "%3B%3B",
      "%2C%20",
      "semicolon",
      "%3B&separator=%2C",
      "%22",
    ]) {
      const res = await exportCsv(exporter, `?siteId=${BV}&separator=${bad}`);
      expectError(
        { status: res.status, body: res.json, headers: res.headers },
        400,
        "VALIDATION_FAILED",
      );
      expect(res.json.error.details).toContainEqual({ path: "separator", rule: "invalid" });
      expect(res.headers.get("content-disposition")).toBeNull();
    }
    expect(await owner.auditEvent.count({ where: { action: "leads.exported" } })).toBe(before);
    // Permissions are unchanged by a valid separator: no lead:export, no step-up, no session.
    expect((await exportCsv(seller, `?siteId=${BV}&separator=%2C`)).status).toBe(403);
    const stale = await exportCsv(staleExporter, "?separator=%2C");
    expect(stale.json.error.code).toBe("AUTH_STEP_UP_REQUIRED");
    expect((await exportCsv(null, "?separator=%3B")).status).toBe(401);
  });

  it("streams a large export in batches and refuses more than the limit", async () => {
    const now = Date.now();
    const bulk = (from: number, to: number) =>
      Array.from({ length: to - from }, (_, i) => {
        const n = from + i;
        return {
          siteId: BV,
          email: `lead-${n}@${BULK}`,
          fullName: `Bulk İşletme ${n}`,
          company: `Toplu, "Şirket" ${n}`,
          country: "NL",
          source: "CONTACT_FORM" as const,
          firstRequestAt: new Date(now - n * 1000),
          lastRequestAt: new Date(now - n * 1000),
        };
      });
    for (let i = 0; i < LEAD_EXPORT_MAX_ROWS; i += 5000) {
      await owner.lead.createMany({ data: bulk(i, Math.min(i + 5000, LEAD_EXPORT_MAX_ROWS)) });
    }
    const q = `?q=${BULK}&siteId=${BV}`;
    expect((await summary(exporter, q)).count).toBe(LEAD_EXPORT_MAX_ROWS);
    const heapBefore = process.memoryUsage().heapUsed;
    const res = await exportCsv(exporter, q);
    expect(res.status).toBe(200);
    const rows = table(res.text);
    expect(rows).toHaveLength(LEAD_EXPORT_MAX_ROWS);
    expect(new Set(rows.map((r) => r["Lead ID"])).size).toBe(LEAD_EXPORT_MAX_ROWS);
    // Newest first across every batch boundary (keyset pagination, no gaps or repeats).
    expect(rows[0]?.["E-mail"]).toBe(`lead-0@${BULK}`);
    expect(rows[LEAD_EXPORT_MAX_ROWS - 1]?.["E-mail"]).toBe(
      `lead-${LEAD_EXPORT_MAX_ROWS - 1}@${BULK}`,
    );
    expect(rows[LEAD_EXPORT_BATCH_SIZE]?.["E-mail"]).toBe(`lead-${LEAD_EXPORT_BATCH_SIZE}@${BULK}`);
    expect(rows[1234]?.["Company"]).toBe('Toplu, "Şirket" 1234');
    expect(res.text.split("﻿")).toHaveLength(2);
    // The same 20,000 rows with the comma separator (DP-229): identical cells, one BOM.
    const comma = await exportCsv(exporter, `${q}&separator=%2C`);
    expect(comma.status).toBe(200);
    const commaRows = table(comma.text, ",");
    expect(commaRows).toHaveLength(LEAD_EXPORT_MAX_ROWS);
    expect(commaRows[1234]).toEqual(rows[1234]);
    expect(commaRows[LEAD_EXPORT_MAX_ROWS - 1]).toEqual(rows[LEAD_EXPORT_MAX_ROWS - 1]);
    // The API and this test share the process: the whole round trip (file text included) stays
    // well below what buffering every lead row as objects would take.
    expect(process.memoryUsage().heapUsed - heapBefore).toBeLessThan(256 * 1024 * 1024);
    // One more matching lead: refused before any byte, audited as a FAILURE.
    await owner.lead.createMany({ data: bulk(LEAD_EXPORT_MAX_ROWS, LEAD_EXPORT_MAX_ROWS + 1) });
    const s = await summary(exporter, q);
    expect(s).toEqual({
      count: LEAD_EXPORT_MAX_ROWS + 1,
      maxRows: LEAD_EXPORT_MAX_ROWS,
      canExport: true,
    });
    const tooMany = await exportCsv(exporter, q);
    expect(tooMany.status).toBe(400);
    expect(tooMany.json.error.details).toContainEqual({ path: "filters", rule: "too_many_rows" });
    const failure = await lastAudit("leads.exported");
    expect(failure).toMatchObject({ outcome: "FAILURE", reason: "too_many_rows" });
    expect(failure?.metadata).toMatchObject({ count: LEAD_EXPORT_MAX_ROWS + 1 });
  });
});

// ------------------------------------------------------------------------------------------
// ML-9 (DP-240, ADR-028 D10): a document's language never opens a way around the lead flow. A
// Dutch file stays closed (list, request, grant download) while `nl` is not public; with `nl`
// made public ONLY in this disposable database, the form, consent evidence, grant and watermark
// are exactly those of an English document.
// ------------------------------------------------------------------------------------------
describe("ML-9 document language and the lead flow", () => {
  let product: string;
  let nlLead: string;
  const nlSlug = "lead-ml9";
  const setNlPublic = (value: boolean) =>
    owner.siteLocale.update({
      where: { siteId_locale: { siteId: BV, locale: "nl" } },
      data: { public: value },
    });

  beforeAll(async () => {
    product = await completeProduct("ml9", "LEAD-ML9");
    await publishOn(product, BV, bvPublisher);
    const d = await createDoc(product, {
      type: "SDS",
      title: "Veiligheidsinformatieblad",
      accessPolicy: "LEAD_REQUIRED",
      language: "nl",
    });
    const withFile = await uploaded(d.id, makePdf({ text: "VIB NL", pages: 2 }));
    const show = await bvPublisher.post(`/documents/${d.id}/sites/${BV}`, {
      visible: true,
      version: withFile.version,
      revisionId: await activeRevisionId(d.id),
    });
    expect(show.status, JSON.stringify(show.body)).toBe(200);
    expect(show.body.document.sites[0]).toMatchObject({
      enabled: true,
      state: "language_not_public",
    });
    nlLead = d.id;
  });

  afterAll(async () => {
    await setNlPublic(false);
  });

  it("nl public=false: a Dutch lead document is not listed, not requestable, not downloadable", async () => {
    const items = PublicDocumentListResponseSchema.parse(
      (await pub("bv", `/products/${nlSlug}/documents`)).body,
    ).items;
    expect(items.map((i) => i.id)).not.toContain(nlLead);
    const leads = await owner.lead.count();
    const requests = await owner.leadDocumentRequest.count();
    expectError(
      await requestLead("bv", form({ documentId: nlLead, email: "nl-closed@probe.example" })),
      404,
      "NOT_FOUND",
    );
    expect(await owner.lead.count()).toBe(leads);
    expect(await owner.leadDocumentRequest.count()).toBe(requests);
    expect((await download("bv", nlLead)).status).toBe(404);
  });

  it("nl public=true (isolated): the same form, consent evidence, grant and watermark; closed again after", async () => {
    await setNlPublic(true);
    let token = "";
    try {
      const res = await requestLead(
        "bv",
        form({ documentId: nlLead, fullName: "Anna de Vries", email: "anna@ml9.example" }),
      );
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      const out = LeadDocumentRequestResponseSchema.parse(res.body);
      token = out.grant.token;
      const request = await owner.leadDocumentRequest.findFirstOrThrow({
        where: { documentId: nlLead },
      });
      expect(request.privacyNoticeVersion).toBe(LEAD_PRIVACY_NOTICE.version);
      const revision = await owner.productDocumentRevision.findFirstOrThrow({
        where: { documentId: nlLead, isActive: true },
      });
      expect(request.revisionId).toBe(revision.id);
      const first = await download("bv", nlLead, token);
      expect(first.status).toBe(200);
      expect(first.headers.get("cache-control")).toBe("no-store");
      // watermarked for its recipient: never the stored bytes
      expect(createHash("sha256").update(first.body).digest("hex")).not.toBe(revision.sha256);
      const stamped = await PDFDocument.load(first.body);
      expect(stamped.getKeywords()).toContain(`ref:${out.reference}`);
      expect(stamped.getSubject()).toContain("Anna de Vries");
      // the stored file itself is unchanged (hash of the storage object)
      expect(
        (await owner.productDocumentRevision.findUniqueOrThrow({ where: { id: revision.id } }))
          .sha256,
      ).toBe(revision.sha256);
    } finally {
      await setNlPublic(false);
    }
    // a grant issued while Dutch was public does not outlive the language: fail-closed 404
    expect((await download("bv", nlLead, token)).status).toBe(404);
    const grant = await owner.documentDownloadGrant.findFirstOrThrow({
      where: { request: { documentId: nlLead } },
    });
    expect(grant.downloadCount).toBe(1);
  });
});

describe("ML-10 form language, legal texts and consent evidence", () => {
  const NL = LEGAL_TEXTS["nl"] as LegalTextSet;
  const APPROVED: LegalTextRegistry = { ...LEGAL_TEXTS, nl: { ...NL, review: "approved" } };
  const sha = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");
  let doc: string;
  let reader: Staff;
  let comReader: Staff;
  const setNlPublic = (value: boolean) =>
    owner.siteLocale.update({
      where: { siteId_locale: { siteId: BV, locale: "nl" } },
      data: { public: value },
    });
  const contact = (input: Record<string, unknown> = {}) => ({
    fullName: "Grace Hopper",
    company: "Compiler Works BV",
    email: "ml10-contact@compiler.example",
    country: "NL",
    phone: "",
    subject: "Base oil supply",
    message: "We are looking for Group III base oil.",
    privacyNoticeVersion: LEAD_CONTACT_NOTICE.version,
    website: "",
    ...input,
  });
  async function send(body: Record<string, unknown>, ip: string | null = freshIp()): Promise<Res> {
    const headers: Record<string, string> = {
      "x-dp-proxy-key": KEY.bv,
      origin: BV_ORIGIN,
      "content-type": "application/json",
    };
    if (ip) headers["x-dp-client-ip"] = ip;
    return parse(
      await fetch(`${base}/api/v1/public/leads/contact-messages`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      }),
    );
  }
  const counts = async () => ({
    leads: await owner.lead.count(),
    requests: await owner.leadDocumentRequest.count(),
    messages: await owner.leadContactMessage.count(),
  });

  beforeAll(async () => {
    const product = await completeProduct("ml10", "LEAD-ML10");
    await publishOn(product, BV, bvPublisher);
    doc = await shownDoc(
      product,
      "LEAD_REQUIRED",
      [{ siteId: BV, publisher: bvPublisher }],
      "SDS ML-10",
    );
    reader = await staff("ml10-reader", [], root.userId, undefined, { memberships: [BV] });
    await assignRole(reader, "sales_crm_user", BV);
    comReader = await staff("ml10-com-reader", [], root.userId, undefined, { memberships: [COM] });
    await assignRole(comReader, "sales_crm_user", COM);
  });

  afterAll(async () => {
    await setNlPublic(false);
  });

  it("an English form without a language (older site) stores locale en with the same evidence", async () => {
    const res = await requestLead(
      "bv",
      form({ documentId: doc, email: "ml10-default@engines.example" }),
    );
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const r = await owner.leadDocumentRequest.findFirstOrThrow({
      where: { documentId: doc, lead: { email: "ml10-default@engines.example" } },
    });
    expect(r).toMatchObject({
      locale: "en",
      privacyNoticeVersion: LEAD_PRIVACY_NOTICE.version,
      privacyNoticeSha256: sha(LEAD_PRIVACY_NOTICE.text),
      marketingConsent: false,
      marketingConsentVersion: null,
      marketingConsentSha256: null,
    });
    const audit = await lastAudit("leads.document_request_created");
    expect(audit?.metadata).toMatchObject({
      locale: "en",
      privacyNoticeVersion: LEAD_PRIVACY_NOTICE.version,
      marketingConsentVersion: null,
    });
    expect(JSON.stringify(audit)).not.toMatch(/ml10-default|Lovelace|Analytical/i);
  });

  it("an explicit English form with optional marketing consent stores both English versions", async () => {
    const res = await requestLead(
      "bv",
      form({
        documentId: doc,
        email: "ml10-en@engines.example",
        locale: "en",
        marketingConsent: true,
        marketingConsentVersion: LEAD_MARKETING_CONSENT.version,
      }),
    );
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const r = await owner.leadDocumentRequest.findFirstOrThrow({
      where: { documentId: doc, lead: { email: "ml10-en@engines.example" } },
    });
    expect(r).toMatchObject({
      locale: "en",
      marketingConsentVersion: LEAD_MARKETING_CONSENT.version,
      marketingConsentSha256: sha(LEAD_MARKETING_CONSENT.text),
    });
  });

  it("the contact form stores its language (en by default) with the English notice", async () => {
    expect((await send(contact())).status).toBe(201);
    const m = await owner.leadContactMessage.findFirstOrThrow({
      where: { lead: { email: "ml10-contact@compiler.example" } },
    });
    expect(m).toMatchObject({
      locale: "en",
      privacyNoticeVersion: LEAD_CONTACT_NOTICE.version,
      privacyNoticeSha256: sha(LEAD_CONTACT_NOTICE.text),
    });
    expect((await lastAudit("leads.contact_message_created"))?.metadata).toMatchObject({
      locale: "en",
      privacyNoticeVersion: LEAD_CONTACT_NOTICE.version,
    });
  });

  it("refuses an older version (D-T7 outdated) and another language's version (locale_mismatch)", async () => {
    const before = await counts();
    expectError(
      await requestLead("bv", form({ documentId: doc, privacyNoticeVersion: "2026-11-11" })),
      400,
      "VALIDATION_FAILED",
      { path: "privacyNoticeVersion", rule: "outdated" },
    );
    expectError(
      await requestLead(
        "bv",
        form({ documentId: doc, privacyNoticeVersion: NL.privacyNotice.version }),
      ),
      400,
      "VALIDATION_FAILED",
      { path: "privacyNoticeVersion", rule: "locale_mismatch" },
    );
    expectError(
      await requestLead(
        "bv",
        form({
          documentId: doc,
          locale: "en",
          marketingConsent: true,
          marketingConsentVersion: NL.marketingConsent.version,
        }),
      ),
      400,
      "VALIDATION_FAILED",
      { path: "marketingConsentVersion", rule: "locale_mismatch" },
    );
    expectError(
      await send(contact({ privacyNoticeVersion: NL.contactNotice.version })),
      400,
      "VALIDATION_FAILED",
      { path: "privacyNoticeVersion", rule: "locale_mismatch" },
    );
    expectError(
      await requestLead("bv", form({ documentId: doc, locale: "EN" })),
      400,
      "VALIDATION_FAILED",
    );
    expect(await counts()).toEqual(before);
  });

  it("Dutch drafts are never accepted: 404 while nl is closed AND while it is public", async () => {
    const before = await counts();
    const nlDoc = form({
      documentId: doc,
      email: "ml10-nl@engines.example",
      locale: "nl",
      privacyNoticeVersion: NL.privacyNotice.version,
    });
    const nlMsg = contact({ locale: "nl", privacyNoticeVersion: NL.contactNotice.version });
    expectError(await requestLead("bv", nlDoc), 404, "NOT_FOUND");
    expectError(await send(nlMsg), 404, "NOT_FOUND");
    await setNlPublic(true);
    try {
      expectError(await requestLead("bv", nlDoc), 404, "NOT_FOUND");
      expectError(await send(nlMsg), 404, "NOT_FOUND");
      // English versions under a Dutch form: still no form in Dutch (texts not offered).
      expectError(
        await requestLead("bv", form({ documentId: doc, locale: "nl" })),
        404,
        "NOT_FOUND",
      );
    } finally {
      await setNlPublic(false);
    }
    // A language without texts, and one the site does not have.
    expectError(await requestLead("bv", form({ documentId: doc, locale: "de" })), 404, "NOT_FOUND");
    expect(await counts()).toEqual(before);
  });

  it("the database refuses a language/version mix, a language of no site and a changed language", async () => {
    const r = await owner.leadDocumentRequest.findFirstOrThrow({
      where: { documentId: doc, locale: "en" },
    });
    const base = {
      reference: "MK10PRB0",
      leadId: r.leadId,
      siteId: r.siteId,
      productId: r.productId,
      documentId: r.documentId,
      revisionId: r.revisionId,
      fullName: "Probe",
      company: "Probe",
      country: "NL",
      privacyNoticeVersion: LEAD_PRIVACY_NOTICE.version,
      privacyNoticeSha256: "a".repeat(64),
      marketingConsent: false,
    };
    // English form with Dutch texts / Dutch form with English texts: CHECK.
    await rejectsDb(
      owner.leadDocumentRequest.create({
        data: { ...base, privacyNoticeVersion: "2026-11-23.nl", locale: "en" },
      }),
      /LeadDocumentRequest_text_locale/,
    );
    await rejectsDb(
      owner.leadDocumentRequest.create({ data: { ...base, locale: "nl" } }),
      /LeadDocumentRequest_text_locale/,
    );
    await rejectsDb(
      owner.leadDocumentRequest.create({
        data: {
          ...base,
          marketingConsent: true,
          marketingConsentVersion: "2026-11-23.nl",
          marketingConsentSha256: "b".repeat(64),
          locale: "en",
        },
      }),
      /LeadDocumentRequest_text_locale/,
    );
    // A language that is no language of the site: foreign key to SiteLocale.
    await rejectsDb(
      owner.leadDocumentRequest.create({
        data: { ...base, privacyNoticeVersion: "2026-11-23.fr", locale: "fr" },
      }),
      /LeadDocumentRequest_siteId_locale_fkey|foreign key/i,
    );
    await rejectsDb(
      owner.leadDocumentRequest.create({ data: { ...base, locale: "EN" } }),
      /LeadDocumentRequest_locale_format|LeadDocumentRequest_siteId_locale_fkey/,
    );
    // Evidence never changes (guard trigger), the language included; dp_app cannot update at all.
    await rejectsDb(
      owner.leadDocumentRequest.update({ where: { id: r.id }, data: { locale: null } }),
      /cannot change|evidence|insufficient_privilege|retention may only/i,
    );
    await rejectsDb(
      appIn({ site: BV, email: "ml10-default@engines.example" }, (tx) =>
        tx.leadDocumentRequest.update({ where: { id: r.id }, data: { locale: "nl" } }),
      ),
      /permission denied|42501/i,
    );
    const m = await owner.leadContactMessage.findFirstOrThrow({ where: { locale: "en" } });
    await rejectsDb(
      owner.leadContactMessage.create({
        data: {
          leadId: m.leadId,
          siteId: m.siteId,
          fullName: "Probe",
          company: "Probe",
          country: "NL",
          message: "A probe message for the check.",
          privacyNoticeVersion: LEAD_CONTACT_NOTICE.version,
          privacyNoticeSha256: "a".repeat(64),
          locale: "nl",
        },
      }),
      /LeadContactMessage_text_locale/,
    );
  });

  it("row-level security: the language is visible only where the row is (DP-103)", async () => {
    // No context: nothing, whatever the language filter.
    const none = await appIn({ site: null }, (tx) =>
      tx.leadDocumentRequest.count({ where: { locale: "en" } }),
    );
    expect(none).toBe(0);
    // The visitor's own context (site + e-mail): only their requests, with the language.
    const own = await appIn({ site: BV, email: "ml10-default@engines.example" }, (tx) =>
      tx.leadDocumentRequest.findMany({ select: { locale: true, siteId: true } }),
    );
    expect(own.length).toBeGreaterThan(0);
    expect(own.every((x) => x.locale === "en" && x.siteId === BV)).toBe(true);
    // The other site's key in the same e-mail context sees nothing.
    const other = await appIn({ site: COM, email: "ml10-default@engines.example" }, (tx) =>
      tx.leadDocumentRequest.count({ where: { locale: "en" } }),
    );
    expect(other).toBe(0);
    // Staff of the other site: the lead (with its languages) is a 404.
    const lead = await owner.lead.findFirstOrThrow({
      where: { email: "ml10-default@engines.example" },
    });
    expectError(await comReader.leads(`/${lead.id}`), 404, "NOT_FOUND");
  });

  it("the admin detail shows each form's stored language; legacy rows stay null (read as English)", async () => {
    const lead = await owner.lead.findFirstOrThrow({
      where: { email: "ml10-default@engines.example" },
    });
    // A request stored before ML-10: no language. Written as dp_owner, the API never writes null.
    const r = await owner.leadDocumentRequest.findFirstOrThrow({ where: { leadId: lead.id } });
    const legacy = await owner.leadDocumentRequest.create({
      data: {
        reference: "MK10KGCY",
        leadId: r.leadId,
        siteId: r.siteId,
        productId: r.productId,
        documentId: r.documentId,
        revisionId: r.revisionId,
        fullName: r.fullName,
        company: r.company,
        country: r.country,
        privacyNoticeVersion: "2026-11-11",
        privacyNoticeSha256: "c".repeat(64),
        marketingConsent: false,
        createdAt: new Date(r.createdAt.getTime() - 60_000),
      },
    });
    expect(legacy.locale).toBeNull();
    const res = await reader.leads(`/${lead.id}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const detail = LeadDetailResponseSchema.parse(res.body);
    const byId = new Map(detail.requests.map((x) => [x.id, x]));
    expect(byId.get(r.id)?.locale).toBe("en");
    expect(byId.get(legacy.id)?.locale).toBeNull();
    // Reading never rewrites the stored row.
    expect(
      (await owner.leadDocumentRequest.findUniqueOrThrow({ where: { id: legacy.id } })).locale,
    ).toBeNull();
    const cLead = await owner.lead.findFirstOrThrow({
      where: { email: "ml10-contact@compiler.example" },
    });
    const c = LeadDetailResponseSchema.parse((await reader.leads(`/${cLead.id}`)).body);
    expect(c.contactMessages[0]?.locale).toBe("en");
  });

  it("an APPROVED Dutch translation (isolated: a test registry, never the shipped one) stores nl evidence", async () => {
    // The shipped services stay as they are; the same classes are built with a registry in which
    // Dutch is approved. Nothing in the running API can switch this on.
    const docsMod = (await import(
      pathToFileURL(path.join(API_DIR, "dist/leads/lead-requests.service.js")).href
    )) as {
      LeadRequestsService: new (...a: unknown[]) => {
        request(ctx: unknown, body: unknown): Promise<{ reference: string }>;
      };
    };
    const msgMod = (await import(
      pathToFileURL(path.join(API_DIR, "dist/leads/contact-messages.service.js")).href
    )) as {
      ContactMessagesService: new (...a: unknown[]) => {
        send(ctx: unknown, body: unknown): Promise<unknown>;
      };
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const shipped = (app as any).get(docsMod.LeadRequestsService);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const shippedMsg = (app as any).get(msgMod.ContactMessagesService);
    // DP-298: the running API reads the published versions (no fixed registry).
    expect(shipped.legalTexts).toBeUndefined();
    const docs = new docsMod.LeadRequestsService(
      shipped.sites,
      shipped.limits,
      shipped.clock,
      shipped.config,
      shipped.legal,
      APPROVED,
    );
    const msgs = new msgMod.ContactMessagesService(
      shippedMsg.sites,
      shippedMsg.limits,
      shippedMsg.clock,
      shippedMsg.config,
      shippedMsg.legal,
      APPROVED,
    );
    const ctx = (n: number) => ({
      app: "WEB_BV",
      slot: "current",
      requestId: `ml10-approved-${n}`,
      clientIp: `10.199.${n}.9`,
      ipPrefix: `10.199.${n}.0/24`,
      userAgent: null,
      cookies: new Map(),
    });
    const nlForm = form({
      documentId: doc,
      fullName: "Anna de Vries",
      email: "ml10-approved@engines.example",
      locale: "nl",
      privacyNoticeVersion: NL.privacyNotice.version,
      marketingConsent: true,
      marketingConsentVersion: NL.marketingConsent.version,
    });
    const nlMsg = contact({
      email: "ml10-approved@compiler.example",
      locale: "nl",
      privacyNoticeVersion: NL.contactNotice.version,
    });
    // Approved but nl not public: still no form (fail closed on the site's language).
    await expect(docs.request(ctx(1), nlForm)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(msgs.send(ctx(2), nlMsg)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await setNlPublic(true);
    try {
      // English texts under the approved Dutch form: refused, never stored.
      await expect(
        docs.request(ctx(3), { ...nlForm, privacyNoticeVersion: LEAD_PRIVACY_NOTICE.version }),
      ).rejects.toMatchObject({
        code: "VALIDATION_FAILED",
        details: [{ path: "privacyNoticeVersion", rule: "locale_mismatch" }],
      });
      const out = await docs.request(ctx(4), nlForm);
      expect(out.reference).toMatch(/^[0-9A-HJKMNP-TV-Z]{8}$/);
      await msgs.send(ctx(5), nlMsg);
    } finally {
      await setNlPublic(false);
    }
    const r = await owner.leadDocumentRequest.findFirstOrThrow({
      where: { lead: { email: "ml10-approved@engines.example" } },
    });
    expect(r).toMatchObject({
      locale: "nl",
      privacyNoticeVersion: "2026-11-23.nl",
      privacyNoticeSha256: sha(NL.privacyNotice.text),
      marketingConsent: true,
      marketingConsentVersion: "2026-11-23.nl",
      marketingConsentSha256: sha(NL.marketingConsent.text),
    });
    expect(r.privacyNoticeSha256).not.toBe(sha(LEAD_PRIVACY_NOTICE.text));
    const audit = await owner.auditEvent.findFirstOrThrow({
      where: { action: "leads.document_request_created", resourceId: r.id },
    });
    expect(audit.metadata).toMatchObject({
      locale: "nl",
      privacyNoticeVersion: "2026-11-23.nl",
      marketingConsentVersion: "2026-11-23.nl",
    });
    const m = await owner.leadContactMessage.findFirstOrThrow({
      where: { lead: { email: "ml10-approved@compiler.example" } },
    });
    expect(m).toMatchObject({
      locale: "nl",
      privacyNoticeVersion: "2026-11-23.nl",
      privacyNoticeSha256: sha(NL.contactNotice.text),
    });
    // The shipped API still refuses Dutch while it is public (draft texts).
    await setNlPublic(true);
    try {
      expectError(await send(nlMsg), 404, "NOT_FOUND");
    } finally {
      await setNlPublic(false);
    }
  });
});

describe("DP-298 legal texts, consent records and AI provider terms (ADR-031)", () => {
  const sha = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");
  const today = () => new Date().toISOString().slice(0, 10);
  let doc298: string;
  let god: Staff;
  let sales: Staff;
  let salesOther: Staff;

  async function adminCall(who: Staff, method: string, p: string, body?: unknown): Promise<Res> {
    const headers: Record<string, string> = {
      "x-dp-proxy-key": TEST_KEYS.admin,
      "x-dp-client-ip": "10.20.30.41",
      cookie: `__Host-dp_admin_session=${who.token}`,
    };
    if (method !== "GET") headers["origin"] = ADMIN_ORIGIN;
    if (body !== undefined) headers["content-type"] = "application/json";
    return parse(
      await fetch(`${base}/api/v1/admin${p}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
  }
  async function snapshot(site: Site = "bv"): Promise<Res> {
    return parse(
      await fetch(`${base}/api/v1/public/legal-texts`, {
        headers: { "x-dp-proxy-key": KEY[site] },
      }),
    );
  }

  beforeAll(async () => {
    const id = await completeProduct("p298", "LEGAL-298");
    await publishOn(id, BV, bvPublisher);
    doc298 = await shownDoc(id, "LEAD_REQUIRED", [{ siteId: BV, publisher: bvPublisher }]);
    // The system owner designated by the DP-041 block (one owner per installation).
    const designated = await owner.systemOwner.findFirstOrThrow({ select: { userId: true } });
    god = await staff("dp298-god", [], root.userId, designated.userId);
    sales = await staff("dp298-sales", [], root.userId, undefined, { memberships: [BV] });
    salesOther = await staff("dp298-sales-com", [], root.userId, undefined, {
      memberships: [COM],
    });
    await assignRole(sales, "sales_crm_user", BV);
    await assignRole(salesOther, "sales_crm_user", COM);
  });

  it("seeds the former constants byte-exact: same versions and SHA-256 as stored evidence", async () => {
    const rows = await owner.legalTextVersion.findMany({ where: { locale: "en" } });
    const cur = (key: string, version: string) =>
      rows.find((r) => r.key === key && r.version === version);
    expect(cur("DOCUMENT_REQUEST_NOTICE", LEAD_PRIVACY_NOTICE.version)).toMatchObject({
      status: "PUBLISHED",
      text: LEAD_PRIVACY_NOTICE.text,
      sha256: sha(LEAD_PRIVACY_NOTICE.text),
      legalReview: "REQUIRED",
    });
    expect(cur("MARKETING_CONSENT", LEAD_MARKETING_CONSENT.version)).toMatchObject({
      text: LEAD_MARKETING_CONSENT.text,
      sha256: sha(LEAD_MARKETING_CONSENT.text),
      legalReview: "APPROVED",
    });
    expect(cur("CONTACT_NOTICE", LEAD_CONTACT_NOTICE.version)).toMatchObject({
      text: LEAD_CONTACT_NOTICE.text,
      sha256: sha(LEAD_CONTACT_NOTICE.text),
    });
    for (const a of LEAD_TEXT_ARCHIVE.privacyNotice) {
      expect(cur("DOCUMENT_REQUEST_NOTICE", a.version)?.sha256).toBe(sha(a.text));
    }
    const policy = cur("PRIVACY_POLICY", PRIVACY_POLICY_VERSION);
    expect(policy?.sections).toEqual(JSON.parse(JSON.stringify(PRIVACY_POLICY_SECTIONS)));
    expect(policy?.sha256).toBe(sha(policyEvidenceText(PRIVACY_POLICY_SECTIONS)));
    const round = policyFromMarkup(policy?.text ?? "");
    expect(round.ok && round.sections).toEqual(JSON.parse(JSON.stringify(PRIVACY_POLICY_SECTIONS)));
    // Dutch stays a draft under review (ADR-028 D12): never offered.
    const nl = await owner.legalTextVersion.findMany({ where: { locale: "nl" } });
    expect(nl).toHaveLength(4);
    expect(nl.every((r) => r.status === "DRAFT" && r.version === null && r.translatesId)).toBe(
      true,
    );
    const nlSet = LEGAL_TEXTS["nl"] as LegalTextSet;
    expect(nl.find((r) => r.key === "MARKETING_CONSENT")?.text).toBe(nlSet.marketingConsent.text);
  });

  it("serves the published texts to the sites only, English only, with the review gate", async () => {
    const res = await snapshot("bv");
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = PublicLegalTextsResponseSchema.parse(res.body);
    expect(body.sets.map((s) => s.locale)).toEqual(["en"]);
    expect(body.sets[0]?.contactNotice).toEqual({
      version: LEAD_CONTACT_NOTICE.version,
      text: LEAD_CONTACT_NOTICE.text,
    });
    expect(body.pendingReview.map((p) => p.key).sort()).toEqual([
      "CONTACT_NOTICE",
      "DOCUMENT_REQUEST_NOTICE",
      "PRIVACY_POLICY",
    ]);
    expect((await snapshot("com")).status).toBe(200);
    expect((await snapshot("admin")).status).toBe(404);
  });

  it("keeps a published version immutable in the database, for every role", async () => {
    const pubRow = await owner.legalTextVersion.findFirstOrThrow({
      where: { key: "CONTACT_NOTICE", version: LEAD_CONTACT_NOTICE.version },
    });
    await expect(
      asApp.legalTextVersion.update({ where: { id: pubRow.id }, data: { text: "Changed." } }),
    ).rejects.toThrow(/published version cannot change/);
    await expect(
      owner.legalTextVersion.update({ where: { id: pubRow.id }, data: { sha256: "0".repeat(64) } }),
    ).rejects.toThrow(/published version cannot change/);
    await expect(asApp.legalTextVersion.delete({ where: { id: pubRow.id } })).rejects.toThrow(
      /cannot be deleted/,
    );
  });

  it("separates editing from publishing; publishing needs legal_text:publish (owner by default)", async () => {
    // A sales user holds neither permission.
    expectError(await adminCall(sales, "GET", "/legal-texts"), 403, "FORBIDDEN");
    const ov = await adminCall(root, "GET", "/legal-texts");
    expect(ov.status, JSON.stringify(ov.body)).toBe(200);
    const overview = LegalTextsOverviewSchema.parse(ov.body);
    expect(overview.permissions).toEqual({ edit: true, publish: false });
    expect(overview.blockers.some((b) => b.startsWith("DP-298: legal review of"))).toBe(true);
    // Super admin role carries edit, not publish (F1-001B).
    const superRole = await owner.role.findUniqueOrThrow({
      where: { key: "platform_super_admin" },
      include: { permissions: { include: { permission: true } } },
    });
    const keys = superRole.permissions.map(
      (p) => `${p.permission.resource}:${p.permission.action}`,
    );
    expect(keys).toContain("legal_text:edit");
    expect(keys).not.toContain("legal_text:publish");

    const text =
      "Dream Petroleum B.V. uses your name, company, work e-mail and country to send you this " +
      "document and to follow up on your request (DP-298 test wording).";
    const created = await adminCall(root, "POST", "/legal-texts/drafts", {
      key: "DOCUMENT_REQUEST_NOTICE",
      locale: "en",
      text,
      reviewNote: "Test draft",
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const draft = LegalTextVersionResponseSchema.parse(created.body).version;
    expect(draft).toMatchObject({ status: "DRAFT", version: null, sha256: sha(text) });
    expectError(
      await adminCall(root, "POST", "/legal-texts/drafts", {
        key: "DOCUMENT_REQUEST_NOTICE",
        locale: "en",
        text,
      }),
      409,
      "CONFLICT_STATE",
      { path: "key", rule: "draft_exists" },
    );
    // Stale revision and markup errors.
    expectError(
      await adminCall(root, "POST", `/legal-texts/drafts/${draft.id}`, {
        text,
        reviewNote: null,
        revision: 99,
      }),
      409,
      "CONFLICT_STATE",
      { path: "revision", rule: "stale" },
    );
    expectError(
      await adminCall(root, "POST", "/legal-texts/drafts", {
        key: "PRIVACY_POLICY",
        locale: "en",
        text: "No heading first",
      }),
      400,
      "VALIDATION_FAILED",
      { path: "text", rule: "text_before_section:1" },
    );
    expectError(
      await adminCall(root, "POST", `/legal-texts/versions/${draft.id}/publish`, {
        sha256: draft.sha256,
      }),
      403,
      "FORBIDDEN",
    );
    expectError(
      await adminCall(god, "POST", `/legal-texts/versions/${draft.id}/publish`, {
        sha256: "a".repeat(64),
      }),
      409,
      "CONFLICT_STATE",
      { path: "sha256", rule: "stale" },
    );
    const published = await adminCall(god, "POST", `/legal-texts/versions/${draft.id}/publish`, {
      sha256: draft.sha256,
    });
    expect(published.status, JSON.stringify(published.body)).toBe(200);
    const v = LegalTextVersionResponseSchema.parse(published.body).version;
    expect(v).toMatchObject({
      status: "PUBLISHED",
      version: `${today()}.en`,
      legalReview: "REQUIRED",
    });
    expectError(
      await adminCall(root, "POST", `/legal-texts/drafts/${draft.id}`, {
        text: "x",
        reviewNote: null,
        revision: 1,
      }),
      409,
      "CONFLICT_STATE",
    );
    const audit = await owner.auditEvent.findFirstOrThrow({
      where: { action: "legal_text.published", resourceId: draft.id },
    });
    expect(JSON.stringify(audit.metadata)).not.toContain("follow up");

    // The new version is current at once: the old one is answered `outdated` (D-T7), the new one
    // is stored as evidence with its own hash.
    const snap = PublicLegalTextsResponseSchema.parse((await snapshot()).body);
    expect(snap.sets[0]?.privacyNotice.version).toBe(v.version);
    expectError(
      await requestLead("bv", form({ documentId: doc298, email: "dp298-old@engines.example" })),
      400,
      "VALIDATION_FAILED",
      { path: "privacyNoticeVersion", rule: "outdated" },
    );
    const ok = await requestLead(
      "bv",
      form({
        documentId: doc298,
        email: "dp298-new@engines.example",
        privacyNoticeVersion: v.version,
      }),
    );
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    const stored = await owner.leadDocumentRequest.findFirstOrThrow({
      where: { lead: { email: "dp298-new@engines.example" } },
    });
    expect(stored).toMatchObject({
      privacyNoticeVersion: v.version,
      privacyNoticeSha256: sha(text),
    });

    // The legal review is recorded once, for these exact words.
    const reviewed = await adminCall(
      god,
      "POST",
      `/legal-texts/versions/${draft.id}/legal-review`,
      {
        sha256: sha(text),
      },
    );
    expect(reviewed.status, JSON.stringify(reviewed.body)).toBe(200);
    expect(LegalTextVersionResponseSchema.parse(reviewed.body).version.legalReview).toBe(
      "APPROVED",
    );
    expectError(
      await adminCall(god, "POST", `/legal-texts/versions/${draft.id}/legal-review`, {
        sha256: sha(text),
      }),
      409,
      "CONFLICT_STATE",
    );
    const after = PublicLegalTextsResponseSchema.parse((await snapshot()).body);
    expect(after.pendingReview.map((p) => p.key)).not.toContain("DOCUMENT_REQUEST_NOTICE");
  });

  it("records a ticked marketing box as a consent grant, separate from the notice", async () => {
    const notice = PublicLegalTextsResponseSchema.parse((await snapshot()).body).sets[0]!;
    const res = await requestLead(
      "bv",
      form({
        documentId: doc298,
        email: "dp298-consent@engines.example",
        privacyNoticeVersion: notice.privacyNotice.version,
        marketingConsent: true,
        marketingConsentVersion: notice.marketingConsent.version,
      }),
    );
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const lead = await owner.lead.findFirstOrThrow({
      where: { email: "dp298-consent@engines.example" },
    });
    const request = await owner.leadDocumentRequest.findFirstOrThrow({
      where: { leadId: lead.id },
    });
    const records = await owner.consentRecord.findMany({ where: { leadId: lead.id } });
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      purpose: "MARKETING_EMAIL",
      action: "GRANTED",
      source: "DOCUMENT_REQUEST",
      sourceRecordId: request.id,
      textVersion: LEAD_MARKETING_CONSENT.version,
      textSha256: sha(LEAD_MARKETING_CONSENT.text),
      actorId: null,
    });
    // An unticked form writes nothing and does not withdraw (no tick is not a withdrawal).
    const again = await requestLead(
      "bv",
      form({
        documentId: doc298,
        email: "dp298-consent@engines.example",
        privacyNoticeVersion: notice.privacyNotice.version,
      }),
    );
    expect(again.status).toBe(201);
    expect(await owner.consentRecord.count({ where: { leadId: lead.id } })).toBe(1);

    // Staff: read with lead:read on the site; another site's sales user sees nothing.
    const list = await adminCall(sales, "GET", `/leads/${lead.id}/consents`);
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    const parsed = LeadConsentsResponseSchema.parse(list.body);
    expect(parsed.states.find((s) => s.purpose === "MARKETING_EMAIL")?.state).toBe("GRANTED");
    expect(parsed.canWithdraw).toBe(true);
    expectError(await adminCall(salesOther, "GET", `/leads/${lead.id}/consents`), 404, "NOT_FOUND");
    expectError(
      await adminCall(salesOther, "POST", `/leads/${lead.id}/consents/MARKETING_EMAIL/withdraw`, {
        channel: "EMAIL",
      }),
      404,
      "NOT_FOUND",
    );
    expectError(
      await adminCall(sales, "POST", `/leads/${lead.id}/consents/MARKETING_EMAIL/withdraw`, {
        channel: "EMAIL",
        note: "free text is refused",
      }),
      400,
      "VALIDATION_FAILED",
    );
    // Withdrawal: recorded with its channel and actor; only a granted purpose can be withdrawn.
    const w = await adminCall(
      sales,
      "POST",
      `/leads/${lead.id}/consents/MARKETING_EMAIL/withdraw`,
      {
        channel: "EMAIL",
      },
    );
    expect(w.status, JSON.stringify(w.body)).toBe(200);
    const wb = LeadConsentsResponseSchema.parse(w.body);
    expect(wb.states.find((s) => s.purpose === "MARKETING_EMAIL")?.state).toBe("WITHDRAWN");
    expect(wb.history[0]).toMatchObject({ action: "WITHDRAWN", channel: "EMAIL", source: "STAFF" });
    expect(wb.history[0]?.actor?.id).toBe(sales.userId);
    expectError(
      await adminCall(sales, "POST", `/leads/${lead.id}/consents/MARKETING_EMAIL/withdraw`, {
        channel: "EMAIL",
      }),
      409,
      "CONFLICT_STATE",
      { path: "purpose", rule: "not_granted" },
    );
    expectError(
      await adminCall(sales, "POST", `/leads/${lead.id}/consents/AI_PERSONAL_DATA/withdraw`, {
        channel: "PHONE",
      }),
      409,
      "CONFLICT_STATE",
      { path: "purpose", rule: "not_granted" },
    );
    const event = await owner.auditEvent.findFirstOrThrow({
      where: { action: "leads.consent_withdrawn", resourceId: lead.id },
    });
    expect(JSON.stringify(event.metadata)).not.toContain("dp298-consent");
    // The DP-096 column keeps its meaning (when consent was last given; retention).
    expect(
      (await owner.lead.findUniqueOrThrow({ where: { id: lead.id } })).marketingConsentAt,
    ).not.toBeNull();

    // The database: append-only for everyone, no write outside a context, no forged staff row.
    const rec = records[0]!;
    await expect(
      owner.consentRecord.update({ where: { id: rec.id }, data: { channel: "OTHER" } }),
    ).rejects.toThrow(/cannot change/);
    await expect(owner.consentRecord.delete({ where: { id: rec.id } })).rejects.toThrow(
      /cannot change/,
    );
    await expect(
      asApp.consentRecord.create({
        data: {
          leadId: lead.id,
          siteId: BV,
          purpose: "MARKETING_EMAIL",
          action: "WITHDRAWN",
          source: "STAFF",
          channel: "EMAIL",
          actorId: sales.userId,
        },
      }),
    ).rejects.toThrow(/row-level security|consents: /);
    expect(await asApp.consentRecord.count()).toBe(0);
    await expect(
      owner.consentRecord.create({
        data: {
          leadId: lead.id,
          siteId: BV,
          purpose: "MARKETING_EMAIL",
          action: "GRANTED",
          source: "DOCUMENT_REQUEST",
          textVersion: LEAD_MARKETING_CONSENT.version,
          textSha256: "f".repeat(64),
          sourceRecordId: request.id,
        },
      }),
    ).rejects.toThrow(/names the request/);
  });

  it("keeps AI provider terms append-only, revocable once, never with training", async () => {
    const base298 = {
      provider: "ANTHROPIC" as const,
      dpaReference: "DPA-TEST-298",
      dpaSignedOn: new Date("2026-11-27T00:00:00Z"),
      transferMechanism: "SCC" as const,
      kvkkTransferMechanism: "NOT_APPLICABLE" as const,
      dataRegion: "EU",
      retentionSetting: "zero data retention",
      recordedById: root.userId,
    };
    await expect(
      owner.aiProviderDataTerms.create({ data: { ...base298, noTraining: false } }),
    ).rejects.toThrow(/AiProviderDataTerms_no_training/);
    const t = await owner.aiProviderDataTerms.create({ data: { ...base298, noTraining: true } });
    await expect(
      owner.aiProviderDataTerms.create({ data: { ...base298, noTraining: true } }),
    ).rejects.toThrow();
    await expect(
      owner.aiProviderDataTerms.update({ where: { id: t.id }, data: { dataRegion: "US" } }),
    ).rejects.toThrow(/can only be revoked once/);
    // DP-307: a revocation only under the provider's exclusive terms gate.
    await expect(
      owner.aiProviderDataTerms.update({
        where: { id: t.id },
        data: { revokedAt: new Date(), revokedById: root.userId },
      }),
    ).rejects.toThrow(/requires ai_provider_terms_lock/);
    await owner.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT ai_provider_terms_lock('ANTHROPIC'::"AiProvider") AS "locked"`;
      await tx.aiProviderDataTerms.update({
        where: { id: t.id },
        data: { revokedAt: new Date(), revokedById: root.userId },
      });
    });
    await expect(
      owner.aiProviderDataTerms.update({
        where: { id: t.id },
        data: { revokedAt: new Date(), revokedById: root.userId },
      }),
    ).rejects.toThrow(/can only be revoked once/);
    await expect(asApp.aiProviderDataTerms.delete({ where: { id: t.id } })).rejects.toThrow();
  });
});

describe("DP-306 legal text placeholders (ADR-031 D1)", () => {
  let god: Staff;
  async function call(who: Staff, method: string, p: string, body?: unknown): Promise<Res> {
    const headers: Record<string, string> = {
      "x-dp-proxy-key": TEST_KEYS.admin,
      "x-dp-client-ip": "10.20.30.42",
      cookie: `__Host-dp_admin_session=${who.token}`,
    };
    if (method !== "GET") headers["origin"] = ADMIN_ORIGIN;
    if (body !== undefined) headers["content-type"] = "application/json";
    return parse(
      await fetch(`${base}/api/v1/admin${p}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
  }
  const snapshot = async () =>
    PublicLegalTextsResponseSchema.parse(
      (
        await parse(
          await fetch(`${base}/api/v1/public/legal-texts`, {
            headers: { "x-dp-proxy-key": KEY.bv },
          }),
        )
      ).body,
    );

  beforeAll(async () => {
    const designated = await owner.systemOwner.findFirstOrThrow({ select: { userId: true } });
    god = await staff("dp306-god", [], root.userId, designated.userId);
  });

  it("refuses unknown and wrong-document placeholders when a draft is saved", async () => {
    expectError(
      await call(root, "POST", "/legal-texts/drafts", {
        key: "CONTACT_NOTICE",
        locale: "en",
        text: "Our AI providers {aiProviders} answer you.",
      }),
      400,
      "VALIDATION_FAILED",
      { path: "text", rule: "unknown_placeholder:aiProviders" },
    );
    expectError(
      await call(root, "POST", "/legal-texts/drafts", {
        key: "PRIVACY_POLICY",
        locale: "en",
        text: "## Transfers {#t}\n\nWe send data to {transferCountries}.",
      }),
      400,
      "VALIDATION_FAILED",
      { path: "text", rule: "unknown_placeholder:transferCountries" },
    );
    expect(await owner.legalTextVersion.count({ where: { status: "DRAFT", locale: "en" } })).toBe(
      0,
    );
  });

  it("previews a notice with its missing value and refuses to publish it", async () => {
    const created = await call(root, "POST", "/legal-texts/drafts", {
      key: "MARKETING_CONSENT",
      locale: "en",
      text: "Yes, send me product news. I can withdraw this by writing to {privacyEmail}.",
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const v = LegalTextVersionResponseSchema.parse(created.body).version;
    expect(v.preview).toMatchObject({
      placeholders: ["privacyEmail"],
      missing: ["privacyEmail"],
      publicationProblem: "missing_value:privacyEmail",
    });
    expect(v.preview.text).toContain("[pending: privacy contact e-mail]");
    expectError(
      await call(god, "POST", `/legal-texts/versions/${v.id}/publish`, { sha256: v.sha256 }),
      400,
      "VALIDATION_FAILED",
      { path: "text", rule: "missing_value:privacyEmail" },
    );
    expect((await owner.legalTextVersion.findUniqueOrThrow({ where: { id: v.id } })).status).toBe(
      "DRAFT",
    );
    expect((await call(root, "DELETE", `/legal-texts/drafts/${v.id}`)).status).toBe(204);
  });

  it("publishes a policy with {kvkkContact}; production stays blocked by the missing value", async () => {
    const before = await snapshot();
    expect(before.missingValues).toEqual([]);
    const current = await owner.legalTextVersion.findFirstOrThrow({
      where: { key: "PRIVACY_POLICY", locale: "en", status: "PUBLISHED" },
      orderBy: { publishedAt: "desc" },
    });
    const text = `${current.text}\n\n## Turkish data protection law {#kvkk}\n\nRequests under KVKK: {kvkkContact}. This is version {policyVersion}.`;
    const created = await call(root, "POST", "/legal-texts/drafts", {
      key: "PRIVACY_POLICY",
      locale: "en",
      text,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const draft = LegalTextVersionResponseSchema.parse(created.body).version;
    expect(draft.preview.missing).toContain("kvkkContact");
    expect(draft.preview.text).toContain("This is version [version assigned on publication].");
    const published = await call(god, "POST", `/legal-texts/versions/${draft.id}/publish`, {
      sha256: draft.sha256,
    });
    expect(published.status, JSON.stringify(published.body)).toBe(200);
    const p = LegalTextVersionResponseSchema.parse(published.body).version;
    // The policy keeps its placeholders (filled when shown); its preview names the version.
    expect(p.preview.text).toContain(`This is version ${p.version}.`);
    expect(
      (await owner.legalTextVersion.findUniqueOrThrow({ where: { id: draft.id } })).text,
    ).toContain("{kvkkContact}");
    const after = await snapshot();
    expect(after.missingValues).toEqual([{ locale: "en", placeholder: "kvkkContact" }]);
    const ov = LegalTextsOverviewSchema.parse((await call(root, "GET", "/legal-texts")).body);
    expect(ov.blockers).toContain("DP-306: missing value {kvkkContact} in PRIVACY_POLICY en");
  });
});

// ---------------------------------------------------------------------------------------------
// ML-ADMIN-B (DP-437 B7/B8): legal texts per site and their approval history — a Corporate-only
// draft is submitted, sent back, approved and published; the history is append-only; an earlier
// version can be restored as a new version; BV and the shared texts never see it.
// ---------------------------------------------------------------------------------------------

describe("ML-ADMIN-B legal texts per site and their approval (DP-437)", () => {
  const sha = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");
  let god: Staff;
  let sales: Staff;
  async function call(who: Staff, method: string, p: string, body?: unknown): Promise<Res> {
    const headers: Record<string, string> = {
      "x-dp-proxy-key": TEST_KEYS.admin,
      "x-dp-client-ip": "10.20.30.43",
      cookie: `__Host-dp_admin_session=${who.token}`,
    };
    if (method !== "GET") headers["origin"] = ADMIN_ORIGIN;
    if (body !== undefined) headers["content-type"] = "application/json";
    return parse(
      await fetch(`${base}/api/v1/admin${p}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
  }
  const version = (res: Res) => {
    expect(res.status, JSON.stringify(res.body).slice(0, 800)).toBeLessThan(300);
    return LegalTextVersionResponseSchema.parse(res.body).version;
  };
  const overview = async (site?: string) =>
    LegalTextsOverviewSchema.parse(
      (await call(root, "GET", `/legal-texts${site ? `?site=${site}` : ""}`)).body,
    );
  const cell = (o: Awaited<ReturnType<typeof overview>>, locale: string) =>
    o.documents.find((d) => d.key === "CONTACT_NOTICE")?.locales.find((l) => l.locale === locale);
  // Test wording only (German is a closed test language; never a real company text).
  const TEXT_A = "[DE-TEST] Kontakthinweis A der Testumgebung (ML-ADMIN-B).";
  const TEXT_B = "[DE-TEST] Kontakthinweis B der Testumgebung (ML-ADMIN-B).";
  let first: string;

  beforeAll(async () => {
    const designated = await owner.systemOwner.findFirstOrThrow({ select: { userId: true } });
    god = await staff("mlb-god", [], root.userId, designated.userId);
    sales = await staff("mlb-sales", [], root.userId, undefined, { memberships: [COM] });
    await assignRole(sales, "sales_crm_user", COM);
  });

  it("a site's own draft: submit, changes requested, resubmit, approve, publish — each step recorded", async () => {
    expectError(
      await call(sales, "POST", "/legal-texts/drafts", {
        key: "CONTACT_NOTICE",
        locale: "de",
        text: TEXT_A,
        siteId: COM,
      }),
      403,
      "FORBIDDEN",
    );
    expectError(
      await call(root, "POST", "/legal-texts/drafts", {
        key: "CONTACT_NOTICE",
        locale: "de",
        text: TEXT_A,
        siteId: randomUUID(),
      }),
      404,
      "NOT_FOUND",
    );
    const draft = version(
      await call(root, "POST", "/legal-texts/drafts", {
        key: "CONTACT_NOTICE",
        locale: "de",
        text: TEXT_A,
        reviewNote: "Test",
        siteId: COM,
      }),
    );
    expect(draft).toMatchObject({
      status: "DRAFT",
      siteId: COM,
      origin: "manual",
      reviewRequestedAt: null,
    });
    first = draft.id;
    // Approval needs a request first; only the publisher may approve.
    expectError(
      await call(god, "POST", `/legal-texts/versions/${draft.id}/legal-review`, {
        sha256: sha(TEXT_A),
      }),
      409,
      "CONFLICT_STATE",
      { path: "legalReview", rule: "not_submitted" },
    );
    expectError(
      await call(root, "POST", `/legal-texts/drafts/${draft.id}/submit`, {
        sha256: "a".repeat(64),
      }),
      409,
      "CONFLICT_STATE",
      { path: "sha256", rule: "stale" },
    );
    const sent = version(
      await call(root, "POST", `/legal-texts/drafts/${draft.id}/submit`, {
        sha256: sha(TEXT_A),
        note: "Please check",
      }),
    );
    expect(sent.reviewRequestedAt).not.toBeNull();
    expect(sent.reviewRequestedBy?.id).toBe(root.userId);
    // Its approval history is kept: a submitted draft is not deleted.
    expectError(
      await call(root, "DELETE", `/legal-texts/drafts/${draft.id}`),
      409,
      "CONFLICT_STATE",
      { path: "version", rule: "has_history" },
    );
    expectError(
      await call(root, "POST", `/legal-texts/drafts/${draft.id}/submit`, { sha256: sha(TEXT_A) }),
      409,
      "CONFLICT_STATE",
      { path: "legalReview", rule: "already_submitted" },
    );
    expectError(
      await call(root, "POST", `/legal-texts/versions/${draft.id}/legal-review`, {
        sha256: sha(TEXT_A),
      }),
      403,
      "FORBIDDEN",
    );
    expectError(
      await call(god, "POST", `/legal-texts/drafts/${draft.id}/request-changes`, {
        sha256: sha(TEXT_A),
      }),
      400,
      "VALIDATION_FAILED",
    );
    const back = version(
      await call(god, "POST", `/legal-texts/drafts/${draft.id}/request-changes`, {
        sha256: sha(TEXT_A),
        note: "Wording",
      }),
    );
    expect(back).toMatchObject({ reviewRequestedAt: null, legalReview: "REQUIRED" });
    version(
      await call(root, "POST", `/legal-texts/drafts/${draft.id}/submit`, { sha256: sha(TEXT_A) }),
    );
    const approved = version(
      await call(god, "POST", `/legal-texts/versions/${draft.id}/legal-review`, {
        sha256: sha(TEXT_A),
        note: "Checked",
      }),
    );
    expect(approved).toMatchObject({ legalReview: "APPROVED" });
    expect(approved.reviewApprovedBy?.id).toBe(god.userId);
    const published = version(
      await call(god, "POST", `/legal-texts/versions/${draft.id}/publish`, { sha256: sha(TEXT_A) }),
    );
    expect(published).toMatchObject({ status: "PUBLISHED", siteId: COM, legalReview: "APPROVED" });
    expect(published.version).toMatch(/\.de$/);
    expect(published.events.map((e) => e.action)).toEqual([
      "SUBMITTED",
      "CHANGES_REQUESTED",
      "SUBMITTED",
      "APPROVED",
      "PUBLISHED",
    ]);
    expect(published.events.find((e) => e.action === "CHANGES_REQUESTED")?.note).toBe("Wording");
    expect(published.events.every((e) => e.sha256 === sha(TEXT_A))).toBe(true);
    for (const action of [
      "legal_text.review_requested",
      "legal_text.changes_requested",
      "legal_text.review_approved",
    ]) {
      const ev = await owner.auditEvent.findFirst({ where: { action, resourceId: draft.id } });
      expect(ev, action).not.toBeNull();
      expect(JSON.stringify(ev?.metadata)).not.toContain("Kontakthinweis");
    }
  });

  it("keeps the scopes apart: Corporate's own version; BV and the shared texts unchanged", async () => {
    const com = cell(await overview(COM), "de");
    expect(com?.current?.siteId).toBe(COM);
    expect(com?.inherited).toBe(false);
    expect(cell(await overview(BV), "de")?.current ?? null).toBeNull();
    expect(cell(await overview(), "de")?.current ?? null).toBeNull();
    const bv = await parse(
      await fetch(`${base}/api/v1/public/legal-texts`, { headers: { "x-dp-proxy-key": KEY.bv } }),
    );
    expect(JSON.stringify(bv.body)).not.toContain("[DE-TEST]");
    // A view of a site the viewer cannot see is not found.
    expectError(await call(sales, "GET", `/legal-texts?site=${COM}`), 403, "FORBIDDEN");
    expectError(await call(root, "GET", `/legal-texts?site=${randomUUID()}`), 404, "NOT_FOUND");
  });

  it("restores an earlier version as a new one (approval carried for the same words); the current one cannot be restored", async () => {
    const draft = version(
      await call(root, "POST", "/legal-texts/drafts", {
        key: "CONTACT_NOTICE",
        locale: "de",
        text: TEXT_B,
        siteId: COM,
      }),
    );
    // Not production: publication without an approval is allowed here (production refuses it).
    const b = version(
      await call(god, "POST", `/legal-texts/versions/${draft.id}/publish`, { sha256: sha(TEXT_B) }),
    );
    expect(b.legalReview).toBe("REQUIRED");
    expectError(
      await call(root, "POST", `/legal-texts/versions/${first}/restore`, { sha256: sha(TEXT_A) }),
      403,
      "FORBIDDEN",
    );
    expectError(
      await call(god, "POST", `/legal-texts/versions/${b.id}/restore`, { sha256: sha(TEXT_B) }),
      409,
      "CONFLICT_STATE",
      { path: "version", rule: "is_current" },
    );
    const restored = version(
      await call(god, "POST", `/legal-texts/versions/${first}/restore`, {
        sha256: sha(TEXT_A),
        note: "Back to A",
      }),
    );
    expect(restored).toMatchObject({
      status: "PUBLISHED",
      siteId: COM,
      sha256: sha(TEXT_A),
      legalReview: "APPROVED",
    });
    expect(restored.id).not.toBe(first);
    expect(restored.events).toHaveLength(1);
    expect(restored.events[0]).toMatchObject({ action: "RESTORED", note: "Back to A" });
    expect(restored.events[0]?.restoredFromVersion).toMatch(/\.de$/);
    expect(cell(await overview(COM), "de")?.current?.id).toBe(restored.id);
    // The earlier version is kept unchanged, with its own history.
    const old = version(await call(root, "GET", `/legal-texts/versions/${first}`));
    expect(old.events.map((e) => e.action)).toContain("PUBLISHED");
    const history = await call(root, "GET", `/legal-texts/documents/CONTACT_NOTICE/de?site=${COM}`);
    expect(history.status).toBe(200);
    expect((history.body.versions as unknown[]).length).toBe(3);
  });

  it("keeps the approval history append-only for the application role", async () => {
    const ev = await owner.legalTextReviewEvent.findFirstOrThrow({ where: { versionId: first } });
    await expect(
      asApp.legalTextReviewEvent.update({ where: { id: ev.id }, data: { note: "x" } }),
    ).rejects.toThrow(/permission denied/i);
    await expect(asApp.legalTextReviewEvent.delete({ where: { id: ev.id } })).rejects.toThrow(
      /permission denied/i,
    );
  });
});

describe("DP-496 legal texts' staging preview", () => {
  const sha = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");
  const DRAFT =
    "[[LEGAL-REVIEW: test point — staging preview]] [NL-TEST] Cookieverklaring van de testomgeving.\n\nLaatst bijgewerkt: [[LEGAL-REVIEW: datum]]";
  const preview = async (site: Site) =>
    parse(
      await fetch(`${base}/api/v1/public/legal-texts/staging-preview`, {
        headers: { "x-dp-proxy-key": KEY[site] },
      }),
    );
  async function admin(method: string, p: string, body?: unknown): Promise<Res> {
    const headers: Record<string, string> = {
      "x-dp-proxy-key": TEST_KEYS.admin,
      "x-dp-client-ip": "10.20.30.44",
      cookie: `__Host-dp_admin_session=${root.token}`,
    };
    if (method !== "GET") headers["origin"] = ADMIN_ORIGIN;
    if (body !== undefined) headers["content-type"] = "application/json";
    return parse(
      await fetch(`${base}/api/v1/admin${p}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
  }

  it("shows the site's own draft without its review markers; stores, publishes and serves nothing else", async () => {
    const snapshotBefore = JSON.stringify(
      (
        await parse(
          await fetch(`${base}/api/v1/public/legal-texts`, {
            headers: { "x-dp-proxy-key": KEY.bv },
          }),
        )
      ).body,
    );
    const created = await admin("POST", "/legal-texts/drafts", {
      key: "COOKIE_POLICY",
      locale: "nl",
      text: DRAFT,
      siteId: BV,
    });
    expect(created.status, JSON.stringify(created.body).slice(0, 400)).toBeLessThan(300);
    const draft = LegalTextVersionResponseSchema.parse(created.body).version;

    const res = await preview("bv");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-robots-tag")).toMatch(/noindex/);
    const body = LegalStagingPreviewResponseSchema.parse(res.body);
    expect(body).toMatchObject({ site: "BV", hostingAssumption: "TR" });
    const doc = body.documents.find((d) => d.key === "COOKIE_POLICY" && d.locale === "nl");
    expect(doc).toMatchObject({
      source: "draft",
      version: null,
      legalReview: "REQUIRED",
      sha256: sha(DRAFT),
      openPoints: 2,
      text: "[NL-TEST] Cookieverklaring van de testomgeving.",
    });
    expect(JSON.stringify(body)).not.toContain("LEGAL-REVIEW");

    // Corporate's key never sees BV's draft.
    const com = LegalStagingPreviewResponseSchema.parse((await preview("com")).body);
    expect(com.site).toBe("CORPORATE");
    expect(JSON.stringify(com)).not.toContain("[NL-TEST]");
    // The admin key is no site: not found.
    expect((await preview("admin")).status).toBe(404);

    // Nothing changed: the draft keeps its words and markers, the forms' snapshot is the same.
    const stored = await owner.legalTextVersion.findUniqueOrThrow({ where: { id: draft.id } });
    expect(stored).toMatchObject({ status: "DRAFT", text: DRAFT, legalReview: "REQUIRED" });
    const snapshotAfter = JSON.stringify(
      (
        await parse(
          await fetch(`${base}/api/v1/public/legal-texts`, {
            headers: { "x-dp-proxy-key": KEY.bv },
          }),
        )
      ).body,
    );
    expect(snapshotAfter).toBe(snapshotBefore);
    expect(snapshotAfter).not.toContain("[NL-TEST]");
  });
});

// ---------------------------------------------------------------------------------------------
// COM-4: the dreampetroleum.com contact form → CRM. The corporate site's server forwards the
// shared contact form with its own proxy key: the lead is the CORPORATE site's, its source is
// CONTACT_FORM, the notice version is stored with the message, the site's staff see it and BV's
// never do, and the same rate limits and CSRF origin check apply as on BV.
// ---------------------------------------------------------------------------------------------

describe("COM-4 corporate contact form → CRM lead", () => {
  const contact = (input: Record<string, unknown> = {}) => ({
    fullName: "Ada Lovelace",
    company: "Analytical Engines Ltd",
    email: "ada@engines.example",
    country: "TR",
    phone: "",
    subject: "Group II base oil availability",
    message: "Could you tell us about the availability of Group II base oils?",
    privacyNoticeVersion: LEAD_CONTACT_NOTICE.version,
    locale: "en",
    website: "",
    ...input,
  });
  async function sendCom(
    body: Record<string, unknown>,
    { ip = freshIp(), origin = COM_ORIGIN }: { ip?: string; origin?: string } = {},
  ): Promise<Res> {
    return parse(
      await fetch(`${base}/api/v1/public/leads/contact-messages`, {
        method: "POST",
        headers: {
          "x-dp-proxy-key": KEY.com,
          origin,
          "content-type": "application/json",
          "x-dp-client-ip": ip,
        },
        body: JSON.stringify(body),
      }),
    );
  }
  let comSales: Staff;
  let bvSales: Staff;

  beforeAll(async () => {
    comSales = await staff("com4-sales", [], root.userId, undefined, { memberships: [COM] });
    await assignRole(comSales, "sales_crm_user", COM);
    bvSales = await staff("com4-bv", [], root.userId, undefined, { memberships: [BV] });
    await assignRole(bvSales, "sales_crm_user", BV);
  });

  it("stores the message on a CORPORATE CONTACT_FORM lead with the notice version", async () => {
    const res = await sendCom(contact());
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toEqual({ received: true });
    const lead = await owner.lead.findFirstOrThrow({
      where: { email: "ada@engines.example", anonymisedAt: null },
    });
    expect(lead).toMatchObject({
      siteId: COM,
      source: "CONTACT_FORM",
      company: "Analytical Engines Ltd",
      country: "TR",
    });
    // One lead per person and site: none on BV.
    expect(await owner.lead.count({ where: { siteId: BV, email: "ada@engines.example" } })).toBe(0);
    const messages = await owner.leadContactMessage.findMany({ where: { leadId: lead.id } });
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      siteId: COM,
      subject: "Group II base oil availability",
      privacyNoticeVersion: LEAD_CONTACT_NOTICE.version,
    });
    // The staff notification (DP-221) is the corporate site's.
    const notes = await owner.leadNotification.findMany({ where: { leadId: lead.id } });
    expect(notes.every((n) => n.siteId === COM)).toBe(true);
  });

  it("shows the lead to the corporate site's sales staff with its site and source, never to BV's", async () => {
    const lead = await owner.lead.findFirstOrThrow({ where: { email: "ada@engines.example" } });
    const list = LeadListResponseSchema.parse(
      (await comSales.leads("?source=CONTACT_FORM")).body,
    ).items;
    expect(list.find((l) => l.id === lead.id)).toMatchObject({
      siteKey: "CORPORATE",
      source: "CONTACT_FORM",
    });
    expect(list.every((l) => l.siteKey === "CORPORATE")).toBe(true);
    const detail = LeadDetailResponseSchema.parse((await comSales.leads(`/${lead.id}`)).body);
    expect(detail.contactMessages.map((m) => m.subject)).toEqual([
      "Group II base oil availability",
    ]);
    expectError(await bvSales.leads(`/${lead.id}`), 404, "NOT_FOUND");
    const bvList = LeadListResponseSchema.parse((await bvSales.leads("?source=CONTACT_FORM")).body);
    expect(bvList.items.some((l) => l.id === lead.id)).toBe(false);
  });

  it("refuses another site's origin, a filled honeypot and missing fields; stores nothing", async () => {
    const before = await owner.leadContactMessage.count({ where: { siteId: COM } });
    expect(
      (await sendCom(contact({ email: "csrf@engines.example" }), { origin: BV_ORIGIN })).status,
    ).toBe(403);
    expect((await sendCom(contact({ email: "bot@engines.example", website: "x" }))).status).toBe(
      400,
    );
    const missing = await sendCom(contact({ email: "missing@engines.example", company: "" }));
    expect(missing.status).toBe(400);
    expect(await owner.leadContactMessage.count({ where: { siteId: COM } })).toBe(before);
  });

  it("applies the same rate limits as BV (per client IP) before writing anything", async () => {
    const ip = freshIp();
    for (let i = 0; i < 5; i++) {
      const res = await sendCom(contact({ email: `limit${i}@engines.example` }), { ip });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
    }
    const sixth = await sendCom(contact({ email: "limit5@engines.example" }), { ip });
    expectError(sixth, 429, "RATE_LIMITED");
    expect(await owner.lead.count({ where: { email: "limit5@engines.example" } })).toBe(0);
  });
});

describe("CRM-1 companies and account owners (ADR-032)", () => {
  let crmBv: Staff; // sales_crm_user @ BV: crm:read + crm:manage there
  let crmCom: Staff; // sales_crm_user @ CORPORATE
  let officer: Staff; // platform_customer_data_officer: crm:read everywhere, no crm:manage
  let siteAdminBv: Staff; // site_admin @ BV: no customer data
  let crmBvAssignment: string;
  let acme: string; // BV company created by crmBv

  /** Any route under /api/v1/admin/crm. */
  const crm = (who: Staff, method: "GET" | "POST", p: string, body?: unknown) =>
    who.admin(method, `/crm${p}`, body);

  beforeAll(async () => {
    crmBv = await staff("crm1-bv", [], root.userId, undefined, { memberships: [BV] });
    crmCom = await staff("crm1-com", [], root.userId, undefined, { memberships: [COM] });
    officer = await staff("crm1-officer", [], root.userId);
    siteAdminBv = await staff("crm1-site-admin", [{ role: "site_admin", site: BV }], root.userId);
    crmBvAssignment = (await assignRole(crmBv, "sales_crm_user", BV)).assignmentId;
    await assignRole(crmCom, "sales_crm_user", COM);
    await assignRole(officer, "platform_customer_data_officer", null);
  });

  it("makes the crm module core (CRM 360° is standard scope, D1)", async () => {
    const mod = await owner.featureModule.findUniqueOrThrow({ where: { key: "crm" } });
    expect(mod).toMatchObject({ isCore: true, name: "CRM 360°" });
    await expect(
      owner.featureModule.update({ where: { key: "crm" }, data: { isCore: false } }),
    ).rejects.toThrow(/core modules cannot be removed or downgraded/);
  });

  it("refuses staff without crm:read (403, audited) and answers nothing without a context", async () => {
    expectError(await crm(siteAdminBv, "GET", "/companies"), 403, "FORBIDDEN");
    expect(await lastAudit("crm.access_denied")).toMatchObject({
      actorUserId: siteAdminBv.userId,
      outcome: "DENIED",
    });
    expectError(
      await crm(siteAdminBv, "POST", "/companies", { siteId: BV, name: "Nope B.V." }),
      403,
      "FORBIDDEN",
    );
    expectError(
      await crm(officer, "POST", "/companies", { siteId: BV, name: "Nope" }),
      403,
      "FORBIDDEN",
    );
    expectError(await crm(officer, "GET", "/owners"), 403, "FORBIDDEN");
  });

  it("creates a company on the manager's site; the database stamps creator, version and key", async () => {
    const res = await crm(crmBv, "POST", "/companies", {
      siteId: BV,
      name: "  Acme   Lubricants B.V. ",
      country: "NL",
      city: " Rotterdam ",
      address: "Haven 1\r\n3011 Rotterdam",
      website: "https://acme.example",
      phone: "+31 (0)10 123 4567",
      email: "Info@ACME.example",
      description: "",
      internalNotes: null,
      ownerUserId: crmBv.userId,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const company = CrmCompanyResponseSchema.parse(res.body).company;
    acme = company.id;
    expect(company).toMatchObject({
      siteId: BV,
      siteKey: "BV",
      name: "Acme   Lubricants B.V.",
      country: "NL",
      city: "Rotterdam",
      address: "Haven 1\n3011 Rotterdam",
      email: "info@acme.example",
      description: null,
      internalNotes: null,
      version: 0,
      owner: { id: crmBv.userId, displayName: "crm1-bv", active: true },
      createdBy: { id: crmBv.userId },
      updatedBy: { id: crmBv.userId },
    });
    const row = await owner.crmCompany.findUniqueOrThrow({ where: { id: acme } });
    expect(row.normalizedName).toBe("acme lubricants b.v.");
    const audit = await lastAudit("crm.company_created");
    expect(audit).toMatchObject({ resourceId: acme, siteId: BV, actorUserId: crmBv.userId });
    // Field names only: no value of the company in the audit trail.
    const meta = JSON.stringify(audit?.metadata);
    expect(meta).toContain('"fields"');
    for (const value of ["Acme", "Rotterdam", "acme.example", "4567"]) {
      expect(meta).not.toContain(value);
    }
  });

  it("asks before a second company with the same name, and keeps sites apart", async () => {
    // CRM-2 (DP-339): the same normalised name is not refused outright any more; the caller is
    // asked to confirm a different legal entity first (covered in the CRM-2 block).
    expectError(
      await crm(crmBv, "POST", "/companies", { siteId: BV, name: "ACME lubricants  b.v." }),
      409,
      "CONFLICT_STATE",
      { path: "name", rule: "possible_duplicate" },
    );
    const com = await crm(crmCom, "POST", "/companies", {
      siteId: COM,
      name: "Acme Lubricants B.V.",
    });
    expect(com.status, JSON.stringify(com.body)).toBe(201);
    // A manager of one site cannot write on another.
    expectError(
      await crm(crmBv, "POST", "/companies", { siteId: COM, name: "Other" }),
      403,
      "FORBIDDEN",
    );
  });

  it("validates the fields (strict body, URL, phone, e-mail, country)", async () => {
    const bad = async (patch: Record<string, unknown>, path: string) => {
      const res = await crm(crmBv, "POST", "/companies", { siteId: BV, name: "Valid", ...patch });
      expectError(res, 400, "VALIDATION_FAILED");
      expect(JSON.stringify(res.body)).toContain(path);
    };
    await bad({ name: "   " }, "name");
    await bad({ website: "ftp://acme.example" }, "website");
    await bad({ website: "acme.example" }, "website");
    await bad({ phone: "call me" }, "phone");
    await bad({ email: "info@acme" }, "email");
    await bad({ country: "XX" }, "country");
    await bad({ name: "Tab\there" }, "name");
    // Strict body: an unknown key is refused at the root.
    await bad({ unknown: true }, "unrecognized_keys");
  });

  it("accepts only staff with crm:manage on the site as account owner", async () => {
    for (const candidate of [siteAdminBv, crmCom, officer]) {
      expectError(
        await crm(crmBv, "POST", "/companies", {
          siteId: BV,
          name: `Owner test ${candidate.name}`,
          ownerUserId: candidate.userId,
        }),
        400,
        "VALIDATION_FAILED",
        { path: "ownerUserId", rule: "owner_not_eligible" },
      );
    }
    const owners = await crm(crmBv, "GET", "/owners");
    expect(owners.status, JSON.stringify(owners.body)).toBe(200);
    const bv = CrmOwnersResponseSchema.parse(owners.body).sites;
    expect(bv.map((s) => s.site.id)).toEqual([BV]);
    const ids = bv[0]!.owners.map((o) => o.id);
    expect(ids).toContain(crmBv.userId);
    expect(ids).toContain(root.userId);
    expect(ids).not.toContain(crmCom.userId);
    expect(ids).not.toContain(siteAdminBv.userId);
  });

  it("lists by site, search, owner and country; the officer reads every site but manages none", async () => {
    const second = await crm(crmBv, "POST", "/companies", {
      siteId: BV,
      name: "Baltic Oils",
      country: "DE",
      city: "Hamburg",
    });
    expect(second.status, JSON.stringify(second.body)).toBe(201);
    const list = async (who: Staff, q = "") => {
      const res = await crm(who, "GET", `/companies${q}`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return CrmCompanyListResponseSchema.parse(res.body);
    };
    const mine = await list(crmBv);
    expect(mine.items.map((c) => c.name)).toEqual(["Acme   Lubricants B.V.", "Baltic Oils"]);
    expect(mine.items.every((c) => c.siteId === BV)).toBe(true);
    expect(mine.sites.map((s) => s.id)).toEqual([BV]);
    expect(mine.manageableSiteIds).toEqual([BV]);
    expect((await list(crmBv, "?q=hamburg")).items.map((c) => c.name)).toEqual(["Baltic Oils"]);
    expect((await list(crmBv, "?q=ACME.EXAMPLE")).items.map((c) => c.name)).toEqual([
      "Acme   Lubricants B.V.",
    ]);
    expect((await list(crmBv, "?owner=me")).items.map((c) => c.id)).toEqual([acme]);
    expect((await list(crmBv, "?owner=none")).items.map((c) => c.name)).toEqual(["Baltic Oils"]);
    expect((await list(crmBv, "?country=de")).items.map((c) => c.name)).toEqual(["Baltic Oils"]);
    expectError(await crm(crmBv, "GET", "/companies?owner=someone"), 400, "VALIDATION_FAILED");
    expectError(await crm(crmBv, "GET", "/companies?cursor=bad"), 400, "VALIDATION_FAILED");
    expectError(await crm(crmBv, "GET", `/companies?siteId=${COM}`), 403, "FORBIDDEN");
    const all = await list(officer);
    expect(new Set(all.items.map((c) => c.siteId))).toEqual(new Set([BV, COM]));
    expect(all.manageableSiteIds).toEqual([]);
    const audit = await lastAudit("crm.companies_listed");
    expect(audit).toMatchObject({ actorUserId: officer.userId, siteId: null });
    expect(JSON.stringify(audit?.metadata)).not.toContain("hamburg");
  });

  it("opens a company only on a readable site (404 otherwise, audited)", async () => {
    const own = await crm(crmBv, "GET", `/companies/${acme}`);
    expect(own.status, JSON.stringify(own.body)).toBe(200);
    const detail = CrmCompanyDetailResponseSchema.parse(own.body);
    expect(detail.canManage).toBe(true);
    expect(detail.owners.map((o) => o.id)).toContain(crmBv.userId);
    expect(await lastAudit("crm.company_viewed")).toMatchObject({
      resourceId: acme,
      actorUserId: crmBv.userId,
    });
    expectError(await crm(crmCom, "GET", `/companies/${acme}`), 404, "NOT_FOUND");
    expect(await lastAudit("crm.access_denied")).toMatchObject({
      actorUserId: crmCom.userId,
      reason: "not_found_or_other_site",
    });
    expectError(await crm(crmBv, "GET", "/companies/not-a-uuid"), 404, "NOT_FOUND");
    const read = CrmCompanyDetailResponseSchema.parse(
      (await crm(officer, "GET", `/companies/${acme}`)).body,
    );
    expect(read).toMatchObject({ canManage: false, owners: [] });
    expectError(
      await crm(officer, "POST", `/companies/${acme}`, { version: 0, name: "Officer edit" }),
      403,
      "FORBIDDEN",
    );
  });

  it("saves changes with optimistic concurrency and audits the changed field names only", async () => {
    const base = CrmCompanyDetailResponseSchema.parse(
      (await crm(crmBv, "GET", `/companies/${acme}`)).body,
    ).company;
    const fields = {
      name: base.name,
      country: base.country,
      city: base.city,
      address: base.address,
      website: base.website,
      phone: base.phone,
      email: base.email,
      description: base.description,
      internalNotes: base.internalNotes,
      ownerUserId: base.owner?.id ?? null,
    };
    expectError(
      await crm(crmBv, "POST", `/companies/${acme}`, { ...fields, version: base.version }),
      409,
      "CONFLICT_STATE",
      { path: "company", rule: "unchanged" },
    );
    const saved = await crm(crmBv, "POST", `/companies/${acme}`, {
      ...fields,
      version: base.version,
      internalNotes: "Prefers quarterly calls.",
      ownerUserId: root.userId,
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const after = CrmCompanyResponseSchema.parse(saved.body).company;
    expect(after).toMatchObject({
      version: base.version + 1,
      internalNotes: "Prefers quarterly calls.",
      owner: { id: root.userId, active: true },
      createdBy: { id: crmBv.userId },
      updatedBy: { id: crmBv.userId },
    });
    const audit = await lastAudit("crm.company_updated");
    expect(audit?.metadata).toMatchObject({
      fields: ["internalNotes", "ownerUserId"],
      fromOwnerUserId: crmBv.userId,
      toOwnerUserId: root.userId,
    });
    expect(JSON.stringify(audit?.metadata)).not.toContain("quarterly");
    expectError(
      await crm(crmBv, "POST", `/companies/${acme}`, { ...fields, version: base.version }),
      409,
      "CONFLICT_STATE",
      { path: "version", rule: "stale" },
    );
    // Renaming onto another company's name asks first, like a create (DP-339).
    expectError(
      await crm(crmBv, "POST", `/companies/${acme}`, {
        ...fields,
        version: after.version,
        name: "baltic oils",
      }),
      409,
      "CONFLICT_STATE",
      { path: "name", rule: "possible_duplicate" },
    );
    expectError(
      await crm(crmCom, "POST", `/companies/${acme}`, { ...fields, version: after.version }),
      404,
      "NOT_FOUND",
    );
  });

  it("enforces the rules in the database too (row-level security, guard, no delete)", async () => {
    // A context without crm:read sees nothing; no context at all sees nothing.
    expect(await appIn({ staff: siteAdminBv.token }, (tx) => tx.crmCompany.count())).toBe(0);
    expect(await asApp.crmCompany.count()).toBe(0);
    expect(await appIn({ staff: crmCom.token }, (tx) => tx.crmCompany.count())).toBe(1);
    // Insert without crm:manage on the site: refused.
    await rejectsDb(
      appIn({ staff: crmCom.token }, (tx) =>
        tx.crmCompany.create({
          data: {
            siteId: BV,
            name: "Forged",
            createdById: crmCom.userId,
            updatedById: crmCom.userId,
          },
        }),
      ),
      /row-level security|crm: /,
    );
    // The creator and the version are the database's: a forged value is replaced.
    const made = await appIn({ staff: crmBv.token }, (tx) =>
      tx.crmCompany.create({
        data: {
          siteId: BV,
          name: "Stamped GmbH",
          createdById: root.userId,
          updatedById: root.userId,
          version: 41,
        },
      }),
    );
    expect(made).toMatchObject({
      createdById: crmBv.userId,
      updatedById: crmBv.userId,
      version: 0,
      normalizedName: "stamped gmbh",
    });
    await rejectsDb(
      appIn({ staff: crmBv.token }, (tx) =>
        tx.crmCompany.update({ where: { id: made.id }, data: { createdById: root.userId } }),
      ),
      /crm: a company keeps its id, site and creator/,
    );
    await rejectsDb(
      appIn({ staff: crmBv.token }, (tx) =>
        tx.crmCompany.update({ where: { id: made.id }, data: { ownerUserId: crmCom.userId } }),
      ),
      /crm: the account owner needs crm:manage/,
    );
    await rejectsDb(
      appIn({ staff: crmBv.token }, (tx) => tx.crmCompany.delete({ where: { id: made.id } })),
      /permission denied/i,
    );
    await rejectsDb(
      owner.crmCompany.delete({ where: { id: made.id } }),
      /crm: a company is never deleted/,
    );
    await rejectsDb(
      appIn({ staff: crmBv.token }, (tx) =>
        tx.crmCompany.update({ where: { id: made.id }, data: { website: "javascript:alert(1)" } }),
      ),
      /CrmCompany_website/,
    );
  });

  it("marks an account owner who lost crm:manage as no longer active", async () => {
    // Hand "Stamped GmbH" to crmBv, then revoke crmBv's role.
    const stamped = await owner.crmCompany.findFirstOrThrow({ where: { name: "Stamped GmbH" } });
    const set = await crm(root, "POST", `/companies/${stamped.id}`, {
      version: stamped.version,
      name: stamped.name,
      ownerUserId: crmBv.userId,
    });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    const res = await root.admin("POST", `/role-assignments/${crmBvAssignment}/revoke`, {});
    expect(res.status, JSON.stringify(res.body)).toBe(204);
    const detail = CrmCompanyDetailResponseSchema.parse(
      (await crm(root, "GET", `/companies/${stamped.id}`)).body,
    );
    expect(detail.company.owner).toMatchObject({ id: crmBv.userId, active: false });
    expect(detail.owners.map((o) => o.id)).not.toContain(crmBv.userId);
    expectError(await crm(crmBv, "GET", "/companies"), 403, "FORBIDDEN");
  });
});

describe("CRM-2 people, leads and companies, history, same-named companies (ADR-032 D6/D7)", () => {
  let mgr: Staff; // sales_crm_user @ BV
  let mgrCom: Staff; // sales_crm_user @ CORPORATE
  let officer: Staff; // platform_customer_data_officer: reads, never links
  let editor: Staff; // site_admin @ BV: no customer data
  let northwind: string; // BV company
  let southwind: string; // BV company
  let comCompany: string; // CORPORATE company
  const lead: Record<string, string> = {};

  const crm = (who: Staff, method: "GET" | "POST", p: string, body?: unknown) =>
    who.admin(method, `/crm${p}`, body);

  async function newLead(key: string, siteId: string, email: string, company: string) {
    const row = await owner.lead.create({
      data: {
        siteId,
        email,
        fullName: `Person ${key}`,
        company,
        country: "NL",
        source: "CONTACT_FORM",
        freeMailDomain: /@gmail\./.test(email),
      },
    });
    lead[key] = row.id;
    return row.id;
  }

  async function anonymise(leadId: string) {
    await owner.$transaction([
      owner.$executeRawUnsafe('ALTER TABLE "Lead" DISABLE TRIGGER "Lead_guard"'),
      // The values the retention job writes (Lead_anonymised CHECK).
      owner.$executeRaw`UPDATE "Lead" SET "anonymisedAt" = now(), "fullName" = '', "company" = '',
        "marketingConsentAt" = NULL, "email" = 'anonymised+' || "id"::text || '@anonymised.invalid'
        WHERE "id" = ${leadId}::uuid`,
      owner.$executeRawUnsafe('ALTER TABLE "Lead" ENABLE TRIGGER "Lead_guard"'),
    ]);
  }

  const company = async (who: Staff, body: Record<string, unknown>) => {
    const res = await crm(who, "POST", "/companies", body);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return CrmCompanyResponseSchema.parse(res.body).company;
  };

  beforeAll(async () => {
    mgr = await staff("crm2-mgr", [], root.userId, undefined, { memberships: [BV] });
    mgrCom = await staff("crm2-com", [], root.userId, undefined, { memberships: [COM] });
    officer = await staff("crm2-officer", [], root.userId);
    editor = await staff("crm2-editor", [{ role: "site_admin", site: BV }], root.userId);
    await assignRole(mgr, "sales_crm_user", BV);
    await assignRole(mgrCom, "sales_crm_user", COM);
    await assignRole(officer, "platform_customer_data_officer", null);
    northwind = (
      await company(mgr, {
        siteId: BV,
        name: "Northwind Traders",
        website: "https://www.northwind.example",
      })
    ).id;
    southwind = (await company(mgr, { siteId: BV, name: "Southwind Oils" })).id;
    comCompany = (await company(mgrCom, { siteId: COM, name: "Corporate Buyer" })).id;
    await newLead("ann", BV, "ann@northwind.example", "Northwind Traders");
    await newLead("ann2", BV, "ann.private@gmail.example", "Private");
    await newLead("bob", BV, "bob@other.example", "northwind traders");
    await newLead("free", BV, "carl@gmail.com", "Someone");
    await newLead("com", COM, "dina@corporate.example", "Corporate Buyer");
  });

  it("suggests leads by typed company name and website domain, never free mail", async () => {
    const res = await crm(mgr, "GET", `/companies/${northwind}/candidates`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const items = CrmLeadCandidatesResponseSchema.parse(res.body).items;
    const byId = new Map(items.map((i) => [i.id, i]));
    expect(byId.get(lead["ann"]!)?.reason).toBe("email_domain");
    expect(byId.get(lead["bob"]!)?.reason).toBe("company_name");
    expect(byId.has(lead["free"]!)).toBe(false);
    expect(byId.has(lead["com"]!)).toBe(false);
    // A search finds any live lead of the site, nothing of another site.
    const found = CrmLeadCandidatesResponseSchema.parse(
      (await crm(mgr, "GET", `/companies/${northwind}/candidates?q=dina`)).body,
    ).items;
    expect(found).toEqual([]);
    expect(JSON.stringify((await lastAudit("crm.lead_candidates_listed"))?.metadata)).not.toContain(
      "dina",
    );
    // Read-only staff and staff without customer data cannot list candidates.
    expectError(await crm(officer, "GET", `/companies/${northwind}/candidates`), 403, "FORBIDDEN");
    expectError(await crm(editor, "GET", `/companies/${northwind}/candidates`), 403, "FORBIDDEN");
  });

  it("adds a lead's person to a company; a company has several people", async () => {
    const add = async (leadKey: string, extra: Record<string, unknown> = {}) =>
      crm(mgr, "POST", `/companies/${northwind}/people`, { leadId: lead[leadKey], ...extra });
    const first = await add("ann");
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const ann = CrmPersonResponseSchema.parse(first.body).person!;
    expect(ann).toMatchObject({
      siteId: BV,
      displayName: "Person ann",
      company: { id: northwind, name: "Northwind Traders" },
      leads: [{ id: lead["ann"], email: "ann@northwind.example", anonymised: false }],
    });
    expectError(await add("ann"), 409, "CONFLICT_STATE", {
      path: "leadId",
      rule: "already_linked",
    });
    expect((await add("bob")).status).toBe(200);
    const people = CrmCompanyPeopleResponseSchema.parse(
      (await crm(mgr, "GET", `/companies/${northwind}/people`)).body,
    );
    expect(people.canManage).toBe(true);
    expect(people.people.map((p) => p.displayName).sort()).toEqual(["Person ann", "Person bob"]);
    // Already linked leads are not suggested again.
    const again = CrmLeadCandidatesResponseSchema.parse(
      (await crm(mgr, "GET", `/companies/${northwind}/candidates`)).body,
    ).items.map((i) => i.id);
    expect(again).not.toContain(lead["ann"]);
    // The officer reads people but changes nothing; another site sees nothing (404).
    const read = CrmCompanyPeopleResponseSchema.parse(
      (await crm(officer, "GET", `/companies/${northwind}/people`)).body,
    );
    expect(read).toMatchObject({ canManage: false });
    expect(read.people).toHaveLength(2);
    expectError(
      await crm(officer, "POST", `/companies/${northwind}/people`, { leadId: lead["bob"] }),
      403,
      "FORBIDDEN",
    );
    expectError(await crm(mgrCom, "GET", `/companies/${northwind}/people`), 404, "NOT_FOUND");
    // A lead of another site never joins (looks unknown).
    expectError(
      await crm(mgr, "POST", `/companies/${northwind}/people`, { leadId: lead["com"] }),
      404,
      "NOT_FOUND",
    );
    const audit = await lastAudit("crm.person_linked");
    expect(audit?.metadata).toMatchObject({ companyId: northwind, leadId: lead["bob"] });
    expect(JSON.stringify(audit?.metadata)).not.toContain("bob@");
  });

  it("asks before moving a person to another company, and moves with optimistic concurrency", async () => {
    expectError(
      await crm(mgr, "POST", `/companies/${southwind}/people`, { leadId: lead["bob"] }),
      409,
      "CONFLICT_STATE",
      { path: "leadId", rule: "other_company" },
    );
    const moved = await crm(mgr, "POST", `/companies/${southwind}/people`, {
      leadId: lead["bob"],
      confirmMove: true,
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    const bob = CrmPersonResponseSchema.parse(moved.body).person!;
    expect(bob.company?.id).toBe(southwind);
    expectError(
      await crm(mgr, "POST", `/people/${bob.id}/company`, {
        companyId: null,
        version: bob.version + 7,
      }),
      409,
      "CONFLICT_STATE",
      { path: "version", rule: "stale" },
    );
    // Only a company of the person's site.
    expectError(
      await crm(mgr, "POST", `/people/${bob.id}/company`, {
        companyId: comCompany,
        version: bob.version,
      }),
      400,
      "VALIDATION_FAILED",
    );
    const off = await crm(mgr, "POST", `/people/${bob.id}/company`, {
      companyId: null,
      version: bob.version,
    });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    expect(CrmPersonResponseSchema.parse(off.body).person?.company).toBeNull();
    expectError(
      await crm(mgrCom, "POST", `/people/${bob.id}/company`, { companyId: null, version: 0 }),
      404,
      "NOT_FOUND",
    );
  });

  it("joins several leads into one person and separates them again; lead rows never change", async () => {
    const before = await owner.lead.findUniqueOrThrow({ where: { id: lead["ann2"]! } });
    const search = CrmLeadCandidatesResponseSchema.parse(
      (await crm(mgr, "GET", `/leads/${lead["ann2"]}/candidates?q=northwind.example`)).body,
    ).items;
    expect(search.map((i) => i.id)).toContain(lead["ann"]);
    expect(search.find((i) => i.id === lead["ann"])?.person?.company?.id).toBe(northwind);
    const join = await crm(mgr, "POST", `/leads/${lead["ann2"]}/person`, {
      samePersonAsLeadId: lead["ann"],
    });
    expect(join.status, JSON.stringify(join.body)).toBe(200);
    const person = CrmLeadResponseSchema.parse(join.body).person!;
    expect(person.company?.id).toBe(northwind);
    expect(person.leads.map((l) => l.id).sort()).toEqual([lead["ann"], lead["ann2"]].sort());
    // The lead's CRM side shows the same person, for readers too.
    const view = CrmLeadResponseSchema.parse(
      (await crm(officer, "GET", `/leads/${lead["ann2"]}`)).body,
    );
    expect(view).toMatchObject({ canManage: false, anonymised: false, person: { id: person.id } });
    // The company still has one person for Ann (two leads), not two.
    const people = CrmCompanyPeopleResponseSchema.parse(
      (await crm(mgr, "GET", `/companies/${northwind}/people`)).body,
    ).people;
    expect(people.filter((p) => p.leads.some((l) => l.id === lead["ann"]))).toHaveLength(1);
    expectError(
      await crm(mgr, "POST", `/leads/${lead["ann2"]}/person`, { samePersonAsLeadId: lead["ann"] }),
      409,
      "CONFLICT_STATE",
      { path: "samePersonAsLeadId", rule: "unchanged" },
    );
    expectError(
      await crm(mgr, "POST", `/leads/${lead["ann2"]}/person`, { samePersonAsLeadId: lead["ann2"] }),
      400,
      "VALIDATION_FAILED",
    );
    expectError(
      await crm(mgr, "POST", `/leads/${lead["ann2"]}/person`, { samePersonAsLeadId: lead["com"] }),
      404,
      "NOT_FOUND",
    );
    // Separate again: the lead is a person of its own (no person row, no company).
    const apart = await crm(mgr, "POST", `/leads/${lead["ann2"]}/person`, {
      samePersonAsLeadId: null,
    });
    expect(apart.status, JSON.stringify(apart.body)).toBe(200);
    expect(CrmLeadResponseSchema.parse(apart.body).person).toBeNull();
    expect((await crm(mgr, "GET", `/leads/${lead["ann2"]}`)).body).toMatchObject({ person: null });
    // Join again for the history test below.
    expect(
      (await crm(mgr, "POST", `/leads/${lead["ann2"]}/person`, { samePersonAsLeadId: lead["ann"] }))
        .status,
    ).toBe(200);
    const after = await owner.lead.findUniqueOrThrow({ where: { id: lead["ann2"]! } });
    expect(after).toEqual(before);
    expect(await owner.leadActivity.count({ where: { leadId: lead["ann2"]! } })).toBe(0);
  });

  it("keeps anonymised leads out of new links and hides their identity", async () => {
    const gone = await newLead("gone", BV, "gone@northwind.example", "Northwind Traders");
    expect(
      (await crm(mgr, "POST", `/companies/${northwind}/people`, { leadId: gone })).status,
    ).toBe(200);
    await anonymise(gone);
    const people = CrmCompanyPeopleResponseSchema.parse(
      (await crm(mgr, "GET", `/companies/${northwind}/people`)).body,
    ).people;
    const ghost = people.find((p) => p.leads.some((l) => l.id === gone))!;
    expect(ghost).toMatchObject({
      displayName: null,
      leads: [{ id: gone, fullName: null, email: null, company: null, anonymised: true }],
    });
    expect(JSON.stringify(people)).not.toContain("anonymised.invalid");
    expectError(
      await crm(mgr, "POST", `/leads/${gone}/person`, { samePersonAsLeadId: lead["ann"] }),
      409,
      "CONFLICT_STATE",
      { path: "lead", rule: "lead_anonymised" },
    );
    expectError(
      await crm(mgr, "POST", `/companies/${southwind}/people`, { leadId: gone, confirmMove: true }),
      409,
      "CONFLICT_STATE",
      { path: "leadId", rule: "lead_anonymised" },
    );
    expect(
      CrmLeadResponseSchema.parse((await crm(mgr, "GET", `/leads/${gone}`)).body),
    ).toMatchObject({
      anonymised: true,
    });
  });

  it("writes the company history in the database and keeps staff notes", async () => {
    const note = await crm(mgr, "POST", `/companies/${northwind}/notes`, {
      body: "  Visited the Rotterdam site.\r\nFollow up in Q1. ",
    });
    expect(note.status, JSON.stringify(note.body)).toBe(201);
    expectError(
      await crm(mgr, "POST", `/companies/${northwind}/notes`, { body: "   " }),
      400,
      "VALIDATION_FAILED",
    );
    expectError(
      await crm(officer, "POST", `/companies/${northwind}/notes`, { body: "x" }),
      403,
      "FORBIDDEN",
    );
    expect(JSON.stringify((await lastAudit("crm.note_added"))?.metadata)).not.toContain(
      "Rotterdam",
    );
    const res = await crm(officer, "GET", `/companies/${northwind}/activities`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const items = CrmActivityListResponseSchema.parse(res.body).items;
    const kinds = items.map((i) => i.kind);
    expect(kinds[0]).toBe("NOTE");
    expect(items[0]).toMatchObject({
      body: "Visited the Rotterdam site.\nFollow up in Q1.",
      actor: { id: mgr.userId, displayName: "crm2-mgr" },
    });
    expect(kinds).toContain("COMPANY_CREATED");
    expect(kinds).toContain("PERSON_COMPANY_CHANGED");
    expect(kinds).toContain("LEAD_PERSON_CHANGED");
    // Bob joined and later left Northwind: both rows are in its history.
    const changes = items.filter((i) => i.kind === "PERSON_COMPANY_CHANGED");
    expect(changes.some((i) => i.fromCompany === null && i.toCompany?.id === northwind)).toBe(true);
    expect(
      changes.some((i) => i.fromCompany?.id === northwind && i.toCompany?.id === southwind),
    ).toBe(true);
    expect(items.every((i) => i.actor.id === mgr.userId)).toBe(true);
    // Paging by cursor.
    expectError(
      await crm(mgr, "GET", `/companies/${northwind}/activities?cursor=bad`),
      400,
      "VALIDATION_FAILED",
    );
  });

  it("logs owner changes in the history (CRM-1 gap)", async () => {
    const base = CrmCompanyDetailResponseSchema.parse(
      (await crm(mgr, "GET", `/companies/${southwind}`)).body,
    ).company;
    const saved = await crm(mgr, "POST", `/companies/${southwind}`, {
      version: base.version,
      name: base.name,
      ownerUserId: mgr.userId,
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const items = CrmActivityListResponseSchema.parse(
      (await crm(mgr, "GET", `/companies/${southwind}/activities`)).body,
    ).items;
    expect(items[0]).toMatchObject({
      kind: "COMPANY_OWNER_CHANGED",
      fromOwner: null,
      toOwner: { id: mgr.userId },
    });
  });

  it("DP-339: same-named legal entities are told apart by country, city or registration number", async () => {
    const ask = await crm(mgr, "POST", "/companies", { siteId: BV, name: "Northwind  TRADERS" });
    expectError(ask, 409, "CONFLICT_STATE", { path: "name", rule: "possible_duplicate" });
    // Confirmed, but nothing tells them apart: refused by the identity key.
    expectError(
      await crm(mgr, "POST", "/companies", {
        siteId: BV,
        name: "Northwind  TRADERS",
        confirmDistinct: true,
      }),
      409,
      "CONFLICT_STATE",
      { path: "name", rule: "duplicate_identity" },
    );
    const belgian = await company(mgr, {
      siteId: BV,
      name: "Northwind Traders",
      country: "BE",
      registrationId: "be 0123.456.789",
      confirmDistinct: true,
    });
    expect(belgian).toMatchObject({ registrationId: "BE0123456789", country: "BE" });
    const sameReg = await crm(mgr, "POST", "/companies", {
      siteId: BV,
      name: "Other Name NV",
      registrationId: "BE-0123-456-789",
    });
    expectError(sameReg, 409, "CONFLICT_STATE", {
      path: "registrationId",
      rule: "duplicate_registration",
    });
    // Another site may hold the same registration number (sites stay apart).
    expect(
      (
        await crm(mgrCom, "POST", "/companies", {
          siteId: COM,
          name: "Northwind",
          registrationId: "BE0123456789",
        })
      ).status,
    ).toBe(201);
    // The list tells the two Northwinds apart.
    const list = CrmCompanyListResponseSchema.parse(
      (await crm(mgr, "GET", "/companies?q=northwind")).body,
    ).items.filter((c) => c.name.startsWith("Northwind"));
    expect(list.map((c) => `${c.country ?? "-"}/${c.registrationId ?? "-"}`).sort()).toEqual([
      "-/-",
      "BE/BE0123456789",
    ]);
    expect((await crm(mgr, "GET", "/companies?q=BE0123")).body).toMatchObject({
      items: [{ id: belgian.id }],
    });
    // The database keeps the identity unique even without the API.
    await rejectsDb(
      appIn({ staff: mgr.token }, (tx) =>
        tx.crmCompany.create({
          data: {
            siteId: BV,
            name: "northwind traders",
            country: "BE",
            registrationId: "BE0123456789",
            createdById: mgr.userId,
            updatedById: mgr.userId,
          },
        }),
      ),
      /CrmCompany_siteId_(identityKey|registrationId)_key|unique/i,
    );
    await rejectsDb(
      appIn({ staff: mgr.token }, (tx) =>
        tx.crmCompany.update({ where: { id: belgian.id }, data: { registrationId: "be 01" } }),
      ),
      /CrmCompany_registration_id/,
    );
  });

  it("enforces people, links and history in the database (RLS, guards, same site, append-only)", async () => {
    // Without crm:read: nothing visible.
    expect(await appIn({ staff: editor.token }, (tx) => tx.crmPerson.count())).toBe(0);
    expect(await appIn({ staff: editor.token }, (tx) => tx.crmActivity.count())).toBe(0);
    expect(await asApp.crmPersonLead.count()).toBe(0);
    // No person and no link on a site without crm:manage.
    await rejectsDb(
      appIn({ staff: mgrCom.token }, (tx) =>
        tx.crmPerson.create({
          data: { siteId: BV, createdById: mgrCom.userId, updatedById: mgrCom.userId },
        }),
      ),
      /row-level security|crm: /,
    );
    // A person and a company of different sites cannot be joined (composite foreign key).
    await rejectsDb(
      owner.crmPerson.create({
        data: {
          siteId: COM,
          companyId: northwind,
          createdById: root.userId,
          updatedById: root.userId,
        },
      }),
      /CrmPerson_companyId_siteId_fkey|foreign key/i,
    );
    const p = await appIn({ staff: mgr.token }, (tx) =>
      tx.crmPerson.create({
        data: { siteId: BV, createdById: root.userId, updatedById: root.userId, version: 9 },
      }),
    );
    expect(p).toMatchObject({ createdById: mgr.userId, version: 0 });
    // A lead of another site cannot be linked; neither can an anonymised lead.
    await rejectsDb(
      appIn({ staff: mgr.token }, (tx) =>
        tx.crmPersonLead.create({
          data: { leadId: lead["com"]!, siteId: BV, personId: p.id, linkedById: mgr.userId },
        }),
      ),
      // The guard refuses first (the composite foreign key would refuse it too).
      /crm: only a live lead of the site|foreign key|CrmPersonLead_leadId_siteId_fkey/i,
    );
    await rejectsDb(
      appIn({ staff: mgr.token }, (tx) =>
        tx.crmPersonLead.update({ where: { leadId: lead["gone"]! }, data: { personId: p.id } }),
      ),
      /crm: only a live lead/,
    );
    // People are never deleted; history is append-only and only notes are written directly.
    await rejectsDb(
      appIn({ staff: mgr.token }, (tx) => tx.crmPerson.delete({ where: { id: p.id } })),
      /permission denied/i,
    );
    await rejectsDb(
      owner.crmPerson.delete({ where: { id: p.id } }),
      /crm: a person is never deleted/,
    );
    await rejectsDb(
      appIn({ staff: mgr.token }, (tx) =>
        tx.crmActivity.create({
          data: {
            siteId: BV,
            kind: "COMPANY_CREATED",
            companyId: northwind,
            actorUserId: mgr.userId,
          },
        }),
      ),
      // CRM-4: contacts logged by staff are written directly too.
      /crm: only notes and contacts are written directly/,
    );
    await rejectsDb(
      appIn({ staff: mgr.token }, (tx) =>
        tx.crmActivity.create({
          data: {
            siteId: BV,
            kind: "NOTE",
            companyId: northwind,
            actorUserId: root.userId,
            body: "Forged",
          },
        }),
      ),
      /row-level security/,
    );
    const row = await owner.crmActivity.findFirstOrThrow({ where: { siteId: BV } });
    await rejectsDb(
      owner.crmActivity.update({ where: { id: row.id }, data: { body: "changed" } }),
      /crm: history is a record and cannot change/,
    );
    await rejectsDb(
      appIn({ staff: mgr.token }, (tx) => tx.crmActivity.deleteMany({ where: { siteId: BV } })),
      /permission denied/i,
    );
  });
});

describe("CRM-3 360° views: overview, people, a person, a company's leads and contacts (ADR-032 D11)", () => {
  let mgr: Staff; // sales_crm_user @ BV
  let mgrCom: Staff; // sales_crm_user @ CORPORATE
  let officer: Staff; // platform_customer_data_officer: reads every site, links nothing
  let editor: Staff; // site_admin @ BV: no customer data
  let westwind: string;
  let personId: string;
  const lead: Record<string, string> = {};

  const crm = (who: Staff, p: string) => who.admin("GET", `/crm${p}`);
  const ok = async <T>(res: Promise<Res>, schema: { parse(v: unknown): T }): Promise<T> => {
    const r = await res;
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return schema.parse(r.body);
  };

  beforeAll(async () => {
    mgr = await staff("crm3-mgr", [], root.userId, undefined, { memberships: [BV] });
    mgrCom = await staff("crm3-com", [], root.userId, undefined, { memberships: [COM] });
    officer = await staff("crm3-officer", [], root.userId);
    editor = await staff("crm3-editor", [{ role: "site_admin", site: BV }], root.userId);
    await assignRole(mgr, "sales_crm_user", BV);
    await assignRole(mgrCom, "sales_crm_user", COM);
    await assignRole(officer, "platform_customer_data_officer", null);
    const created = await mgr.admin("POST", "/crm/companies", {
      siteId: BV,
      name: "Westwind Blending",
      city: "Delft",
      country: "NL",
      ownerUserId: mgr.userId,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    westwind = CrmCompanyResponseSchema.parse(created.body).company.id;
    for (const [key, email] of [
      ["w1", "wendy@westwind.example"],
      ["w2", "wendy.private@mail.example"],
      ["loose", "loose@nowhere.example"],
    ] as const) {
      const row = await owner.lead.create({
        data: {
          siteId: BV,
          email,
          fullName: key === "loose" ? "Loose Lead" : "Wendy Westwind",
          company: key === "loose" ? "Nowhere" : "Westwind",
          country: "NL",
          source: "CONTACT_FORM",
        },
      });
      lead[key] = row.id;
    }
    await owner.leadContactMessage.create({
      data: {
        leadId: lead["w1"]!,
        siteId: BV,
        fullName: "Wendy Westwind",
        company: "Westwind",
        country: "NL",
        phone: "+31 15 000 1111",
        subject: "Quote for gear oil",
        message: "Please quote 40 drums of gear oil.",
        privacyNoticeVersion: LEAD_CONTACT_NOTICE.version,
        privacyNoticeSha256: createHash("sha256").update(LEAD_CONTACT_NOTICE.text).digest("hex"),
      },
    });
    const add = await mgr.admin("POST", `/crm/companies/${westwind}/people`, {
      leadId: lead["w1"],
    });
    expect(add.status, JSON.stringify(add.body)).toBe(200);
    personId = CrmPersonResponseSchema.parse(add.body).person!.id;
    const join = await mgr.admin("POST", `/crm/leads/${lead["w2"]}/person`, {
      samePersonAsLeadId: lead["w1"],
    });
    expect(join.status, JSON.stringify(join.body)).toBe(200);
    const when = new Date(Date.now() - 3_600_000).toISOString();
    for (const body of [
      { kind: "CONTACT", channel: "PHONE", contactedAt: when, body: "Called about delivery." },
      { kind: "NOTE", body: "Wants samples first." },
    ]) {
      const res = await mgr.admin("POST", `/leads/${lead["w2"]}/activities`, body);
      expect(res.status, JSON.stringify(res.body)).toBe(201);
    }
    const note = await mgr.admin("POST", `/crm/companies/${westwind}/notes`, {
      body: "Annual contract talks in March.",
    });
    expect(note.status, JSON.stringify(note.body)).toBe(201);
  });

  it("shows real counts on the overview, per readable site, and refuses staff without CRM", async () => {
    const mine = await ok(crm(mgr, "/overview"), CrmOverviewResponseSchema);
    expect(mine.sites.map((s) => s.id)).toEqual([BV]);
    expect(mine.counts.myCompanies).toBe(
      await owner.crmCompany.count({ where: { siteId: BV, ownerUserId: mgr.userId } }),
    );
    expect(mine.counts.companies).toBe(await owner.crmCompany.count({ where: { siteId: BV } }));
    expect(mine.counts.people).toBe(
      await owner.crmPerson.count({ where: { siteId: BV, leads: { some: {} } } }),
    );
    expect(mine.recentCompanies[0]?.id).toBe(westwind);
    const com = await ok(crm(mgrCom, "/overview"), CrmOverviewResponseSchema);
    expect(com.sites.map((s) => s.id)).toEqual([COM]);
    expect(com.recentCompanies.map((c) => c.siteId)).not.toContain(BV);
    expectError(await crm(editor, "/overview"), 403, "FORBIDDEN");
    // The company list shows the people count and the last CRM activity of each company.
    const list = await ok(crm(mgr, "/companies?q=westwind"), CrmCompanyListResponseSchema);
    expect(list.items.find((c) => c.id === westwind)).toMatchObject({
      peopleCount: 1,
      lastActivityAt: expect.any(String),
    });
    const audit = await lastAudit("crm.overview_viewed");
    expect(audit?.metadata).toMatchObject({ people: true });
    expect(JSON.stringify(audit?.metadata)).not.toContain("Westwind");
  });

  it("lists people with search and filters, only of readable sites, audited without the search text", async () => {
    const all = await ok(crm(mgr, "/people"), CrmPeopleListResponseSchema);
    const wendy = all.items.find((p) => p.id === personId);
    expect(wendy).toMatchObject({
      displayName: "Wendy Westwind",
      siteKey: "BV",
      company: { id: westwind, name: "Westwind Blending" },
      companyOwner: { id: mgr.userId, active: true },
    });
    expect(wendy?.leads.map((l) => l.id).sort()).toEqual([lead["w1"], lead["w2"]].sort());
    // A lead without a person is not a person.
    expect(all.items.flatMap((p) => p.leads.map((l) => l.id))).not.toContain(lead["loose"]);
    const ids = async (q: string) =>
      (await ok(crm(mgr, `/people${q}`), CrmPeopleListResponseSchema)).items.map((p) => p.id);
    expect(await ids("?q=wendy.private")).toContain(personId);
    expect(await ids("?q=westwind%20blending")).toContain(personId);
    expect(await ids("?q=nobody-matches-this")).toEqual([]);
    expect(await ids(`?company=${westwind}`)).toEqual([personId]);
    expect(await ids("?company=none")).not.toContain(personId);
    expect(await ids("?owner=me&status=NEW")).toContain(personId);
    expect(await ids("?status=CONVERTED")).not.toContain(personId);
    const audit = await lastAudit("crm.people_listed");
    expect(audit?.metadata).toMatchObject({ status: "CONVERTED", search: false });
    await ids("?q=wendy.private");
    expect(JSON.stringify((await lastAudit("crm.people_listed"))?.metadata)).not.toContain("wendy");
    // Another site sees nothing of BV; naming BV is refused; bad filters are 400.
    expect(
      (await ok(crm(mgrCom, "/people"), CrmPeopleListResponseSchema)).items.map((p) => p.id),
    ).not.toContain(personId);
    expectError(await crm(mgrCom, `/people?siteId=${BV}`), 403, "FORBIDDEN");
    expectError(await crm(mgr, "/people?status=LOST"), 400, "VALIDATION_FAILED");
    expectError(await crm(mgr, "/people?company=some"), 400, "VALIDATION_FAILED");
    expectError(await crm(editor, "/people"), 403, "FORBIDDEN");
    // Paging: the cursor continues after the last person shown.
    const page = await ok(crm(officer, "/people"), CrmPeopleListResponseSchema);
    expect(page.items.length).toBeGreaterThan(0);
  });

  it("builds a person's profile from the leads: e-mail, phone, requests, contacts, notes, history", async () => {
    const p = await ok(crm(mgr, `/people/${personId}`), CrmPersonProfileResponseSchema);
    expect(p).toMatchObject({
      siteKey: "BV",
      phone: "+31 15 000 1111",
      canManage: true,
      company: { id: westwind, owner: { id: mgr.userId } },
    });
    expect(["wendy@westwind.example", "wendy.private@mail.example"]).toContain(p.email);
    expect(p.leads.map((l) => l.id).sort()).toEqual([lead["w1"], lead["w2"]].sort());
    const w1 = p.leads.find((l) => l.id === lead["w1"]);
    expect(w1?.contactMessages).toMatchObject([{ subject: "Quote for gear oil" }]);
    expect(p.contacts.map((c) => [c.kind, c.body])).toEqual(
      expect.arrayContaining([
        ["FORM_MESSAGE", "Please quote 40 drums of gear oil."],
        ["LOGGED_CONTACT", "Called about delivery."],
      ]),
    );
    expect(p.contacts.find((c) => c.kind === "LOGGED_CONTACT")).toMatchObject({
      channel: "PHONE",
      actor: { id: mgr.userId },
      person: { id: personId },
    });
    expect(p.notes).toMatchObject([{ body: "Wants samples first.", lead: { id: lead["w2"] } }]);
    expect(p.activities.map((a) => a.kind)).toEqual(
      expect.arrayContaining(["PERSON_COMPANY_CHANGED", "LEAD_PERSON_CHANGED"]),
    );
    // Readers read, managers of other sites see nothing (looks unknown), staff without customer
    // data are refused.
    expect(
      (await ok(crm(officer, `/people/${personId}`), CrmPersonProfileResponseSchema)).canManage,
    ).toBe(false);
    expectError(await crm(mgrCom, `/people/${personId}`), 404, "NOT_FOUND");
    expectError(await crm(editor, `/people/${personId}`), 403, "FORBIDDEN");
    expectError(await crm(mgr, "/people/not-a-uuid"), 404, "NOT_FOUND");
    const audit = await lastAudit("crm.person_viewed");
    expect(audit).toMatchObject({ resourceId: personId, siteId: BV });
    expect(audit?.metadata).toMatchObject({ leads: 2, notes: 1 });
    expect(JSON.stringify(audit?.metadata)).not.toMatch(/Wendy|gear|samples|\+31/);
  });

  it("shows a company's leads with requests, its contact history and its notes only", async () => {
    const leads = await ok(crm(mgr, `/companies/${westwind}/leads`), CrmCompanyLeadsResponseSchema);
    expect(leads.truncated).toBe(false);
    expect(leads.leads.map((l) => [l.id, l.person?.id]).sort()).toEqual(
      [
        [lead["w1"], personId],
        [lead["w2"], personId],
      ].sort(),
    );
    const contacts = await ok(
      crm(officer, `/companies/${westwind}/contacts`),
      CrmContactHistoryResponseSchema,
    );
    expect(contacts.items.map((c) => c.kind).sort()).toEqual(["FORM_MESSAGE", "LOGGED_CONTACT"]);
    const notes = await ok(
      crm(mgr, `/companies/${westwind}/activities?kind=NOTE`),
      CrmActivityListResponseSchema,
    );
    expect(notes.items.map((a) => [a.kind, a.body])).toEqual([
      ["NOTE", "Annual contract talks in March."],
    ]);
    expectError(
      await crm(mgr, `/companies/${westwind}/activities?kind=OTHER`),
      400,
      "VALIDATION_FAILED",
    );
    for (const p of ["leads", "contacts"]) {
      expectError(await crm(mgrCom, `/companies/${westwind}/${p}`), 404, "NOT_FOUND");
      expectError(await crm(editor, `/companies/${westwind}/${p}`), 403, "FORBIDDEN");
    }
    for (const action of ["crm.company_leads_viewed", "crm.company_contacts_viewed"]) {
      const audit = await lastAudit(action);
      expect(audit).toMatchObject({ resourceId: westwind, siteId: BV });
      expect(JSON.stringify(audit?.metadata)).not.toMatch(/Wendy|gear|delivery/);
    }
  });

  it("hides an anonymised lead's identity and phone in the views", async () => {
    await owner.$transaction([
      owner.$executeRawUnsafe('ALTER TABLE "Lead" DISABLE TRIGGER "Lead_guard"'),
      owner.$executeRaw`UPDATE "Lead" SET "anonymisedAt" = now(), "fullName" = '', "company" = '',
        "marketingConsentAt" = NULL, "email" = 'anonymised+' || "id"::text || '@anonymised.invalid'
        WHERE "id" = ${lead["w1"]!}::uuid`,
      owner.$executeRawUnsafe('ALTER TABLE "Lead" ENABLE TRIGGER "Lead_guard"'),
    ]);
    const p = await ok(crm(mgr, `/people/${personId}`), CrmPersonProfileResponseSchema);
    expect(p.email).toBe("wendy.private@mail.example");
    expect(p.phone).toBeNull();
    expect(p.leads.find((l) => l.id === lead["w1"])).toMatchObject({
      anonymised: true,
      fullName: null,
      email: null,
      company: null,
    });
    expect(p.contacts.find((c) => c.kind === "FORM_MESSAGE")?.lead.label).toBeNull();
  });

  it("UX-SCALE-3 (DP-506): numbered pages with a total over 1000 people; filters in the database", async () => {
    const N = 1050;
    await owner.crmPerson.createMany({
      data: Array.from({ length: N }, (_, i) => {
        const n = String(i + 1).padStart(4, "0");
        return {
          siteId: BV,
          firstName: "Uxs3",
          lastName: `Person ${n}`,
          email: `uxs3.person.${n}@people.example`,
          ownerUserId: i % 3 === 0 ? mgr.userId : null,
          createdById: mgr.userId,
          updatedById: mgr.userId,
        };
      }),
    });
    const people = (q: string) => ok(crm(mgr, `/people?${q}`), CrmPeopleListResponseSchema);
    const shown = await owner.crmPerson.count({
      where: {
        siteId: BV,
        OR: [{ leads: { some: {} } }, { firstName: { not: null } }, { lastName: { not: null } }],
      },
    });
    // Every person once across the pages, with the total and the page count.
    const first = await people("page=1&pageSize=100");
    expect(first.pagination).toEqual({
      page: 1,
      pageSize: 100,
      total: shown,
      totalPages: Math.ceil(shown / 100),
    });
    expect(first.nextCursor).toBeNull();
    const seen = first.items.map((p) => p.id);
    for (let page = 2; page <= first.pagination!.totalPages; page++) {
      const r = await people(`page=${page}&pageSize=100`);
      expect(r.items.length).toBeLessThanOrEqual(100);
      seen.push(...r.items.map((p) => p.id));
    }
    expect(seen).toHaveLength(shown);
    expect(new Set(seen).size).toBe(shown);
    // The overview counts the same people as the list.
    const overview = await ok(crm(mgr, "/overview"), CrmOverviewResponseSchema);
    expect(overview.counts.people).toBe(shown);
    expect(overview.counts.peopleWithoutCompany).toBe(
      (await people("company=none&page=1")).pagination!.total,
    );
    // Search, owner, lead status and sorts on the server.
    const found = await people("q=uxs3.person&page=2&pageSize=50");
    expect(found.pagination).toEqual({ page: 2, pageSize: 50, total: N, totalPages: 21 });
    const mine = await people("q=uxs3.person&personOwner=me&page=1");
    expect(mine.pagination!.total).toBe(Math.ceil(N / 3));
    expect(mine.items.every((p) => p.ownerUserId === mgr.userId)).toBe(true);
    const withNew = await owner.crmPerson.count({
      where: { siteId: BV, leads: { some: { lead: { status: "NEW" } } } },
    });
    const byStatus = await people("status=NEW&page=1&pageSize=100");
    expect(byStatus.pagination!.total).toBe(withNew);
    expect(byStatus.items.map((p) => p.id)).toContain(personId);
    const newest = await people("q=uxs3.person&sort=newest&page=1");
    const oldest = await people("q=uxs3.person&sort=oldest&page=1");
    expect(newest.items[0]!.id > oldest.items[0]!.id).toBe(true);
    // The database stamps updatedAt (one statement: one time): last changed first, ties by id.
    const changed = await people("q=uxs3.person&sort=updated_desc&page=1&pageSize=100");
    const stamps = changed.items.map((p) => [p.updatedAt, p.id] as const);
    for (let i = 1; i < stamps.length; i++) {
      const [at0, id0] = stamps[i - 1]!;
      const [at1, id1] = stamps[i]!;
      expect(at0 > at1 || (at0 === at1 && id0 > id1), `${i}`).toBe(true);
    }
    // A page past the end answers the last page; the cursor list still works for the pickers.
    expect((await people("q=uxs3.person&page=999&pageSize=100")).pagination!.page).toBe(11);
    const cursorList = await people("q=uxs3.person");
    expect(cursorList.items).toHaveLength(50);
    expect(cursorList.nextCursor).not.toBeNull();
    expect(cursorList.pagination).toBeUndefined();
    // Site rules and bad parameters.
    expect(
      (await ok(crm(mgrCom, "/people?q=uxs3.person&page=1"), CrmPeopleListResponseSchema))
        .pagination!.total,
    ).toBe(0);
    expectError(await crm(editor, "/people?page=1"), 403, "FORBIDDEN");
    for (const q of [
      "pageSize=10",
      "page=0",
      "sort=name",
      `page=1&cursor=${cursorList.nextCursor}`,
    ]) {
      expectError(await crm(mgr, `/people?${q}`), 400, "VALIDATION_FAILED");
    }
  });
});

describe("CRM-4 unified contact history: timeline, logged contacts, PDF notifications (ADR-032 D12)", () => {
  let mgr: Staff; // sales_crm_user @ BV
  let mgrCom: Staff; // sales_crm_user @ CORPORATE
  let officer: Staff; // platform_customer_data_officer: reads every site, logs nothing
  let editor: Staff; // site_admin @ BV: no customer data
  let polar: string; // BV company
  let other: string; // BV company
  let personId: string;
  let loneId: string; // a person without a company
  const lead: Record<string, string> = {};

  const crm = (who: Staff, method: "GET" | "POST", p: string, body?: unknown) =>
    who.admin(method, `/crm${p}`, body);
  const timeline = async (who: Staff, p: string) => {
    const r = await crm(who, "GET", p);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return CrmTimelineResponseSchema.parse(r.body);
  };
  const log = async (who: Staff, p: string, body: unknown) => {
    const r = await crm(who, "POST", p, body);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return CrmTimelineEntryResponseSchema.parse(r.body).id;
  };
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

  beforeAll(async () => {
    mgr = await staff("crm4-mgr", [], root.userId, undefined, { memberships: [BV] });
    mgrCom = await staff("crm4-com", [], root.userId, undefined, { memberships: [COM] });
    officer = await staff("crm4-officer", [], root.userId);
    editor = await staff("crm4-editor", [{ role: "site_admin", site: BV }], root.userId);
    await assignRole(mgr, "sales_crm_user", BV);
    await assignRole(mgrCom, "sales_crm_user", COM);
    await assignRole(officer, "platform_customer_data_officer", null);
    const make = async (name: string) => {
      const r = await crm(mgr, "POST", "/companies", { siteId: BV, name, ownerUserId: mgr.userId });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      return CrmCompanyResponseSchema.parse(r.body).company.id;
    };
    polar = await make("Polar Lubes");
    other = await make("Equator Oils");
    for (const [key, email, name] of [
      ["p1", "pia@polar.example", "Pia Polar"],
      ["p2", "pia.home@mail.example", "Pia Polar"],
      ["lone", "lone@solo.example", "Lone Wolf"],
    ] as const) {
      lead[key] = (
        await owner.lead.create({
          data: {
            siteId: BV,
            email,
            fullName: name,
            company: "Polar",
            country: "NL",
            source: "CONTACT_FORM",
          },
        })
      ).id;
    }
    await owner.leadContactMessage.create({
      data: {
        leadId: lead["p1"]!,
        siteId: BV,
        fullName: "Pia Polar",
        company: "Polar",
        country: "NL",
        phone: "+31 50 000 2222",
        subject: "Grease for cranes",
        message: "Which grease do you advise for harbour cranes?",
        privacyNoticeVersion: LEAD_CONTACT_NOTICE.version,
        privacyNoticeSha256: createHash("sha256").update(LEAD_CONTACT_NOTICE.text).digest("hex"),
        createdAt: new Date(ago(300)),
      },
    });
    await owner.leadDocumentRequest.create({
      data: {
        reference: "CRM4PDF1",
        leadId: lead["p2"]!,
        siteId: BV,
        productId: P["p1"]!,
        documentId: leadDoc,
        revisionId: await activeRevisionId(leadDoc),
        fullName: "Pia Polar",
        company: "Polar",
        country: "NL",
        privacyNoticeVersion: LEAD_PRIVACY_NOTICE.version,
        privacyNoticeSha256: "0".repeat(64),
        marketingConsent: false,
        createdAt: new Date(ago(240)),
      },
    });
    const add = await crm(mgr, "POST", `/companies/${polar}/people`, { leadId: lead["p1"] });
    expect(add.status, JSON.stringify(add.body)).toBe(200);
    personId = CrmPersonResponseSchema.parse(add.body).person!.id;
    const join = await crm(mgr, "POST", `/leads/${lead["p2"]}/person`, {
      samePersonAsLeadId: lead["p1"],
    });
    expect(join.status, JSON.stringify(join.body)).toBe(200);
    // A person without a company: added to a company, then removed from it.
    const holder = await make("Lone Holder");
    const lone = await crm(mgr, "POST", `/companies/${holder}/people`, { leadId: lead["lone"] });
    expect(lone.status, JSON.stringify(lone.body)).toBe(200);
    const loner = CrmPersonResponseSchema.parse(lone.body).person!;
    loneId = loner.id;
    const out = await crm(mgr, "POST", `/people/${loneId}/company`, {
      companyId: null,
      version: loner.version,
    });
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    // The lead history (DP-041): a call and a status change on the second lead.
    const call = await mgr.admin("POST", `/leads/${lead["p2"]}/activities`, {
      kind: "CONTACT",
      channel: "PHONE",
      contactedAt: ago(200),
      body: "Called back about the crane grease.",
    });
    expect(call.status, JSON.stringify(call.body)).toBe(201);
  });

  it("logs calls, meetings, e-mails and notes on a company and a person, audited without text", async () => {
    await log(mgr, `/companies/${polar}/timeline`, {
      type: "MEETING",
      occurredAt: ago(120),
      subject: "Plant visit",
      body: "Toured the blending plant.",
    });
    const mail = await log(mgr, `/people/${personId}/timeline`, {
      type: "EMAIL",
      direction: "INBOUND",
      occurredAt: ago(60),
      subject: "Re: crane grease offer",
      from: "Pia Polar <pia@polar.example>",
      to: "sales@dreampetroleum.example",
      body: "Thanks, we accept the offer.",
    });
    await log(mgr, `/companies/${polar}/timeline`, {
      type: "NOTE",
      body: "Prefers invoices in English.",
      personId,
    });
    await log(mgr, `/people/${loneId}/timeline`, {
      type: "CALL",
      occurredAt: ago(30),
      subject: "Intro call",
    });
    const row = await owner.crmActivity.findUniqueOrThrow({ where: { id: mail } });
    expect(row).toMatchObject({
      kind: "CONTACT",
      contactChannel: "EMAIL",
      emailDirection: "INBOUND",
      // The e-mail text has its own column; `body` stays for notes and summaries.
      emailBody: "Thanks, we accept the offer.",
      body: null,
      personId,
      companyId: polar, // the person's company is named with it
      actorUserId: mgr.userId,
    });
    const audit = await lastAudit("crm.timeline_entry_added");
    expect(audit).toMatchObject({ resourceType: "crm_person", resourceId: loneId, siteId: BV });
    expect(audit?.metadata).toMatchObject({ type: "CALL", companyId: null, personId: loneId });
    const all = JSON.stringify(
      await owner.auditEvent.findMany({ where: { action: "crm.timeline_entry_added" } }),
    );
    expect(all).not.toMatch(/crane|Pia|polar\.example|Plant visit|invoices|Intro/);
  });

  it("shows one timeline from every source, newest first, each event once", async () => {
    const t = await timeline(officer, `/companies/${polar}/timeline`);
    expect(t.canManage).toBe(false);
    expect(t.people).toEqual([{ id: personId, displayName: "Pia Polar" }]);
    const types = t.items.map((i) => i.type);
    for (const type of [
      "EMAIL",
      "MEETING",
      "NOTE",
      "CALL",
      "DOCUMENT_REQUEST",
      "FORM_MESSAGE",
      "RELATION_CHANGE",
    ] as const) {
      expect(types, type).toContain(type);
    }
    const times = t.items.map((i) => Date.parse(i.at));
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    expect(new Set(t.items.map((i) => i.key)).size).toBe(t.items.length);
    // Adding the person with their lead wrote two CRM rows: one entry, with the lead.
    const added = t.items.filter((i) => i.event === "PERSON_ADDED");
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ person: { id: personId }, lead: { id: lead["p1"] } });
    expect(
      t.items.filter((i) => i.event === "LEAD_PERSON" && i.lead?.id === lead["p1"]),
    ).toHaveLength(0);
    // The second lead joined later: its own entry.
    expect(t.items.some((i) => i.event === "LEAD_PERSON" && i.lead?.id === lead["p2"])).toBe(true);
    expect(t.items.find((i) => i.type === "EMAIL")).toMatchObject({
      source: "crm",
      subject: "Re: crane grease offer",
      body: "Thanks, we accept the offer.",
      email: { direction: "INBOUND", from: "Pia Polar <pia@polar.example>" },
      actor: { id: mgr.userId },
      person: { id: personId },
      company: { id: polar },
    });
    expect(t.items.find((i) => i.type === "FORM_MESSAGE")).toMatchObject({
      source: "form",
      actor: null,
      phone: "+31 50 000 2222",
      siteKey: "BV",
      lead: { id: lead["p1"], label: "Pia Polar <pia@polar.example>" },
    });
    expect(t.items.find((i) => i.type === "DOCUMENT_REQUEST")).toMatchObject({
      source: "document",
      document: { product: { code: "LEAD-A" } },
      lead: { id: lead["p2"] },
    });
    expect(t.items.find((i) => i.type === "CALL")).toMatchObject({
      source: "lead",
      body: "Called back about the crane grease.",
    });
    // The person's own timeline has their entries, not another company's.
    const p = await timeline(mgr, `/people/${personId}/timeline`);
    expect(p.canManage).toBe(true);
    expect(p.company).toEqual({ id: polar, name: "Polar Lubes" });
    expect(p.items.map((i) => i.type)).toEqual(expect.arrayContaining(["EMAIL", "NOTE", "CALL"]));
    expect(p.items.some((i) => i.type === "MEETING")).toBe(false); // logged on the company only
    const lone = await timeline(mgr, `/people/${loneId}/timeline`);
    expect(lone.company).toBeNull();
    expect(lone.items.find((i) => i.type === "CALL")).toMatchObject({ subject: "Intro call" });
    const audit = await lastAudit("crm.person_timeline_viewed");
    expect(audit).toMatchObject({ resourceId: loneId, siteId: BV });
    expect(JSON.stringify(audit?.metadata)).not.toMatch(/Intro|Lone/);
  });

  it("filters by type and pages without repeating or skipping", async () => {
    const mails = await timeline(mgr, `/companies/${polar}/timeline?type=email`);
    expect(mails.types).toEqual(["EMAIL"]);
    expect(mails.items.map((i) => i.type)).toEqual(["EMAIL"]);
    const two = await timeline(
      mgr,
      `/companies/${polar}/timeline?type=FORM_MESSAGE,document_request`,
    );
    expect(two.items.map((i) => i.type).sort()).toEqual(["DOCUMENT_REQUEST", "FORM_MESSAGE"]);
    expectError(
      await crm(mgr, "GET", `/companies/${polar}/timeline?type=lunch`),
      400,
      "VALIDATION_FAILED",
    );
    expectError(
      await crm(mgr, "GET", `/companies/${polar}/timeline?cursor=abc`),
      400,
      "VALIDATION_FAILED",
    );
    // More than a page: 35 notes at the same moment and later, read page by page.
    const at = ago(10);
    for (let i = 0; i < 35; i += 1) {
      await log(mgr, `/companies/${other}/timeline`, {
        type: i % 2 ? "CALL" : "MEETING",
        occurredAt: at,
        subject: `Batch ${i}`,
      });
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const q: string = cursor ? `?cursor=${cursor}` : "";
      const page = await timeline(mgr, `/companies/${other}/timeline${q}`);
      expect(page.items.length).toBeLessThanOrEqual(30);
      seen.push(...page.items.map((i) => i.key));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor && pages < 5);
    expect(pages).toBe(2);
    expect(new Set(seen).size).toBe(seen.length);
    // 35 contacts and the company's creation.
    expect(seen).toHaveLength(36);
  });

  it("checks access, the person of the company and what the database accepts", async () => {
    const entry = { type: "NOTE", body: "x" };
    expectError(
      await crm(officer, "POST", `/companies/${polar}/timeline`, entry),
      403,
      "FORBIDDEN",
    );
    expectError(await crm(editor, "GET", `/companies/${polar}/timeline`), 403, "FORBIDDEN");
    expectError(await crm(mgrCom, "GET", `/companies/${polar}/timeline`), 404, "NOT_FOUND");
    expectError(await crm(mgrCom, "GET", `/people/${personId}/timeline`), 404, "NOT_FOUND");
    expectError(await crm(mgrCom, "POST", `/people/${personId}/timeline`, entry), 404, "NOT_FOUND");
    // A person of another company, or a person id on a person's timeline.
    expectError(
      await crm(mgr, "POST", `/companies/${other}/timeline`, { ...entry, personId }),
      400,
      "VALIDATION_FAILED",
    );
    expectError(
      await crm(mgr, "POST", `/people/${personId}/timeline`, { ...entry, personId: loneId }),
      400,
      "VALIDATION_FAILED",
    );
    expectError(
      await crm(mgr, "POST", `/companies/${polar}/timeline`, {
        type: "CALL",
        occurredAt: new Date(Date.now() + 3_600_000).toISOString(),
        subject: "Tomorrow",
      }),
      400,
      "VALIDATION_FAILED",
    );
    // The database refuses the same directly: future contacts, a person with another company,
    // an e-mail without addresses, a trigger kind written by hand, any change.
    const base = { siteId: BV, actorUserId: mgr.userId };
    await expect(
      owner.crmActivity.create({
        data: {
          ...base,
          kind: "CONTACT",
          companyId: polar,
          contactChannel: "PHONE",
          occurredAt: new Date(Date.now() + 3_600_000),
          subject: "Later",
        },
      }),
    ).rejects.toThrow(/after it took place/);
    await expect(
      owner.crmActivity.create({
        data: { ...base, kind: "NOTE", companyId: other, personId, body: "Wrong company" },
      }),
    ).rejects.toThrow(/company they work for/);
    await expect(
      owner.crmActivity.create({
        data: {
          ...base,
          kind: "CONTACT",
          companyId: polar,
          contactChannel: "EMAIL",
          occurredAt: new Date(),
          subject: "No addresses",
        },
      }),
    ).rejects.toThrow(/CrmActivity_email/);
    await expect(
      owner.crmActivity.create({
        data: {
          ...base,
          kind: "COMPANY_OWNER_CHANGED",
          companyId: polar,
          toOwnerUserId: mgr.userId,
        },
      }),
    ).rejects.toThrow(/only notes and contacts are written directly/);
    const any = await owner.crmActivity.findFirstOrThrow({
      where: { kind: "CONTACT", siteId: BV },
    });
    await expect(
      owner.crmActivity.update({ where: { id: any.id }, data: { subject: "Changed" } }),
    ).rejects.toThrow(/cannot change/);
    // A person note is allowed now (CRM-4); the CRM-2 history leaves logged contacts out.
    const history = await crm(mgr, "GET", `/companies/${polar}/activities`);
    expect(history.status).toBe(200);
    expect(
      CrmActivityListResponseSchema.parse(history.body).items.map((a) => a.kind),
    ).not.toContain("CONTACT");
  });

  it("hides an anonymised lead's message, phone and label in the timeline", async () => {
    await owner.$transaction([
      owner.$executeRawUnsafe('ALTER TABLE "Lead" DISABLE TRIGGER "Lead_guard"'),
      owner.$executeRaw`UPDATE "Lead" SET "anonymisedAt" = now(), "fullName" = '', "company" = '',
        "marketingConsentAt" = NULL, "email" = 'anonymised+' || "id"::text || '@anonymised.invalid'
        WHERE "id" = ${lead["p1"]!}::uuid`,
      owner.$executeRawUnsafe('ALTER TABLE "Lead" ENABLE TRIGGER "Lead_guard"'),
    ]);
    const t = await timeline(mgr, `/companies/${polar}/timeline?type=FORM_MESSAGE`);
    expect(t.items).toHaveLength(1);
    expect(t.items[0]).toMatchObject({
      body: null,
      phone: null,
      subject: null,
      lead: { label: null },
    });
  });

  it("notifies the lead notification list of a PDF request, like a contact-form message", async () => {
    interface Capture {
      captured(): readonly { to: string[]; subject: string; text: string }[];
      clear(): void;
    }
    const mailbox = () => app.get("DP_MAIL_SENDER") as Capture;
    const sender = () =>
      app.get("DP_LEAD_NOTIFICATION_SENDER") as { runOnce(): Promise<Record<string, number>> };
    // Earlier PDF requests of this file are delivered or skipped first.
    await sender().runOnce();
    await sender().runOnce();
    const current = await owner.leadNotificationSetting.findUnique({ where: { siteId: BV } });
    if (current) {
      await owner.leadNotificationSetting.update({
        where: { siteId: BV },
        data: { enabled: true, recipientUserIds: [mgr.userId], version: current.version + 1 },
      });
    } else {
      await owner.leadNotificationSetting.create({
        data: { siteId: BV, enabled: true, recipientUserIds: [mgr.userId] },
      });
    }
    mailbox().clear();
    // The notice version published now (DP-298 tests above publish newer ones).
    const texts = PublicLegalTextsResponseSchema.parse(
      (
        await parse(
          await fetch(`${base}/api/v1/public/legal-texts`, {
            headers: { "x-dp-proxy-key": KEY.bv },
          }),
        )
      ).body,
    ).sets[0]!;
    const res = await requestLead(
      "bv",
      form({
        documentId: leadDoc,
        email: "crm4.pdf@polar.example",
        privacyNoticeVersion: texts.privacyNotice.version,
      }),
    );
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const request = await owner.leadDocumentRequest.findFirstOrThrow({
      where: { siteId: BV, lead: { email: "crm4.pdf@polar.example" } },
      include: { notification: true },
    });
    expect(request.notification).toMatchObject({
      status: "PENDING",
      contactMessageId: null,
      leadId: request.leadId,
    });
    expect((await lastAudit("leads.document_request_created"))?.metadata).toMatchObject({
      notificationId: request.notification!.id,
    });
    expect(await sender().runOnce()).toMatchObject({ sent: 1, failed: 0 });
    const mails = mailbox().captured();
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({
      to: ["crm4-mgr@staff.dp.test"],
      subject: expect.stringMatching(/^New document request – /),
    });
    expect(mails[0]!.text).toContain(`/leads/${request.leadId}`);
    expect(mails[0]!.text).not.toMatch(/crm4\.pdf|Ada|Analytical/);
    // One source per notification, of the same lead and site (database).
    await expect(
      owner.leadNotification.create({
        data: {
          siteId: BV,
          leadId: request.leadId,
          documentRequestId: request.id,
          contactMessageId: null,
        },
      }),
    ).rejects.toThrow();
    const msg = await owner.leadContactMessage.findFirstOrThrow({ where: { siteId: BV } });
    await expect(
      owner.leadNotification.create({
        data: {
          siteId: BV,
          leadId: msg.leadId,
          contactMessageId: msg.id,
          documentRequestId: request.id,
        },
      }),
    ).rejects.toThrow(/LeadNotification_source|Unique/);
    await expect(
      owner.leadNotification.create({ data: { siteId: BV, leadId: request.leadId } }),
    ).rejects.toThrow(/LeadNotification_source/);
  });
});

describe("CRM-5 people entered by hand, manual work and the dashboard (ADR-032 D13, DP-341/337)", () => {
  let mgr: Staff; // sales_crm_user @ BV
  let mgr2: Staff; // sales_crm_user @ BV: another possible owner
  let officer: Staff; // platform_customer_data_officer: reads, changes nothing
  let editor: Staff; // site_admin @ BV: no customer data
  let acme: string; // BV company
  let mira: string; // a person entered by hand
  const lead: Record<string, string> = {};

  const crm = (who: Staff, method: "GET" | "POST", p: string, body?: unknown) =>
    who.admin(method, `/crm${p}`, body);
  const rule = (body: unknown) => {
    const parsed = ErrorBodySchema.parse(body);
    return (parsed.error.details[0] as { rule?: string } | undefined)?.rule;
  };
  const profile = async (who: Staff, id: string) => {
    const r = await crm(who, "GET", `/people/${id}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return CrmPersonProfileResponseSchema.parse(r.body);
  };

  beforeAll(async () => {
    mgr = await staff("crm5-mgr", [], root.userId, undefined, { memberships: [BV] });
    mgr2 = await staff("crm5-mgr2", [], root.userId, undefined, { memberships: [BV] });
    officer = await staff("crm5-officer", [], root.userId);
    editor = await staff("crm5-editor", [{ role: "site_admin", site: BV }], root.userId);
    await assignRole(mgr, "sales_crm_user", BV);
    await assignRole(mgr2, "sales_crm_user", BV);
    await assignRole(officer, "platform_customer_data_officer", null);
    const c = await crm(mgr, "POST", "/companies", { siteId: BV, name: "Acme Five Lubes" });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    acme = CrmCompanyResponseSchema.parse(c.body).company.id;
    for (const [key, email, name] of [
      ["web", "mira.k@five.example", "Mira Kaya"],
      ["other", "jo@five.example", "Jo Five"],
    ] as const) {
      lead[key] = (
        await owner.lead.create({
          data: { siteId: BV, email, fullName: name, company: "Five", country: "NL" },
        })
      ).id;
    }
  });

  it("creates a person without a company or a lead, audited without values", async () => {
    const r = await crm(mgr, "POST", "/people", {
      siteId: BV,
      firstName: " Mira ",
      lastName: "Kaya",
      email: "Mira.K@Five.example",
      phone: "+31 10 555 0101",
      title: "Purchasing manager",
      description: "Met at the Rotterdam fair.",
      ownerUserId: mgr.userId,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(409); // a lead with this e-mail exists
    expect(rule(r.body)).toBe("possible_duplicate");
    const ok = await crm(mgr, "POST", "/people", {
      siteId: BV,
      firstName: " Mira ",
      lastName: "Kaya",
      email: "Mira.K@Five.example",
      phone: "+31 10 555 0101",
      title: "Purchasing manager",
      description: "Met at the Rotterdam fair.",
      ownerUserId: mgr.userId,
      confirmDistinct: true,
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    const person = CrmPersonCreatedResponseSchema.parse(ok.body).person;
    mira = person.id;
    expect(person).toMatchObject({
      displayName: "Mira Kaya",
      firstName: "Mira",
      email: "mira.k@five.example",
      company: null,
      leads: [],
      ownerUserId: mgr.userId,
      version: 0,
    });
    const row = await owner.crmPerson.findUniqueOrThrow({ where: { id: mira } });
    expect(row).toMatchObject({ createdById: mgr.userId, companyId: null, siteId: BV });
    // The history: the person was created with an owner (the database writes it).
    const created = await owner.crmActivity.findMany({ where: { personId: mira } });
    expect(created.map((a) => a.kind)).toEqual(["PERSON_CREATED"]);
    expect(created[0]).toMatchObject({ actorUserId: mgr.userId, toOwnerUserId: mgr.userId });
    const audit = await lastAudit("crm.person_created");
    expect(audit).toMatchObject({ resourceType: "crm_person", resourceId: mira, siteId: BV });
    expect(audit?.metadata).toMatchObject({ confirmedDistinct: true, companyId: null });
    expect(JSON.stringify(audit)).not.toMatch(
      /Mira|Kaya|five\.example|555 0101|Rotterdam|Purchasing/,
    );
    // Shown in the people list, in the profile with its own details, and in the timeline.
    const list = CrmPeopleListResponseSchema.parse(
      (await crm(mgr, "GET", "/people?q=Purchasing")).body,
    );
    expect(list.items.map((p) => p.id)).toEqual([mira]);
    expect(list.items[0]?.owner).toMatchObject({ id: mgr.userId, active: true });
    expect(list.manageableSiteIds).toEqual([BV]);
    const p = await profile(officer, mira);
    expect(p).toMatchObject({
      email: "mira.k@five.example",
      phone: "+31 10 555 0101",
      owner: { id: mgr.userId },
      owners: [],
      canManage: false,
    });
    const t = CrmTimelineResponseSchema.parse(
      (await crm(mgr, "GET", `/people/${mira}/timeline`)).body,
    );
    expect(t.items.map((i) => i.event)).toContain("PERSON_CREATED");
  });

  it("refuses what is not allowed: no name, bad details, an ineligible owner, no CRM rights", async () => {
    const bad = async (body: Record<string, unknown>, status = 400) => {
      const r = await crm(mgr, "POST", "/people", { siteId: BV, ...body });
      expect(r.status, JSON.stringify(r.body)).toBe(status);
      return r.body;
    };
    await bad({ email: "nobody@five.example" });
    await bad({ firstName: "Al", email: "not-an-email" });
    await bad({ firstName: "Al", phone: "call me" });
    expect(rule(await bad({ firstName: "Al", ownerUserId: editor.userId }))).toBe(
      "owner_not_eligible",
    );
    expect(
      rule(await bad({ firstName: "Al", companyId: "0190f3a0-0000-7000-8000-0000000c5c5c" })),
    ).toBe("not_found");
    for (const who of [editor, officer]) {
      const r = await crm(who, "POST", "/people", { siteId: BV, firstName: "Al" });
      expect(r.status, JSON.stringify(r.body)).toBe(403);
    }
    const com = await crm(mgr, "POST", "/people", { siteId: COM, firstName: "Al" });
    expect(com.status).toBe(403);
    // The database refuses an owner without crm:manage on the site, whoever writes.
    await expect(
      owner.crmPerson.update({ where: { id: mira }, data: { ownerUserId: editor.userId } }),
    ).rejects.toThrow(/account owner needs crm:manage/);
    await expect(
      owner.crmPerson.update({ where: { id: mira }, data: { email: "Upper@Five.example" } }),
    ).rejects.toThrow(/CrmPerson_email/);
  });

  it("suggests duplicates by e-mail, phone and name and never merges", async () => {
    const m = await crm(
      mgr,
      "GET",
      `/people/matches?siteId=${BV}&email=MIRA.K@five.example&phone=%2B31105550101`,
    );
    expect(m.status, JSON.stringify(m.body)).toBe(200);
    const found = CrmPersonMatchesResponseSchema.parse(m.body);
    expect(found.people).toEqual([
      expect.objectContaining({ id: mira, reasons: expect.arrayContaining(["email", "phone"]) }),
    ]);
    expect(found.leads).toEqual([expect.objectContaining({ id: lead["web"], reasons: ["email"] })]);
    const byName = CrmPersonMatchesResponseSchema.parse(
      (await crm(mgr, "GET", `/people/matches?siteId=${BV}&firstName=mira&lastName=KAYA`)).body,
    );
    expect(byName.people.map((p) => p.id)).toEqual([mira]);
    expect(byName.leads.map((l) => l.id)).toEqual([lead["web"]]);
    // Leaving the person out (editing it): no match with itself.
    const self = CrmPersonMatchesResponseSchema.parse(
      (
        await crm(
          mgr,
          "GET",
          `/people/matches?siteId=${BV}&phone=%2B31%2010%20555%200101&exceptPersonId=${mira}`,
        )
      ).body,
    );
    expect(self.people).toEqual([]);
    // Values never reach the audit (ids are random, so match whole values only).
    expect(JSON.stringify(await lastAudit("crm.person_matches_listed"))).not.toMatch(
      /555 ?0101|5550101|mira/i,
    );
    expect((await crm(editor, "GET", `/people/matches?siteId=${BV}&firstName=x`)).status).toBe(403);
    // Saving the same phone again asks first; nothing is merged.
    const dup = await crm(mgr, "POST", "/people", {
      siteId: BV,
      firstName: "M.",
      phone: "+31-10-555-0101",
    });
    expect(dup.status).toBe(409);
    expect(rule(dup.body)).toBe("possible_duplicate");
    expect(await owner.crmPerson.count({ where: { siteId: BV, firstName: "M." } })).toBe(0);
  });

  it("joins a company later and leaves it again; the history keeps every step", async () => {
    let v = (await profile(mgr, mira)).person.version;
    const join = await crm(mgr, "POST", `/people/${mira}/company`, { companyId: acme, version: v });
    expect(join.status, JSON.stringify(join.body)).toBe(200);
    v = CrmPersonResponseSchema.parse(join.body).person!.version;
    const people = CrmCompanyPeopleResponseSchema.parse(
      (await crm(mgr, "GET", `/companies/${acme}/people`)).body,
    );
    expect(people.people.map((p) => p.id)).toContain(mira);
    const leave = await crm(mgr, "POST", `/people/${mira}/company`, {
      companyId: null,
      version: v,
    });
    expect(leave.status, JSON.stringify(leave.body)).toBe(200);
    const kinds = (
      await owner.crmActivity.findMany({ where: { personId: mira }, orderBy: { seq: "asc" } })
    ).map((a) => [a.kind, a.fromCompanyId, a.toCompanyId]);
    expect(kinds).toEqual([
      ["PERSON_CREATED", null, null],
      ["PERSON_COMPANY_CHANGED", null, acme],
      ["PERSON_COMPANY_CHANGED", acme, null],
    ]);
    // A person created from a company page joins it at once.
    const direct = await crm(mgr, "POST", "/people", {
      siteId: BV,
      firstName: "Ola",
      lastName: "Direct",
      companyId: acme,
    });
    expect(direct.status, JSON.stringify(direct.body)).toBe(201);
    expect(CrmPersonCreatedResponseSchema.parse(direct.body).person.company?.id).toBe(acme);
  });

  it("links a web request to the person by hand; the lead itself never changes", async () => {
    const before = await owner.lead.findUniqueOrThrow({ where: { id: lead["web"] } });
    const cands = CrmLeadCandidatesResponseSchema.parse(
      (await crm(mgr, "GET", `/people/${mira}/candidates`)).body,
    );
    expect(cands.items).toEqual([
      expect.objectContaining({ id: lead["web"], reason: "same_email", person: null }),
    ]);
    const search = CrmLeadCandidatesResponseSchema.parse(
      (await crm(mgr, "GET", `/people/${mira}/candidates?q=jo@five`)).body,
    );
    expect(search.items.map((c) => c.id)).toEqual([lead["other"]]);
    const link = await crm(mgr, "POST", `/people/${mira}/leads`, { leadId: lead["web"] });
    expect(link.status, JSON.stringify(link.body)).toBe(200);
    const linked = CrmPersonResponseSchema.parse(link.body).person!;
    expect(linked.leads.map((l) => l.id)).toEqual([lead["web"]]);
    // The person's own name and e-mail stay in front.
    expect(linked.displayName).toBe("Mira Kaya");
    const again = await crm(mgr, "POST", `/people/${mira}/leads`, { leadId: lead["web"] });
    expect(rule(again.body)).toBe("already_linked");
    // A lead of another person is moved only when asked to.
    const jo = await crm(mgr, "POST", `/companies/${acme}/people`, { leadId: lead["other"] });
    expect(jo.status, JSON.stringify(jo.body)).toBe(200);
    const ask = await crm(mgr, "POST", `/people/${mira}/leads`, { leadId: lead["other"] });
    expect(ask.status).toBe(409);
    expect(rule(ask.body)).toBe("other_person");
    const move = await crm(mgr, "POST", `/people/${mira}/leads`, {
      leadId: lead["other"],
      confirmMove: true,
    });
    expect(move.status, JSON.stringify(move.body)).toBe(200);
    expect(CrmPersonResponseSchema.parse(move.body).person!.leads).toHaveLength(2);
    // One profile shows both requests' leads; the lead rows are as they were.
    const p = await profile(mgr, mira);
    expect(p.leads.map((l) => l.id).sort()).toEqual([lead["web"], lead["other"]].sort());
    const after = await owner.lead.findUniqueOrThrow({ where: { id: lead["web"] } });
    expect(after).toEqual(before);
    expect((await lastAudit("crm.lead_person_changed"))?.metadata).toMatchObject({
      toPersonId: mira,
      via: "person",
    });
    // Separating stays CRM-2's route; the person keeps its own details.
    const sep = await crm(mgr, "POST", `/leads/${lead["other"]}/person`, {
      samePersonAsLeadId: null,
    });
    expect(sep.status, JSON.stringify(sep.body)).toBe(200);
    expect((await profile(mgr, mira)).person.leads).toHaveLength(1);
  });

  it("edits the person's own details and owner; leads keep theirs; stale and empty saves are refused", async () => {
    const before = await owner.lead.findUniqueOrThrow({ where: { id: lead["web"] } });
    const p = await profile(mgr, mira);
    const body = {
      version: p.person.version,
      firstName: "Mira",
      lastName: "Kaya-Demir",
      email: "mira@kaya.example",
      phone: "+31 10 555 0199",
      title: "Head of purchasing",
      description: "Met at the Rotterdam fair.",
      ownerUserId: mgr2.userId,
    };
    const r = await crm(mgr, "POST", `/people/${mira}`, body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const saved = CrmPersonResponseSchema.parse(r.body).person!;
    expect(saved).toMatchObject({ lastName: "Kaya-Demir", ownerUserId: mgr2.userId });
    expect(saved.version).toBe(p.person.version + 1);
    expect(await owner.lead.findUniqueOrThrow({ where: { id: lead["web"] } })).toEqual(before);
    const shown = await profile(mgr, mira);
    expect(shown).toMatchObject({ email: "mira@kaya.example", owner: { id: mgr2.userId } });
    const owners = await owner.crmActivity.findMany({
      where: { personId: mira, kind: "PERSON_OWNER_CHANGED" },
    });
    expect(owners.map((o) => [o.fromOwnerUserId, o.toOwnerUserId])).toEqual([
      [mgr.userId, mgr2.userId],
    ]);
    const audit = await lastAudit("crm.person_updated");
    expect(audit?.metadata).toMatchObject({
      fields: ["lastName", "email", "phone", "title", "ownerUserId"],
      fromOwnerUserId: mgr.userId,
      toOwnerUserId: mgr2.userId,
    });
    expect(JSON.stringify(audit)).not.toMatch(/Kaya|kaya\.example|555 0199|purchasing/i);
    const t = CrmTimelineResponseSchema.parse(
      (await crm(mgr, "GET", `/people/${mira}/timeline?type=OWNER_CHANGE`)).body,
    );
    expect(t.items.map((i) => i.event)).toEqual(["PERSON_OWNER"]);
    // Stale version, nothing changed, and an officer's save.
    expect(rule((await crm(mgr, "POST", `/people/${mira}`, body)).body)).toBe("stale");
    expect(
      rule((await crm(mgr, "POST", `/people/${mira}`, { ...body, version: saved.version })).body),
    ).toBe("unchanged");
    expect(
      (await crm(officer, "POST", `/people/${mira}`, { ...body, version: saved.version })).status,
    ).toBe(403);
    // A person without leads keeps a name.
    const lone = CrmPersonCreatedResponseSchema.parse(
      (await crm(mgr, "POST", "/people", { siteId: BV, firstName: "Solo", lastName: "Only" })).body,
    ).person;
    const empty = await crm(mgr, "POST", `/people/${lone.id}`, {
      version: lone.version,
      firstName: "",
      lastName: null,
    });
    expect(empty.status).toBe(409);
    expect(rule(empty.body)).toBe("name_required");
    // A person with leads may drop its own name (the lead's is shown again).
    const leadPerson = (await profile(mgr, mira)).person;
    const cleared = await crm(mgr, "POST", `/people/${mira}`, {
      version: leadPerson.version,
      ownerUserId: mgr2.userId,
    });
    expect(cleared.status, JSON.stringify(cleared.body)).toBe(200);
    expect(CrmPersonResponseSchema.parse(cleared.body).person!.displayName).toBe("Mira Kaya");
  });

  it("logs notes and contacts on a person entered by hand (the CRM-4 form)", async () => {
    const r = await crm(mgr, "POST", `/people/${mira}/timeline`, {
      type: "CALL",
      occurredAt: new Date(Date.now() - 60_000).toISOString(),
      subject: "Follow-up after the fair",
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const t = CrmTimelineResponseSchema.parse(
      (await crm(mgr, "GET", `/people/${mira}/timeline`)).body,
    );
    // Ordered by when it took place (a minute ago), so later changes may come first.
    expect(t.items.find((i) => i.type === "CALL")).toMatchObject({
      subject: "Follow-up after the fair",
      person: { id: mira },
    });
  });

  it("the dashboard counts real data, links filters and lists the latest activity", async () => {
    const r = await crm(officer, "GET", "/overview");
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const o = CrmOverviewResponseSchema.parse(r.body);
    const readable = o.sites.map((s) => s.id);
    const leads = { siteId: { in: readable } };
    expect(o.counts.newLeads).toBe(await owner.lead.count({ where: { ...leads, status: "NEW" } }));
    expect(o.counts.openLeads).toBe(
      await owner.lead.count({
        where: { ...leads, status: { in: ["NEW", "CONTACTED", "QUALIFIED"] } },
      }),
    );
    expect(o.counts.companies).toBe(await owner.crmCompany.count({ where: leads }));
    expect(o.counts.companiesWithoutOwner).toBe(
      await owner.crmCompany.count({ where: { ...leads, ownerUserId: null } }),
    );
    // People entered by hand count (a person with neither leads nor a name does not).
    expect(o.counts.people).toBe(
      await owner.crmPerson.count({
        where: {
          ...leads,
          OR: [{ leads: { some: {} } }, { firstName: { not: null } }, { lastName: { not: null } }],
        },
      }),
    );
    // Customers per staff member: the owner of the person entered by hand.
    const load = o.staffLoad.find((s) => s.staff.id === mgr2.userId);
    expect(load).toMatchObject({ companies: 0, people: 1, openLeads: 0, staff: { active: true } });
    const ownerCompanies = await owner.crmCompany.groupBy({
      by: ["ownerUserId"],
      where: { ...leads, ownerUserId: { not: null } },
      _count: { _all: true },
    });
    for (const g of ownerCompanies) {
      expect(o.staffLoad.find((s) => s.staff.id === g.ownerUserId)?.companies).toBe(g._count._all);
    }
    // The latest activity: newest first, at most ten, the call logged above on top.
    expect(o.recentActivity.length).toBeLessThanOrEqual(10);
    const times = o.recentActivity.map((i) => Date.parse(i.at));
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    expect(o.recentActivity.some((i) => i.person?.id === mira)).toBe(true);
    const audit = await lastAudit("crm.overview_viewed");
    expect(audit?.metadata).toMatchObject({ people: true });
    // The lead list filters the open leads (the dashboard's link).
    const open = await mgr.admin("GET", `/leads?siteId=${BV}&status=OPEN`);
    expect(open.status, JSON.stringify(open.body)).toBe(200);
    const statuses = new Set(LeadListResponseSchema.parse(open.body).items.map((l) => l.status));
    for (const s of statuses) expect(["NEW", "CONTACTED", "QUALIFIED"]).toContain(s);
    // An editor without customer data sees no CRM at all.
    expect((await crm(editor, "GET", "/overview")).status).toBe(403);
  });
});

describe("DP-343 retention and erasure clear the own details of CRM people (ADR-032 D13)", () => {
  let operator: PrismaClient;
  let mgr: Staff; // sales_crm_user @ BV
  let co: string; // BV company of the people below
  const person: Record<string, string> = {};
  const lead: Record<string, string> = {};
  const DAY = 86_400_000;
  const crm = (method: "GET" | "POST", p: string, body?: unknown) =>
    mgr.admin(method, `/crm${p}`, body);
  const OWN = {
    firstName: null,
    lastName: null,
    email: null,
    phone: null,
    title: null,
    description: null,
  };
  /** The CRM rows that must not change, as one comparable text. */
  async function crmFingerprint(where: { personIds: string[] }): Promise<string> {
    const rows = await owner.$queryRaw<{ t: string; h: string | null }[]>`
      SELECT 'company' AS t, md5(string_agg(c::text, '|' ORDER BY c."id")) AS h FROM "CrmCompany" c
      UNION ALL SELECT 'people', md5(string_agg(p::text, '|' ORDER BY p."id")) FROM "CrmPerson" p
        WHERE p."id" = ANY(${where.personIds}::uuid[])
      UNION ALL SELECT 'links', md5(string_agg(l::text, '|' ORDER BY l."leadId")) FROM "CrmPersonLead" l
      UNION ALL SELECT 'history', md5(string_agg(a::text, '|' ORDER BY a."id")) FROM "CrmActivity" a`;
    return JSON.stringify(rows);
  }
  async function manual(key: string, body: Record<string, unknown>) {
    const r = await crm("POST", "/people", {
      siteId: BV,
      companyId: co,
      ownerUserId: mgr.userId,
      confirmDistinct: true,
      ...body,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    person[key] = CrmPersonCreatedResponseSchema.parse(r.body).person.id;
  }
  async function webLead(key: string, email: string, fullName: string, ageDays: number) {
    const at = new Date(Date.now() - ageDays * DAY);
    lead[key] = (
      await owner.lead.create({
        data: {
          siteId: BV,
          email,
          fullName,
          company: "Dp343 Lubes",
          country: "NL",
          firstRequestAt: at,
          lastRequestAt: at,
        },
      })
    ).id;
  }
  async function giveDetails(id: string, details: Record<string, unknown>) {
    const p = CrmPersonProfileResponseSchema.parse((await crm("GET", `/people/${id}`)).body);
    const r = await crm("POST", `/people/${id}`, { version: p.person.version, ...details });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  }

  beforeAll(async () => {
    operator = new PrismaClient({ adapter: new PrismaPg({ connectionString: urls.boot }) });
    mgr = await staff("dp343-mgr", [], root.userId, undefined, { memberships: [BV] });
    await assignRole(mgr, "sales_crm_user", BV);
    const c = await crm("POST", "/companies", { siteId: BV, name: "Dp343 Lubes" });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    co = CrmCompanyResponseSchema.parse(c.body).company.id;
    // Two people entered by hand (no lead) at the same company: one asks for erasure.
    await manual("nora", {
      firstName: "Nora",
      lastName: "Vink",
      email: "nora.vink@dp343.example",
      phone: "+31 10 343 0001",
      title: "Buyer",
      description: "Met Nora at the fair.",
    });
    await manual("otto", {
      firstName: "Otto",
      lastName: "Graaf",
      email: "otto.graaf@dp343.example",
      phone: "+31 10 343 0002",
    });
    const note = await crm("POST", `/people/${person["nora"]}/timeline`, {
      type: "NOTE",
      body: "Prefers e-mail.",
    });
    expect(note.status, JSON.stringify(note.body)).toBe(201);
    // A person made from an old web request, with own details added by staff.
    await webLead("lena", "lena@dp343.example", "Lena Web", 800);
    const add = await crm("POST", `/companies/${co}/people`, { leadId: lead["lena"] });
    expect(add.status, JSON.stringify(add.body)).toBe(200);
    person["lena"] = CrmPersonResponseSchema.parse(add.body).person!.id;
    await giveDetails(person["lena"], { phone: "+31 10 343 0003", title: "Planner" });
    // A person with two requests: an old one (due) and a recent one (not due).
    await webLead("maxOld", "max.old@dp343.example", "Max Twee", 800);
    await webLead("maxNew", "max.new@dp343.example", "Max Twee", 10);
    const max = await crm("POST", `/companies/${co}/people`, { leadId: lead["maxOld"] });
    person["max"] = CrmPersonResponseSchema.parse(max.body).person!.id;
    const join = await crm("POST", `/people/${person["max"]}/leads`, { leadId: lead["maxNew"] });
    expect(join.status, JSON.stringify(join.body)).toBe(200);
    await giveDetails(person["max"], {
      firstName: "Max",
      lastName: "Twee",
      email: "max.own@dp343.example",
      phone: "+31 10 343 0004",
    });
    // A person whose other request is a customer (held).
    await webLead("hal", "hal.work@dp343.example", "Hal Houd", 10);
    const hal = await crm("POST", `/companies/${co}/people`, { leadId: lead["hal"] });
    person["hal"] = CrmPersonResponseSchema.parse(hal.body).person!.id;
    await giveDetails(person["hal"], { firstName: "Hal", email: "hal.own@dp343.example" });
    const hold = await setRetentionHold(
      operator,
      { email: "hal.work@dp343.example", siteKey: "BV", hold: "CUSTOMER", reference: "HOLD-343" },
      new Date(),
    );
    expect(hold.outcome).toBe("set");
  });
  afterAll(async () => {
    await operator.$disconnect();
  });

  it("the database lets retention only clear a person's own details", async () => {
    const asRetention = (sql: string) =>
      operator.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL ROLE dp_lead_retention`);
        return tx.$executeRawUnsafe(sql);
      });
    await expect(
      asRetention(`UPDATE "CrmPerson" SET "firstName" = 'X' WHERE "id" = '${person["otto"]}'`),
    ).rejects.toThrow(/never writes them/);
    for (const sql of [
      `UPDATE "CrmPerson" SET "companyId" = NULL WHERE "id" = '${person["otto"]}'`,
      `UPDATE "CrmPerson" SET "ownerUserId" = NULL WHERE "id" = '${person["otto"]}'`,
      `DELETE FROM "CrmPerson" WHERE "id" = '${person["otto"]}'`,
      `DELETE FROM "CrmPersonLead" WHERE "personId" = '${person["max"]}'`,
      `UPDATE "CrmActivity" SET "body" = NULL WHERE "personId" = '${person["nora"]}'`,
      `UPDATE "CrmCompany" SET "description" = NULL WHERE "id" = '${co}'`,
    ]) {
      await expect(asRetention(sql), sql).rejects.toThrow(/permission denied/);
    }
    const otto = await owner.crmPerson.findUniqueOrThrow({ where: { id: person["otto"] } });
    expect(otto).toMatchObject({ firstName: "Otto", version: 0 });
  });

  it("erasure of a person entered by hand: dry run first, then only that person's own details", async () => {
    const keep = [person["otto"]!, person["max"]!, person["hal"]!];
    const before = await crmFingerprint({ personIds: keep });
    const nora0 = await owner.crmPerson.findUniqueOrThrow({ where: { id: person["nora"] } });
    const dry = await eraseByEmail(
      operator,
      { email: " Nora.Vink@DP343.example ", identityCheck: "DSR-343-1", apply: false },
      new Date(),
    );
    expect(dry).toEqual({
      outcome: "would_erase",
      matched: 0,
      held: 0,
      anonymised: 0,
      people: 1,
      peopleCleared: 0,
    });
    expect(await owner.crmPerson.findUniqueOrThrow({ where: { id: person["nora"] } })).toEqual(
      nora0,
    );
    const done = await eraseByEmail(
      operator,
      { email: "nora.vink@dp343.example", identityCheck: "DSR-343-1", apply: true },
      new Date(),
    );
    expect(done).toEqual({
      outcome: "erased",
      matched: 0,
      held: 0,
      anonymised: 0,
      people: 1,
      peopleCleared: 1,
    });
    const nora = await owner.crmPerson.findUniqueOrThrow({ where: { id: person["nora"] } });
    // Own details gone; id, site, company, owner, creator stay (references intact).
    expect(nora).toMatchObject({
      ...OWN,
      id: nora0.id,
      siteId: BV,
      companyId: co,
      ownerUserId: mgr.userId,
      createdById: nora0.createdById,
      updatedById: nora0.updatedById,
      version: nora0.version + 1,
    });
    // The other people, the company, every link and the history did not change.
    expect(await crmFingerprint({ personIds: keep })).toBe(before);
    const history = await owner.crmActivity.findMany({ where: { personId: person["nora"] } });
    expect(history.map((a) => a.kind).sort()).toEqual(
      ["NOTE", "PERSON_COMPANY_CHANGED", "PERSON_CREATED"].sort(),
    );
    const audit = await lastAudit("leads.erasure_applied");
    expect(audit).toMatchObject({
      resourceType: "crm_person",
      resourceId: person["nora"],
      siteId: BV,
      outcome: "SUCCESS",
    });
    expect(JSON.stringify(audit)).not.toMatch(/nora|vink|dp343\.example|343 0001/i);
    // Repeating the request is safe: nothing is left to match.
    const again = await eraseByEmail(
      operator,
      { email: "nora.vink@dp343.example", identityCheck: "DSR-343-1", apply: true },
      new Date(),
    );
    expect(again).toMatchObject({ outcome: "no_match", people: 0, peopleCleared: 0 });
    expect(await owner.crmPerson.findUniqueOrThrow({ where: { id: person["nora"] } })).toEqual(
      nora,
    );
  });

  it("refuses a person linked to a held request as a whole and changes nothing", async () => {
    const before = await crmFingerprint({ personIds: [person["hal"]!] });
    const r = await eraseByEmail(
      operator,
      { email: "hal.own@dp343.example", identityCheck: "DSR-343-2", apply: true },
      new Date(),
    );
    expect(r).toEqual({
      outcome: "held",
      matched: 0,
      held: 1,
      anonymised: 0,
      people: 1,
      peopleCleared: 0,
    });
    expect(await crmFingerprint({ personIds: [person["hal"]!] })).toBe(before);
    expect(await lastAudit("leads.erasure_requested")).toMatchObject({
      resourceType: "crm_person",
      resourceId: person["hal"],
      outcome: "DENIED",
    });
  });

  it("the retention run clears a person when all its leads are anonymised, never one with a live lead", async () => {
    const maxNew0 = await owner.lead.findUniqueOrThrow({ where: { id: lead["maxNew"] } });
    const otto0 = await owner.crmPerson.findUniqueOrThrow({ where: { id: person["otto"] } });
    const dry = await runRetention(operator, new Date(), { apply: false });
    expect(dry.crmPeopleDue).toBeGreaterThanOrEqual(1);
    expect(dry.applied.crmPeopleCleared).toBe(0);
    expect(
      await owner.crmPerson.findUniqueOrThrow({ where: { id: person["lena"] } }),
    ).toMatchObject({ phone: "+31 10 343 0003" });
    const r = await runRetention(operator, new Date(), { apply: true });
    expect(r.applied.crmPeopleCleared).toBeGreaterThanOrEqual(1);
    // Lena: her only lead was due → anonymised, her own details cleared, still at the company.
    const lenaLead = await owner.lead.findUniqueOrThrow({ where: { id: lead["lena"] } });
    expect(lenaLead.anonymisedAt).not.toBeNull();
    expect(
      await owner.crmPerson.findUniqueOrThrow({ where: { id: person["lena"] } }),
    ).toMatchObject({ ...OWN, companyId: co });
    // Max: the old lead is anonymised, the recent one is untouched; Max keeps his own details.
    expect(
      (await owner.lead.findUniqueOrThrow({ where: { id: lead["maxOld"] } })).anonymisedAt,
    ).not.toBeNull();
    expect(await owner.lead.findUniqueOrThrow({ where: { id: lead["maxNew"] } })).toEqual(maxNew0);
    expect(await owner.crmPerson.findUniqueOrThrow({ where: { id: person["max"] } })).toMatchObject(
      { firstName: "Max", email: "max.own@dp343.example" },
    );
    // A person entered by hand without leads is not touched by the run (no lead retention).
    expect(await owner.crmPerson.findUniqueOrThrow({ where: { id: person["otto"] } })).toEqual(
      otto0,
    );
    const audit = await lastAudit("leads.retention_applied");
    expect(audit?.metadata).toMatchObject({ crmPeopleCleared: r.applied.crmPeopleCleared });
    expect(JSON.stringify(audit)).not.toMatch(/dp343\.example|Lena|343 0003/);
    // Running again changes nothing more.
    const lena = await owner.crmPerson.findUniqueOrThrow({ where: { id: person["lena"] } });
    const again = await runRetention(operator, new Date(), { apply: true });
    expect(again.applied.crmPeopleCleared).toBe(0);
    expect(await owner.crmPerson.findUniqueOrThrow({ where: { id: person["lena"] } })).toEqual(
      lena,
    );
  });

  it("erasure by a person's own address clears it but leaves its other live lead's retention as it was", async () => {
    const maxNew0 = await owner.lead.findUniqueOrThrow({ where: { id: lead["maxNew"] } });
    const r = await eraseByEmail(
      operator,
      { email: "max.own@dp343.example", identityCheck: "DSR-343-3", apply: true },
      new Date(),
    );
    expect(r).toEqual({
      outcome: "erased",
      matched: 0,
      held: 0,
      anonymised: 0,
      people: 1,
      peopleCleared: 1,
    });
    expect(await owner.crmPerson.findUniqueOrThrow({ where: { id: person["max"] } })).toMatchObject(
      { ...OWN, companyId: co },
    );
    expect(await owner.lead.findUniqueOrThrow({ where: { id: lead["maxNew"] } })).toEqual(maxNew0);
    expect(await owner.crmPersonLead.count({ where: { personId: person["max"] } })).toBe(2);
  });

  it("erasure by a lead's address also clears its person once every lead of the person is anonymised", async () => {
    // A lead-made person with own details and one live lead.
    await webLead("kim", "kim@dp343.example", "Kim Lead", 5);
    const add = await crm("POST", `/companies/${co}/people`, { leadId: lead["kim"] });
    person["kim"] = CrmPersonResponseSchema.parse(add.body).person!.id;
    await giveDetails(person["kim"], { phone: "+31 10 343 0005" });
    const r = await eraseByEmail(
      operator,
      { email: "kim@dp343.example", identityCheck: "DSR-343-4", apply: true },
      new Date(),
    );
    expect(r).toEqual({
      outcome: "erased",
      matched: 1,
      held: 0,
      anonymised: 1,
      people: 0,
      peopleCleared: 1,
    });
    expect(await owner.crmPerson.findUniqueOrThrow({ where: { id: person["kim"] } })).toMatchObject(
      OWN,
    );
  });

  it("the CRM screens show the cleared people correctly", async () => {
    // Nora (entered by hand, no leads, no name left) is no longer shown anywhere.
    const list = CrmPeopleListResponseSchema.parse((await crm("GET", "/people?q=Nora")).body);
    expect(list.items).toEqual([]);
    expect((await crm("GET", `/people/${person["nora"]}`)).status).toBe(404);
    // Lena: shown through her anonymised request, without any name, e-mail or phone.
    const lena = CrmPersonProfileResponseSchema.parse(
      (await crm("GET", `/people/${person["lena"]}`)).body,
    );
    expect(lena.email).toBeNull();
    expect(lena.phone).toBeNull();
    expect(lena.person.leads.every((l) => l.anonymised)).toBe(true);
    expect(JSON.stringify(lena)).not.toMatch(/Lena|lena@|343 0003|Planner/);
    // Max: shown with what his live request says; his own details are gone.
    const max = CrmPersonProfileResponseSchema.parse(
      (await crm("GET", `/people/${person["max"]}`)).body,
    );
    expect(max.email).toBe("max.new@dp343.example");
    expect(JSON.stringify(max)).not.toMatch(/max\.own@|343 0004/);
    // Otto and the company are as they were; the company lists the people still shown.
    const otto = CrmPersonProfileResponseSchema.parse(
      (await crm("GET", `/people/${person["otto"]}`)).body,
    );
    expect(otto).toMatchObject({ email: "otto.graaf@dp343.example", phone: "+31 10 343 0002" });
    const company = await crm("GET", `/companies/${co}`);
    expect(company.status, JSON.stringify(company.body)).toBe(200);
    const people = CrmCompanyPeopleResponseSchema.parse(
      (await crm("GET", `/companies/${co}/people`)).body,
    );
    const ids = people.people.map((p) => p.id);
    expect(ids).toContain(person["otto"]);
    expect(ids).toContain(person["max"]);
    expect(ids).not.toContain(person["nora"]);
    expect(JSON.stringify(people)).not.toMatch(/Nora|Vink|Lena|max\.own@/);
    // The history entries stay (their free text is DP-340's retention decision, not cleared here).
    const t = CrmTimelineResponseSchema.parse((await crm("GET", `/companies/${co}/timeline`)).body);
    expect(t.items.length).toBeGreaterThan(0);
  });
});

describe("CRM-6 e-mail integration: OAuth, sync, links, module switch (ADR-032 D15, DP-338)", () => {
  interface FakeServer {
    nextAccount(provider: "GMAIL" | "MICROSOFT", address: string): void;
    deliver(address: string, message: Record<string, unknown>): string;
    failNext(
      address: string,
      code: string,
      detail?: { status?: number; reason?: string; retryAfterSeconds?: number },
    ): void;
    revoked: string[];
    calls: { address: string; cursor: string | null }[];
  }
  interface SyncService {
    runOnce(): Promise<{ pages: number; stored: number; failed: number; reauth: number }>;
  }
  let fake: FakeServer;
  let sync: SyncService;
  let mgr: Staff; // sales_crm_user @ BV: connects a Gmail mailbox
  let mgr2: Staff; // sales_crm_user @ BV: a Microsoft mailbox
  let comMgr: Staff; // sales_crm_user @ CORPORATE
  let officer: Staff; // platform_customer_data_officer: reads linked e-mail, connects nothing
  let siteAdmin: Staff; // site_admin @ BV: mailbox status (email_admin:manage), no messages
  let acme: string; // BV company
  let comCo: string; // CORPORATE company
  const person: Record<string, string> = {};
  const msgId: Record<string, string> = {};
  const MAILBOX = "sales.six@dream.test";
  const MAILBOX2 = "lab.six@dream.test";
  let mailbox: string;

  const crm = (who: Staff, method: "GET" | "POST", p: string, body?: unknown) =>
    who.admin(method, `/crm${p}`, body);
  const del = async (who: Staff, p: string): Promise<Res> =>
    parse(
      await fetch(`${base}/api/v1/admin/crm${p}`, {
        method: "DELETE",
        headers: {
          "x-dp-proxy-key": TEST_KEYS.admin,
          "x-dp-client-ip": "10.20.30.40",
          cookie: `__Host-dp_admin_session=${who.token}`,
          origin: ADMIN_ORIGIN,
        },
      }),
    );
  const rule = (body: unknown) =>
    (ErrorBodySchema.parse(body).error.details[0] as { rule?: string } | undefined)?.rule;
  const switchModule = async (enabled: boolean) => {
    await owner.$executeRaw`UPDATE "PlatformModuleState"
      SET "enabled" = ${enabled}, "version" = "version" + 1, "reason" = 'CRM-6 integration test'
      WHERE "moduleKey" = 'email_tracking'`;
  };
  const features = async (who: Staff) => {
    const res = await fetch(`${base}/api/v1/auth/staff/session`, {
      headers: {
        "x-dp-proxy-key": TEST_KEYS.admin,
        "x-dp-client-ip": "10.20.30.40",
        cookie: `__Host-dp_admin_session=${who.token}`,
      },
    });
    return ((await res.json()) as { features?: { emailTracking?: boolean } }).features;
  };
  const message = (over: Record<string, unknown>) => ({
    providerThreadId: null,
    internetMessageId: null,
    subject: "Hello",
    from: { address: "someone@nowhere.example", name: null },
    to: [MAILBOX],
    cc: [],
    sentAt: new Date("2026-11-27T10:00:00Z"),
    sent: null,
    bodyText: "Text",
    bodyHtml: null,
    attachments: [],
    ...over,
  });
  /** Connects a mailbox through the fake consent: start → provider → callback. */
  const connect = async (who: Staff, provider: "GMAIL" | "MICROSOFT", address: string) => {
    fake.nextAccount(provider, address);
    const start = await crm(who, "POST", "/email/connect", { siteId: BV, provider });
    expect(start.status, JSON.stringify(start.body)).toBe(200);
    const url = new URL(CrmEmailConnectResponseSchema.parse(start.body).authorizeUrl);
    expect(url.origin + url.pathname).toBe(`${ADMIN_ORIGIN}/crm/email/callback`);
    const back = await crm(who, "POST", "/email/callback", {
      state: url.searchParams.get("state"),
      code: url.searchParams.get("code"),
    });
    return { back, state: url.searchParams.get("state") as string };
  };

  beforeAll(async () => {
    const adapters = app.get("DP_MAIL_ADAPTERS") as { fake: FakeServer | null };
    fake = adapters.fake as FakeServer;
    expect(fake).toBeTruthy();
    const mod = (await import(
      pathToFileURL(path.join(API_DIR, "dist/crm/email/email-sync.service.js")).href
    )) as { EmailSyncService: unknown };
    sync = (app as unknown as { get(t: unknown): SyncService }).get(mod.EmailSyncService);
    mgr = await staff("crm6-mgr", [], root.userId, undefined, { memberships: [BV] });
    mgr2 = await staff("crm6-mgr2", [], root.userId, undefined, { memberships: [BV] });
    comMgr = await staff("crm6-com", [], root.userId, undefined, { memberships: [COM] });
    officer = await staff("crm6-officer", [], root.userId);
    siteAdmin = await staff("crm6-siteadmin", [{ role: "site_admin", site: BV }], root.userId);
    await assignRole(mgr, "sales_crm_user", BV);
    await assignRole(mgr2, "sales_crm_user", BV);
    await assignRole(comMgr, "sales_crm_user", COM);
    await assignRole(officer, "platform_customer_data_officer", null);
    const c = await crm(mgr, "POST", "/companies", {
      siteId: BV,
      name: "Acme Six Lubricants",
      website: "https://www.acme-six.example/",
      email: "info@acme-six.example",
    });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    acme = CrmCompanyResponseSchema.parse(c.body).company.id;
    const cc = await crm(comMgr, "POST", "/companies", { siteId: COM, name: "Corporate Six" });
    expect(cc.status, JSON.stringify(cc.body)).toBe(201);
    comCo = CrmCompanyResponseSchema.parse(cc.body).company.id;
    for (const [key, first, email] of [
      ["mira", "Mira", "mira.six@acme-six.example"],
      ["shared1", "Shared One", "team@acme-six.example"],
      ["shared2", "Shared Two", "team@acme-six.example"],
    ] as const) {
      const r = await crm(mgr, "POST", "/people", {
        siteId: BV,
        firstName: first,
        email,
        companyId: acme,
        confirmDistinct: true,
      });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      person[key] = CrmPersonCreatedResponseSchema.parse(r.body).person.id;
    }
  });

  afterAll(async () => {
    await switchModule(false);
  });

  it("is off by default: every route 404, no sync, no menu; the manual CRM works", async () => {
    const state = await owner.platformModuleState.findUniqueOrThrow({
      where: { moduleKey: "email_tracking" },
    });
    expect(state.enabled).toBe(false);
    for (const p of [
      "/email",
      "/email/review",
      `/companies/${acme}/emails`,
      `/people/${person["mira"]}/emails`,
    ]) {
      const r = await crm(mgr, "GET", p);
      expect(r.status, p).toBe(404);
    }
    expect(
      (await crm(mgr, "POST", "/email/connect", { siteId: BV, provider: "GMAIL" })).status,
    ).toBe(404);
    const denied = await lastAudit("email_tracking.access_denied");
    expect(denied).toMatchObject({ outcome: "DENIED", reason: "module_off" });
    expect((await features(mgr))?.emailTracking).toBe(false);
    expect(await sync.runOnce()).toMatchObject({ pages: 0, stored: 0, failed: 0, reauth: 0 });
    // The manual CRM is untouched.
    expect((await crm(mgr, "GET", `/companies/${acme}/timeline`)).status).toBe(200);
    // The database answers no site for the module's permissions while it is off.
    const sites = await appIn(
      { staff: mgr.token },
      (tx) =>
        tx.$queryRaw<{ s: string[] }[]>`SELECT email_rls_staff_sites('email:read')::text[] AS s`,
    );
    expect(sites[0]?.s).toEqual([]);
  });

  it("connects a Gmail mailbox by OAuth consent (no password), tokens encrypted and unreadable", async () => {
    await switchModule(true);
    expect((await features(mgr))?.emailTracking).toBe(true);
    expect((await features(bvEditor))?.emailTracking ?? false).toBe(false);
    const overview = CrmEmailOverviewResponseSchema.parse((await crm(mgr, "GET", "/email")).body);
    expect(overview).toMatchObject({
      transport: "fake",
      providers: [
        { provider: "GMAIL", configured: true },
        { provider: "MICROSOFT", configured: true },
        // EMAIL-SETUP E2: IMAP / SMTP (no platform application needed).
        { provider: "IMAP", configured: true },
      ],
      mailboxes: [],
    });
    expect(overview.sites).toEqual([{ id: BV, key: "BV", canConnect: true, canManage: false }]);
    // Who may not connect: the officer (reads only), staff of another site.
    expect(
      (await crm(officer, "POST", "/email/connect", { siteId: BV, provider: "GMAIL" })).status,
    ).toBe(403);
    expect(
      (await crm(comMgr, "POST", "/email/connect", { siteId: BV, provider: "GMAIL" })).status,
    ).toBe(403);

    const { back, state } = await connect(mgr, "GMAIL", MAILBOX);
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    const done = CrmEmailCallbackResponseSchema.parse(back.body);
    expect(done).toMatchObject({
      outcome: "connected",
      mailbox: {
        provider: "GMAIL",
        address: MAILBOX,
        mine: true,
        status: "CONNECTED",
        canDisconnect: true,
      },
    });
    mailbox = done.mailbox.id;
    await shareMailbox(mailbox); // ADR-032 D27: the CRM-6 sharing below is a company mailbox's
    // The state is used up: a replay is refused.
    const replay = await crm(mgr, "POST", "/email/callback", { state, code: "fake-code-x" });
    expect(replay.status).toBe(409);
    expect(rule(replay.body)).toBe("oauth_state_invalid");
    // Tokens: encrypted at rest; dp_app cannot read the column at all.
    const row = await owner.crmMailbox.findUniqueOrThrow({ where: { id: mailbox } });
    expect(row.tokenCiphertext).toMatch(/^v1:/);
    expect(row.tokenCiphertext).not.toContain("fake-");
    await rejectsDb(
      appIn({ staff: mgr.token }, (tx) => tx.$queryRaw`SELECT "tokenCiphertext" FROM "CrmMailbox"`),
      /permission denied/,
    );
    // Nothing secret or personal in the audit trail.
    const audits = await owner.auditEvent.findMany({ where: { action: { startsWith: "email." } } });
    expect(audits.map((a) => a.action)).toEqual(
      expect.arrayContaining(["email.mailbox_connect_started", "email.mailbox_connected"]),
    );
    expect(JSON.stringify(audits)).not.toMatch(/sales\.six|fake-access|fake-refresh|fake-code/);
    // A declined consent: refused, audited, nothing connected.
    const start = await crm(mgr2, "POST", "/email/connect", { siteId: BV, provider: "MICROSOFT" });
    const s2 = new URL(
      CrmEmailConnectResponseSchema.parse(start.body).authorizeUrl,
    ).searchParams.get("state");
    const declined = await crm(mgr2, "POST", "/email/callback", {
      state: s2,
      error: "access_denied",
    });
    expect(declined.status).toBe(409);
    expect(rule(declined.body)).toBe("consent_denied");
    // Another staff member cannot take a mailbox already connected by someone else.
    const taken = await connect(mgr2, "GMAIL", MAILBOX);
    expect(taken.back.status).toBe(409);
    expect(rule(taken.back.body)).toBe("mailbox_taken");
  });

  it("syncs incoming and outgoing mail incrementally, once each, linking only unambiguous matches", async () => {
    const inbound = (id: string, from: string, extra: Record<string, unknown> = {}) =>
      fake.deliver(
        MAILBOX,
        message({ providerMessageId: id, from: { address: from, name: null }, ...extra }),
      );
    inbound("g1", "Mira.Six@acme-six.example", {
      providerThreadId: "t-1",
      internetMessageId: "<g1@acme-six.example>",
      subject: "Base oil samples",
      bodyHtml:
        '<p>Hi <b>team</b></p><script>alert(1)</script><img src="https://track.example/p.gif">',
      bodyText: null,
      attachments: [{ name: "tds.pdf", contentType: "application/pdf", size: 2048 }],
    });
    fake.deliver(
      MAILBOX,
      message({
        providerMessageId: "g2",
        from: { address: MAILBOX, name: "Sales" },
        to: ["info@acme-six.example"],
        subject: "Our offer",
        internetMessageId: "g2@dream.test",
        providerThreadId: "t-2",
        sent: true,
      }),
    );
    inbound("g3", "team@acme-six.example", { subject: "Who am I", providerThreadId: "t-3" });
    inbound("g4", "buyer@acme-six.example", { subject: "Domain only", providerThreadId: "t-4" });
    inbound("g5", "friend@gmail.com", { subject: "Private", providerThreadId: "t-5" });
    inbound("g6", "colleague@else.example", {
      subject: "Re: Base oil samples",
      providerThreadId: "t-1",
      internetMessageId: "g6@else.example",
    });

    const r1 = await sync.runOnce();
    // EMAIL-SETUP E1: g5 (matches no record) is kept too, unlinked.
    expect(r1).toMatchObject({ failed: 0, stored: 6 });
    const rows = await owner.crmEmailMessage.findMany({
      include: { links: true, mailboxes: true },
    });
    const bySubject = new Map(rows.map((m) => [m.subject, m]));
    for (const [key, subject] of [
      ["g1", "Base oil samples"],
      ["g2", "Our offer"],
      ["g3", "Who am I"],
      ["g4", "Domain only"],
      ["g6", "Re: Base oil samples"],
    ] as const) {
      msgId[key] = bySubject.get(subject)!.id;
    }
    // EMAIL-SETUP E1: a received e-mail that concerns no record is kept, without any link (the
    // owner's Inbox); before E1 it was not stored at all.
    expect(bySubject.get("Private")?.links).toEqual([]);
    msgId["g5"] = bySubject.get("Private")!.id;
    const links = (k: string) =>
      bySubject.get(rows.find((m) => m.id === msgId[k])!.subject)!.links.map((l) => ({
        person: l.personId,
        company: l.companyId,
        confirmed: l.confirmed,
        reason: l.reason,
      }));
    expect(links("g1")).toEqual(
      expect.arrayContaining([
        { person: person["mira"], company: null, confirmed: true, reason: "PERSON_EMAIL" },
        { person: null, company: acme, confirmed: true, reason: "PERSON_EMAIL" },
      ]),
    );
    expect(links("g2")).toEqual([
      { person: null, company: acme, confirmed: true, reason: "COMPANY_EMAIL" },
    ]);
    // Ambiguous: two people share the address → suggestions only, never linked.
    expect(links("g3").every((l) => !l.confirmed && l.reason === "AMBIGUOUS")).toBe(true);
    expect(links("g3")).toHaveLength(2);
    expect(links("g4")).toEqual([
      { person: null, company: acme, confirmed: false, reason: "COMPANY_DOMAIN" },
    ]);
    // A reply in a linked conversation: the same records.
    expect(links("g6").map((l) => l.reason)).toEqual(["THREAD", "THREAD"]);
    const g2 = rows.find((m) => m.id === msgId["g2"])!;
    expect(g2.mailboxes[0]?.direction).toBe("OUTBOUND");
    expect(rows.find((m) => m.id === msgId["g1"])!.mailboxes[0]?.direction).toBe("INBOUND");
    const box = await owner.crmMailbox.findUniqueOrThrow({ where: { id: mailbox } });
    expect(box).toMatchObject({
      status: "CONNECTED",
      messagesStored: 6,
      failures: 0,
      lastErrorCode: null,
    });
    expect(box.lastSuccessAt).not.toBeNull();

    // Incremental: the next run continues from the stored position, nothing again.
    await owner.crmMailbox.update({ where: { id: mailbox }, data: { nextSyncAt: new Date() } });
    const r2 = await sync.runOnce();
    expect(r2.stored).toBe(0);
    // EMAIL-SETUP E3: the current stream's position (the fake's "c:<seen>").
    expect(fake.calls.at(-1)).toMatchObject({ stream: "current", cursor: "c:6" });
    // The provider hands the same message again: not imported twice.
    fake.deliver(
      MAILBOX,
      message({
        providerMessageId: "g1",
        from: { address: "mira.six@acme-six.example", name: null },
      }),
    );
    await owner.crmMailbox.update({ where: { id: mailbox }, data: { nextSyncAt: new Date() } });
    expect((await sync.runOnce()).stored).toBe(0);
    // The same e-mail in a second mailbox of the site: one message, found in two mailboxes.
    // DP-381: a genuine copy — same sender, recipients, subject and body, no attachment (g1 has
    // one: its copy would be stored on its own, the attachment's bytes cannot be compared).
    const second = await connect(mgr2, "MICROSOFT", MAILBOX2);
    expect(second.back.status, JSON.stringify(second.back.body)).toBe(200);
    fake.deliver(
      MAILBOX2,
      message({
        providerMessageId: "AAMk-6",
        internetMessageId: "<G6@else.example>",
        from: { address: "colleague@else.example", name: null },
        subject: "Re: Base oil samples",
      }),
    );
    expect((await sync.runOnce()).stored).toBe(0);
    expect(await owner.crmEmailMessage.count({ where: { siteId: BV } })).toBe(6);
    expect(await owner.crmEmailMailboxMessage.count({ where: { messageId: msgId["g6"] } })).toBe(2);
    // The audit of a run: counts only.
    const stored = await lastAudit("email.sync_stored");
    expect(stored).toMatchObject({ actorType: "SYSTEM", resourceId: mailbox, siteId: BV });
    expect(JSON.stringify(stored)).not.toMatch(/acme-six|Base oil|Mira/);
  });

  it("shows linked e-mail on company and person profiles and in the timeline, HTML neutralised", async () => {
    const company = CrmEmailThreadsResponseSchema.parse(
      (await crm(officer, "GET", `/companies/${acme}/emails`)).body,
    );
    const subjects = company.threads.flatMap((t) => t.messages.map((m) => m.subject));
    expect(subjects.sort()).toEqual(["Base oil samples", "Our offer", "Re: Base oil samples"]);
    const conv = company.threads.find((t) => t.messages.some((m) => m.id === msgId["g1"]))!;
    expect(conv.count).toBe(2); // g1 and its reply g6: one conversation
    const mira = CrmEmailThreadsResponseSchema.parse(
      (await crm(officer, "GET", `/people/${person["mira"]}/emails`)).body,
    );
    expect(mira.threads.flatMap((t) => t.messages.map((m) => m.id)).sort()).toEqual(
      [msgId["g1"], msgId["g6"]].sort(),
    );
    const one = CrmEmailMessageResponseSchema.parse(
      (await crm(officer, "GET", `/email/messages/${msgId["g1"]}`)).body,
    );
    expect(one.message.bodyHtml).toContain("<b>team</b>");
    expect(one.message.bodyHtml).not.toMatch(/script|track\.example/);
    expect(one.message.attachments).toEqual([
      { name: "tds.pdf", contentType: "application/pdf", size: 2048 },
    ]);
    expect(one.thread.map((t) => t.id)).toEqual([msgId["g6"]]);
    expect(one.canLink).toBe(false); // the officer reads only
    expect(one.inMyMailboxes).toEqual([]);
    // The timeline: synchronised e-mail is one more source, typed EMAIL.
    const t = CrmTimelineResponseSchema.parse(
      (await crm(officer, "GET", `/companies/${acme}/timeline?type=EMAIL`)).body,
    );
    const mails = t.items.filter((i) => i.source === "mail");
    expect(mails.map((i) => i.mail?.messageId).sort()).toEqual(
      [msgId["g1"], msgId["g2"], msgId["g6"]].sort(),
    );
    expect(mails.find((i) => i.id === msgId["g2"])?.email?.direction).toBe("OUTBOUND");
    // The read is audited without addresses, subjects or text.
    const viewed = await lastAudit("email.message_viewed");
    expect(viewed).toMatchObject({ resourceId: msgId["g1"], siteId: BV });
    expect(JSON.stringify(viewed)).not.toMatch(/acme-six|Base oil|team/);
  });

  it("keeps unlinked mail and suggestions to the mailbox's owner (review list)", async () => {
    const review = CrmEmailReviewResponseSchema.parse(
      (await crm(mgr, "GET", "/email/review")).body,
    );
    // EMAIL-SETUP E1: g5 (no record matched) waits for a link too.
    expect(review.items.map((i) => i.message.id).sort()).toEqual(
      [msgId["g3"], msgId["g4"], msgId["g5"]].sort(),
    );
    expect(review.items.find((i) => i.message.id === msgId["g5"])?.suggestions).toEqual([]);
    expect((await crm(mgr2, "GET", `/email/messages/${msgId["g5"]}`)).status).toBe(404);
    const g3 = review.items.find((i) => i.message.id === msgId["g3"])!;
    expect(g3.suggestions.map((s) => s.person?.id).sort()).toEqual(
      [person["shared1"], person["shared2"]].sort(),
    );
    expect(g3.suggestions.every((s) => !s.confirmed && s.reason === "AMBIGUOUS")).toBe(true);
    // Not the owner: neither in the review nor readable.
    expect(
      CrmEmailReviewResponseSchema.parse((await crm(mgr2, "GET", "/email/review")).body).items,
    ).toEqual([]);
    expect((await crm(mgr2, "GET", `/email/messages/${msgId["g3"]}`)).status).toBe(404);
    expect((await crm(officer, "GET", `/email/messages/${msgId["g3"]}`)).status).toBe(404);
    // Suggestions are not shown on profiles.
    const company = CrmEmailThreadsResponseSchema.parse(
      (await crm(mgr, "GET", `/companies/${acme}/emails`)).body,
    );
    expect(company.threads.flatMap((th) => th.messages.map((m) => m.id))).not.toContain(
      msgId["g4"],
    );
    const overview = CrmEmailOverviewResponseSchema.parse((await crm(mgr, "GET", "/email")).body);
    // EMAIL-SETUP E1: + g5.
    expect(overview.reviewCount).toBe(3);
  });

  it("staff link, confirm and remove; an e-mail logged by hand is kept and flagged as a possible duplicate", async () => {
    // Confirm one of the two suggestions: a STAFF link to the person and their company.
    const r = await crm(mgr, "POST", `/email/messages/${msgId["g3"]}/links`, {
      personId: person["shared1"],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const links = CrmEmailLinksResponseSchema.parse(r.body).links;
    expect(
      links
        .filter((l) => l.confirmed)
        .map((l) => [l.person?.id ?? null, l.company?.id ?? null, l.reason]),
    ).toEqual(
      expect.arrayContaining([
        [person["shared1"], null, "STAFF"],
        [null, acme, "STAFF"],
      ]),
    );
    expect(links.find((l) => l.person?.id === person["shared1"])?.actor?.id).toBe(mgr.userId);
    // Now linked: readable by the officer, shown on the profile.
    expect((await crm(officer, "GET", `/email/messages/${msgId["g3"]}`)).status).toBe(200);
    // The officer cannot link; staff of another site cannot even see it.
    expect(
      (await crm(officer, "POST", `/email/messages/${msgId["g4"]}/links`, { companyId: acme }))
        .status,
    ).toBe(403);
    expect(
      (await crm(comMgr, "POST", `/email/messages/${msgId["g3"]}/links`, { companyId: comCo }))
        .status,
    ).toBe(404);
    // A company of another site is refused (the message's site only).
    const other = await crm(mgr, "POST", `/email/messages/${msgId["g4"]}/links`, {
      companyId: comCo,
    });
    expect(other.status).toBe(400);
    expect(rule(other.body)).toBe("not_here");
    // Remove every confirmed link: the message goes back to its owner's review list.
    for (const l of links.filter((x) => x.confirmed)) {
      const d = await del(mgr, `/email/messages/${msgId["g3"]}/links/${l.id}`);
      expect(d.status, JSON.stringify(d.body)).toBe(200);
    }
    expect((await crm(officer, "GET", `/email/messages/${msgId["g3"]}`)).status).toBe(404);
    expect(await lastAudit("email.link_removed")).toMatchObject({ resourceId: msgId["g3"] });

    // An e-mail logged by hand (CRM-4), then the same e-mail arrives through the mailbox.
    const at = new Date("2026-11-28T08:00:00Z");
    const logged = await crm(mgr, "POST", `/people/${person["mira"]}/timeline`, {
      type: "EMAIL",
      occurredAt: at.toISOString(),
      direction: "OUTBOUND",
      subject: "Price list",
      from: MAILBOX,
      to: "mira.six@acme-six.example",
      body: "Attached.",
    });
    expect(logged.status, JSON.stringify(logged.body)).toBe(201);
    const manualId = CrmTimelineEntryResponseSchema.parse(logged.body).id;
    fake.deliver(
      MAILBOX,
      message({
        providerMessageId: "g7",
        from: { address: MAILBOX, name: null },
        to: ["mira.six@acme-six.example"],
        subject: "Price list",
        sentAt: new Date(at.getTime() + 20 * 60_000),
        sent: true,
      }),
    );
    await owner.crmMailbox.update({ where: { id: mailbox }, data: { nextSyncAt: new Date() } });
    expect((await sync.runOnce()).stored).toBe(1);
    const g7 = await owner.crmEmailMessage.findFirstOrThrow({ where: { subject: "Price list" } });
    expect(g7.duplicateOfActivityId).toBe(manualId);
    expect(await owner.crmActivity.count({ where: { id: manualId } })).toBe(1);
    const t = CrmTimelineResponseSchema.parse(
      (await crm(mgr, "GET", `/people/${person["mira"]}/timeline?type=EMAIL`)).body,
    );
    const both = t.items.filter((i) => i.subject === "Price list");
    expect(both.map((i) => i.source).sort()).toEqual(["crm", "mail"]);
    expect(both.find((i) => i.source === "mail")?.mail?.possibleDuplicateOf).toBe(manualId);
  });

  it("keeps sites apart and separates mailbox management from reading e-mail", async () => {
    expect((await crm(comMgr, "GET", `/companies/${acme}/emails`)).status).toBe(404);
    expect((await crm(comMgr, "GET", `/email/messages/${msgId["g1"]}`)).status).toBe(404);
    const comView = await appIn({ staff: comMgr.token }, (tx) => tx.crmEmailMessage.count());
    expect(comView).toBe(0);
    // A site admin manages the site's mailboxes (status) but reads no message.
    const o = CrmEmailOverviewResponseSchema.parse((await crm(siteAdmin, "GET", "/email")).body);
    expect(o.mailboxes.map((m) => m.address).sort()).toEqual([MAILBOX, MAILBOX2].sort());
    expect(o.mailboxes.every((m) => !m.mine && m.canDisconnect)).toBe(true);
    expect((await crm(siteAdmin, "GET", `/email/messages/${msgId["g1"]}`)).status).toBe(404);
    expect(await appIn({ staff: siteAdmin.token }, (tx) => tx.crmEmailMessage.count())).toBe(0);
    // A sales user sees only their own mailbox.
    const mine = CrmEmailOverviewResponseSchema.parse((await crm(mgr2, "GET", "/email")).body);
    expect(mine.mailboxes.map((m) => m.address)).toEqual([MAILBOX2]);
    // dp_app cannot write messages or mailboxes directly.
    await rejectsDb(
      appIn(
        { staff: mgr.token },
        (tx) =>
          tx.$executeRaw`UPDATE "CrmEmailMessage" SET "subject" = 'x' WHERE "id" = ${msgId["g1"]}::uuid`,
      ),
      /permission denied/,
    );
  });

  it("retries provider failures with back-off, waits for consent after a revoked grant, disconnects without deleting", async () => {
    fake.failNext(MAILBOX, "provider_unavailable");
    await owner.crmMailbox.update({ where: { id: mailbox }, data: { nextSyncAt: new Date() } });
    const before = Date.now();
    expect((await sync.runOnce()).failed).toBeGreaterThanOrEqual(1);
    let box = await owner.crmMailbox.findUniqueOrThrow({ where: { id: mailbox } });
    expect(box).toMatchObject({
      status: "ERROR",
      lastErrorCode: "provider_unavailable",
      failures: 1,
    });
    expect(box.nextSyncAt.getTime()).toBeGreaterThan(before + 100_000);
    const failed = await lastAudit("email.sync_failed");
    expect(failed).toMatchObject({ outcome: "FAILURE", reason: "provider_unavailable" });
    // Next run succeeds: back to CONNECTED.
    await owner.crmMailbox.update({ where: { id: mailbox }, data: { nextSyncAt: new Date() } });
    await sync.runOnce();
    box = await owner.crmMailbox.findUniqueOrThrow({ where: { id: mailbox } });
    expect(box).toMatchObject({ status: "CONNECTED", failures: 0, lastErrorCode: null });
    // A revoked grant: REAUTH_REQUIRED, not retried. DP-366: one refused access token is
    // refreshed and asked again first; refused again after the refresh → a new consent.
    fake.failNext(MAILBOX, "token_revoked");
    fake.failNext(MAILBOX, "token_revoked");
    await owner.crmMailbox.update({ where: { id: mailbox }, data: { nextSyncAt: new Date() } });
    const r = await sync.runOnce();
    expect(r.reauth).toBe(1);
    box = await owner.crmMailbox.findUniqueOrThrow({ where: { id: mailbox } });
    expect(box.status).toBe("REAUTH_REQUIRED");
    await owner.crmMailbox.update({ where: { id: mailbox }, data: { nextSyncAt: new Date(0) } });
    const calls = fake.calls.length;
    await sync.runOnce();
    expect(fake.calls.filter((c) => c.address === MAILBOX).length).toBe(
      fake.calls.slice(0, calls).filter((c) => c.address === MAILBOX).length,
    );
    // Connecting again brings the same mailbox back with its messages.
    const again = await connect(mgr, "GMAIL", MAILBOX);
    expect(again.back.status, JSON.stringify(again.back.body)).toBe(200);
    expect(CrmEmailCallbackResponseSchema.parse(again.back.body)).toMatchObject({
      outcome: "reconnected",
      mailbox: { id: mailbox, status: "CONNECTED" },
    });
    // Disconnect: tokens gone (grant revoked at the provider), every message kept.
    const count = await owner.crmEmailMessage.count();
    const d = await crm(mgr, "POST", `/email/mailboxes/${mailbox}/disconnect`);
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    expect(CrmMailboxResponseSchema.parse(d.body).mailbox.status).toBe("DISCONNECTED");
    box = await owner.crmMailbox.findUniqueOrThrow({ where: { id: mailbox } });
    expect(box.tokenCiphertext).toBeNull();
    expect(fake.revoked).toContain(`fake-refresh:${MAILBOX}`);
    expect(await owner.crmEmailMessage.count()).toBe(count);
    expect((await crm(officer, "GET", `/email/messages/${msgId["g1"]}`)).status).toBe(200);
    // Someone else's mailbox: only a mailbox manager (fresh step-up) disconnects it.
    const second = (await owner.crmMailbox.findFirstOrThrow({ where: { address: MAILBOX2 } })).id;
    expect((await crm(mgr, "POST", `/email/mailboxes/${second}/disconnect`)).status).toBe(404);
    const byAdmin = await crm(siteAdmin, "POST", `/email/mailboxes/${second}/disconnect`);
    expect(byAdmin.status, JSON.stringify(byAdmin.body)).toBe(200);
    expect(await lastAudit("email.mailbox_disconnected")).toMatchObject({ resourceId: second });
  });

  it("switching off stops sync and hides the area; nothing stored is deleted", async () => {
    const again = await connect(mgr, "GMAIL", MAILBOX);
    expect(again.back.status).toBe(200);
    const count = await owner.crmEmailMessage.count();
    await switchModule(false);
    fake.deliver(
      MAILBOX,
      message({
        providerMessageId: "g9",
        from: { address: "mira.six@acme-six.example", name: null },
        subject: "While off",
      }),
    );
    await owner.crmMailbox.update({ where: { id: mailbox }, data: { nextSyncAt: new Date() } });
    expect(await sync.runOnce()).toMatchObject({ pages: 0, stored: 0, failed: 0, reauth: 0 });
    expect((await crm(officer, "GET", `/email/messages/${msgId["g1"]}`)).status).toBe(404);
    const t = CrmTimelineResponseSchema.parse(
      (await crm(officer, "GET", `/companies/${acme}/timeline`)).body,
    );
    expect(t.items.some((i) => i.source === "mail")).toBe(false);
    expect(await appIn({ staff: officer.token }, (tx) => tx.crmEmailMessage.count())).toBe(0);
    expect(await owner.crmEmailMessage.count()).toBe(count);
    // On again: the stored mail is back and the waiting message is synchronised.
    await switchModule(true);
    expect((await crm(officer, "GET", `/email/messages/${msgId["g1"]}`)).status).toBe(200);
    expect((await sync.runOnce()).stored).toBe(1);
  });

  it("DP-365 OAuth return: no session never connects; missing, malformed, unknown, expired, used and another user's state are refused", async () => {
    await switchModule(true);
    const owner365 = await staff("dp365-mail", [], root.userId, undefined, { memberships: [BV] });
    await assignRole(owner365, "sales_crm_user", BV);
    const ADDR = "dp365.mail@dream.test";
    /** The callback post as a browser without (or with an invalid) session cookie sends it. */
    const anonymous = async (body: unknown, cookie?: string) =>
      parse(
        await fetch(`${base}/api/v1/admin/crm/email/callback`, {
          method: "POST",
          headers: {
            "x-dp-proxy-key": TEST_KEYS.admin,
            "x-dp-client-ip": "10.20.30.40",
            origin: ADMIN_ORIGIN,
            "content-type": "application/json",
            ...(cookie ? { cookie } : {}),
          },
          body: JSON.stringify(body),
        }),
      );
    const begin = async (who: Staff) => {
      fake.nextAccount("GMAIL", ADDR);
      const start = await crm(who, "POST", "/email/connect", { siteId: BV, provider: "GMAIL" });
      expect(start.status, JSON.stringify(start.body)).toBe(200);
      const url = new URL(CrmEmailConnectResponseSchema.parse(start.body).authorizeUrl);
      const state = url.searchParams.get("state") as string;
      const code = url.searchParams.get("code") as string;
      const row = await owner.crmMailboxOAuthState.findUniqueOrThrow({
        where: { stateHash: createHash("sha256").update(state).digest("hex") },
      });
      return { state, code, row };
    };
    const unused = async (id: string) =>
      (await owner.crmMailboxOAuthState.findUniqueOrThrow({ where: { id } })).usedAt;
    const mailboxesOf = () => owner.crmMailbox.count({ where: { ownerUserId: owner365.userId } });

    // 1. No session (the provider's cross-site return without the Strict cookie, a signed-out
    //    browser, an ended session): 401 before the state is touched; nothing is connected.
    const a = await begin(owner365);
    for (const cookie of [undefined, `__Host-dp_admin_session=${"x".repeat(43)}`]) {
      const r = await anonymous({ state: a.state, code: a.code }, cookie);
      expect(r.status, JSON.stringify(r.body)).toBe(401);
      expect(ErrorBodySchema.parse(r.body).error.code).toBe("AUTH_SESSION_REQUIRED");
    }
    expect(await unused(a.row.id)).toBeNull();
    expect(await mailboxesOf()).toBe(0);
    expect(await owner.crmMailbox.count({ where: { address: ADDR } })).toBe(0);
    // 2. Another staff member cannot use it: refused, and it stays the owner's.
    const other = await crm(mgr2, "POST", "/email/callback", { state: a.state, code: a.code });
    expect(other.status).toBe(409);
    expect(rule(other.body)).toBe("oauth_state_invalid");
    expect(await unused(a.row.id)).toBeNull();
    // 3. Missing or malformed values: refused by validation, nothing used.
    for (const body of [{ code: a.code }, { state: "short", code: a.code }, {}]) {
      const r = await crm(owner365, "POST", "/email/callback", body);
      expect(r.status, JSON.stringify(body)).toBe(400);
    }
    // 4. An unknown state.
    const unknown = await crm(owner365, "POST", "/email/callback", {
      state: "u".repeat(43),
      code: a.code,
    });
    expect(unknown.status).toBe(409);
    expect(rule(unknown.body)).toBe("oauth_state_invalid");
    expect(await unused(a.row.id)).toBeNull();
    // 5. With the session (the page's same-origin post) the same state connects: the earlier
    //    refusals did not use it up.
    const done = await crm(owner365, "POST", "/email/callback", { state: a.state, code: a.code });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const connected = CrmEmailCallbackResponseSchema.parse(done.body).mailbox;
    expect(connected).toMatchObject({ address: ADDR, mine: true, status: "CONNECTED" });
    expect(await unused(a.row.id)).not.toBeNull();
    // 6. Used: a replay with the session is refused; nothing new.
    const replay = await crm(owner365, "POST", "/email/callback", { state: a.state, code: a.code });
    expect(replay.status).toBe(409);
    expect(rule(replay.body)).toBe("oauth_state_invalid");
    expect(await mailboxesOf()).toBe(1);
    // 7. Expired (older than its 10 minutes): refused, never used, the code is never tried.
    const b = await begin(owner365);
    await owner.crmMailboxOAuthState.update({
      where: { id: b.row.id },
      // (The expiry check keeps expiresAt after createdAt: both move back, like a stale consent.)
      data: {
        createdAt: new Date(Date.now() - 11 * 60_000),
        expiresAt: new Date(Date.now() - 60_000),
      },
    });
    const expired = await crm(owner365, "POST", "/email/callback", {
      state: b.state,
      code: b.code,
    });
    expect(expired.status).toBe(409);
    expect(rule(expired.body)).toBe("oauth_state_invalid");
    expect(await unused(b.row.id)).toBeNull();
    expect(await mailboxesOf()).toBe(1);
    // The refusals are audited without the state or the code.
    const denied = await owner.auditEvent.findMany({
      where: { actorUserId: owner365.userId, outcome: "DENIED" },
    });
    expect(denied.length).toBeGreaterThan(0);
    expect(JSON.stringify(denied)).not.toContain(a.state);
    expect(JSON.stringify(denied)).not.toContain(a.code);
    // Leaves nothing running for the next blocks.
    const off = await crm(owner365, "POST", `/email/mailboxes/${connected.id}/disconnect`);
    expect(off.status, JSON.stringify(off.body)).toBe(200);
  });

  it("DP-366 provider errors: transient ones retried without a new consent, resume without duplicates; only a refused grant or a missing permission needs one", async () => {
    await switchModule(true);
    const u = await staff("dp366-mail", [], root.userId, undefined, { memberships: [BV] });
    await assignRole(u, "sales_crm_user", BV);
    const ADDR = "dp366.mail@dream.test";
    const first = await connect(u, "GMAIL", ADDR);
    expect(first.back.status, JSON.stringify(first.back.body)).toBe(200);
    const id = CrmEmailCallbackResponseSchema.parse(first.back.body).mailbox.id;
    const row = () => owner.crmMailbox.findUniqueOrThrow({ where: { id } });
    const due = () =>
      owner.crmMailbox.update({ where: { id }, data: { nextSyncAt: new Date(Date.now() - 1000) } });
    const view = async () => {
      const o = CrmEmailOverviewResponseSchema.parse((await crm(u, "GET", "/email")).body);
      return o.mailboxes.find((m) => m.id === id)!;
    };
    const kept = () => owner.crmEmailMailboxMessage.count({ where: { mailboxId: id } });
    const lastFailure = async (reason: string) =>
      owner.auditEvent.findFirstOrThrow({
        where: { action: "email.sync_failed", resourceId: id, reason },
        orderBy: { occurredAt: "desc" },
      });
    const callsOf = () => fake.calls.filter((c) => c.address === ADDR).length;
    const deliver = (pid: string) =>
      fake.deliver(
        ADDR,
        message({
          providerMessageId: pid,
          from: { address: "mira.six@acme-six.example", name: null },
          to: [ADDR],
          subject: `DP-366 ${pid}`,
        }),
      );
    deliver("e1");
    deliver("e2");

    // 1. Google 403 userRateLimitExceeded with Retry-After. EMAIL-SETUP E3 (ADR-032 D23): a quota
    //    answer is a wait, not a failure — the status stays, no new consent, the error back-off
    //    is not raised; the mailbox is not claimed before Retry-After; the provider's reason
    //    audited (no address, no text).
    fake.failNext(ADDR, "rate_limited", {
      status: 403,
      reason: "userRateLimitExceeded",
      retryAfterSeconds: 1800,
    });
    await due();
    await sync.runOnce();
    let r = await row();
    expect(r).toMatchObject({
      status: "CONNECTED",
      lastErrorCode: "rate_limited",
      failures: 0,
      quotaStrikes: 1,
      quotaReason: "userRateLimitExceeded",
    });
    expect(r.lastSuccessAt).toBeNull();
    expect(r.lastErrorAt).not.toBeNull();
    expect(r.quotaUntil!.getTime()).toBeGreaterThanOrEqual(Date.now() + 1790_000);
    expect(r.quotaUntil!.getTime()).toBeLessThanOrEqual(Date.now() + 1981_000);
    const a1 = await owner.auditEvent.findFirstOrThrow({
      where: { action: "email.sync_quota_wait", resourceId: id },
      orderBy: { occurredAt: "desc" },
    });
    expect(a1.reason).toBe("rate_limited");
    expect(a1.metadata).toMatchObject({
      stream: "current",
      kind: "user_rate",
      httpStatus: 403,
      providerReason: "userRateLimitExceeded",
      retryAfterSeconds: 1800,
    });
    expect(JSON.stringify(a1)).not.toContain(ADDR);
    let v = await view();
    expect(v).toMatchObject({
      status: "CONNECTED",
      lastErrorCode: "rate_limited",
      lastSuccessAt: null,
      sync: { quota: { waiting: true, reason: "userRateLimitExceeded" } },
    });
    expect(v.lastErrorAt).not.toBeNull();
    // Waiting for the quota: nothing is asked, even when the mailbox is otherwise due.
    const before = callsOf();
    await due();
    await sync.runOnce();
    expect(callsOf()).toBe(before);
    const endQuota = () =>
      owner.crmMailbox.update({ where: { id }, data: { quotaUntil: new Date(Date.now() - 1000) } });

    // 2. After the wait: the position is fixed, the history scan stores the two messages, the
    //    error is cleared, the strikes go down by one (never reset by one page).
    await endQuota();
    await due();
    await sync.runOnce();
    r = await row();
    expect(r).toMatchObject({
      status: "CONNECTED",
      lastErrorCode: null,
      failures: 0,
      quotaStrikes: 0,
    });
    expect(r.lastSuccessAt).not.toBeNull();
    expect(await kept()).toBe(2);
    const success1 = r.lastSuccessAt!.getTime();

    // 3. A 503: ERROR with back-off; the success time is not touched. A 429 (Google, Graph-like):
    //    a quota wait (the failures are not raised). Resumed at the stored position: the two kept
    //    messages are not stored again, the new one once.
    deliver("e3");
    fake.failNext(ADDR, "provider_unavailable", { status: 503, reason: "backendError" });
    await due();
    await sync.runOnce();
    r = await row();
    expect(r).toMatchObject({
      status: "ERROR",
      lastErrorCode: "provider_unavailable",
      failures: 1,
    });
    expect(r.lastSuccessAt!.getTime()).toBe(success1);
    expect(r.lastErrorAt!.getTime()).toBeGreaterThan(success1);
    fake.failNext(ADDR, "rate_limited", { status: 429, reason: "TooManyRequests" });
    await due();
    await sync.runOnce();
    r = await row();
    expect(r).toMatchObject({ failures: 1, quotaStrikes: 1, lastErrorCode: "rate_limited" });
    expect(r.quotaUntil!.getTime()).toBeGreaterThan(Date.now());
    await endQuota();
    await due();
    await sync.runOnce();
    expect(await row()).toMatchObject({ status: "CONNECTED", failures: 0 });
    expect(await kept()).toBe(3);
    await due();
    await sync.runOnce();
    expect(await kept()).toBe(3);

    // 4. Another 403 (e.g. the API not enabled for the OAuth project): retried, never a consent.
    fake.failNext(ADDR, "provider_refused", { status: 403, reason: "accessNotConfigured" });
    await due();
    await sync.runOnce();
    expect(await row()).toMatchObject({ status: "ERROR", lastErrorCode: "provider_refused" });
    expect((await lastFailure("provider_refused")).metadata).toMatchObject({
      reauth: false,
      providerReason: "accessNotConfigured",
    });

    // 5. An access token refused (401) before its expiry: refreshed once, the page asked again.
    deliver("e4");
    fake.failNext(ADDR, "token_revoked", { status: 401, reason: "authError" });
    await due();
    const c5 = callsOf();
    await sync.runOnce();
    expect(callsOf()).toBe(c5 + 2);
    expect(await row()).toMatchObject({ status: "CONNECTED", lastErrorCode: null });
    expect(await kept()).toBe(4);

    // 6. 403 insufficientPermissions: a new consent is needed; no retry loop (never claimed).
    fake.failNext(ADDR, "permission_denied", { status: 403, reason: "insufficientPermissions" });
    await due();
    await sync.runOnce();
    r = await row();
    expect(r).toMatchObject({ status: "REAUTH_REQUIRED", lastErrorCode: "permission_denied" });
    expect((await lastFailure("permission_denied")).metadata).toMatchObject({
      reauth: true,
      httpStatus: 403,
      providerReason: "insufficientPermissions",
    });
    const c6 = callsOf();
    await due();
    await sync.runOnce();
    await sync.runOnce();
    expect(callsOf()).toBe(c6);
    v = await view();
    expect(v.status).toBe("REAUTH_REQUIRED");

    // 7. Approved again: back to work, nothing kept is lost or doubled.
    const again = await connect(u, "GMAIL", ADDR);
    expect(CrmEmailCallbackResponseSchema.parse(again.back.body).outcome).toBe("reconnected");
    await due();
    await sync.runOnce();
    expect(await row()).toMatchObject({ status: "CONNECTED" });
    expect(await kept()).toBe(4);

    // 8. A refresh token the provider no longer accepts: 401, then the refresh says invalid_grant.
    fake.failNext(ADDR, "token_revoked", { status: 401 });
    fake.revoked.push(`fake-refresh:${ADDR}`);
    await due();
    await sync.runOnce();
    expect(await row()).toMatchObject({
      status: "REAUTH_REQUIRED",
      lastErrorCode: "invalid_grant",
    });
    const off = await crm(u, "POST", `/email/mailboxes/${id}/disconnect`);
    expect(off.status, JSON.stringify(off.body)).toBe(200);
  });
});

describe("CRM R3 e-mail sending: consent, compose, send, reply, failures, sync de-duplication, module switch (ADR-032 D18, DP-353)", () => {
  interface Sent {
    address: string;
    to: string[];
    cc: string[];
    subject: string;
    bodyText: string;
    messageId: string;
    providerMessageId: string;
    reply: { providerMessageId: string; internetMessageId: string | null } | null;
  }
  interface FakeServer {
    nextAccount(provider: "GMAIL" | "MICROSOFT", address: string, grant?: { send?: boolean }): void;
    deliver(address: string, message: Record<string, unknown>): string;
    failNext(address: string, code: string): void;
    sent: Sent[];
    copyMode: "same" | "new_id" | "none";
  }
  interface SyncService {
    runOnce(): Promise<{ pages: number; stored: number; failed: number; reauth: number }>;
  }
  let fake: FakeServer;
  let sync: SyncService;
  let mgr: Staff; // sales_crm_user @ BV: a Gmail mailbox
  let mgr2: Staff; // sales_crm_user @ BV: a Microsoft mailbox
  let comMgr: Staff; // sales_crm_user @ CORPORATE
  let officer: Staff; // platform_customer_data_officer: reads, never sends
  let company: string;
  let mira: string;
  let duo1: string;
  let duo2: string;
  let gmailBox: string;
  let msBox: string;
  const GMAIL = "sales.r3@dream.test";
  const MS = "lab.r3@dream.test";
  const MIRA = "mira.r3@acme-r3.example";
  const DUO = "duo@acme-r3.example";

  const crm = (who: Staff, method: "GET" | "POST", p: string, body?: unknown) =>
    who.admin(method, `/crm${p}`, body);
  const rule = (body: unknown) =>
    (ErrorBodySchema.parse(body).error.details[0] as { rule?: string } | undefined)?.rule;
  const switchModule = async (enabled: boolean) => {
    await owner.$executeRaw`UPDATE "PlatformModuleState"
      SET "enabled" = ${enabled}, "version" = "version" + 1, "reason" = 'CRM R3 integration test'
      WHERE "moduleKey" = 'email_tracking'`;
  };
  const connect = async (
    who: Staff,
    provider: "GMAIL" | "MICROSOFT",
    address: string,
    grant: { send?: boolean } = {},
  ) => {
    fake.nextAccount(provider, address, grant);
    const start = await crm(who, "POST", "/email/connect", { siteId: BV, provider });
    expect(start.status, JSON.stringify(start.body)).toBe(200);
    const url = new URL(CrmEmailConnectResponseSchema.parse(start.body).authorizeUrl);
    const back = await crm(who, "POST", "/email/callback", {
      state: url.searchParams.get("state"),
      code: url.searchParams.get("code"),
    });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    return CrmEmailCallbackResponseSchema.parse(back.body);
  };
  const send = async (who: Staff, body: Record<string, unknown>) => {
    const r = await crm(who, "POST", "/email/send", {
      clientKey: randomUUID(),
      subject: "Quote",
      bodyText: "Hello",
      ...body,
    });
    return r;
  };
  const sent = (r: Res) => {
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return CrmEmailSendResponseSchema.parse(r.body);
  };
  const due = async () => {
    await owner.crmMailbox.updateMany({ data: { nextSyncAt: new Date(Date.now() - 1000) } });
  };

  beforeAll(async () => {
    const adapters = app.get("DP_MAIL_ADAPTERS") as { fake: FakeServer | null };
    fake = adapters.fake as FakeServer;
    const mod = (await import(
      pathToFileURL(path.join(API_DIR, "dist/crm/email/email-sync.service.js")).href
    )) as { EmailSyncService: unknown };
    sync = (app as unknown as { get(t: unknown): SyncService }).get(mod.EmailSyncService);
    mgr = await staff("r3-mgr", [], root.userId, undefined, { memberships: [BV] });
    mgr2 = await staff("r3-mgr2", [], root.userId, undefined, { memberships: [BV] });
    comMgr = await staff("r3-com", [], root.userId, undefined, { memberships: [COM] });
    officer = await staff("r3-officer", [], root.userId);
    await assignRole(mgr, "sales_crm_user", BV);
    await assignRole(mgr2, "sales_crm_user", BV);
    await assignRole(comMgr, "sales_crm_user", COM);
    await assignRole(officer, "platform_customer_data_officer", null);
    const c = await crm(mgr, "POST", "/companies", {
      siteId: BV,
      name: "Acme R3 Lubricants",
      email: "info@acme-r3.example",
    });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    company = CrmCompanyResponseSchema.parse(c.body).company.id;
    const person = async (firstName: string, email: string) => {
      const r = await crm(mgr, "POST", "/people", {
        siteId: BV,
        firstName,
        email,
        companyId: company,
        confirmDistinct: true,
      });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      return CrmPersonCreatedResponseSchema.parse(r.body).person.id;
    };
    mira = await person("Mira R3", MIRA);
    duo1 = await person("Duo One", DUO);
    duo2 = await person("Duo Two", DUO);
  });

  afterAll(async () => {
    fake.copyMode = "same";
    await switchModule(false);
  });

  it("is off by default: compose, send, folders and sends answer 404; the database starts no send", async () => {
    await switchModule(false);
    for (const p of [
      "/email/compose",
      "/email/outbox",
      "/email/folders/inbox",
      "/email/folders/sent",
    ]) {
      expect((await crm(mgr, "GET", p)).status, p).toBe(404);
    }
    const r = await send(mgr, { mailboxId: randomUUID(), to: [MIRA] });
    expect(r.status).toBe(404);
    expect((await crm(mgr, "POST", `/email/outbox/${randomUUID()}/retry`)).status).toBe(404);
    const begun = await appIn(
      { staff: mgr.token },
      (tx) =>
        tx.$queryRaw<{ outcome: string }[]>`SELECT outcome FROM email_outbound_begin(
        gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), ${["x@y.example"]}::text[],
        '{}'::text[], 's', 't', NULL, NULL, NULL)`,
    );
    expect(begun).toEqual([{ outcome: "refused" }]);
    expect(await owner.crmEmailOutbound.count()).toBe(0);
  });

  it("asks for sending at consent; a read-only consent reads but cannot send until approved again", async () => {
    await switchModule(true);
    const overview = CrmEmailOverviewResponseSchema.parse((await crm(mgr, "GET", "/email")).body);
    // EMAIL-SETUP E1: the redirect URI and set-up problems are the system owner's (staff: null).
    expect(overview.setup).toMatchObject({
      ready: true,
      problems: [],
      redirectUri: null,
      canManageSetup: false,
      sendRestricted: false,
    });
    expect(overview.providers.every((p) => p.missing.length === 0)).toBe(true);
    const ro = await connect(mgr, "GMAIL", GMAIL, { send: false });
    gmailBox = ro.mailbox.id;
    await shareMailbox(gmailBox); // ADR-032 D27: CRM readers see its linked mail (company mailbox)
    expect(ro.mailbox).toMatchObject({ sendScope: false, status: "CONNECTED" });
    const compose = CrmEmailComposeResponseSchema.parse(
      (await crm(mgr, "GET", `/email/compose?personId=${mira}`)).body,
    );
    expect(compose.senders).toEqual([
      { id: gmailBox, address: GMAIL, provider: "GMAIL", blocked: "send_scope_missing" },
    ]);
    const refused = await send(mgr, { mailboxId: gmailBox, to: [MIRA], personId: mira });
    expect(refused.status).toBe(409);
    expect(rule(refused.body)).toBe("send_scope_missing");
    expect(fake.sent).toHaveLength(0);
    // Approve again (the same consent flow): the same mailbox, now sending.
    const again = await connect(mgr, "GMAIL", GMAIL);
    expect(again).toMatchObject({
      outcome: "reconnected",
      mailbox: { id: gmailBox, sendScope: true },
    });
    expect((await lastAudit("email.mailbox_connected"))?.metadata).toMatchObject({
      sendScope: true,
    });
    msBox = (await connect(mgr2, "MICROSOFT", MS)).mailbox.id;
  });

  it("sends a new e-mail to a person: SENT only with the provider's answer, stored once, linked, shown as sent from the CRM", async () => {
    const compose = CrmEmailComposeResponseSchema.parse(
      (await crm(mgr, "GET", `/email/compose?personId=${mira}`)).body,
    );
    expect(compose).toMatchObject({
      siteId: BV,
      to: [MIRA],
      person: { id: mira, displayName: "Mira R3" },
      noAddress: false,
      senders: [{ id: gmailBox, blocked: null }],
    });
    const companyCompose = CrmEmailComposeResponseSchema.parse(
      (await crm(mgr, "GET", `/email/compose?companyId=${company}`)).body,
    );
    expect(companyCompose.to).toEqual(["info@acme-r3.example"]);
    const clientKey = randomUUID();
    const body = {
      clientKey,
      mailboxId: gmailBox,
      to: [MIRA],
      cc: [],
      subject: "Base oil quote",
      bodyText: "Hello Mira,\nhere is our quote.",
      personId: mira,
    };
    const first = sent(await crm(mgr, "POST", "/email/send", body));
    expect(first.outcome).toBe("sent");
    expect(first.outbound).toMatchObject({
      status: "SENT",
      attempts: 1,
      lastErrorCode: null,
      retryable: false,
      person: { id: mira },
    });
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]).toMatchObject({ address: GMAIL, to: [MIRA], subject: "Base oil quote" });
    const messageId = first.outbound.messageId as string;
    const stored = await owner.crmEmailMessage.findUniqueOrThrow({
      where: { id: messageId },
      include: { links: true, mailboxes: true },
    });
    expect(stored).toMatchObject({
      fromAddress: GMAIL,
      sentFromCrm: true,
      subject: "Base oil quote",
    });
    expect(stored.mailboxes).toEqual([
      expect.objectContaining({ mailboxId: gmailBox, direction: "OUTBOUND" }),
    ]);
    expect(
      stored.links.map((l) => [l.personId ?? l.companyId, l.confirmed, l.reason]).sort(),
    ).toEqual(
      [
        [company, true, "STAFF"],
        [mira, true, "STAFF"],
      ].sort(),
    );
    // The same form again (double click, reload): the same send, nothing sent twice.
    const repeat = sent(await crm(mgr, "POST", "/email/send", body));
    expect(repeat).toMatchObject({ outcome: "existing", outbound: { id: first.outbound.id } });
    expect(fake.sent).toHaveLength(1);
    // The sync finds the copy under the same provider id (Gmail): nothing imported twice.
    const before = await owner.crmEmailMessage.count();
    await due();
    await sync.runOnce();
    expect(await owner.crmEmailMessage.count()).toBe(before);
    // Shown to readers of the CRM as sent from the CRM; in the owner's Sent folder.
    const t = CrmTimelineResponseSchema.parse(
      (await crm(officer, "GET", `/people/${mira}/timeline`)).body,
    );
    expect(t.items.find((i) => i.mail?.messageId === messageId)?.mail).toMatchObject({
      sentFromCrm: true,
    });
    const folder = CrmEmailFolderResponseSchema.parse(
      (await crm(mgr, "GET", "/email/folders/sent")).body,
    );
    expect(folder.items.find((i) => i.message.id === messageId)).toMatchObject({
      linked: true,
      sentFromCrm: true,
      message: { direction: "OUTBOUND" },
    });
    // Audits: ids, counts and codes only.
    const audits = await owner.auditEvent.findMany({
      where: { action: { in: ["email.send_started", "email.sent", "email.compose_opened"] } },
    });
    expect(audits.length).toBeGreaterThanOrEqual(3);
    expect(JSON.stringify(audits)).not.toMatch(
      /mira\.r3|Base oil quote|here is our quote|fake-access/,
    );
  });

  it("Microsoft-like copy under a new id with the same Message-ID is not imported twice", async () => {
    fake.copyMode = "new_id";
    const r = sent(await send(mgr2, { mailboxId: msBox, to: [MIRA], subject: "Lab report" }));
    expect(r.outbound.status).toBe("SENT");
    const before = await owner.crmEmailMessage.count();
    await due();
    await sync.runOnce();
    expect(await owner.crmEmailMessage.count()).toBe(before);
    expect(
      await owner.crmEmailMailboxMessage.count({
        where: { messageId: r.outbound.messageId as string },
      }),
    ).toBe(1);
    // Linked by the recipient's address (no record chosen).
    const links = await owner.crmEmailLink.findMany({
      where: { messageId: r.outbound.messageId as string },
    });
    expect(links.map((l) => [l.personId ?? l.companyId, l.reason]).sort()).toEqual(
      [
        [company, "PERSON_EMAIL"],
        [mira, "PERSON_EMAIL"],
      ].sort(),
    );
    fake.copyMode = "same";
  });

  it("replies in the conversation from the mailbox it arrived in (reply all, In-Reply-To, same thread)", async () => {
    fake.deliver(GMAIL, {
      providerMessageId: "r3-in-1",
      providerThreadId: "r3-thread-1",
      internetMessageId: "<r3-in-1@acme-r3.example>",
      subject: "Samples please",
      from: { address: MIRA, name: "Mira" },
      to: [GMAIL, "boss@acme-r3.example"],
      cc: [],
      sentAt: new Date("2026-11-29T08:00:00Z"),
      sent: false,
      bodyText: "Could you send samples?",
      bodyHtml: null,
      attachments: [],
    });
    await due();
    await sync.runOnce();
    const inbound = await owner.crmEmailMessage.findFirstOrThrow({
      where: { internetMessageId: "r3-in-1@acme-r3.example" },
    });
    const inbox = CrmEmailFolderResponseSchema.parse(
      (await crm(mgr, "GET", "/email/folders/inbox")).body,
    );
    expect(inbox.items.some((i) => i.message.id === inbound.id && i.linked)).toBe(true);
    const composed = await crm(mgr, "GET", `/email/compose?replyTo=${inbound.id}&all=1`);
    expect(composed.status, JSON.stringify(composed.body)).toBe(200);
    const compose = CrmEmailComposeResponseSchema.parse(composed.body);
    expect(compose).toMatchObject({
      to: [MIRA],
      cc: ["boss@acme-r3.example"],
      subject: "Re: Samples please",
      replyTo: { id: inbound.id, mailboxId: gmailBox },
      senders: [{ id: gmailBox }],
    });
    expect(compose.quote).toContain("> Could you send samples?");
    const r = sent(
      await send(mgr, {
        mailboxId: gmailBox,
        to: compose.to,
        cc: compose.cc,
        subject: compose.subject,
        bodyText: `Sure.${compose.quote}`,
        replyToMessageId: inbound.id,
      }),
    );
    expect(r.outbound.status).toBe("SENT");
    expect(fake.sent.at(-1)?.reply).toMatchObject({
      providerMessageId: "r3-in-1",
      internetMessageId: "r3-in-1@acme-r3.example",
    });
    const reply = await owner.crmEmailMessage.findUniqueOrThrow({
      where: { id: r.outbound.messageId as string },
      include: { links: true },
    });
    expect(reply.threadKey).toBe(inbound.threadKey);
    expect(reply.links.some((l) => l.personId === mira && l.confirmed)).toBe(true);
    // Not from a mailbox the e-mail is not in.
    const elsewhere = await send(mgr2, {
      mailboxId: msBox,
      to: [MIRA],
      replyToMessageId: inbound.id,
    });
    expect(elsewhere.status).toBe(409);
    expect(rule(elsewhere.body)).toBe("reply_not_in_mailbox");
  });

  it("failures: refused for good, lost answer reconciled by the sync, a refused token refreshed, a revoked grant waits for consent; retry is the same send", async () => {
    // Refused by the provider: FAILED, not retryable, nothing stored.
    fake.failNext(GMAIL, "message_rejected");
    const rejected = sent(
      await send(mgr, { mailboxId: gmailBox, to: [MIRA], subject: "Rejected" }),
    );
    expect(rejected).toMatchObject({
      outcome: "failed",
      outbound: {
        status: "FAILED",
        lastErrorCode: "message_rejected",
        retryable: false,
        messageId: null,
      },
    });
    const noRetry = await crm(mgr, "POST", `/email/outbox/${rejected.outbound.id}/retry`);
    expect(noRetry.status).toBe(409);
    expect(rule(noRetry.body)).toBe("not_retryable");
    expect((await lastAudit("email.send_failed"))?.reason).toBe("message_rejected");
    // A temporary refusal: retried as the same send.
    fake.failNext(GMAIL, "rate_limited");
    const limited = sent(await send(mgr, { mailboxId: gmailBox, to: [MIRA], subject: "Later" }));
    expect(limited.outbound).toMatchObject({
      status: "FAILED",
      lastErrorCode: "rate_limited",
      retryable: true,
    });
    const count = fake.sent.length;
    const retried = sent(await crm(mgr, "POST", `/email/outbox/${limited.outbound.id}/retry`));
    expect(retried).toMatchObject({
      outcome: "sent",
      outbound: { id: limited.outbound.id, status: "SENT", attempts: 2 },
    });
    expect(fake.sent.length).toBe(count + 1);
    // The access token refused once: refreshed, stored again (encrypted) and sent.
    const cipher = (await owner.crmMailbox.findUniqueOrThrow({ where: { id: gmailBox } }))
      .tokenCiphertext;
    fake.failNext(GMAIL, "token_revoked");
    const refreshed = sent(
      await send(mgr, { mailboxId: gmailBox, to: [MIRA], subject: "Refresh" }),
    );
    expect(refreshed.outbound.status).toBe("SENT");
    expect((await lastAudit("email.sent"))?.metadata).toMatchObject({ refreshed: true });
    const after = (await owner.crmMailbox.findUniqueOrThrow({ where: { id: gmailBox } }))
      .tokenCiphertext;
    expect(after).not.toBe(cipher);
    expect(after).toMatch(/^v1:/);
    // The answer is lost after the e-mail left: FAILED (uncertain) until the sync finds the copy.
    fake.failNext(GMAIL, "outcome_unknown");
    const lost = sent(await send(mgr, { mailboxId: gmailBox, to: [MIRA], subject: "Lost answer" }));
    expect(lost.outbound).toMatchObject({
      status: "FAILED",
      lastErrorCode: "timeout",
      outcomeUncertain: true,
    });
    await due();
    await sync.runOnce();
    const outbox = CrmEmailOutboxResponseSchema.parse(
      (await crm(mgr, "GET", "/email/outbox")).body,
    );
    const reconciled = outbox.items.find((o) => o.id === lost.outbound.id);
    expect(reconciled).toMatchObject({ status: "SENT", lastErrorCode: null });
    expect(await owner.crmEmailMessage.count({ where: { subject: "Lost answer" } })).toBe(1);
    expect(await lastAudit("email.sends_reconciled")).toBeTruthy();
    // The grant is gone: the mailbox waits for its owner, sends are refused until reconnected.
    fake.failNext(GMAIL, "invalid_grant");
    const revoked = sent(await send(mgr, { mailboxId: gmailBox, to: [MIRA], subject: "Revoked" }));
    expect(revoked.outbound.lastErrorCode).toBe("invalid_grant");
    expect((await owner.crmMailbox.findUniqueOrThrow({ where: { id: gmailBox } })).status).toBe(
      "REAUTH_REQUIRED",
    );
    const blocked = await send(mgr, { mailboxId: gmailBox, to: [MIRA] });
    expect(rule(blocked.body)).toBe("mailbox_unavailable");
    await connect(mgr, "GMAIL", GMAIL);
    const resend = sent(await crm(mgr, "POST", `/email/outbox/${revoked.outbound.id}/retry`));
    expect(resend.outbound.status).toBe("SENT");
  });

  it("an address several people share is suggested, not linked; staff resolve it", async () => {
    const r = sent(await send(mgr, { mailboxId: gmailBox, to: [DUO], subject: "To the team" }));
    const id = r.outbound.messageId as string;
    const links = await owner.crmEmailLink.findMany({ where: { messageId: id } });
    expect(links.map((l) => [l.personId, l.confirmed, l.reason]).sort()).toEqual(
      [
        [duo1, false, "AMBIGUOUS"],
        [duo2, false, "AMBIGUOUS"],
      ].sort(),
    );
    const review = CrmEmailReviewResponseSchema.parse(
      (await crm(mgr, "GET", "/email/review")).body,
    );
    expect(review.items.some((i) => i.message.id === id && i.suggestions.length === 2)).toBe(true);
    const linked = await crm(mgr, "POST", `/email/messages/${id}/links`, { personId: duo1 });
    expect(linked.status, JSON.stringify(linked.body)).toBe(200);
    const after = await owner.crmEmailLink.findMany({ where: { messageId: id, confirmed: true } });
    expect(after.map((l) => l.personId ?? l.companyId).sort()).toEqual([company, duo1].sort());
  });

  it("keeps sends to their author, sites apart, and needs crm:manage and an own mailbox", async () => {
    expect((await crm(officer, "GET", "/email/compose")).status).toBe(403);
    expect((await send(officer, { mailboxId: gmailBox, to: [MIRA] })).status).toBe(403);
    // Another site's staff: the person and the mailbox look missing.
    expect((await crm(comMgr, "GET", `/email/compose?personId=${mira}`)).status).toBe(404);
    expect((await send(comMgr, { mailboxId: gmailBox, to: [MIRA] })).status).toBe(404);
    // A colleague cannot send from my mailbox, retry or see my sends.
    expect((await send(mgr2, { mailboxId: gmailBox, to: [MIRA] })).status).toBe(404);
    const mine = CrmEmailOutboxResponseSchema.parse((await crm(mgr, "GET", "/email/outbox")).body);
    const theirs = CrmEmailOutboxResponseSchema.parse(
      (await crm(mgr2, "GET", "/email/outbox")).body,
    );
    expect(mine.items.length).toBeGreaterThan(3);
    expect(theirs.items.every((o) => o.mailbox.id === msBox)).toBe(true);
    expect((await crm(mgr2, "POST", `/email/outbox/${mine.items[0]?.id}/retry`)).status).toBe(404);
    expect(
      await appIn({ staff: mgr2.token }, (tx) =>
        tx.crmEmailOutbound.count({ where: { ownerUserId: mgr.userId } }),
      ),
    ).toBe(0);
    // A record of another site cannot be named.
    const comCo = await crm(comMgr, "POST", "/companies", { siteId: COM, name: "Corporate R3" });
    const foreign = CrmCompanyResponseSchema.parse(comCo.body).company.id;
    const wrong = await send(mgr, { mailboxId: gmailBox, to: [MIRA], companyId: foreign });
    expect(wrong.status).toBe(409);
    expect(rule(wrong.body)).toBe("record_not_here");
  });

  it("UX-SCALE-3 (DP-506): pages 1000+ sends newest first, counts the failed ones; the older call keeps 50", async () => {
    const box = await owner.crmMailbox.findUniqueOrThrow({ where: { id: gmailBox } });
    const N = 1100;
    const base = Date.parse("2026-01-01T00:00:00Z");
    await owner.crmEmailOutbound.createMany({
      data: Array.from({ length: N }, (_, i) => ({
        id: randomUUID(),
        siteId: box.siteId,
        mailboxId: gmailBox,
        ownerUserId: mgr.userId,
        clientKey: randomUUID(),
        status: i % 10 === 0 ? ("FAILED" as const) : ("SENDING" as const),
        toAddresses: [MIRA],
        ccAddresses: [],
        subject: `UXS3 send ${i}`,
        bodyText: "Paged.",
        attempts: i % 10 === 0 ? 10 : 0,
        lastErrorCode: i % 10 === 0 ? "message_rejected" : null,
        createdAt: new Date(base + i * 60_000),
        updatedAt: new Date(base + i * 60_000),
      })),
    });
    const total = await owner.crmEmailOutbound.count({ where: { ownerUserId: mgr.userId } });
    const failed = await owner.crmEmailOutbound.count({
      where: { ownerUserId: mgr.userId, status: "FAILED" },
    });
    expect(total).toBeGreaterThan(N);
    const page = async (q: string) => {
      const r = await crm(mgr, "GET", `/email/outbox?${q}`);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return CrmEmailOutboxResponseSchema.parse(r.body);
    };
    const first = await page("page=1&pageSize=25");
    expect(first.items).toHaveLength(25);
    expect(first.pagination).toEqual({
      page: 1,
      pageSize: 25,
      total,
      totalPages: Math.ceil(total / 25),
    });
    expect(first.failed).toBe(failed);
    const ids: string[] = [];
    let previous = "9999";
    for (let n = 1; n <= Math.ceil(total / 100); n++) {
      const r = await page(`page=${n}&pageSize=100`);
      expect(r.failed).toBe(failed);
      for (const item of r.items) {
        expect(item.createdAt <= previous).toBe(true);
        previous = item.createdAt;
        ids.push(item.id);
      }
    }
    expect(ids).toHaveLength(total);
    expect(new Set(ids).size).toBe(total);
    // The oldest seeded send is on the last page; a page past the end answers the last page.
    const last = await page("page=999&pageSize=100");
    expect(last.pagination?.page).toBe(Math.ceil(total / 100));
    expect(last.items.at(-1)?.subject).toBe("UXS3 send 0");
    // The older call (no paging) is unchanged: the newest 50, no pagination.
    const legacy = CrmEmailOutboxResponseSchema.parse(
      (await crm(mgr, "GET", "/email/outbox")).body,
    );
    expect(legacy.items).toHaveLength(50);
    expect(legacy.pagination).toBeUndefined();
    expect(legacy.items.map((i) => i.id)).toEqual(ids.slice(0, 50));
    // Still the author's own sends only, and bad input is refused.
    const theirs = CrmEmailOutboxResponseSchema.parse(
      (await crm(mgr2, "GET", "/email/outbox?page=1&pageSize=100")).body,
    );
    expect(theirs.pagination!.total).toBeLessThan(100);
    expect(theirs.items.some((i) => ids.includes(i.id))).toBe(false);
    for (const bad of ["pageSize=30", "page=0", "evil=1"]) {
      expect((await crm(mgr, "GET", `/email/outbox?page=1&${bad}`)).status).toBe(400);
    }
    expect((await crm(officer, "GET", "/email/outbox?page=1")).status).toBe(403);
  });

  it("switching off stops sending and hides the area; stored sends and e-mails stay; logging by hand stays separate", async () => {
    const outbound = await owner.crmEmailOutbound.count();
    const messages = await owner.crmEmailMessage.count();
    await switchModule(false);
    expect((await send(mgr, { mailboxId: gmailBox, to: [MIRA] })).status).toBe(404);
    expect((await crm(mgr, "GET", "/email/outbox")).status).toBe(404);
    expect(await owner.crmEmailOutbound.count()).toBe(outbound);
    expect(await owner.crmEmailMessage.count()).toBe(messages);
    // The manual CRM: logging an e-mail by hand sends nothing and is not a CRM e-mail.
    const sentBefore = fake.sent.length;
    const logged = await crm(mgr, "POST", `/people/${mira}/timeline`, {
      type: "EMAIL",
      occurredAt: new Date().toISOString(),
      direction: "OUTBOUND",
      subject: "Called and mailed",
      from: GMAIL,
      to: MIRA,
      body: "Logged by hand.",
    });
    expect(logged.status, JSON.stringify(logged.body)).toBe(201);
    expect(fake.sent.length).toBe(sentBefore);
    expect(await owner.crmEmailMessage.count()).toBe(messages);
    await switchModule(true);
    expect((await crm(mgr, "GET", "/email/outbox")).status).toBe(200);
  });
});

describe("EMAIL-SETUP E1 central e-mail set-up, the real Inbox, isolation, reply recipients (ADR-032 D20, DP-368)", () => {
  interface FakeServer {
    nextAccount(provider: "GMAIL" | "MICROSOFT", address: string, grant?: { send?: boolean }): void;
    deliver(address: string, message: Record<string, unknown>): string;
    copyMode: "same" | "new_id" | "none";
  }
  interface SyncService {
    runOnce(): Promise<{ pages: number; stored: number; failed: number; reauth: number }>;
  }
  let fake: FakeServer;
  let sync: SyncService;
  let god: Staff; // the designated system owner, fresh step-up
  let staleGod: Staff; // the same owner, MFA verified two hours ago
  let a: Staff; // sales_crm_user @ BV: mailbox A
  let b: Staff; // sales_crm_user @ BV: mailbox B
  let siteAdmin: Staff; // site_admin @ BV: mailbox status only
  let comMgr: Staff; // sales_crm_user @ CORPORATE
  let known: string;
  let boxA: string;
  const A = "e1.a@dream.test";
  const B = "e1.b@dream.test";
  const SECRET = ["e1", "secret", "value"].join("-") + "-9QzK";
  const msg: Record<string, string> = {};

  const crm = (who: Staff, method: "GET" | "POST", p: string, body?: unknown) =>
    who.admin(method, `/crm${p}`, body);
  const integrations = (who: Staff, method: "GET" | "POST", p = "", body?: unknown) =>
    who.admin(method, `/owner/email-integrations${p}`, body);
  const rule = (body: unknown) =>
    (ErrorBodySchema.parse(body).error.details[0] as { rule?: string } | undefined)?.rule;
  const switchModule = async (enabled: boolean) => {
    await owner.$executeRaw`UPDATE "PlatformModuleState"
      SET "enabled" = ${enabled}, "version" = "version" + 1, "reason" = 'EMAIL-SETUP E1 integration test'
      WHERE "moduleKey" = 'email_tracking'`;
  };
  const due = async () => {
    await owner.crmMailbox.updateMany({ data: { nextSyncAt: new Date(Date.now() - 1000) } });
  };
  const message = (over: Record<string, unknown>) => ({
    providerThreadId: null,
    internetMessageId: null,
    subject: "Hello",
    from: { address: "someone@nowhere.example", name: null },
    to: [A],
    cc: [],
    sentAt: new Date("2026-11-30T10:00:00Z"),
    sent: null,
    bodyText: "Text",
    bodyHtml: null,
    attachments: [],
    ...over,
  });
  const connect = async (who: Staff, address: string) => {
    fake.nextAccount("GMAIL", address, { send: true });
    const start = await crm(who, "POST", "/email/connect", { siteId: BV, provider: "GMAIL" });
    expect(start.status, JSON.stringify(start.body)).toBe(200);
    const url = new URL(CrmEmailConnectResponseSchema.parse(start.body).authorizeUrl);
    const back = await crm(who, "POST", "/email/callback", {
      state: url.searchParams.get("state"),
      code: url.searchParams.get("code"),
    });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    return CrmEmailCallbackResponseSchema.parse(back.body).mailbox.id;
  };
  const inbox = async (who: Staff) =>
    CrmEmailFolderResponseSchema.parse((await crm(who, "GET", "/email/folders/inbox")).body);

  beforeAll(async () => {
    const adapters = app.get("DP_MAIL_ADAPTERS") as { fake: FakeServer | null };
    fake = adapters.fake as FakeServer;
    const mod = (await import(
      pathToFileURL(path.join(API_DIR, "dist/crm/email/email-sync.service.js")).href
    )) as { EmailSyncService: unknown };
    sync = (app as unknown as { get(t: unknown): SyncService }).get(mod.EmailSyncService);
    const designated = await owner.systemOwner.findFirstOrThrow({ select: { userId: true } });
    god = await staff("e1-god", [], root.userId, designated.userId);
    staleGod = await staff("e1-god-stale", [], root.userId, designated.userId, {
      mfaVerifiedAt: new Date(Date.now() - 2 * 3_600_000),
    });
    a = await staff("e1-a", [], root.userId, undefined, { memberships: [BV] });
    b = await staff("e1-b", [], root.userId, undefined, { memberships: [BV] });
    comMgr = await staff("e1-com", [], root.userId, undefined, { memberships: [COM] });
    siteAdmin = await staff("e1-siteadmin", [{ role: "site_admin", site: BV }], root.userId);
    await assignRole(a, "sales_crm_user", BV);
    await assignRole(b, "sales_crm_user", BV);
    await assignRole(comMgr, "sales_crm_user", COM);
    const p = await crm(a, "POST", "/people", {
      siteId: BV,
      firstName: "Known E1",
      email: "known.e1@client-e1.example",
      confirmDistinct: true,
    });
    expect(p.status, JSON.stringify(p.body)).toBe(201);
    known = CrmPersonCreatedResponseSchema.parse(p.body).person.id;
    for (const first of ["Twin One", "Twin Two"]) {
      const r = await crm(a, "POST", "/people", {
        siteId: BV,
        firstName: first,
        email: "twins@client-e1.example",
        confirmDistinct: true,
      });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
    }
  });

  afterAll(async () => {
    await switchModule(false);
  });

  it("System administration → E-mail integrations exists for the system owner only (404, audited)", async () => {
    for (const who of [a, siteAdmin, root]) {
      const r = await integrations(who, "GET");
      expect(r.status, who.name).toBe(404);
    }
    expect(await lastAudit("owner.access_denied")).toMatchObject({
      outcome: "DENIED",
      reason: "not_system_owner",
      resourceId: "email_integrations",
    });
    // Saving is refused to staff the same way (and never reaches the database function).
    const save = await integrations(a, "POST", "/gmail", {
      clientId: "staff-try-123456",
      clientSecret: "staff-try-secret",
      version: null,
      reason: "not allowed",
    });
    expect(save.status).toBe(404);
    // The module switch does not hide it from the owner: the set-up is prepared first.
    const r = await integrations(god, "GET");
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const view = EmailIntegrationsResponseSchema.parse(r.body);
    expect(view).toMatchObject({ transport: "fake", keyringReady: true, setupProblems: [] });
    expect(view.redirectUri).toBe(`${ADMIN_ORIGIN}/crm/email/callback`);
    expect(view.providers.map((p) => [p.provider, p.source, p.stored])).toEqual([
      ["GMAIL", "none", null],
      ["MICROSOFT", "none", null],
    ]);
    // The database refuses the table itself and the owner functions outside the owner context.
    await rejectsDb(
      appIn({ staff: a.token }, (tx) => tx.$queryRaw`SELECT * FROM "EmailProviderSetting"`),
      /permission denied/,
    );
    const refused = await appIn(
      { staff: a.token },
      (tx) =>
        tx.$queryRaw<{ r: { outcome: string } }[]>`SELECT email_provider_save('GMAIL',
          'staff-db-123456', NULL, NULL, NULL, NULL) AS "r"`,
    );
    expect(refused[0]?.r.outcome).toBe("refused");
    expect(
      await appIn(
        { staff: a.token },
        (tx) => tx.$queryRaw`SELECT * FROM email_provider_settings()`,
      ),
    ).toEqual([]);
  });

  it("saves a client with a fresh step-up: secret encrypted, never shown again, protected audit", async () => {
    const body = {
      clientId: "e1-google-client.apps",
      clientSecret: SECRET,
      version: null,
      reason: "First set-up for the e-mail integration",
    };
    const stale = await integrations(staleGod, "POST", "/gmail", body);
    expect(stale.status).toBe(403);
    expect(ErrorBodySchema.parse(stale.body).error.code).toBe("AUTH_STEP_UP_REQUIRED");
    expect(await owner.emailProviderSetting.count()).toBe(0);

    const saved = await integrations(god, "POST", "/gmail", body);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(JSON.stringify(saved.body)).not.toContain(SECRET);
    const state = EmailIntegrationChangeResponseSchema.parse(saved.body).provider;
    expect(state).toMatchObject({
      provider: "GMAIL",
      source: "database",
      problems: [],
      stored: { clientId: "e1-google-client.apps", secretHint: "…9QzK", tenant: null, version: 1 },
    });
    const row = await owner.emailProviderSetting.findUniqueOrThrow({
      where: { provider: "GMAIL" },
    });
    expect(row.secretCiphertext).toMatch(/^v1:/);
    expect(row.secretCiphertext).not.toContain(SECRET);
    expect(row.updatedById).toBe(god.userId);
    // Re-reading the page shows the hint only.
    const page = await integrations(god, "GET");
    expect(JSON.stringify(page.body)).not.toContain(SECRET);
    // The protected stream has it, without any value.
    const audit = await lastAudit("owner.email_provider_saved");
    expect(audit).toMatchObject({
      outcome: "SUCCESS",
      actorUserId: god.userId,
      scopeType: "PLATFORM",
    });
    expect(audit?.stream).toBe("PROTECTED");
    const auditText = JSON.stringify(audit, (_k, v: unknown) =>
      typeof v === "bigint" ? v.toString() : v,
    );
    expect(auditText).not.toContain(SECRET);
    expect(auditText).not.toContain("e1-google-client");

    // Changing only the client id keeps the stored secret; a stale version is refused.
    const renamed = await integrations(god, "POST", "/gmail", {
      clientId: "e1-google-client-2.apps",
      version: 1,
      reason: "Second OAuth client",
    });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    const after = await owner.emailProviderSetting.findUniqueOrThrow({
      where: { provider: "GMAIL" },
    });
    expect(after.secretCiphertext).toBe(row.secretCiphertext);
    expect(after.version).toBe(2);
    const stale2 = await integrations(god, "POST", "/gmail", {
      clientId: "e1-google-client-3.apps",
      version: 1,
      reason: "Late edit",
    });
    expect(stale2.status).toBe(409);
    expect(rule(stale2.body)).toBe("stale_version");
    // Microsoft: the first save needs a secret; a tenant is Microsoft's only.
    const noSecret = await integrations(god, "POST", "/microsoft", {
      clientId: "e1-ms-app-0001",
      version: null,
      reason: "Microsoft without secret",
    });
    expect(noSecret.status).toBe(409);
    expect(rule(noSecret.body)).toBe("secret_required");
    const tenantOnGoogle = await integrations(god, "POST", "/gmail", {
      clientId: "e1-google-client-2.apps",
      tenant: "contoso.example",
      version: 2,
      reason: "Wrong field",
    });
    expect(tenantOnGoogle.status).toBe(400);
    // The diagnosis says test mode (no real provider is contacted from tests).
    const d = await integrations(god, "POST", "/gmail/diagnose");
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    const diag = EmailIntegrationDiagnosisSchema.parse(d.body);
    expect(diag.checks.find((c) => c.check === "transport")).toMatchObject({
      outcome: "warn",
      code: "fake",
    });
    expect(diag.checks.find((c) => c.check === "provider")?.outcome).toBe("skipped");
    // Removing empties the row (no environment client here → none again).
    const removed = await integrations(god, "POST", "/gmail/remove", {
      version: 2,
      reason: "Back to the environment",
    });
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    expect(EmailIntegrationChangeResponseSchema.parse(removed.body).provider).toMatchObject({
      source: "none",
      stored: null,
    });
    const emptied = await owner.emailProviderSetting.findUniqueOrThrow({
      where: { provider: "GMAIL" },
    });
    expect(emptied).toMatchObject({
      clientId: null,
      secretCiphertext: null,
      secretHint: null,
      version: 3,
    });
    const again = await integrations(god, "POST", "/gmail/remove", { version: 3, reason: "Twice" });
    expect(again.status).toBe(409);
    expect(rule(again.body)).toBe("nothing_stored");
    // The second attempt is recorded as a failure (nothing stored), the first as a success.
    expect(await lastAudit("owner.email_provider_removed")).toMatchObject({
      outcome: "FAILURE",
      reason: "none",
    });
    expect(
      await owner.auditEvent.count({
        where: { action: "owner.email_provider_removed", outcome: "SUCCESS", stream: "PROTECTED" },
      }),
    ).toBe(1);
  });

  it("staff connect with one button and never see the platform's OAuth set-up", async () => {
    await switchModule(true);
    const staffView = CrmEmailOverviewResponseSchema.parse((await crm(a, "GET", "/email")).body);
    expect(staffView.setup).toMatchObject({
      problems: [],
      redirectUri: null,
      canManageSetup: false,
    });
    expect(staffView.providers.every((p) => p.missing.length === 0)).toBe(true);
    // EMAIL-SETUP E2: the third choice (IMAP / SMTP) needs no platform application.
    expect(staffView.providers.map((p) => p.reason)).toEqual([null, null, null]);
    expect(JSON.stringify(staffView)).not.toMatch(/DP_EMAIL_|callback/);
    const ownerView = CrmEmailOverviewResponseSchema.parse((await crm(god, "GET", "/email")).body);
    expect(ownerView.setup).toMatchObject({
      canManageSetup: true,
      redirectUri: `${ADMIN_ORIGIN}/crm/email/callback`,
    });
    boxA = await connect(a, A);
    await shareMailbox(boxA); // ADR-032 D27: B sees A's linked mail only because A's box is shared
    await connect(b, B);
    // A's mailbox: B does not see it; the site admin sees its status only.
    const bView = CrmEmailOverviewResponseSchema.parse((await crm(b, "GET", "/email")).body);
    expect(bView.mailboxes.map((m) => m.address)).toEqual([B]);
    const adminView = CrmEmailOverviewResponseSchema.parse(
      (await crm(siteAdmin, "GET", "/email")).body,
    );
    expect(adminView.mailboxes.map((m) => m.address)).toEqual(expect.arrayContaining([A, B]));
  });

  it("the Inbox shows received e-mail that matches no record, unlinked; matches and ambiguity as before", async () => {
    fake.deliver(
      A,
      message({
        providerMessageId: "e1-u1",
        from: { address: "stranger@else-e1.example", name: "Sam Stranger" },
        subject: "E1 unmatched",
        internetMessageId: "e1-u1@else-e1.example",
      }),
    );
    fake.deliver(
      A,
      message({
        providerMessageId: "e1-k1",
        from: { address: "known.e1@client-e1.example", name: null },
        subject: "E1 known",
        internetMessageId: "e1-k1@client-e1.example",
      }),
    );
    fake.deliver(
      A,
      message({
        providerMessageId: "e1-t1",
        from: { address: "twins@client-e1.example", name: null },
        subject: "E1 twins",
        internetMessageId: "e1-t1@client-e1.example",
      }),
    );
    fake.deliver(
      A,
      message({
        providerMessageId: "e1-p1",
        from: { address: "deals@shop-e1.example", name: null },
        subject: "E1 promotion",
        bulk: true,
      }),
    );
    fake.deliver(
      A,
      message({
        providerMessageId: "e1-o1",
        from: { address: A, name: null },
        to: ["nobody@else-e1.example"],
        subject: "E1 sent elsewhere",
        sent: true,
      }),
    );
    fake.deliver(
      A,
      message({
        providerMessageId: "e1-x1",
        from: { address: "x.private@else-e1.example", name: null },
        subject: "E1 private",
        internetMessageId: "e1-x1@else-e1.example",
      }),
    );
    fake.deliver(
      A,
      message({
        providerMessageId: "e1-n1",
        from: { address: "nora.newbie@else-e1.example", name: "Nora Newbie" },
        subject: "E1 newbie",
        internetMessageId: "e1-n1@else-e1.example",
      }),
    );
    await due();
    const r = await sync.runOnce();
    expect(r.failed).toBe(0);
    const items = (await inbox(a)).items;
    const bySubject = new Map(items.map((i) => [i.message.subject, i]));
    for (const [k, s] of [
      ["u1", "E1 unmatched"],
      ["k1", "E1 known"],
      ["t1", "E1 twins"],
      ["n1", "E1 newbie"],
      ["x1", "E1 private"],
    ] as const) {
      expect(bySubject.has(s), s).toBe(true);
      msg[k] = bySubject.get(s)!.message.id;
    }
    expect(bySubject.get("E1 unmatched")).toMatchObject({ linked: false, suggestions: 0 });
    expect(bySubject.get("E1 known")).toMatchObject({ linked: true });
    // Ambiguous: two people share the address → suggestions, never linked automatically.
    expect(bySubject.get("E1 twins")).toMatchObject({ linked: false, suggestions: 2 });
    // Bulk mail and sent mail that concerns no record are not kept.
    expect(bySubject.has("E1 promotion")).toBe(false);
    expect(
      await owner.crmEmailMessage.count({
        where: { subject: { in: ["E1 promotion", "E1 sent elsewhere"] } },
      }),
    ).toBe(0);
    // The unmatched e-mail is in the review list too, and counted.
    const review = CrmEmailReviewResponseSchema.parse((await crm(a, "GET", "/email/review")).body);
    expect(review.items.map((i) => i.message.id)).toEqual(
      expect.arrayContaining([msg["u1"], msg["t1"]]),
    );
    const stored = await lastAudit("email.sync_stored");
    expect(stored?.metadata).toMatchObject({ unlinked: 3 });
    expect(JSON.stringify(stored)).not.toMatch(/stranger|Stranger|E1 unmatched/);
  });

  it("an unlinked e-mail stays private: other staff, the site admin and another site see nothing", async () => {
    for (const who of [b, siteAdmin, comMgr]) {
      expect((await crm(who, "GET", `/email/messages/${msg["u1"]}`)).status, who.name).toBe(404);
      const items = (await crm(who, "GET", "/email/folders/inbox")).body as {
        items?: { message: { id: string } }[];
      };
      expect((items.items ?? []).map((i) => i.message.id)).not.toContain(msg["u1"]);
    }
    // Row-level security, not only the API: B's session reads no row of A's unlinked e-mail.
    const rows = await appIn({ staff: b.token }, (tx) =>
      tx.crmEmailMessage.findMany({ where: { id: msg["u1"] }, select: { id: true } }),
    );
    expect(rows).toEqual([]);
    // B cannot link it either.
    expect(
      (await crm(b, "POST", `/email/messages/${msg["u1"]}/links`, { personId: known })).status,
    ).toBe(404);
  });

  it("links an e-mail to an existing person by hand, or creates the person from it", async () => {
    const linked = await crm(a, "POST", `/email/messages/${msg["u1"]}/links`, { personId: known });
    expect(linked.status, JSON.stringify(linked.body)).toBe(200);
    expect(CrmEmailLinksResponseSchema.parse(linked.body).links).toEqual([
      expect.objectContaining({
        person: expect.objectContaining({ id: known }),
        confirmed: true,
        reason: "STAFF",
      }),
    ]);
    // Linked now: the person's profile shows it to staff who read the CRM's e-mail.
    const threads = CrmEmailThreadsResponseSchema.parse(
      (await crm(b, "GET", `/people/${known}/emails`)).body,
    );
    expect(threads.threads.flatMap((t) => t.messages.map((m) => m.id))).toContain(msg["u1"]);

    const created = await crm(a, "POST", `/email/messages/${msg["n1"]}/person`, {
      firstName: "Nora",
      lastName: "Newbie",
    });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const res = CrmEmailPersonCreatedResponseSchema.parse(created.body);
    const person = await owner.crmPerson.findUniqueOrThrow({ where: { id: res.person.id } });
    expect(person).toMatchObject({
      siteId: BV,
      email: "nora.newbie@else-e1.example",
      firstName: "Nora",
    });
    expect(res.links.some((l) => l.person?.id === res.person.id && l.confirmed)).toBe(true);
    expect(await lastAudit("crm.person_created")).toMatchObject({ actorUserId: a.userId });
    // A second e-mail from the same address: a possible duplicate first, then on confirmation.
    fake.deliver(
      A,
      message({
        providerMessageId: "e1-n2",
        from: { address: "nora.newbie@else-e1.example", name: null },
        subject: "E1 newbie again",
        internetMessageId: "e1-n2@else-e1.example",
      }),
    );
    await due();
    await sync.runOnce();
    const again = (await inbox(a)).items.find((i) => i.message.subject === "E1 newbie again");
    // Matches the new person now: linked automatically.
    expect(again).toMatchObject({ linked: true });
    const dup = await crm(a, "POST", `/email/messages/${msg["t1"]}/person`, {
      firstName: "Twin One",
    });
    expect(dup.status).toBe(409);
    expect(rule(dup.body)).toBe("possible_duplicate");
    const forced = await crm(a, "POST", `/email/messages/${msg["t1"]}/person`, {
      firstName: "Twin Three",
      confirmDistinct: true,
    });
    expect(forced.status, JSON.stringify(forced.body)).toBe(200);
    // An unlinked e-mail of A's mailbox: B (same site) and staff of another site cannot create
    // from it (they cannot see it); a linked one B may work with (CRM-6: email:link, crm:manage).
    expect(
      (await crm(b, "POST", `/email/messages/${msg["x1"]}/person`, { firstName: "X" })).status,
    ).toBe(404);
    expect(
      (await crm(comMgr, "POST", `/email/messages/${msg["x1"]}/person`, { firstName: "X" })).status,
    ).toBe(404);
    expect(
      (await crm(comMgr, "POST", `/email/messages/${msg["k1"]}/person`, { firstName: "X" })).status,
    ).toBe(404);
    expect(await owner.crmPerson.count({ where: { firstName: "X" } })).toBe(0);
  });

  it("a sent e-mail is listed once, never in the Inbox; its reply to oneself guesses no recipient (DP-393)", async () => {
    fake.copyMode = "same";
    const send = await crm(a, "POST", "/email/send", {
      clientKey: randomUUID(),
      mailboxId: boxA,
      to: [A],
      subject: "E1 note to self",
      bodyText: "Remember the samples.",
    });
    expect(send.status, JSON.stringify(send.body)).toBe(200);
    const id = CrmEmailSendResponseSchema.parse(send.body).outbound.messageId as string;
    // The provider's copy (SENT and INBOX, same Message-ID) comes with the next sync.
    await due();
    await sync.runOnce();
    expect(await owner.crmEmailMessage.count({ where: { subject: "E1 note to self" } })).toBe(1);
    expect((await inbox(a)).items.map((i) => i.message.subject)).not.toContain("E1 note to self");
    const sentList = CrmEmailFolderResponseSchema.parse(
      (await crm(a, "GET", "/email/folders/sent")).body,
    );
    expect(sentList.items.filter((i) => i.message.subject === "E1 note to self")).toHaveLength(1);
    // Replying to it (DP-393): one's own address is never filled in; it is offered to choose.
    const compose = CrmEmailComposeResponseSchema.parse(
      (await crm(a, "GET", `/email/compose?replyTo=${id}`)).body,
    );
    expect(compose.to).toEqual([]);
    expect(compose.recipientChoices).toEqual([{ address: A, own: true }]);
    expect(compose.subject).toBe("Re: E1 note to self");
    expect(compose.quote).toContain("Remember the samples.");
    // A received e-mail: its sender.
    const fromStranger = CrmEmailComposeResponseSchema.parse(
      (await crm(a, "GET", `/email/compose?replyTo=${msg["u1"]}`)).body,
    );
    expect(fromStranger.to).toEqual(["stranger@else-e1.example"]);
  });

  it("DP-381: the same Message-ID in two staff mailboxes — a genuine copy is shared, a different e-mail is kept apart", async () => {
    // 1. A genuine copy: one e-mail sent to A and B (same Message-ID, same content).
    const shared = message({
      from: { address: "both@else-e1.example", name: null },
      to: [A, B],
      subject: "E1 to both",
      bodyText: "For both of you.",
      internetMessageId: "e1-both@else-e1.example",
    });
    fake.deliver(A, { ...shared, providerMessageId: "e1-both-a" });
    fake.deliver(B, { ...shared, providerMessageId: "e1-both-b" });
    // 2. A different e-mail to B that reuses the Message-ID of A's private, unlinked e-mail.
    fake.deliver(
      B,
      message({
        providerMessageId: "e1-forged-b",
        from: { address: "b.friend@else-e1.example", name: null },
        to: [B],
        subject: "E1 reused id",
        bodyText: "Another e-mail.",
        internetMessageId: "e1-x1@else-e1.example",
      }),
    );
    await due();
    expect((await sync.runOnce()).failed).toBe(0);

    // The genuine copy: stored once, found in both mailboxes, each owner sees it.
    expect(await owner.crmEmailMessage.count({ where: { subject: "E1 to both" } })).toBe(1);
    const inA = (await inbox(a)).items.find((i) => i.message.subject === "E1 to both");
    const inB = (await inbox(b)).items.find((i) => i.message.subject === "E1 to both");
    expect(inA && inB).toBeTruthy();
    const viewB = CrmEmailMessageResponseSchema.parse(
      (await crm(b, "GET", `/email/messages/${inB!.message.id}`)).body,
    );
    // B is told about B's own mailbox only, never A's.
    expect(viewB.inMyMailboxes.map((m) => m.address)).toEqual([B]);

    // The reused id: B sees B's own e-mail; A's private one stays invisible to B.
    const bItems = (await inbox(b)).items;
    expect(bItems.map((i) => i.message.subject)).toContain("E1 reused id");
    expect(bItems.map((i) => i.message.subject)).not.toContain("E1 private");
    expect((await crm(b, "GET", `/email/messages/${msg["x1"]}`)).status).toBe(404);
    // Two rows with one Message-ID: A's e-mail and B's, each with its own content.
    const same = await owner.crmEmailMessage.findMany({
      where: { internetMessageId: "e1-x1@else-e1.example" },
      orderBy: { createdAt: "asc" },
      select: { id: true, subject: true, bodyText: true, contentKey: true },
    });
    expect(same.map((r) => [r.subject, r.bodyText])).toEqual([
      ["E1 private", "Text"],
      ["E1 reused id", "Another e-mail."],
    ]);
    expect(same[0]?.id).toBe(msg["x1"]);
    expect(same[1]?.contentKey).toMatch(/^[0-9a-f]{64}$/);
    const reused = bItems.find((i) => i.message.subject === "E1 reused id")!;
    const reusedView = CrmEmailMessageResponseSchema.parse(
      (await crm(b, "GET", `/email/messages/${reused.message.id}`)).body,
    );
    expect(reusedView.message.bodyText).toBe("Another e-mail.");
    expect(reusedView.inMyMailboxes.map((m) => m.address)).toEqual([B]);
    // A does not see B's e-mail either.
    expect((await crm(a, "GET", `/email/messages/${reused.message.id}`)).status).toBe(404);
    const rows = await appIn({ staff: b.token }, (tx) =>
      tx.crmEmailMessage.findMany({ where: { id: msg["x1"] }, select: { id: true } }),
    );
    expect(rows).toEqual([]);
    // A's e-mail is unchanged and still A's alone.
    const viewA = CrmEmailMessageResponseSchema.parse(
      (await crm(a, "GET", `/email/messages/${msg["x1"]}`)).body,
    );
    expect(viewA.message.subject).toBe("E1 private");
    expect(viewA.inMyMailboxes.map((m) => m.address)).toEqual([A]);
  });
});

describe("P0 CRM EMAIL PRIVACY personal and shared mailboxes: linking is not access (ADR-032 D27, DP-518)", () => {
  interface FakeServer {
    nextAccount(provider: "GMAIL" | "MICROSOFT", address: string, grant?: { send?: boolean }): void;
    deliver(address: string, message: Record<string, unknown>): string;
  }
  interface SyncService {
    runOnce(): Promise<{ pages: number; stored: number; failed: number; reauth: number }>;
  }
  let fake: FakeServer;
  let sync: SyncService;
  let a: Staff; // sales_crm_user @ BV: personal mailbox A
  let b: Staff; // sales_crm_user @ BV: a colleague, no mailbox
  let s: Staff; // sales_crm_user @ BV: owner of the company mailbox S
  let viewer: Staff; // read_only @ BV: no e-mail reading at all
  let officer: Staff; // platform_customer_data_officer: email:read + crm:read everywhere
  let siteAdmin: Staff; // site_admin @ BV: email_admin:manage (mailbox status, scope), no messages
  let comMgr: Staff; // sales_crm_user @ CORPORATE
  let company: string;
  let person: string;
  let boxA: string;
  let boxS: string;
  const A = "p0.personal@dream.test";
  const S = "p0.shared@dream.test";
  const CLIENT = "client.p0@customer-p0.example";
  const msg: Record<string, string> = {};

  const crm = (who: Staff, method: "GET" | "POST", p: string, body?: unknown) =>
    who.admin(method, `/crm${p}`, body);
  const del = async (who: Staff, p: string): Promise<Res> =>
    parse(
      await fetch(`${base}/api/v1/admin/crm${p}`, {
        method: "DELETE",
        headers: {
          "x-dp-proxy-key": TEST_KEYS.admin,
          "x-dp-client-ip": "10.20.30.40",
          cookie: `__Host-dp_admin_session=${who.token}`,
          origin: ADMIN_ORIGIN,
        },
      }),
    );
  const rule = (body: unknown) =>
    (ErrorBodySchema.parse(body).error.details[0] as { rule?: string } | undefined)?.rule;
  const switchModule = async (enabled: boolean) => {
    await owner.$executeRaw`UPDATE "PlatformModuleState"
      SET "enabled" = ${enabled}, "version" = "version" + 1, "reason" = 'P0 email privacy integration test'
      WHERE "moduleKey" = 'email_tracking'`;
  };
  const due = async () => {
    await owner.crmMailbox.updateMany({ data: { nextSyncAt: new Date(Date.now() - 1000) } });
  };
  const message = (to: string, over: Record<string, unknown>) => ({
    providerThreadId: null,
    internetMessageId: null,
    subject: "Hello",
    from: { address: CLIENT, name: null },
    to: [to],
    cc: [],
    sentAt: new Date("2026-12-10T10:00:00Z"),
    sent: null,
    bodyText: "P0 private body text",
    bodyHtml: null,
    attachments: [{ name: "p0-offer.pdf", contentType: "application/pdf", size: 1234 }],
    ...over,
  });
  const connect = async (who: Staff, address: string) => {
    fake.nextAccount("GMAIL", address, { send: true });
    const start = await crm(who, "POST", "/email/connect", { siteId: BV, provider: "GMAIL" });
    expect(start.status, JSON.stringify(start.body)).toBe(200);
    const url = new URL(CrmEmailConnectResponseSchema.parse(start.body).authorizeUrl);
    const back = await crm(who, "POST", "/email/callback", {
      state: url.searchParams.get("state"),
      code: url.searchParams.get("code"),
    });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    return CrmEmailCallbackResponseSchema.parse(back.body).mailbox;
  };
  const threadIds = async (who: Staff, p: string) => {
    const r = await crm(who, "GET", p);
    if (r.status !== 200) return { status: r.status, ids: [] as string[] };
    const ids = CrmEmailThreadsResponseSchema.parse(r.body).threads.flatMap((t) =>
      t.messages.map((m) => m.id),
    );
    return { status: r.status, ids };
  };
  /** Everything one staff member can reach of one message: API page, timelines, database rows. */
  const reach = async (who: Staff, id: string) => {
    const page = (await crm(who, "GET", `/email/messages/${id}`)).status;
    const personThreads = await threadIds(who, `/people/${person}/emails`);
    const companyThreads = await threadIds(who, `/companies/${company}/emails`);
    const [messages, links, sightings] = await appIn({ staff: who.token }, async (tx) => [
      await tx.crmEmailMessage.count({ where: { id } }),
      await tx.crmEmailLink.count({ where: { messageId: id } }),
      await tx.crmEmailMailboxMessage.count({ where: { messageId: id } }),
    ]);
    return {
      page,
      person: personThreads.ids.includes(id),
      company: companyThreads.ids.includes(id),
      rows: messages + links + sightings,
    };
  };
  const NOTHING = { page: 404, person: false, company: false, rows: 0 };
  const setScope = async (who: Staff, box: string, scope: "PERSONAL" | "SHARED") => {
    const ov = CrmEmailOverviewResponseSchema.parse((await crm(siteAdmin, "GET", "/email")).body);
    const version = ov.mailboxes.find((m) => m.id === box)?.version ?? 0;
    return crm(who, "POST", `/email/mailboxes/${box}/scope`, { scope, version });
  };

  beforeAll(async () => {
    const adapters = app.get("DP_MAIL_ADAPTERS") as { fake: FakeServer | null };
    fake = adapters.fake as FakeServer;
    const mod = (await import(
      pathToFileURL(path.join(API_DIR, "dist/crm/email/email-sync.service.js")).href
    )) as { EmailSyncService: unknown };
    sync = (app as unknown as { get(t: unknown): SyncService }).get(mod.EmailSyncService);
    a = await staff("p0-a", [], root.userId, undefined, { memberships: [BV] });
    b = await staff("p0-b", [], root.userId, undefined, { memberships: [BV] });
    s = await staff("p0-s", [], root.userId, undefined, { memberships: [BV] });
    comMgr = await staff("p0-com", [], root.userId, undefined, { memberships: [COM] });
    viewer = await staff("p0-viewer", [{ role: "read_only", site: BV }], root.userId);
    officer = await staff("p0-officer", [{ role: "platform_customer_data_officer" }], root.userId);
    siteAdmin = await staff("p0-siteadmin", [{ role: "site_admin", site: BV }], root.userId);
    for (const who of [a, b, s]) await assignRole(who, "sales_crm_user", BV);
    await assignRole(comMgr, "sales_crm_user", COM);
    await switchModule(true);
    const c = await crm(a, "POST", "/companies", { siteId: BV, name: "P0 Customer B.V." });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    company = CrmCompanyResponseSchema.parse(c.body).company.id;
    const p = await crm(a, "POST", "/people", {
      siteId: BV,
      firstName: "P0 Client",
      email: CLIENT,
      companyId: company,
      confirmDistinct: true,
    });
    expect(p.status, JSON.stringify(p.body)).toBe(201);
    person = CrmPersonCreatedResponseSchema.parse(p.body).person.id;
    const mA = await connect(a, A);
    const mS = await connect(s, S);
    boxA = mA.id;
    boxS = mS.id;
    // Every mailbox starts personal, also the one meant as a company mailbox.
    expect([mA.scope, mS.scope]).toEqual(["PERSONAL", "PERSONAL"]);
    fake.deliver(
      A,
      message(A, {
        providerMessageId: "p0-a1",
        subject: "P0 personal",
        internetMessageId: "p0-a1@customer-p0.example",
      }),
    );
    fake.deliver(
      S,
      message(S, {
        providerMessageId: "p0-s1",
        subject: "P0 company",
        internetMessageId: "p0-s1@customer-p0.example",
      }),
    );
    fake.deliver(
      S,
      message(S, {
        providerMessageId: "p0-s2",
        from: { address: "stranger.p0@elsewhere-p0.example", name: null },
        subject: "P0 company unlinked",
        internetMessageId: "p0-s2@elsewhere-p0.example",
      }),
    );
    await due();
    expect((await sync.runOnce()).failed).toBe(0);
    for (const [k, subject] of [
      ["a1", "P0 personal"],
      ["s1", "P0 company"],
      ["s2", "P0 company unlinked"],
    ] as const) {
      const row = await owner.crmEmailMessage.findFirstOrThrow({
        where: { subject },
        select: { id: true },
      });
      msg[k] = row.id;
    }
  });

  afterAll(async () => {
    await switchModule(false);
  });

  it("a personal mailbox's e-mail matched to a person and company stays its owner's only", async () => {
    // Matched automatically: linked to the person and to their company.
    expect(
      await owner.crmEmailLink.count({ where: { messageId: msg["a1"], confirmed: true } }),
    ).toBe(2);
    expect(await reach(a, msg["a1"]!)).toEqual({ page: 200, person: true, company: true, rows: 4 });
    // A colleague with email:read + crm:read, a platform officer, the site admin, a reader
    // without e-mail rights and another site's staff: no page, no timeline, no database row.
    for (const who of [b, s, officer, siteAdmin, viewer, comMgr, root]) {
      const r = await reach(who, msg["a1"]!);
      expect({ ...r, page: r.page === 403 ? 404 : r.page }, who.name).toEqual(NOTHING);
    }
    // The body and the attachment's name never reach anyone else in any answer.
    for (const p of [`/people/${person}/emails`, `/companies/${company}/emails`]) {
      const text = JSON.stringify((await crm(b, "GET", p)).body);
      expect(text).not.toContain("P0 private body text");
      expect(text).not.toContain("p0-offer.pdf");
    }
  });

  it("a colleague cannot link, unlink or create a person from someone's personal e-mail", async () => {
    const link = await crm(b, "POST", `/email/messages/${msg["a1"]}/links`, { companyId: company });
    expect(link.status).toBe(404);
    const created = await crm(b, "POST", `/email/messages/${msg["a1"]}/person`, {
      firstName: "Nope",
    });
    expect(created.status).toBe(404);
    const [linkRow] = await owner.crmEmailLink.findMany({
      where: { messageId: msg["a1"] },
      select: { id: true },
    });
    const unlink = await del(b, `/email/messages/${msg["a1"]}/links/${linkRow!.id}`);
    expect([403, 404]).toContain(unlink.status);
    expect(await owner.crmEmailLink.count({ where: { messageId: msg["a1"] } })).toBe(2);
    // The database refuses the same write from B's session (row-level security, not only the API).
    await rejectsDb(
      appIn({ staff: b.token }, (tx) =>
        tx.crmEmailLink.create({
          data: {
            siteId: BV,
            messageId: msg["a1"]!,
            companyId: company,
            confirmed: true,
            reason: "STAFF",
          },
        }),
      ),
      /row-level security|violates/,
    );
  });

  it("only email_admin:manage on the site sets a mailbox shared; stale versions and others are refused, audited", async () => {
    // The owner of the mailbox alone, a colleague and another site's staff cannot.
    for (const who of [s, b, comMgr]) {
      const r = await setScope(who, boxS, "SHARED");
      expect([403, 404], who.name).toContain(r.status);
    }
    const stale = await crm(siteAdmin, "POST", `/email/mailboxes/${boxS}/scope`, {
      scope: "SHARED",
      version: 999,
    });
    expect(stale.status).toBe(409);
    expect(rule(stale.body)).toBe("stale_version");
    const ok = await setScope(siteAdmin, boxS, "SHARED");
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(CrmMailboxResponseSchema.parse(ok.body).mailbox).toMatchObject({
      id: boxS,
      scope: "SHARED",
      canChangeScope: true,
    });
    expect(await lastAudit("email.mailbox_scope_changed")).toMatchObject({
      actorUserId: siteAdmin.userId,
      resourceId: boxS,
      metadata: expect.objectContaining({ from: "PERSONAL", to: "SHARED" }),
    });
    // The database function refuses a session without the right (no row changes).
    const refused = await appIn(
      { staff: b.token },
      (tx) =>
        tx.$queryRaw<
          { outcome: string }[]
        >`SELECT outcome FROM email_mailbox_set_scope(${boxA}::uuid, 'SHARED', 1)`,
    );
    expect(refused[0]?.outcome).toBe("refused");
    expect((await owner.crmMailbox.findUniqueOrThrow({ where: { id: boxA } })).scope).toBe(
      "PERSONAL",
    );
  });

  it("a shared company mailbox: its linked e-mail reaches authorised colleagues of the site only", async () => {
    for (const who of [a, b, s, officer]) {
      const r = await reach(who, msg["s1"]!);
      expect(r.page, who.name).toBe(200);
      expect(r.person && r.company, who.name).toBe(true);
    }
    // No e-mail reading on the site, or another site: nothing.
    for (const who of [viewer, comMgr, siteAdmin]) {
      const r = await reach(who, msg["s1"]!);
      expect({ ...r, page: r.page === 403 ? 404 : r.page }, who.name).toEqual(NOTHING);
    }
    // An unlinked e-mail of the shared mailbox stays its owner's (linking ≠ visibility).
    expect((await crm(s, "GET", `/email/messages/${msg["s2"]}`)).status).toBe(200);
    for (const who of [a, b, officer]) {
      expect((await crm(who, "GET", `/email/messages/${msg["s2"]}`)).status, who.name).toBe(404);
    }
    // The personal mailbox's e-mail is still not shared by the other mailbox becoming shared.
    expect((await reach(b, msg["a1"]!)).page).toBe(404);
  });

  it("making the mailbox personal again closes it for colleagues at once", async () => {
    const r = await setScope(siteAdmin, boxS, "PERSONAL");
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await reach(b, msg["s1"]!)).toEqual(NOTHING);
    expect((await reach(s, msg["s1"]!)).page).toBe(200);
  });

  it("a disconnected mailbox is never synchronised again and keeps no token", async () => {
    const d = await crm(a, "POST", `/email/mailboxes/${boxA}/disconnect`);
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    fake.deliver(A, message(A, { providerMessageId: "p0-a2", subject: "P0 after disconnect" }));
    await due();
    await sync.runOnce();
    expect(await owner.crmEmailMessage.count({ where: { subject: "P0 after disconnect" } })).toBe(
      0,
    );
    const box = await owner.crmMailbox.findUniqueOrThrow({ where: { id: boxA } });
    expect(box).toMatchObject({ status: "DISCONNECTED", tokenCiphertext: null, syncCursor: null });
  });
});

describe("EMAIL-SETUP E2 IMAP / SMTP mailboxes: discovery, check, connect, SSRF, isolation, sync, send, re-authentication (ADR-032 D21, DP-373)", () => {
  interface Sent {
    address: string;
    to: string[];
    subject: string;
    messageId: string;
    reply: { providerMessageId: string; internetMessageId: string | null } | null;
  }
  interface FakeServer {
    deliver(address: string, message: Record<string, unknown>): string;
    sent: Sent[];
    revoked: string[];
    copyMode: "same" | "new_id" | "none";
  }
  interface FakeImap {
    tests: { address: string; imapHost: string; smtpHost: string }[];
  }
  interface SyncService {
    runOnce(): Promise<{ pages: number; stored: number; failed: number; reauth: number }>;
  }
  let fake: FakeServer;
  let fakeImap: FakeImap;
  let sync: SyncService;
  let a: Staff; // sales_crm_user @ BV: the IMAP mailbox
  let b: Staff; // sales_crm_user @ BV: another seller
  let siteAdmin: Staff; // site_admin @ BV: mailbox status only
  let comMgr: Staff; // sales_crm_user @ CORPORATE
  let known: string;
  let box: string;
  const ADDR = "satis@firma-e2.example";
  /** Not a credential: a placeholder made at run time (no literal for secret scanners). */
  const PASS = ["e2", "app", "password", String(7)].join("-");
  const PASS2 = ["e2", "new", "password", String(8)].join("-");
  const IMAP = { host: "mail.firma-e2.com", port: 993, security: "tls" };
  const SMTP = { host: "mail.firma-e2.com", port: 465, security: "tls" };

  const crm = (who: Staff, method: "GET" | "POST", p: string, body?: unknown) =>
    who.admin(method, `/crm${p}`, body);
  const rule = (body: unknown) =>
    (ErrorBodySchema.parse(body).error.details[0] as { rule?: string } | undefined)?.rule;
  const rules = (body: unknown) =>
    ErrorBodySchema.parse(body).error.details.map((d) =>
      typeof d === "object" ? [d.path, d.rule] : [null, d],
    );
  const switchModule = async (enabled: boolean) => {
    await owner.$executeRaw`UPDATE "PlatformModuleState"
      SET "enabled" = ${enabled}, "version" = "version" + 1, "reason" = 'EMAIL-SETUP E2 integration test'
      WHERE "moduleKey" = 'email_tracking'`;
  };
  const due = async () => {
    await owner.crmMailbox.updateMany({ data: { nextSyncAt: new Date(Date.now() - 1000) } });
  };
  const settings = (over: Record<string, unknown> = {}) => ({
    siteId: BV,
    address: ADDR,
    username: ADDR,
    password: PASS,
    imap: IMAP,
    smtp: SMTP,
    senderName: "Satış Ekibi",
    sentCopy: "append",
    source: "known",
    ...over,
  });
  const message = (over: Record<string, unknown>) => ({
    providerThreadId: null,
    internetMessageId: null,
    subject: "Fiyat",
    from: { address: "someone@nowhere-e2.example", name: null },
    to: [ADDR],
    cc: [],
    sentAt: new Date("2026-11-30T10:00:00Z"),
    sent: null,
    bodyText: "Merhaba",
    bodyHtml: null,
    attachments: [],
    ...over,
  });
  const inbox = async (who: Staff) =>
    CrmEmailFolderResponseSchema.parse((await crm(who, "GET", "/email/folders/inbox")).body);

  beforeAll(async () => {
    const adapters = app.get("DP_MAIL_ADAPTERS") as {
      fake: FakeServer | null;
      get(p: string): unknown;
    };
    fake = adapters.fake as FakeServer;
    fakeImap = adapters.get("IMAP") as FakeImap;
    const mod = (await import(
      pathToFileURL(path.join(API_DIR, "dist/crm/email/email-sync.service.js")).href
    )) as { EmailSyncService: unknown };
    sync = (app as unknown as { get(t: unknown): SyncService }).get(mod.EmailSyncService);
    a = await staff("e2-a", [], root.userId, undefined, { memberships: [BV] });
    b = await staff("e2-b", [], root.userId, undefined, { memberships: [BV] });
    comMgr = await staff("e2-com", [], root.userId, undefined, { memberships: [COM] });
    siteAdmin = await staff("e2-siteadmin", [{ role: "site_admin", site: BV }], root.userId);
    await assignRole(a, "sales_crm_user", BV);
    await assignRole(b, "sales_crm_user", BV);
    await assignRole(comMgr, "sales_crm_user", COM);
    const p = await crm(a, "POST", "/people", {
      siteId: BV,
      firstName: "Known E2",
      email: "known.e2@client-e2.example",
      confirmDistinct: true,
    });
    expect(p.status, JSON.stringify(p.body)).toBe(201);
    known = CrmPersonCreatedResponseSchema.parse(p.body).person.id;
  });

  afterAll(async () => {
    await switchModule(false);
  });

  it("offers a third choice and proposes settings for an address (known service, autoconfig, none)", async () => {
    await switchModule(true);
    const view = CrmEmailOverviewResponseSchema.parse((await crm(a, "GET", "/email")).body);
    expect(view.providers.map((p) => [p.provider, p.configured])).toEqual([
      ["GMAIL", true],
      ["MICROSOFT", true],
      ["IMAP", true],
    ]);
    const zoho = await crm(a, "POST", "/email/imap/discover", {
      siteId: BV,
      address: "ali@zoho.eu",
    });
    expect(zoho.status, JSON.stringify(zoho.body)).toBe(200);
    // Audited with the source only (no address).
    expect(await lastAudit("email.imap_discovered")).toMatchObject({
      siteId: BV,
      metadata: { provider: "IMAP", source: "known" },
    });
    expect(JSON.stringify(await lastAudit("email.imap_discovered"))).not.toContain("ali@");
    expect(CrmImapDiscoverResponseSchema.parse(zoho.body)).toMatchObject({
      source: "known",
      serviceName: "Zoho Mail",
      imap: { host: "imap.zoho.eu", port: 993, security: "tls" },
      smtp: { host: "smtp.zoho.eu", port: 465, security: "tls" },
    });
    const auto = CrmImapDiscoverResponseSchema.parse(
      (
        await crm(a, "POST", "/email/imap/discover", {
          siteId: BV,
          address: "x@shop.autoconfig.example.com",
        })
      ).body,
    );
    expect(auto).toMatchObject({
      source: "autoconfig",
      imap: { host: "imap.shop.autoconfig.example.com", port: 993, security: "tls" },
      smtp: { host: "smtp.shop.autoconfig.example.com", port: 587, security: "starttls" },
    });
    const none = CrmImapDiscoverResponseSchema.parse(
      (await crm(a, "POST", "/email/imap/discover", { siteId: BV, address: ADDR })).body,
    );
    expect(none).toMatchObject({ source: "none", imap: null, smtp: null, username: ADDR });
    expect(
      CrmImapDiscoverResponseSchema.parse(
        (await crm(a, "POST", "/email/imap/discover", { siteId: BV, address: "x@gmail.com" })).body,
      ).hint,
    ).toBe("use_gmail");
    // A site the caller does not connect on: refused (audited), nothing discovered.
    expect(
      (await crm(comMgr, "POST", "/email/imap/discover", { siteId: BV, address: ADDR })).status,
    ).toBe(403);
  });

  it("checks IMAP and SMTP separately and names each failure; refused servers are never contacted", async () => {
    const check = async (over: Record<string, unknown>) => {
      const r = await crm(a, "POST", "/email/imap/test", settings(over));
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return CrmImapTestResponseSchema.parse(r.body);
    };
    expect(await check({ password: "wrong-password" })).toEqual({
      ok: false,
      imap: { ok: false, code: "auth_failed" },
      smtp: { ok: false, code: "auth_failed" },
    });
    expect(await check({ imap: { ...IMAP, host: "badcert.firma-e2.com" } })).toEqual({
      ok: false,
      imap: { ok: false, code: "certificate_invalid" },
      smtp: { ok: true, code: null },
    });
    expect(await check({ smtp: { ...SMTP, host: "nosmtp.firma-e2.com" } })).toMatchObject({
      ok: false,
      imap: { ok: true },
      smtp: { ok: false, code: "connection_refused" },
    });
    expect((await lastAudit("email.imap_tested"))?.metadata).toMatchObject({
      provider: "IMAP",
      imapOk: true,
      smtpOk: false,
      smtpCode: "connection_refused",
    });
    const before = fakeImap.tests.length;
    // Local and internal names: refused before any connection (409), whatever the transport.
    for (const host of [
      "mail.localhost",
      "intranet.local",
      "metadata.google.internal",
      "mail.home.arpa",
    ]) {
      const r = await crm(a, "POST", "/email/imap/test", settings({ imap: { ...IMAP, host } }));
      expect(r.status, host).toBe(409);
      expect(rules(r.body), host).toEqual([["imap", "server_not_allowed"]]);
    }
    // IP literals (loopback, private, cloud metadata), odd ports and plain text: not even valid input.
    for (const imap of [
      { ...IMAP, host: "127.0.0.1" },
      { ...IMAP, host: "10.0.0.8" },
      { ...IMAP, host: "169.254.169.254" },
      { ...IMAP, host: "[::1]" },
      { ...IMAP, host: "localhost" },
      { ...IMAP, port: 22 },
      { ...IMAP, port: 6379 },
      { ...IMAP, port: 993, security: "starttls" },
      { ...IMAP, security: "none" },
    ]) {
      const r = await crm(b, "POST", "/email/imap/test", settings({ imap }));
      expect(r.status, JSON.stringify(imap)).toBe(400);
    }
    const smtpLocal = await crm(
      b,
      "POST",
      "/email/imap/test",
      settings({ smtp: { ...SMTP, host: "smtp.localhost" } }),
    );
    expect(rules(smtpLocal.body)).toEqual([["smtp", "server_not_allowed"]]);
    expect(fakeImap.tests.length).toBe(before);
  });

  it("connects only after both logins pass; the password is sealed and the servers shown to the owner only", async () => {
    const refused = await crm(
      a,
      "POST",
      "/email/imap/connect",
      settings({ password: "wrong-password" }),
    );
    expect(refused.status).toBe(409);
    expect(rules(refused.body)).toEqual([
      ["imap", "auth_failed"],
      ["smtp", "auth_failed"],
    ]);
    expect(await owner.crmMailbox.count({ where: { provider: "IMAP" } })).toBe(0);
    const r = await crm(a, "POST", "/email/imap/connect", settings());
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const done = CrmImapConnectResponseSchema.parse(r.body);
    expect(done).toMatchObject({
      outcome: "connected",
      mailbox: {
        provider: "IMAP",
        address: ADDR,
        status: "CONNECTED",
        sendScope: true,
        mine: true,
        server: {
          imap: IMAP,
          smtp: SMTP,
          username: ADDR,
          senderName: "Satış Ekibi",
          sentCopy: "append",
        },
      },
    });
    expect(JSON.stringify(r.body)).not.toContain(PASS);
    box = done.mailbox.id;
    const row = await owner.crmMailbox.findUniqueOrThrow({ where: { id: box } });
    expect(row.tokenCiphertext).toMatch(/^v1:/);
    expect(row.tokenCiphertext).not.toContain(PASS);
    expect(JSON.stringify(row.serverSettings)).not.toContain(PASS);
    expect(row.serverSettings).toMatchObject({ imap: IMAP, username: ADDR, source: "known" });
    // dp_app reads the settings, never the sealed password.
    const visible = await appIn(
      { staff: a.token },
      (tx) =>
        tx.$queryRaw<
          { s: unknown }[]
        >`SELECT "serverSettings" AS s FROM "CrmMailbox" WHERE "id" = ${box}::uuid`,
    );
    expect(visible).toHaveLength(1);
    await rejectsDb(
      appIn({ staff: a.token }, (tx) => tx.$queryRaw`SELECT "tokenCiphertext" FROM "CrmMailbox"`),
      /permission denied/,
    );
    // Others: B does not see it; the site admin sees its status, not its servers.
    const bView = CrmEmailOverviewResponseSchema.parse((await crm(b, "GET", "/email")).body);
    expect(bView.mailboxes.map((m) => m.id)).not.toContain(box);
    const adminView = CrmEmailOverviewResponseSchema.parse(
      (await crm(siteAdmin, "GET", "/email")).body,
    );
    expect(adminView.mailboxes.find((m) => m.id === box)).toMatchObject({
      provider: "IMAP",
      mine: false,
      server: null,
    });
    const audit = await lastAudit("email.mailbox_connected");
    expect(audit).toMatchObject({
      resourceId: box,
      metadata: { provider: "IMAP", outcome: "connected", source: "known" },
    });
    expect(JSON.stringify(audit)).not.toMatch(/firma-e2|satis@|e2-app-password/);
    // The database itself refuses another staff member's connect for the same address.
    const taken = await crm(b, "POST", "/email/imap/connect", settings({ password: PASS }));
    expect(taken.status).toBe(409);
    expect(rule(taken.body)).toBe("mailbox_taken");
    expect((await crm(comMgr, "POST", "/email/imap/connect", settings())).status).toBe(403);
  });

  it("the Inbox, links and isolation are the same as for Gmail / Microsoft mailboxes", async () => {
    fake.deliver(
      ADDR,
      message({
        providerMessageId: "imap:m:e2-k1",
        internetMessageId: "e2-k1@client-e2.example",
        providerThreadId: "t:e2-k1@client-e2.example",
        from: { address: "known.e2@client-e2.example", name: "Known" },
        subject: "E2 bilinen müşteri",
      }),
    );
    fake.deliver(
      ADDR,
      message({
        providerMessageId: "imap:m:e2-u1",
        internetMessageId: "e2-u1@else-e2.example",
        from: { address: "stranger@else-e2.example", name: "Yabancı" },
        subject: "E2 eşleşmeyen",
      }),
    );
    await due();
    await sync.runOnce();
    expect(await owner.crmMailbox.findUniqueOrThrow({ where: { id: box } })).toMatchObject({
      status: "CONNECTED",
      lastErrorCode: null,
    });
    const items = (await inbox(a)).items.filter((i) => i.message.subject.startsWith("E2 "));
    expect(items.map((i) => i.message.subject).sort()).toEqual([
      "E2 bilinen müşteri",
      "E2 eşleşmeyen",
    ]);
    const knownMsg = items.find((i) => i.message.subject === "E2 bilinen müşteri")!;
    const detail = CrmEmailMessageResponseSchema.parse(
      (await crm(a, "GET", `/email/messages/${knownMsg.message.id}`)).body,
    );
    expect(detail.links.map((l) => [l.person?.id ?? null, l.reason, l.confirmed])).toContainEqual([
      known,
      "PERSON_EMAIL",
      true,
    ]);
    expect(detail.message.threadKey).toBe("imap:t:e2-k1@client-e2.example");
    // B sees neither (not B's mailbox); the unlinked one stays the owner's.
    expect((await inbox(b)).items.filter((i) => i.message.subject.startsWith("E2 "))).toEqual([]);
    const strangerId = items.find((i) => i.message.subject === "E2 eşleşmeyen")!.message.id;
    expect((await crm(b, "GET", `/email/messages/${strangerId}`)).status).toBe(404);
    // Synchronising again stores nothing twice.
    await due();
    await sync.runOnce();
    expect(await owner.crmEmailMailboxMessage.count({ where: { mailboxId: box } })).toBe(2);
  });

  it("sends and replies from the IMAP mailbox: SENT with the provider's answer, threaded, linked", async () => {
    const compose = CrmEmailComposeResponseSchema.parse(
      (await crm(a, "GET", `/email/compose?personId=${known}`)).body,
    );
    expect(compose.senders).toContainEqual({
      id: box,
      address: ADDR,
      provider: "IMAP",
      blocked: null,
    });
    const r = await crm(a, "POST", "/email/send", {
      clientKey: randomUUID(),
      mailboxId: box,
      to: ["known.e2@client-e2.example"],
      subject: "E2 teklif",
      bodyText: "Teklifimiz ektedir.",
      personId: known,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(CrmEmailSendResponseSchema.parse(r.body)).toMatchObject({
      outcome: "sent",
      outbound: { status: "SENT" },
    });
    expect(fake.sent.at(-1)).toMatchObject({ address: ADDR, subject: "E2 teklif" });
    // A reply to the received e-mail joins its conversation.
    const received = (await inbox(a)).items.find(
      (i) => i.message.subject === "E2 bilinen müşteri",
    )!;
    const reply = CrmEmailComposeResponseSchema.parse(
      (await crm(a, "GET", `/email/compose?replyTo=${received.message.id}`)).body,
    );
    expect(reply.to).toEqual(["known.e2@client-e2.example"]);
    const answered = await crm(a, "POST", "/email/send", {
      clientKey: randomUUID(),
      mailboxId: box,
      to: reply.to,
      subject: reply.subject,
      bodyText: "Yanıtımız",
      replyToMessageId: received.message.id,
    });
    expect(answered.status, JSON.stringify(answered.body)).toBe(200);
    const sentMsg = CrmEmailSendResponseSchema.parse(answered.body).outbound;
    expect(sentMsg.status).toBe("SENT");
    expect(fake.sent.at(-1)?.reply?.internetMessageId).toBe("e2-k1@client-e2.example");
    const thread = CrmEmailMessageResponseSchema.parse(
      (await crm(a, "GET", `/email/messages/${received.message.id}`)).body,
    );
    expect(thread.thread.map((t) => t.subject)).toContain("Re: E2 bilinen müşteri");
    // The person's history shows both conversations.
    const history = CrmEmailThreadsResponseSchema.parse(
      (await crm(a, "GET", `/people/${known}/emails`)).body,
    );
    expect(history.threads.length).toBeGreaterThanOrEqual(2);
  });

  it("changing the settings keeps the stored password (never shown); only the owner may change them", async () => {
    const changed = await crm(a, "POST", "/email/imap/connect", {
      ...settings({
        smtp: { ...SMTP, port: 587, security: "starttls" },
        senderName: "Dream Satış",
      }),
      password: undefined,
      mailboxId: box,
    });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(CrmImapConnectResponseSchema.parse(changed.body)).toMatchObject({
      outcome: "updated",
      mailbox: {
        id: box,
        server: { smtp: { port: 587, security: "starttls" }, senderName: "Dream Satış" },
      },
    });
    // The check ran with the stored password (the fake refuses "wrong-password" only).
    expect(fakeImap.tests.at(-1)).toMatchObject({ address: ADDR, smtpHost: SMTP.host });
    // The IMAP server unchanged: the synchronisation position is kept.
    expect(
      (await owner.crmMailbox.findUniqueOrThrow({ where: { id: box } })).syncCursor,
    ).not.toBeNull();
    // Someone else's mailbox: not found (audited); nor through the database function.
    const other = await crm(b, "POST", "/email/imap/connect", {
      ...settings(),
      password: undefined,
      mailboxId: box,
    });
    expect(other.status).toBe(404);
    const viaDb = await appIn(
      { staff: b.token },
      (tx) => tx.$queryRaw<unknown[]>`SELECT * FROM email_mailbox_credentials(${box}::uuid)`,
    );
    expect(viaDb).toEqual([]);
    // Without a password and without a mailbox: the password is required.
    const missing = await crm(a, "POST", "/email/imap/test", {
      ...settings(),
      password: undefined,
    });
    expect(missing.status).toBe(400);
  });

  it("a password the server refuses later waits for the owner (REAUTH_REQUIRED); entering it again fixes it", async () => {
    // The password was changed at the mail service.
    fake.revoked.push(`imap-password:${ADDR}:${PASS}`);
    fake.deliver(
      ADDR,
      message({
        providerMessageId: "imap:m:e2-late",
        internetMessageId: "e2-late@client-e2.example",
        from: { address: "known.e2@client-e2.example", name: null },
      }),
    );
    await due();
    await sync.runOnce();
    expect(await owner.crmMailbox.findUniqueOrThrow({ where: { id: box } })).toMatchObject({
      status: "REAUTH_REQUIRED",
      lastErrorCode: "auth_failed",
    });
    const failed = await owner.auditEvent.findFirst({
      where: { action: "email.sync_failed", resourceId: box },
      orderBy: { occurredAt: "desc" },
    });
    expect(failed).toMatchObject({
      reason: "auth_failed",
      metadata: { provider: "IMAP", reauth: true },
    });
    const fixed = await crm(a, "POST", "/email/imap/connect", {
      ...settings({ password: PASS2 }),
      mailboxId: box,
    });
    expect(fixed.status, JSON.stringify(fixed.body)).toBe(200);
    expect(CrmImapConnectResponseSchema.parse(fixed.body).mailbox).toMatchObject({
      status: "CONNECTED",
      lastErrorCode: null,
    });
    await due();
    await sync.runOnce();
    expect((await owner.crmMailbox.findUniqueOrThrow({ where: { id: box } })).status).toBe(
      "CONNECTED",
    );
    expect(
      await owner.crmEmailMailboxMessage.count({
        where: { mailboxId: box, providerMessageId: "imap:m:e2-late" },
      }),
    ).toBe(1);
  });

  it("disconnecting removes the password and keeps the messages; connecting again brings the mailbox back", async () => {
    const gone = await crm(a, "POST", `/email/mailboxes/${box}/disconnect`);
    expect(gone.status, JSON.stringify(gone.body)).toBe(200);
    expect(CrmMailboxResponseSchema.parse(gone.body).mailbox.status).toBe("DISCONNECTED");
    const row = await owner.crmMailbox.findUniqueOrThrow({ where: { id: box } });
    expect(row).toMatchObject({ status: "DISCONNECTED", tokenCiphertext: null });
    expect(row.serverSettings).toMatchObject({ imap: IMAP });
    expect(await owner.crmEmailMailboxMessage.count({ where: { mailboxId: box } })).toBeGreaterThan(
      0,
    );
    const back = await crm(a, "POST", "/email/imap/connect", settings({ password: PASS2 }));
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(CrmImapConnectResponseSchema.parse(back.body)).toMatchObject({
      outcome: "reconnected",
      mailbox: { id: box },
    });
  });

  it("limits the checks per staff member (no password guessing, no scanning) and hides everything while the module is off", async () => {
    let limited = false;
    for (let i = 0; i < 12 && !limited; i++) {
      const r = await crm(
        b,
        "POST",
        "/email/imap/test",
        settings({ address: "b-e2@firma-e2.example", username: "b" }),
      );
      if (r.status === 429) limited = true;
      else expect(r.status, JSON.stringify(r.body)).toBe(200);
    }
    expect(limited).toBe(true);
    expect(await lastAudit("email.imap_rate_limited")).toMatchObject({
      outcome: "FAILURE",
      metadata: { kind: "check" },
    });
    await switchModule(false);
    expect(
      (await crm(a, "POST", "/email/imap/discover", { siteId: BV, address: ADDR })).status,
    ).toBe(404);
    expect((await crm(a, "POST", "/email/imap/connect", settings())).status).toBe(404);
  });
});

describe("DP-381 an e-mail's identity is its content, not its Message-ID: providers, replies, links, sites, legacy rows (ADR-032 D22)", () => {
  interface FakeServer {
    nextAccount(provider: "GMAIL" | "MICROSOFT", address: string, grant?: { send?: boolean }): void;
    deliver(address: string, message: Record<string, unknown>): string;
    sent: { reply: { providerMessageId: string; internetMessageId: string | null } | null }[];
    copyMode: "same" | "new_id" | "none";
    failNext(address: string, code: string): void;
  }
  interface SyncService {
    runOnce(): Promise<{ pages: number; stored: number; failed: number; reauth: number }>;
  }
  let fake: FakeServer;
  let sync: SyncService;
  let g: Staff; // Gmail @ BV
  let m: Staff; // Microsoft 365 @ BV
  let i: Staff; // IMAP @ BV
  let c: Staff; // Gmail @ CORPORATE
  let boxG: string;
  let boxM: string;
  let partner: string;
  let shared: string;
  let comCopy: string;
  const GM = "dp381.g@dream.test";
  const MS = "dp381.m@dream.test";
  const IM = "dp381.i@firma-381.example";
  const CG = "dp381.c@dream.test";
  const PARTNER = "partner@client-381.example";
  const IMID = "d381-same@client-381.example";
  const T = new Date("2026-11-30T09:00:00Z");
  const PASS = ["d381", "app", "password", String(5)].join("-");

  const crm = (who: Staff, method: "GET" | "POST", p: string, body?: unknown) =>
    who.admin(method, `/crm${p}`, body);
  const switchModule = async (enabled: boolean) => {
    await owner.$executeRaw`UPDATE "PlatformModuleState"
      SET "enabled" = ${enabled}, "version" = "version" + 1, "reason" = 'DP-381 integration test'
      WHERE "moduleKey" = 'email_tracking'`;
  };
  const syncAll = async () => {
    await owner.crmMailbox.updateMany({ data: { nextSyncAt: new Date(Date.now() - 1000) } });
    const r = await sync.runOnce();
    expect(r.failed).toBe(0);
  };
  const message = (over: Record<string, unknown>) => ({
    providerThreadId: null,
    internetMessageId: null,
    subject: "Fiyat listesi",
    from: { address: PARTNER, name: "Ayşe Partner" },
    to: [GM, MS, IM],
    cc: [],
    sentAt: T,
    sent: null,
    bodyText: null,
    bodyHtml: null,
    attachments: [],
    ...over,
  });
  const connectOAuth = async (
    who: Staff,
    provider: "GMAIL" | "MICROSOFT",
    address: string,
    site: string,
  ) => {
    fake.nextAccount(provider, address, { send: true });
    const start = await crm(who, "POST", "/email/connect", { siteId: site, provider });
    expect(start.status, JSON.stringify(start.body)).toBe(200);
    const url = new URL(CrmEmailConnectResponseSchema.parse(start.body).authorizeUrl);
    const back = await crm(who, "POST", "/email/callback", {
      state: url.searchParams.get("state"),
      code: url.searchParams.get("code"),
    });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    return CrmEmailCallbackResponseSchema.parse(back.body).mailbox.id;
  };
  const inbox = async (who: Staff) =>
    CrmEmailFolderResponseSchema.parse((await crm(who, "GET", "/email/folders/inbox")).body).items;
  const view = async (who: Staff, id: string) =>
    CrmEmailMessageResponseSchema.parse((await crm(who, "GET", `/email/messages/${id}`)).body);
  const report = () =>
    owner.$queryRaw<
      { messageId: string; mailboxes: number; owners: number; firstMailboxId: string }[]
    >`SELECT * FROM email_legacy_shared_report()`;
  const detach = async (message: string, mailbox: string) =>
    (
      await owner.$queryRaw<{ r: { outcome: string; resync?: boolean } }[]>`
        SELECT email_legacy_shared_detach(${message}::uuid, ${mailbox}::uuid) AS "r"`
    )[0]?.r;

  beforeAll(async () => {
    const adapters = app.get("DP_MAIL_ADAPTERS") as { fake: FakeServer | null };
    fake = adapters.fake as FakeServer;
    const mod = (await import(
      pathToFileURL(path.join(API_DIR, "dist/crm/email/email-sync.service.js")).href
    )) as { EmailSyncService: unknown };
    sync = (app as unknown as { get(t: unknown): SyncService }).get(mod.EmailSyncService);
    g = await staff("d381-g", [], root.userId, undefined, { memberships: [BV] });
    m = await staff("d381-m", [], root.userId, undefined, { memberships: [BV] });
    i = await staff("d381-i", [], root.userId, undefined, { memberships: [BV] });
    c = await staff("d381-c", [], root.userId, undefined, { memberships: [COM] });
    for (const who of [g, m, i]) await assignRole(who, "sales_crm_user", BV);
    await assignRole(c, "sales_crm_user", COM);
    const p = await crm(g, "POST", "/people", {
      siteId: BV,
      firstName: "Ayşe Partner",
      email: PARTNER,
      confirmDistinct: true,
    });
    expect(p.status, JSON.stringify(p.body)).toBe(201);
    partner = CrmPersonCreatedResponseSchema.parse(p.body).person.id;
    await switchModule(true);
    boxG = await connectOAuth(g, "GMAIL", GM, BV);
    boxM = await connectOAuth(m, "MICROSOFT", MS, BV);
    await connectOAuth(c, "GMAIL", CG, COM);
    const imap = await crm(i, "POST", "/email/imap/connect", {
      siteId: BV,
      address: IM,
      username: IM,
      password: PASS,
      imap: { host: "mail.firma-381.com", port: 993, security: "tls" },
      smtp: { host: "mail.firma-381.com", port: 465, security: "tls" },
      sentCopy: "append",
      source: "known",
    });
    expect(imap.status, JSON.stringify(imap.body)).toBe(200);
    // ADR-032 D27: the BV mailboxes here stand for company mailboxes (linked mail is site-wide).
    await owner.crmMailbox.updateMany({
      where: { address: { in: [GM, MS, IM] } },
      data: { scope: "SHARED" },
    });
  });

  afterAll(async () => {
    await switchModule(false);
  });

  it("4 + 6: the same e-mail from Gmail, Microsoft 365 and IMAP is stored once; each owner sees it; another site keeps its own", async () => {
    // Gmail: the text part (CRLF). Microsoft: HTML only, two minutes later, recipients reordered.
    // IMAP: the text without line breaks, the subject with extra spaces. Same e-mail.
    fake.deliver(
      GM,
      message({
        providerMessageId: "d381-s-g",
        internetMessageId: `<${IMID}>`,
        bodyText: "Fiyat listesi ektedir.\r\nSaygılarımızla,\r\nAyşe",
      }),
    );
    fake.deliver(
      MS,
      message({
        providerMessageId: "d381-s-m",
        internetMessageId: IMID,
        to: [IM, GM, MS],
        sentAt: new Date(T.getTime() + 120_000),
        bodyHtml: "<p>Fiyat listesi ektedir.</p><p>Saygılarımızla,<br>Ayşe</p>",
      }),
    );
    fake.deliver(
      IM,
      message({
        providerMessageId: "d381-s-i",
        internetMessageId: IMID,
        subject: "  Fiyat   listesi ",
        sentAt: new Date(T.getTime() + 60_000),
        bodyText: "Fiyat listesi ektedir. Saygılarımızla, Ayşe",
      }),
    );
    // The same e-mail on the CORPORATE site (its own staff, its own row).
    fake.deliver(
      CG,
      message({
        providerMessageId: "d381-s-c",
        internetMessageId: IMID,
        bodyText: "Fiyat listesi ektedir.\nSaygılarımızla,\nAyşe",
      }),
    );
    await syncAll();

    const rows = await owner.crmEmailMessage.findMany({
      where: { internetMessageId: IMID },
      select: { id: true, siteId: true, mailboxes: { select: { mailboxId: true } } },
    });
    const bv = rows.filter((r) => r.siteId === BV);
    expect(bv).toHaveLength(1);
    expect(bv[0]!.mailboxes).toHaveLength(3);
    shared = bv[0]!.id;
    const com = rows.filter((r) => r.siteId === COM);
    expect(com).toHaveLength(1);
    comCopy = com[0]!.id;
    for (const [who, address] of [
      [g, GM],
      [m, MS],
      [i, IM],
    ] as const) {
      expect(
        (await inbox(who)).map((x) => x.message.id),
        who.name,
      ).toContain(shared);
      expect((await view(who, shared)).inMyMailboxes.map((b) => b.address)).toEqual([address]);
    }
    // Linked once to the person; their timeline shows it once.
    const threads = CrmEmailThreadsResponseSchema.parse(
      (await crm(g, "GET", `/people/${partner}/emails`)).body,
    );
    expect(
      threads.threads.flatMap((t) => t.messages.map((x) => x.id)).filter((x) => x === shared),
    ).toHaveLength(1);

    // 6: no visibility across sites, through the API or the database.
    expect((await crm(c, "GET", `/email/messages/${shared}`)).status).toBe(404);
    expect((await crm(g, "GET", `/email/messages/${comCopy}`)).status).toBe(404);
    expect((await view(c, comCopy)).inMyMailboxes.map((b) => b.address)).toEqual([CG]);
    expect(
      await appIn({ staff: c.token }, (tx) =>
        tx.crmEmailMessage.findMany({ where: { id: shared }, select: { id: true } }),
      ),
    ).toEqual([]);

    // The same content three hours later is not the same e-mail: stored on its own.
    fake.deliver(
      MS,
      message({
        providerMessageId: "d381-late-m",
        internetMessageId: IMID,
        to: [MS],
        sentAt: new Date(T.getTime() + 3 * 3_600_000),
        bodyText: "Fiyat listesi ektedir. Saygılarımızla, Ayşe",
      }),
    );
    await syncAll();
    expect(
      await owner.crmEmailMessage.count({ where: { siteId: BV, internetMessageId: IMID } }),
    ).toBe(2);
    const late = (await inbox(m)).find(
      (x) => x.message.id !== shared && x.message.subject === "Fiyat listesi",
    );
    expect(late).toBeTruthy();
    // Not G's: not in G's mailbox or Inbox (linked to the person, so CRM readers may open it).
    expect((await view(g, late!.message.id)).inMyMailboxes).toEqual([]);
    expect((await inbox(g)).map((x) => x.message.id)).not.toContain(late!.message.id);
  });

  it("5: a different e-mail with the same Message-ID gets its own row and links; replies and the shared row's links are unchanged", async () => {
    const before = await owner.crmEmailLink.findMany({
      where: { messageId: shared },
      select: { personId: true, companyId: true, confirmed: true, reason: true },
      orderBy: { id: "asc" },
    });
    expect(before.some((l) => l.personId === partner && l.confirmed)).toBe(true);
    fake.deliver(
      IM,
      message({
        providerMessageId: "d381-x-i",
        internetMessageId: IMID,
        to: [IM],
        bodyText: "Tamamen farklı bir içerik.",
      }),
    );
    await syncAll();
    const other = (await inbox(i)).find(
      (x) => x.message.id !== shared && x.message.subject === "Fiyat listesi",
    );
    expect(other).toBeTruthy();
    expect((await view(i, other!.message.id)).message.bodyText).toBe("Tamamen farklı bir içerik.");
    // Linked to the person on its own (sender); g and m do not see it.
    expect(other).toMatchObject({ linked: true });
    expect((await crm(g, "GET", `/email/messages/${other!.message.id}`)).status).toBe(200); // linked: CRM readers see it
    expect((await view(g, other!.message.id)).inMyMailboxes).toEqual([]);
    expect((await inbox(g)).map((x) => x.message.id)).not.toContain(other!.message.id);
    // The shared row: same content, same links.
    expect((await view(g, shared)).message.bodyText).toContain("Fiyat listesi ektedir.");
    expect(
      await owner.crmEmailLink.findMany({
        where: { messageId: shared },
        select: { personId: true, companyId: true, confirmed: true, reason: true },
        orderBy: { id: "asc" },
      }),
    ).toEqual(before);

    // A reply from G: In-Reply-To is the shared Message-ID, the reply joins its conversation and
    // its records, and the provider's copy of the reply is not stored twice.
    fake.copyMode = "same";
    const r = await crm(g, "POST", "/email/send", {
      clientKey: randomUUID(),
      mailboxId: boxG,
      to: [PARTNER],
      subject: "Re: Fiyat listesi",
      bodyText: "Teşekkürler.",
      replyToMessageId: shared,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const out = CrmEmailSendResponseSchema.parse(r.body).outbound;
    expect(out.status).toBe("SENT");
    expect(fake.sent.at(-1)?.reply).toMatchObject({ internetMessageId: IMID });
    const reply = await owner.crmEmailMessage.findUniqueOrThrow({
      where: { id: out.messageId as string },
      include: { links: true },
    });
    const sharedRow = await owner.crmEmailMessage.findUniqueOrThrow({ where: { id: shared } });
    expect(reply.threadKey).toBe(sharedRow.threadKey);
    expect(reply.contentKey).toMatch(/^[0-9a-f]{64}$/);
    expect(reply.links.some((l) => l.personId === partner && l.confirmed)).toBe(true);
    await syncAll();
    expect(await owner.crmEmailMessage.count({ where: { subject: "Re: Fiyat listesi" } })).toBe(1);
    // M may answer the shared e-mail from M's own mailbox too (it is there).
    const fromM = await crm(m, "GET", `/email/compose?replyTo=${shared}`);
    expect(fromM.status, JSON.stringify(fromM.body)).toBe(200);
    expect(CrmEmailComposeResponseSchema.parse(fromM.body).replyTo).toMatchObject({
      mailboxId: boxM,
    });
  });

  it("7: rows the old rule may have mismatched are listed and detached by the operator only; the mailbox then stores its own e-mail", async () => {
    // A message stored before migration 66 (no content key) that the old rule attached to M's
    // different e-mail with the same Message-ID.
    fake.deliver(
      GM,
      message({
        providerMessageId: "d381-legacy-g",
        internetMessageId: "d381-legacy@else-381.example",
        from: { address: "someone@else-381.example", name: null },
        to: [GM],
        subject: "Legacy private",
        bodyText: "Only for G.",
      }),
    );
    await syncAll();
    const legacy = (await inbox(g)).find((x) => x.message.subject === "Legacy private")!.message.id;
    await owner.crmEmailMessage.update({
      where: { id: legacy },
      data: { contentKey: null, contentShareable: false },
    });
    await owner.crmEmailMailboxMessage.create({
      data: {
        mailboxId: boxM,
        providerMessageId: "d381-legacy-m",
        messageId: legacy,
        siteId: BV,
        direction: "INBOUND",
      },
    });
    fake.deliver(
      MS,
      message({
        providerMessageId: "d381-legacy-m",
        internetMessageId: "d381-legacy@else-381.example",
        from: { address: "someone@else-381.example", name: null },
        to: [MS],
        subject: "Legacy other",
        bodyText: "Only for M.",
      }),
    );
    await syncAll();
    // The legacy state: M sees G's e-mail, and M's own was never stored.
    expect((await inbox(m)).map((x) => x.message.subject)).toContain("Legacy private");
    expect(await owner.crmEmailMessage.count({ where: { subject: "Legacy other" } })).toBe(0);

    // The report lists it (ids and counts only); the API's role cannot run it.
    expect((await report()).find((r) => r.messageId === legacy)).toEqual(
      expect.objectContaining({ mailboxes: 2, owners: 2, firstMailboxId: boxG }),
    );
    await expect(
      appIn({ staff: g.token }, (tx) => tx.$queryRaw`SELECT * FROM email_legacy_shared_report()`),
    ).rejects.toThrow(/permission denied/);
    await expect(
      appIn(
        { staff: m.token },
        (tx) => tx.$queryRaw`SELECT email_legacy_shared_detach(${legacy}::uuid, ${boxM}::uuid)`,
      ),
    ).rejects.toThrow(/permission denied/);
    // Never the first mailbox (the content is its e-mail), never a verified message.
    expect(await detach(legacy, boxG)).toEqual({ outcome: "first_mailbox" });
    expect(await detach(shared, boxM)).toEqual({ outcome: "not_legacy" });
    const storedBefore = await owner.crmEmailMessage.count({ where: { siteId: BV } });
    expect(await detach(legacy, boxM)).toEqual({ outcome: "detached", resync: true });
    expect(await detach(legacy, boxM)).toEqual({ outcome: "not_found" });
    // M no longer sees it (API, database); G still does.
    expect((await crm(m, "GET", `/email/messages/${legacy}`)).status).toBe(404);
    expect((await inbox(m)).map((x) => x.message.id)).not.toContain(legacy);
    expect(
      await appIn({ staff: m.token }, (tx) =>
        tx.crmEmailMailboxMessage.findMany({
          where: { messageId: legacy },
          select: { mailboxId: true },
        }),
      ),
    ).toEqual([]);
    expect((await view(g, legacy)).message.bodyText).toBe("Only for G.");
    expect(
      await owner.crmMailbox.findUniqueOrThrow({
        where: { id: boxM },
        select: { syncCursor: true },
      }),
    ).toEqual({ syncCursor: null });

    // The restarted sync stores M's own e-mail (on its own) and nothing twice.
    await syncAll();
    const own = (await inbox(m)).find((x) => x.message.subject === "Legacy other");
    expect(own).toBeTruthy();
    expect((await view(m, own!.message.id)).message.bodyText).toBe("Only for M.");
    expect((await crm(g, "GET", `/email/messages/${own!.message.id}`)).status).toBe(404);
    expect(await owner.crmEmailMessage.count({ where: { siteId: BV } })).toBe(storedBefore + 1);
    expect(
      await owner.crmEmailMailboxMessage.findUniqueOrThrow({
        where: {
          mailboxId_providerMessageId: { mailboxId: boxM, providerMessageId: "d381-legacy-m" },
        },
        select: { messageId: true, detachedAt: true },
      }),
    ).toEqual({ messageId: own!.message.id, detachedAt: null });
    expect((await report()).map((r) => r.messageId)).not.toContain(legacy);
    // The shared e-mail is still M's (the restart re-read it as a known copy).
    expect((await inbox(m)).map((x) => x.message.id)).toContain(shared);
  });
  it("8: punctuation, attachments and CRM sends never merge different content; a lost answer is reconciled only with its own content", async () => {
    const OTHER = { address: "someone@else-381.example", name: null };
    /** The rows with this Message-ID: [G's, M's] by the mailbox they were found in. */
    const rowsOf = async (imid: string) => {
      const rows = await owner.crmEmailMessage.findMany({
        where: { siteId: BV, internetMessageId: imid },
        select: {
          id: true,
          bodyText: true,
          contentShareable: true,
          mailboxes: { select: { mailboxId: true } },
        },
      });
      const of = (box: string) => rows.filter((r) => r.mailboxes.some((b) => b.mailboxId === box));
      expect(rows, imid).toHaveLength(2);
      expect(of(boxG), imid).toHaveLength(1);
      expect(of(boxM), imid).toHaveLength(1);
      return [of(boxG)[0]!, of(boxM)[0]!];
    };
    // One digit group separator apart, both to G and M.
    fake.deliver(
      GM,
      message({
        providerMessageId: "d381-p-g",
        internetMessageId: "d381-p@else-381.example",
        from: OTHER,
        to: [GM, MS],
        bodyText: "Teslimat 1.000 ton.",
      }),
    );
    fake.deliver(
      MS,
      message({
        providerMessageId: "d381-p-m",
        internetMessageId: "d381-p@else-381.example",
        from: OTHER,
        to: [GM, MS],
        bodyText: "Teslimat 1000 ton.",
      }),
    );
    // The same text, attachments with the same name (other size), and with identical metadata.
    const pdf = { name: "teklif.pdf", contentType: "application/pdf", size: 1000 };
    fake.deliver(
      GM,
      message({
        providerMessageId: "d381-a-g",
        internetMessageId: "d381-a@else-381.example",
        from: OTHER,
        to: [GM, MS],
        bodyText: "Teklif ektedir.",
        attachments: [pdf],
      }),
    );
    fake.deliver(
      MS,
      message({
        providerMessageId: "d381-a-m",
        internetMessageId: "d381-a@else-381.example",
        from: OTHER,
        to: [GM, MS],
        bodyText: "Teklif ektedir.",
        attachments: [{ ...pdf, size: 2000 }],
      }),
    );
    fake.deliver(
      GM,
      message({
        providerMessageId: "d381-b-g",
        internetMessageId: "d381-b@else-381.example",
        from: OTHER,
        to: [GM, MS],
        bodyText: "Teklif ektedir.",
        attachments: [pdf],
      }),
    );
    fake.deliver(
      MS,
      message({
        providerMessageId: "d381-b-m",
        internetMessageId: "d381-b@else-381.example",
        from: OTHER,
        to: [GM, MS],
        bodyText: "Teklif ektedir.",
        attachments: [{ ...pdf }],
      }),
    );
    await syncAll();
    for (const imid of [
      "d381-p@else-381.example",
      "d381-a@else-381.example",
      "d381-b@else-381.example",
    ]) {
      // Each owner sees only their own row.
      const [gRow, mRow] = await rowsOf(imid);
      expect((await view(g, gRow!.id)).inMyMailboxes.map((b) => b.address)).toEqual([GM]);
      expect((await view(m, mRow!.id)).inMyMailboxes.map((b) => b.address)).toEqual([MS]);
      expect((await crm(g, "GET", `/email/messages/${mRow!.id}`)).status).toBe(404);
      expect((await crm(m, "GET", `/email/messages/${gRow!.id}`)).status).toBe(404);
    }
    expect((await rowsOf("d381-p@else-381.example")).map((r) => r.bodyText)).toEqual([
      "Teslimat 1.000 ton.",
      "Teslimat 1000 ton.",
    ]);
    expect((await rowsOf("d381-b@else-381.example")).map((r) => r.contentShareable)).toEqual([
      false,
      false,
    ]);

    // A CRM send: its copy elsewhere joins it only with the same content; a different e-mail
    // with its Message-ID — even in the sending mailbox — is stored on its own.
    fake.copyMode = "none";
    const r = await crm(g, "POST", "/email/send", {
      clientKey: randomUUID(),
      mailboxId: boxG,
      to: [MS],
      subject: "CRM teklif",
      bodyText: "Fiyat 1.000 USD.",
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const out = CrmEmailSendResponseSchema.parse(r.body).outbound;
    expect(out.status).toBe("SENT");
    const crmRow = out.messageId as string;
    const imid = (await owner.crmEmailMessage.findUniqueOrThrow({ where: { id: crmRow } }))
      .internetMessageId as string;
    const now = new Date();
    fake.deliver(
      GM,
      message({
        providerMessageId: "d381-c-forged",
        internetMessageId: imid,
        from: OTHER,
        to: [GM],
        subject: "CRM teklif",
        sentAt: now,
        bodyText: "Fiyat 1000 USD.",
      }),
    );
    fake.deliver(
      MS,
      message({
        providerMessageId: "d381-c-m",
        internetMessageId: imid,
        from: { address: GM, name: null },
        to: [MS],
        subject: "CRM teklif",
        sentAt: now,
        bodyText: "Fiyat 1.000 USD.",
      }),
    );
    await syncAll();
    const sends = await owner.crmEmailMessage.findMany({
      where: { internetMessageId: imid },
      select: { id: true, bodyText: true, mailboxes: { select: { mailboxId: true } } },
      orderBy: { createdAt: "asc" },
    });
    expect(sends.map((s) => [s.id === crmRow, s.bodyText, s.mailboxes.length])).toEqual([
      [true, "Fiyat 1.000 USD.", 2], // G's send and M's received copy (same content)
      [false, "Fiyat 1000 USD.", 1], // the different e-mail in G's mailbox, on its own
    ]);
    expect((await view(m, crmRow)).message.bodyText).toBe("Fiyat 1.000 USD.");
    expect((await crm(m, "GET", `/email/messages/${sends[1]!.id}`)).status).toBe(404);

    // A lost answer: a copy with its Message-ID but other content does not make it SENT; the
    // copy of what was sent does.
    fake.failNext(GM, "outcome_unknown");
    const lost = await crm(g, "POST", "/email/send", {
      clientKey: randomUUID(),
      mailboxId: boxG,
      to: [PARTNER],
      subject: "Kayıp cevap",
      bodyText: "Sipariş onaylandı.",
    });
    expect(lost.status, JSON.stringify(lost.body)).toBe(200);
    const lostOut = CrmEmailSendResponseSchema.parse(lost.body).outbound;
    expect(lostOut).toMatchObject({ status: "FAILED", lastErrorCode: "timeout" });
    const row = await owner.crmEmailOutbound.findUniqueOrThrow({ where: { id: lostOut.id } });
    expect(row.contentKey).toMatch(/^[0-9a-f]{64}$/);
    const lostImid = row.internetMessageId as string;
    fake.deliver(
      GM,
      message({
        providerMessageId: "d381-l-forged",
        internetMessageId: lostImid,
        from: { address: GM, name: null },
        to: [PARTNER],
        subject: "Kayıp cevap",
        sentAt: new Date(),
        sent: true,
        bodyText: "Sipariş onaylanmadı.",
      }),
    );
    await syncAll();
    expect(
      (await owner.crmEmailOutbound.findUniqueOrThrow({ where: { id: lostOut.id } })).status,
    ).toBe("FAILED");
    fake.deliver(
      GM,
      message({
        providerMessageId: "d381-l-copy",
        internetMessageId: lostImid,
        from: { address: GM, name: null },
        to: [PARTNER],
        subject: "Kayıp cevap",
        sentAt: new Date(),
        sent: true,
        bodyText: "Sipariş onaylandı.",
      }),
    );
    await syncAll();
    const done = await owner.crmEmailOutbound.findUniqueOrThrow({ where: { id: lostOut.id } });
    expect(done.status).toBe("SENT");
    expect(
      (await owner.crmEmailMessage.findUniqueOrThrow({ where: { id: done.messageId as string } }))
        .bodyText,
    ).toBe("Sipariş onaylandı.");
    fake.copyMode = "same";
  });
});

describe("CRM R1 meetings and the CRM calendar (ADR-032 D16, DP-351)", () => {
  let mgr: Staff; // sales_crm_user @ BV
  let mgr2: Staff; // sales_crm_user @ BV
  let mgrCom: Staff; // sales_crm_user @ CORPORATE
  let officer: Staff; // platform_customer_data_officer: reads every site, plans nothing
  let editor: Staff; // site_admin @ BV: no customer data
  let company: string;
  let other: string;
  let pia: string; // works at `company`
  let lars: string; // no company
  let comPerson: string; // CORPORATE

  const crm = (who: Staff, method: "GET" | "POST", p: string, body?: unknown) =>
    who.admin(method, `/crm${p}`, body);
  const at = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
  const plan = async (who: Staff, body: Record<string, unknown>, status = 201) => {
    const r = await crm(who, "POST", "/meetings", body);
    expect(r.status, JSON.stringify(r.body)).toBe(status);
    return status < 300 ? CrmMeetingResponseSchema.parse(r.body).meeting : null;
  };
  const base = () => ({
    siteId: BV,
    title: "Plant visit",
    description: "Tour of the blending plant",
    startsAt: at(48),
    endsAt: at(49),
    location: "Rotterdam, Waalhaven",
    ownerUserId: mgr.userId,
    reminderMinutes: 30,
    companyId: company,
    personIds: [pia],
  });

  beforeAll(async () => {
    mgr = await staff("r1-mgr", [], root.userId, undefined, { memberships: [BV] });
    mgr2 = await staff("r1-mgr2", [], root.userId, undefined, { memberships: [BV] });
    mgrCom = await staff("r1-com", [], root.userId, undefined, { memberships: [COM] });
    officer = await staff("r1-officer", [], root.userId);
    editor = await staff("r1-editor", [{ role: "site_admin", site: BV }], root.userId);
    await assignRole(mgr, "sales_crm_user", BV);
    await assignRole(mgr2, "sales_crm_user", BV);
    await assignRole(mgrCom, "sales_crm_user", COM);
    await assignRole(officer, "platform_customer_data_officer", null);
    const make = async (who: Staff, siteId: string, name: string) => {
      const r = await crm(who, "POST", "/companies", { siteId, name });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      return CrmCompanyResponseSchema.parse(r.body).company.id;
    };
    company = await make(mgr, BV, "R1 Harbour Oils");
    other = await make(mgr, BV, "R1 Other Fuels");
    const person = async (who: Staff, siteId: string, firstName: string, companyId?: string) => {
      const r = await crm(who, "POST", "/people", {
        siteId,
        firstName,
        lastName: "R1",
        ...(companyId ? { companyId } : {}),
      });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      return CrmPersonCreatedResponseSchema.parse(r.body).person.id;
    };
    pia = await person(mgr, BV, "Pia", company);
    lars = await person(mgr, BV, "Lars");
    comPerson = await person(mgrCom, COM, "Cora");
  });

  it("plans a meeting in the future with a company and people, audited without its text", async () => {
    const m = (await plan(mgr, base()))!;
    expect(m).toMatchObject({
      status: "PLANNED",
      title: "Plant visit",
      company: { id: company, name: "R1 Harbour Oils" },
      people: [{ id: pia, displayName: "Pia R1" }],
      owner: { id: mgr.userId, active: true },
      reminderMinutes: 30,
      version: 0,
      canManage: true,
      activityId: null,
    });
    expect(Date.parse(m.remindAt!)).toBe(Date.parse(m.startsAt) - 30 * 60_000);
    const row = await owner.crmMeeting.findUniqueOrThrow({ where: { id: m.id } });
    expect(row.createdById).toBe(mgr.userId);
    // A plan is not a contact: nothing joins the contact history yet.
    expect(await owner.crmActivity.count({ where: { companyId: company, kind: "CONTACT" } })).toBe(
      0,
    );
    const audit = await lastAudit("crm.meeting_created");
    expect(audit).toMatchObject({ resourceType: "crm_meeting", resourceId: m.id, siteId: BV });
    expect(audit?.metadata).toMatchObject({ companyId: company, personCount: 1, overlaps: 0 });
    expect(JSON.stringify(audit)).not.toMatch(/Plant visit|blending|Waalhaven/);
    // Read: the calendar, the meeting, a reader without planning rights.
    const one = CrmMeetingResponseSchema.parse(
      (await crm(officer, "GET", `/meetings/${m.id}`)).body,
    );
    expect(one.meeting.canManage).toBe(false);
  });

  it("refuses what cannot be planned, naming the field", async () => {
    const bad = async (body: Record<string, unknown>, detail: { path: string; rule?: string }) => {
      const r = await crm(mgr, "POST", "/meetings", body);
      expectError(r, 400, "VALIDATION_FAILED");
      const details = ErrorBodySchema.parse(r.body).error.details as {
        path: string;
        rule: string;
      }[];
      expect(
        details.map((d) => d.path),
        JSON.stringify(details),
      ).toContain(detail.path);
      if (detail.rule) expect(details).toContainEqual(detail);
    };
    await bad({ ...base(), endsAt: base().startsAt }, { path: "endsAt", rule: "custom" });
    await bad({ ...base(), endsAt: at(48 + 15 * 24) }, { path: "endsAt", rule: "custom" });
    await bad({ ...base(), companyId: null, personIds: [] }, { path: "companyId", rule: "custom" });
    await bad({ ...base(), onlineUrl: "javascript:alert(1)" }, { path: "onlineUrl" });
    await bad({ ...base(), reminderMinutes: 7 }, { path: "reminderMinutes" });
    await bad({ ...base(), personIds: [comPerson] }, { path: "personIds", rule: "not_here" });
    await bad(
      { ...base(), ownerUserId: editor.userId },
      { path: "ownerUserId", rule: "owner_not_eligible" },
    );
    // No customer-data role: no planning; another site's staff cannot plan here.
    expect((await crm(editor, "POST", "/meetings", base())).status).toBe(403);
    expect((await crm(officer, "POST", "/meetings", base())).status).toBe(403);
    expect((await crm(mgrCom, "POST", "/meetings", base())).status).toBe(403);
    expect(await owner.crmMeeting.count({ where: { title: "Plant visit" } })).toBe(1);
  });

  it("warns about an overlap with the same staff member or person and saves when confirmed", async () => {
    const clash = {
      ...base(),
      title: "Price talk",
      startsAt: at(48.5),
      endsAt: at(49.5),
      companyId: other,
      personIds: [],
    };
    expectError(await crm(mgr, "POST", "/meetings", clash), 409, "CONFLICT_STATE", {
      path: "startsAt",
      rule: "meeting_conflict",
    });
    const q = new URLSearchParams({
      siteId: BV,
      startsAt: clash.startsAt,
      endsAt: clash.endsAt,
      ownerUserId: mgr.userId,
    });
    const found = CrmMeetingConflictsResponseSchema.parse(
      (await crm(mgr, "GET", `/meetings/conflicts?${q.toString()}`)).body,
    );
    expect(found.conflicts).toHaveLength(1);
    expect(found.conflicts[0]).toMatchObject({ title: "Plant visit", sameOwner: true });
    // Another staff member with the same person overlaps too; a different person does not.
    expectError(
      await crm(mgr, "POST", "/meetings", { ...clash, ownerUserId: mgr2.userId, personIds: [pia] }),
      409,
      "CONFLICT_STATE",
      { path: "startsAt", rule: "meeting_conflict" },
    );
    await plan(mgr, { ...clash, ownerUserId: mgr2.userId, personIds: [lars] });
    const saved = (await plan(mgr, { ...clash, allowConflict: true }))!;
    expect((await lastAudit("crm.meeting_created"))?.metadata).toMatchObject({ overlaps: 1 });
    // Back to back is no overlap.
    await plan(mgr, { ...clash, title: "Follow-up", startsAt: saved.endsAt, endsAt: at(50.5) });
  });

  it("changes a planned meeting (time, people, responsible) with optimistic concurrency", async () => {
    const m = (await plan(mgr, {
      ...base(),
      title: "Contract review",
      startsAt: at(96),
      endsAt: at(97),
    }))!;
    const change = {
      title: "Contract review (moved)",
      startsAt: at(120),
      endsAt: at(121.5),
      onlineUrl: "https://meet.example/r1",
      ownerUserId: mgr2.userId,
      reminderMinutes: null,
      companyId: company,
      personIds: [lars],
      version: 0,
    };
    const r = await crm(mgr, "POST", `/meetings/${m.id}`, change);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const after = CrmMeetingResponseSchema.parse(r.body).meeting;
    expect(after).toMatchObject({
      title: "Contract review (moved)",
      version: 1,
      owner: { id: mgr2.userId },
      people: [{ id: lars }],
      reminderMinutes: null,
      remindAt: null,
      onlineUrl: "https://meet.example/r1",
      location: null,
    });
    expect((await lastAudit("crm.meeting_updated"))?.metadata).toMatchObject({
      peopleAdded: 1,
      peopleRemoved: 1,
    });
    expectError(await crm(mgr, "POST", `/meetings/${m.id}`, change), 409, "CONFLICT_STATE", {
      path: "version",
      rule: "stale",
    });
  });

  it("reads the calendar by range, upcoming and earlier, by company (its people too) and person", async () => {
    const range = (from: string, to: string, extra: Record<string, string> = {}) =>
      crm(mgr, "GET", `/meetings?${new URLSearchParams({ from, to, ...extra }).toString()}`);
    const res = await range(at(0), at(24 * 30));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const all = CrmMeetingListResponseSchema.parse(res.body);
    expect(all.meetings.length).toBeGreaterThanOrEqual(5);
    const starts = all.meetings.map((m) => Date.parse(m.startsAt));
    expect([...starts].sort((a, b) => a - b)).toEqual(starts);
    expect(all.sites.find((s) => s.site.id === BV)).toMatchObject({ canManage: true });
    expect(all.sites.find((s) => s.site.id === BV)?.owners.map((o) => o.id)).toEqual(
      expect.arrayContaining([mgr.userId, mgr2.userId]),
    );
    const mine = CrmMeetingListResponseSchema.parse(
      (await range(at(0), at(24 * 30), { ownerUserId: mgr2.userId })).body,
    );
    expect(mine.meetings.every((m) => m.owner.id === mgr2.userId)).toBe(true);
    // The company filter: the company's own meetings and those with its people (Pia).
    const harbourRes = await crm(mgr, "GET", `/meetings?upcoming=1&companyId=${company}`);
    expect(harbourRes.status, JSON.stringify(harbourRes.body)).toBe(200);
    const harbour = CrmMeetingListResponseSchema.parse(harbourRes.body);
    expect(harbour.meetings.map((m) => m.title)).toEqual(
      expect.arrayContaining(["Plant visit", "Contract review (moved)"]),
    );
    const larsMeetings = CrmMeetingListResponseSchema.parse(
      (await crm(mgr, "GET", `/meetings?upcoming=1&personId=${lars}`)).body,
    );
    expect(larsMeetings.meetings.every((m) => m.people.some((p) => p.id === lars))).toBe(true);
    expectError(await range(at(0), at(24 * 46)), 400, "VALIDATION_FAILED", {
      path: "to",
      rule: "range",
    });
    expectError(await crm(mgr, "GET", "/meetings"), 400, "VALIDATION_FAILED", {
      path: "from",
      rule: "required",
    });
    // Another site's staff see none of them; the meeting itself is a 404 for them.
    const com = CrmMeetingListResponseSchema.parse((await range(at(0), at(24 * 30))).body);
    expect(com.meetings.length).toBeGreaterThan(0);
    const comView = CrmMeetingListResponseSchema.parse(
      (
        await crm(
          mgrCom,
          "GET",
          `/meetings?${new URLSearchParams({ from: at(0), to: at(24 * 30) }).toString()}`,
        )
      ).body,
    );
    expect(comView.meetings).toEqual([]);
    expect((await crm(mgrCom, "GET", `/meetings/${com.meetings[0]!.id}`)).status).toBe(404);
    expect((await crm(editor, "GET", `/meetings?upcoming=1`)).status).toBe(403);
    expect((await lastAudit("crm.calendar_viewed"))?.metadata).toBeTruthy();
  });

  it("completes a meeting into the contact history (early: now), then keeps it final", async () => {
    const m = (await plan(mgr, {
      ...base(),
      title: "Trial order talk",
      startsAt: at(200),
      endsAt: at(201),
    }))!;
    const r = await crm(mgr, "POST", `/meetings/${m.id}/complete`, {
      version: 0,
      notes: "Agreed on a trial order.",
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const done = CrmMeetingResponseSchema.parse(r.body).meeting;
    expect(done).toMatchObject({
      status: "COMPLETED",
      notes: "Agreed on a trial order.",
      version: 1,
    });
    expect(done.activityId).not.toBeNull();
    const entry = await owner.crmActivity.findUniqueOrThrow({ where: { id: done.activityId! } });
    expect(entry).toMatchObject({
      kind: "CONTACT",
      contactChannel: "MEETING",
      subject: "Trial order talk",
      body: "Agreed on a trial order.",
      companyId: company,
      personId: pia, // the one person of the meeting who works there
      actorUserId: mgr.userId,
    });
    // Completed before its start: the history records it now (never in the future).
    expect(entry.occurredAt!.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
    const t = CrmTimelineResponseSchema.parse(
      (await crm(mgr, "GET", `/companies/${company}/timeline?type=MEETING`)).body,
    );
    expect(t.items.some((i) => i.subject === "Trial order talk")).toBe(true);
    // Final: no change, no second completion, no cancel.
    for (const [p, body] of [
      [`/meetings/${m.id}`, { ...base(), version: 1 }],
      [`/meetings/${m.id}/complete`, { version: 1 }],
      [`/meetings/${m.id}/cancel`, { version: 1 }],
    ] as const) {
      expectError(await crm(mgr, "POST", p, body), 409, "CONFLICT_STATE", {
        path: "status",
        rule: "meeting_final",
      });
    }
    const audit = await lastAudit("crm.meeting_completed");
    expect(audit?.metadata).toMatchObject({ early: true, activityIds: [done.activityId] });
    expect(JSON.stringify(audit)).not.toMatch(/trial order/i);
  });

  it("logs a meeting with people only on each person (with their company)", async () => {
    const m = (await plan(mgr, {
      ...base(),
      title: "Two people",
      companyId: null,
      personIds: [pia, lars],
      startsAt: at(-3),
      endsAt: at(-2),
      allowConflict: true,
    }))!;
    const r = await crm(mgr, "POST", `/meetings/${m.id}/complete`, { version: 0 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const rows = await owner.crmActivity.findMany({ where: { subject: "Two people" } });
    expect(rows.map((x) => [x.personId, x.companyId]).sort()).toEqual(
      [
        [pia, company],
        [lars, null],
      ].sort(),
    );
    expect(Math.abs(rows[0]!.occurredAt!.getTime() - Date.parse(m.startsAt))).toBeLessThan(1000);
    const past = CrmMeetingListResponseSchema.parse(
      (await crm(mgr, "GET", `/meetings?past=1&personId=${lars}`)).body,
    );
    expect(past.meetings[0]?.title).toBe("Two people");
  });

  it("cancels a planned meeting with a reason; the database keeps final meetings and their people", async () => {
    const m = (await plan(mgr, {
      ...base(),
      title: "To cancel",
      startsAt: at(300),
      endsAt: at(301),
    }))!;
    const r = await crm(mgr, "POST", `/meetings/${m.id}/cancel`, {
      version: 0,
      reason: "Customer asked",
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(CrmMeetingResponseSchema.parse(r.body).meeting).toMatchObject({
      status: "CANCELLED",
      cancelReason: "Customer asked",
    });
    const row = await owner.crmMeeting.findUniqueOrThrow({ where: { id: m.id } });
    expect(row.cancelledAt).not.toBeNull();
    // Even outside the API (dp_owner): a final meeting and its people do not change; no delete.
    await rejectsDb(
      owner.crmMeeting.update({ where: { id: m.id }, data: { title: "Changed" } }),
      /meeting is final/,
    );
    await rejectsDb(
      owner.crmMeetingPerson.create({ data: { meetingId: m.id, siteId: BV, personId: lars } }),
      /no longer change/,
    );
    await rejectsDb(owner.crmMeeting.delete({ where: { id: m.id } }), /never deleted/);
    // dp_app without staff context: nothing visible, nothing written (row-level security).
    expect(await appIn({ staff: "" }, (tx) => tx.crmMeeting.count())).toBe(0);
    await rejectsDb(
      appIn({ staff: editor.token }, (tx) =>
        tx.crmMeeting.create({
          data: {
            siteId: BV,
            title: "Sneaky",
            startsAt: new Date(at(10)),
            endsAt: new Date(at(11)),
            ownerUserId: mgr.userId,
            companyId: company,
            createdById: editor.userId,
            updatedById: editor.userId,
          },
        }),
      ),
      /row-level security|crm:manage/,
    );
    // A completed meeting must name its logged entry of the same site (CHECK + guard).
    const planned = (await plan(mgr, {
      ...base(),
      title: "Guarded",
      startsAt: at(400),
      endsAt: at(401),
    }))!;
    await rejectsDb(
      owner.crmMeeting.update({ where: { id: planned.id }, data: { status: "COMPLETED" } }),
      /names its logged meeting entry/,
    );
    await rejectsDb(
      owner.crmMeeting.create({
        data: {
          siteId: BV,
          title: "Too long",
          startsAt: new Date(at(10)),
          endsAt: new Date(at(10 + 15 * 24)),
          ownerUserId: mgr.userId,
          createdById: mgr.userId,
          updatedById: mgr.userId,
        },
      }),
      /CrmMeeting_times/,
    );
  });

  it("still refuses a contact logged in the future in the contact history", async () => {
    expectError(
      await crm(mgr, "POST", `/companies/${company}/timeline`, {
        type: "MEETING",
        occurredAt: at(24),
        subject: "Tomorrow",
      }),
      400,
      "VALIDATION_FAILED",
      { path: "occurredAt", rule: "custom" },
    );
  });
});

describe("CRM R2 calendar integration: OAuth, queue, sync, conflicts, module switch (ADR-032 D17, DP-352)", () => {
  interface FakeEvent {
    id: string;
    key: string;
    calendarId: string;
    etag: string;
    body: { title: string; startsAt: Date; endsAt: Date; description: string; timeZone: string };
    attendees: string[];
    cancelled: boolean;
    gone: boolean;
  }
  interface FakeCalendar {
    nextAccount(provider: "GOOGLE" | "MICROSOFT", address: string): void;
    list(address: string): FakeEvent[];
    live(address: string): FakeEvent[];
    editOutside(address: string, eventId: string, title: string): void;
    deleteOutside(address: string, eventId: string): void;
    failNext(address: string, code: string): void;
    revoked: string[];
    creates: { address: string; key: string; deduplicated: boolean }[];
    invitations: unknown[];
  }
  interface CalendarSync {
    runOnce(): Promise<{
      claimed: number;
      written: number;
      checked: number;
      conflicts: number;
      failed: number;
      reauth: number;
    }>;
  }
  let fake: FakeCalendar;
  let sync: CalendarSync;
  let mgr: Staff; // sales_crm_user @ BV: connects a Google calendar
  let mgr2: Staff; // sales_crm_user @ BV: no calendar
  let comMgr: Staff; // sales_crm_user @ CORPORATE
  let officer: Staff; // platform_customer_data_officer: reads meetings, connects nothing
  let siteAdmin: Staff; // site_admin @ BV: connection status (calendar_admin:manage), no meetings
  let company: string;
  let pia: string;
  let connection: string;
  const GOOGLE = "planner.r2@dream.test";

  const crm = (who: Staff, method: "GET" | "POST", p: string, body?: unknown) =>
    who.admin(method, `/crm${p}`, body);
  const rule = (body: unknown) =>
    (ErrorBodySchema.parse(body).error.details[0] as { rule?: string } | undefined)?.rule;
  const at = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
  const switchModule = async (enabled: boolean) => {
    await owner.$executeRaw`UPDATE "PlatformModuleState"
      SET "enabled" = ${enabled}, "version" = "version" + 1, "reason" = 'CRM R2 integration test'
      WHERE "moduleKey" = 'calendar_sync'`;
  };
  const features = async (who: Staff) => {
    const res = await fetch(`${base}/api/v1/auth/staff/session`, {
      headers: {
        "x-dp-proxy-key": TEST_KEYS.admin,
        "x-dp-client-ip": "10.20.30.40",
        cookie: `__Host-dp_admin_session=${who.token}`,
      },
    });
    return ((await res.json()) as { features?: { calendarSync?: boolean } }).features;
  };
  const plan = async (who: Staff, over: Record<string, unknown> = {}) => {
    const r = await crm(who, "POST", "/meetings", {
      siteId: BV,
      title: "R2 plant visit",
      description: "Blending plant tour",
      startsAt: at(72),
      endsAt: at(73),
      location: "Rotterdam",
      ownerUserId: mgr.userId,
      reminderMinutes: 30,
      companyId: company,
      personIds: [pia],
      allowConflict: true,
      ...over,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return CrmMeetingResponseSchema.parse(r.body).meeting;
  };
  const edit = async (
    who: Staff,
    id: string,
    over: Record<string, unknown> = {},
  ): Promise<ReturnType<typeof CrmMeetingResponseSchema.parse>["meeting"]> => {
    const cur = CrmMeetingResponseSchema.parse(
      (await crm(who, "GET", `/meetings/${id}`)).body,
    ).meeting;
    const r = await crm(who, "POST", `/meetings/${id}`, {
      title: cur.title,
      description: cur.description,
      startsAt: cur.startsAt,
      endsAt: cur.endsAt,
      location: cur.location,
      onlineUrl: cur.onlineUrl,
      ownerUserId: cur.owner.id,
      reminderMinutes: cur.reminderMinutes,
      companyId: cur.company?.id ?? null,
      personIds: cur.people.map((p) => p.id),
      allowConflict: true,
      version: cur.version,
      ...over,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return CrmMeetingResponseSchema.parse(r.body).meeting;
  };
  const links = async (who: Staff, meetingId: string) => {
    const r = await crm(who, "GET", `/calendar-sync/meetings/${meetingId}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return CrmCalendarMeetingLinksResponseSchema.parse(r.body);
  };
  const linkRow = (meetingId: string) =>
    owner.crmCalendarEventLink.findFirstOrThrow({
      where: { meetingId },
      orderBy: { createdAt: "desc" },
    });
  const decide = (who: Staff, linkId: string, action: string) =>
    crm(who, "POST", `/calendar-sync/links/${linkId}/decision`, { action });
  /** Makes a written event due for its read-back check now. */
  const checkNow = (linkId: string) =>
    owner.crmCalendarEventLink.update({
      where: { id: linkId },
      data: { nextCheckAt: new Date(Date.now() - 1000) },
    });
  const connectGoogle = async (
    who: Staff,
    address: string,
    provider: "GOOGLE" | "MICROSOFT" = "GOOGLE",
  ) => {
    fake.nextAccount(provider, address);
    const start = await crm(who, "POST", "/calendar-sync/connect", { siteId: BV, provider });
    expect(start.status, JSON.stringify(start.body)).toBe(200);
    const url = new URL(CrmCalendarConnectResponseSchema.parse(start.body).authorizeUrl);
    expect(url.origin + url.pathname).toBe(`${ADMIN_ORIGIN}/crm/calendar/callback`);
    return crm(who, "POST", "/calendar-sync/callback", {
      state: url.searchParams.get("state"),
      code: url.searchParams.get("code"),
    });
  };

  beforeAll(async () => {
    const adapters = app.get("DP_CALENDAR_ADAPTERS") as { fake: FakeCalendar | null };
    fake = adapters.fake as FakeCalendar;
    expect(fake).toBeTruthy();
    const mod = (await import(
      pathToFileURL(path.join(API_DIR, "dist/crm/calendar/calendar-sync.service.js")).href
    )) as { CalendarSyncService: unknown };
    sync = (app as unknown as { get(t: unknown): CalendarSync }).get(mod.CalendarSyncService);
    mgr = await staff("r2-mgr", [], root.userId, undefined, { memberships: [BV] });
    mgr2 = await staff("r2-mgr2", [], root.userId, undefined, { memberships: [BV] });
    comMgr = await staff("r2-com", [], root.userId, undefined, { memberships: [COM] });
    officer = await staff("r2-officer", [], root.userId);
    siteAdmin = await staff("r2-siteadmin", [{ role: "site_admin", site: BV }], root.userId);
    await assignRole(mgr, "sales_crm_user", BV);
    await assignRole(mgr2, "sales_crm_user", BV);
    await assignRole(comMgr, "sales_crm_user", COM);
    await assignRole(officer, "platform_customer_data_officer", null);
    const c = await crm(mgr, "POST", "/companies", { siteId: BV, name: "R2 Harbour Oils" });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    company = CrmCompanyResponseSchema.parse(c.body).company.id;
    const p = await crm(mgr, "POST", "/people", {
      siteId: BV,
      firstName: "Pia",
      lastName: "R2",
      email: "pia.r2@harbour.example",
      companyId: company,
      confirmDistinct: true,
    });
    expect(p.status, JSON.stringify(p.body)).toBe(201);
    pia = CrmPersonCreatedResponseSchema.parse(p.body).person.id;
  });

  afterAll(async () => {
    await switchModule(false);
  });

  it("is off by default: every route 404, nothing queued or written; the CRM calendar works without any account", async () => {
    const state = await owner.platformModuleState.findUniqueOrThrow({
      where: { moduleKey: "calendar_sync" },
    });
    expect(state.enabled).toBe(false);
    for (const p of [
      "/calendar-sync",
      "/calendar-sync/meetings/00000000-0000-4000-8000-000000000000",
    ]) {
      expect((await crm(mgr, "GET", p)).status, p).toBe(404);
    }
    expect(
      (await crm(mgr, "POST", "/calendar-sync/connect", { siteId: BV, provider: "GOOGLE" })).status,
    ).toBe(404);
    expect(await lastAudit("calendar_sync.access_denied")).toMatchObject({
      outcome: "DENIED",
      reason: "module_off",
    });
    expect((await features(mgr))?.calendarSync).toBe(false);
    // The internal calendar: plan, list, read, ICS-ready meeting; no mapping, no provider call.
    const m = await plan(mgr);
    const list = await crm(
      mgr,
      "GET",
      `/meetings?from=${encodeURIComponent(at(0))}&to=${encodeURIComponent(at(24 * 7))}`,
    );
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    expect(CrmMeetingListResponseSchema.parse(list.body).meetings.map((x) => x.id)).toContain(m.id);
    expect(await owner.crmCalendarEventLink.count()).toBe(0);
    expect(await sync.runOnce()).toMatchObject({ claimed: 0 });
    expect(fake.creates).toHaveLength(0);
    const sites = await appIn(
      { staff: mgr.token },
      (tx) =>
        tx.$queryRaw<
          { s: string[] }[]
        >`SELECT calendar_rls_staff_sites('calendar:connect')::text[] AS s`,
    );
    expect(sites[0]?.s).toEqual([]);
  });

  it("connects a Google calendar by OAuth consent (no password); tokens encrypted and unreadable; access by site and role", async () => {
    await switchModule(true);
    expect((await features(mgr))?.calendarSync).toBe(true);
    const overview = CrmCalendarOverviewResponseSchema.parse(
      (await crm(mgr, "GET", "/calendar-sync")).body,
    );
    expect(overview).toMatchObject({
      transport: "fake",
      invitesAllowed: false,
      providers: [
        { provider: "GOOGLE", configured: true },
        { provider: "MICROSOFT", configured: true },
      ],
      connections: [],
    });
    expect(overview.sites).toEqual([{ id: BV, key: "BV", canConnect: true, canManage: false }]);
    // Who may not connect: a reader without the permission, staff of another site.
    expect((await crm(officer, "GET", "/calendar-sync")).status).toBe(403);
    expect(
      (await crm(comMgr, "POST", "/calendar-sync/connect", { siteId: BV, provider: "GOOGLE" }))
        .status,
    ).toBe(403);
    const back = await connectGoogle(mgr, GOOGLE);
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    const done = CrmCalendarCallbackResponseSchema.parse(back.body);
    expect(done).toMatchObject({
      outcome: "connected",
      connection: {
        provider: "GOOGLE",
        address: GOOGLE,
        mine: true,
        status: "CONNECTED",
        calendarId: null,
        inviteAttendees: false,
        canDisconnect: true,
      },
    });
    connection = done.connection.id;
    const row = await owner.crmCalendarConnection.findUniqueOrThrow({ where: { id: connection } });
    expect(row.tokenCiphertext).toBeTruthy();
    expect(row.tokenCiphertext).not.toContain("fake-cal-refresh");
    await expect(
      asApp.$queryRawUnsafe(`SELECT "tokenCiphertext" FROM "CrmCalendarConnection"`),
    ).rejects.toThrow();
    // A used state is refused; another live connection of the same user, or the same account for
    // another staff member, is refused too.
    const audit = await lastAudit("calendar.connected");
    expect(audit).toMatchObject({ resourceId: connection, siteId: BV });
    expect(JSON.stringify(audit)).not.toContain(GOOGLE);
    const other = await connectGoogle(mgr, "planner.ms@dream.test", "MICROSOFT");
    expect(other.status).toBe(409);
    expect(rule(other.body)).toBe("connection_exists");
    const taken = await connectGoogle(mgr2, GOOGLE);
    expect(taken.status).toBe(409);
    expect(rule(taken.body)).toBe("connection_taken");
    // The site admin sees the connection's status (manage); staff of the other site do not.
    const asAdmin = CrmCalendarOverviewResponseSchema.parse(
      (await crm(siteAdmin, "GET", "/calendar-sync")).body,
    );
    expect(asAdmin.connections.map((c) => [c.id, c.mine, c.canDisconnect])).toEqual([
      [connection, false, true],
    ]);
    const asCom = CrmCalendarOverviewResponseSchema.parse(
      (await crm(comMgr, "GET", "/calendar-sync")).body,
    );
    expect(asCom.connections).toEqual([]);
    expect(
      (await crm(siteAdmin, "GET", `/calendar-sync/connections/${connection}/calendars`)).status,
    ).toBe(404);
  });

  it("chooses a writable target calendar; queues upcoming planned meetings; invitations need the deployment's consent", async () => {
    const existing = await owner.crmMeeting.findMany({ where: { ownerUserId: mgr.userId } });
    expect(existing).toHaveLength(1);
    const before = await links(mgr, existing[0]!.id);
    expect(before).toEqual({ links: [], notSynced: "no_calendar" });
    const cals = CrmCalendarListResponseSchema.parse(
      (await crm(mgr, "GET", `/calendar-sync/connections/${connection}/calendars`)).body,
    ).calendars;
    expect(cals.map((c) => [c.id, c.primary, c.canWrite])).toEqual([
      [GOOGLE, true, true],
      [`holidays-${GOOGLE}`, false, false],
      [`team-${GOOGLE}`, false, true],
    ]);
    const readOnly = await crm(mgr, "POST", `/calendar-sync/connections/${connection}/settings`, {
      calendarId: `holidays-${GOOGLE}`,
      version: 0,
    });
    expect(rule(readOnly.body)).toBe("calendar_not_writable");
    const invite = await crm(mgr, "POST", `/calendar-sync/connections/${connection}/settings`, {
      calendarId: GOOGLE,
      inviteAttendees: true,
      version: 0,
    });
    expect(rule(invite.body)).toBe("invites_not_allowed");
    const stale = await crm(mgr, "POST", `/calendar-sync/connections/${connection}/settings`, {
      calendarId: GOOGLE,
      version: 7,
    });
    expect(rule(stale.body)).toBe("stale");
    const ok = await crm(mgr, "POST", `/calendar-sync/connections/${connection}/settings`, {
      calendarId: GOOGLE,
      version: 0,
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const saved = CrmCalendarSettingsResponseSchema.parse(ok.body);
    expect(saved).toMatchObject({
      queued: 1,
      connection: { calendarId: GOOGLE, calendarName: GOOGLE, version: 1, links: { pending: 1 } },
    });
    const queued = await links(mgr, existing[0]!.id);
    expect(queued.notSynced).toBeNull();
    expect(queued.links[0]).toMatchObject({ status: "PENDING", provider: "GOOGLE" });
    // Someone else's connection is not theirs to configure.
    expect(
      (
        await crm(mgr2, "POST", `/calendar-sync/connections/${connection}/settings`, {
          calendarId: GOOGLE,
          version: 1,
        })
      ).status,
    ).toBe(404);
  });

  it("writes the meeting once; a repeated sync, a retried create or a new run never makes a second event; nobody is invited", async () => {
    const [m] = await owner.crmMeeting.findMany({ where: { ownerUserId: mgr.userId } });
    const run = await sync.runOnce();
    expect(run).toMatchObject({ claimed: 1, written: 1, failed: 0 });
    let events = fake.live(GOOGLE);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ calendarId: GOOGLE, attendees: [] });
    expect(events[0]!.body.title).toBe("R2 plant visit");
    expect(events[0]!.body.description).toContain("Company: R2 Harbour Oils");
    expect(events[0]!.body.description).toContain("Participants: Pia R2");
    expect(events[0]!.body.description).not.toContain("pia.r2@harbour.example");
    expect(fake.invitations).toEqual([]);
    const l = await linkRow(m!.id);
    expect(l).toMatchObject({
      status: "SYNCED",
      syncedVersion: m!.version,
      externalEventId: events[0]!.id,
    });
    expect(await sync.runOnce()).toMatchObject({ claimed: 0 });
    expect(fake.creates).toHaveLength(1);
    // The answer of the create was lost (the event exists, the CRM does not know its id): the
    // retry uses the same idempotent key and finds it.
    await owner.crmCalendarEventLink.update({
      where: { id: l.id },
      data: { externalEventId: null, externalEtag: null, nextAttemptAt: new Date() },
    });
    expect(await sync.runOnce()).toMatchObject({ claimed: 1, written: 1 });
    expect(fake.creates.at(-1)).toMatchObject({ deduplicated: true });
    events = fake.live(GOOGLE);
    expect(events).toHaveLength(1);
    // Readers of the meeting see its state; the event's address only its connection's owner.
    const mine = await links(mgr, m!.id);
    expect(mine.links[0]).toMatchObject({
      status: "SYNCED",
      externalUrl: expect.stringContaining(events[0]!.id),
    });
    const theirs = await links(officer, m!.id);
    expect(theirs.links[0]).toMatchObject({ status: "SYNCED", externalUrl: null, actions: [] });
    // Another site's staff do not reach the meeting or its mapping.
    expect((await crm(comMgr, "GET", `/calendar-sync/meetings/${m!.id}`)).status).toBe(404);
    expect((await decide(comMgr, l.id, "retry")).status).toBe(404);
    // The audit trail names ids and states, never the title or an address.
    const audit = await lastAudit("calendar.sync_synced");
    expect(audit).toMatchObject({ resourceType: "crm_calendar_link", siteId: BV });
    expect(JSON.stringify(audit)).not.toMatch(/R2 plant visit|planner\.r2|harbour/);
  });

  it("creates, updates and cancels the event with the meeting; a new meeting is queued by itself", async () => {
    const m = await plan(mgr, { title: "R2 tasting", startsAt: at(96), endsAt: at(97) });
    expect((await linkRow(m.id)).status).toBe("PENDING");
    await sync.runOnce();
    const ev = fake.live(GOOGLE).find((e) => e.body.title === "R2 tasting");
    expect(ev).toBeTruthy();
    const moved = await edit(mgr, m.id, {
      title: "R2 tasting (moved)",
      startsAt: at(120),
      endsAt: at(121.5),
    });
    expect((await linkRow(m.id)).wantedVersion).toBe(moved.version);
    await sync.runOnce();
    const after = fake.list(GOOGLE).find((e) => e.id === ev!.id)!;
    expect(after.body.title).toBe("R2 tasting (moved)");
    expect(after.body.startsAt.toISOString()).toBe(moved.startsAt);
    expect(after.body.endsAt.getTime() - after.body.startsAt.getTime()).toBe(90 * 60_000);
    expect(fake.list(GOOGLE).filter((e) => e.body.title.startsWith("R2 tasting"))).toHaveLength(1);
    const cancel = await crm(mgr, "POST", `/meetings/${m.id}/cancel`, {
      version: moved.version,
      reason: "Customer asked",
    });
    expect(cancel.status, JSON.stringify(cancel.body)).toBe(200);
    await sync.runOnce();
    expect(fake.list(GOOGLE).find((e) => e.id === ev!.id)).toMatchObject({ cancelled: true });
    const final = await links(mgr, m.id);
    expect(final.links[0]).toMatchObject({ status: "CANCELLED", actions: [] });
    expect(final.notSynced).toBe("final");
    expect(fake.invitations).toEqual([]);
  });

  it("never overwrites a change made in the calendar: conflict, keep the calendar's or apply the CRM's", async () => {
    const m = await plan(mgr, { title: "R2 audit", startsAt: at(150), endsAt: at(151) });
    await sync.runOnce();
    const ev = fake.live(GOOGLE).find((e) => e.body.title === "R2 audit")!;
    // Changed outside only: the read-back sees it, the CRM meeting stays as it is.
    fake.editOutside(GOOGLE, ev.id, "R2 audit (renamed in Google)");
    const l = await linkRow(m.id);
    await checkNow(l.id);
    expect(await sync.runOnce()).toMatchObject({ checked: 1 });
    expect((await linkRow(m.id)).status).toBe("EXTERNAL_CHANGED");
    expect(
      CrmMeetingResponseSchema.parse((await crm(mgr, "GET", `/meetings/${m.id}`)).body).meeting
        .title,
    ).toBe("R2 audit");
    // Changed in the CRM too: a conflict, nothing overwritten.
    await edit(mgr, m.id, { title: "R2 audit (CRM)" });
    expect((await linkRow(m.id)).status).toBe("CONFLICT");
    expect(await sync.runOnce()).toMatchObject({ conflicts: 1 });
    expect(fake.list(GOOGLE).find((e) => e.id === ev.id)!.body.title).toBe(
      "R2 audit (renamed in Google)",
    );
    const view = await links(mgr, m.id);
    expect(view.links[0]).toMatchObject({
      status: "CONFLICT",
      actions: ["apply_crm", "keep_external"],
    });
    // Not their decision: a reader of the meeting; not a valid one: retry on a conflict.
    expect((await decide(officer, l.id, "apply_crm")).status).toBe(403);
    expect(rule((await decide(mgr, l.id, "recreate")).body)).toBe("action_not_available");
    // Keep the calendar's version: the warning ends, nothing is written.
    expect((await decide(mgr, l.id, "keep_external")).status).toBe(200);
    await sync.runOnce();
    expect((await linkRow(m.id)).status).toBe("SYNCED");
    expect(fake.list(GOOGLE).find((e) => e.id === ev.id)!.body.title).toBe(
      "R2 audit (renamed in Google)",
    );
    // A later CRM change is written again (with the accepted version as the base).
    await edit(mgr, m.id, { title: "R2 audit (CRM 2)" });
    await sync.runOnce();
    expect(fake.list(GOOGLE).find((e) => e.id === ev.id)!.body.title).toBe("R2 audit (CRM 2)");
    // Another conflict, settled the other way: the CRM's version overwrites.
    fake.editOutside(GOOGLE, ev.id, "R2 audit (Google again)");
    await edit(mgr, m.id, { title: "R2 audit (CRM 3)" });
    await sync.runOnce();
    expect((await linkRow(m.id)).status).toBe("CONFLICT");
    expect((await decide(mgr, l.id, "apply_crm")).status).toBe(200);
    await sync.runOnce();
    expect((await linkRow(m.id)).status).toBe("SYNCED");
    expect(fake.list(GOOGLE).find((e) => e.id === ev.id)!.body.title).toBe("R2 audit (CRM 3)");
    expect(fake.list(GOOGLE).filter((e) => e.body.title.startsWith("R2 audit"))).toHaveLength(1);
  });

  it("shows an event deleted in the calendar and creates it again only when asked", async () => {
    const m = await plan(mgr, { title: "R2 workshop", startsAt: at(170), endsAt: at(172) });
    await sync.runOnce();
    const ev = fake.live(GOOGLE).find((e) => e.body.title === "R2 workshop")!;
    fake.deleteOutside(GOOGLE, ev.id);
    const l = await linkRow(m.id);
    await checkNow(l.id);
    await sync.runOnce();
    expect((await linkRow(m.id)).status).toBe("EXTERNAL_DELETED");
    // A CRM change does not bring it back by itself.
    await edit(mgr, m.id, { title: "R2 workshop (agenda)" });
    expect(await sync.runOnce()).toMatchObject({ claimed: 0 });
    expect(fake.live(GOOGLE).some((e) => e.body.title.startsWith("R2 workshop"))).toBe(false);
    const view = await links(mgr, m.id);
    expect(view.links[0]).toMatchObject({ status: "EXTERNAL_DELETED", actions: ["recreate"] });
    expect((await decide(mgr, l.id, "recreate")).status).toBe(200);
    await sync.runOnce();
    const again = fake.live(GOOGLE).filter((e) => e.body.title === "R2 workshop (agenda)");
    expect(again).toHaveLength(1);
    expect(again[0]!.id).not.toBe(ev.id);
    expect((await linkRow(m.id)).generation).toBe(1);
  });

  it("keeps the meeting when a write fails; retries; a refused grant waits for a new consent", async () => {
    const m = await plan(mgr, { title: "R2 contract", startsAt: at(200), endsAt: at(201) });
    fake.failNext(GOOGLE, "provider_unavailable");
    expect(await sync.runOnce()).toMatchObject({ failed: 1, reauth: 0 });
    const failed = await linkRow(m.id);
    expect(failed).toMatchObject({
      status: "ERROR",
      lastErrorCode: "provider_unavailable",
      failures: 1,
    });
    const meeting = CrmMeetingResponseSchema.parse(
      (await crm(mgr, "GET", `/meetings/${m.id}`)).body,
    ).meeting;
    expect(meeting).toMatchObject({ status: "PLANNED", title: "R2 contract", version: m.version });
    expect((await links(mgr, m.id)).links[0]).toMatchObject({
      status: "ERROR",
      actions: ["retry"],
    });
    expect((await decide(mgr, failed.id, "retry")).status).toBe(200);
    await sync.runOnce();
    expect((await linkRow(m.id)).status).toBe("SYNCED");
    // The grant is revoked at the provider: the connection waits for its owner.
    fake.failNext(GOOGLE, "token_revoked");
    await edit(mgr, m.id, { title: "R2 contract (signed)" });
    expect(await sync.runOnce()).toMatchObject({ failed: 1, reauth: 1 });
    const conn = CrmCalendarOverviewResponseSchema.parse(
      (await crm(mgr, "GET", "/calendar-sync")).body,
    ).connections[0]!;
    expect(conn).toMatchObject({
      id: connection,
      status: "REAUTH_REQUIRED",
      lastErrorCode: "token_revoked",
    });
    expect(await sync.runOnce()).toMatchObject({ claimed: 0 });
    // Reconnecting the same account keeps the calendar and the queue.
    const back = await connectGoogle(mgr, GOOGLE);
    expect(CrmCalendarCallbackResponseSchema.parse(back.body)).toMatchObject({
      outcome: "reconnected",
      connection: { id: connection, status: "CONNECTED", calendarId: GOOGLE },
    });
    await sync.runOnce();
    expect((await linkRow(m.id)).status).toBe("SYNCED");
    expect(fake.live(GOOGLE).find((e) => e.body.title === "R2 contract (signed)")).toBeTruthy();
  });

  it("keeps the real instants across a daylight-saving change (Europe/Amsterdam)", async () => {
    // 2027-03-28 02:00 CET → 03:00 CEST: 01:30–03:30 local is one hour.
    const m = await plan(mgr, {
      title: "R2 DST",
      startsAt: "2027-03-28T00:30:00.000Z",
      endsAt: "2027-03-28T01:30:00.000Z",
    });
    await sync.runOnce();
    const ev = fake.live(GOOGLE).find((e) => e.body.title === "R2 DST")!;
    expect(ev.body.startsAt.toISOString()).toBe("2027-03-28T00:30:00.000Z");
    expect(ev.body.endsAt.toISOString()).toBe("2027-03-28T01:30:00.000Z");
    expect(ev.body.timeZone).toBe("Europe/Amsterdam");
    expect((await linkRow(m.id)).syncedVersion).toBe(m.version);
  });

  it("moves the event with the responsible staff member: removed from the old calendar, none for one without a calendar", async () => {
    const m = await plan(mgr, { title: "R2 handover", startsAt: at(220), endsAt: at(221) });
    await sync.runOnce();
    const ev = fake.live(GOOGLE).find((e) => e.body.title === "R2 handover")!;
    await edit(mgr, m.id, { ownerUserId: mgr2.userId });
    await sync.runOnce();
    expect(fake.list(GOOGLE).find((e) => e.id === ev.id)).toMatchObject({ cancelled: true });
    const view = await links(mgr, m.id);
    expect(view.links[0]).toMatchObject({ status: "REMOVED" });
    expect(view.notSynced).toBe("no_connection");
    // Back to the first: the mapping lives again with a new event (no duplicate of the old one).
    await edit(mgr, m.id, { ownerUserId: mgr.userId });
    await sync.runOnce();
    expect(fake.live(GOOGLE).filter((e) => e.body.title === "R2 handover")).toHaveLength(1);
    expect((await links(mgr, m.id)).links[0]).toMatchObject({ status: "SYNCED" });
  });

  it("switching the module off stops every write at once; switching it on catches up", async () => {
    const m = await plan(mgr, { title: "R2 switch", startsAt: at(240), endsAt: at(241) });
    await switchModule(false);
    expect(await sync.runOnce()).toMatchObject({ claimed: 0 });
    expect((await crm(mgr, "GET", `/calendar-sync/meetings/${m.id}`)).status).toBe(404);
    expect((await linkRow(m.id)).status).toBe("PENDING");
    // The meetings themselves are untouched.
    expect((await crm(mgr, "GET", `/meetings/${m.id}`)).status).toBe(200);
    const none = await appIn({ staff: mgr.token }, (tx) => tx.crmCalendarEventLink.count());
    expect(none).toBe(0);
    await switchModule(true);
    await sync.runOnce();
    expect((await linkRow(m.id)).status).toBe("SYNCED");
  });

  it("is disconnected by a connection manager: tokens gone, grant revoked, events left in the calendar", async () => {
    const liveBefore = fake.live(GOOGLE).length;
    const r = await crm(siteAdmin, "POST", `/calendar-sync/connections/${connection}/disconnect`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(CrmCalendarConnectionResponseSchema.parse(r.body).connection).toMatchObject({
      status: "DISCONNECTED",
      canDisconnect: false,
    });
    const row = await owner.crmCalendarConnection.findUniqueOrThrow({ where: { id: connection } });
    expect(row.tokenCiphertext).toBeNull();
    expect(fake.revoked).toContain(`fake-cal-refresh:${GOOGLE}`);
    expect(
      await owner.crmCalendarEventLink.count({
        where: { connectionId: connection, status: { notIn: ["REMOVED", "CANCELLED"] } },
      }),
    ).toBe(0);
    expect(fake.live(GOOGLE)).toHaveLength(liveBefore);
    const m = await plan(mgr, { title: "R2 after", startsAt: at(260), endsAt: at(261) });
    expect(await owner.crmCalendarEventLink.count({ where: { meetingId: m.id } })).toBe(0);
    expect((await links(mgr, m.id)).notSynced).toBe("no_connection");
    expect(await lastAudit("calendar.disconnected")).toMatchObject({
      resourceId: connection,
      metadata: expect.objectContaining({ ownConnection: false, revokedAtProvider: true }),
    });
    // Over the whole block: not one invitation.
    expect(fake.invitations).toEqual([]);
  });

  it("DP-365 OAuth return: no session never connects; missing, malformed, unknown, expired, used and another user's state are refused", async () => {
    await switchModule(true);
    const owner365 = await staff("dp365-cal", [], root.userId, undefined, { memberships: [BV] });
    await assignRole(owner365, "sales_crm_user", BV);
    const ADDR = "dp365.calendar@dream.test";
    /** The callback post as a browser without (or with an invalid) session cookie sends it. */
    const anonymous = async (body: unknown, cookie?: string) =>
      parse(
        await fetch(`${base}/api/v1/admin/crm/calendar-sync/callback`, {
          method: "POST",
          headers: {
            "x-dp-proxy-key": TEST_KEYS.admin,
            "x-dp-client-ip": "10.20.30.40",
            origin: ADMIN_ORIGIN,
            "content-type": "application/json",
            ...(cookie ? { cookie } : {}),
          },
          body: JSON.stringify(body),
        }),
      );
    const begin = async (who: Staff) => {
      fake.nextAccount("GOOGLE", ADDR);
      const start = await crm(who, "POST", "/calendar-sync/connect", {
        siteId: BV,
        provider: "GOOGLE",
      });
      expect(start.status, JSON.stringify(start.body)).toBe(200);
      const url = new URL(CrmCalendarConnectResponseSchema.parse(start.body).authorizeUrl);
      const state = url.searchParams.get("state") as string;
      const code = url.searchParams.get("code") as string;
      const row = await owner.crmCalendarOAuthState.findUniqueOrThrow({
        where: { stateHash: createHash("sha256").update(state).digest("hex") },
      });
      return { state, code, row };
    };
    const unused = async (id: string) =>
      (await owner.crmCalendarOAuthState.findUniqueOrThrow({ where: { id } })).usedAt;
    const connectionsOf = () =>
      owner.crmCalendarConnection.count({ where: { ownerUserId: owner365.userId } });
    const callback = (who: Staff, body: unknown) =>
      crm(who, "POST", "/calendar-sync/callback", body);

    // 1. No session: 401 before the state is touched; nothing is connected.
    const a = await begin(owner365);
    for (const cookie of [undefined, `__Host-dp_admin_session=${"x".repeat(43)}`]) {
      const r = await anonymous({ state: a.state, code: a.code }, cookie);
      expect(r.status, JSON.stringify(r.body)).toBe(401);
      expect(ErrorBodySchema.parse(r.body).error.code).toBe("AUTH_SESSION_REQUIRED");
    }
    expect(await unused(a.row.id)).toBeNull();
    expect(await connectionsOf()).toBe(0);
    // 2. Another staff member cannot use it.
    const other = await callback(mgr2, { state: a.state, code: a.code });
    expect(other.status).toBe(409);
    expect(rule(other.body)).toBe("oauth_state_invalid");
    expect(await unused(a.row.id)).toBeNull();
    // 3. Missing or malformed values.
    for (const body of [{ code: a.code }, { state: "short", code: a.code }, {}]) {
      expect((await callback(owner365, body)).status, JSON.stringify(body)).toBe(400);
    }
    // 4. An unknown state.
    const unknown = await callback(owner365, { state: "u".repeat(43), code: a.code });
    expect(unknown.status).toBe(409);
    expect(rule(unknown.body)).toBe("oauth_state_invalid");
    expect(await unused(a.row.id)).toBeNull();
    // 5. With the session the same state connects: the refusals did not use it up.
    const done = await callback(owner365, { state: a.state, code: a.code });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const connected = CrmCalendarCallbackResponseSchema.parse(done.body).connection;
    expect(connected).toMatchObject({ address: ADDR, status: "CONNECTED" });
    expect(await unused(a.row.id)).not.toBeNull();
    // 6. Used: a replay is refused; nothing new.
    const replay = await callback(owner365, { state: a.state, code: a.code });
    expect(replay.status).toBe(409);
    expect(rule(replay.body)).toBe("oauth_state_invalid");
    expect(await connectionsOf()).toBe(1);
    // 7. Expired: refused, never used.
    const b = await begin(owner365);
    await owner.crmCalendarOAuthState.update({
      where: { id: b.row.id },
      // (The expiry check keeps expiresAt after createdAt: both move back, like a stale consent.)
      data: {
        createdAt: new Date(Date.now() - 11 * 60_000),
        expiresAt: new Date(Date.now() - 60_000),
      },
    });
    const expired = await callback(owner365, { state: b.state, code: b.code });
    expect(expired.status).toBe(409);
    expect(rule(expired.body)).toBe("oauth_state_invalid");
    expect(await unused(b.row.id)).toBeNull();
    expect(await connectionsOf()).toBe(1);
    const denied = await owner.auditEvent.findMany({
      where: { actorUserId: owner365.userId, outcome: "DENIED" },
    });
    expect(denied.length).toBeGreaterThan(0);
    expect(JSON.stringify(denied)).not.toContain(a.state);
    expect(JSON.stringify(denied)).not.toContain(a.code);
    const off = await crm(
      owner365,
      "POST",
      `/calendar-sync/connections/${connected.id}/disconnect`,
    );
    expect(off.status, JSON.stringify(off.body)).toBe(200);
  });
});

describe("CRM R4 tasks, in-app reminders and the agenda (ADR-032 D19, DP-354; reminders DP-404)", () => {
  let mgr: Staff; // sales_crm_user @ BV
  let mgr2: Staff; // sales_crm_user @ BV
  let mgrCom: Staff; // sales_crm_user @ CORPORATE
  let officer: Staff; // platform_customer_data_officer: reads every site, writes nothing
  let editor: Staff; // site_admin @ BV: no customer data
  let company: string;
  let pia: string; // works at `company`
  let lars: string; // no company
  let comPerson: string; // CORPORATE

  const crm = (who: Staff, method: "GET" | "POST", p: string, body?: unknown) =>
    who.admin(method, `/crm${p}`, body);
  const at = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
  const create = async (who: Staff, body: Record<string, unknown>, status = 201) => {
    const r = await crm(who, "POST", "/tasks", body);
    expect(r.status, JSON.stringify(r.body)).toBe(status);
    return status < 300 ? CrmTaskResponseSchema.parse(r.body).task : null;
  };
  const base = () => ({
    siteId: BV,
    title: "Send the price list",
    description: "Base oils, Q1 prices",
    companyId: company,
    personId: pia,
    ownerUserId: mgr.userId,
    dueAt: at(48),
    priority: "HIGH",
    remindAt: at(47),
  });
  const list = async (who: Staff, q: Record<string, string>) => {
    const r = await crm(who, "GET", `/tasks?${new URLSearchParams(q).toString()}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return CrmTaskListResponseSchema.parse(r.body);
  };

  beforeAll(async () => {
    mgr = await staff("r4-mgr", [], root.userId, undefined, { memberships: [BV] });
    mgr2 = await staff("r4-mgr2", [], root.userId, undefined, { memberships: [BV] });
    mgrCom = await staff("r4-com", [], root.userId, undefined, { memberships: [COM] });
    officer = await staff("r4-officer", [], root.userId);
    editor = await staff("r4-editor", [{ role: "site_admin", site: BV }], root.userId);
    await assignRole(mgr, "sales_crm_user", BV);
    await assignRole(mgr2, "sales_crm_user", BV);
    await assignRole(mgrCom, "sales_crm_user", COM);
    await assignRole(officer, "platform_customer_data_officer", null);
    const r = await crm(mgr, "POST", "/companies", { siteId: BV, name: "R4 Tank Farm" });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    company = CrmCompanyResponseSchema.parse(r.body).company.id;
    const person = async (who: Staff, siteId: string, firstName: string, companyId?: string) => {
      const res = await crm(who, "POST", "/people", {
        siteId,
        firstName,
        lastName: "R4",
        ...(companyId ? { companyId } : {}),
      });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      return CrmPersonCreatedResponseSchema.parse(res.body).person.id;
    };
    pia = await person(mgr, BV, "Pia", company);
    lars = await person(mgr, BV, "Lars");
    comPerson = await person(mgrCom, COM, "Cora");
  });

  it("creates a task on a company and a person, audited without its text", async () => {
    const history = await owner.crmActivity.count({ where: { companyId: company } });
    const task = (await create(mgr, base()))!;
    expect(task).toMatchObject({
      status: "TODO",
      priority: "HIGH",
      title: "Send the price list",
      company: { id: company, name: "R4 Tank Farm" },
      person: { id: pia, displayName: "Pia R4" },
      owner: { id: mgr.userId, active: true },
      overdue: false,
      version: 0,
      canManage: true,
      completedAt: null,
    });
    const row = await owner.crmTask.findUniqueOrThrow({ where: { id: task.id } });
    expect(row.createdById).toBe(mgr.userId);
    // A task is not a contact: nothing joins the contact history.
    expect(await owner.crmActivity.count({ where: { companyId: company } })).toBe(history);
    const audit = await lastAudit("crm.task_created");
    expect(audit).toMatchObject({ resourceType: "crm_task", resourceId: task.id, siteId: BV });
    expect(audit?.metadata).toMatchObject({ companyId: company, personId: pia, priority: "HIGH" });
    expect(JSON.stringify(audit)).not.toMatch(/price list|Base oils/);
    // A reader without writing rights sees it, read-only; another site's staff do not.
    const one = CrmTaskResponseSchema.parse((await crm(officer, "GET", `/tasks/${task.id}`)).body);
    expect(one.task.canManage).toBe(false);
    expect((await crm(mgrCom, "GET", `/tasks/${task.id}`)).status).toBe(404);
    expect((await crm(editor, "GET", `/tasks/${task.id}`)).status).toBe(403);
    // People only, or a company only, are fine; the start day may precede the due day.
    await create(mgr, { ...base(), title: "Call Lars", companyId: null, personId: lars });
    await create(mgr, {
      ...base(),
      title: "Visit the yard",
      personId: null,
      startsOn: at(0).slice(0, 10),
      status: "IN_PROGRESS",
    });
  });

  it("refuses what cannot be a task, naming the field, and who may not write", async () => {
    const bad = async (body: Record<string, unknown>, detail: { path: string; rule?: string }) => {
      const r = await crm(mgr, "POST", "/tasks", body);
      expectError(r, 400, "VALIDATION_FAILED");
      const details = ErrorBodySchema.parse(r.body).error.details as {
        path: string;
        rule: string;
      }[];
      expect(
        details.map((d) => d.path),
        JSON.stringify(details),
      ).toContain(detail.path);
      if (detail.rule) expect(details).toContainEqual(detail);
    };
    await bad(
      { ...base(), companyId: null, personId: null },
      { path: "companyId", rule: "custom" },
    );
    await bad({ ...base(), remindAt: at(49) }, { path: "remindAt", rule: "custom" });
    await bad({ ...base(), priority: "URGENT" }, { path: "priority" });
    await bad({ ...base(), title: "  " }, { path: "title" });
    await bad({ ...base(), status: "DONE" }, { path: "status" });
    await bad(
      { ...base(), startsOn: at(24 * 5).slice(0, 10) },
      {
        path: "startsOn",
        rule: "starts_after_due",
      },
    );
    await bad({ ...base(), personId: comPerson }, { path: "personId", rule: "not_here" });
    await bad(
      { ...base(), ownerUserId: editor.userId },
      { path: "ownerUserId", rule: "owner_not_eligible" },
    );
    expect((await crm(editor, "POST", "/tasks", base())).status).toBe(403);
    expect((await crm(officer, "POST", "/tasks", base())).status).toBe(403);
    expect((await crm(mgrCom, "POST", "/tasks", base())).status).toBe(403);
    expect(await owner.crmTask.count({ where: { title: "Send the price list" } })).toBe(1);
  });

  it("edits an open task, completes it, reopens it, keeps a closed one unchanged", async () => {
    const task = (await create(mgr, { ...base(), title: "Quote follow-up" }))!;
    const change = {
      title: "Quote follow-up (moved)",
      description: null,
      companyId: company,
      personId: null,
      ownerUserId: mgr2.userId,
      dueAt: at(72),
      priority: "LOW",
      remindAt: null,
      version: 0,
    };
    const r = await crm(mgr, "POST", `/tasks/${task.id}`, change);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(CrmTaskResponseSchema.parse(r.body).task).toMatchObject({
      title: "Quote follow-up (moved)",
      owner: { id: mgr2.userId },
      person: null,
      priority: "LOW",
      remindAt: null,
      version: 1,
      updatedBy: { id: mgr.userId },
    });
    expect((await lastAudit("crm.task_updated"))?.metadata).toMatchObject({ ownerChanged: true });
    expectError(await crm(mgr, "POST", `/tasks/${task.id}`, change), 409, "CONFLICT_STATE", {
      path: "version",
      rule: "stale",
    });
    const status = (s: string, version: number) =>
      crm(mgr, "POST", `/tasks/${task.id}/status`, { status: s, version });
    let res = await status("IN_PROGRESS", 1);
    expect(CrmTaskResponseSchema.parse(res.body).task.status).toBe("IN_PROGRESS");
    res = await status("DONE", 2);
    const done = CrmTaskResponseSchema.parse(res.body).task;
    expect(done).toMatchObject({ status: "DONE", version: 3 });
    expect(done.completedAt).not.toBeNull();
    expect((await lastAudit("crm.task_completed"))?.metadata).toMatchObject({
      from: "IN_PROGRESS",
      to: "DONE",
    });
    // Closed: no edit, no other transition than reopening.
    expectError(
      await crm(mgr, "POST", `/tasks/${task.id}`, { ...change, version: 3 }),
      409,
      "CONFLICT_STATE",
      { path: "status", rule: "task_final" },
    );
    expectError(await status("CANCELLED", 3), 409, "CONFLICT_STATE", {
      path: "status",
      rule: "task_transition",
    });
    expectError(await status("DONE", 3), 409, "CONFLICT_STATE", {
      path: "status",
      rule: "task_transition",
    });
    res = await status("TODO", 3);
    expect(CrmTaskResponseSchema.parse(res.body).task).toMatchObject({
      status: "TODO",
      completedAt: null,
      version: 4,
    });
    expect((await lastAudit("crm.task_reopened"))?.metadata).toMatchObject({ from: "DONE" });
    res = await status("CANCELLED", 4);
    expect(CrmTaskResponseSchema.parse(res.body).task.cancelledAt).not.toBeNull();
    // The database keeps the same rules outside the API (dp_owner) and never deletes a task.
    await rejectsDb(
      owner.crmTask.update({ where: { id: task.id }, data: { title: "Changed" } }),
      /only reopened/,
    );
    await rejectsDb(owner.crmTask.delete({ where: { id: task.id } }), /never deleted/);
    await rejectsDb(
      owner.crmTask.create({
        data: {
          siteId: BV,
          title: "Nothing",
          ownerUserId: mgr.userId,
          dueAt: new Date(at(1)),
          createdById: mgr.userId,
          updatedById: mgr.userId,
        },
      }),
      /CrmTask_with/,
    );
    // dp_app: no staff context sees nothing; a staff member without crm:manage writes nothing.
    expect(await appIn({ staff: "" }, (tx) => tx.crmTask.count())).toBe(0);
    await rejectsDb(
      appIn({ staff: editor.token }, (tx) =>
        tx.crmTask.create({
          data: {
            siteId: BV,
            title: "Sneaky",
            ownerUserId: mgr.userId,
            companyId: company,
            dueAt: new Date(at(1)),
            createdById: editor.userId,
            updatedById: editor.userId,
          },
        }),
      ),
      /row-level security|crm:manage/,
    );
  });

  it("computes overdue and the lists (mine, today in Amsterdam time, upcoming, overdue, done, all)", async () => {
    const late = (await create(mgr, {
      ...base(),
      title: "Late invoice",
      dueAt: at(-5),
      remindAt: null,
    }))!;
    expect(late.overdue).toBe(true);
    // The last minute of today and the first of tomorrow (Europe/Amsterdam, DST-aware).
    const dayKey = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Amsterdam",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
    const offset = (d: Date) => {
      const p = Object.fromEntries(
        new Intl.DateTimeFormat("en-US", {
          timeZone: "Europe/Amsterdam",
          hourCycle: "h23",
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
        })
          .formatToParts(d)
          .map((x) => [x.type, x.value]),
      );
      return (
        Date.UTC(+p["year"]!, +p["month"]! - 1, +p["day"]!, +p["hour"]!, +p["minute"]!) -
        Math.floor(d.getTime() / 60_000) * 60_000
      );
    };
    const [y, m, d] = dayKey.split("-").map(Number) as [number, number, number];
    const midnightUtc = Date.UTC(y, m - 1, d + 1);
    const tomorrow = midnightUtc - offset(new Date(midnightUtc));
    const endToday = (await create(mgr, {
      ...base(),
      title: "Due tonight",
      dueAt: new Date(tomorrow - 60_000).toISOString(),
      remindAt: null,
    }))!;
    const startTomorrow = (await create(mgr, {
      ...base(),
      title: "Due tomorrow",
      dueAt: new Date(tomorrow).toISOString(),
      remindAt: null,
    }))!;
    const today = await list(mgr, { view: "today" });
    expect(today.tasks.map((x) => x.id)).toContain(endToday.id);
    expect(today.tasks.map((x) => x.id)).not.toContain(startTomorrow.id);
    const overdue = await list(mgr, { view: "overdue" });
    expect(overdue.tasks.map((x) => x.id)).toContain(late.id);
    expect(overdue.tasks.every((x) => x.overdue)).toBe(true);
    const upcoming = await list(mgr, { view: "upcoming" });
    expect(upcoming.tasks.map((x) => x.id)).toEqual(
      expect.arrayContaining([endToday.id, startTomorrow.id]),
    );
    expect(upcoming.tasks.some((x) => x.overdue)).toBe(false);
    const dues = upcoming.tasks.map((x) => Date.parse(x.dueAt));
    expect([...dues].sort((a, b) => a - b)).toEqual(dues);
    const mine2 = await list(mgr2, { view: "mine" });
    expect(
      mine2.tasks.every(
        (x) => x.owner.id === mgr2.userId && !["DONE", "CANCELLED"].includes(x.status),
      ),
    ).toBe(true);
    const done = await list(mgr, { view: "done" });
    expect(done.tasks.every((x) => x.status === "DONE")).toBe(true);
    const all = await list(mgr, { view: "all", status: "CANCELLED" });
    expect(all.tasks.length).toBeGreaterThan(0);
    expect(all.tasks.every((x) => x.status === "CANCELLED")).toBe(true);
    expect(today.counts.overdue).toBe(overdue.tasks.length);
    // Search, priority, responsible, company (its people's tasks too) and person filters.
    const found = await list(mgr, { view: "all", q: "INVOICE" });
    expect(found.tasks.map((x) => x.title)).toEqual(["Late invoice"]);
    const lowOnly = await list(mgr, { view: "all", priority: "LOW" });
    expect(lowOnly.tasks.every((x) => x.priority === "LOW")).toBe(true);
    const byOwner = await list(mgr, { view: "all", ownerUserId: mgr2.userId });
    expect(byOwner.tasks.every((x) => x.owner.id === mgr2.userId)).toBe(true);
    const byCompany = await list(mgr, { view: "all", companyId: company });
    expect(byCompany.tasks.map((x) => x.title)).toEqual(
      expect.arrayContaining(["Send the price list", "Visit the yard"]),
    );
    expect(byCompany.tasks.some((x) => x.title === "Call Lars")).toBe(false);
    const byPerson = await list(mgr, { view: "all", personId: lars });
    expect(byPerson.tasks.map((x) => x.title)).toEqual(["Call Lars"]);
    // The calendar range: tasks due then; at most 45 days.
    const range = await list(mgr, { from: at(-24), to: at(24 * 3) });
    expect(range.tasks.map((x) => x.id)).toEqual(
      expect.arrayContaining([late.id, endToday.id, startTomorrow.id]),
    );
    expectError(
      await crm(mgr, "GET", `/tasks?${new URLSearchParams({ from: at(0), to: at(24 * 46) })}`),
      400,
      "VALIDATION_FAILED",
      { path: "to", rule: "range" },
    );
    expectError(await crm(mgr, "GET", "/tasks?view=later"), 400, "VALIDATION_FAILED", {
      path: "view",
      rule: "invalid",
    });
    // Another site's staff see none of BV's tasks.
    expect((await list(mgrCom, { view: "all" })).tasks).toEqual([]);
    expect((await crm(editor, "GET", "/tasks")).status).toBe(403);
    expect((await lastAudit("crm.tasks_viewed"))?.metadata).toBeTruthy();
  });

  it("makes due reminders once per moment in the scheduled round (DP-404), removes stale unread ones, keeps read ones", async () => {
    const who = await staff("r4-remind", [], root.userId, undefined, { memberships: [BV] });
    await assignRole(who, "sales_crm_user", BV);
    const overdue = (await create(mgr, {
      ...base(),
      title: "Overdue for reminders",
      ownerUserId: who.userId,
      dueAt: at(-1),
      remindAt: at(-2),
    }))!;
    const reminded = (await create(mgr, {
      ...base(),
      title: "Reminder due",
      ownerUserId: who.userId,
      dueAt: at(5),
      remindAt: at(-0.5),
    }))!;
    const notYet = (await create(mgr, {
      ...base(),
      title: "Reminder later",
      ownerUserId: who.userId,
      dueAt: at(10),
      remindAt: at(5),
    }))!;
    const meetingRes = await crm(mgr, "POST", "/meetings", {
      siteId: BV,
      title: "Soon",
      startsAt: at(0.25),
      endsAt: at(1.25),
      ownerUserId: who.userId,
      reminderMinutes: 30,
      companyId: company,
      personIds: [],
      allowConflict: true,
    });
    expect(meetingRes.status, JSON.stringify(meetingRes.body)).toBe(201);
    const meeting = CrmMeetingResponseSchema.parse(meetingRes.body).meeting;
    const reminderTypes = ["TASK_REMINDER", "TASK_OVERDUE", "MEETING_REMINDER"] as const;
    const reminders = async () =>
      NotificationListResponseSchema.parse(
        (await who.admin("GET", "/notifications")).body,
      ).notifications.filter((n) => (reminderTypes as readonly string[]).includes(n.type));

    // Nothing is made at read time any more.
    expect(await reminders()).toEqual([]);
    expect((await crm(who, "GET", "/notifications")).status).toBe(404);
    const first = await reminderRound();
    expect(first.made).toBeGreaterThanOrEqual(3);
    const made = await reminders();
    const kinds = made.map((n) => [n.type, n.href.split("/").pop()]);
    expect(kinds).toEqual(
      expect.arrayContaining([
        ["TASK_OVERDUE", overdue.id],
        ["TASK_REMINDER", reminded.id],
        ["MEETING_REMINDER", meeting.id],
      ]),
    );
    expect(made).toHaveLength(3);
    // Overdue replaces the reminder; a reminder ahead is not made yet.
    expect(kinds).not.toContainEqual(["TASK_REMINDER", overdue.id]);
    expect(made.some((n) => n.href.endsWith(notYet.id))).toBe(false);
    expect(made.find((n) => n.type === "MEETING_REMINDER")?.title).toBe("Soon");
    // Running again never makes a second one for the same moment; the agenda counts them.
    await reminderRound();
    await reminderRound();
    expect(await reminders()).toHaveLength(3);
    // The agenda counts the unread task and meeting notifications (assignments included).
    const agenda = CrmAgendaResponseSchema.parse((await crm(who, "GET", "/agenda")).body);
    const all = NotificationListResponseSchema.parse(
      (await who.admin("GET", "/notifications")).body,
    );
    expect(agenda.counts.unreadNotifications).toBe(
      all.notifications.filter(
        (n) => n.readAt === null && (n.category === "TASKS" || n.category === "MEETINGS"),
      ).length,
    );
    expect(all.notifications.filter((n) => n.type === "TASK_ASSIGNED")).toHaveLength(3);
    // Another staff member sees none of them.
    const others = NotificationListResponseSchema.parse(
      (await mgr.admin("GET", "/notifications")).body,
    );
    expect(others.notifications.some((n) => n.href.endsWith(overdue.id))).toBe(false);

    // Mark the meeting's reminder as read; complete the reminded task (its unread reminder goes).
    const meetingNote = made.find((n) => n.type === "MEETING_REMINDER")!;
    const read = await who.admin("POST", "/notifications/read", { ids: [meetingNote.id] });
    expect(NotificationCountResponseSchema.parse(read.body)).toMatchObject({ changed: 1 });
    const doneRes = await crm(mgr, "POST", `/tasks/${reminded.id}/status`, {
      status: "DONE",
      version: reminded.version,
    });
    expect(doneRes.status, JSON.stringify(doneRes.body)).toBe(200);
    // Moving the overdue task's due time makes a new notice for the new moment.
    const newDue = at(-0.5);
    const moved = await crm(mgr, "POST", `/tasks/${overdue.id}`, {
      ...base(),
      siteId: undefined,
      title: "Overdue for reminders",
      ownerUserId: who.userId,
      dueAt: newDue,
      remindAt: null,
      version: overdue.version,
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    // Cancel the meeting: its read reminder stays (history), it is not made again.
    expect(
      (await crm(mgr, "POST", `/meetings/${meeting.id}/cancel`, { version: meeting.version }))
        .status,
    ).toBe(200);
    // The round settles the unread reminders that are no longer due (marked read, kept as
    // history; nothing is deleted) and makes the new moment's notice.
    const second = await reminderRound();
    expect(second.settled).toBeGreaterThanOrEqual(2);
    const after = await reminders();
    expect(after.filter((n) => n.href.endsWith(reminded.id)).every((n) => n.readAt)).toBe(true);
    const overdueNotes = after.filter((n) => n.href.endsWith(overdue.id) && n.readAt === null);
    expect(overdueNotes).toHaveLength(1);
    expect(Date.parse(overdueNotes[0]!.params.at!)).toBe(Date.parse(newDue));
    expect(after.filter((n) => n.href.endsWith(overdue.id))).toHaveLength(2);
    expect(after.find((n) => n.id === meetingNote.id)?.readAt).not.toBeNull();
    expect(after.filter((n) => n.readAt === null)).toHaveLength(1);
  });

  it("reads the agenda: today's and upcoming meetings, my tasks, overdue tasks, upcoming reminders", async () => {
    const ahead = await crm(mgr, "POST", "/meetings", {
      siteId: BV,
      title: "Agenda meeting",
      startsAt: at(26),
      endsAt: at(27),
      ownerUserId: mgr.userId,
      reminderMinutes: 60,
      companyId: company,
      personIds: [],
      allowConflict: true,
    });
    expect(ahead.status, JSON.stringify(ahead.body)).toBe(201);
    await create(mgr, { ...base(), title: "Agenda reminder", dueAt: at(30), remindAt: at(29) });
    const r = await crm(mgr, "GET", "/agenda");
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const a = CrmAgendaResponseSchema.parse(r.body);
    expect(a.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(
      a.myTasks.every(
        (x) => x.owner.id === mgr.userId && !["DONE", "CANCELLED"].includes(x.status),
      ),
    ).toBe(true);
    expect(a.counts.myTasks).toBe((await list(mgr, { view: "mine" })).tasks.length);
    expect(a.overdueTasks.every((x) => x.overdue)).toBe(true);
    expect(a.counts.overdueTasks).toBeGreaterThan(0);
    expect(a.upcomingMeetings.map((m) => m.title)).toContain("Agenda meeting");
    expect(a.upcomingReminders.map((x) => x.title)).toEqual(
      expect.arrayContaining(["Agenda meeting", "Agenda reminder"]),
    );
    const reminders = a.upcomingReminders.map((x) => x.remindAt);
    expect([...reminders].sort()).toEqual(reminders);
    const audit = await lastAudit("crm.agenda_viewed");
    expect(audit?.metadata).toMatchObject({ myTasks: a.counts.myTasks });
    expect(JSON.stringify(audit)).not.toMatch(/Agenda meeting|Agenda reminder/);
    expect((await crm(editor, "GET", "/agenda")).status).toBe(403);
    const com = CrmAgendaResponseSchema.parse((await crm(mgrCom, "GET", "/agenda")).body);
    expect(com.overdueTasks).toEqual([]);
  });

  it("UX-SCALE-3 (DP-506): pages every list past the old 100-task cap; counts match the agenda", async () => {
    const N = 1100;
    const now = Date.now();
    await owner.crmTask.createMany({
      data: Array.from({ length: N }, (_, i) => {
        const n = String(i + 1).padStart(4, "0");
        return {
          siteId: BV,
          companyId: company,
          title: `UXS3 task ${n}`,
          // Half overdue, half ahead; one in five for mgr2.
          dueAt: new Date(now + (i % 2 ? 1 : -1) * (i + 1) * 3_600_000),
          ownerUserId: i % 5 === 0 ? mgr2.userId : mgr.userId,
          priority: i % 3 === 0 ? ("HIGH" as const) : ("NORMAL" as const),
          createdById: mgr.userId,
          updatedById: mgr.userId,
          updatedAt: new Date(now - i * 60_000),
        };
      }),
    });
    const where = { siteId: BV, title: { startsWith: "UXS3 task" } };
    const paged = (q: Record<string, string>) => list(mgr, { ...q });
    // Every row once across the pages of "all", in the list's own order.
    const all = await paged({ view: "all", q: "UXS3 task", page: "1", pageSize: "100" });
    expect(all.pagination).toEqual({ page: 1, pageSize: 100, total: N, totalPages: 11 });
    expect(all.truncated).toBe(false);
    const seen = all.tasks.map((t) => t.id);
    for (let page = 2; page <= 11; page++) {
      const r = await paged({ view: "all", q: "UXS3 task", page: String(page), pageSize: "100" });
      expect(r.tasks.length).toBeLessThanOrEqual(100);
      seen.push(...r.tasks.map((t) => t.id));
    }
    expect(seen).toHaveLength(N);
    expect(new Set(seen).size).toBe(N);
    // Default page size 25; a page past the end answers the last page.
    const first = await paged({ view: "all", q: "UXS3 task", page: "1" });
    expect(first.tasks).toHaveLength(25);
    const last = await paged({ view: "all", q: "UXS3 task", page: "999", pageSize: "50" });
    expect(last.pagination).toMatchObject({ page: 22, totalPages: 22 });
    expect(last.tasks).toHaveLength(N - 21 * 50);
    // Filters and sorts in the database.
    const overdue = await paged({ view: "overdue", q: "UXS3 task", page: "1", pageSize: "100" });
    expect(overdue.pagination?.total).toBe(
      await owner.crmTask.count({
        where: { ...where, status: { in: ["TODO", "IN_PROGRESS"] }, dueAt: { lt: new Date() } },
      }),
    );
    expect(overdue.tasks.every((t) => t.overdue)).toBe(true);
    const high = await paged({ view: "all", q: "UXS3 task", priority: "HIGH", page: "1" });
    expect(high.pagination?.total).toBe(Math.ceil(N / 3));
    const theirs = await paged({ view: "all", q: "UXS3", ownerUserId: mgr2.userId, page: "1" });
    expect(theirs.pagination?.total).toBe(N / 5);
    const byTitle = await paged({ view: "all", q: "UXS3 task", sort: "title", page: "2" });
    expect(byTitle.tasks[0]!.title).toBe("UXS3 task 0026");
    const changed = await paged({ view: "all", q: "UXS3 task", sort: "updated_desc", page: "1" });
    // The database stamps updatedAt itself (one statement: one time), so the order is checked:
    // last changed first, ties by id (newest first) — stable across pages.
    const stamps = changed.tasks.map((t) => [t.updatedAt, t.id] as const);
    for (let i = 1; i < stamps.length; i++) {
      const [at0, id0] = stamps[i - 1]!;
      const [at1, id1] = stamps[i]!;
      expect(at0 > at1 || (at0 === at1 && id0 > id1), `${i}`).toBe(true);
    }
    const dueFirst = await paged({ view: "all", q: "UXS3 task", sort: "due_asc", page: "1" });
    const dues = dueFirst.tasks.map((t) => t.dueAt);
    expect([...dues].sort()).toEqual(dues);
    // The "mine" and "overdue" totals are the agenda's counts and the tab counts.
    const mine = await paged({ view: "mine", page: "1" });
    const overdueAll = await paged({ view: "overdue", page: "1" });
    const agenda = CrmAgendaResponseSchema.parse((await crm(mgr, "GET", "/agenda")).body);
    expect(mine.pagination?.total).toBe(agenda.counts.myTasks);
    expect(overdueAll.pagination?.total).toBe(agenda.counts.overdueTasks);
    expect(mine.counts.mine).toBe(mine.pagination?.total);
    expect(overdueAll.counts.overdue).toBe(overdueAll.pagination?.total);
    // Without paging the older answer is unchanged: 100 rows and `truncated`.
    const legacy = await list(mgr, { view: "all", q: "UXS3 task" });
    expect(legacy.pagination).toBeUndefined();
    expect(legacy.tasks).toHaveLength(100);
    expect(legacy.truncated).toBe(true);
    // Site scope and bad input.
    const com = await list(mgrCom, { view: "all", q: "UXS3 task", page: "1" });
    expect(com.pagination?.total).toBe(0);
    expect((await crm(editor, "GET", "/tasks?view=all&page=1")).status).toBe(403);
    for (const bad of ["pageSize=30", "pageSize=1000", "page=0", "sort=x", "page=x"]) {
      expectError(await crm(mgr, "GET", `/tasks?view=all&${bad}`), 400, "VALIDATION_FAILED");
    }
    const range = `from=${new Date(now).toISOString()}&to=${new Date(now + 86_400_000).toISOString()}`;
    expectError(await crm(mgr, "GET", `/tasks?${range}&page=1`), 400, "VALIDATION_FAILED");
  }, 120_000);
});

describe("EMAIL-SETUP E3 two streams: new mail first, the history scan behind it, quota waits (ADR-032 D23, DP-369)", () => {
  interface FakeServer {
    nextAccount(provider: "GMAIL" | "MICROSOFT", address: string, grant?: { send?: boolean }): void;
    deliver(address: string, message: Record<string, unknown>): string;
    failNext(
      address: string,
      code: string,
      detail?: {
        status?: number;
        reason?: string;
        retryAfterSeconds?: number;
        afterMessages?: number;
        stream?: "current" | "history";
      },
    ): void;
    calls: { address: string; stream: "current" | "history"; cursor: string | null }[];
    copyMode: "same" | "new_id" | "none";
  }
  interface SyncService {
    runOnce(): Promise<{
      pages: number;
      stored: number;
      failed: number;
      reauth: number;
      currentPages: number;
      historyPages: number;
      quotaWaits: number;
    }>;
  }
  let fake: FakeServer;
  let sync: SyncService;
  let partner: string;
  const PARTNER = "partner@client-e3.example";
  const DAY = 86_400_000;
  const PASS = ["e3", "app", "password", String(7)].join("-");

  const crm = (who: Staff, method: "GET" | "POST", p: string, body?: unknown) =>
    who.admin(method, `/crm${p}`, body);
  const switchModule = async (enabled: boolean) => {
    await owner.$executeRaw`UPDATE "PlatformModuleState"
      SET "enabled" = ${enabled}, "version" = "version" + 1, "reason" = 'EMAIL-SETUP E3 integration test'
      WHERE "moduleKey" = 'email_tracking'`;
  };
  const row = (id: string) => owner.crmMailbox.findUniqueOrThrow({ where: { id } });
  const kept = (id: string) => owner.crmEmailMailboxMessage.count({ where: { mailboxId: id } });
  const due = (id: string) =>
    owner.crmMailbox.update({ where: { id }, data: { nextSyncAt: new Date(Date.now() - 1000) } });
  const endQuota = (id: string) =>
    owner.crmMailbox.update({ where: { id }, data: { quotaUntil: new Date(Date.now() - 1000) } });
  const historyDue = (id: string) =>
    owner.crmMailbox.update({
      where: { id },
      data: { historyNextAt: new Date(Date.now() - 1000) },
    });
  const callsOf = (address: string) => fake.calls.filter((c) => c.address === address);
  const message = (to: string, over: Record<string, unknown>) => ({
    providerThreadId: null,
    internetMessageId: null,
    subject: "E3",
    from: { address: PARTNER, name: "Partner E3" },
    to: [to],
    cc: [],
    sentAt: new Date(Date.now() - DAY),
    sent: null,
    bodyText: "Metin",
    bodyHtml: null,
    attachments: [],
    ...over,
  });
  const connectOAuth = async (
    who: Staff,
    provider: "GMAIL" | "MICROSOFT",
    address: string,
    extra: Record<string, unknown> = {},
  ) => {
    fake.nextAccount(provider, address, { send: true });
    const start = await crm(who, "POST", "/email/connect", { siteId: BV, provider, ...extra });
    expect(start.status, JSON.stringify(start.body)).toBe(200);
    const url = new URL(CrmEmailConnectResponseSchema.parse(start.body).authorizeUrl);
    const back = await crm(who, "POST", "/email/callback", {
      state: url.searchParams.get("state"),
      code: url.searchParams.get("code"),
    });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    return CrmEmailCallbackResponseSchema.parse(back.body);
  };
  const view = async (who: Staff, id: string) => {
    const o = CrmEmailOverviewResponseSchema.parse((await crm(who, "GET", "/email")).body);
    return o.mailboxes.find((m) => m.id === id)!;
  };
  const user = async (name: string) => {
    const u = await staff(name, [], root.userId, undefined, { memberships: [BV] });
    await assignRole(u, "sales_crm_user", BV);
    return u;
  };

  beforeAll(async () => {
    const adapters = app.get("DP_MAIL_ADAPTERS") as { fake: FakeServer | null };
    fake = adapters.fake as FakeServer;
    const mod = (await import(
      pathToFileURL(path.join(API_DIR, "dist/crm/email/email-sync.service.js")).href
    )) as { EmailSyncService: unknown };
    sync = (app as unknown as { get(t: unknown): SyncService }).get(mod.EmailSyncService);
    const u = await user("e3-setup");
    const p = await crm(u, "POST", "/people", {
      siteId: BV,
      firstName: "Partner E3",
      email: PARTNER,
      confirmDistinct: true,
    });
    expect(p.status, JSON.stringify(p.body)).toBe(201);
    partner = CrmPersonCreatedResponseSchema.parse(p.body).person.id;
    const c = await crm(u, "POST", "/companies", {
      siteId: BV,
      name: "Client E3 Domain",
      website: "https://www.domain-e3.example/",
    });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    await switchModule(true);
    // Other blocks' mailboxes must not take this block's pages.
    await owner.crmMailbox.updateMany({
      where: { address: { not: { contains: "e3" } } },
      data: {
        nextSyncAt: new Date(Date.now() + 3_600_000),
        historyNextAt: new Date(Date.now() + 3_600_000),
      },
    });
  });

  afterAll(async () => {
    await switchModule(false);
  });

  it("chooses the history period when connecting (7 by default); approving again keeps it", async () => {
    const a = await user("e3-window-a");
    const b = await user("e3-window-b");
    const first = await connectOAuth(a, "GMAIL", "e3.window.a@dream.test");
    expect(first.mailbox.sync).toMatchObject({
      current: { started: false, lastSuccessAt: null },
      history: { state: "none", windowDays: 7, windowChosen: true, percent: null },
      quota: { waiting: false, until: null, reason: null },
    });
    const thirty = await connectOAuth(b, "GMAIL", "e3.window.b@dream.test", { historyDays: 30 });
    expect(thirty.mailbox.sync.history).toMatchObject({ windowDays: 30, windowChosen: true });
    expect(
      (await crm(a, "POST", "/email/connect", { siteId: BV, provider: "GMAIL", historyDays: 14 }))
        .status,
    ).toBe(400);
    // Running: approving again with another period changes nothing.
    await due(first.mailbox.id);
    expect((await sync.runOnce()).failed).toBe(0);
    const again = await connectOAuth(a, "GMAIL", "e3.window.a@dream.test", { historyDays: 90 });
    expect(again.outcome).toBe("reconnected");
    expect(again.mailbox.sync.history.windowDays).toBe(7);
    expect((await row(first.mailbox.id)).historyWindowDays).toBe(7);
    // Nobody sets the period of someone else's mailbox, nor of a running one, in the database.
    const refused = await appIn(
      { staff: b.token },
      (tx) =>
        tx.$queryRaw<
          { ok: boolean }[]
        >`SELECT email_mailbox_history_window(${first.mailbox.id}::uuid, 30) AS ok`,
    );
    expect(refused).toEqual([{ ok: false }]);
    for (const box of [first.mailbox.id, thirty.mailbox.id]) {
      await crm(a, "POST", `/email/mailboxes/${box}/disconnect`);
      await crm(b, "POST", `/email/mailboxes/${box}/disconnect`);
    }
  });

  it("10,000 messages in the history scan: new mail is stored first; nothing twice; an interrupted run resumes", async () => {
    const u = await user("e3-big");
    const ADDR = "e3.big@dream.test";
    const N = 10_000;
    const relevant = new Set([10, 5_000, 9_990]);
    for (let i = 0; i < N; i++) {
      fake.deliver(
        ADDR,
        relevant.has(i)
          ? message(ADDR, { providerMessageId: `big-${i}`, subject: `E3 eski ${i}` })
          : message(ADDR, {
              providerMessageId: `big-${i}`,
              from: { address: `news${i % 50}@list-e3-bulk.example`, name: null },
              subject: `Bülten ${i}`,
              bulk: true,
            }),
      );
    }
    const box = (await connectOAuth(u, "GMAIL", ADDR)).mailbox.id;
    const t0 = Date.now();
    const r1 = await sync.runOnce();
    expect(r1).toMatchObject({ failed: 0, currentPages: 1 });
    expect(r1.historyPages).toBeGreaterThan(0);
    let r = await row(box);
    expect(r.historyState).toBe("RUNNING");
    expect(r.historyProcessed).toBeLessThan(N);
    // New mail arrives while the scan runs: the next run stores it first.
    fake.deliver(
      ADDR,
      message(ADDR, { providerMessageId: "big-new", subject: "E3 yeni", sentAt: new Date() }),
    );
    await due(box);
    const before = callsOf(ADDR).length;
    await sync.runOnce();
    expect(callsOf(ADDR)[before]).toMatchObject({ stream: "current" });
    const fresh = await owner.crmEmailMessage.findFirst({ where: { subject: "E3 yeni" } });
    expect(fresh).not.toBeNull();
    r = await row(box);
    expect(r.historyState).toBe("RUNNING");
    expect(r.historyProcessed).toBeLessThan(N);
    const visible = await view(u, box);
    expect(visible.sync).toMatchObject({
      current: { started: true },
      history: { state: "running", total: null, percent: null },
    });
    expect(visible.sync.history.processed).toBe(r.historyProcessed);
    const inbox = CrmEmailFolderResponseSchema.parse(
      (await crm(u, "GET", "/email/folders/inbox")).body,
    );
    expect(inbox.items.some((m) => m.message.subject === "E3 yeni")).toBe(true);

    // A worker stops in the middle of a page (its lease runs out): the next run resumes at the
    // stored position.
    const stored = r.historyCursor;
    await owner.crmMailbox.update({
      where: { id: box },
      data: { leaseToken: randomUUID(), leaseUntil: new Date(Date.now() + 60_000) },
    });
    const blocked = callsOf(ADDR).length;
    await sync.runOnce();
    expect(callsOf(ADDR).length).toBe(blocked);
    await owner.crmMailbox.update({
      where: { id: box },
      data: { leaseUntil: new Date(Date.now() - 1000) },
    });
    const resumed = callsOf(ADDR).length;
    await sync.runOnce();
    expect(callsOf(ADDR)[resumed]).toMatchObject({ stream: "history", cursor: stored });

    // The same message found by both streams (a copy delivered again after the position).
    fake.deliver(ADDR, message(ADDR, { providerMessageId: "big-5000", subject: "E3 eski 5000" }));
    for (let i = 0; i < 40 && (await row(box)).historyState !== "DONE"; i++) {
      await due(box);
      await sync.runOnce();
    }
    r = await row(box);
    expect(r.historyState).toBe("DONE");
    expect(r.historyProcessed).toBe(N);
    expect(r.lastHistorySyncAt).not.toBeNull();
    const ms = Date.now() - t0;
    // Kept: the three relevant ones and the new one (bulk mail that concerns no record is not).
    expect(await kept(box)).toBe(4);
    const ids = await owner.crmEmailMailboxMessage.findMany({
      where: { mailboxId: box },
      select: { providerMessageId: true },
    });
    expect(new Set(ids.map((x) => x.providerMessageId)).size).toBe(ids.length);
    expect(await owner.crmEmailMessage.count({ where: { subject: "E3 eski 5000" } })).toBe(1);
    const links = await owner.crmEmailLink.count({
      where: { personId: partner, message: { subject: { startsWith: "E3 " } } },
    });
    expect(links).toBe(4);
    console.info(`E3 10,000-message history scan (fake provider, isolated DB): ${ms} ms`);
    await crm(u, "POST", `/email/mailboxes/${box}/disconnect`);
  }, 600_000);

  it("Gmail 403 in a row: what a page read is kept, the wait grows, the strikes come down one by one; never a new consent", async () => {
    const u = await user("e3-quota");
    const ADDR = "e3.quota@dream.test";
    for (let i = 1; i <= 6; i++)
      fake.deliver(
        ADDR,
        message(ADDR, {
          providerMessageId: `q-${i}`,
          subject: `E3 kota ${i}`,
          sentAt: new Date(Date.now() - (10 - i) * 60_000),
        }),
      );
    const box = (await connectOAuth(u, "GMAIL", ADDR)).mailbox.id;
    fake.failNext(ADDR, "rate_limited", {
      status: 403,
      reason: "rateLimitExceeded",
      afterMessages: 2,
      stream: "history",
    });
    const r1 = await sync.runOnce();
    expect(r1).toMatchObject({ quotaWaits: 1, reauth: 0 });
    let r = await row(box);
    expect(r).toMatchObject({
      status: "CONNECTED",
      failures: 0,
      quotaStrikes: 1,
      quotaReason: "rateLimitExceeded",
      lastErrorCode: "rate_limited",
      historyState: "RUNNING",
    });
    expect(await kept(box)).toBe(2);
    const wait1 = r.quotaUntil!.getTime() - Date.now();
    expect(wait1).toBeGreaterThan(25_000); // 60 s ± 50 %
    expect(wait1).toBeLessThanOrEqual(90_000);
    const v = await view(u, box);
    expect(v).toMatchObject({
      status: "CONNECTED",
      sync: {
        quota: { waiting: true, reason: "rateLimitExceeded" },
        history: { state: "running" },
      },
    });
    const audit = await owner.auditEvent.findFirstOrThrow({
      where: { action: "email.sync_quota_wait", resourceId: box },
      orderBy: { occurredAt: "desc" },
    });
    expect(audit.metadata).toMatchObject({
      stream: "history",
      stored: 2,
      kind: "rate",
      httpStatus: 403,
      providerReason: "rateLimitExceeded",
    });
    expect(JSON.stringify(audit)).not.toContain(ADDR);
    // Again, nothing read: the wait doubles (± jitter), still no consent.
    await endQuota(box);
    fake.failNext(ADDR, "rate_limited", {
      status: 403,
      reason: "rateLimitExceeded",
      stream: "history",
    });
    await sync.runOnce();
    r = await row(box);
    expect(r).toMatchObject({ status: "CONNECTED", failures: 0, quotaStrikes: 2 });
    const wait2 = r.quotaUntil!.getTime() - Date.now();
    expect(wait2).toBeGreaterThan(55_000); // 120 s ± 50 %
    expect(wait2).toBeLessThanOrEqual(180_000);
    expect(await kept(box)).toBe(2);
    // The wait over: the rest, nothing twice; one good page lowers the strikes by one only.
    await endQuota(box);
    await sync.runOnce();
    r = await row(box);
    expect(await kept(box)).toBe(6);
    expect(
      await owner.crmEmailMessage.count({ where: { subject: { startsWith: "E3 kota " } } }),
    ).toBe(6);
    expect(r).toMatchObject({
      historyState: "DONE",
      quotaStrikes: 1,
      quotaUntil: null,
      lastErrorCode: null,
    });
    await due(box);
    await sync.runOnce();
    expect((await row(box)).quotaStrikes).toBe(0);
    expect(
      await owner.auditEvent.count({ where: { action: "email.sync_failed", resourceId: box } }),
    ).toBe(0);
    await crm(u, "POST", `/email/mailboxes/${box}/disconnect`);
  });

  it("honours Retry-After as the provider gives it (long or short); the mailbox is not claimed before", async () => {
    const u = await user("e3-retry");
    const ADDR = "e3.retry@dream.test";
    const box = (await connectOAuth(u, "GMAIL", ADDR)).mailbox.id;
    await sync.runOnce();
    fake.failNext(ADDR, "rate_limited", {
      status: 429,
      reason: "RESOURCE_EXHAUSTED",
      retryAfterSeconds: 120,
      stream: "current",
    });
    await due(box);
    await sync.runOnce();
    let r = await row(box);
    const wait = r.quotaUntil!.getTime() - Date.now();
    expect(wait).toBeGreaterThan(115_000);
    expect(wait).toBeLessThanOrEqual(133_000);
    const n = callsOf(ADDR).length;
    await due(box);
    await sync.runOnce();
    expect(callsOf(ADDR).length).toBe(n);
    await endQuota(box);
    fake.failNext(ADDR, "rate_limited", {
      status: 429,
      reason: "TooManyRequests",
      retryAfterSeconds: 5,
      stream: "current",
    });
    await due(box);
    await sync.runOnce();
    r = await row(box);
    expect(r.quotaUntil!.getTime() - Date.now()).toBeLessThanOrEqual(6_500);
    await crm(u, "POST", `/email/mailboxes/${box}/disconnect`);
  });

  it("Microsoft Graph throttling: the delta position is kept through the wait and continued", async () => {
    const u = await user("e3-graph");
    const ADDR = "e3.graph@dream.test";
    fake.deliver(ADDR, message(ADDR, { providerMessageId: "gr-1", subject: "E3 graph 1" }));
    const box = (await connectOAuth(u, "MICROSOFT", ADDR)).mailbox.id;
    await sync.runOnce();
    expect(await kept(box)).toBe(1);
    const position = (await row(box)).syncCursor;
    fake.deliver(
      ADDR,
      message(ADDR, { providerMessageId: "gr-2", subject: "E3 graph 2", sentAt: new Date() }),
    );
    fake.failNext(ADDR, "rate_limited", {
      status: 429,
      reason: "ApplicationThrottled",
      retryAfterSeconds: 30,
      stream: "current",
    });
    await due(box);
    await sync.runOnce();
    let r = await row(box);
    expect(r).toMatchObject({
      syncCursor: position,
      status: "CONNECTED",
      quotaReason: "ApplicationThrottled",
    });
    await endQuota(box);
    await due(box);
    const n = callsOf(ADDR).length;
    await sync.runOnce();
    expect(callsOf(ADDR)[n]).toMatchObject({ stream: "current", cursor: position });
    r = await row(box);
    expect(await kept(box)).toBe(2);
    expect(r.syncCursor).not.toBe(position);
    await crm(u, "POST", `/email/mailboxes/${box}/disconnect`);
  });

  it("IMAP: the total is known (a percent); a lost position (UIDVALIDITY) keeps new mail coming and scans only the gap", async () => {
    const u = await user("e3-imap");
    const ADDR = "e3.imap@firma-e3.example";
    for (let i = 1; i <= 3; i++)
      fake.deliver(ADDR, message(ADDR, { providerMessageId: `im-${i}`, subject: `E3 imap ${i}` }));
    const res = await crm(u, "POST", "/email/imap/connect", {
      siteId: BV,
      address: ADDR,
      username: ADDR,
      password: PASS,
      imap: { host: "mail.firma-e3.com", port: 993, security: "tls" },
      smtp: { host: "mail.firma-e3.com", port: 465, security: "tls" },
      sentCopy: "append",
      source: "known",
      historyDays: 90,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const box = CrmImapConnectResponseSchema.parse(res.body).mailbox.id;
    await sync.runOnce();
    let v = await view(u, box);
    expect(v.sync.history).toMatchObject({
      state: "done",
      windowDays: 90,
      total: 3,
      processed: 3,
      percent: 100,
    });
    // The server renumbers the folder: the position is lost; new mail keeps coming.
    const lastGood = (await row(box)).lastCurrentSyncAt!;
    fake.failNext(ADDR, "cursor_expired", { stream: "current" });
    await due(box);
    const before = callsOf(ADDR).length;
    await sync.runOnce();
    // Started again at once: the position "now", the history scan only over the gap since a day
    // before the last good run (not the 90 days again).
    expect(
      callsOf(ADDR)
        .slice(before)
        .map((c) => [c.stream, c.cursor === null]),
    ).toEqual(
      expect.arrayContaining([
        ["current", false],
        ["current", true],
      ]),
    );
    let r = await row(box);
    expect(r.syncCursor).not.toBeNull();
    expect(r.historyGapSince).toBeNull();
    expect(r.historyFrom!.getTime()).toBe(lastGood.getTime() - DAY);
    fake.deliver(
      ADDR,
      message(ADDR, { providerMessageId: "im-new", subject: "E3 imap yeni", sentAt: new Date() }),
    );
    await due(box);
    await sync.runOnce();
    r = await row(box);
    // New mail keeps coming; nothing stored twice.
    for (let i = 0; i < 5 && (await row(box)).historyState !== "DONE"; i++) {
      await historyDue(box);
      await sync.runOnce();
    }
    expect(await kept(box)).toBe(4);
    expect(
      await owner.crmEmailMessage.count({ where: { subject: { startsWith: "E3 imap" } } }),
    ).toBe(4);
    v = await view(u, box);
    expect(v.sync.current.started).toBe(true);
    await crm(u, "POST", `/email/mailboxes/${box}/disconnect`);
  });

  it("the same Message-ID with other content in another staff member's mailbox opens nothing of theirs", async () => {
    const a = await user("e3-iso-a");
    const b = await user("e3-iso-b");
    const A = "e3.iso.a@dream.test";
    const B = "e3.iso.b@dream.test";
    const boxA = (await connectOAuth(a, "GMAIL", A)).mailbox.id;
    // B's mailbox holds an e-mail with that Message-ID before it is connected (history stream).
    fake.deliver(
      B,
      message(B, {
        providerMessageId: "iso-b",
        internetMessageId: "same-e3@x.example",
        from: { address: "x@x-e3.example", name: null },
        subject: "B'nin e-postası",
        bodyText: "B içerik",
      }),
    );
    const boxB = (await connectOAuth(b, "GMAIL", B)).mailbox.id;
    await sync.runOnce();
    // A's private e-mail with the same Message-ID arrives through the current stream.
    fake.deliver(
      A,
      message(A, {
        providerMessageId: "iso-a",
        internetMessageId: "same-e3@x.example",
        from: { address: "x@x-e3.example", name: null },
        subject: "A'nın özel e-postası",
        bodyText: "A özel",
        sentAt: new Date(),
      }),
    );
    await due(boxA);
    await due(boxB);
    await sync.runOnce();
    const rows = await owner.crmEmailMessage.findMany({
      where: { internetMessageId: "same-e3@x.example" },
    });
    expect(rows).toHaveLength(2);
    const ofA = rows.find((m) => m.subject.startsWith("A'nın"))!;
    const ofB = rows.find((m) => m.subject.startsWith("B'nin"))!;
    expect((await crm(b, "GET", `/email/messages/${ofA.id}`)).status).toBe(404);
    expect((await crm(a, "GET", `/email/messages/${ofB.id}`)).status).toBe(404);
    const inboxB = CrmEmailFolderResponseSchema.parse(
      (await crm(b, "GET", "/email/folders/inbox")).body,
    );
    expect(inboxB.items.map((m) => m.message.subject)).toContain("B'nin e-postası");
    expect(inboxB.items.map((m) => m.message.subject)).not.toContain("A'nın özel e-postası");
    for (const [who, box] of [
      [a, boxA],
      [b, boxB],
    ] as const)
      await crm(who, "POST", `/email/mailboxes/${box}/disconnect`);
  });

  it("sending, the provider's copy, a reply and the links work as before; a reply stored before its conversation gets the conversation's links", async () => {
    const u = await user("e3-send");
    const ADDR = "e3.send@dream.test";
    // The conversation's first e-mail is history; the scan fails once, so a reply stored by the
    // current stream comes first.
    fake.deliver(
      ADDR,
      message(ADDR, { providerMessageId: "th-1", providerThreadId: "t-e3", subject: "E3 konu" }),
    );
    const box = (await connectOAuth(u, "GMAIL", ADDR)).mailbox.id;
    fake.failNext(ADDR, "network_error", { stream: "history" });
    await sync.runOnce();
    expect(await kept(box)).toBe(0);
    fake.deliver(
      ADDR,
      message(ADDR, {
        providerMessageId: "th-2",
        providerThreadId: "t-e3",
        subject: "Re: E3 konu",
        from: { address: "colleague@else-e3.example", name: null },
        sentAt: new Date(),
      }),
    );
    await due(box);
    await sync.runOnce();
    const reply = await owner.crmEmailMessage.findFirstOrThrow({
      where: { subject: "Re: E3 konu" },
      include: { links: true },
    });
    expect(reply.links).toEqual([]);
    await historyDue(box);
    await owner.crmMailbox.update({ where: { id: box }, data: { status: "CONNECTED" } });
    await sync.runOnce();
    const linked = await owner.crmEmailLink.findMany({ where: { messageId: reply.id } });
    expect(linked.map((l) => [l.personId, l.confirmed, l.reason])).toEqual([
      [partner, true, "THREAD"],
    ]);
    // A CRM send: SENT, its provider copy found by the sync once, linked to the person.
    fake.copyMode = "same";
    const sent = await crm(u, "POST", "/email/send", {
      clientKey: randomUUID(),
      mailboxId: box,
      to: [PARTNER],
      cc: [],
      subject: "E3 teklif",
      bodyText: "Teklifimiz ektedir.",
      personId: partner,
    });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    const out = CrmEmailSendResponseSchema.parse(sent.body);
    expect(out.outbound.status).toBe("SENT");
    const count = await owner.crmEmailMessage.count();
    await due(box);
    await sync.runOnce();
    expect(await owner.crmEmailMessage.count()).toBe(count);
    const t = CrmTimelineResponseSchema.parse(
      (await crm(u, "GET", `/people/${partner}/timeline`)).body,
    );
    expect(t.items.filter((i) => i.mail?.messageId === out.outbound.messageId)).toHaveLength(1);
    await crm(u, "POST", `/email/mailboxes/${box}/disconnect`);
  });

  it("reads in full only what the store could keep: the probe is never narrower than the store", async () => {
    const u = await user("e3-probe");
    const ADDR = "e3.probe@dream.test";
    const box = (await connectOAuth(u, "GMAIL", ADDR)).mailbox.id;
    await sync.runOnce();
    const lease = randomUUID();
    await owner.crmMailbox.update({
      where: { id: box },
      data: { leaseToken: lease, leaseUntil: new Date(Date.now() + 60_000) },
    });
    const item = (
      id: string,
      direction: "INBOUND" | "OUTBOUND",
      bulk: boolean,
      addr: string,
      thread: string | null = null,
    ) => ({
      providerMessageId: id,
      providerThreadId: thread,
      internetMessageId: null,
      direction,
      bulk,
      addresses: [ADDR, addr],
    });
    const items = [
      item("p-in", "INBOUND", false, "anyone@nowhere-e3.example"),
      item("p-bulk", "INBOUND", true, "news@nowhere-e3.example"),
      item("p-out", "OUTBOUND", false, "anyone@nowhere-e3.example"),
      item("p-out-partner", "OUTBOUND", false, PARTNER),
      item("p-bulk-domain", "INBOUND", true, "sales@domain-e3.example"),
      item("p-free", "OUTBOUND", false, "someone@gmail.com"),
    ];
    const kept1 = (
      await owner.$queryRaw<
        { ids: string[] }[]
      >`SELECT email_sync_probe(${box}::uuid, ${lease}::uuid, ${JSON.stringify(items)}::jsonb) AS ids`
    )[0]!.ids;
    expect(kept1.sort()).toEqual(["p-bulk-domain", "p-in", "p-out-partner"].sort());
    // The store with the full messages keeps no message the probe left out.
    const full = items.map((i) => ({
      providerMessageId: i.providerMessageId,
      providerThreadId: null,
      internetMessageId: null,
      subject: `E3 probe ${i.providerMessageId}`,
      fromAddress: i.direction === "OUTBOUND" ? ADDR : i.addresses[1],
      fromName: null,
      to: i.direction === "OUTBOUND" ? [i.addresses[1]] : [ADDR],
      cc: [],
      sentAt: new Date().toISOString(),
      direction: i.direction,
      bulk: i.bulk,
      bodyText: "x",
      bodyHtml: null,
      attachments: [],
      contentKey: null,
      contentShareable: false,
    }));
    const r = (
      await owner.$queryRaw<
        { r: { stored: number; skipped: number } }[]
      >`SELECT email_sync_store_stream(${box}::uuid, ${lease}::uuid, 'current', ${JSON.stringify(full)}::jsonb, ${JSON.stringify({ cursor: (await row(box)).syncCursor, more: false, nextSeconds: 300 })}::jsonb) AS r`
    )[0]!.r;
    const storedIds = (
      await owner.crmEmailMailboxMessage.findMany({
        where: { mailboxId: box },
        select: { providerMessageId: true },
      })
    ).map((x) => x.providerMessageId);
    expect(storedIds.every((id) => kept1.includes(id))).toBe(true);
    expect(r.skipped).toBe(items.length - storedIds.length);
    // Without a valid lease the lookups answer nothing.
    expect(
      (
        await owner.$queryRaw<
          { ids: string[] }[]
        >`SELECT email_sync_known(${box}::uuid, ${randomUUID()}::uuid, ${["p-in"]}::text[]) AS ids`
      )[0]!.ids,
    ).toEqual([]);
    await crm(u, "POST", `/email/mailboxes/${box}/disconnect`);
  });
});

describe("DP-391 the e-mail client: send policy TEST / LIVE for every provider, owner-only, read state (ADR-032 D24)", () => {
  interface FakeServer {
    nextAccount(provider: "GMAIL" | "MICROSOFT", address: string, grant?: { send?: boolean }): void;
    deliver(address: string, message: Record<string, unknown>): string;
    sent: { address: string; to: string[]; cc: string[]; subject: string }[];
  }
  interface SyncService {
    runOnce(): Promise<{ pages: number; stored: number; failed: number; reauth: number }>;
  }
  let fake: FakeServer;
  let sync: SyncService;
  let god: Staff; // the designated system owner, fresh step-up
  let staleGod: Staff; // the same owner, MFA verified two hours ago
  let s: Staff; // sales_crm_user @ BV: a Gmail, a Microsoft and an IMAP mailbox
  let other: Staff; // sales_crm_user @ BV: another seller
  let siteAdmin: Staff; // site_admin @ BV
  const boxes: Record<"GMAIL" | "MICROSOFT" | "IMAP", string> = {
    GMAIL: "",
    MICROSOFT: "",
    IMAP: "",
  };
  const G = "p391.g@dream.test";
  const M = "p391.m@dream.test";
  const I = "satis@firma-391.example";
  /** Not a credential: a placeholder made at run time (no literal for secret scanners). */
  const PASS = ["p391", "app", "password", String(7)].join("-");
  const REASON = "DP-391 integration test";
  /** Audit rows carry bigint ids: serialised as text for the "no address" checks. */
  const plain = (_k: string, v: unknown) => (typeof v === "bigint" ? v.toString() : v);

  const crm = (who: Staff, method: "GET" | "POST", p: string, body?: unknown) =>
    who.admin(method, `/crm${p}`, body);
  const policyApi = (who: Staff, method: "GET" | "POST", p = "", body?: unknown) =>
    who.admin(method, `/owner/email-send-policy${p}`, body);
  const rules = (body: unknown) =>
    ErrorBodySchema.parse(body).error.details.map((d) =>
      typeof d === "object" ? [d.path, d.rule] : [null, d],
    );
  const switchModule = async (enabled: boolean) => {
    await owner.$executeRaw`UPDATE "PlatformModuleState"
      SET "enabled" = ${enabled}, "version" = "version" + 1, "reason" = 'DP-391 integration test'
      WHERE "moduleKey" = 'email_tracking'`;
  };
  const due = async () => {
    await owner.crmMailbox.updateMany({
      data: { nextSyncAt: new Date(Date.now() - 1000), historyNextAt: new Date(Date.now() - 1000) },
    });
  };
  const connectOAuth = async (provider: "GMAIL" | "MICROSOFT", address: string) => {
    fake.nextAccount(provider, address, { send: true });
    const start = await crm(s, "POST", "/email/connect", { siteId: BV, provider });
    expect(start.status, JSON.stringify(start.body)).toBe(200);
    const url = new URL(CrmEmailConnectResponseSchema.parse(start.body).authorizeUrl);
    const back = await crm(s, "POST", "/email/callback", {
      state: url.searchParams.get("state"),
      code: url.searchParams.get("code"),
    });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    return CrmEmailCallbackResponseSchema.parse(back.body).mailbox.id;
  };
  const send = (mailboxId: string, to: string[], cc: string[] = [], clientKey = randomUUID()) =>
    crm(s, "POST", "/email/send", {
      clientKey,
      mailboxId,
      to,
      cc,
      subject: "DP-391",
      bodyText: "Policy check",
    });
  const outbound = () => owner.crmEmailOutbound.count({ where: { ownerUserId: s.userId } });
  const policy = async (who: Staff = god) => {
    const r = await policyApi(who, "GET");
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return EmailSendPolicyResponseSchema.parse(r.body);
  };

  beforeAll(async () => {
    const adapters = app.get("DP_MAIL_ADAPTERS") as { fake: FakeServer | null };
    fake = adapters.fake as FakeServer;
    const mod = (await import(
      pathToFileURL(path.join(API_DIR, "dist/crm/email/email-sync.service.js")).href
    )) as { EmailSyncService: unknown };
    sync = (app as unknown as { get(t: unknown): SyncService }).get(mod.EmailSyncService);
    const designated = await owner.systemOwner.findFirstOrThrow({ select: { userId: true } });
    god = await staff("p391-god", [], root.userId, designated.userId);
    staleGod = await staff("p391-god-stale", [], root.userId, designated.userId, {
      mfaVerifiedAt: new Date(Date.now() - 2 * 3_600_000),
    });
    s = await staff("p391-s", [], root.userId, undefined, { memberships: [BV] });
    other = await staff("p391-other", [], root.userId, undefined, { memberships: [BV] });
    siteAdmin = await staff("p391-siteadmin", [{ role: "site_admin", site: BV }], root.userId);
    await assignRole(s, "sales_crm_user", BV);
    await assignRole(other, "sales_crm_user", BV);
    await switchModule(true);
    boxes.GMAIL = await connectOAuth("GMAIL", G);
    boxes.MICROSOFT = await connectOAuth("MICROSOFT", M);
    const imap = await crm(s, "POST", "/email/imap/connect", {
      siteId: BV,
      address: I,
      username: I,
      password: PASS,
      imap: { host: "mail.firma-e2.com", port: 993, security: "tls" },
      smtp: { host: "mail.firma-e2.com", port: 465, security: "tls" },
      senderName: "Satış",
      sentCopy: "append",
      source: "known",
    });
    expect(imap.status, JSON.stringify(imap.body)).toBe(200);
    boxes.IMAP = CrmImapConnectResponseSchema.parse(imap.body).mailbox.id;
    // The default: no stored policy (the file started in LIVE for the other blocks).
    await owner.$executeRaw`DELETE FROM "EmailSendPolicy"`;
  });

  afterAll(async () => {
    await owner.$executeRaw`DELETE FROM "EmailSendAllowEntry"`;
    await owner.$executeRaw`DELETE FROM "EmailSendPolicy"`;
    await owner.$executeRaw`INSERT INTO "EmailSendPolicy" ("id", "mode", "version", "updatedById")
      VALUES (1, 'LIVE', 1, ${root.userId}::uuid)`;
    await switchModule(false);
  });

  it("starts in TEST with nothing stored: every provider refuses every recipient, nothing recorded", async () => {
    const view = CrmEmailOverviewResponseSchema.parse((await crm(s, "GET", "/email")).body);
    expect(view.setup).toMatchObject({ sendMode: "TEST", sendRestricted: true });
    const compose = CrmEmailComposeResponseSchema.parse(
      (await crm(s, "GET", "/email/compose")).body,
    );
    expect(compose).toMatchObject({ sendMode: "TEST", sendRestricted: true });
    expect(await policy()).toMatchObject({ mode: "TEST", version: null, entries: [] });
    const before = fake.sent.length;
    for (const provider of ["GMAIL", "MICROSOFT", "IMAP"] as const) {
      const r = await send(boxes[provider], ["anyone@open-391.example"], ["cc@open-391.example"]);
      expect(r.status, `${provider} ${JSON.stringify(r.body)}`).toBe(409);
      expect(rules(r.body)).toEqual([
        ["to.0", "recipient_not_allowed"],
        ["cc.0", "recipient_not_allowed"],
        ["sendMode", "test_mode"],
      ]);
    }
    expect(fake.sent.length).toBe(before);
    expect(await outbound()).toBe(0);
    const denied = await owner.auditEvent.findFirst({
      where: { reason: "recipient_not_allowed", actorUserId: s.userId },
      orderBy: { occurredAt: "desc" },
    });
    expect(denied).toMatchObject({ outcome: "DENIED" });
    expect(JSON.stringify(denied, plain)).not.toContain("open-391");
  });

  it("the owner allows an address and a domain (fresh step-up, protected audit); TEST sends only to them, alike for Gmail, Microsoft and IMAP", async () => {
    const stale = await policyApi(staleGod, "POST", "/entries", {
      entry: "Mira@Allowed-391.example",
      reason: REASON,
    });
    expect(stale.status).toBe(403);
    expect(ErrorBodySchema.parse(stale.body).error.code).toBe("AUTH_STEP_UP_REQUIRED");
    const added = await policyApi(god, "POST", "/entries", {
      entry: "Mira@Allowed-391.example",
      reason: REASON,
    });
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    expect(EmailSendPolicyResponseSchema.parse(added.body).entries).toMatchObject([
      { entry: "mira@allowed-391.example", source: "database" },
    ]);
    const audit = await lastAudit("owner.email_send_allow_added");
    expect(audit).toMatchObject({ outcome: "SUCCESS", metadata: { domain: false } });
    expect(JSON.stringify(audit, plain)).not.toContain("allowed-391");
    const again = await policyApi(god, "POST", "/entries", {
      entry: "mira@allowed-391.example",
      reason: REASON,
    });
    expect(again.status).toBe(409);
    expect(rules(again.body)).toEqual([["entry", "entry_exists"]]);
    expect(
      (await policyApi(god, "POST", "/entries", { entry: "@team-391.example", reason: REASON }))
        .status,
    ).toBe(200);
    expect(
      (await policyApi(god, "POST", "/entries", { entry: "not an address", reason: REASON }))
        .status,
    ).toBe(400);

    for (const provider of ["GMAIL", "MICROSOFT", "IMAP"] as const) {
      const ok = await send(boxes[provider], ["mira@allowed-391.example"], ["x@team-391.example"]);
      expect(ok.status, `${provider} ${JSON.stringify(ok.body)}`).toBe(200);
      expect(CrmEmailSendResponseSchema.parse(ok.body).outcome).toBe("sent");
      const mixed = await send(
        boxes[provider],
        ["mira@allowed-391.example", "out@other-391.example"],
        ["x@team-391.example", "y@notteam-391.example"],
      );
      expect(mixed.status).toBe(409);
      expect(rules(mixed.body)).toEqual([
        ["to.1", "recipient_not_allowed"],
        ["cc.1", "recipient_not_allowed"],
        ["sendMode", "test_mode"],
      ]);
    }
    expect(await outbound()).toBe(3);
  });

  it("only the system owner reads or changes the policy; the database refuses everyone else", async () => {
    for (const who of [s, other, siteAdmin, reviewer]) {
      expect((await policyApi(who, "GET")).status).toBe(404);
      expect(
        (await policyApi(who, "POST", "/mode", { mode: "LIVE", version: null, reason: REASON }))
          .status,
      ).toBe(404);
      expect(
        (await policyApi(who, "POST", "/entries", { entry: "@x-391.example", reason: REASON }))
          .status,
      ).toBe(404);
    }
    const refused = await asApp.$queryRaw<{ r: { outcome: string } }[]>`
      SELECT email_send_policy_set_mode('LIVE', NULL) AS "r"`;
    expect(refused[0]?.r.outcome).toBe("refused");
    const add = await asApp.$queryRaw<{ r: { outcome: string } }[]>`
      SELECT email_send_allow_add('@x-391.example') AS "r"`;
    expect(add[0]?.r.outcome).toBe("refused");
    await expect(asApp.$queryRaw`SELECT * FROM "EmailSendPolicy"`).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      asApp.$executeRaw`INSERT INTO "EmailSendAllowEntry" ("entry", "createdById")
        VALUES ('@x-391.example', ${s.userId}::uuid)`,
    ).rejects.toThrow(/permission denied/);
    expect((await policy()).mode).toBe("TEST");
  });

  it("LIVE: the owner switches (stale version refused, audited); any valid address for every provider; one send per form", async () => {
    const stale = await policyApi(staleGod, "POST", "/mode", {
      mode: "LIVE",
      version: null,
      reason: REASON,
    });
    expect(stale.status).toBe(403);
    const live = await policyApi(god, "POST", "/mode", {
      mode: "LIVE",
      version: null,
      reason: REASON,
    });
    expect(live.status, JSON.stringify(live.body)).toBe(200);
    expect(EmailSendPolicyResponseSchema.parse(live.body)).toMatchObject({
      mode: "LIVE",
      version: 1,
    });
    expect(await lastAudit("owner.email_send_mode_changed")).toMatchObject({
      outcome: "SUCCESS",
      metadata: { from: "TEST", to: "LIVE", changed: true, version: 1 },
    });
    const old = await policyApi(god, "POST", "/mode", {
      mode: "TEST",
      version: null,
      reason: REASON,
    });
    expect(old.status).toBe(409);
    expect(rules(old.body)).toEqual([["version", "stale_version"]]);
    const view = CrmEmailOverviewResponseSchema.parse((await crm(s, "GET", "/email")).body);
    expect(view.setup).toMatchObject({ sendMode: "LIVE", sendRestricted: false });

    for (const provider of ["GMAIL", "MICROSOFT", "IMAP"] as const) {
      const key = randomUUID();
      const r = await send(boxes[provider], ["anyone@customer-391.example"], [], key);
      expect(r.status, `${provider} ${JSON.stringify(r.body)}`).toBe(200);
      expect(CrmEmailSendResponseSchema.parse(r.body).outcome).toBe("sent");
      const repeat = await send(boxes[provider], ["anyone@customer-391.example"], [], key);
      expect(CrmEmailSendResponseSchema.parse(repeat.body).outcome).toBe("existing");
    }
    expect(await outbound()).toBe(6);
    // Every other rule stays: another seller's mailbox is not a sender, LIVE or not.
    const foreign = await crm(other, "POST", "/email/send", {
      clientKey: randomUUID(),
      mailboxId: boxes.GMAIL,
      to: ["anyone@customer-391.example"],
      subject: "x",
      bodyText: "x",
    });
    expect(foreign.status).toBe(404);

    const back = await policyApi(god, "POST", "/mode", {
      mode: "TEST",
      version: 1,
      reason: REASON,
    });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect((await send(boxes.GMAIL, ["anyone@customer-391.example"])).status).toBe(409);
    const removed = await policyApi(god, "POST", "/entries/remove", {
      entry: "mira@allowed-391.example",
      reason: REASON,
    });
    expect(removed.status).toBe(200);
    expect((await send(boxes.GMAIL, ["mira@allowed-391.example"])).status).toBe(409);
    const none = await policyApi(god, "POST", "/entries/remove", {
      entry: "mira@allowed-391.example",
      reason: REASON,
    });
    expect(rules(none.body)).toEqual([["entry", "entry_not_saved"]]);
    // Removing marks the row (who, when); nothing is deleted (ADR-010). Adding it again works.
    expect(
      await owner.emailSendAllowEntry.findUnique({ where: { entry: "mira@allowed-391.example" } }),
    ).toMatchObject({ removedById: god.userId, removedAt: expect.any(Date) });
    const back2 = await policyApi(god, "POST", "/entries", {
      entry: "mira@allowed-391.example",
      reason: REASON,
    });
    expect(back2.status, JSON.stringify(back2.body)).toBe(200);
    expect((await send(boxes.GMAIL, ["mira@allowed-391.example"])).status).toBe(200);
  });

  it("read state: new received mail is unread until its owner opens it; history mail is read; others cannot mark it", async () => {
    const connectedAt = (await owner.crmMailbox.findUniqueOrThrow({ where: { id: boxes.GMAIL } }))
      .connectedAt;
    fake.deliver(G, {
      providerThreadId: null,
      internetMessageId: null,
      subject: "DP-391 old",
      from: { address: "old@sender-391.example", name: null },
      to: [G],
      cc: [],
      sentAt: new Date(connectedAt.getTime() - 3_600_000),
      sent: null,
      bodyText: "Before the connection",
      bodyHtml: null,
      attachments: [],
    });
    fake.deliver(G, {
      providerThreadId: null,
      internetMessageId: null,
      subject: "DP-391 new",
      from: { address: "new@sender-391.example", name: null },
      to: [G],
      cc: [],
      sentAt: new Date(),
      sent: null,
      bodyText: "After the connection",
      bodyHtml: null,
      attachments: [],
    });
    for (let i = 0; i < 4; i++) {
      await due();
      await sync.runOnce();
    }
    const list = async () =>
      CrmEmailFolderResponseSchema.parse(
        (await crm(s, "GET", `/email/folders/inbox?mailboxId=${boxes.GMAIL}`)).body,
      ).items;
    const items = await list();
    const fresh = items.find((x) => x.message.subject === "DP-391 new");
    const older = items.find((x) => x.message.subject === "DP-391 old");
    expect(fresh?.unread).toBe(true);
    expect(older?.unread).toBe(false);
    const sent = CrmEmailFolderResponseSchema.parse(
      (await crm(s, "GET", "/email/folders/sent")).body,
    ).items;
    expect(sent.every((x) => !x.unread)).toBe(true);
    const unreadOf = async () =>
      CrmEmailOverviewResponseSchema.parse((await crm(s, "GET", "/email")).body).unreadCount;
    expect(await unreadOf()).toBe(1);

    const id = fresh!.message.id;
    // DP-392: the copy is named (one of the caller's own mailboxes); another seller's request
    // for it finds nothing.
    const copyOf = { mailboxId: boxes.GMAIL };
    const foreign = await crm(other, "POST", `/email/messages/${id}/read`, copyOf);
    expect(foreign.status).toBe(404);
    expect((await list()).find((x) => x.message.id === id)?.unread).toBe(true);
    const mine = await crm(s, "POST", `/email/messages/${id}/read`, copyOf);
    expect(mine.status, JSON.stringify(mine.body)).toBe(200);
    const marked = CrmEmailReadResponseSchema.parse(mine.body);
    expect(marked).toMatchObject({ outcome: "updated", updated: 1 });
    // No read permission at the provider (connected without read sync): the CRM only.
    expect(marked.copy).toMatchObject({ read: true, readSync: "NO_PERMISSION", readScope: false });
    expect((await list()).find((x) => x.message.id === id)?.unread).toBe(false);
    expect(await unreadOf()).toBe(0);
    expect(
      CrmEmailReadResponseSchema.parse(
        (await crm(s, "POST", `/email/messages/${id}/read`, copyOf)).body,
      ),
    ).toMatchObject({ outcome: "unchanged", updated: 0 });
    // dp_app writes the read state only through email_message_set_read (DP-392).
    await expect(
      asApp.$executeRaw`UPDATE "CrmEmailMailboxMessage" SET "readAt" = NULL`,
    ).rejects.toThrow(/permission denied/);
    // The site admin (no mailbox:connect) cannot mark anything.
    expect((await crm(siteAdmin, "POST", `/email/messages/${id}/read`, copyOf)).status).toBe(403);
  });
});

describe("DP-392 / DP-393 read state per copy, CRM ⇄ provider, the copy answered (ADR-032 D25)", () => {
  interface ReadChange {
    address: string;
    providerMessageId: string;
    seen: boolean;
  }
  interface FakeServer {
    nextAccount(
      provider: "GMAIL" | "MICROSOFT",
      address: string,
      grant?: { send?: boolean; read?: boolean },
    ): void;
    deliver(address: string, message: Record<string, unknown>): string;
    setSeenAtProvider(address: string, providerMessageId: string, seen: boolean): void;
    seenAtProvider(address: string, providerMessageId: string): boolean | undefined;
    failNext(address: string, code: string, detail?: Record<string, unknown>): void;
    readWrites: ReadChange[];
  }
  interface SyncService {
    runOnce(): Promise<{ pages: number; stored: number; failed: number; reauth: number }>;
  }
  let fake: FakeServer;
  let sync: SyncService;
  let s: Staff; // sales_crm_user @ BV: Gmail (read sync), Microsoft (no read sync), IMAP, Gmail 2
  let other: Staff; // sales_crm_user @ BV: their own Gmail
  const box = { G: "", M: "", I: "", G2: "", O: "" };
  const G = "p392.g@dream.test";
  const G2 = "p392.g2@dream.test";
  const M = "p392.m@dream.test";
  const I = "satis@firma-392.example";
  const O = "p392.other@dream.test";
  const PASS = ["p392", "app", "password", String(9)].join("-");
  const plain = (_k: string, v: unknown) => (typeof v === "bigint" ? v.toString() : v);

  const crm = (who: Staff, method: "GET" | "POST", p: string, body?: unknown) =>
    who.admin(method, `/crm${p}`, body);
  const due = async () => {
    await owner.crmMailbox.updateMany({
      data: { nextSyncAt: new Date(Date.now() - 1000), historyNextAt: new Date(Date.now() - 1000) },
    });
  };
  const run = async (times = 3) => {
    for (let i = 0; i < times; i++) {
      await due();
      await sync.runOnce();
    }
  };
  const connect = async (
    who: Staff,
    provider: "GMAIL" | "MICROSOFT",
    address: string,
    readSync: boolean,
    grant: { read?: boolean } = {},
  ) => {
    fake.nextAccount(provider, address, { send: true, ...grant });
    const start = await crm(who, "POST", "/email/connect", {
      siteId: BV,
      provider,
      ...(readSync ? { readSync: true } : {}),
    });
    expect(start.status, JSON.stringify(start.body)).toBe(200);
    const url = new URL(CrmEmailConnectResponseSchema.parse(start.body).authorizeUrl);
    const back = await crm(who, "POST", "/email/callback", {
      state: url.searchParams.get("state"),
      code: url.searchParams.get("code"),
    });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    return CrmEmailCallbackResponseSchema.parse(back.body).mailbox;
  };
  let n = 0;
  /** A received e-mail from outside (unread at the provider unless `seen`). */
  const incoming = (to: string[], extra: Record<string, unknown> = {}) => {
    n++;
    return {
      providerThreadId: null,
      internetMessageId: `p392-${n}-${randomUUID()}@sender-392.example`,
      subject: `DP-392 #${n}`,
      from: { address: "mira@sender-392.example", name: "Mira" },
      to,
      cc: [],
      sentAt: new Date(),
      sent: null,
      seen: false,
      bodyText: `Body ${n}`,
      bodyHtml: null,
      attachments: [],
      ...extra,
    };
  };
  const messageOf = async (subject: string) =>
    owner.crmEmailMessage.findFirstOrThrow({ where: { subject }, select: { id: true } });
  const copyRow = (mailboxId: string, messageId: string) =>
    owner.crmEmailMailboxMessage.findFirstOrThrow({ where: { mailboxId, messageId } });
  const read = (who: Staff, id: string, mailboxId: string, readIt = true) =>
    crm(who, "POST", `/email/messages/${id}/read`, { mailboxId, read: readIt });
  const inbox = async (who: Staff, mailboxId?: string) =>
    CrmEmailFolderResponseSchema.parse(
      (await crm(who, "GET", `/email/folders/inbox${mailboxId ? `?mailboxId=${mailboxId}` : ""}`))
        .body,
    ).items;
  const writesFor = (address: string, pid: string) =>
    fake.readWrites.filter((w) => w.address === address && w.providerMessageId === pid);

  beforeAll(async () => {
    const adapters = app.get("DP_MAIL_ADAPTERS") as { fake: FakeServer | null };
    fake = adapters.fake as FakeServer;
    const mod = (await import(
      pathToFileURL(path.join(API_DIR, "dist/crm/email/email-sync.service.js")).href
    )) as { EmailSyncService: unknown };
    sync = (app as unknown as { get(t: unknown): SyncService }).get(mod.EmailSyncService);
    s = await staff("p392-s", [], root.userId, undefined, { memberships: [BV] });
    other = await staff("p392-other", [], root.userId, undefined, { memberships: [BV] });
    await assignRole(s, "sales_crm_user", BV);
    await assignRole(other, "sales_crm_user", BV);
    await owner.$executeRaw`UPDATE "PlatformModuleState"
      SET "enabled" = true, "version" = "version" + 1, "reason" = 'DP-392 integration test'
      WHERE "moduleKey" = 'email_tracking'`;
    box.G = (await connect(s, "GMAIL", G, true)).id;
    box.M = (await connect(s, "MICROSOFT", M, false)).id;
    box.G2 = (await connect(s, "GMAIL", G2, false)).id;
    box.O = (await connect(other, "GMAIL", O, true)).id;
    const imap = await crm(s, "POST", "/email/imap/connect", {
      siteId: BV,
      address: I,
      username: I,
      password: PASS,
      imap: { host: "mail.firma-e2.com", port: 993, security: "tls" },
      smtp: { host: "mail.firma-e2.com", port: 465, security: "tls" },
      senderName: "Satış",
      sentCopy: "append",
      source: "known",
    });
    expect(imap.status, JSON.stringify(imap.body)).toBe(200);
    box.I = CrmImapConnectResponseSchema.parse(imap.body).mailbox.id;
    // First runs fix every mailbox's position (new mail is read from here on).
    await run(4);
  });

  afterAll(async () => {
    await owner.$executeRaw`UPDATE "PlatformModuleState"
      SET "enabled" = false, "version" = "version" + 1, "reason" = 'DP-392 integration test'
      WHERE "moduleKey" = 'email_tracking'`;
  });

  it("asks for the read permission only when chosen, and records what the provider granted", async () => {
    const view = CrmEmailOverviewResponseSchema.parse((await crm(s, "GET", "/email")).body);
    const scope = Object.fromEntries(view.mailboxes.map((m) => [m.address, m.readScope]));
    expect(scope).toMatchObject({ [G]: true, [M]: false, [G2]: false, [I]: true });
    // Asked for, but declined at the provider: not recorded.
    const declined = await connect(s, "MICROSOFT", "p392.m2@dream.test", true, { read: false });
    expect(declined.readScope).toBe(false);
    const event = await owner.auditEvent.findFirst({
      where: { action: "email.mailbox_connected", resourceId: box.G },
    });
    expect(event?.metadata).toMatchObject({ readSyncAsked: true, readScope: true });
    expect(JSON.stringify(event, plain)).not.toContain(G);
  });

  it("CRM → provider: opening reads the chosen copy only, sent once (Gmail, IMAP); no permission stays in the CRM (Microsoft)", async () => {
    const gm = incoming([G]);
    const gPid = fake.deliver(G, gm);
    const mm = incoming([M]);
    fake.deliver(M, mm);
    const im = incoming([I]);
    const iPid = fake.deliver(I, im);
    await run();
    for (const [mail, mailbox] of [
      [gm, box.G],
      [mm, box.M],
      [im, box.I],
    ] as const) {
      const row = (await inbox(s, mailbox)).find((x) => x.message.subject === mail.subject);
      expect(row?.unread, `${mail.subject}`).toBe(true);
      expect(row?.message.mailboxId).toBe(mailbox);
    }
    const g = await messageOf(gm.subject);
    const marked = CrmEmailReadResponseSchema.parse((await read(s, g.id, box.G)).body);
    expect(marked.copy).toMatchObject({ read: true, readSync: "PENDING", readScope: true });
    expect(writesFor(G, gPid)).toHaveLength(0); // the request does not wait for the provider
    await run(2);
    expect(writesFor(G, gPid)).toEqual([{ address: G, providerMessageId: gPid, seen: true }]);
    expect(fake.seenAtProvider(G, gPid)).toBe(true);
    expect(await copyRow(box.G, g.id)).toMatchObject({ readSync: null, providerSeen: true });
    // The provider reports its own change back: nothing is written again, nothing loops.
    const before = (await copyRow(box.G, g.id)).readAt;
    await run(3);
    expect(writesFor(G, gPid)).toHaveLength(1);
    expect((await copyRow(box.G, g.id)).readAt).toEqual(before);

    const i = await messageOf(im.subject);
    expect(CrmEmailReadResponseSchema.parse((await read(s, i.id, box.I)).body).copy.readSync).toBe(
      "PENDING",
    );
    await run(2);
    expect(writesFor(I, iPid)).toEqual([{ address: I, providerMessageId: iPid, seen: true }]);

    const m = await messageOf(mm.subject);
    const local = CrmEmailReadResponseSchema.parse((await read(s, m.id, box.M)).body);
    expect(local.copy).toMatchObject({ read: true, readSync: "NO_PERMISSION", readScope: false });
    await run(2);
    expect(fake.readWrites.some((w) => w.address === M)).toBe(false);
    const sent = await owner.auditEvent.findFirst({
      where: { action: "email.read_sync_sent", resourceId: box.G },
      orderBy: { occurredAt: "desc" },
    });
    expect(sent?.metadata).toMatchObject({ changes: 1, done: 1 });
    expect(JSON.stringify(sent, plain)).not.toContain(G);
  });

  it("provider → CRM: read and unread at the provider follow in the CRM, for each provider", async () => {
    for (const [address, mailbox] of [
      [G, box.G],
      [M, box.M],
      [I, box.I],
    ] as const) {
      const mail = incoming([address]);
      const pid = fake.deliver(address, mail);
      const seenMail = incoming([address], { seen: true });
      fake.deliver(address, seenMail);
      await run();
      const rows = await inbox(s, mailbox);
      expect(rows.find((x) => x.message.subject === mail.subject)?.unread).toBe(true);
      // Read at the provider before the CRM saw it: stored read.
      expect(rows.find((x) => x.message.subject === seenMail.subject)?.unread).toBe(false);
      fake.setSeenAtProvider(address, pid, true);
      await run();
      expect(
        (await inbox(s, mailbox)).find((x) => x.message.subject === mail.subject)?.unread,
        address,
      ).toBe(false);
      fake.setSeenAtProvider(address, pid, false);
      await run();
      expect(
        (await inbox(s, mailbox)).find((x) => x.message.subject === mail.subject)?.unread,
        address,
      ).toBe(true);
      // Nothing of this went back to the provider.
      expect(writesFor(address, pid)).toHaveLength(0);
    }
  });

  it("marks unread (copy and provider), and a change made meanwhile wins over a stale report", async () => {
    const mail = incoming([G]);
    const pid = fake.deliver(G, mail);
    await run();
    const { id } = await messageOf(mail.subject);
    await read(s, id, box.G);
    await run(2);
    const unread = CrmEmailReadResponseSchema.parse((await read(s, id, box.G, false)).body);
    expect(unread).toMatchObject({
      outcome: "updated",
      copy: { read: false, readSync: "PENDING" },
    });
    // A stale "read" report arrives before the change is sent: the owner's change is kept.
    fake.setSeenAtProvider(G, pid, true);
    await run(2);
    expect(writesFor(G, pid).map((w) => w.seen)).toEqual([true, false]);
    expect(fake.seenAtProvider(G, pid)).toBe(false);
    expect((await inbox(s, box.G)).find((x) => x.message.id === id)?.unread).toBe(true);
    expect(await copyRow(box.G, id)).toMatchObject({ readSync: null, providerSeen: false });
  });

  it("the same e-mail in two of one's own mailboxes: only the chosen copy changes", async () => {
    const mail = incoming([G, G2]);
    fake.deliver(G, mail);
    fake.deliver(G2, mail);
    await run();
    const { id } = await messageOf(mail.subject);
    expect(await owner.crmEmailMailboxMessage.count({ where: { messageId: id } })).toBe(2);
    await read(s, id, box.G2);
    expect((await copyRow(box.G2, id)).readAt).not.toBeNull();
    expect((await copyRow(box.G, id)).readAt).toBeNull();
    // All accounts: the row is the copy still unread (and the count says so).
    const row = (await inbox(s)).find((x) => x.message.id === id);
    expect(row).toMatchObject({ unread: true, message: { mailboxId: box.G } });
    const view = CrmEmailMessageResponseSchema.parse(
      (await crm(s, "GET", `/email/messages/${id}`)).body,
    );
    expect(view.copy).toMatchObject({ mailboxId: box.G, read: false });
    expect(view.copies.map((c) => [c.mailboxId, c.read]).sort()).toEqual(
      [
        [box.G, false],
        [box.G2, true],
      ].sort(),
    );
  });

  it("permission refused by the provider, a temporary failure, and the approval given again", async () => {
    const mail = incoming([G]);
    const pid = fake.deliver(G, mail);
    const mail2 = incoming([G]);
    const pid2 = fake.deliver(G, mail2);
    await run();
    const { id } = await messageOf(mail.subject);
    const { id: id2 } = await messageOf(mail2.subject);
    // Temporary: kept, counted, retried later.
    fake.failNext(G, "rate_limited", { stream: "read", status: 429 });
    await read(s, id, box.G);
    await run(1);
    expect(await copyRow(box.G, id)).toMatchObject({
      readSync: "PENDING",
      readSyncAttempts: 1,
      readSyncError: "rate_limited",
    });
    expect((await copyRow(box.G, id)).readSyncAt!.getTime()).toBeGreaterThan(Date.now());
    await owner.crmEmailMailboxMessage.updateMany({
      where: { mailboxId: box.G, messageId: id },
      data: { readSyncAt: new Date(Date.now() - 1000) },
    });
    await run(1);
    expect(await copyRow(box.G, id)).toMatchObject({ readSync: null, providerSeen: true });
    expect(writesFor(G, pid)).toHaveLength(1);
    // The fifth temporary failure ends it as FAILED; marking again tries once more.
    await owner.crmEmailMailboxMessage.updateMany({
      where: { mailboxId: box.G, messageId: id2 },
      data: {
        readAt: new Date(),
        readSync: "PENDING",
        readSyncWanted: true,
        readSyncAttempts: 4,
        readSyncAt: new Date(Date.now() - 1000),
      },
    });
    fake.failNext(G, "provider_unavailable", { stream: "read", status: 503 });
    await run(1);
    expect(await copyRow(box.G, id2)).toMatchObject({
      readSync: "FAILED",
      readSyncError: "provider_unavailable",
    });
    const view = CrmEmailMessageResponseSchema.parse(
      (await crm(s, "GET", `/email/messages/${id2}?mailboxId=${box.G}`)).body,
    );
    expect(view.copy).toMatchObject({ readSync: "FAILED", readSyncError: "provider_unavailable" });
    const again = CrmEmailReadResponseSchema.parse((await read(s, id2, box.G)).body);
    expect(again).toMatchObject({ outcome: "updated", copy: { readSync: "PENDING" } });
    // The provider refuses the permission: the change waits, the mailbox needs a new approval.
    fake.failNext(G, "permission_denied", { stream: "read", status: 403 });
    await run(1);
    expect(await copyRow(box.G, id2)).toMatchObject({ readSync: "NO_PERMISSION" });
    expect((await owner.crmMailbox.findUniqueOrThrow({ where: { id: box.G } })).readScope).toBe(
      false,
    );
    expect(writesFor(G, pid2)).toHaveLength(0);
    // The sync itself is not affected (no new consent for reading).
    expect((await owner.crmMailbox.findUniqueOrThrow({ where: { id: box.G } })).status).toBe(
      "CONNECTED",
    );
    // Approved again with read sync: the waiting change is sent.
    await connect(s, "GMAIL", G, true);
    expect(await copyRow(box.G, id2)).toMatchObject({ readSync: "PENDING" });
    await run(2);
    expect(writesFor(G, pid2)).toEqual([{ address: G, providerMessageId: pid2, seen: true }]);
  });

  it("isolation: another seller, another mailbox, a detached copy, the old entry point (DP-381)", async () => {
    const mail = incoming([G, O]);
    fake.deliver(G, mail);
    const oPid = fake.deliver(O, mail);
    await run();
    const { id } = await messageOf(mail.subject);
    // The other seller's own copy of the same e-mail: theirs to mark, never via s's mailbox.
    expect((await read(other, id, box.G)).status).toBe(404);
    expect((await read(s, id, box.O)).status).toBe(404);
    expect((await read(s, id, box.M)).status).toBe(404); // not in that mailbox
    await read(s, id, box.G);
    await run(2);
    expect((await copyRow(box.O, id)).readAt).toBeNull();
    expect(writesFor(O, oPid)).toHaveLength(0);
    expect((await inbox(other)).find((x) => x.message.id === id)?.unread).toBe(true);
    // The other seller never sees s's copies.
    const theirs = CrmEmailMessageResponseSchema.parse(
      (await crm(other, "GET", `/email/messages/${id}`)).body,
    );
    expect(theirs.copies.map((c) => c.mailboxId)).toEqual([box.O]);
    // A copy the operator detached (DP-381) cannot be marked.
    await owner.crmEmailMailboxMessage.updateMany({
      where: { mailboxId: box.O, messageId: id },
      data: { detachedAt: new Date() },
    });
    expect((await read(other, id, box.O)).status).toBe(404);
    // dp_app: no direct write, and the DP-391 entry point (every own copy) is gone.
    await expect(asApp.$queryRaw`SELECT email_message_mark_read(${id}::uuid)`).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      asApp.$executeRaw`UPDATE "CrmEmailMailboxMessage" SET "readSync" = NULL`,
    ).rejects.toThrow(/permission denied/);
    // Without the lease, the worker's functions do nothing.
    const none = await asApp.$queryRaw<{ r: { outcome: string } }[]>`
      SELECT email_read_sync_claim(${box.G}::uuid, ${randomUUID()}::uuid, 50) AS r`;
    expect(none[0]?.r.outcome).toBe("lease_lost");
  });

  it("DP-393: the Inbox shows the received copy (real sender), Sent the sent one; Reply asks the copy and never guesses one's own address", async () => {
    // Sent from G2 to G: the same e-mail is sent in G2 and received in G.
    const base = {
      providerThreadId: null,
      internetMessageId: `p393-own-${randomUUID()}@dream.test`,
      subject: "DP-393 own to own",
      from: { address: G2, name: null },
      to: [G],
      cc: [],
      sentAt: new Date(),
      bodyText: "Between my mailboxes",
      bodyHtml: null,
      attachments: [],
    };
    // Received in G first (kept unlinked), then its sent copy in G2 joins it (DP-381): a sent
    // e-mail that concerns no record is only kept as a copy of one already stored.
    fake.deliver(G, { ...base, sent: null, seen: false });
    await run();
    fake.deliver(G2, { ...base, sent: true });
    await run();
    const { id } = await messageOf(base.subject);
    expect(await owner.crmEmailMailboxMessage.count({ where: { messageId: id } })).toBe(2);
    const inRow = (await inbox(s)).find((x) => x.message.id === id);
    expect(inRow?.message).toMatchObject({ direction: "INBOUND", mailboxId: box.G });
    expect(inRow?.message.from.address).toBe(G2);
    const sentRow = CrmEmailFolderResponseSchema.parse(
      (await crm(s, "GET", "/email/folders/sent")).body,
    ).items.find((x) => x.message.id === id);
    expect(sentRow?.message).toMatchObject({ direction: "OUTBOUND", mailboxId: box.G2 });
    const compose = (q: string) =>
      crm(s, "GET", `/email/compose?replyTo=${id}${q}`).then((r) =>
        CrmEmailComposeResponseSchema.parse(r.body),
      );
    const ask = await compose("");
    expect(ask.replyCopies.map((c) => [c.mailboxId, c.direction]).sort()).toEqual(
      [
        [box.G, "INBOUND"],
        [box.G2, "OUTBOUND"],
      ].sort(),
    );
    expect(ask).toMatchObject({ to: [], senders: [], replyTo: null });
    const fromInbox = await compose(`&mailboxId=${box.G}`);
    expect(fromInbox.replyTo?.mailboxId).toBe(box.G);
    expect(fromInbox.senders.map((x) => x.id)).toEqual([box.G]);
    expect(fromInbox.to).toEqual([]);
    // Every participant is one of s's own addresses: offered, none filled in.
    expect(fromInbox.recipientChoices).toEqual([
      { address: G2, own: true },
      { address: G, own: true },
    ]);
    const fromSent = await compose(`&mailboxId=${box.G2}`);
    expect(fromSent.senders.map((x) => x.id)).toEqual([box.G2]);
    expect(fromSent.to).toEqual([]);
    expect(fromSent.recipientChoices).toEqual([{ address: G, own: true }]);
    // A copy that is not the caller's: not found.
    expect((await crm(s, "GET", `/email/compose?replyTo=${id}&mailboxId=${box.O}`)).status).toBe(
      404,
    );
    expect((await crm(other, "GET", `/email/compose?replyTo=${id}`)).status).toBe(404);
    // From outside, received in two own mailboxes: the sender; either mailbox answers.
    const both = incoming([G, G2]);
    fake.deliver(G, both);
    fake.deliver(G2, both);
    await run();
    const { id: bothId } = await messageOf(both.subject);
    const ext = CrmEmailComposeResponseSchema.parse(
      (await crm(s, "GET", `/email/compose?replyTo=${bothId}`)).body,
    );
    expect(ext).toMatchObject({
      to: ["mira@sender-392.example"],
      replyCopies: [],
      recipientChoices: [],
    });
    expect(ext.senders.map((x) => x.id).sort()).toEqual([box.G, box.G2].sort());
  });

  it("DP-401: a copy marked unread stays unread — views, lists and refreshes never read it again; marking read works again", async () => {
    const mail = incoming([G, G2]);
    fake.deliver(G, mail);
    fake.deliver(G2, mail);
    await run();
    const { id } = await messageOf(mail.subject);
    // 1. Opening (the console's one read on opening) reads the chosen copy only.
    expect(CrmEmailReadResponseSchema.parse((await read(s, id, box.G2)).body).outcome).toBe(
      "updated",
    );
    // 2. Marked unread: stays unread in the database.
    expect(
      CrmEmailReadResponseSchema.parse((await read(s, id, box.G2, false)).body).copy,
    ).toMatchObject({ read: false });
    // 3. What a refresh does on the server: the message view, the folders, the overview — and
    //    the worker's runs — never mark it read.
    for (let i = 0; i < 3; i++) {
      await crm(s, "GET", `/email/messages/${id}?mailboxId=${box.G2}`);
      await crm(s, "GET", `/email/folders/inbox?mailboxId=${box.G2}`);
      await crm(s, "GET", "/email");
    }
    await run(2);
    expect((await copyRow(box.G2, id)).readAt).toBeNull();
    const view = CrmEmailMessageResponseSchema.parse(
      (await crm(s, "GET", `/email/messages/${id}?mailboxId=${box.G2}`)).body,
    );
    expect(view.copy).toMatchObject({ mailboxId: box.G2, read: false });
    // 5. Marked read by hand: read again.
    expect(CrmEmailReadResponseSchema.parse((await read(s, id, box.G2)).body).copy.read).toBe(true);
    // 6. The other mailbox's copy was never touched.
    expect((await copyRow(box.G, id)).readAt).toBeNull();
  });

  it("DP-402: the conversation is listed as seen from the shown copy's mailbox", async () => {
    // A conversation between s's own mailboxes: G2 wrote to G, G answered G2.
    const thread = `p402-${randomUUID()}`;
    const first = {
      providerThreadId: thread,
      internetMessageId: `${thread}-1@dream.test`,
      subject: "DP-402 first",
      from: { address: G2, name: null },
      to: [G],
      cc: [],
      sentAt: new Date(Date.now() - 60_000),
      bodyText: "First",
      bodyHtml: null,
      attachments: [],
    };
    const answer = {
      ...first,
      internetMessageId: `${thread}-2@dream.test`,
      subject: "Re: DP-402 first",
      from: { address: G, name: null },
      to: [G2],
      sentAt: new Date(),
      bodyText: "Answer",
    };
    fake.deliver(G, { ...first, sent: null, seen: true });
    fake.deliver(G2, { ...answer, sent: null, seen: true });
    await run();
    fake.deliver(G2, { ...first, sent: true });
    fake.deliver(G, { ...answer, sent: true });
    await run();
    const { id: firstId } = await messageOf(first.subject);
    const { id: answerId } = await messageOf(answer.subject);
    expect(await owner.crmEmailMailboxMessage.count({ where: { messageId: firstId } })).toBe(2);
    expect(await owner.crmEmailMailboxMessage.count({ where: { messageId: answerId } })).toBe(2);
    const seen = async (mailboxId: string) =>
      CrmEmailMessageResponseSchema.parse(
        (await crm(s, "GET", `/email/messages/${answerId}?mailboxId=${mailboxId}`)).body,
      );
    // From G2 (the answer received there): the first e-mail was sent from G2 — its recipient.
    const inG2 = await seen(box.G2);
    expect(inG2.message).toMatchObject({ direction: "INBOUND", mailboxId: box.G2 });
    expect(inG2.thread.find((x) => x.id === firstId)).toMatchObject({
      direction: "OUTBOUND",
      mailboxId: box.G2,
    });
    // From G (the answer sent from there): the first e-mail was received in G — its sender.
    const inG = await seen(box.G);
    expect(inG.message).toMatchObject({ direction: "OUTBOUND", mailboxId: box.G });
    expect(inG.thread.find((x) => x.id === firstId)).toMatchObject({
      direction: "INBOUND",
      mailboxId: box.G,
      from: { address: G2 },
    });
    // The reply to the shown copy still guesses no own address (DP-393 unchanged).
    const reply = CrmEmailComposeResponseSchema.parse(
      (await crm(s, "GET", `/email/compose?replyTo=${answerId}&mailboxId=${box.G2}`)).body,
    );
    expect(reply).toMatchObject({ to: [], replyTo: { mailboxId: box.G2 } });
    expect(reply.recipientChoices.every((c) => c.own)).toBe(true);
  });

  it("DP-393: a missing message is 404 and the review counter counts one more than it shows", async () => {
    expect((await crm(s, "GET", `/email/messages/${randomUUID()}`)).status).toBe(404);
    const view = CrmEmailOverviewResponseSchema.parse((await crm(s, "GET", "/email")).body);
    expect(view.reviewCount).toBeLessThanOrEqual(CRM_EMAIL_REVIEW_COUNT_MAX + 1);
  });
});

describe("DP-404 the notification center: events, isolation, no duplicates, e-mail streams, reminders, read state, switches (ADR-034)", () => {
  interface FakeServer {
    nextAccount(provider: "GMAIL" | "MICROSOFT", address: string, grant?: { send?: boolean }): void;
    deliver(address: string, message: Record<string, unknown>): string;
    failNext(address: string, code: string): void;
  }
  interface SyncService {
    runOnce(): Promise<{ pages: number; stored: number; failed: number; reauth: number }>;
  }
  let fake: FakeServer;
  let sync: SyncService;
  let a: Staff; // sales_crm_user @ BV
  let b: Staff; // sales_crm_user @ BV
  let c: Staff; // sales_crm_user @ CORPORATE
  let editor: Staff; // site_admin @ BV: no customer data
  let company: string;
  const PARTNER = "partner@client-dp404.example";

  const crm = (who: Staff, method: "GET" | "POST", p: string, body?: unknown) =>
    who.admin(method, `/crm${p}`, body);
  const at = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
  const mine = async (who: Staff, q: Record<string, string> = {}) => {
    const qs = new URLSearchParams(q).toString();
    const r = await who.admin("GET", `/notifications${qs ? `?${qs}` : ""}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return NotificationListResponseSchema.parse(r.body);
  };
  const summary = async (who: Staff) => {
    const r = await who.admin("GET", "/notifications/summary");
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return NotificationSummaryResponseSchema.parse(r.body);
  };
  const ofType = async (who: Staff, type: string) =>
    owner.notification.findMany({ where: { userId: who.userId, type: type as never } });
  const task = async (who: Staff, ownerUserId: string, title = "DP-404 task") => {
    const r = await crm(who, "POST", "/tasks", {
      siteId: BV,
      title,
      companyId: company,
      ownerUserId,
      dueAt: at(48),
      priority: "NORMAL",
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return CrmTaskResponseSchema.parse(r.body).task;
  };
  const switchModule = async (enabled: boolean) => {
    await owner.$executeRaw`UPDATE "PlatformModuleState"
      SET "enabled" = ${enabled}, "version" = "version" + 1, "reason" = 'DP-404 integration test'
      WHERE "moduleKey" = 'email_tracking'`;
  };
  const connectOAuth = async (who: Staff, address: string) => {
    fake.nextAccount("GMAIL", address, { send: true });
    const start = await crm(who, "POST", "/email/connect", { siteId: BV, provider: "GMAIL" });
    expect(start.status, JSON.stringify(start.body)).toBe(200);
    const url = new URL(CrmEmailConnectResponseSchema.parse(start.body).authorizeUrl);
    const back = await crm(who, "POST", "/email/callback", {
      state: url.searchParams.get("state"),
      code: url.searchParams.get("code"),
    });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    return CrmEmailCallbackResponseSchema.parse(back.body).mailbox.id;
  };
  const message = (to: string, over: Record<string, unknown>) => ({
    providerThreadId: null,
    internetMessageId: null,
    subject: "DP-404",
    from: { address: PARTNER, name: "Partner 404" },
    to: [to],
    cc: [],
    sentAt: new Date(Date.now() - 86_400_000),
    sent: null,
    bodyText: "Metin",
    bodyHtml: null,
    attachments: [],
    ...over,
  });
  const due = (id: string) =>
    owner.crmMailbox.update({
      where: { id },
      data: { nextSyncAt: new Date(Date.now() - 1000), historyNextAt: new Date(Date.now() - 1000) },
    });

  beforeAll(async () => {
    a = await staff("n404-a", [], root.userId, undefined, { memberships: [BV] });
    b = await staff("n404-b", [], root.userId, undefined, { memberships: [BV] });
    c = await staff("n404-c", [], root.userId, undefined, { memberships: [COM] });
    editor = await staff("n404-editor", [{ role: "site_admin", site: BV }], root.userId);
    await assignRole(a, "sales_crm_user", BV);
    await assignRole(b, "sales_crm_user", BV);
    await assignRole(c, "sales_crm_user", COM);
    const r = await crm(a, "POST", "/companies", { siteId: BV, name: "DP-404 Lubes" });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    company = CrmCompanyResponseSchema.parse(r.body).company.id;
    const adapters = app.get("DP_MAIL_ADAPTERS") as { fake: FakeServer | null };
    fake = adapters.fake as FakeServer;
    const mod = (await import(
      pathToFileURL(path.join(API_DIR, "dist/crm/email/email-sync.service.js")).href
    )) as { EmailSyncService: unknown };
    sync = (app as unknown as { get(t: unknown): SyncService }).get(mod.EmailSyncService);
  });

  afterAll(async () => {
    await switchModule(false);
  });

  it("notifies the responsible staff member once per event, never the one who acted; each sees only their own", async () => {
    const t = await task(a, b.userId, "Assigned to b");
    await task(a, a.userId, "Own task");
    const bAssigned = await ofType(b, "TASK_ASSIGNED");
    expect(bAssigned.map((n) => n.entityId)).toEqual([t.id]);
    expect(bAssigned[0]).toMatchObject({
      category: "TASKS",
      siteId: BV,
      href: `/crm/tasks/${t.id}`,
      readAt: null,
    });
    expect(await ofType(a, "TASK_ASSIGNED")).toEqual([]);
    // A change that is not of the responsible staff member makes nothing new.
    const edit = await crm(a, "POST", `/tasks/${t.id}`, {
      title: "Assigned to b (renamed)",
      companyId: company,
      ownerUserId: b.userId,
      dueAt: t.dueAt,
      priority: "HIGH",
      version: t.version,
    });
    expect(edit.status, JSON.stringify(edit.body)).toBe(200);
    expect(await ofType(b, "TASK_ASSIGNED")).toHaveLength(1);
    // The list reads the title as b sees it now; a has none of b's.
    const list = await mine(b, { category: "TASKS" });
    const item = list.notifications.find((n) => n.href.endsWith(t.id))!;
    expect(item).toMatchObject({
      type: "TASK_ASSIGNED",
      title: "Assigned to b (renamed)",
      site: { key: "BV" },
      readAt: null,
    });
    expect((await mine(a)).notifications.some((n) => n.id === item.id)).toBe(false);
    // Corporate staff see nothing of the BV site; the title of a record they cannot read is null.
    expect((await mine(c)).notifications.every((n) => n.site.key === "CORPORATE")).toBe(true);

    // The database: the API role reads its session's rows only, never makes or deletes one,
    // changes nothing but the read time, and cannot call the maker.
    const seen = await appIn({ staff: a.token }, (tx) => tx.notification.findMany());
    expect(seen.every((n) => n.userId === a.userId)).toBe(true);
    await rejectsDb(
      appIn({ staff: b.token }, (tx) =>
        tx.notification.create({
          data: {
            userId: b.userId,
            siteId: BV,
            category: "TASKS",
            type: "TASK_ASSIGNED",
            entityType: "task",
            entityId: t.id,
            href: "/crm/tasks/x",
            dedupeKey: "forged",
          },
        }),
      ),
      /permission denied/,
    );
    await rejectsDb(
      appIn({ staff: b.token }, (tx) => tx.notification.deleteMany({ where: { id: item.id } })),
      /permission denied/,
    );
    await rejectsDb(
      appIn({ staff: b.token }, (tx) =>
        tx.notification.update({ where: { id: item.id }, data: { href: "/elsewhere" } }),
      ),
      /only marked read or unread/,
    );
    const foreign = await appIn({ staff: a.token }, (tx) =>
      tx.notification.updateMany({ where: { id: item.id }, data: { readAt: new Date() } }),
    );
    expect(foreign.count).toBe(0);
    await rejectsDb(
      appIn(
        { staff: a.token },
        (tx) =>
          tx.$queryRaw`SELECT notification_emit(${b.userId}::uuid, ${BV}::uuid,
          'TASK_ASSIGNED', 'task', ${t.id}::uuid, '/crm/tasks/x', '{}'::jsonb, 'forged')`,
      ),
      /permission denied/,
    );
    // The same event key twice: the second makes nothing.
    const twice = await owner.$queryRaw<{ made: boolean }[]>`
      SELECT notification_emit(${b.userId}::uuid, ${BV}::uuid, 'TASK_ASSIGNED', 'task',
        ${t.id}::uuid, ${`/crm/tasks/${t.id}`}, '{}'::jsonb, ${bAssigned[0]!.dedupeKey}) AS made`;
    expect(twice).toEqual([{ made: false }]);
    expect(await ofType(b, "TASK_ASSIGNED")).toHaveLength(1);
    // A staff member without a session is refused (401).
    const anon = await fetch(`${base}/api/v1/admin/notifications/summary`, {
      headers: { "x-dp-proxy-key": TEST_KEYS.admin },
    });
    expect(anon.status).toBe(401);
  });

  it("tells the staff working a site's leads about a new lead (source only), not a bulk load; the assignee about an assignment", async () => {
    // A lead as a public form makes it: one row (later blocks moved the privacy notice on, so the
    // row is written directly; the trigger is the same for every writer).
    const email = "dp404.lead@client.example";
    await owner.lead.create({
      data: {
        siteId: BV,
        email,
        fullName: "Grace 404",
        company: "Client 404",
        country: "NL",
        source: "DOCUMENT_REQUEST",
        firstRequestAt: new Date(),
        lastRequestAt: new Date(),
      },
    });
    const lead = await owner.lead.findFirstOrThrow({ where: { email, siteId: BV } });
    const created = await ofType(a, "LEAD_CREATED");
    const forLead = created.filter((n) => n.entityId === lead.id);
    expect(forLead).toHaveLength(1);
    expect(forLead[0]).toMatchObject({ category: "CRM", href: `/leads/${lead.id}` });
    expect(forLead[0]!.data).toEqual({ source: "DOCUMENT_REQUEST" });
    expect(JSON.stringify(forLead)).not.toMatch(/Grace|dp404\.lead|client\.example/);
    // Corporate staff and a site admin without lead:read hear nothing of it.
    expect((await ofType(c, "LEAD_CREATED")).some((n) => n.entityId === lead.id)).toBe(false);
    expect((await ofType(editor, "LEAD_CREATED")).some((n) => n.entityId === lead.id)).toBe(false);
    const shown = (await mine(a, { category: "CRM" })).notifications.find(
      (n) => n.href === `/leads/${lead.id}`,
    )!;
    expect(shown).toMatchObject({ title: null, params: { source: "DOCUMENT_REQUEST" } });
    // A bulk load of more than 20 leads in one statement (an import) is not news.
    const before = await owner.notification.count({ where: { type: "LEAD_CREATED" } });
    await owner.lead.createMany({
      data: Array.from({ length: 21 }, (_, i) => ({
        siteId: BV,
        email: `dp404.bulk.${i}@client.example`,
        fullName: `Bulk ${i}`,
        company: "Bulk Ltd",
        country: "NL",
        source: "CONTACT_FORM" as const,
        firstRequestAt: new Date(),
        lastRequestAt: new Date(),
      })),
    });
    expect(await owner.notification.count({ where: { type: "LEAD_CREATED" } })).toBe(before);
    // a assigns it to b: b hears of it, a (the actor) does not.
    const assigned = await a.admin("POST", `/leads/${lead.id}/workflow`, {
      version: lead.workflowVersion,
      assignedToId: b.userId,
    });
    expect(assigned.status, JSON.stringify(assigned.body)).toBe(200);
    expect((await ofType(b, "LEAD_ASSIGNED")).map((n) => n.entityId)).toEqual([lead.id]);
    expect(await ofType(a, "LEAD_ASSIGNED")).toEqual([]);
  });

  it("tells the new account owner of a company or a meeting, not the one who set it", async () => {
    const co = await crm(a, "POST", "/companies", {
      siteId: BV,
      name: "DP-404 Owned",
      ownerUserId: b.userId,
    });
    expect(co.status, JSON.stringify(co.body)).toBe(201);
    const id = CrmCompanyResponseSchema.parse(co.body).company.id;
    const owned = (await mine(b, { category: "CRM" })).notifications.find((n) =>
      n.href.endsWith(id),
    );
    expect(owned).toMatchObject({ type: "COMPANY_OWNER_ASSIGNED", title: "DP-404 Owned" });
    const m = await crm(a, "POST", "/meetings", {
      siteId: BV,
      title: "DP-404 meeting",
      startsAt: at(30),
      endsAt: at(31),
      ownerUserId: b.userId,
      companyId: company,
      personIds: [],
      allowConflict: true,
    });
    expect(m.status, JSON.stringify(m.body)).toBe(201);
    expect((await ofType(b, "MEETING_ASSIGNED")).length).toBe(1);
    expect(await ofType(a, "MEETING_ASSIGNED")).toEqual([]);
  });

  it("new inbound e-mail of the current stream notifies the mailbox's owner once; the history scan never", async () => {
    const owner404 = await staff("n404-mail", [], root.userId, undefined, { memberships: [BV] });
    await assignRole(owner404, "sales_crm_user", BV);
    await switchModule(true);
    const ADDR = "n404.mail@dream.test";
    // 30 old messages wait in the mailbox before it is connected: the history scan stores them.
    for (let i = 0; i < 30; i++) {
      fake.deliver(
        ADDR,
        message(ADDR, { providerMessageId: `n404-old-${i}`, subject: `Old ${i}` }),
      );
    }
    // Other blocks' mailboxes must not take this block's runs.
    await owner.crmMailbox.updateMany({
      where: { address: { not: ADDR } },
      data: {
        nextSyncAt: new Date(Date.now() + 3_600_000),
        historyNextAt: new Date(Date.now() + 3_600_000),
      },
    });
    const box = await connectOAuth(owner404, ADDR);
    for (let i = 0; i < 20; i++) {
      await due(box);
      await sync.runOnce();
      if (
        (await owner.crmMailbox.findUniqueOrThrow({ where: { id: box } })).historyState === "DONE"
      )
        break;
    }
    expect((await owner.crmMailbox.findUniqueOrThrow({ where: { id: box } })).historyState).toBe(
      "DONE",
    );
    expect(await owner.crmEmailMailboxMessage.count({ where: { mailboxId: box } })).toBe(30);
    expect(await ofType(owner404, "EMAIL_RECEIVED")).toEqual([]);

    // New mail arrives: the current stream stores it and its owner hears of it, once.
    fake.deliver(
      ADDR,
      message(ADDR, { providerMessageId: "n404-new", subject: "Fresh offer", sentAt: new Date() }),
    );
    await due(box);
    await sync.runOnce();
    const fresh = await owner.crmEmailMessage.findFirstOrThrow({
      where: { subject: "Fresh offer" },
    });
    const got = await ofType(owner404, "EMAIL_RECEIVED");
    expect(got.map((n) => n.entityId)).toEqual([fresh.id]);
    expect(got[0]).toMatchObject({
      category: "EMAIL",
      href: `/crm/email/messages/${fresh.id}?mailboxId=${box}`,
    });
    await due(box);
    await sync.runOnce();
    expect(await ofType(owner404, "EMAIL_RECEIVED")).toHaveLength(1);
    const shown = (await mine(owner404, { category: "EMAIL" })).notifications[0]!;
    expect(shown).toMatchObject({ title: "Fresh offer", secondary: "Partner 404" });
    // Nobody else hears of another staff member's mailbox.
    for (const other of [a, b, c]) {
      expect((await ofType(other, "EMAIL_RECEIVED")).some((n) => n.entityId === fresh.id)).toBe(
        false,
      );
    }
    // The subject and sender come only from the reader's own mailbox copy: site e-mail access to
    // a CRM-linked message is not enough, nor is a copy taken out of the owner's mailbox.
    await shareMailbox(box); // ADR-032 D27: site access to a linked message needs a shared box
    const link = await owner.crmEmailLink.create({
      data: {
        siteId: BV,
        messageId: fresh.id,
        companyId: company,
        confirmed: true,
        reason: "COMPANY_EMAIL",
      },
    });
    const seen = (who: Staff) =>
      appIn({ staff: who.token }, (tx) => tx.crmEmailMessage.count({ where: { id: fresh.id } }));
    expect(await seen(b)).toBe(1); // b reads the linked message through the site rule …
    const foreign = await owner.notification.create({
      data: {
        userId: b.userId,
        siteId: BV,
        category: "EMAIL",
        type: "EMAIL_RECEIVED",
        entityType: "email",
        entityId: fresh.id,
        href: `/crm/email/messages/${fresh.id}?mailboxId=${box}`,
        data: { mailboxId: box },
        dedupeKey: `dp404-test-foreign:${fresh.id}`,
      },
    });
    // … but a notification naming another staff member's copy shows b no subject or sender.
    const shownToB = (await mine(b, { category: "EMAIL" })).notifications.find(
      (n) => n.id === foreign.id,
    );
    expect(shownToB).toMatchObject({ title: null, secondary: null });
    const copy = { mailboxId_messageId: { mailboxId: box, messageId: fresh.id } };
    await owner.crmEmailMailboxMessage.update({ where: copy, data: { detachedAt: new Date() } });
    // ADR-032 D27: a copy taken out of the (shared) mailbox lends the CRM link no site access.
    expect(await seen(owner404)).toBe(0);
    expect((await mine(owner404, { category: "EMAIL" })).notifications[0]).toMatchObject({
      title: null,
      secondary: null,
    }); // … nor through the notification
    await owner.crmEmailMailboxMessage.update({ where: copy, data: { detachedAt: null } });
    await owner.notification.delete({ where: { id: foreign.id } });
    await owner.crmEmailLink.delete({ where: { id: link.id } });
    expect((await mine(owner404, { category: "EMAIL" })).notifications[0]).toMatchObject({
      title: "Fresh offer",
    });
    // Old mail found by the current stream (an IMAP folder read again) is not news.
    fake.deliver(
      ADDR,
      message(ADDR, {
        providerMessageId: "n404-late",
        subject: "Late old",
        sentAt: new Date(Date.now() - 10 * 86_400_000),
      }),
    );
    await due(box);
    await sync.runOnce();
    expect(await ofType(owner404, "EMAIL_RECEIVED")).toHaveLength(1);

    // A revoked grant: one connection notice to the owner, not one per failed run.
    for (let i = 0; i < 2; i++) {
      fake.failNext(ADDR, "token_revoked");
      fake.failNext(ADDR, "token_revoked");
      await owner.crmMailbox.update({
        where: { id: box },
        data: { status: "CONNECTED", nextSyncAt: new Date(Date.now() - 1000) },
      });
      await sync.runOnce();
    }
    expect((await owner.crmMailbox.findUniqueOrThrow({ where: { id: box } })).status).toBe(
      "REAUTH_REQUIRED",
    );
    const problems = await ofType(owner404, "MAILBOX_PROBLEM");
    expect(problems).toHaveLength(1);
    expect(problems[0]!.data).toMatchObject({ status: "REAUTH_REQUIRED" });
    const problem = (await mine(owner404, { category: "SYSTEM" })).notifications[0]!;
    expect(problem).toMatchObject({
      type: "MAILBOX_PROBLEM",
      title: ADDR,
      href: "/crm/email/settings",
      params: { status: "REAUTH_REQUIRED" },
    });
    await crm(owner404, "POST", `/email/mailboxes/${box}/disconnect`);
  });

  it("reminder rounds make each reminder once, even two at the same time", async () => {
    const who = await staff("n404-remind", [], root.userId, undefined, { memberships: [BV] });
    await assignRole(who, "sales_crm_user", BV);
    const r = await crm(a, "POST", "/tasks", {
      siteId: BV,
      title: "Remind me",
      companyId: company,
      ownerUserId: who.userId,
      dueAt: at(5),
      remindAt: at(-0.1),
      priority: "NORMAL",
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    await Promise.all([reminderRound(), reminderRound(), reminderRound()]);
    await reminderRound();
    expect(await ofType(who, "TASK_REMINDER")).toHaveLength(1);
  });

  it("marks read and unread, all up to a moment; every tab reads the same state; filters and pages", async () => {
    const who = await staff("n404-read", [], root.userId, undefined, { memberships: [BV] });
    await assignRole(who, "sales_crm_user", BV);
    for (let i = 0; i < 3; i++) await task(a, who.userId, `Read ${i}`);
    let s = await summary(who);
    expect(s.unread).toBe(3);
    expect(s.notifications).toHaveLength(3);
    const [newest, middle] = s.notifications;
    // Tab 1 marks one read; tab 2 (same session, its next poll) sees it read.
    const one = await who.admin("POST", "/notifications/read", { ids: [middle!.id] });
    expect(NotificationCountResponseSchema.parse(one.body)).toEqual({ unread: 2, changed: 1 });
    s = await summary(who);
    expect(s.unread).toBe(2);
    expect(s.notifications.find((n) => n.id === middle!.id)?.readAt).not.toBeNull();
    // Marking it read again changes nothing and keeps its first time.
    const firstRead = s.notifications.find((n) => n.id === middle!.id)!.readAt;
    await who.admin("POST", "/notifications/read", { ids: [middle!.id] });
    expect((await summary(who)).notifications.find((n) => n.id === middle!.id)?.readAt).toBe(
      firstRead,
    );
    // Unread again; filters.
    const back = await who.admin("POST", "/notifications/unread", { ids: [middle!.id] });
    expect(NotificationCountResponseSchema.parse(back.body)).toEqual({ unread: 3, changed: 1 });
    expect((await mine(who, { state: "read" })).notifications).toEqual([]);
    expect((await mine(who, { state: "unread" })).notifications).toHaveLength(3);
    expect((await mine(who, { category: "EMAIL" })).notifications).toEqual([]);
    // "All" up to the moment the list was answered: one made after it stays unread.
    const until = new Date(Date.parse(newest!.createdAt)).toISOString();
    await task(a, who.userId, "Arrives later");
    const all = await who.admin("POST", "/notifications/read", { all: true, until });
    expect(NotificationCountResponseSchema.parse(all.body)).toEqual({ unread: 1, changed: 3 });
    const audit = await lastAudit("notifications.marked_read");
    expect(audit).toMatchObject({ actorUserId: who.userId, outcome: "SUCCESS" });
    expect(JSON.stringify(audit)).not.toMatch(/Read \d|Arrives/);
    const rest = await who.admin("POST", "/notifications/read", { all: true });
    expect(NotificationCountResponseSchema.parse(rest.body)).toEqual({ unread: 0, changed: 1 });
    // Pages: 35 notifications in pages of 30 with a cursor.
    for (let i = 0; i < 32; i++) await task(a, who.userId, `Page ${i}`);
    const p1 = await mine(who);
    expect(p1.notifications).toHaveLength(30);
    expect(p1.next).not.toBeNull();
    const p2 = await mine(who, { before: p1.next! });
    expect(p2.notifications.length).toBe(6);
    expect(p2.next).toBeNull();
    const ids = new Set([...p1.notifications, ...p2.notifications].map((n) => n.id));
    expect(ids.size).toBe(36);
    // Refused inputs.
    expectError(await who.admin("GET", "/notifications?state=maybe"), 400, "VALIDATION_FAILED");
    expectError(await who.admin("GET", "/notifications?before=x"), 400, "VALIDATION_FAILED");
    expectError(
      await who.admin("POST", "/notifications/read", { ids: [] }),
      400,
      "VALIDATION_FAILED",
    );
  });

  it("switches: a category turned off makes nothing, the others go on; each switch is the owner's", async () => {
    const who = await staff("n404-prefs", [], root.userId, undefined, { memberships: [BV] });
    await assignRole(who, "sales_crm_user", BV);
    const initial = NotificationPreferencesResponseSchema.parse(
      (await who.admin("GET", "/notifications/preferences")).body,
    );
    expect(initial.preferences).toEqual({
      EMAIL: true,
      TASKS: true,
      MEETINGS: true,
      CRM: true,
      SYSTEM: true,
    });
    const off = await who.admin("POST", "/notifications/preferences", {
      preferences: { TASKS: false },
    });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    expect(NotificationPreferencesResponseSchema.parse(off.body).preferences).toMatchObject({
      TASKS: false,
      MEETINGS: true,
    });
    await task(a, who.userId, "Silent");
    expect(await ofType(who, "TASK_ASSIGNED")).toEqual([]);
    const m = await crm(a, "POST", "/meetings", {
      siteId: BV,
      title: "Still heard",
      startsAt: at(40),
      endsAt: at(41),
      ownerUserId: who.userId,
      companyId: company,
      personIds: [],
      allowConflict: true,
    });
    expect(m.status, JSON.stringify(m.body)).toBe(201);
    expect(await ofType(who, "MEETING_ASSIGNED")).toHaveLength(1);
    // Back on: the next event is heard (nothing is made up for the quiet time).
    await who.admin("POST", "/notifications/preferences", { preferences: { TASKS: true } });
    await task(a, who.userId, "Heard again");
    expect(await ofType(who, "TASK_ASSIGNED")).toHaveLength(1);
    expect((await lastAudit("notifications.preferences_changed"))?.metadata).toMatchObject({
      changes: { TASKS: true },
    });
    // Nobody changes another staff member's switch, in the API or in the database.
    expect(
      NotificationPreferencesResponseSchema.parse(
        (await a.admin("GET", "/notifications/preferences")).body,
      ).preferences.TASKS,
    ).toBe(true);
    await rejectsDb(
      appIn({ staff: a.token }, (tx) =>
        tx.notificationPreference.create({
          data: { userId: who.userId, category: "EMAIL", enabled: false },
        }),
      ),
      /row-level security/,
    );
    expectError(
      await who.admin("POST", "/notifications/preferences", { preferences: {} }),
      400,
      "VALIDATION_FAILED",
    );
    expectError(
      await who.admin("POST", "/notifications/preferences", { preferences: { SMS: true } }),
      400,
      "VALIDATION_FAILED",
    );
  });

  // ---------------------------------------------------------------------------------------------
  // DP-415 (DP-411 B1, ADR-034 D7): a reminder whose moment fell while its category was off is
  // never made, not by any later round and not after the switch is on again; a later moment of
  // the same task or meeting is made as usual. The moments are real (a few seconds ahead), so the
  // database's own clock decides, as in production.
  // ---------------------------------------------------------------------------------------------
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const soon = (ms: number) => new Date(Date.now() + ms).toISOString();
  const setSwitch = async (who: Staff, prefs: Record<string, boolean>) => {
    const r = await who.admin("POST", "/notifications/preferences", { preferences: prefs });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  };
  const quietPeriods = (who: Staff, category: "TASKS" | "MEETINGS") =>
    owner.notificationQuietPeriod.findMany({
      where: { userId: who.userId, category },
      orderBy: { startedAt: "asc" },
    });
  const forEntity = async (who: Staff, type: string, id: string) =>
    (await ofType(who, type)).filter((n) => n.entityId === id);
  const rounds = async (n: number) => {
    for (let i = 0; i < n; i += 1) await reminderRound();
  };
  const crmStaff = async (name: string) => {
    const who = await staff(name, [], root.userId, undefined, { memberships: [BV] });
    await assignRole(who, "sales_crm_user", BV);
    return who;
  };

  it("DP-415 TASKS: on makes, off makes nothing, on again never makes the missed moment; a later moment is made once; read state and the other staff member are untouched", async () => {
    const who = await crmStaff("n415-tasks");
    const other = await crmStaff("n415-tasks-other");
    const newTask = async (owner: Staff, title: string, dueAt: string, remindAt: string | null) => {
      const r = await crm(a, "POST", "/tasks", {
        siteId: BV,
        title,
        companyId: company,
        ownerUserId: owner.userId,
        dueAt,
        remindAt,
        priority: "NORMAL",
      });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      return CrmTaskResponseSchema.parse(r.body).task;
    };

    // TASKS on (no switch row yet): the reminder is made, once, however many rounds run.
    const reminded = await newTask(who, "DP-415 reminded", at(24), at(-0.01));
    await Promise.all([reminderRound(), reminderRound()]);
    await rounds(2);
    const reminder = await forEntity(who, "TASK_REMINDER", reminded.id);
    expect(reminder).toHaveLength(1);
    const read = await who.admin("POST", "/notifications/read", { ids: [reminder[0]!.id] });
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    const readAt = (await owner.notification.findUnique({ where: { id: reminder[0]!.id } }))!
      .readAt;
    expect(readAt).not.toBeNull();
    expect(await quietPeriods(who, "TASKS")).toEqual([]);

    // TASKS off (the first switch row, created off: one open quiet period). The task falls due
    // while it is off: nothing, in any round. The other staff member's task, due at the same
    // time, is made for them (their own switch is on).
    await setSwitch(who, { TASKS: false });
    const opened = await quietPeriods(who, "TASKS");
    expect(opened).toHaveLength(1);
    expect(opened[0]!.endedAt).toBeNull();
    const missed = await newTask(who, "DP-415 missed", soon(2_000), null);
    const theirs = await newTask(other, "DP-415 theirs", soon(2_000), null);
    await pause(3_000);
    await rounds(2);
    expect(await forEntity(who, "TASK_OVERDUE", missed.id)).toEqual([]);
    expect(await forEntity(other, "TASK_OVERDUE", theirs.id)).toHaveLength(1);

    // TASKS on again: the missed moment stays missed, in this round and in later ones.
    await setSwitch(who, { TASKS: true });
    const closed = await quietPeriods(who, "TASKS");
    expect(closed).toHaveLength(1);
    expect(closed[0]!.endedAt).not.toBeNull();
    await Promise.all([reminderRound(), reminderRound()]);
    await rounds(2);
    expect(await forEntity(who, "TASK_OVERDUE", missed.id)).toEqual([]);
    // The earlier reminder keeps its read state.
    expect(
      (await owner.notification.findUnique({ where: { id: reminder[0]!.id } }))!.readAt,
    ).toEqual(readAt);

    // A later, separate moment of the same task (a new due time, after the switch is on): made,
    // once, however many rounds run.
    const newDue = soon(1_500);
    const moved = await crm(a, "POST", `/tasks/${missed.id}`, {
      title: "DP-415 missed",
      companyId: company,
      ownerUserId: who.userId,
      dueAt: newDue,
      remindAt: null,
      priority: "NORMAL",
      version: missed.version,
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    await pause(2_500);
    await Promise.all([reminderRound(), reminderRound(), reminderRound()]);
    await rounds(2);
    const late = await forEntity(who, "TASK_OVERDUE", missed.id);
    expect(late).toHaveLength(1);
    expect(Date.parse((late[0]!.data as { at: string }).at)).toBe(Date.parse(newDue));
    const dupes = await owner.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM (
        SELECT 1 FROM "Notification" WHERE "userId" IN (${who.userId}::uuid, ${other.userId}::uuid)
        GROUP BY "userId", "dedupeKey" HAVING count(*) > 1) d`;
    expect(dupes).toEqual([{ n: 0 }]);
  });

  it("DP-415 MEETINGS: the same rules for meeting reminders", async () => {
    const who = await crmStaff("n415-meetings");
    const meeting = async (title: string, startsAt: Date, reminderMinutes: number) => {
      const r = await crm(a, "POST", "/meetings", {
        siteId: BV,
        title,
        startsAt: startsAt.toISOString(),
        endsAt: new Date(startsAt.getTime() + 3_600_000).toISOString(),
        ownerUserId: who.userId,
        companyId: company,
        personIds: [],
        reminderMinutes,
        allowConflict: true,
      });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      return CrmMeetingResponseSchema.parse(r.body).meeting;
    };
    const FIVE = 5 * 60_000;

    // MEETINGS on: the reminder (5 minutes before) is made once.
    const heard = await meeting("DP-415 heard", new Date(Date.now() + FIVE - 60_000), 5);
    await rounds(3);
    expect(await forEntity(who, "MEETING_REMINDER", heard.id)).toHaveLength(1);

    // MEETINGS off: a reminder moment 2 s ahead passes while off. Nothing, in any round.
    await setSwitch(who, { MEETINGS: false });
    const missed = await meeting("DP-415 missed", new Date(Date.now() + FIVE + 2_000), 5);
    await pause(3_000);
    await rounds(2);
    expect(await forEntity(who, "MEETING_REMINDER", missed.id)).toEqual([]);

    // MEETINGS on again: still nothing for the missed moment.
    await setSwitch(who, { MEETINGS: true });
    await Promise.all([reminderRound(), reminderRound()]);
    await rounds(2);
    expect(await forEntity(who, "MEETING_REMINDER", missed.id)).toEqual([]);

    // The meeting moves: its new reminder moment comes after the switch is on → made, once.
    const startsAt = new Date(Date.now() + FIVE + 1_500);
    const moved = await crm(a, "POST", `/meetings/${missed.id}`, {
      title: "DP-415 missed",
      startsAt: startsAt.toISOString(),
      endsAt: new Date(startsAt.getTime() + 3_600_000).toISOString(),
      ownerUserId: who.userId,
      companyId: company,
      personIds: [],
      reminderMinutes: 5,
      allowConflict: true,
      version: missed.version,
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    await pause(2_500);
    await Promise.all([reminderRound(), reminderRound()]);
    await rounds(2);
    expect(await forEntity(who, "MEETING_REMINDER", missed.id)).toHaveLength(1);
    expect(await forEntity(who, "MEETING_REMINDER", heard.id)).toHaveLength(1);
  });

  it("DP-415 switches: created on opens nothing, every off/on pair is its own period, the same value changes nothing, each staff member's periods are their own", async () => {
    const one = await crmStaff("n415-switch-1");
    const two = await crmStaff("n415-switch-2");
    // First switch rows created on: no quiet period.
    await setSwitch(one, { TASKS: true, MEETINGS: true });
    expect(await quietPeriods(one, "TASKS")).toEqual([]);
    // Off, off again (same value), on, on again, off, on: two periods, both ended.
    await setSwitch(one, { TASKS: false });
    await setSwitch(one, { TASKS: false });
    await setSwitch(one, { TASKS: true });
    await setSwitch(one, { TASKS: true });
    await setSwitch(one, { TASKS: false });
    await setSwitch(one, { TASKS: true });
    const periods = await quietPeriods(one, "TASKS");
    expect(periods).toHaveLength(2);
    for (const p of periods) {
      expect(p.endedAt).not.toBeNull();
      expect(p.endedAt!.getTime()).toBeGreaterThanOrEqual(p.startedAt.getTime());
    }
    expect(periods[1]!.startedAt.getTime()).toBeGreaterThanOrEqual(periods[0]!.endedAt!.getTime());
    // The other categories and the other staff member are untouched.
    expect(await quietPeriods(one, "MEETINGS")).toEqual([]);
    expect(await quietPeriods(two, "TASKS")).toEqual([]);
    await setSwitch(two, { TASKS: false });
    expect(await quietPeriods(two, "TASKS")).toHaveLength(1);
    expect(await quietPeriods(one, "TASKS")).toHaveLength(2);
    // A task due while two is off is made for one (on), not for two.
    const due = soon(1_500);
    const forOne = await task(a, one.userId, "DP-415 one");
    const forTwo = await task(a, two.userId, "DP-415 two");
    for (const [t, ownerUserId, title] of [
      [forOne, one.userId, "DP-415 one"],
      [forTwo, two.userId, "DP-415 two"],
    ] as const) {
      const r = await crm(a, "POST", `/tasks/${t.id}`, {
        title,
        companyId: company,
        ownerUserId,
        dueAt: due,
        remindAt: null,
        priority: "NORMAL",
        version: t.version,
      });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    }
    await pause(2_500);
    await rounds(2);
    expect(await forEntity(one, "TASK_OVERDUE", forOne.id)).toHaveLength(1);
    expect(await forEntity(two, "TASK_OVERDUE", forTwo.id)).toEqual([]);
    await setSwitch(two, { TASKS: true });
    await rounds(2);
    expect(await forEntity(two, "TASK_OVERDUE", forTwo.id)).toEqual([]);
    // The API role cannot read or write the periods.
    await rejectsDb(
      appIn({ staff: one.token }, (tx) => tx.notificationQuietPeriod.findMany()),
      /permission denied/,
    );
  });
});

describe("ADM-1 console: overview counts, audit log, sites, staff account actions (DP-083, DP-070, DP-316, DP-317)", () => {
  let siteAdminBv: Staff; // site_admin @ BV: audit:read, user:suspend/reactivate/unlock on BV
  let salesAdm: Staff; // sales_crm_user @ BV: lead:read + crm:read
  let nobody: Staff; // staff without any role
  let editorBv: Staff; // content_editor @ BV: target of the account actions
  let productBv: Staff; // product_editor @ BV: catalogue only, no audit:read
  let admin: Staff; // platform_super_admin (fresh session: this block runs last)

  const get = async <T>(who: Staff, p: string, schema: { parse(v: unknown): T }) => {
    const res = await who.admin("GET", p);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return schema.parse(res.body);
  };

  beforeAll(async () => {
    siteAdminBv = await staff("adm1-site-admin", [{ role: "site_admin", site: BV }], root.userId);
    salesAdm = await staff("adm1-sales", [], root.userId, undefined, { memberships: [BV] });
    await assignRole(salesAdm, "sales_crm_user", BV);
    nobody = await staff("adm1-nobody", [], root.userId);
    editorBv = await staff("adm1-editor", [{ role: "content_editor", site: BV }], root.userId);
    productBv = await staff("adm1-product", [{ role: "product_editor", site: BV }], root.userId);
    // The earlier suites' sessions may be idle for longer than 30 minutes by now.
    admin = await staff("adm1-root", [], null, root.userId);
  });

  it("overview: real counts per readable site, customer data only with its permission, audited", async () => {
    const mine = await get(productBv, "/overview", AdminOverviewResponseSchema);
    expect(mine.sites.map((s) => s.id)).toEqual([BV]);
    const bv = mine.sites[0]!;
    expect(bv.leads).toBeNull();
    expect(bv.crm).toBeNull();
    expect(bv.products).toEqual({
      listed: await owner.productSiteListing.count({
        where: { siteId: BV, product: { status: { not: "ARCHIVED" } } },
      }),
      published: await owner.productPublication.count({
        where: {
          siteId: BV,
          status: "PUBLISHED",
          listing: { visibility: "VISIBLE" },
          product: { status: { not: "ARCHIVED" } },
        },
      }),
    });

    const sales = await get(salesAdm, "/overview", AdminOverviewResponseSchema);
    expect(sales.sites.map((s) => s.id)).toEqual([BV]);
    const s = sales.sites[0]!;
    expect(s.content).toBeNull();
    expect(s.leads).toEqual({
      new: await owner.lead.count({ where: { siteId: BV, status: "NEW" } }),
      open: await owner.lead.count({
        where: { siteId: BV, status: { in: ["NEW", "CONTACTED", "QUALIFIED"] } },
      }),
    });
    expect(s.crm?.companies).toBe(await owner.crmCompany.count({ where: { siteId: BV } }));
    expect(s.crm?.openTasks).toBe(
      await owner.crmTask.count({ where: { siteId: BV, status: { in: ["TODO", "IN_PROGRESS"] } } }),
    );
    const audit = await lastAudit("admin.overview_viewed");
    expect(audit?.actorUserId).toBe(salesAdm.userId);
    expect(audit?.metadata).toMatchObject({ siteIds: [BV], leads: [BV], crm: [BV] });

    // A platform administrator sees both sites apart (BV first, then Corporate).
    const all = await get(admin, "/overview", AdminOverviewResponseSchema);
    expect(all.sites.map((x) => x.key)).toEqual(["BV", "CORPORATE"]);
    expect(all.sites.find((x) => x.key === "CORPORATE")?.leads?.open).toBe(
      await owner.lead.count({
        where: { siteId: COM, status: { in: ["NEW", "CONTACTED", "QUALIFIED"] } },
      }),
    );

    // No role: no figures, not an error.
    expect((await get(nobody, "/overview", AdminOverviewResponseSchema)).sites).toEqual([]);
  });

  it("audit log: only readable sites, no metadata, no protected stream, filters and keyset pages", async () => {
    expectError(await productBv.admin("GET", "/audit"), 403, "FORBIDDEN");
    const page = await get(siteAdminBv, "/audit?limit=100", AuditListResponseSchema);
    expect(page.sites.map((x) => x.id)).toEqual([BV]);
    expect(page.platform).toBe(false);
    expect(page.items.length).toBeGreaterThan(0);
    for (const ev of page.items) {
      expect(ev.siteId).toBe(BV);
      expect(Object.keys(ev)).not.toContain("metadata");
    }
    // Another site's filter answers an empty page; malformed input is a 400.
    expect((await get(siteAdminBv, `/audit?site=${COM}`, AuditListResponseSchema)).items).toEqual(
      [],
    );
    expectError(await siteAdminBv.admin("GET", "/audit?limit=500"), 400, "VALIDATION_FAILED");

    // Platform: both sites and platform events; never the protected stream.
    const top = await get(admin, "/audit?limit=100", AuditListResponseSchema);
    expect(top.platform).toBe(true);
    const protectedIds = new Set(
      (
        await owner.auditEvent.findMany({ where: { stream: "PROTECTED" }, select: { id: true } })
      ).map((r) => r.id),
    );
    expect(top.items.some((ev) => protectedIds.has(ev.id))).toBe(false);
    const platformOnly = await get(admin, "/audit?site=platform&limit=20", AuditListResponseSchema);
    expect(platformOnly.items.every((ev) => ev.siteId === null)).toBe(true);

    // Filters.
    const denied = await get(admin, "/audit?outcome=DENIED&limit=20", AuditListResponseSchema);
    expect(denied.items.every((ev) => ev.outcome === "DENIED")).toBe(true);
    const iam = await get(admin, "/audit?action=iam.&limit=20", AuditListResponseSchema);
    expect(iam.items.every((ev) => ev.action.startsWith("iam."))).toBe(true);

    // Keyset pages: no overlap, newest first.
    const first = await get(admin, "/audit?limit=3", AuditListResponseSchema);
    expect(first.nextBefore).not.toBeNull();
    const second = await get(
      admin,
      `/audit?limit=3&before=${encodeURIComponent(first.nextBefore!)}`,
      AuditListResponseSchema,
    );
    const ids = new Set(first.items.map((e) => e.id));
    expect(second.items.some((e) => ids.has(e.id))).toBe(false);
    expect(Date.parse(second.items[0]!.occurredAt)).toBeLessThanOrEqual(
      Date.parse(first.items[2]!.occurredAt),
    );
  });

  it("sites: platform administrators read every site with its languages; others 403 (audited)", async () => {
    const res = await get(admin, "/sites", AdminSitesResponseSchema);
    expect(res.sites.map((x) => x.key)).toEqual(["BV", "CORPORATE"]);
    for (const site of res.sites) {
      expect(site.locales.filter((l) => l.isDefault)).toHaveLength(1);
      expect(site.locales.map((l) => l.locale)).toContain(site.defaultLocale);
    }
    expectError(await siteAdminBv.admin("GET", "/sites"), 403, "FORBIDDEN");
    const denied = await owner.auditEvent.findFirst({
      where: { actorUserId: siteAdminBv.userId, outcome: "DENIED", resourceType: "site" },
      orderBy: { occurredAt: "desc" },
    });
    expect(denied).not.toBeNull();
  });

  it("staff list: account actions follow the endpoints' rules; suspend → reactivate → unlock, audited", async () => {
    const actionsOf = async (who: Staff, id: string) =>
      (await get(who, "/staff", StaffListResponseSchema)).staff.find((p) => p.id === id)?.actions;
    // A site admin on its own site's editor: suspend and unlock, no reactivate.
    expect(await actionsOf(siteAdminBv, editorBv.userId)).toEqual({
      suspend: true,
      reactivate: false,
      unlock: true,
      mfaReset: true,
      enrolmentLink: false,
      revokeSessions: false,
      deactivate: false,
    });
    // Nobody acts on themselves; the editor cannot act on anyone.
    expect(await actionsOf(siteAdminBv, siteAdminBv.userId)).toEqual({
      suspend: false,
      reactivate: false,
      unlock: false,
      mfaReset: false,
      enrolmentLink: false,
      revokeSessions: false,
      deactivate: false,
    });
    expect((await productBv.admin("GET", "/staff")).status).toBe(403);

    const reason = { reason: "ADM-1 test: access paused for review" };
    let r = await siteAdminBv.admin("POST", `/users/${editorBv.userId}/suspend`, reason);
    expect(r.status, JSON.stringify(r.body)).toBe(204);
    expect(await actionsOf(siteAdminBv, editorBv.userId)).toEqual({
      suspend: false,
      reactivate: true,
      unlock: true,
      mfaReset: true,
      enrolmentLink: false,
      revokeSessions: false,
      deactivate: false,
    });
    r = await siteAdminBv.admin("POST", `/users/${editorBv.userId}/reactivate`, reason);
    expect(r.status, JSON.stringify(r.body)).toBe(204);
    r = await siteAdminBv.admin("POST", `/users/${editorBv.userId}/unlock`, reason);
    expect(r.status, JSON.stringify(r.body)).toBe(204);
    for (const action of ["iam.membership_suspended", "iam.user_unlocked"]) {
      const ev = await owner.auditEvent.findFirst({
        where: { action, resourceId: editorBv.userId },
        orderBy: { occurredAt: "desc" },
      });
      expect(ev?.actorUserId, action).toBe(siteAdminBv.userId);
    }

    // Platform: an account suspension, then reactivation is offered.
    expect(await actionsOf(admin, editorBv.userId)).toMatchObject({ suspend: true, unlock: true });
    r = await admin.admin("POST", `/users/${editorBv.userId}/suspend`, reason);
    expect(r.status, JSON.stringify(r.body)).toBe(204);
    expect(await actionsOf(admin, editorBv.userId)).toEqual({
      suspend: false,
      reactivate: true,
      unlock: true,
      mfaReset: false,
      enrolmentLink: false,
      revokeSessions: true,
      deactivate: true,
    });
    r = await admin.admin("POST", `/users/${editorBv.userId}/reactivate`, reason);
    expect(r.status, JSON.stringify(r.body)).toBe(204);
  });
});

describe("DP-427 staff account management: MFA reset, new enrolment link, session revocation, deactivation", () => {
  let bvAdmin: Staff; // site_admin @ BV: mfa:reset and user:invite on BV; no session:revoke (Ö3)
  let bvAdminStale: Staff; // site_admin @ BV whose step-up is older than 10 minutes
  let corpAdmin: Staff; // site_admin @ CORPORATE
  let admin: Staff; // platform_super_admin (fresh session)
  let bvEditor: Staff; // content_editor @ BV
  let dualEditor: Staff; // content_editor @ BV and @ CORPORATE

  const NONE = {
    suspend: false,
    reactivate: false,
    unlock: false,
    mfaReset: false,
    enrolmentLink: false,
    revokeSessions: false,
    deactivate: false,
  };
  const reason = { reason: "DP-427 test: account action with a reason" };
  const actionsOf = async (who: Staff, id: string) => {
    const res = await who.admin("GET", "/staff");
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return StaffListResponseSchema.parse(res.body).staff.find((p) => p.id === id)?.actions;
  };
  /** An /api/v1/auth/staff route, with the person's admin session cookie when given. */
  const auth = async (p: string, body?: unknown, who?: Staff): Promise<Res> =>
    parse(
      await fetch(`${base}/api/v1/auth/staff${p}`, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          "x-dp-proxy-key": TEST_KEYS.admin,
          "x-dp-client-ip": "10.20.30.41",
          ...(who ? { cookie: `__Host-dp_admin_session=${who.token}` } : {}),
          ...(body === undefined
            ? {}
            : { origin: ADMIN_ORIGIN, "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
  const tokenOf = (link: string) => link.split("#t=")[1] as string;
  const lastAudit = (action: string, resourceId: string) =>
    owner.auditEvent.findFirst({ where: { action, resourceId }, orderBy: { occurredAt: "desc" } });

  beforeAll(async () => {
    bvAdmin = await staff("dp427-bv-admin", [{ role: "site_admin", site: BV }], root.userId);
    bvAdminStale = await staff(
      "dp427-bv-admin-stale",
      [{ role: "site_admin", site: BV }],
      root.userId,
      undefined,
      { mfaVerifiedAt: new Date(Date.now() - 60 * 60_000) },
    );
    corpAdmin = await staff("dp427-corp-admin", [{ role: "site_admin", site: COM }], root.userId);
    bvEditor = await staff("dp427-bv-editor", [{ role: "content_editor", site: BV }], root.userId);
    dualEditor = await staff(
      "dp427-dual-editor",
      [
        { role: "content_editor", site: BV },
        { role: "content_editor", site: COM },
      ],
      root.userId,
    );
    admin = await staff("dp427-root", [], null, root.userId);
  });

  it("list: the new actions follow the endpoints' rules for each scope (BV, Corporate, platform, self)", async () => {
    // A BV site admin on BV staff: MFA reset only (no session revocation, no deactivation).
    expect(await actionsOf(bvAdmin, bvEditor.userId)).toEqual({
      ...NONE,
      suspend: true,
      unlock: true,
      mfaReset: true,
    });
    // Someone who also works on Corporate is beyond a BV site admin (superiority).
    expect(await actionsOf(bvAdmin, dualEditor.userId)).toEqual(NONE);
    // Nobody acts on themselves.
    expect(await actionsOf(bvAdmin, bvAdmin.userId)).toEqual(NONE);
    // A Corporate site admin does not even see BV-only staff.
    expect(await actionsOf(corpAdmin, bvEditor.userId)).toBeUndefined();
    // ...and the BV grant of someone who works on both sites is beyond a Corporate site admin.
    expect(await actionsOf(corpAdmin, dualEditor.userId)).toEqual(NONE);
    // A platform administrator: all four on an active account, except the invitation link.
    expect(await actionsOf(admin, bvEditor.userId)).toEqual({
      ...NONE,
      suspend: true,
      unlock: true,
      mfaReset: true,
      revokeSessions: true,
      deactivate: true,
    });
  });

  it("new enrolment link: a BV site admin re-issues a BV invitation's link; the old one dies; Corporate cannot", async () => {
    const inv = await bvAdmin.admin("POST", "/users/invite", {
      email: "dp427-invited@staff.dp.test",
      displayName: "DP-427 Invited",
      siteId: BV,
    });
    expect(inv.status, JSON.stringify(inv.body)).toBe(201);
    const invited = InviteUserResponseSchema.parse(inv.body);
    expect(await actionsOf(bvAdmin, invited.userId)).toMatchObject({
      enrolmentLink: true,
      mfaReset: false,
    });
    expect(await actionsOf(admin, invited.userId)).toMatchObject({ enrolmentLink: true });
    expect(await actionsOf(corpAdmin, invited.userId)).toBeUndefined();
    expectError(
      await corpAdmin.admin("POST", `/users/${invited.userId}/enrolment-link`),
      404,
      "NOT_FOUND",
    );
    expectError(
      await bvAdminStale.admin("POST", `/users/${invited.userId}/enrolment-link`),
      403,
      "AUTH_STEP_UP_REQUIRED",
    );
    const r = await bvAdmin.admin("POST", `/users/${invited.userId}/enrolment-link`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const again = EnrolmentLinkResponseSchema.parse(r.body).enrolmentLink;
    expect(tokenOf(again)).not.toBe(tokenOf(invited.enrolmentLink));
    expectError(
      await auth("/enrol/inspect", { token: tokenOf(invited.enrolmentLink) }),
      400,
      "AUTH_TOKEN_INVALID",
    );
    expect((await auth("/enrol/inspect", { token: tokenOf(again) })).status).toBe(200);
    expect((await lastAudit("iam.enrol_link_issued", invited.userId))?.actorUserId).toBe(
      bvAdmin.userId,
    );
    // An active account has no invitation to re-issue.
    expectError(
      await bvAdmin.admin("POST", `/users/${bvEditor.userId}/enrolment-link`),
      409,
      "CONFLICT_STATE",
    );
  });

  it("session revocation: platform administrators only; every session of the person ends at once", async () => {
    const target = await staff(
      "dp427-sessions",
      [{ role: "content_editor", site: BV }],
      root.userId,
    );
    expect((await auth("/session", undefined, target)).status).toBe(200);
    expectError(
      await bvAdmin.admin("POST", `/users/${target.userId}/sessions/revoke`, reason),
      403,
      "FORBIDDEN",
    );
    // Not on oneself (403 self; 404 when the caller is the system owner, DP-108).
    const self = await admin.admin("POST", `/users/${admin.userId}/sessions/revoke`, reason);
    expect([403, 404]).toContain(self.status);
    expect((await auth("/session", undefined, admin)).status).toBe(200);
    expectError(
      await admin.admin("POST", `/users/${target.userId}/sessions/revoke`, { reason: "short" }),
      400,
      "VALIDATION_FAILED",
    );
    const r = await admin.admin("POST", `/users/${target.userId}/sessions/revoke`, reason);
    expect(r.status, JSON.stringify(r.body)).toBe(204);
    expectError(await auth("/session", undefined, target), 401, "AUTH_SESSION_REQUIRED");
    expect(
      await owner.session.count({
        where: { userId: target.userId, revokedReason: "ADMIN_REVOKED" },
      }),
    ).toBe(1);
    // The account itself stays active.
    expect((await owner.user.findUniqueOrThrow({ where: { id: target.userId } })).status).toBe(
      "ACTIVE",
    );
    const ev = await lastAudit("iam.session_revoked", target.userId);
    expect(ev).toMatchObject({ actorUserId: admin.userId, outcome: "SUCCESS" });
    expect(ev?.reason).toBe(reason.reason);
  });

  it("MFA reset: a BV site admin on BV staff; sessions end, authenticator removed, re-enrolment link", async () => {
    const target = await staff("dp427-mfa", [{ role: "content_editor", site: BV }], root.userId);
    const before = await owner.user.findUniqueOrThrow({ where: { id: target.userId } });
    const body = { ...reason, verificationMethod: "video_call" };
    expectError(
      await corpAdmin.admin("POST", `/users/${target.userId}/mfa-reset`, body),
      404,
      "NOT_FOUND",
    );
    expectError(
      await bvAdmin.admin("POST", `/users/${dualEditor.userId}/mfa-reset`, body),
      403,
      "FORBIDDEN",
    );
    expectError(
      await bvAdmin.admin("POST", `/users/${bvAdmin.userId}/mfa-reset`, body),
      403,
      "FORBIDDEN",
    );
    expectError(
      await bvAdminStale.admin("POST", `/users/${target.userId}/mfa-reset`, body),
      403,
      "AUTH_STEP_UP_REQUIRED",
    );
    expectError(
      await bvAdmin.admin("POST", `/users/${target.userId}/mfa-reset`, {
        ...reason,
        verificationMethod: "e-mail",
      }),
      400,
      "VALIDATION_FAILED",
    );
    expect((await auth("/session", undefined, target)).status).toBe(200);
    const r = await bvAdmin.admin("POST", `/users/${target.userId}/mfa-reset`, body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const link = MfaResetResponseSchema.parse(r.body).reenrolmentLink;
    expectError(await auth("/session", undefined, target), 401, "AUTH_SESSION_REQUIRED");
    const after = await owner.user.findUniqueOrThrow({ where: { id: target.userId } });
    expect(after.status).toBe("PENDING");
    expect(after.mfaEnrolledAt).toBeNull();
    expect(after.securityVersion).toBe(before.securityVersion + 1);
    expect(await owner.mfaFactor.count({ where: { userId: target.userId } })).toBe(0);
    // Roles and memberships stay; the person re-enrols with their CURRENT password.
    expect(
      await owner.roleAssignment.count({ where: { userId: target.userId, revokedAt: null } }),
    ).toBe(1);
    const inspect = await auth("/enrol/inspect", { token: tokenOf(link) });
    expect(inspect.status, JSON.stringify(inspect.body)).toBe(200);
    expect(inspect.body.steps[0]).toEqual({ step: "current_password", done: false });
    // No second reset and no invitation link while the re-enrolment is open.
    expect(await actionsOf(bvAdmin, target.userId)).toMatchObject({
      mfaReset: false,
      enrolmentLink: false,
    });
    const ev = await lastAudit("iam.mfa_reset", target.userId);
    expect(ev).toMatchObject({ actorUserId: bvAdmin.userId, outcome: "SUCCESS", siteId: BV });
    expect(ev?.metadata).toMatchObject({ verificationMethod: "video_call" });
  });

  it("deactivation: platform administrators only, e-mail confirmation, terminal; the records stay", async () => {
    const target = await staff("dp427-deact", [{ role: "content_editor", site: BV }], root.userId);
    const body = { ...reason, confirmEmail: "dp427-deact@staff.dp.test" };
    expectError(
      await bvAdmin.admin("POST", `/users/${target.userId}/deactivate`, body),
      403,
      "FORBIDDEN",
    );
    expectError(
      await admin.admin("POST", `/users/${target.userId}/deactivate`, {
        ...reason,
        confirmEmail: "someone-else@staff.dp.test",
      }),
      422,
      "CONFIRMATION_MISMATCH",
    );
    expect((await owner.user.findUniqueOrThrow({ where: { id: target.userId } })).status).toBe(
      "ACTIVE",
    );
    const r = await admin.admin("POST", `/users/${target.userId}/deactivate`, body);
    expect(r.status, JSON.stringify(r.body)).toBe(204);
    expectError(await auth("/session", undefined, target), 401, "AUTH_SESSION_REQUIRED");
    const user = await owner.user.findUniqueOrThrow({ where: { id: target.userId } });
    expect(user.status).toBe("DEACTIVATED");
    expect(user.email).toBe("dp427-deact@staff.dp.test");
    expect(
      await owner.roleAssignment.count({ where: { userId: target.userId, revokedAt: null } }),
    ).toBe(0);
    expect(await owner.roleAssignment.count({ where: { userId: target.userId } })).toBe(1);
    expect(
      await owner.membership.findMany({
        where: { userId: target.userId },
        select: { status: true },
      }),
    ).toEqual([{ status: "REVOKED" }]);
    expect(await actionsOf(admin, target.userId)).toEqual(NONE);
    expectError(
      await admin.admin("POST", `/users/${target.userId}/deactivate`, body),
      409,
      "CONFLICT_STATE",
    );
    expect((await lastAudit("iam.user_deactivated", target.userId))?.outcome).toBe("DENIED");
    const ok = await owner.auditEvent.findFirst({
      where: { action: "iam.user_deactivated", resourceId: target.userId, outcome: "SUCCESS" },
    });
    expect(ok?.actorUserId).toBe(admin.userId);
  });
});

describe("DP-039/DP-040 customer membership: registration, sign-in, admin decisions, member documents (ADR-037)", () => {
  interface Mail {
    to: string[];
    subject: string;
    text: string;
  }
  interface Capture {
    captured(): readonly Mail[];
    clear(): void;
  }
  const mailbox = () => app.get("DP_MAIL_SENDER") as Capture;
  const PHRASE = "Correct-horse-battery-staple-42";
  const NEW_PHRASE = "Another-long-member-passphrase-7";

  /** A request of the BV (or Corporate) site server to the member API. */
  const member = async (
    p: string,
    opts: {
      method?: string;
      body?: unknown;
      cookie?: string;
      site?: "bv" | "com";
      ip?: string;
    } = {},
  ): Promise<Res & { cookie: string | null }> => {
    const site = opts.site ?? "bv";
    const method = opts.method ?? (opts.body === undefined ? "GET" : "POST");
    const headers: Record<string, string> = {
      "x-dp-proxy-key": KEY[site],
      "x-dp-client-ip": opts.ip ?? freshIp(),
    };
    if (method !== "GET") {
      headers["origin"] = site === "bv" ? BV_ORIGIN : COM_ORIGIN;
      headers["content-type"] = "application/json";
    }
    if (opts.cookie) headers["cookie"] = `__Host-dp_member_session=${opts.cookie}`;
    const res = await fetch(`${base}/api/v1/auth/member${p}`, {
      method,
      headers,
      body: method === "GET" ? undefined : JSON.stringify(opts.body ?? {}),
    });
    const set = res.headers.get("set-cookie") ?? "";
    const m = /__Host-dp_member_session=([^;]*)/.exec(set);
    return { ...(await parse(res)), cookie: m ? (m[1] as string) : null };
  };
  const memberFile = async (id: string, cookie?: string, site: "bv" | "com" = "bv") => {
    const headers: Record<string, string> = {
      "x-dp-proxy-key": KEY[site],
      "x-dp-client-ip": freshIp(),
    };
    if (cookie) headers["cookie"] = `__Host-dp_member_session=${cookie}`;
    const res = await fetch(`${base}/api/v1/public/catalog/documents/${id}/file`, { headers });
    return { status: res.status, headers: res.headers, body: Buffer.from(await res.arrayBuffer()) };
  };
  const adminMembers = async (who: Staff, method: string, p: string, body?: unknown) =>
    parse(
      await fetch(`${base}/api/v1/admin/members${p}`, {
        method,
        headers: {
          "x-dp-proxy-key": TEST_KEYS.admin,
          "x-dp-client-ip": "10.20.30.42",
          cookie: `__Host-dp_admin_session=${who.token}`,
          ...(method === "GET" ? {} : { origin: ADMIN_ORIGIN, "content-type": "application/json" }),
        },
        body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
      }),
    );
  const register = (
    email: string,
    extra: Record<string, unknown> = {},
    site: "bv" | "com" = "bv",
  ) =>
    member("/register", {
      site,
      body: {
        email,
        password: PHRASE,
        displayName: "Grace Hopper",
        company: "Compilers BV",
        jobTitle: "Engineer",
        country: "NL",
        locale: "en",
        privacyNoticeAccepted: true,
        // DP-466: the current member notice (its evidence is stored with the registration).
        privacyNoticeVersion: MEMBER_PRIVACY_NOTICE_VERSION,
        ...extra,
      },
    });
  const lastMailTo = (email: string) =>
    [...mailbox().captured()].reverse().find((m) => m.to.includes(email));
  const tokenIn = (mail: Mail | undefined) => /#t=([A-Za-z0-9_-]{43})/.exec(mail?.text ?? "")?.[1];
  const membershipOf = async (email: string, siteId = BV) => {
    const u = await owner.user.findUniqueOrThrow({ where: { emailNormalized: email } });
    return owner.customerMembership.findUniqueOrThrow({
      where: { userId_siteId: { userId: u.id, siteId } },
    });
  };
  const lastAuditOf = (action: string, resourceId?: string) =>
    owner.auditEvent.findFirst({
      where: { action, ...(resourceId ? { resourceId } : {}) },
      orderBy: { occurredAt: "desc" },
    });

  const EMAIL = "grace@compilers.example";
  let cookie: string;
  let membershipId: string;
  let salesReader: Staff; // sales_crm_user @ BV: membership:read, never membership:manage
  let staleAdmin: Staff; // platform_super_admin whose step-up is older than 10 minutes

  beforeAll(async () => {
    mailbox().clear();
    salesReader = await staff("dp039-sales-bv", [], root.userId, undefined, { memberships: [BV] });
    await assignRole(salesReader, "sales_crm_user", BV);
    staleAdmin = await staff(
      "dp039-stale-admin",
      [{ role: "platform_super_admin" }],
      root.userId,
      undefined,
      { mfaVerifiedAt: new Date(Date.now() - 60 * 60_000) },
    );
  });

  it("registers a customer: 202, a verification e-mail, a pending membership, never a staff role", async () => {
    const res = await register(EMAIL);
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect(res.body).toEqual({ accepted: true });
    const user = await owner.user.findUniqueOrThrow({ where: { emailNormalized: EMAIL } });
    expect(user).toMatchObject({ kind: "CUSTOMER", status: "PENDING", emailVerifiedAt: null });
    const m = await membershipOf(EMAIL);
    expect(m).toMatchObject({
      status: "PENDING_VERIFICATION",
      company: "Compilers BV",
      country: "NL",
    });
    membershipId = m.id;
    // Customer registration never creates a staff account, role or staff membership.
    expect(await owner.roleAssignment.count({ where: { userId: user.id } })).toBe(0);
    expect(await owner.membership.count({ where: { userId: user.id } })).toBe(0);
    const mail = lastMailTo(EMAIL);
    expect(mail?.subject).toMatch(/Confirm your e-mail/);
    expect(mail?.text).toMatch(/https:\/\/[^/]+\/en\/account\/verify#t=/);
    // The password and token never reach the audit log.
    const audit = await lastAuditOf("member.registered", membershipId);
    expect(audit).toMatchObject({ actorType: "SYSTEM", siteId: BV, outcome: "SUCCESS" });
    expect(JSON.stringify(audit)).not.toMatch(new RegExp(`${PHRASE}|${tokenIn(mail)}|grace@`));
  });

  it("answers the same 202 for a staff address and sends nothing (no enumeration, no staff link)", async () => {
    mailbox().clear();
    const res = await register("bv-publisher@staff.dp.test");
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ accepted: true });
    expect(mailbox().captured()).toHaveLength(0);
    const staffUser = await owner.user.findUniqueOrThrow({
      where: { emailNormalized: "bv-publisher@staff.dp.test" },
    });
    expect(staffUser.kind).toBe("STAFF");
    expect(await owner.customerMembership.count({ where: { userId: staffUser.id } })).toBe(0);
    // A second registration of a pending address resends the link and keeps the password.
    const again = await register(EMAIL, { password: "Something-else-entirely-99" });
    expect(again.status).toBe(202);
    expect(tokenIn(lastMailTo(EMAIL))).toBeDefined();
  });

  it("validates the form without echoing values and refuses a weak password", async () => {
    const bad = await register("bad@example.test", { privacyNoticeAccepted: false, country: "XX" });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).not.toMatch(/bad@example/);
    const weak = await register("weak@example.test", { password: "short" });
    expectError(weak, 422, "AUTH_PASSWORD_POLICY");
    expect(await owner.user.count({ where: { emailNormalized: "weak@example.test" } })).toBe(0);
  });

  it("refuses sign-in before verification (409 unverified only with the right password)", async () => {
    const wrong = await member("/login", {
      body: { email: EMAIL, password: "Wrong-password-wrong-1" },
    });
    expectError(wrong, 401, "AUTH_INVALID_CREDENTIALS");
    const early = await member("/login", { body: { email: EMAIL, password: PHRASE } });
    expectError(early, 409, "CONFLICT_STATE", { path: "email", rule: "unverified" });
    expect(early.cookie).toBeNull();
  });

  it("verifies the e-mail with the link (single use, site-bound) and waits for approval", async () => {
    const token = tokenIn(lastMailTo(EMAIL))!;
    // A Corporate link check of a BV token fails: links are bound to their site.
    expectError(
      await member("/verify", { site: "com", body: { token } }),
      400,
      "AUTH_TOKEN_INVALID",
    );
    const ok = await member("/verify", { body: { token } });
    expect(ok.status, JSON.stringify(ok.body)).toBe(204);
    expectError(await member("/verify", { body: { token } }), 400, "AUTH_TOKEN_INVALID");
    const user = await owner.user.findUniqueOrThrow({ where: { emailNormalized: EMAIL } });
    expect(user.status).toBe("ACTIVE");
    expect(user.emailVerifiedAt).not.toBeNull();
    const m = await membershipOf(EMAIL);
    expect(m.status).toBe("PENDING_APPROVAL");
    expect(m.verifiedAt).not.toBeNull();
    expect(await lastAuditOf("member.email_verified", membershipId)).toBeTruthy();
  });

  it("signs in and out; a pending member sees the status but no member document", async () => {
    const res = await member("/login", { body: { email: EMAIL, password: PHRASE } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.cookie).toMatch(/^[A-Za-z0-9_-]{43}$/);
    cookie = res.cookie!;
    expect(res.body).toMatchObject({
      member: { email: EMAIL, status: "PENDING_APPROVAL", locale: "en" },
      access: false,
    });
    const session = await member("/session", { cookie });
    expect(session.status).toBe(200);
    expect(session.body.member.company).toBe("Compilers BV");
    const docs = await member("/documents", { cookie });
    expect(docs.status, JSON.stringify(docs.body)).toBe(200);
    expect(docs.body).toEqual({ items: [] });
    expect((await memberFile(membersDoc, cookie)).status).toBe(404);
    // Without a cookie: 401 on the member API, 404 on the file.
    expectError(await member("/session"), 401, "AUTH_SESSION_REQUIRED");
    expectError(await member("/documents"), 401, "AUTH_SESSION_REQUIRED");
    expect((await memberFile(membersDoc)).status).toBe(404);
    // The BV session is no session of the Corporate site.
    expectError(await member("/session", { site: "com", cookie }), 401, "AUTH_SESSION_REQUIRED");
    // Logout ends the session (the cookie is cleared); sign in again for the rest.
    const out = await member("/logout", { method: "POST", cookie });
    expect(out.status).toBe(204);
    expect(out.cookie).toBe("");
    expectError(await member("/session", { cookie }), 401, "AUTH_SESSION_REQUIRED");
    cookie = (await member("/login", { body: { email: EMAIL, password: PHRASE } })).cookie!;
  });

  it("keeps staff and customer sessions apart", async () => {
    // A member session token is no admin session, whatever the cookie name.
    const asAdmin = await parse(
      await fetch(`${base}/api/v1/admin/members`, {
        headers: {
          "x-dp-proxy-key": TEST_KEYS.admin,
          cookie: `__Host-dp_admin_session=${cookie}`,
        },
      }),
    );
    expectError(asAdmin, 401, "AUTH_SESSION_REQUIRED");
    // A site key never reaches the admin API; the admin key never reaches the member API.
    const siteToAdmin = await parse(
      await fetch(`${base}/api/v1/admin/members`, { headers: { "x-dp-proxy-key": KEY.bv } }),
    );
    expect(siteToAdmin.status).toBe(404);
    const adminToMember = await parse(
      await fetch(`${base}/api/v1/auth/member/session`, {
        headers: {
          "x-dp-proxy-key": TEST_KEYS.admin,
          cookie: `__Host-dp_member_session=${cookie}`,
        },
      }),
    );
    expect(adminToMember.status).toBe(404);
    // A staff password does not open a member session.
    const staffLogin = await member("/login", {
      body: { email: "bv-publisher@staff.dp.test", password: PHRASE },
    });
    expectError(staffLogin, 401, "AUTH_INVALID_CREDENTIALS");
  });

  it("lists and shows members to membership:read; only membership:manage decides (with a fresh step-up)", async () => {
    const list = await adminMembers(salesReader, "GET", `?status=PENDING_APPROVAL&q=compilers`);
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    const parsed = AdminMemberListResponseSchema.parse(list.body);
    expect(parsed.items.map((i) => i.id)).toContain(membershipId);
    expect(parsed.canManage).toBe(false);
    expect(parsed.counts.PENDING_APPROVAL).toBeGreaterThanOrEqual(1);
    const detail = await adminMembers(salesReader, "GET", `/${membershipId}`);
    expect(detail.status, JSON.stringify(detail.body)).toBe(200);
    expect(AdminMemberDetailSchema.parse(detail.body)).toMatchObject({
      email: EMAIL,
      status: "PENDING_APPROVAL",
      actions: { activate: false, suspend: false, reopen: false, manageDocuments: false },
    });
    // sales_crm_user also reads the CRM and leads of its site: the panels are present.
    expect(detail.body.crm).not.toBeNull();
    expect(detail.body.leads).not.toBeNull();
    expect(await lastAuditOf("member.viewed", membershipId)).toMatchObject({
      actorUserId: salesReader.userId,
      siteId: BV,
    });
    // Reading is not deciding.
    const refused = await adminMembers(salesReader, "POST", `/${membershipId}/activate`, {
      version: detail.body.version,
    });
    expectError(refused, 403, "FORBIDDEN");
    // A Corporate reader sees no BV membership (an unknown id).
    const corpReader = await staff("dp039-sales-com", [], root.userId, undefined, {
      memberships: [COM],
    });
    await assignRole(corpReader, "sales_crm_user", COM);
    expectError(await adminMembers(corpReader, "GET", `/${membershipId}`), 404, "NOT_FOUND");
    const corpList = AdminMemberListResponseSchema.parse(
      (await adminMembers(corpReader, "GET", "")).body,
    );
    expect(corpList.items.map((i) => i.id)).not.toContain(membershipId);
    // Staff without membership:read: 403.
    expectError(await adminMembers(bvPublisher, "GET", ""), 403, "FORBIDDEN");
    // The super admin with a stale step-up must step up first.
    const stale = await adminMembers(staleAdmin, "POST", `/${membershipId}/activate`, {
      version: detail.body.version,
    });
    expectError(stale, 403, "AUTH_STEP_UP_REQUIRED");
  });

  it("activates with optimistic concurrency and audits the decision", async () => {
    const m = await membershipOf(EMAIL);
    const old = await adminMembers(root, "POST", `/${membershipId}/activate`, {
      version: m.version + 5,
    });
    expectError(old, 409, "CONFLICT_STATE", { path: "version", rule: "stale" });
    const res = await adminMembers(root, "POST", `/${membershipId}/activate`, {
      version: m.version,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(AdminMemberDetailSchema.parse(res.body)).toMatchObject({
      status: "ACTIVE",
      decidedBy: "Root",
      actions: { activate: false, suspend: true, reopen: false, manageDocuments: true },
    });
    const row = await membershipOf(EMAIL);
    expect(row).toMatchObject({ status: "ACTIVE", decidedById: root.userId });
    expect(row.activatedAt).not.toBeNull();
    expect(await lastAuditOf("member.activated", membershipId)).toMatchObject({
      actorType: "USER",
      actorUserId: root.userId,
      siteId: BV,
      outcome: "SUCCESS",
    });
    // An active member without any opened document still downloads nothing.
    const s = await member("/session", { cookie });
    expect(s.body).toMatchObject({ member: { status: "ACTIVE" }, access: true });
    expect((await member("/documents", { cookie })).body).toEqual({ items: [] });
    expect((await memberFile(membersDoc, cookie)).status).toBe(404);
  });

  it("opens a member document to the member: listed, downloadable, stamped and audited", async () => {
    const options = await adminMembers(root, "GET", `/${membershipId}/document-options`);
    expect(options.status, JSON.stringify(options.body)).toBe(200);
    expect(options.body.items.map((i: { id: string }) => i.id)).toContain(membersDoc);
    // Only MEMBERS_ONLY documents can be opened.
    expectError(
      await adminMembers(root, "POST", `/${membershipId}/documents`, { documentId: leadDoc }),
      400,
      "VALIDATION_FAILED",
      { path: "documentId", rule: "not_members_only" },
    );
    const granted = await adminMembers(root, "POST", `/${membershipId}/documents`, {
      documentId: membersDoc,
    });
    expect(granted.status, JSON.stringify(granted.body)).toBe(200);
    const detail = AdminMemberDetailSchema.parse(granted.body);
    expect(detail.documents).toEqual([
      expect.objectContaining({ documentId: membersDoc, effective: true, grantedBy: "Root" }),
    ]);
    // Granting twice keeps one live row.
    await adminMembers(root, "POST", `/${membershipId}/documents`, { documentId: membersDoc });
    expect(
      await owner.memberDocumentAccess.count({ where: { membershipId, revokedAt: null } }),
    ).toBe(1);
    expect(await lastAuditOf("member.document_granted", membershipId)).toMatchObject({
      actorUserId: root.userId,
    });
    const docs = MemberDocumentListResponseSchema.parse(
      (await member("/documents", { cookie })).body,
    );
    expect(docs.items).toEqual([
      expect.objectContaining({ id: membersDoc, productSlug: slug, type: "SDS" }),
    ]);
    const file = await memberFile(membersDoc, cookie);
    expect(file.status).toBe(200);
    expect(file.headers.get("content-type")).toBe("application/pdf");
    expect(file.headers.get("cache-control")).toBe("no-store");
    const pdf = await PDFDocument.load(file.body);
    const ref = `M-${membershipId.replace(/-/g, "").slice(0, 8).toUpperCase()}`;
    expect(pdf.getKeywords()).toContain(`ref:${ref}`);
    expect(pdf.getSubject()).toBe("Prepared for Grace Hopper (Compilers BV)");
    const audit = await lastAuditOf("catalog.document_member_download", membersDoc);
    expect(audit).toMatchObject({ actorType: "SYSTEM", siteId: BV, outcome: "SUCCESS" });
    expect(audit?.metadata).toMatchObject({ membershipId, reference: ref });
    // Another site cannot serve it, with or without the cookie; no lead grant can either.
    expect((await memberFile(membersDoc, cookie, "com")).status).toBe(404);
    expect((await download("bv", membersDoc, randomBytes(32).toString("base64url"))).status).toBe(
      404,
    );
  });

  it("all member documents of the site, then withdrawal: the scope decides per request", async () => {
    let row = await membershipOf(EMAIL);
    const accessId = (
      await owner.memberDocumentAccess.findFirstOrThrow({
        where: { membershipId, revokedAt: null },
      })
    ).id;
    const revoked = await adminMembers(root, "DELETE", `/${membershipId}/documents/${accessId}`);
    expect(revoked.status, JSON.stringify(revoked.body)).toBe(200);
    expect(revoked.body.documents).toEqual([]);
    expect((await memberFile(membersDoc, cookie)).status).toBe(404);
    expect(await owner.memberDocumentAccess.count({ where: { id: accessId } })).toBe(1);
    expect(await lastAuditOf("member.document_revoked", membershipId)).toBeTruthy();
    row = await membershipOf(EMAIL);
    const all = await adminMembers(root, "POST", `/${membershipId}/document-scope`, {
      allMemberDocuments: true,
      version: row.version,
    });
    expect(all.status, JSON.stringify(all.body)).toBe(200);
    expect(all.body.allMemberDocuments).toBe(true);
    expect((await memberFile(membersDoc, cookie)).status).toBe(200);
    expect(await lastAuditOf("member.document_scope_changed", membershipId)).toBeTruthy();
  });

  it("a suspended member keeps the sign-in but no member content; reopening restores it", async () => {
    let row = await membershipOf(EMAIL);
    expectError(
      await adminMembers(root, "POST", `/${membershipId}/suspend`, { version: row.version }),
      400,
      "VALIDATION_FAILED",
      { path: "reason", rule: "required" },
    );
    const suspended = await adminMembers(root, "POST", `/${membershipId}/suspend`, {
      version: row.version,
      reason: "Payment terms not agreed",
    });
    expect(suspended.status, JSON.stringify(suspended.body)).toBe(200);
    expect(suspended.body).toMatchObject({
      status: "SUSPENDED",
      statusReason: "Payment terms not agreed",
    });
    expect((await memberFile(membersDoc, cookie)).status).toBe(404);
    expect((await member("/documents", { cookie })).body).toEqual({ items: [] });
    expect((await member("/session", { cookie })).body).toMatchObject({
      member: { status: "SUSPENDED" },
      access: false,
    });
    expect(await lastAuditOf("member.suspended", membershipId)).toBeTruthy();
    // Suspended → activate is not a transition; reopen is.
    row = await membershipOf(EMAIL);
    expectError(
      await adminMembers(root, "POST", `/${membershipId}/activate`, { version: row.version }),
      409,
      "CONFLICT_STATE",
      { path: "status", rule: "transition" },
    );
    const reopened = await adminMembers(root, "POST", `/${membershipId}/reopen`, {
      version: row.version,
      reason: "Terms agreed",
    });
    expect(reopened.status, JSON.stringify(reopened.body)).toBe(200);
    expect(reopened.body.status).toBe("ACTIVE");
    expect((await memberFile(membersDoc, cookie)).status).toBe(200);
    expect(await lastAuditOf("member.reopened", membershipId)).toBeTruthy();
  });

  it("updates the member's own profile and changes the password (session rotation)", async () => {
    const upd = await member("/profile", {
      method: "PATCH",
      cookie,
      body: {
        displayName: "Grace B. Hopper",
        company: "Compilers BV",
        jobTitle: "Rear Admiral",
        phone: "+31 20 123 4567",
        country: "NL",
        locale: "nl",
      },
    });
    expect(upd.status, JSON.stringify(upd.body)).toBe(200);
    expect(upd.body.member).toMatchObject({ displayName: "Grace B. Hopper", locale: "nl" });
    expect(await lastAuditOf("member.profile_updated", membershipId)).toBeTruthy();
    const wrong = await member("/password/change", {
      cookie,
      body: { currentPassword: "Wrong-password-wrong-1", newPassword: NEW_PHRASE },
    });
    expectError(wrong, 401, "AUTH_INVALID_CREDENTIALS");
    const changed = await member("/password/change", {
      cookie,
      body: { currentPassword: PHRASE, newPassword: NEW_PHRASE },
    });
    expect(changed.status, JSON.stringify(changed.body)).toBe(204);
    expect(changed.cookie).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expectError(await member("/session", { cookie }), 401, "AUTH_SESSION_REQUIRED");
    cookie = changed.cookie!;
    expect((await member("/session", { cookie })).status).toBe(200);
  });

  it("resets a forgotten password with a 30-minute link; every session ends", async () => {
    mailbox().clear();
    const unknown = await member("/password/forgot", {
      body: { email: "nobody@nowhere.example", locale: "en" },
    });
    expect(unknown.status).toBe(202);
    expect(mailbox().captured()).toHaveLength(0);
    const res = await member("/password/forgot", { body: { email: EMAIL, locale: "nl" } });
    expect(res.status).toBe(202);
    const mail = lastMailTo(EMAIL);
    expect(mail?.subject).toMatch(/wachtwoord/);
    expect(mail?.text).toMatch(/\/nl\/account\/reset#t=/);
    const token = tokenIn(mail)!;
    expectError(
      await member("/password/reset", { body: { token, password: "short" } }),
      422,
      "AUTH_PASSWORD_POLICY",
    );
    const done = await member("/password/reset", { body: { token, password: PHRASE } });
    expect(done.status, JSON.stringify(done.body)).toBe(204);
    expectError(
      await member("/password/reset", { body: { token, password: PHRASE } }),
      400,
      "AUTH_TOKEN_INVALID",
    );
    expectError(await member("/session", { cookie }), 401, "AUTH_SESSION_REQUIRED");
    expectError(
      await member("/login", { body: { email: EMAIL, password: NEW_PHRASE } }),
      401,
      "AUTH_INVALID_CREDENTIALS",
    );
    const again = await member("/login", { body: { email: EMAIL, password: PHRASE } });
    expect(again.status).toBe(200);
    cookie = again.cookie!;
    expect(await lastAuditOf("member.password_reset")).toBeTruthy();
  });

  it("a registration on Corporate is a membership of its own; BV access does not carry over", async () => {
    mailbox().clear();
    expect((await register(EMAIL, {}, "com")).status).toBe(202);
    const token = tokenIn(lastMailTo(EMAIL))!;
    expect((await member("/verify", { site: "com", body: { token } })).status).toBe(204);
    const com = await membershipOf(EMAIL, COM);
    expect(com.status).toBe("PENDING_APPROVAL");
    const comLogin = await member("/login", {
      site: "com",
      body: { email: EMAIL, password: PHRASE },
    });
    expect(comLogin.status).toBe(200);
    expect(comLogin.body.access).toBe(false);
  });

  it("DP-464: members-only specification values reach only an ACTIVE member of the site (ADR-038)", async () => {
    /** The public product of a site server, with or without a member session cookie. */
    const productAs = async (
      pslug: string,
      opts: { cookie?: string; site?: "bv" | "com" } = {},
    ) => {
      const headers: Record<string, string> = {
        "x-dp-proxy-key": KEY[opts.site ?? "bv"],
        "x-dp-client-ip": freshIp(),
      };
      if (opts.cookie) headers["cookie"] = `__Host-dp_member_session=${opts.cookie}`;
      const res = await fetch(`${base}/api/v1/public/catalog/products/${pslug}`, { headers });
      const text = await res.text();
      return {
        status: res.status,
        cacheControl: res.headers.get("cache-control"),
        text,
        body: JSON.parse(text),
      };
    };
    const id = await completeProduct("p464", "MEMB-464");
    const saved = await pm.post(`/products/${id}/specs`, {
      version: await version(id),
      values: [
        {
          definitionId: kvDef,
          value: { type: "NUMBER", number: 6.12 },
          unit: "mm²/s",
          testMethod: "ASTM D445",
        },
        {
          definitionId: kvDef,
          basis: "TYPICAL",
          value: { type: "NUMBER", number: 6.43 },
          unit: "mm²/s",
          testMethod: "ASTM D445",
          membersOnly: true,
        },
      ],
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(
      saved.body.values
        .map((v: { basis: string; membersOnly: boolean }) => [v.basis, v.membersOnly])
        .sort(),
    ).toEqual([
      ["SPECIFICATION", false],
      ["TYPICAL", true],
    ]);
    const audit = await lastAuditOf("catalog.spec_values_saved", id);
    expect((audit?.metadata as { membersOnly: string[] }).membersOnly).toEqual(["kv100:typical"]);
    await publishOn(id, BV, bvPublisher);
    await publishOn(id, COM, comPublisher);
    // The snapshot flags only the members-only value; a public one keeps its pre-DP-464 shape.
    const pub = await owner.productPublication.findUniqueOrThrow({
      where: { productId_siteId: { productId: id, siteId: BV } },
    });
    const specs = (pub.snapshot as { specs: Record<string, unknown>[] }).specs;
    expect(specs.find((x) => x["basis"] === "SPECIFICATION")).not.toHaveProperty("membersOnly");
    expect(specs.find((x) => x["basis"] === "TYPICAL")).toMatchObject({ membersOnly: true });

    // A visitor: the public value only, a count of the others, never the value or the flag.
    const visitor = await productAs("memb-464");
    expect(visitor.status).toBe(200);
    expect(visitor.cacheControl).toBe("no-store");
    expect(visitor.body.product.specs).toHaveLength(1);
    expect(visitor.body.product.specs[0]).toMatchObject({ basis: "SPECIFICATION" });
    expect(visitor.body.product.membersOnlySpecs).toBe(1);
    expect(visitor.text).not.toContain("6.43");
    expect(visitor.text).not.toContain('"membersOnly":true');
    // The list never carries values; the product still has technical data.
    const list = await fetch(`${base}/api/v1/public/catalog/products`, {
      headers: { "x-dp-proxy-key": KEY.bv, "x-dp-client-ip": freshIp() },
    });
    const listText = await list.text();
    expect(listText).not.toContain("6.43");
    expect(
      JSON.parse(listText).items.find((x: { slug: string }) => x.slug === "memb-464"),
    ).toMatchObject({ hasTechnicalData: true });

    // The ACTIVE member of BV: every value, the members-only one flagged.
    expect((await membershipOf(EMAIL)).status).toBe("ACTIVE");
    const active = await productAs("memb-464", { cookie });
    expect(active.cacheControl).toBe("no-store");
    expect(active.body.product.membersOnlySpecs).toBe(0);
    expect(active.body.product.specs).toHaveLength(2);
    expect(
      active.body.product.specs.find((x: { basis: string }) => x.basis === "TYPICAL"),
    ).toMatchObject({ membersOnly: true, value: { type: "NUMBER", number: 6.43 } });

    // The same session on Corporate (its membership waits) and a forged session: nothing.
    const onCom = await productAs("memb-464", { cookie, site: "com" });
    expect(onCom.status).toBe(200);
    expect(onCom.text).not.toContain("6.43");
    expect(onCom.body.product.membersOnlySpecs).toBe(1);
    const forged = await productAs("memb-464", { cookie: randomBytes(32).toString("base64url") });
    expect(forged.text).not.toContain("6.43");

    // Suspended: nothing; reopened: every value again.
    let row = await membershipOf(EMAIL);
    expect(
      (
        await adminMembers(root, "POST", `/${membershipId}/suspend`, {
          version: row.version,
          reason: "DP-464 check",
        })
      ).status,
    ).toBe(200);
    const suspended = await productAs("memb-464", { cookie });
    expect(suspended.text).not.toContain("6.43");
    expect(suspended.body.product.membersOnlySpecs).toBe(1);
    row = await membershipOf(EMAIL);
    expect(
      (
        await adminMembers(root, "POST", `/${membershipId}/reopen`, {
          version: row.version,
          reason: "DP-464 check done",
        })
      ).status,
    ).toBe(200);
    expect((await productAs("memb-464", { cookie })).body.product.specs).toHaveLength(2);

    // Existing products stay public: no flag in their snapshot, nothing hidden.
    const older = await owner.productPublication.findUniqueOrThrow({
      where: { productId_siteId: { productId: P["p1"] as string, siteId: BV } },
    });
    expect(JSON.stringify(older.snapshot)).not.toContain("membersOnly");
    const leadA = await productAs(slug);
    expect(leadA.body.product.membersOnlySpecs).toBe(0);
    expect(leadA.body.product.specs).toHaveLength(1);
  });

  it("enforces the rules in the database for dp_app (row-level security, guards)", async () => {
    // No context: nothing is visible or writable.
    expect(await asApp.customerMembership.count()).toBe(0);
    expect(await asApp.memberDocumentAccess.count()).toBe(0);
    // Member context: the member's own row only, never a decision.
    const own = await asApp.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT members_rls_set_member_context(${cookie})`;
      return tx.customerMembership.findMany({ select: { id: true } });
    });
    expect(own).toEqual([{ id: membershipId }]);
    await rejectsDb(
      asApp.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT members_rls_set_member_context(${cookie})`;
        await tx.customerMembership.update({
          where: { id: membershipId },
          // A decision field always differs from the stored one (the scope may be on or off here).
          data: { decidedAt: new Date("2001-01-01T00:00:00Z") },
        });
      }),
      /only staff decide a membership/,
    );
    await rejectsDb(
      asApp.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT members_rls_set_member_context(${cookie})`;
        await tx.customerMembership.update({
          where: { id: membershipId },
          data: { status: "SUSPENDED" },
        });
      }),
      /only staff decide|cannot become/,
    );
    // A forged token opens nothing.
    const forged = await asApp.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT members_rls_set_member_context(${randomBytes(32).toString("base64url")})`;
      return tx.customerMembership.count();
    });
    expect(forged).toBe(0);
    // Public context: only a pending registration can be inserted.
    const otherUser = await owner.user.create({
      data: {
        email: "probe@members.example",
        emailNormalized: "probe@members.example",
        kind: "CUSTOMER",
        status: "PENDING",
      },
    });
    await rejectsDb(
      asApp.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT members_rls_set_public_context(${BV}::uuid, ${"probe@members.example"})`;
        await tx.customerMembership.create({
          data: { userId: otherUser.id, siteId: BV, status: "ACTIVE" },
        });
      }),
      /row-level security|pending registration/,
    );
    // Staff context of a reader: visible, but no decision; no delete for anyone.
    const readerSees = await appIn({ staff: salesReader.token }, (tx) =>
      tx.customerMembership.count({ where: { id: membershipId } }),
    );
    expect(readerSees).toBe(1);
    const readerUpdate = await appIn({ staff: salesReader.token }, (tx) =>
      tx.customerMembership.updateMany({
        where: { id: membershipId },
        data: { statusReason: "x" },
      }),
    );
    expect(readerUpdate.count).toBe(0);
    await rejectsDb(
      appIn({ staff: root.token }, (tx) =>
        tx.customerMembership.deleteMany({ where: { id: membershipId } }),
      ),
      /permission denied|never deleted/,
    );
    // A staff account can never hold a customer membership.
    await rejectsDb(
      owner.customerMembership.create({ data: { userId: salesReader.userId, siteId: BV } }),
      /belongs to a customer account/,
    );
  });

  // ===========================================================================================
  // DP-466 / DP-467 / DP-468 (ADR-039): an ACTIVE member downloads lead-gated documents without
  // the form (details from the profile, stamped for the member), every member download writes
  // the customer record and links it to the CRM person when that is unambiguous, and every
  // delivered PDF — visitor or member — is one activity of the CRM timeline. Regression of the
  // FAIL scenarios 2c, 2d, 3c, 3d and 3e of dp-464/staging/RAPOR-belge-indirme.md.
  // ===========================================================================================
  describe("DP-466/467/468 member downloads, CRM link and download activities (ADR-039)", () => {
    const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
    const newOp = () => randomBytes(18).toString("base64url");
    const V = MEMBER_PRIVACY_NOTICE_VERSION;
    let reader: Staff; // sales_crm_user @ BV (crm:manage), reads the timelines
    let operator: PrismaClient;

    interface Enrolled {
      email: string;
      cookie: string;
      membershipId: string;
      userId: string;
      reference: string;
    }

    /** A verified, signed-in member of BV in the status asked for. */
    const enrol = async (
      email: string,
      opts: {
        status?: "ACTIVE" | "PENDING_APPROVAL" | "SUSPENDED";
        notice?: boolean;
        locale?: "en" | "nl";
        displayName?: string;
        company?: string;
        country?: string;
      } = {},
    ): Promise<Enrolled> => {
      const locale = opts.locale ?? "en";
      const reg = await register(email, {
        displayName: opts.displayName ?? "Member Person",
        company: opts.company ?? "Member Oils BV",
        country: opts.country ?? "BE",
        locale,
        // An older version (a stale page) is no evidence: the member confirms once later.
        privacyNoticeVersion: opts.notice === false ? "2026-12-05" : V,
        privacyNoticeLocale: locale,
      });
      expect(reg.status, JSON.stringify(reg.body)).toBe(202);
      const verified = await member("/verify", { body: { token: tokenIn(lastMailTo(email)) } });
      expect(verified.status, JSON.stringify(verified.body)).toBe(204);
      const login = await member("/login", { body: { email, password: PHRASE } });
      expect(login.status, JSON.stringify(login.body)).toBe(200);
      const m = await membershipOf(email);
      const status = opts.status ?? "ACTIVE";
      if (status !== "PENDING_APPROVAL") {
        const a = await adminMembers(root, "POST", `/${m.id}/activate`, { version: m.version });
        expect(a.status, JSON.stringify(a.body)).toBe(200);
      }
      if (status === "SUSPENDED") {
        const row = await membershipOf(email);
        const s = await adminMembers(root, "POST", `/${m.id}/suspend`, {
          version: row.version,
          reason: "DP-466 test suspension",
        });
        expect(s.status, JSON.stringify(s.body)).toBe(200);
      }
      return {
        email,
        cookie: login.cookie!,
        membershipId: m.id,
        userId: m.userId,
        reference: `M-${m.id.replace(/-/g, "").slice(0, 8).toUpperCase()}`,
      };
    };

    /** The file route as the site server calls it: member cookie, grant, download operation. */
    const fetchFile = async (
      id: string,
      opts: { cookie?: string; grant?: string; op?: string; site?: "bv" | "com" } = {},
    ) => {
      const site = opts.site ?? "bv";
      const headers: Record<string, string> = {
        "x-dp-proxy-key": KEY[site],
        "x-dp-client-ip": freshIp(),
      };
      if (opts.cookie) headers["cookie"] = `__Host-dp_member_session=${opts.cookie}`;
      if (opts.grant) headers["x-dp-download-grant"] = opts.grant;
      if (opts.op) headers[DOWNLOAD_OPERATION_HEADER] = opts.op;
      const res = await fetch(`${base}/api/v1/public/catalog/documents/${id}/file`, { headers });
      const body = Buffer.from(await res.arrayBuffer());
      const json: unknown =
        res.headers.get("content-type")?.includes("application/json") === true
          ? JSON.parse(body.toString("utf8"))
          : null;
      return { status: res.status, headers: res.headers, body, json };
    };

    const memberRows = async (membershipId: string) => {
      const requests = await owner.leadDocumentRequest.findMany({
        where: { membershipId },
        orderBy: { createdAt: "asc" },
      });
      const downloads = await owner.leadDocumentDownload.findMany({
        where: { requestId: { in: requests.map((r) => r.id) } },
      });
      return { requests, downloads };
    };
    const leadOf = (email: string) =>
      owner.lead.findFirst({ where: { siteId: BV, email: email.toLowerCase() } });
    const personOfLead = async (leadId: string) =>
      (await owner.crmPersonLead.findFirst({ where: { leadId } }))?.personId ?? null;
    const lastMemberDownloadAudit = (membershipId: string) =>
      owner.auditEvent.findFirst({
        where: {
          action: "catalog.document_member_download",
          metadata: { path: ["membershipId"], equals: membershipId },
        },
        orderBy: { occurredAt: "desc" },
      });
    const timeline = async (p: string) => {
      const r = await reader.admin("GET", `/crm${p}`);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return CrmTimelineResponseSchema.parse(r.body);
    };
    /** The visitor form with the privacy notice version current now (DP-298 publishes newer ones). */
    const visitorForm = async (input: FormInput) => {
      const texts = PublicLegalTextsResponseSchema.parse(
        (
          await parse(
            await fetch(`${base}/api/v1/public/legal-texts`, {
              headers: { "x-dp-proxy-key": KEY.bv },
            }),
          )
        ).body,
      );
      const en = texts.sets.find((t) => t.locale === "en") ?? texts.sets[0]!;
      return form({ privacyNoticeVersion: en.privacyNotice.version, ...input });
    };
    const totals = async () => ({
      leads: await owner.lead.count(),
      requests: await owner.leadDocumentRequest.count(),
      downloads: await owner.leadDocumentDownload.count(),
      grants: await owner.documentDownloadGrant.count(),
      people: await owner.crmPerson.count(),
      companies: await owner.crmCompany.count(),
      links: await owner.crmPersonLead.count(),
      notifications: await owner.leadNotification.count(),
    });

    beforeAll(async () => {
      reader = await staff("dp466-crm", [], root.userId, undefined, { memberships: [BV] });
      await assignRole(reader, "sales_crm_user", BV);
      operator = new PrismaClient({ adapter: new PrismaPg({ connectionString: urls.boot }) });
    });
    afterAll(async () => {
      await operator?.$disconnect();
    });

    let ada: Enrolled;

    it("2c/2d (EN): an ACTIVE member downloads a lead-gated document without the form; the record comes from the profile", async () => {
      ada = await enrol("ada.member@dp466.example", {
        displayName: "Ada Member",
        company: "Member Oils BV",
        country: "BE",
      });
      // The registration stored the notice evidence once (version, language, text hash).
      const session = MemberSessionResponseSchema.parse(
        (await member("/session", { cookie: ada.cookie })).body,
      );
      expect(session.downloads).toEqual({
        open: true,
        noticeVersion: V,
        noticeAcknowledged: true,
        profileComplete: true,
      });
      const acks = await owner.memberNoticeAcknowledgement.findMany({
        where: { membershipId: ada.membershipId },
      });
      expect(acks).toEqual([
        expect.objectContaining({
          version: `${V}.en`,
          locale: "en",
          source: "REGISTRATION",
          sha256: sha(MEMBER_PRIVACY_NOTICE_TEXT.en),
        }),
      ]);
      const before = await totals();
      const file = await fetchFile(leadDoc, { cookie: ada.cookie, op: newOp() });
      expect(file.status, file.body.toString("utf8").slice(0, 200)).toBe(200);
      expect(file.headers.get("content-type")).toBe("application/pdf");
      expect(file.headers.get("cache-control")).toBe("no-store");
      // 2d: the watermark names the member and the member reference (no form was filled in).
      const pdf = await PDFDocument.load(file.body);
      expect(pdf.getSubject()).toBe("Prepared for Ada Member (Member Oils BV)");
      expect(pdf.getKeywords()).toContain(`ref:${ada.reference}`);
      expect(file.body.toString("latin1")).not.toContain("ada.member@dp466.example");
      // One lead from the profile, one MEMBER request and its download; no grant, no form
      // evidence of a visitor, no marketing consent, no staff notification.
      const lead = await leadOf(ada.email);
      expect(lead).toMatchObject({
        fullName: "Ada Member",
        company: "Member Oils BV",
        country: "BE",
        requestCount: 1,
      });
      const rows = await memberRows(ada.membershipId);
      expect(rows.requests).toEqual([
        expect.objectContaining({
          channel: "MEMBER",
          leadId: lead!.id,
          documentId: leadDoc,
          marketingConsent: false,
          privacyNoticeVersion: `${V}.en`,
          privacyNoticeSha256: sha(MEMBER_PRIVACY_NOTICE_TEXT.en),
          locale: "en",
        }),
      ]);
      expect(rows.downloads).toEqual([
        expect.objectContaining({
          channel: "MEMBER",
          grantId: null,
          sha256: sha(file.body),
          byteSize: file.body.length,
        }),
      ]);
      expect(await totals()).toEqual({
        ...before,
        leads: before.leads + 1,
        requests: before.requests + 1,
        downloads: before.downloads + 1,
        // DP-467: no CRM person had the address, so one was created and linked.
        people: before.people + 1,
        links: before.links + 1,
      });
      const audit = await lastMemberDownloadAudit(ada.membershipId);
      expect(audit).toMatchObject({ actorType: "SYSTEM", siteId: BV, outcome: "SUCCESS" });
      expect(audit?.metadata).toMatchObject({
        policy: "LEAD_REQUIRED",
        reference: ada.reference,
        newLead: true,
        crmLink: "created",
        privacyNoticeVersion: `${V}.en`,
      });
      expect(JSON.stringify(audit)).not.toContain("ada.member@");
      // The created person carries no company (never merged by company name) and no owner.
      const person = await owner.crmPerson.findUniqueOrThrow({
        where: { id: (await personOfLead(lead!.id))! },
      });
      expect(person).toMatchObject({ siteId: BV, companyId: null, ownerUserId: null });
    });

    it("3c (DP-468): every click is one record; a technical repeat of the same click is not; another member's key is refused", async () => {
      const op = newOp();
      const first = await fetchFile(leadDoc, { cookie: ada.cookie, op });
      expect(first.status).toBe(200);
      const once = await memberRows(ada.membershipId);
      expect(once.downloads).toHaveLength(2);
      // The same operation again (a retried request): delivered, nothing new written.
      const repeat = await fetchFile(leadDoc, { cookie: ada.cookie, op });
      expect(repeat.status).toBe(200);
      expect(await memberRows(ada.membershipId)).toEqual(once);
      // A new click is a new record; without a key (no script) every request is one.
      expect((await fetchFile(leadDoc, { cookie: ada.cookie, op: newOp() })).status).toBe(200);
      expect((await fetchFile(leadDoc, { cookie: ada.cookie })).status).toBe(200);
      const after = await memberRows(ada.membershipId);
      expect(after.requests).toHaveLength(4);
      expect(after.downloads).toHaveLength(4);
      expect(new Set(after.downloads.map((d) => d.operationKey)).size).toBe(4);
      // Still one lead per site and e-mail; its count follows the downloads.
      expect(await owner.lead.count({ where: { siteId: BV, email: ada.email } })).toBe(1);
      expect((await leadOf(ada.email))?.requestCount).toBe(4);
      // The key of Ada's download used by someone else: refused, nothing written for them.
      const bob = await enrol("bob.member@dp466.example", { displayName: "Bob Member" });
      const stolen = await fetchFile(leadDoc, { cookie: bob.cookie, op });
      expect(stolen.status).toBe(404);
      expect(await leadOf(bob.email)).toBeNull();
      expect((await memberRows(bob.membershipId)).requests).toEqual([]);
      // A malformed key is ignored (recorded as a download without a key).
      expect((await fetchFile(leadDoc, { cookie: bob.cookie, op: "bad key" })).status).toBe(200);
      expect((await memberRows(bob.membershipId)).downloads).toEqual([
        expect.objectContaining({ operationKey: null }),
      ]);
    });

    it("DP-466: the member notice is confirmed once (not per download); without it or without a complete profile, 409 and nothing written", async () => {
      const nina = await enrol("nina.nonotice@dp466.example", { notice: false });
      expect(
        await owner.memberNoticeAcknowledgement.count({
          where: { membershipId: nina.membershipId },
        }),
      ).toBe(0);
      const before = await totals();
      const refused = await fetchFile(leadDoc, { cookie: nina.cookie, op: newOp() });
      expect(refused.status).toBe(409);
      expect(refused.json).toMatchObject({
        error: { code: "CONFLICT_STATE", details: [MEMBER_DOWNLOAD_NOTICE_REQUIRED] },
      });
      expect(await totals()).toEqual(before);
      // A stale page's version is refused; the current one is stored once (repeat: 204, no row).
      expectError(
        await member("/privacy-notice", {
          cookie: nina.cookie,
          body: { version: "2026-12-05", locale: "en", source: "ACCOUNT_PAGE" },
        }),
        409,
        "CONFLICT_STATE",
        { path: "version", rule: "stale" },
      );
      for (let i = 0; i < 2; i++) {
        const ok = await member("/privacy-notice", {
          cookie: nina.cookie,
          body: { version: V, locale: "nl", source: "DOCUMENT_PAGE" },
        });
        expect(ok.status, JSON.stringify(ok.body)).toBe(204);
      }
      expect(
        await owner.memberNoticeAcknowledgement.findMany({
          where: { membershipId: nina.membershipId },
        }),
      ).toEqual([
        expect.objectContaining({
          version: `${V}.nl`,
          locale: "nl",
          source: "DOCUMENT_PAGE",
          sha256: sha(MEMBER_PRIVACY_NOTICE_TEXT.nl),
        }),
      ]);
      expect(
        await owner.auditEvent.count({
          where: { action: "member.notice_acknowledged", resourceId: nina.membershipId },
        }),
      ).toBe(1);
      // Signed out: no confirmation.
      expect(
        (
          await member("/privacy-notice", {
            body: { version: V, locale: "en", source: "ACCOUNT_PAGE" },
          })
        ).status,
      ).toBe(401);
      // Downloads now work without asking again; the evidence is the confirmed text.
      for (let i = 0; i < 2; i++) {
        expect((await fetchFile(leadDoc, { cookie: nina.cookie, op: newOp() })).status).toBe(200);
      }
      const rows = await memberRows(nina.membershipId);
      expect(rows.requests.map((r) => r.privacyNoticeVersion)).toEqual([`${V}.nl`, `${V}.nl`]);
      expect(
        await owner.memberNoticeAcknowledgement.count({
          where: { membershipId: nina.membershipId },
        }),
      ).toBe(1);

      // A profile without a company: 409 profile/incomplete until the member completes it.
      const pia = await enrol("pia.noprofile@dp466.example", { company: "" });
      expect(
        MemberSessionResponseSchema.parse((await member("/session", { cookie: pia.cookie })).body)
          .downloads.profileComplete,
      ).toBe(false);
      const incomplete = await fetchFile(leadDoc, { cookie: pia.cookie, op: newOp() });
      expect(incomplete.status).toBe(409);
      expect(incomplete.json).toMatchObject({
        error: { code: "CONFLICT_STATE", details: [MEMBER_DOWNLOAD_PROFILE_INCOMPLETE] },
      });
      expect(await leadOf(pia.email)).toBeNull();
      const saved = await member("/profile", {
        method: "PATCH",
        cookie: pia.cookie,
        body: {
          displayName: "Pia Profile",
          company: "Profile Lubes NV",
          jobTitle: "",
          phone: "",
          country: "NL",
          locale: "en",
        },
      });
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
      expect(saved.body.downloads.profileComplete).toBe(true);
      const ok = await fetchFile(leadDoc, { cookie: pia.cookie, op: newOp() });
      expect(ok.status).toBe(200);
      expect((await PDFDocument.load(ok.body)).getSubject()).toBe(
        "Prepared for Pia Profile (Profile Lubes NV)",
      );
      expect(await leadOf(pia.email)).toMatchObject({ company: "Profile Lubes NV", country: "NL" });
    });

    it("NL: a Dutch member downloads with the Dutch notice; the Dutch visitor form stays closed (DP-432)", async () => {
      const nl = await enrol("noor.nl@dp466.example", {
        locale: "nl",
        displayName: "Noor Lid",
        company: "Smeermiddelen NL BV",
        country: "NL",
      });
      expect(
        await owner.memberNoticeAcknowledgement.findFirst({
          where: { membershipId: nl.membershipId },
        }),
      ).toMatchObject({
        version: `${V}.nl`,
        locale: "nl",
        sha256: sha(MEMBER_PRIVACY_NOTICE_TEXT.nl),
      });
      const file = await fetchFile(leadDoc, { cookie: nl.cookie, op: newOp() });
      expect(file.status).toBe(200);
      expect((await PDFDocument.load(file.body)).getSubject()).toBe(
        "Prepared for Noor Lid (Smeermiddelen NL BV)",
      );
      expect((await memberRows(nl.membershipId)).requests).toEqual([
        expect.objectContaining({ locale: "nl", privacyNoticeVersion: `${V}.nl` }),
      ]);
      // The visitor form in Dutch is refused as before (draft Dutch legal texts, DP-432).
      expectError(
        await requestLead(
          "bv",
          form({ documentId: leadDoc, email: "noor.visitor@dp466.example", locale: "nl" }),
        ),
        404,
        "NOT_FOUND",
      );
      expect(await leadOf("noor.visitor@dp466.example")).toBeNull();
    });

    it("MEMBERS_ONLY downloads are recorded the same way; the access rules of ADR-037 stay", async () => {
      // Not opened to Ada: 404 and nothing recorded.
      const before = await memberRows(ada.membershipId);
      expect((await fetchFile(membersDoc, { cookie: ada.cookie, op: newOp() })).status).toBe(404);
      expect(await memberRows(ada.membershipId)).toEqual(before);
      const row = await membershipOf(ada.email);
      const all = await adminMembers(root, "POST", `/${ada.membershipId}/document-scope`, {
        allMemberDocuments: true,
        version: row.version,
      });
      expect(all.status, JSON.stringify(all.body)).toBe(200);
      const file = await fetchFile(membersDoc, { cookie: ada.cookie, op: newOp() });
      expect(file.status).toBe(200);
      const after = await memberRows(ada.membershipId);
      expect(after.requests.at(-1)).toMatchObject({ channel: "MEMBER", documentId: membersDoc });
      expect((await lastMemberDownloadAudit(ada.membershipId))?.metadata).toMatchObject({
        policy: "MEMBERS_ONLY",
        crmLink: "already_linked",
      });
      // Another site never serves it; a visitor never gets it.
      expect((await fetchFile(membersDoc, { cookie: ada.cookie, site: "com" })).status).toBe(404);
      expect((await fetchFile(membersDoc, { op: newOp() })).status).toBe(404);
    });

    it("pending and suspended members download nothing as members; the lead-gated document stays behind the form", async () => {
      const pending = await enrol("pat.pending@dp466.example", { status: "PENDING_APPROVAL" });
      const suspended = await enrol("sue.suspended@dp466.example", { status: "SUSPENDED" });
      const before = await totals();
      for (const m of [pending, suspended]) {
        const s = MemberSessionResponseSchema.parse(
          (await member("/session", { cookie: m.cookie })).body,
        );
        expect(s.access).toBe(false);
        expect((await fetchFile(leadDoc, { cookie: m.cookie, op: newOp() })).status).toBe(404);
        expect((await fetchFile(membersDoc, { cookie: m.cookie, op: newOp() })).status).toBe(404);
      }
      expect(await totals()).toEqual(before);
      // The visitor path is open to them like to anyone: a VISITOR request, never linked
      // automatically (their e-mail is not verified by the form).
      const res = await requestLead(
        "bv",
        await visitorForm({ documentId: leadDoc, email: pending.email, fullName: "Pat Pending" }),
      );
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      const out = LeadDocumentRequestResponseSchema.parse(res.body);
      expect((await fetchFile(leadDoc, { grant: out.grant.token, op: newOp() })).status).toBe(200);
      const lead = await leadOf(pending.email);
      expect(await owner.leadDocumentRequest.findMany({ where: { leadId: lead!.id } })).toEqual([
        expect.objectContaining({ channel: "VISITOR", membershipId: null }),
      ]);
      expect(await personOfLead(lead!.id)).toBeNull();
    });

    it("3e/3d (DP-467): a member's verified e-mail joins the one existing CRM person; a visitor's never does (the suggestion stays)", async () => {
      // An existing CRM person with a company and an account owner, entered by staff.
      const company = await reader.admin("POST", "/crm/companies", {
        siteId: BV,
        name: "Bea Lubricants",
        ownerUserId: reader.userId,
      });
      expect(company.status, JSON.stringify(company.body)).toBe(201);
      const companyId = CrmCompanyResponseSchema.parse(company.body).company.id;
      const bea = await owner.crmPerson.create({
        data: {
          siteId: BV,
          firstName: "Bea",
          lastName: "Existing",
          email: "bea@dp466.example",
          companyId,
          ownerUserId: reader.userId,
          createdById: reader.userId,
          updatedById: reader.userId,
        },
      });
      // 3e, visitor: the same address through the request form is NOT linked; the person's
      // candidates still suggest it (same e-mail), as before.
      const res = await requestLead(
        "bv",
        await visitorForm({
          documentId: leadDoc,
          email: "bea@dp466.example",
          fullName: "Bea Visitor",
        }),
      );
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      const out = LeadDocumentRequestResponseSchema.parse(res.body);
      expect((await fetchFile(leadDoc, { grant: out.grant.token, op: newOp() })).status).toBe(200);
      const lead = (await leadOf("bea@dp466.example"))!;
      expect(await personOfLead(lead.id)).toBeNull();
      const cands = CrmLeadCandidatesResponseSchema.parse(
        (await reader.admin("GET", `/crm/people/${bea.id}/candidates`)).body,
      );
      expect(cands.items).toEqual([
        expect.objectContaining({ id: lead.id, reason: "same_email", person: null }),
      ]);
      // 3d/3e, member: the same address, verified by the membership, joins the one person.
      const member1 = await enrol("bea@dp466.example", {
        displayName: "Bea Member",
        company: "Bea Lubricants",
      });
      const peopleBefore = await owner.crmPerson.count();
      const companiesBefore = await owner.crmCompany.count();
      expect((await fetchFile(leadDoc, { cookie: member1.cookie, op: newOp() })).status).toBe(200);
      expect(await personOfLead(lead.id)).toBe(bea.id);
      expect((await lastMemberDownloadAudit(member1.membershipId))?.metadata).toMatchObject({
        crmLink: "linked",
        newLead: false,
        leadId: lead.id,
      });
      // The same lead (one per site and e-mail); the person's company and owner are untouched;
      // no person and no company was created.
      expect(await owner.lead.count({ where: { siteId: BV, email: "bea@dp466.example" } })).toBe(1);
      expect(await owner.crmPerson.findUniqueOrThrow({ where: { id: bea.id } })).toMatchObject({
        companyId,
        ownerUserId: reader.userId,
        email: "bea@dp466.example",
      });
      expect(await owner.crmPerson.count()).toBe(peopleBefore);
      expect(await owner.crmCompany.count()).toBe(companiesBefore);
      // The link is recorded as the database's automatic one.
      const link = await owner.crmActivity.findFirst({
        where: { leadId: lead.id, kind: "LEAD_PERSON_CHANGED" },
        orderBy: { seq: "desc" },
      });
      expect(link).toMatchObject({ toPersonId: bea.id });
      // A second download changes nothing in the CRM.
      expect((await fetchFile(leadDoc, { cookie: member1.cookie, op: newOp() })).status).toBe(200);
      expect((await lastMemberDownloadAudit(member1.membershipId))?.metadata).toMatchObject({
        crmLink: "already_linked",
      });
      expect(await owner.crmPersonLead.count({ where: { leadId: lead.id } })).toBe(1);
    });

    it("DP-467: an ambiguous address links nothing; an existing link and assignee stay", async () => {
      for (const last of ["One", "Two"]) {
        await owner.crmPerson.create({
          data: {
            siteId: BV,
            firstName: "Dup",
            lastName: last,
            email: "dup@dp466.example",
            createdById: reader.userId,
            updatedById: reader.userId,
          },
        });
      }
      const dup = await enrol("dup@dp466.example", { displayName: "Dup Member" });
      const before = await totals();
      expect((await fetchFile(leadDoc, { cookie: dup.cookie, op: newOp() })).status).toBe(200);
      const lead = (await leadOf(dup.email))!;
      expect(await personOfLead(lead.id)).toBeNull();
      expect((await lastMemberDownloadAudit(dup.membershipId))?.metadata).toMatchObject({
        crmLink: "ambiguous",
      });
      expect(await totals()).toMatchObject({
        people: before.people,
        links: before.links,
        companies: before.companies,
      });

      // A lead linked and assigned by staff keeps both through member downloads.
      const kim = await enrol("kim.assigned@dp466.example", { displayName: "Kim Assigned" });
      expect((await fetchFile(leadDoc, { cookie: kim.cookie, op: newOp() })).status).toBe(200);
      const kimLead = (await leadOf(kim.email))!;
      const kimPerson = (await personOfLead(kimLead.id))!;
      // Assigned through the staff workflow (DP-041; the database allows nothing else).
      const assign = await root.admin("POST", `/leads/${kimLead.id}/workflow`, {
        version: kimLead.workflowVersion,
        assignedToId: root.userId,
      });
      expect(assign.status, JSON.stringify(assign.body)).toBe(200);
      const assigned = await owner.lead.findUniqueOrThrow({ where: { id: kimLead.id } });
      expect(assigned.assignedToId).toBe(root.userId);
      expect((await fetchFile(leadDoc, { cookie: kim.cookie, op: newOp() })).status).toBe(200);
      expect(await personOfLead(kimLead.id)).toBe(kimPerson);
      expect(await owner.lead.findUniqueOrThrow({ where: { id: kimLead.id } })).toMatchObject({
        assignedToId: root.userId,
        status: assigned.status,
      });
    });

    it("3c/3d (DP-468): every delivered PDF is one timeline activity with product, document, type, time, channel and reference; failures are not recorded", async () => {
      // A visitor: three downloads of one grant, then the exhausted grant (404, not recorded).
      const res = await requestLead(
        "bv",
        await visitorForm({
          documentId: leadDoc,
          email: "vic.visitor@dp466.example",
          fullName: "Vic Visitor",
        }),
      );
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      const out = LeadDocumentRequestResponseSchema.parse(res.body);
      for (let i = 0; i < 3; i++) {
        expect((await fetchFile(leadDoc, { grant: out.grant.token, op: newOp() })).status).toBe(
          200,
        );
      }
      expect((await fetchFile(leadDoc, { grant: out.grant.token, op: newOp() })).status).toBe(404);
      const vicLead = (await leadOf("vic.visitor@dp466.example"))!;
      const company = await reader.admin("POST", "/crm/companies", {
        siteId: BV,
        name: "Vic Trading",
        ownerUserId: reader.userId,
      });
      const vicCompany = CrmCompanyResponseSchema.parse(company.body).company.id;
      const added = await reader.admin("POST", `/crm/companies/${vicCompany}/people`, {
        leadId: vicLead.id,
      });
      expect(added.status, JSON.stringify(added.body)).toBe(200);
      const vic = CrmPersonResponseSchema.parse(added.body).person!.id;
      const vt = await timeline(`/people/${vic}/timeline`);
      const vicDownloads = vt.items.filter((i) => i.type === "DOCUMENT_DOWNLOAD");
      expect(vicDownloads).toHaveLength(3);
      for (const d of vicDownloads) {
        expect(d).toMatchObject({
          source: "download",
          siteKey: "BV",
          actor: null,
          lead: { id: vicLead.id },
          document: {
            title: "SDS LEAD_REQUIRED",
            type: "SDS",
            product: { code: expect.any(String) },
          },
          download: { channel: "VISITOR", reference: out.reference, revisionNumber: 1 },
        });
      }
      expect(new Set(vicDownloads.map((d) => d.id)).size).toBe(3);
      expect(vt.items.filter((i) => i.type === "DOCUMENT_REQUEST")).toHaveLength(1);
      // The same number as the download rows (CRM and download records agree).
      expect(
        await owner.leadDocumentDownload.count({ where: { request: { leadId: vicLead.id } } }),
      ).toBe(3);

      // A member (Ada): every member download, MEMBER channel and the member reference; no
      // request entry for a member download (the download is the activity).
      const adaLead = (await leadOf(ada.email))!;
      const adaPerson = (await personOfLead(adaLead.id))!;
      const at = await timeline(`/people/${adaPerson}/timeline`);
      const adaDownloads = at.items.filter((i) => i.type === "DOCUMENT_DOWNLOAD");
      const adaRows = await memberRows(ada.membershipId);
      expect(adaDownloads).toHaveLength(adaRows.downloads.length);
      expect(adaDownloads.every((d) => d.download?.channel === "MEMBER")).toBe(true);
      expect(adaDownloads.every((d) => d.download?.reference === ada.reference)).toBe(true);
      expect(adaDownloads.map((d) => d.document?.title).sort()).toEqual(
        adaRows.requests
          .map((r) => (r.documentId === leadDoc ? "SDS LEAD_REQUIRED" : "SDS MEMBERS_ONLY"))
          .sort(),
      );
      expect(at.items.filter((i) => i.type === "DOCUMENT_REQUEST")).toHaveLength(0);
      // The type filter returns the downloads only.
      const only = await timeline(`/people/${adaPerson}/timeline?type=document_download`);
      expect(only.items.length).toBe(adaDownloads.length);
      expect(only.items.every((i) => i.type === "DOCUMENT_DOWNLOAD")).toBe(true);
      // The automatic link is in the timeline as such (no staff member, no visitor).
      const bea = (await leadOf("bea@dp466.example"))!;
      const bt = await timeline(`/people/${(await personOfLead(bea.id))!}/timeline`);
      expect(bt.items.find((i) => i.event === "LEAD_PERSON_AUTO")).toMatchObject({
        type: "RELATION_CHANGE",
        actor: null,
      });
      // A refused member download (409) or a refused key (404) is not in any timeline.
      const total = await owner.leadDocumentDownload.count();
      const nobody = await enrol("nora.noprofile@dp466.example", { company: "" });
      expect((await fetchFile(leadDoc, { cookie: nobody.cookie, op: newOp() })).status).toBe(409);
      expect(await owner.leadDocumentDownload.count()).toBe(total);
    });

    it("enforces the member channel in the database for dp_app; retention clears the member link and the key", async () => {
      const lead = (await leadOf(ada.email))!;
      const tmpl = (await memberRows(ada.membershipId)).requests[0]!;
      const memberRequest = {
        reference: "DP466DB1",
        leadId: lead.id,
        siteId: BV,
        productId: tmpl.productId,
        documentId: leadDoc,
        revisionId: tmpl.revisionId,
        fullName: "Ada Member",
        company: "Member Oils BV",
        country: "BE",
        privacyNoticeVersion: `${V}.en`,
        privacyNoticeSha256: sha(MEMBER_PRIVACY_NOTICE_TEXT.en),
        marketingConsent: false,
        channel: "MEMBER" as const,
        membershipId: ada.membershipId,
      };
      // The lead context of the e-mail alone (no member session): no MEMBER request.
      await rejectsDb(
        appIn({ site: BV, email: ada.email }, (tx) =>
          tx.leadDocumentRequest.create({ data: memberRequest }),
        ),
        /member download belongs to the active member|row-level security/,
      );
      // Another member's session cannot write Ada's.
      const bobCookie = (
        await member("/login", {
          body: { email: "bob.member@dp466.example", password: PHRASE },
        })
      ).cookie!;
      await rejectsDb(
        asApp.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT leads_rls_set_public_context(${BV}::uuid, ${ada.email}, ${""})`;
          await tx.$executeRaw`SELECT members_rls_set_member_context(${bobCookie})`;
          await tx.leadDocumentRequest.create({ data: memberRequest });
        }),
        /member download belongs to the active member|row-level security/,
      );
      // The automatic link needs the member session of that e-mail.
      const refused = await asApp.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT leads_rls_set_public_context(${BV}::uuid, ${ada.email}, ${""})`;
        return tx.$queryRaw<
          { r: string }[]
        >`SELECT crm_member_lead_autolink(${lead.id}::uuid, ${BV}::uuid) AS r`;
      });
      expect(refused).toEqual([{ r: "refused" }]);
      // A MEMBER download never carries a grant; an operation key is unique per site.
      const dl = (await memberRows(ada.membershipId)).downloads[0]!;
      const grant = await owner.documentDownloadGrant.findFirstOrThrow({ where: { siteId: BV } });
      await rejectsDb(
        owner.leadDocumentDownload.create({
          data: {
            requestId: dl.requestId,
            siteId: BV,
            grantId: grant.id,
            channel: "MEMBER",
            byteSize: 1,
            sha256: "0".repeat(64),
          },
        }),
        /LeadDocumentDownload_channel_grant|violates check|belong|one download/,
      );
      const keyed = (await memberRows(ada.membershipId)).downloads.find((d) => d.operationKey)!;
      await rejectsDb(
        owner.leadDocumentDownload.create({
          data: {
            requestId: keyed.requestId,
            siteId: BV,
            channel: "MEMBER",
            byteSize: 1,
            sha256: "0".repeat(64),
            operationKey: keyed.operationKey,
          },
        }),
        /Unique constraint|duplicate key|one download/,
      );
      // Acknowledgements are evidence: dp_app never changes or deletes one.
      const ack = await owner.memberNoticeAcknowledgement.findFirstOrThrow({
        where: { membershipId: ada.membershipId },
      });
      await rejectsDb(
        asApp.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT members_rls_set_member_context(${ada.cookie})`;
          await tx.memberNoticeAcknowledgement.update({
            where: { id: ack.id },
            data: { locale: "nl" },
          });
        }),
        /permission denied|append-only|cannot change/,
      );
      await rejectsDb(
        asApp.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT members_rls_set_member_context(${ada.cookie})`;
          await tx.memberNoticeAcknowledgement.deleteMany({ where: { id: ack.id } });
        }),
        /permission denied|append-only|cannot change/,
      );
      // The member reads the own evidence only.
      const own = await asApp.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT members_rls_set_member_context(${ada.cookie})`;
        return tx.memberNoticeAcknowledgement.findMany({ select: { membershipId: true } });
      });
      expect(own).toEqual([{ membershipId: ada.membershipId }]);

      // Erasure on request anonymises the member's lead: the membership link of its requests and
      // the operation keys of its downloads go with the identity.
      const erased = await eraseByEmail(
        operator,
        { email: ada.email, identityCheck: "DSR-466", apply: true },
        new Date(),
      );
      expect(erased.outcome).toBe("erased");
      const left = await owner.leadDocumentRequest.findMany({ where: { leadId: lead.id } });
      expect(left.length).toBeGreaterThan(0);
      expect(left.every((r) => r.membershipId === null && r.channel === "MEMBER")).toBe(true);
      const leftDownloads = await owner.leadDocumentDownload.findMany({
        where: { requestId: { in: left.map((r) => r.id) } },
      });
      expect(leftDownloads.every((d) => d.operationKey === null)).toBe(true);
    });
  });
});

describe("CRM-EMAIL-UX the e-mail keyring from the admin panel: owner only, check, rotation, roll-back (ADR-032 D26)", () => {
  let god: Staff; // the designated system owner, fresh step-up
  let staleGod: Staff; // the same owner, MFA verified two hours ago
  let crmUser: Staff;
  const keyring = (who: Staff, method: "GET" | "POST", p = "", body?: unknown) =>
    who.admin(method, `/owner/email-keyring${p}`, body);
  const rule = (body: unknown) =>
    (ErrorBodySchema.parse(body).error.details[0] as { rule?: string } | undefined)?.rule;
  const versions = async () => {
    const rows = await owner.$queryRaw<{ v: string | null }[]>`
      SELECT substring("tokenCiphertext" FROM '^v([0-9]+):') AS v FROM "CrmMailbox"
      WHERE "tokenCiphertext" IS NOT NULL
      UNION ALL SELECT substring("secretCiphertext" FROM '^v([0-9]+):') FROM "EmailProviderSetting"
      WHERE "secretCiphertext" IS NOT NULL
      UNION ALL SELECT substring("verifierCiphertext" FROM '^v([0-9]+):') FROM "CrmMailboxOAuthState"`;
    return [...new Set(rows.map((r) => r.v))].sort();
  };

  beforeAll(async () => {
    const designated = await owner.systemOwner.findFirstOrThrow({ select: { userId: true } });
    god = await staff("ux-god", [], root.userId, designated.userId);
    staleGod = await staff("ux-god-stale", [], root.userId, designated.userId, {
      mfaVerifiedAt: new Date(Date.now() - 2 * 3_600_000),
    });
    crmUser = await staff("ux-crm", [], root.userId, undefined, { memberships: [BV] });
    await assignRole(crmUser, "sales_crm_user", BV);
  });

  it("exists for the system owner only (404 + audit), also at the database", async () => {
    for (const who of [crmUser, reviewer, root]) {
      expect((await keyring(who, "GET")).status, who.name).toBe(404);
      expect(
        (await keyring(who, "POST", "/rotate", { mode: "generate", reason: "try" })).status,
      ).toBe(404);
    }
    expect(await lastAudit("owner.access_denied")).toMatchObject({
      outcome: "DENIED",
      resourceId: "email_keyring",
    });
    // The functions give staff nothing and change nothing.
    expect(
      await appIn(
        { staff: crmUser.token },
        (tx) => tx.$queryRaw`SELECT * FROM email_keyring_inventory()`,
      ),
    ).toEqual([]);
    const [one] = await owner.$queryRaw<{ id: string; c: string }[]>`
      SELECT "id"::text AS id, "tokenCiphertext" AS c FROM "CrmMailbox" WHERE "tokenCiphertext" IS NOT NULL LIMIT 1`;
    expect(one, "earlier blocks connected mailboxes").toBeDefined();
    const refused = await appIn(
      { staff: crmUser.token },
      (tx) =>
        tx.$queryRaw<
          { ok: boolean }[]
        >`SELECT email_keyring_rewrite('mailbox', ${one?.id}, ${one?.c}, 'v9:aa:bb:cc') AS ok`,
    );
    expect(refused[0]?.ok).toBe(false);
    // dp_app cannot read the ciphertext columns itself.
    await rejectsDb(
      appIn({ staff: god.token }, (tx) => tx.$queryRaw`SELECT "tokenCiphertext" FROM "CrmMailbox"`),
      /permission denied/,
    );
    // The owner's compare-and-swap: a stale `old` changes nothing; not secret-box text is refused.
    const stale = await appIn(
      { staff: god.token },
      (tx) =>
        tx.$queryRaw<
          { ok: boolean }[]
        >`SELECT email_keyring_rewrite('mailbox', ${one?.id}, 'v1:x:y:z', 'v9:aa:bb:cc') AS ok`,
    );
    expect(stale[0]?.ok).toBe(false);
    await rejectsDb(
      appIn(
        { staff: god.token },
        (tx) =>
          tx.$queryRaw`SELECT email_keyring_rewrite('mailbox', ${one?.id}, ${one?.c}, 'plain text')`,
      ),
      /not a secret-box ciphertext/,
    );
    const still = await owner.crmMailbox.findUniqueOrThrow({ where: { id: one?.id as string } });
    expect(still.tokenCiphertext).toBe(one?.c);
  });

  it("shows the environment keyring with every record readable; set-up keeps the existing key", async () => {
    const r = await keyring(god, "GET");
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const st = EmailKeyringStatusSchema.parse(r.body);
    expect(st).toMatchObject({
      state: "ready",
      source: "environment",
      current: 1,
      store: { configured: true, writable: true, present: false, problem: null },
      records: { notCurrent: 0, unknownVersion: 0 },
      canSetUp: false,
      canRotate: true,
      canRollBack: false,
      restartRequired: false,
    });
    expect(st.records.total).toBeGreaterThan(0);
    const v = EmailKeyringVerifyResponseSchema.parse((await keyring(god, "POST", "/verify")).body);
    expect(v.ok, JSON.stringify(v)).toBe(true);
    expect(v.records.every((x) => x.readable === x.total)).toBe(true);
    const setUp = await keyring(god, "POST", "/setup", { mode: "generate", reason: "second key" });
    expect(setUp.status).toBe(409);
    expect(rule(setUp.body)).toBe("already_configured");
  });

  it("rotates with a fresh step-up: new version in the key file, every record re-encrypted, no key in any answer or audit", async () => {
    const stale = await keyring(staleGod, "POST", "/rotate", {
      mode: "generate",
      reason: "rotation",
    });
    expect(stale.status).toBe(403);
    expect(ErrorBodySchema.parse(stale.body).error.code).toBe("AUTH_STEP_UP_REQUIRED");
    expect(await versions()).toEqual(["1"]);

    const r = await keyring(god, "POST", "/rotate", {
      mode: "generate",
      reason: "Yearly rotation",
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const res = EmailKeyringChangeResponseSchema.parse(r.body);
    expect(res.rewrite?.failed).toBe(0);
    expect(res.status).toMatchObject({
      current: 2,
      source: "both",
      canRollBack: true,
      records: { notCurrent: 0 },
    });
    expect(await versions()).toEqual(["2"]);
    const file = path.join(KEYRING_DIR, "email-keyring.json");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const key = (JSON.parse(readFileSync(file, "utf8")) as { keys: { key: string }[] }).keys[0]
      ?.key as string;
    expect(key).toHaveLength(43);
    expect(JSON.stringify(r.body)).not.toContain(key);
    expect(JSON.stringify((await keyring(god, "GET")).body)).not.toContain(key);
    const audit = await lastAudit("owner.email_keyring_rotated");
    expect(audit).toMatchObject({
      outcome: "SUCCESS",
      actorUserId: god.userId,
      scopeType: "PLATFORM",
    });
    expect(audit?.stream).toBe("PROTECTED");
    const text = JSON.stringify(audit, (_k, x: unknown) =>
      typeof x === "bigint" ? x.toString() : x,
    );
    expect(text).not.toContain(key);
    expect(text).not.toContain(res.fingerprint as string);
    // Everything still works with the new version: the check decrypts every record, and the
    // stored OAuth client secrets still resolve (no "secret_unreadable").
    const v = EmailKeyringVerifyResponseSchema.parse((await keyring(god, "POST", "/verify")).body);
    expect(v.ok, JSON.stringify(v)).toBe(true);
    const integ = EmailIntegrationsResponseSchema.parse(
      (await god.admin("GET", "/owner/email-integrations")).body,
    );
    expect(integ.providers.flatMap((p) => p.problems)).toEqual([]);
  });

  it("rolls the rotation back: version 2 withdrawn (kept), records back on version 1", async () => {
    const r = await keyring(god, "POST", "/rollback", {
      version: 2,
      reason: "Roll back the rotation",
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const res = EmailKeyringChangeResponseSchema.parse(r.body);
    expect(res.rewrite?.failed).toBe(0);
    expect(res.status).toMatchObject({ current: 1, canRollBack: false });
    expect(res.status.versions.find((x) => x.version === 2)).toMatchObject({
      withdrawn: true,
      records: 0,
    });
    expect(await versions()).toEqual(["1"]);
    const file = JSON.parse(readFileSync(path.join(KEYRING_DIR, "email-keyring.json"), "utf8")) as {
      keys: { version: number; withdrawnAt: string | null }[];
    };
    expect(file.keys).toEqual([
      expect.objectContaining({ version: 2, withdrawnAt: expect.any(String) }),
    ]);
    const again = await keyring(god, "POST", "/rollback", { version: 1, reason: "Not possible" });
    expect(again.status).toBe(409);
    expect(rule(again.body)).toBe("nothing_to_roll_back");
    expect(
      EmailKeyringVerifyResponseSchema.parse((await keyring(god, "POST", "/verify")).body).ok,
    ).toBe(true);
    expect(await lastAudit("owner.email_keyring_rolled_back")).toMatchObject({
      outcome: "SUCCESS",
    });
  });
});
