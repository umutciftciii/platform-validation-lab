// STG-1 (DP-417): the staging stack (infra/docker/compose.staging.yaml). Text-based on purpose (no
// YAML dependency), like compose-local.test.mjs; `docker compose config` checks the file is valid.
// These tests pin the rules staging exists for: its own project, loopback-only ports, staging mode
// everywhere, HTTPS to the API, S3 media, captured mail, hard memory limits, no build, no pull.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");
const text = read("infra/docker/compose.staging.yaml");
const code = text
  .split("\n")
  .filter((l) => !/^\s*#/.test(l))
  .join("\n");

function blocks(src) {
  const out = new Map();
  let current = null;
  for (const line of src.split("\n")) {
    const m = /^([a-z][a-z0-9-]*):/.exec(line);
    if (m) {
      current = m[1];
      out.set(current, []);
    } else if (current) out.get(current).push(line);
  }
  return out;
}
function services(lines) {
  const out = new Map();
  let current = null;
  for (const line of lines) {
    const m = /^ {2}([a-z0-9-]+):/.exec(line);
    if (m) {
      current = m[1];
      out.set(current, []);
    } else if (current) out.get(current).push(line);
  }
  return out;
}
const top = blocks(code);
const svc = services(top.get("services") ?? []);
const body = (name) => (svc.get(name) ?? []).join("\n");
const NODE = ["migrate", "iam-sync", "api", "web-bv", "web-corporate", "admin"];
const LONG_RUNNING = [
  "postgres",
  "minio",
  "mailpit",
  "api",
  "web-bv",
  "web-corporate",
  "admin",
  "edge",
];

test("own Compose project and network, nothing shared with other stacks", () => {
  assert.match(code, /^name: dream-petroleum-staging$/m);
  assert.match(top.get("networks").join("\n"), /name: dream-petroleum-staging/);
  assert.doesNotMatch(code, /external:\s*true/, "no external network or volume");
  assert.doesNotMatch(code, /dream-petroleum-platform_/, "never the local stack's volumes");
  for (const s of LONG_RUNNING) {
    const b = body(s);
    if (s !== "api" && !NODE.includes(s)) assert.match(b, /container_name: dream-staging-/, s);
  }
});

test("only the edge publishes ports, and only on loopback", () => {
  for (const [name, lines] of svc) {
    const b = lines.join("\n");
    if (name === "edge") {
      const ports = b.match(/- "([^"]+)"/g) ?? [];
      assert.equal(ports.length, 4);
      for (const p of ports) assert.match(p, /^- "127\.0\.0\.1:/, p);
    } else {
      assert.doesNotMatch(b, /^\s{4}ports:/m, `${name} must not publish a port`);
    }
  }
});

test("every Node service runs the given image in staging mode, never built or pulled", () => {
  const anchor = top.get("x-node-app").join("\n");
  assert.match(anchor, /image: \$\{DP_STAGING_IMAGE:\?/);
  assert.match(anchor, /pull_policy: never/);
  assert.match(anchor, /DP_DEPLOY_ENV: staging/);
  assert.match(anchor, /NODE_EXTRA_CA_CERTS: \/certs\/ca\.crt/);
  assert.doesNotMatch(code, /^\s+build:/m);
  for (const s of NODE) assert.match(body(s), /<<: \*node-app/, s);
  for (const s of ["postgres", "minio", "minio-init", "mailpit", "edge"])
    assert.match(body(s), /pull_policy: never/, s);
});

test("the API serves HTTPS only and the apps reach it over https", () => {
  const api = body("api");
  assert.match(api, /DP_API_REQUIRE_TLS: "true"/);
  assert.match(api, /DP_API_TLS_CERT_FILE: \/certs\/api\.crt/);
  assert.match(api, /https:\/\/localhost:3000\/health/);
  for (const s of ["web-bv", "web-corporate", "admin"])
    assert.match(body(s), /DP_API_URL: https:\/\/api:3000/, s);
  for (const v of [
    "DP_ALLOWED_ORIGINS_ADMIN",
    "DP_ALLOWED_ORIGINS_WEB_BV",
    "DP_ALLOWED_ORIGINS_WEB_CORPORATE",
    "DP_ADMIN_BASE_URL",
  ]) {
    const line = api.split("\n").find((l) => l.includes(`${v}:`));
    assert.ok(line, v);
    assert.doesNotMatch(line, /http:\/\//, `${v} must be https only`);
  }
});

test("media in S3, mail captured over STARTTLS, integrations and AI off", () => {
  const api = body("api");
  assert.match(api, /DP_MEDIA_STORAGE: s3/);
  assert.match(api, /DP_S3_ENDPOINT: http:\/\/minio:9000/);
  assert.match(api, /DP_MAIL_TRANSPORT: smtp/);
  assert.match(api, /DP_SMTP_HOST: mailpit/);
  assert.match(api, /DP_SMTP_SECURITY: starttls/);
  assert.match(api, /DP_EMAIL_TRANSPORT: "off"/);
  assert.match(api, /DP_CALENDAR_TRANSPORT: "off"/);
  // AI off by default; an acceptance run may choose fake (the API refuses live outside local).
  assert.match(api, /DP_AI_TRANSPORT: \$\{DP_AI_TRANSPORT:-off\}/);
  const mp = body("mailpit");
  assert.match(mp, /MP_SMTP_REQUIRE_STARTTLS: "true"/);
  assert.doesNotMatch(mp, /RELAY/i, "Mailpit never relays");
  assert.match(mp, /MP_UI_AUTH:/);
});

test("nothing is indexable", () => {
  for (const s of ["web-bv", "web-corporate"]) assert.match(body(s), /DP_SEO_INDEXING: "off"/, s);
  const caddy = read("infra/docker/caddy/Caddyfile.staging");
  assert.match(caddy, /X-Robots-Tag "noindex/);
  assert.match(caddy, /admin off/);
  assert.match(caddy, /auto_https off/);
});

test("the API starts only after migrations and the IAM sync exited 0", () => {
  const api = body("api");
  assert.match(api, /iam-sync:\s*\n\s*condition: service_completed_successfully/);
  assert.match(body("iam-sync"), /migrate:\s*\n\s*condition: service_completed_successfully/);
  assert.match(body("migrate"), /migrate", "deploy"/);
});

test("every long-running service has a hard memory limit without swap", () => {
  for (const s of LONG_RUNNING) {
    const b = body(s);
    const mem = /mem_limit: (\d+)m/.exec(b);
    const swap = /memswap_limit: (\d+)m/.exec(b);
    assert.ok(mem && swap, `${s} needs mem_limit and memswap_limit`);
    assert.equal(mem[1], swap[1], `${s}: no swap`);
  }
  const total = LONG_RUNNING.reduce((n, s) => n + Number(/mem_limit: (\d+)m/.exec(body(s))[1]), 0);
  assert.ok(total <= 2816, `staging plan ${total} MiB exceeds 2816 MiB`);
});

test("the operator script never deletes volumes or prunes", () => {
  const sh = read("infra/docker/staging/staging.sh");
  const lines = sh
    .split("\n")
    .filter((l) => !/^\s*#/.test(l))
    .join("\n");
  assert.doesNotMatch(lines, /down\s+-v|volume rm|system prune|image prune|builder prune/);
  assert.match(sh, /migration failed: the new API is NOT started/);
  // Deploy order: backup and its restore check come before the migration.
  const i = (s) => sh.indexOf(s);
  assert.ok(i('cmd_backup "pre-deploy') < i('cmd_restore_verify "$bdir"'));
  assert.ok(i('cmd_restore_verify "$bdir"') < i("run --rm -T --no-deps migrate"));
  assert.ok(i("run --rm -T --no-deps migrate") < i("up -d --no-deps api"));
});

test("the secrets template names keys only", () => {
  const ex = read("infra/docker/staging/env.staging.example");
  for (const line of ex.split("\n").filter((l) => /^[A-Z0-9_]+=/.test(l))) {
    assert.match(line, /^[A-Z0-9_]+=$/, `no value allowed: ${line}`);
  }
});

test("DP-422: the edge serves the tailnet certificate read-only, staging CA as fallback", () => {
  const edge = body("edge");
  assert.match(edge, /\$\{STAGING_EDGE_TLS_DIR:\?[^}]*\}:\/tailnet-tls:ro/);
  assert.match(edge, /STAGING_EDGE_CERT_FILE: \$\{STAGING_EDGE_CERT_FILE:-\/certs\/edge\.crt\}/);
  assert.match(edge, /STAGING_EDGE_KEY_FILE: \$\{STAGING_EDGE_KEY_FILE:-\/certs\/edge\.key\}/);
  const caddy = read("infra/docker/caddy/Caddyfile.staging");
  assert.match(
    caddy,
    /tls \{\$STAGING_EDGE_CERT_FILE:\/certs\/edge\.crt\} \{\$STAGING_EDGE_KEY_FILE:\/certs\/edge\.key\}/,
  );
  const sh = read("infra/docker/staging/staging.sh");
  const lines = sh
    .split("\n")
    .filter((l) => !/^\s*#/.test(l))
    .join("\n");
  // TLS is always verified: no insecure curl/wget flags in the operator script.
  assert.doesNotMatch(lines, /curl[^\n]*\s(-k|--insecure)\b/);
  assert.doesNotMatch(lines, /--no-check-certificate/);
  assert.match(sh, /cert --min-validity "\$min"/);
  assert.match(sh, /up -d --no-deps --force-recreate edge/);
  // The key never reaches stdout/stderr: tailscale cert output is discarded.
  assert.match(sh, /--key-file "\$d\/edge\.key\.new" "\$STAGING_HOST" >\/dev\/null 2>&1/);
});
