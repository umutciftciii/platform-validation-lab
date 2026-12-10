// ADR-012A role separation (F1-002 Group 0, DP-078), against the disposable *_test database only.
//
// Proves on a real PostgreSQL what the design relies on:
//   - the five roles exist with exactly the intended attributes and memberships;
//   - every object in schema public is owned by dp_owner, and later objects get the dp_app grants
//     through DEFAULT PRIVILEGES;
//   - the API's role (dp_app) cannot run DDL, disable or drop a trigger, change or truncate the
//     audit trail, rewrite the IAM catalogue, read the migration history or switch role;
//   - the migrator works only as dp_owner (SET ROLE at login, current_user = dp_owner);
//   - the bootstrap role can do only what the bootstrap needs;
//   - SECURITY DEFINER runs with the function owner's identity, SECURITY INVOKER with the caller's;
//   - the migration runner and iam:sync work only with their own credential.
//
// TEST_SUPERUSER_DATABASE_URL (the test cluster's superuser) is used only to read catalogs and to
// set up the SECURITY DEFINER probe in its own schema, which is dropped afterwards.
import { execFileSync, spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaPg } from "@prisma/adapter-pg";
import { assertTestDatabaseUrl } from "@dream/test-utils";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "../../src/generated/prisma/client.js";
import { databaseIdentity } from "../../src/iam/bootstrap.js";
import { syncCatalog } from "../../src/iam/catalog-sync.js";

const API_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const urls = {
  app: assertTestDatabaseUrl(process.env["DATABASE_URL"]).toString(),
  owner: assertTestDatabaseUrl(process.env["MIGRATE_DATABASE_URL"]).toString(),
  boot: assertTestDatabaseUrl(process.env["IAM_BOOTSTRAP_DATABASE_URL"]).toString(),
  su: assertTestDatabaseUrl(process.env["TEST_SUPERUSER_DATABASE_URL"]).toString(),
};
const DB_NAME = new URL(urls.app).pathname.slice(1);
const ROLES = [
  "dp_owner",
  "dp_migrator",
  "dp_app",
  "dp_iam_bootstrap",
  "dp_iam_system",
  "dp_lead_retention",
] as const;
const run = Math.random().toString(36).slice(2, 8);
const PROBE_SCHEMA = `dp_g0_probe_${run}`;

const client = (url: string) =>
  new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
let app: PrismaClient;
let owner: PrismaClient;
let boot: PrismaClient;
let su: PrismaClient;

class Rollback extends Error {}
/** Runs `fn` in a transaction that is always rolled back. */
async function rolledBack(db: PrismaClient, fn: (tx: PrismaClient) => Promise<void>) {
  await expect(
    db.$transaction(async (tx) => {
      await fn(tx as unknown as PrismaClient);
      throw new Rollback("rollback");
    }),
  ).rejects.toBeInstanceOf(Rollback);
}

const DENIED =
  /permission denied|must be owner|must be superuser|not allowed|insufficient privilege/i;

beforeAll(async () => {
  // Idempotent: applies the committed migrations (as dp_migrator) if this file runs on its own.
  execFileSync(path.join(API_DIR, "node_modules/.bin/prisma"), ["migrate", "deploy"], {
    cwd: API_DIR,
    env: process.env,
    stdio: "pipe",
  });
  app = client(urls.app);
  owner = client(urls.owner);
  boot = client(urls.boot);
  su = client(urls.su);
  await syncCatalog(owner);
});

afterAll(async () => {
  await su?.$executeRawUnsafe(`DROP SCHEMA IF EXISTS ${PROBE_SCHEMA} CASCADE`).catch(() => {});
  await Promise.all([app, owner, boot, su].map((c) => c?.$disconnect()));
});

describe("roles, attributes and memberships", () => {
  it("creates exactly the five roles with least-privilege attributes", async () => {
    const rows = await su.$queryRawUnsafe<
      {
        rolname: string;
        rolsuper: boolean;
        rolcreaterole: boolean;
        rolcreatedb: boolean;
        rolreplication: boolean;
        rolbypassrls: boolean;
        rolcanlogin: boolean;
        rolinherit: boolean;
      }[]
    >(
      `SELECT rolname, rolsuper, rolcreaterole, rolcreatedb, rolreplication, rolbypassrls,
              rolcanlogin, rolinherit
       FROM pg_roles WHERE rolname LIKE 'dp\\_%' ORDER BY rolname`,
    );
    expect(rows.map((r) => r.rolname).sort()).toEqual([...ROLES].sort());
    for (const r of rows) {
      expect(r, r.rolname).toMatchObject({
        rolsuper: false,
        rolcreaterole: false,
        rolcreatedb: false, // test profile; only the dev profile lets dp_owner create databases
        rolreplication: false,
        rolbypassrls: false,
      });
    }
    const login = Object.fromEntries(rows.map((r) => [r.rolname, r.rolcanlogin]));
    expect(login).toEqual({
      dp_app: true,
      dp_iam_bootstrap: true,
      dp_iam_system: false,
      dp_lead_retention: false,
      dp_migrator: true,
      dp_owner: false,
    });
    const inherit = Object.fromEntries(rows.map((r) => [r.rolname, r.rolinherit]));
    expect(inherit).toMatchObject({ dp_app: false, dp_iam_bootstrap: false, dp_migrator: false });
  });

  it("has two memberships only, both SET without inheritance: migrator→owner, operator→retention", async () => {
    const rows = await su.$queryRawUnsafe<
      { granted: string; member: string; inherit: boolean; set: boolean; admin: boolean }[]
    >(
      `SELECT g.rolname AS granted, m.rolname AS member, am.inherit_option AS inherit,
              am.set_option AS set, am.admin_option AS admin
       FROM pg_auth_members am
       JOIN pg_roles g ON g.oid = am.roleid JOIN pg_roles m ON m.oid = am.member
       WHERE g.rolname LIKE 'dp\\_%' OR m.rolname LIKE 'dp\\_%'`,
    );
    const key = (r: { granted: string }) => r.granted;
    expect(rows.sort((a, b) => key(a).localeCompare(key(b)))).toEqual([
      // DP-096: the operator credential switches to the least-privilege retention role.
      {
        granted: "dp_lead_retention",
        member: "dp_iam_bootstrap",
        inherit: false,
        set: true,
        admin: false,
      },
      { granted: "dp_owner", member: "dp_migrator", inherit: false, set: true, admin: false },
    ]);
  });

  it("starts migrator sessions as dp_owner and sets nothing for the other roles", async () => {
    const rows = await su.$queryRawUnsafe<{ rolname: string; setconfig: string[] }[]>(
      `SELECT r.rolname, s.setconfig FROM pg_db_role_setting s JOIN pg_roles r ON r.oid = s.setrole
       WHERE r.rolname LIKE 'dp\\_%'`,
    );
    expect(rows).toEqual([{ rolname: "dp_migrator", setconfig: ["role=dp_owner"] }]);
  });

  it("gives every connection the identity of its own role", async () => {
    expect(await databaseIdentity(app)).toEqual({ currentUser: "dp_app", sessionUser: "dp_app" });
    expect(await databaseIdentity(owner)).toEqual({
      currentUser: "dp_owner",
      sessionUser: "dp_migrator",
    });
    expect(await databaseIdentity(boot)).toEqual({
      currentUser: "dp_iam_bootstrap",
      sessionUser: "dp_iam_bootstrap",
    });
  });

  it("lets only the dp_* login roles connect; only dp_owner may create schemas", async () => {
    const rows = await su.$queryRawUnsafe<
      { who: string; connect: boolean; temp: boolean; create: boolean }[]
    >(
      `SELECT w AS who, has_database_privilege(w, current_database(), 'CONNECT') AS connect,
              has_database_privilege(w, current_database(), 'TEMP') AS temp,
              has_database_privilege(w, current_database(), 'CREATE') AS create
       FROM unnest(ARRAY['public', 'dp_app', 'dp_migrator', 'dp_iam_bootstrap', 'dp_iam_system',
                         'dp_lead_retention', 'dp_owner']) AS w`,
    );
    expect(Object.fromEntries(rows.map((r) => [r.who, [r.connect, r.temp, r.create]]))).toEqual({
      public: [false, false, false],
      dp_app: [true, false, false],
      dp_migrator: [true, false, false],
      dp_iam_bootstrap: [true, false, false],
      dp_iam_system: [false, false, false],
      dp_lead_retention: [false, false, false],
      dp_owner: [false, false, true],
    });
  });
});

describe("ownership and default privileges", () => {
  it("has dp_owner own the schema and every object in it", async () => {
    const rows = await su.$queryRawUnsafe<{ kind: string; name: string; owner: string }[]>(
      `SELECT 'relation' AS kind, c.relname AS name, pg_get_userbyid(c.relowner) AS owner
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public'
       UNION ALL
       SELECT 'routine', p.oid::regprocedure::text, pg_get_userbyid(p.proowner)
         FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
       UNION ALL
       SELECT 'type', t.typname, pg_get_userbyid(t.typowner)
         FROM pg_type t WHERE t.typnamespace = 'public'::regnamespace AND t.typtype IN ('e', 'd')
       UNION ALL
       SELECT 'schema', n.nspname, pg_get_userbyid(n.nspowner)
         FROM pg_namespace n WHERE n.nspname = 'public'`,
    );
    expect(rows.length).toBeGreaterThan(40);
    expect(rows.filter((r) => r.owner !== "dp_owner")).toEqual([]);
  });

  it("gives tables created by later migrations the dp_app data privileges, nothing more", async () => {
    await rolledBack(owner, async (tx) => {
      await tx.$executeRawUnsafe(`CREATE TABLE "DpG0Probe_${run}" (id int PRIMARY KEY)`);
      const rows = await tx.$queryRawUnsafe<Record<string, boolean | string>[]>(
        `SELECT pg_get_userbyid(c.relowner) AS owner,
                has_table_privilege('dp_app', c.oid, 'SELECT') AS app_select,
                has_table_privilege('dp_app', c.oid, 'INSERT') AS app_insert,
                has_table_privilege('dp_app', c.oid, 'UPDATE') AS app_update,
                has_table_privilege('dp_app', c.oid, 'DELETE') AS app_delete,
                has_table_privilege('dp_app', c.oid, 'TRUNCATE') AS app_truncate,
                has_table_privilege('dp_app', c.oid, 'TRIGGER') AS app_trigger,
                has_table_privilege('dp_iam_bootstrap', c.oid, 'SELECT') AS boot_select
         FROM pg_class c WHERE c.relname = 'DpG0Probe_${run}'`,
      );
      expect(rows[0]).toEqual({
        owner: "dp_owner",
        app_select: true,
        app_insert: true,
        app_update: true,
        app_delete: true,
        app_truncate: false,
        app_trigger: false,
        boot_select: false,
      });
    });
  });

  it("keeps the explicit exceptions of the existing tables", async () => {
    const rows = await su.$queryRawUnsafe<{ t: string; p: string; has: boolean }[]>(
      `SELECT t, p, has_table_privilege('dp_app', format('public.%I', t), p) AS has
       FROM unnest(ARRAY['AuditEvent', 'FeatureModule', 'Permission', 'Role', 'RolePermission',
                         'SystemOwner', 'SystemOwnerDesignation', '_prisma_migrations']) AS t,
            unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) AS p`,
    );
    const got = Object.fromEntries(
      Object.entries(
        rows.reduce<Record<string, string[]>>((acc, r) => {
          if (r.has) (acc[r.t] ??= []).push(r.p);
          return acc;
        }, {}),
      ).map(([k, v]) => [k, v.sort()]),
    );
    expect(got).toEqual({
      AuditEvent: ["INSERT", "SELECT"],
      FeatureModule: ["SELECT"],
      Permission: ["SELECT"],
      Role: ["SELECT"],
      RolePermission: ["SELECT"],
      // DP-108 (ADR-018): the API reads the owner record and never sees pending designations.
      SystemOwner: ["SELECT"],
    });
  });
});

describe("the API's role (dp_app) cannot change the schema or the guards", () => {
  const forbidden: [string, string][] = [
    ["create a table", `CREATE TABLE dp_g0_x_${run} (id int)`],
    [
      "create a function",
      `CREATE FUNCTION public.dp_g0_f_${run}() RETURNS int LANGUAGE sql AS 'select 1'`,
    ],
    ["create a schema", `CREATE SCHEMA dp_g0_s_${run}`],
    ["create a temporary table", `CREATE TEMP TABLE dp_g0_t_${run} (id int)`],
    ["disable every audit trigger", `ALTER TABLE "AuditEvent" DISABLE TRIGGER ALL`],
    ["disable one guard trigger", `ALTER TABLE "User" DISABLE TRIGGER "User_kind_immutable"`],
    ["drop the append-only trigger", `DROP TRIGGER "AuditEvent_append_only" ON "AuditEvent"`],
    ["bypass triggers via replication role", `SET session_replication_role = replica`],
    ["drop a table", `DROP TABLE "AuditEvent"`],
    ["truncate the audit trail", `TRUNCATE "AuditEvent"`],
    ["truncate users", `TRUNCATE "User" CASCADE`],
    ["take ownership", `ALTER TABLE "User" OWNER TO dp_app`],
    ["update an audit event", `UPDATE "AuditEvent" SET reason = 'x'`],
    ["delete audit events", `DELETE FROM "AuditEvent"`],
    ["read the migration history", `SELECT count(*) FROM _prisma_migrations`],
    ["write the role catalogue", `UPDATE "Role" SET name = name`],
    ["write a role permission", `DELETE FROM "RolePermission"`],
    ["write the permission catalogue", `UPDATE "Permission" SET sensitive = false`],
    ["downgrade a module", `UPDATE "FeatureModule" SET "isCore" = false`],
    ["switch to the owner", `SET ROLE dp_owner`],
    ["switch to the migrator", `SET ROLE dp_migrator`],
    ["switch to the bootstrap role", `SET ROLE dp_iam_bootstrap`],
    ["switch to the system role", `SET ROLE dp_iam_system`],
    ["switch to the lead retention role", `SET ROLE dp_lead_retention`],
    ["create a role", `CREATE ROLE dp_g0_r_${run}`],
    ["grant itself superuser", `ALTER ROLE dp_app SUPERUSER`],
    ["run a server program", `COPY (SELECT 1) TO PROGRAM 'true'`],
    ["read a server file", `SELECT pg_read_file('/etc/hostname')`],
  ];
  for (const [what, sql] of forbidden) {
    it(`cannot ${what}`, async () => {
      await expect(app.$executeRawUnsafe(sql)).rejects.toThrow(DENIED);
    });
  }

  it("still reads and writes application data and appends audit events", async () => {
    expect(await app.role.count()).toBeGreaterThan(0);
    // DP-125: audit rows are appended without RETURNING (writeAudit uses createMany); outside a
    // staff context dp_app cannot read them back (row-level security).
    const e = await app.auditEvent.createMany({
      data: [
        {
          actorType: "SYSTEM",
          action: "test.db_roles",
          resourceType: "test",
          scopeType: "PLATFORM",
          outcome: "SUCCESS",
        },
      ],
    });
    expect(e.count).toBe(1);
    const email = `dbroles.${run}@example.test`;
    const u = await app.user.create({ data: { email, emailNormalized: email, kind: "STAFF" } });
    await app.user.update({ where: { id: u.id }, data: { displayName: "x" } });
  });
});

describe("the migrator works only as dp_owner", () => {
  it("cannot create anything as itself (SET ROLE NONE)", async () => {
    // RESET ROLE would return to the login default, which is dp_owner; NONE drops to the
    // session user itself.
    await rolledBack(owner, async (tx) => {
      await tx.$executeRawUnsafe("SET ROLE NONE");
      expect(await databaseIdentity(tx)).toEqual({
        currentUser: "dp_migrator",
        sessionUser: "dp_migrator",
      });
      await expect(
        tx.$executeRawUnsafe(`CREATE TABLE public.dp_g0_m_${run} (id int)`),
      ).rejects.toThrow(DENIED);
    });
  });

  it("cannot switch to the API, bootstrap or system role", async () => {
    for (const role of ["dp_app", "dp_iam_bootstrap", "dp_iam_system", "dp_lead_retention"]) {
      await expect(owner.$executeRawUnsafe(`SET ROLE ${role}`), role).rejects.toThrow(DENIED);
    }
  });

  it("runs migrations: `prisma migrate status` succeeds as dp_migrator and fails as dp_app", () => {
    const prisma = path.join(API_DIR, "node_modules/.bin/prisma");
    const status = (migrateUrl: string) =>
      spawnSync(prisma, ["migrate", "status"], {
        cwd: API_DIR,
        env: { ...process.env, MIGRATE_DATABASE_URL: migrateUrl },
        encoding: "utf8",
      });
    const asMigrator = status(urls.owner);
    expect(asMigrator.status, asMigrator.stderr).toBe(0);
    expect(asMigrator.stdout).toMatch(/up to date/i);
    const asApp = status(urls.app);
    expect(asApp.status).not.toBe(0);
  });
});

describe("the bootstrap role (dp_iam_bootstrap) holds only what the bootstrap needs", () => {
  const forbidden: [string, string][] = [
    ["update a user", `UPDATE "User" SET "displayName" = 'x'`],
    ["delete a role assignment", `DELETE FROM "RoleAssignment"`],
    ["revoke a role assignment", `UPDATE "RoleAssignment" SET "revokedAt" = now()`],
    ["read memberships", `SELECT count(*) FROM "Membership"`],
    ["write a module configuration", `DELETE FROM "ModuleConfiguration"`],
    ["update an audit event", `UPDATE "AuditEvent" SET reason = 'x'`],
    ["write the catalogue", `DELETE FROM "RolePermission"`],
    ["read the migration history", `SELECT count(*) FROM _prisma_migrations`],
    ["create a table", `CREATE TABLE dp_g0_b_${run} (id int)`],
    ["switch to the owner", `SET ROLE dp_owner`],
    ["switch to the API role", `SET ROLE dp_app`],
  ];
  for (const [what, sql] of forbidden) {
    it(`cannot ${what}`, async () => {
      await expect(boot.$executeRawUnsafe(sql)).rejects.toThrow(DENIED);
    });
  }
});

describe("SECURITY DEFINER and SECURITY INVOKER (basis for ADR-013 K-NG4)", () => {
  beforeAll(async () => {
    const s = PROBE_SCHEMA;
    for (const sql of [
      `CREATE SCHEMA ${s}`,
      `CREATE FUNCTION ${s}.definer_whoami() RETURNS text LANGUAGE sql SECURITY DEFINER
         SET search_path = pg_catalog AS 'SELECT current_user::text'`,
      `CREATE FUNCTION ${s}.invoker_whoami() RETURNS text LANGUAGE sql SECURITY INVOKER
         SET search_path = pg_catalog AS 'SELECT current_user::text'`,
      `ALTER FUNCTION ${s}.definer_whoami() OWNER TO dp_iam_system`,
      `ALTER FUNCTION ${s}.invoker_whoami() OWNER TO dp_iam_system`,
      `REVOKE ALL ON FUNCTION ${s}.definer_whoami(), ${s}.invoker_whoami() FROM PUBLIC`,
      `GRANT USAGE ON SCHEMA ${s} TO dp_app, dp_iam_bootstrap`,
      `GRANT EXECUTE ON FUNCTION ${s}.definer_whoami(), ${s}.invoker_whoami() TO dp_app`,
    ]) {
      await su.$executeRawUnsafe(sql);
    }
  });

  it("runs a SECURITY DEFINER function as its owner, then returns to the caller", async () => {
    const rows = await app.$queryRawUnsafe<{ inside: string; after: string }[]>(
      `SELECT ${PROBE_SCHEMA}.definer_whoami() AS inside, current_user::text AS after`,
    );
    expect(rows[0]).toEqual({ inside: "dp_iam_system", after: "dp_app" });
  });

  it("runs a SECURITY INVOKER function as the caller", async () => {
    const rows = await app.$queryRawUnsafe<{ inside: string }[]>(
      `SELECT ${PROBE_SCHEMA}.invoker_whoami() AS inside`,
    );
    expect(rows[0]?.inside).toBe("dp_app");
  });

  it("lets only granted roles execute it", async () => {
    await expect(boot.$queryRawUnsafe(`SELECT ${PROBE_SCHEMA}.definer_whoami()`)).rejects.toThrow(
      DENIED,
    );
  });
});

describe("IAM CLI uses only its own credential", () => {
  const cli = (args: string[], env: Record<string, string | undefined>) =>
    spawnSync("node", [path.join(API_DIR, "dist/iam/iam-cli.js"), ...args], {
      cwd: API_DIR,
      env: { PATH: process.env["PATH"], ...env },
      encoding: "utf8",
    });

  it("syncs the catalogue as dp_migrator", () => {
    const res = cli(["sync", "--confirm-database", DB_NAME], { MIGRATE_DATABASE_URL: urls.owner });
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toMatch(/"rolePermissionsAdded":0/);
  });

  it("refuses sync with any other credential, including the API's and a superuser's", () => {
    for (const url of [urls.app, urls.su, urls.boot]) {
      const res = cli(["sync", "--confirm-database", DB_NAME], { MIGRATE_DATABASE_URL: url });
      expect(res.status).not.toBe(0);
      expect(res.stderr).toMatch(/refusing: sync must run as dp_migrator/);
    }
    const none = cli(["sync", "--confirm-database", DB_NAME], { DATABASE_URL: urls.owner });
    expect(none.stderr).toMatch(/MIGRATE_DATABASE_URL is not set/);
  });

  it("refuses bootstrap with any credential but dp_iam_bootstrap", () => {
    for (const url of [urls.app, urls.owner, urls.su]) {
      const res = cli(
        ["bootstrap", "--email", `cli.${run}@example.test`, "--confirm-database", DB_NAME],
        {
          IAM_BOOTSTRAP_DATABASE_URL: url,
        },
      );
      expect(res.status).not.toBe(0);
      expect(res.stderr).toMatch(/refusing: bootstrap must run as dp_iam_bootstrap/);
    }
  });
});

// DP-103 (ADR-012B B5, B6): row-level security depends on who may step around it. No role but
// the cluster superuser has BYPASSRLS, the API's role owns nothing, and every SECURITY DEFINER
// function (which runs as dp_owner, the table owner, outside RLS) is on this reviewed list. Only
// two of them read the lead tables, and both return no lead row.
describe("DP-103: what can step around row-level security", () => {
  it("gives BYPASSRLS to no dp_* role and no table to dp_app", async () => {
    const rows = await su.$queryRawUnsafe<{ r: string }[]>(
      `SELECT rolname::text AS r FROM pg_roles WHERE rolbypassrls AND NOT rolsuper ORDER BY 1`,
    );
    expect(rows).toEqual([]);
    const owned = await su.$queryRawUnsafe<{ n: bigint }[]>(
      `SELECT count(*) AS n FROM pg_class WHERE relowner = 'dp_app'::regrole`,
    );
    expect(owned[0]?.n).toBe(0n);
  });

  it("keeps the SECURITY DEFINER functions to a reviewed list, all owned by dp_owner", async () => {
    const rows = await su.$queryRawUnsafe<{ f: string; owner: string; lead: boolean }[]>(
      `SELECT p.proname::text AS f, pg_get_userbyid(p.proowner)::text AS owner,
              p.prosrc ~ '"(Lead|LeadDocumentRequest|LeadContactMessage|DocumentDownloadGrant|LeadDocumentDownload)"' AS lead
       FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef ORDER BY 1`,
    );
    expect(rows).toEqual([
      // DP-288 (ADR-030): the AI tables' permission check (boolean) and a usable key's ciphertext
      // (still encrypted; only while AI is on).
      // DP-290 (ADR-030 D6): the budget engine — cost bounds, the money transitions (the only
      // write path to operations, usage and ledger) and the ledger check. DP-291: the narrow
      // readers of the operation service (task plan, call plan, operation view).
      { f: "ai_actual_cost_micros", owner: "dp_owner", lead: false },
      { f: "ai_call_plan", owner: "dp_owner", lead: false },
      // DP-297 (ADR-030 D10): the database queue — claim, stop signals, cancel, the encrypted
      // 15-minute texts (stored, read by their actor, wiped) and the switch-off trigger.
      { f: "ai_claim", owner: "dp_owner", lead: false },
      { f: "ai_credential_ciphertext", owner: "dp_owner", lead: false },
      { f: "ai_dispatch", owner: "dp_owner", lead: false },
      { f: "ai_enqueue", owner: "dp_owner", lead: false },
      { f: "ai_ledger_mismatches", owner: "dp_owner", lead: false },
      { f: "ai_mark_unknown", owner: "dp_owner", lead: false },
      { f: "ai_module_switched_off", owner: "dp_owner", lead: false },
      { f: "ai_move", owner: "dp_owner", lead: false },
      { f: "ai_operation_view", owner: "dp_owner", lead: false },
      // DP-307: the provider-terms gate (the owner's exclusive lock, the settlement's hold, the
      // internal shared hold + validity check).
      { f: "ai_provider_terms_lock", owner: "dp_owner", lead: false },
      { f: "ai_purge_transient", owner: "dp_owner", lead: false },
      { f: "ai_queue_depth", owner: "dp_owner", lead: false },
      { f: "ai_release", owner: "dp_owner", lead: false },
      { f: "ai_request_cancel", owner: "dp_owner", lead: false },
      { f: "ai_reserve", owner: "dp_owner", lead: false },
      { f: "ai_result_ciphertext", owner: "dp_owner", lead: false },
      { f: "ai_rls_staff_allows", owner: "dp_owner", lead: false },
      { f: "ai_settle", owner: "dp_owner", lead: false },
      { f: "ai_start", owner: "dp_owner", lead: false },
      { f: "ai_stop_signals", owner: "dp_owner", lead: false },
      { f: "ai_store_result", owner: "dp_owner", lead: false },
      { f: "ai_sweep", owner: "dp_owner", lead: false },
      { f: "ai_task_plan", owner: "dp_owner", lead: false },
      { f: "ai_terms_hold", owner: "dp_owner", lead: false },
      { f: "ai_terms_hold_valid", owner: "dp_owner", lead: false },
      { f: "ai_upper_cost_micros", owner: "dp_owner", lead: false },
      // CRM R2 (ADR-032 D17): the calendar integration — consent start/take, connect, settings,
      // tokens, re-consent mark and disconnect of one's own connection (staff session), the
      // session's module sites, the mapping counts, a meeting's mappings and target, the staff's
      // decisions, the mapping upsert (trigger, settings) and the sync worker's claim / tokens /
      // done / fail (the claim names the people of the meeting, from their own details or a live
      // lead; their addresses only with invitations on).
      { f: "calendar_connection_connect", owner: "dp_owner", lead: false },
      { f: "calendar_connection_counts", owner: "dp_owner", lead: false },
      { f: "calendar_connection_disconnect", owner: "dp_owner", lead: false },
      { f: "calendar_connection_reauth", owner: "dp_owner", lead: false },
      { f: "calendar_connection_secret", owner: "dp_owner", lead: false },
      { f: "calendar_connection_settings", owner: "dp_owner", lead: false },
      { f: "calendar_connection_tokens", owner: "dp_owner", lead: false },
      { f: "calendar_link_decide", owner: "dp_owner", lead: false },
      { f: "calendar_link_upsert", owner: "dp_owner", lead: false },
      { f: "calendar_meeting_links", owner: "dp_owner", lead: false },
      { f: "calendar_meeting_target", owner: "dp_owner", lead: false },
      { f: "calendar_oauth_start", owner: "dp_owner", lead: false },
      { f: "calendar_oauth_take", owner: "dp_owner", lead: false },
      { f: "calendar_rls_module_on", owner: "dp_owner", lead: false },
      { f: "calendar_rls_staff_sites", owner: "dp_owner", lead: false },
      { f: "calendar_rls_user_sites", owner: "dp_owner", lead: false },
      { f: "calendar_sync_claim", owner: "dp_owner", lead: true },
      { f: "calendar_sync_done", owner: "dp_owner", lead: false },
      { f: "calendar_sync_fail", owner: "dp_owner", lead: false },
      { f: "calendar_sync_tokens", owner: "dp_owner", lead: false },
      // DP-193: one boolean — may this ACTIVE staff user publish directly on this site.
      { f: "catalog_direct_publish_allowed", owner: "dp_owner", lead: false },
      // DP-173: one boolean about one preview link's session (live, ACTIVE user, review role).
      { f: "catalog_preview_session_allowed", owner: "dp_owner", lead: false },
      // DP-016 (ADR-036 D4): the CMS media reference guard and usage index trigger of "CmsPage" /
      // "CmsPageRevision" (writes "CmsMediaUsage" only; dp_app may only read it).
      { f: "cms_media_usage_sync", owner: "dp_owner", lead: false },
      // CRM R2: the queue trigger of "CrmMeeting" (writes mappings only, AFTER the guard).
      { f: "crm_calendar_meeting_queue", owner: "dp_owner", lead: false },
      // DP-467 (ADR-039 D4): links a member's lead to the one CRM person of the verified e-mail
      // (or creates one), only for the member session of the transaction.
      { f: "crm_member_lead_autolink", owner: "dp_owner", lead: true },
      // CRM-1 (ADR-032): the session's CRM sites, one staff user's owner eligibility and the
      // (site, user) ids of possible account owners.
      { f: "crm_rls_assignable_owners", owner: "dp_owner", lead: false },
      // CRM-2: one boolean — is this lead of a site the session manages live (not anonymised).
      { f: "crm_rls_lead_live", owner: "dp_owner", lead: true },
      { f: "crm_rls_owner_ok", owner: "dp_owner", lead: false },
      { f: "crm_rls_staff_manage_site_ids", owner: "dp_owner", lead: false },
      { f: "crm_rls_staff_read_site_ids", owner: "dp_owner", lead: false },
      // CRM-EMAIL-UX (ADR-032 D26): the e-mail keyring's ciphertexts — listed and rewritten
      // (compare-and-swap) only in the designated system owner's session (email_provider_owner()).
      { f: "email_keyring_inventory", owner: "dp_owner", lead: false },
      { f: "email_keyring_rewrite", owner: "dp_owner", lead: false },
      // CRM-6 (ADR-032 D15): the e-mail integration — consent start/take, connect and disconnect
      // (staff session), the session's module sites and three booleans of the row-level
      // security, and the sync worker's claim / tokens / fail / store (the store matches the
      // other participants' addresses against people, live leads and companies of the site).
      { f: "email_mailbox_connect", owner: "dp_owner", lead: false },
      // EMAIL-SETUP E2 (ADR-032 D21): an IMAP mailbox connected with its checked settings, and
      // one's own IMAP mailbox's still-sealed credentials (changed settings, stored password).
      { f: "email_mailbox_connect_imap", owner: "dp_owner", lead: false },
      { f: "email_mailbox_credentials", owner: "dp_owner", lead: false },
      { f: "email_mailbox_disconnect", owner: "dp_owner", lead: false },
      // CRM R3 (ADR-032 D18): whether a consent granted sending; the author's send — begin and
      // retry (the mailbox's encrypted tokens once), refreshed tokens, the Message-ID known before
      // the send, sent (the copy and its links: the recipients' people by their own or a live
      // lead's address), failed — and the worker's reconciliation of a lost answer.
      { f: "email_mailbox_grant", owner: "dp_owner", lead: false },
      // DP-392 (ADR-032 D25): whether the consent covers the read state (and the changes that
      // waited for it queued again).
      { f: "email_mailbox_grant_read", owner: "dp_owner", lead: false },
      // EMAIL-SETUP E3 (ADR-032 D23): the history period of one's own mailbox before its first
      // run (staff session).
      { f: "email_mailbox_history_window", owner: "dp_owner", lead: false },
      // ADR-032 D27: personal or shared, email_admin:manage on the site only.
      { f: "email_mailbox_set_scope", owner: "dp_owner", lead: false },
      // DP-391 (ADR-032 D24): the caller's own received copies become read (no longer the API's).
      { f: "email_message_mark_read", owner: "dp_owner", lead: false },
      // DP-392: one copy (one of the caller's own mailboxes) read or unread, queued for the
      // provider.
      { f: "email_message_set_read", owner: "dp_owner", lead: false },
      { f: "email_oauth_start", owner: "dp_owner", lead: false },
      { f: "email_oauth_take", owner: "dp_owner", lead: false },
      { f: "email_outbound_begin", owner: "dp_owner", lead: false },
      // DP-381: the content key of the author's send in progress (the reconciliation compares it).
      { f: "email_outbound_content", owner: "dp_owner", lead: false },
      { f: "email_outbound_failed", owner: "dp_owner", lead: false },
      { f: "email_outbound_link", owner: "dp_owner", lead: true },
      { f: "email_outbound_prepared", owner: "dp_owner", lead: false },
      { f: "email_outbound_reconcile", owner: "dp_owner", lead: false },
      { f: "email_outbound_retry", owner: "dp_owner", lead: false },
      { f: "email_outbound_sent", owner: "dp_owner", lead: false },
      { f: "email_outbound_tokens", owner: "dp_owner", lead: false },
      // EMAIL-SETUP E1 (ADR-032 D20): the platform OAuth clients (owner-only writes; the API's
      // read hands out the still-encrypted secret, as email_sync_claim the mailbox tokens).
      { f: "email_provider_credentials", owner: "dp_owner", lead: false },
      { f: "email_provider_owner", owner: "dp_owner", lead: false },
      { f: "email_provider_remove", owner: "dp_owner", lead: false },
      { f: "email_provider_save", owner: "dp_owner", lead: false },
      { f: "email_provider_settings", owner: "dp_owner", lead: false },
      // DP-392: the worker's read changes for the provider (claimed mailbox) and their outcomes.
      { f: "email_read_sync_claim", owner: "dp_owner", lead: false },
      { f: "email_read_sync_done", owner: "dp_owner", lead: false },
      { f: "email_rls_has_confirmed_link", owner: "dp_owner", lead: false },
      { f: "email_rls_in_own_mailbox", owner: "dp_owner", lead: false },
      { f: "email_rls_mailbox_is_mine", owner: "dp_owner", lead: false },
      { f: "email_rls_staff_sites", owner: "dp_owner", lead: false },
      { f: "email_rls_user_sites", owner: "dp_owner", lead: false },
      // DP-391 (ADR-032 D24): the send policy — read without a session (no secret), changed only
      // by the designated system owner (email_provider_owner()).
      { f: "email_send_allow_add", owner: "dp_owner", lead: false },
      { f: "email_send_allow_entries", owner: "dp_owner", lead: false },
      { f: "email_send_allow_remove", owner: "dp_owner", lead: false },
      { f: "email_send_policy_set_mode", owner: "dp_owner", lead: false },
      { f: "email_send_policy_state", owner: "dp_owner", lead: false },
      { f: "email_sync_claim", owner: "dp_owner", lead: false },
      // EMAIL-SETUP E3: the two-stream worker — claim, fail (quota waits apart), the provider ids
      // a mailbox holds, which header-only messages the store could keep (people by their own or
      // a live lead's address; answers provider ids only), and the stream's store.
      { f: "email_sync_claim_stream", owner: "dp_owner", lead: false },
      { f: "email_sync_fail", owner: "dp_owner", lead: false },
      { f: "email_sync_fail_stream", owner: "dp_owner", lead: false },
      { f: "email_sync_known", owner: "dp_owner", lead: false },
      { f: "email_sync_probe", owner: "dp_owner", lead: true },
      { f: "email_sync_store", owner: "dp_owner", lead: true },
      // DP-392: the stream's store, then the provider's read states the page told.
      { f: "email_sync_store_read", owner: "dp_owner", lead: false },
      { f: "email_sync_store_stream", owner: "dp_owner", lead: false },
      { f: "email_sync_tokens", owner: "dp_owner", lead: false },
      { f: "iam_audit_event_protected_stream", owner: "dp_owner", lead: false },
      // DP-125 (ADR-012B part 2): the legacy sweep (K3), /enrol by raw token, the guards that
      // need every assignment (B1), the operator CLI (K1), the session-bound IAM readers.
      { f: "iam_customer_data_approval_has_assignment", owner: "dp_owner", lead: false },
      { f: "iam_customer_data_sweep", owner: "dp_owner", lead: false },
      { f: "iam_enrol_activate_memberships", owner: "dp_owner", lead: false },
      { f: "iam_enrol_password_verified", owner: "dp_owner", lead: false },
      { f: "iam_last_platform_admin_assignment_guard", owner: "dp_owner", lead: false },
      { f: "iam_last_platform_admin_expiry_guard", owner: "dp_owner", lead: false },
      { f: "iam_last_platform_admin_user_guard", owner: "dp_owner", lead: false },
      // DP-287: trigger only — refuses a per-site row of a platform-switched module.
      { f: "iam_module_configuration_platform_guard", owner: "dp_owner", lead: false },
      { f: "iam_operator_admin_state", owner: "dp_owner", lead: false },
      { f: "iam_owner_designation_confirm", owner: "dp_owner", lead: false },
      { f: "iam_owner_designation_start", owner: "dp_owner", lead: false },
      // DP-288: trigger only — an owner-managed role (ai_administrator) needs the owner as grantor.
      { f: "iam_owner_managed_role_guard", owner: "dp_owner", lead: false },
      { f: "iam_owner_recover", owner: "dp_owner", lead: false },
      { f: "iam_reciprocal_grant_guard", owner: "dp_owner", lead: false },
      { f: "iam_rls_admin_target", owner: "dp_owner", lead: false },
      { f: "iam_rls_my_grant_ancestry", owner: "dp_owner", lead: false },
      { f: "iam_rls_platform_admin_count", owner: "dp_owner", lead: false },
      { f: "iam_rls_qualified_admin_count", owner: "dp_owner", lead: false },
      { f: "iam_rls_staff_is_owner", owner: "dp_owner", lead: false },
      { f: "iam_rls_staff_platform", owner: "dp_owner", lead: false },
      { f: "iam_rls_staff_sites", owner: "dp_owner", lead: false },
      { f: "iam_rls_user_open_rows", owner: "dp_owner", lead: false },
      { f: "iam_rls_user_platform", owner: "dp_owner", lead: false },
      { f: "iam_rls_user_sites", owner: "dp_owner", lead: false },
      { f: "iam_system_owner_id", owner: "dp_owner", lead: false },
      // DP-466 (ADR-039 D2): one boolean — is this the ACTIVE, verified member of the session
      // whose verified e-mail is the lead's (the MEMBER request guard and policies).
      { f: "leads_member_channel_ok", owner: "dp_owner", lead: true },
      // DP-221: (site, user) ids of possible notification recipients (lead:manage sessions
      // only); which of given user ids read a site's leads (ids in, ids out).
      { f: "leads_notification_candidates", owner: "dp_owner", lead: false },
      { f: "leads_notification_eligible", owner: "dp_owner", lead: false },
      // Counts only (DP-096 dry-run report); sites only (the staff context).
      { f: "leads_retention_plan", owner: "dp_owner", lead: true },
      // DP-125: (site, user) ids of possible lead assignees.
      { f: "leads_rls_assignable_staff", owner: "dp_owner", lead: false },
      // DP-041: assignability of one staff user, the session's user, sites with lead:manage.
      { f: "leads_rls_assignee_ok", owner: "dp_owner", lead: false },
      { f: "leads_rls_staff_manage_site_ids", owner: "dp_owner", lead: false },
      { f: "leads_rls_staff_site_ids", owner: "dp_owner", lead: false },
      { f: "leads_rls_staff_user_id", owner: "dp_owner", lead: false },
      { f: "leads_rls_user_lead_sites", owner: "dp_owner", lead: false },
      // DP-039 (ADR-037): the sites where the staff session's user reads / decides customer
      // memberships, and their internal permission check (site ids only, no customer table).
      { f: "members_rls_staff_manage_site_ids", owner: "dp_owner", lead: false },
      { f: "members_rls_staff_read_site_ids", owner: "dp_owner", lead: false },
      { f: "members_rls_user_sites", owner: "dp_owner", lead: false },
      // DP-404 (ADR-034): the notification center — the maker (no EXECUTE for anyone), the
      // triggers on the source records (they make the notifications of real events only) and the
      // scheduled reminder round (dp_app, the worker).
      { f: "notification_emit", owner: "dp_owner", lead: false },
      { f: "notification_on_account_owner", owner: "dp_owner", lead: false },
      { f: "notification_on_connection", owner: "dp_owner", lead: false },
      { f: "notification_on_lead_added", owner: "dp_owner", lead: false },
      { f: "notification_on_lead_assigned", owner: "dp_owner", lead: false },
      { f: "notification_on_mailbox_message", owner: "dp_owner", lead: false },
      { f: "notification_on_meeting", owner: "dp_owner", lead: false },
      { f: "notification_on_switch", owner: "dp_owner", lead: false },
      { f: "notification_on_task", owner: "dp_owner", lead: false },
      { f: "notification_reminders_run", owner: "dp_owner", lead: false },
      // DP-287 (ADR-030 D1, D2): the platform-module switch as booleans and keys; the hold and
      // the owner's switch lock (advisory locks, no data).
      { f: "platform_module_enabled", owner: "dp_owner", lead: false },
      { f: "platform_module_hold_enabled", owner: "dp_owner", lead: false },
      { f: "platform_module_switch_lock", owner: "dp_owner", lead: false },
      { f: "platform_modules_enabled", owner: "dp_owner", lead: false },
      // ML-1 (DP-073): trigger only — a new site's default language row (no EXECUTE for anyone).
      // NL-1 (DP-431): the deferred SiteLocale check runs as its owner (the API switches `public`).
      { f: "site_locale_consistent", owner: "dp_owner", lead: false },
      { f: "site_locale_default_row", owner: "dp_owner", lead: false },
    ]);
    // Every one pins its search_path (no shadowing through a schema the caller controls).
    const unpinned = await su.$queryRawUnsafe<{ f: string }[]>(
      `SELECT proname::text AS f FROM pg_proc
       WHERE pronamespace = 'public'::regnamespace AND prosecdef
         AND NOT EXISTS (SELECT 1 FROM unnest(proconfig) c WHERE c LIKE 'search_path=%')`,
    );
    expect(unpinned).toEqual([]);
  });

  it("lets only dp_app set the lead context and only dp_app/retention run the plan", async () => {
    const rows = await su.$queryRawUnsafe<{ f: string; who: string }[]>(
      `SELECT p.proname::text AS f,
              string_agg(r.rolname, ',' ORDER BY r.rolname) FILTER (
                WHERE has_function_privilege(r.oid, p.oid, 'EXECUTE')) AS who
       FROM pg_proc p CROSS JOIN pg_roles r
       WHERE p.pronamespace = 'public'::regnamespace AND p.proname ~ '^leads_(rls_|retention_plan)'
         AND r.rolname IN ('dp_app', 'dp_iam_bootstrap', 'dp_iam_system', 'dp_lead_retention',
                           'dp_migrator')
       GROUP BY p.proname ORDER BY 1`,
    );
    const app = "dp_app";
    expect(rows).toEqual([
      { f: "leads_retention_plan", who: "dp_app,dp_lead_retention" },
      { f: "leads_rls_assignable_staff", who: app },
      { f: "leads_rls_assignee_ok", who: app },
      { f: "leads_rls_context_live", who: app },
      { f: "leads_rls_public_email", who: app },
      { f: "leads_rls_public_grant_hash", who: app },
      { f: "leads_rls_public_site_id", who: app },
      { f: "leads_rls_set_public_context", who: app },
      { f: "leads_rls_set_staff_context", who: app },
      { f: "leads_rls_staff_manage_site_ids", who: app },
      { f: "leads_rls_staff_site_ids", who: app },
      { f: "leads_rls_staff_user_id", who: app },
      // Internal (DP-041): only the SECURITY DEFINER functions above call it.
      { f: "leads_rls_user_lead_sites", who: null },
    ]);
  });
  it("DP-039: grants EXECUTE on the member context functions to dp_app only", async () => {
    const rows = await su.$queryRawUnsafe<{ f: string; who: string | null }[]>(
      `SELECT p.proname::text AS f,
              string_agg(r.rolname, ',' ORDER BY r.rolname) FILTER (
                WHERE has_function_privilege(r.oid, p.oid, 'EXECUTE')) AS who
       FROM pg_proc p CROSS JOIN pg_roles r
       WHERE p.pronamespace = 'public'::regnamespace
         AND p.proname ~ '^members_rls_'
         AND r.rolname IN ('dp_app', 'dp_iam_bootstrap', 'dp_iam_system', 'dp_lead_retention',
                           'dp_migrator')
       GROUP BY p.proname ORDER BY 1`,
    );
    const app = "dp_app";
    expect(rows).toEqual([
      { f: "members_rls_context_live", who: app },
      { f: "members_rls_member_session", who: app },
      { f: "members_rls_member_site_id", who: app },
      { f: "members_rls_member_user_id", who: app },
      { f: "members_rls_no_staff_context", who: app },
      { f: "members_rls_public_site_id", who: app },
      { f: "members_rls_public_user_id", who: app },
      { f: "members_rls_set_member_context", who: app },
      { f: "members_rls_set_public_context", who: app },
      { f: "members_rls_staff_manage_site_ids", who: app },
      { f: "members_rls_staff_read_site_ids", who: app },
      // Internal: only the SECURITY DEFINER functions above call it.
      { f: "members_rls_user_sites", who: null },
    ]);
  });

  it("DP-125: grants EXECUTE on the IAM row-level security functions to no one but their callers", async () => {
    const rows = await su.$queryRawUnsafe<{ f: string; who: string | null }[]>(
      `SELECT p.proname::text AS f,
              string_agg(r.rolname, ',' ORDER BY r.rolname) FILTER (
                WHERE has_function_privilege(r.oid, p.oid, 'EXECUTE')) AS who
       FROM pg_proc p CROSS JOIN pg_roles r
       WHERE p.pronamespace = 'public'::regnamespace
         AND (p.proname ~ '^iam_(rls_|operator_|enrol_|customer_data_sweep|audit_time_ok)'
              OR p.proname IN ('iam_customer_data_approval_has_assignment',
                               'iam_last_platform_admin_assignment_guard',
                               'iam_last_platform_admin_user_guard',
                               'iam_last_platform_admin_expiry_guard', 'iam_reciprocal_grant_guard'))
         AND r.rolname IN ('dp_app', 'dp_iam_bootstrap', 'dp_iam_system', 'dp_lead_retention',
                           'dp_migrator')
       GROUP BY p.proname ORDER BY 1`,
    );
    const app = "dp_app";
    expect(rows).toEqual([
      { f: "iam_audit_time_ok", who: "dp_app,dp_iam_bootstrap,dp_lead_retention" },
      { f: "iam_customer_data_approval_has_assignment", who: null },
      { f: "iam_customer_data_sweep", who: app },
      { f: "iam_enrol_activate_memberships", who: app },
      { f: "iam_enrol_password_verified", who: app },
      // Trigger functions: never called directly, by anyone.
      { f: "iam_last_platform_admin_assignment_guard", who: null },
      { f: "iam_last_platform_admin_expiry_guard", who: null },
      { f: "iam_last_platform_admin_user_guard", who: null },
      { f: "iam_operator_admin_state", who: app },
      { f: "iam_reciprocal_grant_guard", who: null },
      { f: "iam_rls_admin_target", who: app },
      { f: "iam_rls_my_grant_ancestry", who: app },
      // Internal: only the SECURITY DEFINER functions call them.
      { f: "iam_rls_permission_set", who: null },
      { f: "iam_rls_platform_admin_count", who: app },
      { f: "iam_rls_qualified_admin_count", who: app },
      { f: "iam_rls_staff_is_owner", who: app },
      { f: "iam_rls_staff_platform", who: app },
      { f: "iam_rls_staff_sites", who: app },
      { f: "iam_rls_user_open_rows", who: app },
      { f: "iam_rls_user_platform", who: null },
      { f: "iam_rls_user_sites", who: null },
    ]);
  });

  it("DP-287: grants EXECUTE on the platform-module functions to their callers only", async () => {
    const rows = await su.$queryRawUnsafe<{ f: string; who: string | null }[]>(
      `SELECT p.proname::text AS f,
              string_agg(r.rolname, ',' ORDER BY r.rolname) FILTER (
                WHERE has_function_privilege(r.oid, p.oid, 'EXECUTE')) AS who
       FROM pg_proc p CROSS JOIN pg_roles r
       WHERE p.pronamespace = 'public'::regnamespace
         AND (p.proname ~ '^platform_module' OR p.proname IN (
              'iam_module_configuration_platform_guard', 'iam_owner_only_permission_keys',
              'iam_role_permission_owner_only_guard', 'platform_module_state_guard',
              'platform_module_state_no_truncate'))
         AND r.rolname IN ('dp_app', 'dp_iam_bootstrap', 'dp_iam_system', 'dp_lead_retention',
                           'dp_migrator')
       GROUP BY p.proname ORDER BY 1`,
    );
    const byName = Object.fromEntries(rows.map((r) => [r.f, r.who]));
    expect(byName).toEqual({
      iam_module_configuration_platform_guard: null,
      // IMMUTABLE list of the owner-only permissions; PUBLIC as every plain function.
      iam_owner_only_permission_keys:
        "dp_app,dp_iam_bootstrap,dp_iam_system,dp_lead_retention,dp_migrator",
      iam_role_permission_owner_only_guard:
        "dp_app,dp_iam_bootstrap,dp_iam_system,dp_lead_retention,dp_migrator",
      platform_module_enabled: "dp_app",
      platform_module_hold_enabled: "dp_app",
      platform_module_state_guard:
        "dp_app,dp_iam_bootstrap,dp_iam_system,dp_lead_retention,dp_migrator",
      platform_module_state_no_truncate:
        "dp_app,dp_iam_bootstrap,dp_iam_system,dp_lead_retention,dp_migrator",
      platform_module_switch_lock: "dp_app",
      platform_modules_enabled: "dp_app,dp_iam_bootstrap",
    });
    const rls = await su.$queryRawUnsafe<{ rls: boolean; force: boolean }[]>(
      `SELECT relrowsecurity AS rls, relforcerowsecurity AS force FROM pg_class
       WHERE relnamespace = 'public'::regnamespace AND relname = 'PlatformModuleState'`,
    );
    expect(rls).toEqual([{ rls: true, force: false }]);
    const privileges = await su.$queryRawUnsafe<{ p: string }[]>(
      `SELECT privilege_type::text AS p FROM information_schema.role_table_grants
       WHERE grantee = 'dp_app' AND table_name = 'PlatformModuleState' ORDER BY 1`,
    );
    // Rows come from migrations only; the owner changes them (row-level security); nobody
    // inserts, deletes or truncates.
    expect(privileges.map((r) => r.p)).toEqual(["SELECT", "UPDATE"]);
  });

  it("CRM-1: keeps CrmCompany behind row-level security, without DELETE, its functions for dp_app only", async () => {
    const rls = await su.$queryRawUnsafe<{ rls: boolean; force: boolean }[]>(
      `SELECT relrowsecurity AS rls, relforcerowsecurity AS force FROM pg_class
       WHERE relnamespace = 'public'::regnamespace AND relname = 'CrmCompany'`,
    );
    expect(rls).toEqual([{ rls: true, force: false }]);
    const privileges = await su.$queryRawUnsafe<{ who: string; p: string }[]>(
      `SELECT grantee::text AS who, string_agg(privilege_type, ',' ORDER BY privilege_type) AS p
       FROM information_schema.role_table_grants
       WHERE table_name = 'CrmCompany' AND grantee IN ('dp_app', 'dp_iam_bootstrap',
             'dp_iam_system', 'dp_lead_retention', 'dp_migrator')
       GROUP BY grantee ORDER BY 1`,
    );
    // A company is never deleted; retention and the IAM roles do not touch it.
    expect(privileges).toEqual([{ who: "dp_app", p: "INSERT,SELECT,UPDATE" }]);
    const policies = await su.$queryRawUnsafe<{ name: string; cmd: string; roles: string }[]>(
      `SELECT policyname::text AS name, cmd::text AS cmd, array_to_string(roles, ',') AS roles
       FROM pg_policies WHERE tablename = 'CrmCompany' ORDER BY 1`,
    );
    expect(policies).toEqual([
      { name: "crm_company_staff_insert", cmd: "INSERT", roles: "dp_app" },
      { name: "crm_company_staff_read", cmd: "SELECT", roles: "dp_app" },
      { name: "crm_company_staff_update", cmd: "UPDATE", roles: "dp_app" },
    ]);
    const exec = await su.$queryRawUnsafe<{ f: string; who: string | null }[]>(
      `SELECT p.proname::text AS f,
              string_agg(r.rolname, ',' ORDER BY r.rolname) FILTER (
                WHERE has_function_privilege(r.oid, p.oid, 'EXECUTE')) AS who
       FROM pg_proc p CROSS JOIN pg_roles r
       WHERE p.pronamespace = 'public'::regnamespace AND p.proname ~ '^crm_rls_'
         AND r.rolname IN ('dp_app', 'dp_iam_bootstrap', 'dp_iam_system', 'dp_lead_retention',
                           'dp_migrator')
       GROUP BY p.proname ORDER BY 1`,
    );
    expect(exec).toEqual([
      { f: "crm_rls_assignable_owners", who: "dp_app" },
      { f: "crm_rls_lead_live", who: "dp_app" },
      { f: "crm_rls_owner_ok", who: "dp_app" },
      { f: "crm_rls_staff_manage_site_ids", who: "dp_app" },
      { f: "crm_rls_staff_read_site_ids", who: "dp_app" },
    ]);
    // Without a session context dp_app sees no company and cannot create one (fail closed).
    await expect(
      app.$queryRawUnsafe(`SELECT count(*)::int AS n FROM "CrmCompany"`),
    ).resolves.toEqual([{ n: 0 }]);
  });

  it("CRM-2: keeps people, links and history behind row-level security; no delete of people, history append-only", async () => {
    const rls = await su.$queryRawUnsafe<{ t: string; rls: boolean; force: boolean }[]>(
      `SELECT relname::text AS t, relrowsecurity AS rls, relforcerowsecurity AS force FROM pg_class
       WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'
         AND relname IN ('CrmPerson', 'CrmPersonLead', 'CrmActivity') ORDER BY 1`,
    );
    expect(rls).toEqual([
      { t: "CrmActivity", rls: true, force: false },
      { t: "CrmPerson", rls: true, force: false },
      { t: "CrmPersonLead", rls: true, force: false },
    ]);
    const privileges = await su.$queryRawUnsafe<{ t: string; who: string; p: string }[]>(
      `SELECT table_name::text AS t, grantee::text AS who,
              string_agg(privilege_type, ',' ORDER BY privilege_type) AS p
       FROM information_schema.role_table_grants
       WHERE table_name IN ('CrmPerson', 'CrmPersonLead', 'CrmActivity')
         AND grantee IN ('dp_app', 'dp_iam_bootstrap', 'dp_iam_system', 'dp_lead_retention',
                         'dp_migrator')
       GROUP BY table_name, grantee ORDER BY 1, 2`,
    );
    expect(privileges).toEqual([
      { t: "CrmActivity", who: "dp_app", p: "INSERT,SELECT" },
      { t: "CrmPerson", who: "dp_app", p: "INSERT,SELECT,UPDATE" },
      // DP-343: retention reads people and links and clears a person's own details (columns).
      { t: "CrmPerson", who: "dp_lead_retention", p: "SELECT" },
      { t: "CrmPersonLead", who: "dp_app", p: "DELETE,INSERT,SELECT,UPDATE" },
      { t: "CrmPersonLead", who: "dp_lead_retention", p: "SELECT" },
    ]);
    const retentionColumns = await su.$queryRawUnsafe<{ t: string; c: string }[]>(
      `SELECT table_name::text AS t, column_name::text AS c FROM information_schema.column_privileges
       WHERE grantee = 'dp_lead_retention' AND privilege_type = 'UPDATE'
         AND table_name IN ('CrmPerson', 'CrmPersonLead', 'CrmActivity', 'CrmCompany') ORDER BY 1, 2`,
    );
    expect(retentionColumns).toEqual(
      ["description", "email", "firstName", "lastName", "phone", "title"].map((c) => ({
        t: "CrmPerson",
        c,
      })),
    );
    const policies = await su.$queryRawUnsafe<{ t: string; name: string; cmd: string }[]>(
      `SELECT tablename::text AS t, policyname::text AS name, cmd::text AS cmd FROM pg_policies
       WHERE tablename IN ('CrmPerson', 'CrmPersonLead', 'CrmActivity') ORDER BY 1, 2`,
    );
    expect(policies).toEqual([
      { t: "CrmActivity", name: "crm_activity_staff_insert", cmd: "INSERT" },
      { t: "CrmActivity", name: "crm_activity_staff_read", cmd: "SELECT" },
      { t: "CrmPerson", name: "crm_person_retention_read", cmd: "SELECT" },
      { t: "CrmPerson", name: "crm_person_retention_update", cmd: "UPDATE" },
      { t: "CrmPerson", name: "crm_person_staff_insert", cmd: "INSERT" },
      { t: "CrmPerson", name: "crm_person_staff_read", cmd: "SELECT" },
      { t: "CrmPerson", name: "crm_person_staff_update", cmd: "UPDATE" },
      { t: "CrmPersonLead", name: "crm_person_lead_retention_read", cmd: "SELECT" },
      { t: "CrmPersonLead", name: "crm_person_lead_staff_delete", cmd: "DELETE" },
      { t: "CrmPersonLead", name: "crm_person_lead_staff_insert", cmd: "INSERT" },
      { t: "CrmPersonLead", name: "crm_person_lead_staff_read", cmd: "SELECT" },
      { t: "CrmPersonLead", name: "crm_person_lead_staff_update", cmd: "UPDATE" },
    ]);
    for (const t of ["CrmPerson", "CrmPersonLead", "CrmActivity"]) {
      await expect(app.$queryRawUnsafe(`SELECT count(*)::int AS n FROM "${t}"`)).resolves.toEqual([
        { n: 0 },
      ]);
    }
  });

  it("CRM-6: keeps mailboxes, consents, e-mails and links behind row-level security; tokens unselectable, messages written only by functions", async () => {
    const TABLES = [
      "CrmEmailLink",
      "CrmEmailMailboxMessage",
      "CrmEmailMessage",
      "CrmMailbox",
      "CrmMailboxOAuthState",
    ];
    const list = TABLES.map((t) => `'${t}'`).join(", ");
    const rls = await su.$queryRawUnsafe<{ t: string; rls: boolean }[]>(
      `SELECT relname::text AS t, relrowsecurity AS rls FROM pg_class
       WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND relname IN (${list}) ORDER BY 1`,
    );
    expect(rls).toEqual(TABLES.map((t) => ({ t, rls: true })));
    const privileges = await su.$queryRawUnsafe<{ t: string; who: string; p: string }[]>(
      `SELECT table_name::text AS t, grantee::text AS who,
              string_agg(privilege_type, ',' ORDER BY privilege_type) AS p
       FROM information_schema.role_table_grants
       WHERE table_name IN (${list})
         AND grantee IN ('dp_app', 'dp_iam_bootstrap', 'dp_iam_system', 'dp_lead_retention',
                         'dp_migrator')
       GROUP BY table_name, grantee ORDER BY 1, 2`,
    );
    // Retention has no privilege here: DP-340 decides (no period is invented).
    expect(privileges).toEqual([
      { t: "CrmEmailLink", who: "dp_app", p: "DELETE,INSERT,SELECT,UPDATE" },
      { t: "CrmEmailMailboxMessage", who: "dp_app", p: "SELECT" },
      { t: "CrmEmailMessage", who: "dp_app", p: "SELECT" },
    ]);
    const columns = await su.$queryRawUnsafe<{ c: string }[]>(
      `SELECT column_name::text AS c FROM information_schema.column_privileges
       WHERE grantee = 'dp_app' AND table_name = 'CrmMailbox' AND privilege_type = 'SELECT' ORDER BY 1`,
    );
    expect(columns.map((r) => r.c)).not.toContain("tokenCiphertext");
    expect(columns.map((r) => r.c)).not.toContain("syncCursor");
    // EMAIL-SETUP E3: the history position is not the console's either; its progress is.
    expect(columns.map((r) => r.c)).not.toContain("historyCursor");
    expect(columns.map((r) => r.c)).toEqual(
      expect.arrayContaining([
        "historyState",
        "historyProcessed",
        "quotaUntil",
        "lastCurrentSyncAt",
      ]),
    );
    expect(columns.map((r) => r.c)).toContain("address");
    const policies = await su.$queryRawUnsafe<{ t: string; name: string; cmd: string }[]>(
      `SELECT tablename::text AS t, policyname::text AS name, cmd::text AS cmd FROM pg_policies
       WHERE tablename IN (${list}) ORDER BY 1, 2`,
    );
    expect(policies).toEqual([
      { t: "CrmEmailLink", name: "crm_email_link_staff_delete", cmd: "DELETE" },
      { t: "CrmEmailLink", name: "crm_email_link_staff_insert", cmd: "INSERT" },
      { t: "CrmEmailLink", name: "crm_email_link_staff_read", cmd: "SELECT" },
      { t: "CrmEmailLink", name: "crm_email_link_staff_update", cmd: "UPDATE" },
      { t: "CrmEmailMailboxMessage", name: "crm_email_mailbox_message_staff_read", cmd: "SELECT" },
      { t: "CrmEmailMessage", name: "crm_email_message_staff_read", cmd: "SELECT" },
      { t: "CrmMailbox", name: "crm_mailbox_staff_read", cmd: "SELECT" },
    ]);
    const exec = await su.$queryRawUnsafe<{ f: string; who: string | null }[]>(
      `SELECT p.proname::text AS f,
              string_agg(r.rolname, ',' ORDER BY r.rolname) FILTER (
                WHERE has_function_privilege(r.oid, p.oid, 'EXECUTE')) AS who
       FROM pg_proc p CROSS JOIN pg_roles r
       WHERE p.pronamespace = 'public'::regnamespace AND p.proname ~ '^email_' AND p.prosecdef
         AND r.rolname IN ('dp_app', 'dp_iam_bootstrap', 'dp_iam_system', 'dp_lead_retention',
                           'dp_migrator')
       GROUP BY p.proname ORDER BY 1`,
    );
    // email_rls_user_sites (any user's sites) and, CRM R3, email_outbound_link (the links of a
    // sent copy) are internal: dp_app reaches them only through the functions that hold the checks.
    // EMAIL-SETUP E1: email_provider_owner (is the session's user the system owner) likewise.
    // EMAIL-SETUP E3 (ADR-032 D23): the single-stream worker entry points are no longer the
    // API's (the stream functions call email_sync_store themselves), so nothing bypasses the
    // stream bookkeeping or a quota wait. DP-392 (ADR-032 D25): DP-391's email_message_mark_read
    // (every own copy at once) is no longer the API's either (one copy: email_message_set_read).
    const INTERNAL = [
      "email_message_mark_read",
      "email_outbound_link",
      "email_provider_owner",
      "email_rls_user_sites",
      "email_sync_claim",
      "email_sync_fail",
      "email_sync_store",
    ];
    for (const f of INTERNAL) expect(exec.find((e) => e.f === f)?.who ?? null, f).toBeNull();
    expect(exec.filter((e) => !INTERNAL.includes(e.f)).every((e) => e.who === "dp_app")).toBe(true);
    // Without a session context dp_app sees nothing (fail closed) and cannot read a token.
    for (const t of ["CrmEmailMessage", "CrmEmailMailboxMessage", "CrmEmailLink"]) {
      await expect(app.$queryRawUnsafe(`SELECT count(*)::int AS n FROM "${t}"`)).resolves.toEqual([
        { n: 0 },
      ]);
    }
    await expect(
      app.$queryRawUnsafe(`SELECT "tokenCiphertext" FROM "CrmMailbox"`),
    ).rejects.toThrow();
    await expect(
      app.$queryRawUnsafe(`SELECT count(*) FROM "CrmMailboxOAuthState"`),
    ).rejects.toThrow();
  });

  it("CRM R3: keeps sends behind row-level security (author only), written only by functions; the send scope readable, the helpers internal", async () => {
    const rls = await su.$queryRawUnsafe<{ rls: boolean }[]>(
      `SELECT relrowsecurity AS rls FROM pg_class
       WHERE relnamespace = 'public'::regnamespace AND relname = 'CrmEmailOutbound'`,
    );
    expect(rls).toEqual([{ rls: true }]);
    const privileges = await su.$queryRawUnsafe<{ who: string; p: string }[]>(
      `SELECT grantee::text AS who, string_agg(privilege_type, ',' ORDER BY privilege_type) AS p
       FROM information_schema.role_table_grants
       WHERE table_name = 'CrmEmailOutbound'
         AND grantee IN ('dp_app', 'dp_iam_bootstrap', 'dp_iam_system', 'dp_lead_retention',
                         'dp_migrator')
       GROUP BY grantee ORDER BY 1`,
    );
    expect(privileges).toEqual([{ who: "dp_app", p: "SELECT" }]);
    const policies = await su.$queryRawUnsafe<{ name: string; cmd: string }[]>(
      `SELECT policyname::text AS name, cmd::text AS cmd FROM pg_policies
       WHERE tablename = 'CrmEmailOutbound' ORDER BY 1`,
    );
    expect(policies).toEqual([{ name: "crm_email_outbound_author_read", cmd: "SELECT" }]);
    const columns = await su.$queryRawUnsafe<{ c: string }[]>(
      `SELECT column_name::text AS c FROM information_schema.column_privileges
       WHERE grantee = 'dp_app' AND table_name = 'CrmMailbox' AND privilege_type = 'SELECT' ORDER BY 1`,
    );
    expect(columns.map((r) => r.c)).toContain("sendScope");
    expect(columns.map((r) => r.c)).not.toContain("tokenCiphertext");
    // The address check and the link helper are not callable by the API role.
    for (const f of ["email_outbound_addresses_ok(text[])", "email_outbound_link(uuid, uuid)"]) {
      const r = await su.$queryRawUnsafe<{ ok: boolean }[]>(
        `SELECT has_function_privilege('dp_app', '${f}', 'EXECUTE') AS ok`,
      );
      expect(r, f).toEqual([{ ok: false }]);
    }
    // Without a session context dp_app sees no send and starts none.
    await expect(
      app.$queryRawUnsafe(`SELECT count(*)::int AS n FROM "CrmEmailOutbound"`),
    ).resolves.toEqual([{ n: 0 }]);
    await expect(
      app.$queryRawUnsafe(
        `INSERT INTO "CrmEmailOutbound" ("id", "siteId", "mailboxId", "ownerUserId", "clientKey",
           "toAddresses", "ccAddresses", "subject", "bodyText")
         VALUES (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
           gen_random_uuid(), '{a@b.c}', '{}', 's', 't')`,
      ),
    ).rejects.toThrow(/permission denied/);
    const begun = await app.$queryRawUnsafe<{ outcome: string }[]>(
      `SELECT outcome FROM email_outbound_begin(gen_random_uuid(), gen_random_uuid(),
         gen_random_uuid(), '{a@b.example}', '{}', 's', 't', NULL, NULL, NULL)`,
    );
    expect(begun).toEqual([{ outcome: "refused" }]);
  });

  it("CRM R1: keeps meetings and their people behind row-level security; no delete of meetings, people added or removed only", async () => {
    const TABLES = ["CrmMeeting", "CrmMeetingPerson"];
    const list = TABLES.map((t) => `'${t}'`).join(", ");
    const rls = await su.$queryRawUnsafe<{ t: string; rls: boolean; force: boolean }[]>(
      `SELECT relname::text AS t, relrowsecurity AS rls, relforcerowsecurity AS force FROM pg_class
       WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND relname IN (${list}) ORDER BY 1`,
    );
    expect(rls).toEqual(TABLES.map((t) => ({ t, rls: true, force: false })));
    const privileges = await su.$queryRawUnsafe<{ t: string; who: string; p: string }[]>(
      `SELECT table_name::text AS t, grantee::text AS who,
              string_agg(privilege_type, ',' ORDER BY privilege_type) AS p
       FROM information_schema.role_table_grants
       WHERE table_name IN (${list})
         AND grantee IN ('dp_app', 'dp_iam_bootstrap', 'dp_iam_system', 'dp_lead_retention',
                         'dp_migrator')
       GROUP BY table_name, grantee ORDER BY 1, 2`,
    );
    expect(privileges).toEqual([
      { t: "CrmMeeting", who: "dp_app", p: "INSERT,SELECT,UPDATE" },
      { t: "CrmMeetingPerson", who: "dp_app", p: "DELETE,INSERT,SELECT" },
    ]);
    const policies = await su.$queryRawUnsafe<{ t: string; name: string; cmd: string }[]>(
      `SELECT tablename::text AS t, policyname::text AS name, cmd::text AS cmd FROM pg_policies
       WHERE tablename IN (${list}) ORDER BY 1, 2`,
    );
    expect(policies).toEqual([
      { t: "CrmMeeting", name: "crm_meeting_staff_insert", cmd: "INSERT" },
      { t: "CrmMeeting", name: "crm_meeting_staff_read", cmd: "SELECT" },
      { t: "CrmMeeting", name: "crm_meeting_staff_update", cmd: "UPDATE" },
      { t: "CrmMeetingPerson", name: "crm_meeting_person_staff_delete", cmd: "DELETE" },
      { t: "CrmMeetingPerson", name: "crm_meeting_person_staff_insert", cmd: "INSERT" },
      { t: "CrmMeetingPerson", name: "crm_meeting_person_staff_read", cmd: "SELECT" },
    ]);
    // Without a session context dp_app sees nothing (fail closed).
    for (const t of TABLES) {
      await expect(app.$queryRawUnsafe(`SELECT count(*)::int AS n FROM "${t}"`)).resolves.toEqual([
        { n: 0 },
      ]);
    }
  });

  it("CRM R4: keeps tasks and reminders behind row-level security; no delete of tasks, reminders only one's own, no new SECURITY DEFINER function", async () => {
    const TABLES = ["CrmNotification", "CrmTask"];
    const list = TABLES.map((t) => `'${t}'`).join(", ");
    const rls = await su.$queryRawUnsafe<{ t: string; rls: boolean; force: boolean }[]>(
      `SELECT relname::text AS t, relrowsecurity AS rls, relforcerowsecurity AS force FROM pg_class
       WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND relname IN (${list}) ORDER BY 1`,
    );
    expect(rls).toEqual(TABLES.map((t) => ({ t, rls: true, force: false })));
    const privileges = await su.$queryRawUnsafe<{ t: string; who: string; p: string }[]>(
      `SELECT table_name::text AS t, grantee::text AS who,
              string_agg(privilege_type, ',' ORDER BY privilege_type) AS p
       FROM information_schema.role_table_grants
       WHERE table_name IN (${list})
         AND grantee IN ('dp_app', 'dp_iam_bootstrap', 'dp_iam_system', 'dp_lead_retention',
                         'dp_migrator')
       GROUP BY table_name, grantee ORDER BY 1, 2`,
    );
    // Retention has nothing yet (DP-340 decides, as for meetings).
    expect(privileges).toEqual([
      // DP-404: the reminders moved to the notification center; the old table is read only.
      { t: "CrmNotification", who: "dp_app", p: "SELECT" },
      { t: "CrmTask", who: "dp_app", p: "INSERT,SELECT,UPDATE" },
    ]);
    const policies = await su.$queryRawUnsafe<{ t: string; name: string; cmd: string }[]>(
      `SELECT tablename::text AS t, policyname::text AS name, cmd::text AS cmd FROM pg_policies
       WHERE tablename IN (${list}) ORDER BY 1, 2`,
    );
    expect(policies).toEqual([
      { t: "CrmNotification", name: "crm_notification_own", cmd: "ALL" },
      { t: "CrmTask", name: "crm_task_staff_insert", cmd: "INSERT" },
      { t: "CrmTask", name: "crm_task_staff_read", cmd: "SELECT" },
      { t: "CrmTask", name: "crm_task_staff_update", cmd: "UPDATE" },
    ]);
    // The guards run as the caller (no SECURITY DEFINER), so row-level security applies to them.
    const definer = await su.$queryRawUnsafe<{ f: string; d: boolean }[]>(
      `SELECT proname::text AS f, prosecdef AS d FROM pg_proc
       WHERE pronamespace = 'public'::regnamespace
         AND proname IN ('crm_task_guard', 'crm_notification_guard') ORDER BY 1`,
    );
    expect(definer).toEqual([
      { f: "crm_notification_guard", d: false },
      { f: "crm_task_guard", d: false },
    ]);
    // Without a session context dp_app sees nothing (fail closed).
    for (const t of TABLES) {
      await expect(app.$queryRawUnsafe(`SELECT count(*)::int AS n FROM "${t}"`)).resolves.toEqual([
        { n: 0 },
      ]);
    }
  });

  it("DP-404: notifications made by the database only, read and marked by their recipient; switches their own", async () => {
    const TABLES = ["Notification", "NotificationPreference"];
    const list = TABLES.map((t) => `'${t}'`).join(", ");
    const rls = await su.$queryRawUnsafe<{ t: string; rls: boolean; force: boolean }[]>(
      `SELECT relname::text AS t, relrowsecurity AS rls, relforcerowsecurity AS force FROM pg_class
       WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND relname IN (${list}) ORDER BY 1`,
    );
    expect(rls).toEqual(TABLES.map((t) => ({ t, rls: true, force: false })));
    const privileges = await su.$queryRawUnsafe<{ t: string; who: string; p: string }[]>(
      `SELECT table_name::text AS t, grantee::text AS who,
              string_agg(privilege_type, ',' ORDER BY privilege_type) AS p
       FROM information_schema.role_table_grants
       WHERE table_name IN (${list})
         AND grantee IN ('dp_app', 'dp_iam_bootstrap', 'dp_iam_system', 'dp_lead_retention',
                         'dp_migrator')
       GROUP BY table_name, grantee ORDER BY 1, 2`,
    );
    // Retention has nothing yet (DP-406 decides).
    expect(privileges).toEqual([
      { t: "Notification", who: "dp_app", p: "SELECT,UPDATE" },
      { t: "NotificationPreference", who: "dp_app", p: "INSERT,SELECT,UPDATE" },
    ]);
    const policies = await su.$queryRawUnsafe<{ t: string; name: string; cmd: string }[]>(
      `SELECT tablename::text AS t, policyname::text AS name, cmd::text AS cmd FROM pg_policies
       WHERE tablename IN (${list}) ORDER BY 1, 2`,
    );
    expect(policies).toEqual([
      { t: "Notification", name: "notification_own_mark", cmd: "UPDATE" },
      { t: "Notification", name: "notification_own_read", cmd: "SELECT" },
      { t: "NotificationPreference", name: "notification_preference_own", cmd: "ALL" },
    ]);
    // Only the reminder round and the e-mail stream mark are callable by dp_app.
    const exec = await su.$queryRawUnsafe<{ f: string; who: string | null }[]>(
      `SELECT p.proname::text AS f,
              string_agg(r.rolname, ',' ORDER BY r.rolname) FILTER (
                WHERE has_function_privilege(r.oid, p.oid, 'EXECUTE')) AS who
       FROM pg_proc p CROSS JOIN pg_roles r
       WHERE p.pronamespace = 'public'::regnamespace AND p.proname ~ '^notification_(emit|on_|reminders_run|email_stream)'
         AND r.rolname IN ('dp_app', 'dp_iam_bootstrap', 'dp_iam_system', 'dp_lead_retention')
       GROUP BY p.proname ORDER BY 1`,
    );
    expect(exec).toEqual([
      { f: "notification_email_stream", who: "dp_app" },
      { f: "notification_emit", who: null },
      { f: "notification_on_account_owner", who: null },
      { f: "notification_on_connection", who: null },
      { f: "notification_on_lead_added", who: null },
      { f: "notification_on_lead_assigned", who: null },
      { f: "notification_on_mailbox_message", who: null },
      { f: "notification_on_meeting", who: null },
      { f: "notification_on_switch", who: null },
      { f: "notification_on_task", who: null },
      { f: "notification_reminders_run", who: "dp_app" },
    ]);
    // The guards run as the caller (no SECURITY DEFINER).
    const definer = await su.$queryRawUnsafe<{ f: string; d: boolean }[]>(
      `SELECT proname::text AS f, prosecdef AS d FROM pg_proc
       WHERE pronamespace = 'public'::regnamespace
         AND proname IN ('notification_guard', 'notification_preference_guard',
                         'notification_email_stream') ORDER BY 1`,
    );
    expect(definer).toEqual([
      { f: "notification_email_stream", d: false },
      { f: "notification_guard", d: false },
      { f: "notification_preference_guard", d: false },
    ]);
    // Without a session context dp_app sees nothing (fail closed).
    for (const t of TABLES) {
      await expect(app.$queryRawUnsafe(`SELECT count(*)::int AS n FROM "${t}"`)).resolves.toEqual([
        { n: 0 },
      ]);
    }
  });

  it("DP-415: the quiet periods of the switches are the database's own (no API access), kept by a trigger", async () => {
    const rls = await su.$queryRawUnsafe<{ rls: boolean }[]>(
      `SELECT relrowsecurity AS rls FROM pg_class
       WHERE relnamespace = 'public'::regnamespace AND relname = 'NotificationQuietPeriod'`,
    );
    expect(rls).toEqual([{ rls: true }]);
    const privileges = await su.$queryRawUnsafe<{ who: string; p: string }[]>(
      `SELECT grantee::text AS who, string_agg(privilege_type, ',' ORDER BY privilege_type) AS p
       FROM information_schema.role_table_grants
       WHERE table_name = 'NotificationQuietPeriod'
         AND grantee IN ('dp_app', 'dp_iam_bootstrap', 'dp_iam_system', 'dp_lead_retention')
       GROUP BY grantee ORDER BY 1`,
    );
    expect(privileges).toEqual([]);
    const policies = await su.$queryRawUnsafe<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM pg_policies WHERE tablename = 'NotificationQuietPeriod'`,
    );
    expect(policies).toEqual([{ n: 0 }]);
    await expect(
      app.$queryRawUnsafe(`SELECT count(*) FROM "NotificationQuietPeriod"`),
    ).rejects.toThrow(/permission denied/);
    const exec = await su.$queryRawUnsafe<{ f: string; who: string | null; d: boolean }[]>(
      `SELECT p.proname::text AS f, p.prosecdef AS d,
              string_agg(r.rolname, ',' ORDER BY r.rolname) FILTER (
                WHERE has_function_privilege(r.oid, p.oid, 'EXECUTE')) AS who
       FROM pg_proc p CROSS JOIN pg_roles r
       WHERE p.pronamespace = 'public'::regnamespace
         AND p.proname IN ('notification_on_switch', 'notification_quiet_at')
         AND r.rolname IN ('dp_app', 'dp_iam_bootstrap', 'dp_iam_system', 'dp_lead_retention')
       GROUP BY p.proname, p.prosecdef ORDER BY 1`,
    );
    expect(exec).toEqual([
      { f: "notification_on_switch", d: true, who: null },
      { f: "notification_quiet_at", d: false, who: null },
    ]);
  });

  it("CRM R2: keeps calendar connections, consents and meeting mappings behind row-level security; tokens and leases unselectable, writes only by functions", async () => {
    const TABLES = ["CrmCalendarConnection", "CrmCalendarEventLink", "CrmCalendarOAuthState"];
    const list = TABLES.map((t) => `'${t}'`).join(", ");
    const rls = await su.$queryRawUnsafe<{ t: string; rls: boolean; force: boolean }[]>(
      `SELECT relname::text AS t, relrowsecurity AS rls, relforcerowsecurity AS force FROM pg_class
       WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND relname IN (${list}) ORDER BY 1`,
    );
    expect(rls).toEqual(TABLES.map((t) => ({ t, rls: true, force: false })));
    // No table privilege at all (column SELECT only); retention has none either (DP-340 decides).
    const privileges = await su.$queryRawUnsafe<{ t: string; who: string; p: string }[]>(
      `SELECT table_name::text AS t, grantee::text AS who,
              string_agg(privilege_type, ',' ORDER BY privilege_type) AS p
       FROM information_schema.role_table_grants
       WHERE table_name IN (${list})
         AND grantee IN ('dp_app', 'dp_iam_bootstrap', 'dp_iam_system', 'dp_lead_retention',
                         'dp_migrator')
       GROUP BY table_name, grantee ORDER BY 1, 2`,
    );
    expect(privileges).toEqual([]);
    const columns = await su.$queryRawUnsafe<{ t: string; c: string; p: string }[]>(
      `SELECT table_name::text AS t, column_name::text AS c,
              string_agg(privilege_type, ',' ORDER BY privilege_type) AS p
       FROM information_schema.column_privileges
       WHERE grantee = 'dp_app' AND table_name IN (${list})
       GROUP BY 1, 2 ORDER BY 1, 2`,
    );
    expect(columns.every((r) => r.p === "SELECT")).toBe(true);
    const of = (t: string) => columns.filter((r) => r.t === t).map((r) => r.c);
    expect(of("CrmCalendarConnection")).not.toContain("tokenCiphertext");
    expect(of("CrmCalendarConnection")).toContain("calendarId");
    expect(of("CrmCalendarEventLink")).not.toContain("leaseToken");
    expect(of("CrmCalendarEventLink")).not.toContain("externalEtag");
    expect(of("CrmCalendarEventLink")).not.toContain("externalUrl");
    expect(of("CrmCalendarOAuthState")).toEqual([]);
    const policies = await su.$queryRawUnsafe<{ t: string; name: string; cmd: string }[]>(
      `SELECT tablename::text AS t, policyname::text AS name, cmd::text AS cmd FROM pg_policies
       WHERE tablename IN (${list}) ORDER BY 1, 2`,
    );
    expect(policies).toEqual([
      { t: "CrmCalendarConnection", name: "crm_calendar_connection_staff_read", cmd: "SELECT" },
      { t: "CrmCalendarEventLink", name: "crm_calendar_event_link_staff_read", cmd: "SELECT" },
    ]);
    const exec = await su.$queryRawUnsafe<{ f: string; who: string | null }[]>(
      `SELECT p.proname::text AS f,
              string_agg(r.rolname, ',' ORDER BY r.rolname) FILTER (
                WHERE has_function_privilege(r.oid, p.oid, 'EXECUTE')) AS who
       FROM pg_proc p CROSS JOIN pg_roles r
       WHERE p.pronamespace = 'public'::regnamespace
         AND (p.proname ~ '^calendar_' OR p.proname = 'crm_calendar_meeting_queue') AND p.prosecdef
         AND r.rolname IN ('dp_app', 'dp_iam_bootstrap', 'dp_iam_system', 'dp_lead_retention',
                           'dp_migrator')
       GROUP BY p.proname ORDER BY 1`,
    );
    // Internal: any user's sites, the mapping upsert and the trigger function.
    for (const f of [
      "calendar_rls_user_sites",
      "calendar_link_upsert",
      "crm_calendar_meeting_queue",
    ]) {
      expect(exec.find((e) => e.f === f)?.who ?? null, f).toBeNull();
    }
    expect(
      exec
        .filter(
          (e) =>
            ![
              "calendar_rls_user_sites",
              "calendar_link_upsert",
              "crm_calendar_meeting_queue",
            ].includes(e.f),
        )
        .every((e) => e.who === "dp_app"),
    ).toBe(true);
    expect(exec.length).toBeGreaterThanOrEqual(20);
    // Without a session context dp_app sees nothing and cannot read a token or write anything.
    for (const t of ["CrmCalendarConnection", "CrmCalendarEventLink"]) {
      await expect(app.$queryRawUnsafe(`SELECT count(*)::int AS n FROM "${t}"`)).resolves.toEqual([
        { n: 0 },
      ]);
    }
    await expect(
      app.$queryRawUnsafe(`SELECT "tokenCiphertext" FROM "CrmCalendarConnection"`),
    ).rejects.toThrow();
    await expect(
      app.$queryRawUnsafe(`SELECT count(*) FROM "CrmCalendarOAuthState"`),
    ).rejects.toThrow();
    await expect(
      app.$executeRawUnsafe(`UPDATE "CrmCalendarEventLink" SET "status" = 'SYNCED'`),
    ).rejects.toThrow();
  });

  it("DP-288: keeps the AI tables behind row-level security, without DELETE, the key column unselectable", async () => {
    const rls = await su.$queryRawUnsafe<{ t: string; rls: boolean; force: boolean }[]>(
      `SELECT relname::text AS t, relrowsecurity AS rls, relforcerowsecurity AS force FROM pg_class
       WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND relname LIKE 'Ai%' ORDER BY 1`,
    );
    expect(rls.map((r) => r.t)).toEqual([
      "AiBudget",
      "AiBudgetUsage",
      "AiLedgerEntry",
      "AiModel",
      "AiModelPrice",
      "AiOperation",
      "AiProviderCredential",
      // DP-298 (ADR-031 D6): provider data-processing terms.
      "AiProviderDataTerms",
      "AiProviderSetting",
      "AiReconciliation",
      "AiSettings",
      "AiTaskSetting",
      // DP-297: UNLOGGED, no privilege for dp_app at all (definer functions only).
      "AiTransient",
    ]);
    expect(rls.every((r) => r.rls && !r.force)).toBe(true);
    const grants = await su.$queryRawUnsafe<{ t: string; p: string }[]>(
      `SELECT table_name::text AS t, string_agg(privilege_type, ',' ORDER BY privilege_type) AS p
       FROM information_schema.role_table_grants
       WHERE grantee = 'dp_app' AND table_name LIKE 'Ai%' GROUP BY table_name ORDER BY 1`,
    );
    expect(Object.fromEntries(grants.map((g) => [g.t, g.p]))).toEqual({
      AiBudget: "INSERT,SELECT,UPDATE",
      AiBudgetUsage: "SELECT",
      AiLedgerEntry: "SELECT",
      AiModel: "INSERT,SELECT,UPDATE",
      AiModelPrice: "INSERT,SELECT",
      AiOperation: "SELECT",
      // Table-level: no SELECT (column grants below, without "ciphertext").
      AiProviderCredential: "INSERT,UPDATE",
      // DP-298: append-only terms; a revocation is the one update (trigger).
      AiProviderDataTerms: "INSERT,SELECT,UPDATE",
      AiProviderSetting: "SELECT,UPDATE",
      AiReconciliation: "INSERT,SELECT",
      AiSettings: "SELECT,UPDATE",
      AiTaskSetting: "SELECT,UPDATE",
    });
    const cols = await su.$queryRawUnsafe<{ c: string }[]>(
      `SELECT column_name::text AS c FROM information_schema.column_privileges
       WHERE grantee = 'dp_app' AND table_name = 'AiProviderCredential' AND privilege_type = 'SELECT'`,
    );
    expect(cols.length).toBeGreaterThan(10);
    expect(cols.map((r) => r.c)).not.toContain("ciphertext");
    const exec = await su.$queryRawUnsafe<{ f: string; who: string | null }[]>(
      `SELECT p.proname::text AS f,
              string_agg(r.rolname, ',' ORDER BY r.rolname) FILTER (
                WHERE has_function_privilege(r.oid, p.oid, 'EXECUTE')) AS who
       FROM pg_proc p CROSS JOIN pg_roles r
       WHERE p.pronamespace = 'public'::regnamespace
         AND p.proname IN ('ai_rls_staff_allows', 'ai_credential_ciphertext', 'iam_owner_managed_role_guard')
         AND r.rolname IN ('dp_app', 'dp_iam_bootstrap', 'dp_iam_system', 'dp_lead_retention', 'dp_migrator')
       GROUP BY p.proname ORDER BY 1`,
    );
    expect(exec).toEqual([
      { f: "ai_credential_ciphertext", who: "dp_app" },
      { f: "ai_rls_staff_allows", who: "dp_app" },
      { f: "iam_owner_managed_role_guard", who: null },
    ]);
  });

  it("DP-297: the queue's functions for the API's role only; the switch-off trigger for nobody; no table access", async () => {
    const rows = await su.$queryRawUnsafe<{ f: string; who: string | null }[]>(
      `SELECT p.proname::text AS f,
              string_agg(DISTINCT r.rolname, ',' ORDER BY r.rolname) FILTER (
                WHERE has_function_privilege(r.oid, p.oid, 'EXECUTE')) AS who
       FROM pg_proc p CROSS JOIN pg_roles r
       WHERE p.pronamespace = 'public'::regnamespace
         AND p.proname IN ('ai_enqueue', 'ai_claim', 'ai_dispatch', 'ai_stop_signals', 'ai_request_cancel',
                           'ai_store_result', 'ai_result_ciphertext', 'ai_queue_depth',
                           'ai_purge_transient', 'ai_module_switched_off')
         AND r.rolname IN ('dp_app', 'dp_iam_bootstrap', 'dp_iam_system', 'dp_lead_retention', 'dp_migrator')
       GROUP BY p.proname ORDER BY 1`,
    );
    expect(Object.fromEntries(rows.map((r) => [r.f, r.who]))).toEqual({
      ai_claim: "dp_app",
      ai_dispatch: "dp_app",
      ai_enqueue: "dp_app",
      ai_module_switched_off: null,
      ai_purge_transient: "dp_app",
      ai_queue_depth: "dp_app",
      ai_request_cancel: "dp_app",
      ai_result_ciphertext: "dp_app",
      ai_stop_signals: "dp_app",
      ai_store_result: "dp_app",
    });
    const grants = await su.$queryRawUnsafe<{ who: string }[]>(
      `SELECT DISTINCT grantee::text AS who FROM information_schema.role_table_grants
       WHERE table_name = 'AiTransient' AND grantee LIKE 'dp_%' AND grantee <> 'dp_owner'`,
    );
    expect(grants).toEqual([]);
    const persistence = await su.$queryRawUnsafe<{ p: string }[]>(
      `SELECT relpersistence::text AS p FROM pg_class
       WHERE relnamespace = 'public'::regnamespace AND relname = 'AiTransient'`,
    );
    expect(persistence).toEqual([{ p: "u" }]);
  });

  it("DP-307: the terms gate for the API's role; the internal hold for nobody; one ai_reserve", async () => {
    const rows = await su.$queryRawUnsafe<{ f: string; who: string | null }[]>(
      `SELECT p.proname::text AS f,
              string_agg(DISTINCT r.rolname, ',' ORDER BY r.rolname) FILTER (
                WHERE has_function_privilege(r.oid, p.oid, 'EXECUTE')) AS who
       FROM pg_proc p CROSS JOIN pg_roles r
       WHERE p.pronamespace = 'public'::regnamespace
         AND p.proname IN ('ai_provider_terms_lock', 'ai_terms_hold', 'ai_terms_hold_valid')
         AND r.rolname IN ('dp_app', 'dp_iam_bootstrap', 'dp_iam_system', 'dp_lead_retention', 'dp_migrator')
       GROUP BY p.proname ORDER BY 1`,
    );
    expect(Object.fromEntries(rows.map((r) => [r.f, r.who]))).toEqual({
      ai_provider_terms_lock: "dp_app",
      ai_terms_hold: "dp_app",
      ai_terms_hold_valid: null,
    });
    // The DP-290 signature is gone: a reservation always says whether it carries personal data.
    const sigs = await su.$queryRawUnsafe<{ a: string }[]>(
      `SELECT pg_get_function_identity_arguments(p.oid) AS a FROM pg_proc p
       WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('ai_reserve', 'ai_claim')
       ORDER BY p.proname`,
    );
    expect(sigs.map((r) => r.a)).toEqual([
      "p_instance text, p_lease_sec integer, p_limit integer",
      'p_task "AiTaskType", p_site uuid, p_idempotency text, p_input_digest text, p_est_input integer, p_est_output integer, p_instance text, p_cap_daily bigint, p_cap_monthly bigint, p_personal boolean, p_terms uuid',
    ]);
  });

  it("DP-290: lets the API's role run the engine's transitions, never the internal money mover", async () => {
    const rows = await su.$queryRawUnsafe<{ f: string; who: string | null }[]>(
      `SELECT p.proname::text AS f,
              string_agg(DISTINCT r.rolname, ',' ORDER BY r.rolname) FILTER (
                WHERE has_function_privilege(r.oid, p.oid, 'EXECUTE')) AS who
       FROM pg_proc p CROSS JOIN pg_roles r
       WHERE p.pronamespace = 'public'::regnamespace
         AND p.proname IN ('ai_reserve', 'ai_start', 'ai_settle', 'ai_release', 'ai_mark_unknown',
                           'ai_sweep', 'ai_ledger_mismatches', 'ai_move', 'ai_upper_cost_micros',
                           'ai_actual_cost_micros', 'ai_period_start')
         AND r.rolname IN ('dp_app', 'dp_iam_bootstrap', 'dp_iam_system', 'dp_lead_retention', 'dp_migrator')
       GROUP BY p.proname ORDER BY 1`,
    );
    expect(Object.fromEntries(rows.map((r) => [r.f, r.who]))).toEqual({
      ai_actual_cost_micros: "dp_app",
      ai_ledger_mismatches: "dp_app",
      ai_mark_unknown: "dp_app",
      ai_move: null,
      ai_period_start: "dp_app",
      ai_release: "dp_app",
      ai_reserve: "dp_app",
      ai_settle: "dp_app",
      ai_start: "dp_app",
      ai_sweep: "dp_app",
      ai_upper_cost_micros: "dp_app",
    });
  });

  it("DP-291: lets only the API's role read a task plan, a call plan and an operation view", async () => {
    const rows = await su.$queryRawUnsafe<{ f: string; who: string | null }[]>(
      `SELECT p.proname::text AS f,
              string_agg(DISTINCT r.rolname, ',' ORDER BY r.rolname) FILTER (
                WHERE has_function_privilege(r.oid, p.oid, 'EXECUTE')) AS who
       FROM pg_proc p CROSS JOIN pg_roles r
       WHERE p.pronamespace = 'public'::regnamespace
         AND p.proname IN ('ai_task_plan', 'ai_call_plan', 'ai_operation_view')
         AND r.rolname IN ('dp_app', 'dp_iam_bootstrap', 'dp_iam_system', 'dp_lead_retention', 'dp_migrator')
       GROUP BY p.proname ORDER BY 1`,
    );
    expect(Object.fromEntries(rows.map((r) => [r.f, r.who]))).toEqual({
      ai_call_plan: "dp_app",
      ai_operation_view: "dp_app",
      ai_task_plan: "dp_app",
    });
  });

  it("DP-125: keeps row-level security on the five IAM tables, without FORCE", async () => {
    const rows = await su.$queryRawUnsafe<{ t: string; rls: boolean; force: boolean }[]>(
      `SELECT relname::text AS t, relrowsecurity AS rls, relforcerowsecurity AS force FROM pg_class
       WHERE relnamespace = 'public'::regnamespace AND relname IN ('Membership', 'RoleAssignment',
         'ModuleConfiguration', 'AuditEvent', 'CustomerDataAccessRequest') ORDER BY 1`,
    );
    expect(rows).toEqual(
      [
        "AuditEvent",
        "CustomerDataAccessRequest",
        "Membership",
        "ModuleConfiguration",
        "RoleAssignment",
      ].map((t) => ({ t, rls: true, force: false })),
    );
  });
});
