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
  "gate",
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
      assert.equal(ports.length, 6, "4 tailnet ports + 2 gated ports (DP-517)");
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
  // CRM-EMAIL-UX: e-mail off by default; the operator may set DP_EMAIL_TRANSPORT in .env.staging.
  assert.match(api, /DP_EMAIL_TRANSPORT: \$\{DP_EMAIL_TRANSPORT:-off\}/);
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

test("DP-422/DP-520: the edge certificate is always named by staging.sh, never a silent default", () => {
  const edge = body("edge");
  assert.match(edge, /\$\{STAGING_EDGE_TLS_DIR:\?[^}]*\}:\/tailnet-tls:ro/);
  // DP-520: no fallback to the staging CA when compose runs without staging.sh.
  assert.match(edge, /STAGING_EDGE_CERT_FILE: \$\{STAGING_EDGE_CERT_FILE:\?[^}]*\}/);
  assert.match(edge, /STAGING_EDGE_KEY_FILE: \$\{STAGING_EDGE_KEY_FILE:\?[^}]*\}/);
  const caddy = read("infra/docker/caddy/Caddyfile.staging");
  assert.match(caddy, /tls \{\$STAGING_EDGE_CERT_FILE\} \{\$STAGING_EDGE_KEY_FILE\}/);
  assert.doesNotMatch(caddy, /STAGING_EDGE_(CERT|KEY)_FILE:/);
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
  // DP-520: load_env names the staging CA explicitly in its fallback; nothing is left unset.
  assert.match(
    sh,
    /export STAGING_EDGE_CERT_FILE=\/certs\/edge\.crt STAGING_EDGE_KEY_FILE=\/certs\/edge\.key/,
  );
  assert.doesNotMatch(sh, /unset STAGING_EDGE_CERT_FILE/);
  // Every edge port is verified, the two gated internet ports included.
  assert.match(
    sh,
    /STAGING_LOCAL_PORT_EXT_BV:-18447\}" "\$\{STAGING_LOCAL_PORT_EXT_ADMIN:-18448\}"\n\}/,
  );
  assert.match(sh, /for p in \$\(edge_ports\); do\n    got="\$\(served_fingerprint "\$p"\)"/);
  // Fail closed: an unverified edge while published turns external access off; `external on`
  // publishes nothing before TLS verifies; restart goes through the same guard.
  const guard = sh.slice(
    sh.indexOf("edge_guard() {"),
    sh.indexOf("}\n", sh.indexOf("edge_guard() {")),
  );
  assert.ok(guard.indexOf("funnel_published") < guard.indexOf("cmd_external off"));
  const ext = sh.slice(sh.indexOf("cmd_external() {"));
  const on = ext.slice(ext.indexOf("    on)"), ext.indexOf("    off)"));
  assert.ok(
    on.indexOf("edge_tls_verified") > 0 &&
      on.indexOf("edge_tls_verified") < on.indexOf("funnel --bg"),
  );
  assert.match(sh, /restart\) shift; cmd_restart "\$@" ;;/);
  assert.match(sh, /edge\) edge_recreate ;;/);
  assert.match(sh, /tls-renew: recreating the edge to load it"\n    edge_recreate/);
  // The key never reaches stdout/stderr: tailscale cert output is discarded.
  assert.match(sh, /--key-file "\$d\/edge\.key\.new" "\$STAGING_HOST" >\/dev\/null 2>&1/);
});

test("CRM-EMAIL-UX: DP_EMAIL_* only, the key store on its own volume, the API's only", () => {
  const api = body("api");
  // The DEV_ prefix is the local stack's; staging reads the application's own names.
  assert.doesNotMatch(read("infra/docker/compose.staging.yaml"), /\$\{DEV_/);
  assert.match(api, /DP_EMAIL_ENC_KEYS: \$\{DP_EMAIL_ENC_KEYS:\?/);
  for (const v of [
    "GOOGLE_CLIENT_ID",
    "GOOGLE_CLIENT_SECRET",
    "REDIRECT_BASE_URL",
    "SEND_ALLOWLIST",
  ])
    assert.match(api, new RegExp(`DP_EMAIL_${v}: \\$\\{DP_EMAIL_${v}:-\\}`), v);
  assert.match(api, /DP_EMAIL_KEYRING_DIR: \/run\/dp-secrets\/email/);
  assert.match(api, /- email-keyring:\/run\/dp-secrets\/email/);
  assert.match(api, /- certs:\/certs:ro/);
  for (const s of ["web-bv", "web-corporate", "admin", "edge", "migrate", "iam-sync"])
    assert.doesNotMatch(body(s), /email-keyring/, `${s} must not mount the key store`);
  // The backup copies the key file next to the dump.
  assert.match(read("infra/docker/staging/staging.sh"), /email-keyring\.tar/);
});

test("DP-517: only BV and admin get a gated port, the gate fails closed, Funnel only 443/10000", () => {
  const caddy = read("infra/docker/caddy/Caddyfile.staging");
  const sites = [...caddy.matchAll(/^https:\/\/:(\d+) \{\n([\s\S]*?)^\}/gm)].map((m) => [
    m[1],
    m[2],
  ]);
  const site = (port) => sites.find(([p]) => p === port)?.[1] ?? "";
  assert.deepEqual(
    sites.map(([p]) => p),
    ["8443", "8444", "8445", "8446", "9443", "9445"],
  );
  assert.match(site("9443"), /import gated web-bv:3000 8443 https:\/\/\$1\/$/m);
  assert.match(site("9445"), /import gated admin:3000 8445 https:\/\/\$1:10000\/$/m);
  for (const p of ["8443", "8444", "8445", "8446"]) assert.doesNotMatch(site(p), /gated/, p);
  // Corporate and Mailpit are never behind a gated (internet) port.
  assert.doesNotMatch(caddy, /gated web-corporate|gated mailpit/);
  const snippet = /\(gated\) \{([\s\S]*?)^\}/m.exec(caddy)?.[1] ?? "";
  assert.match(snippet, /forward_auth gate:8080 \{\s*uri \/__gate\/check/);
  assert.match(snippet, /handle \/__gate\/\* \{\s*reverse_proxy gate:8080/);
  assert.match(snippet, /header_up Cookie `[^`]*__Host-dp_gate[^`]*` ""/);
  // Absolute redirects to the tailnet port are moved onto the internet entry (Location only).
  assert.match(
    snippet,
    /header_down Location `\^https:\/\/\(\[\^\/:\]\+\):\{args\[1\]\}\(\/\|\$\)` "\{args\[2\]\}"/,
  );
  for (const p of ["9443", "9445"])
    assert.match(caddy, new RegExp(`servers :${p} \\{[\\s\\S]*?proxy_protocol[\\s\\S]*?tls`), p);

  const gate = body("gate");
  assert.match(gate, /profiles: \[external\]/);
  assert.match(gate, /read_only: true/);
  assert.match(gate, /DP_GATE_PASSWORD_SCRYPT: \$\{DP_GATE_PASSWORD_SCRYPT:-\}/);
  assert.doesNotMatch(gate, /^\s{4}ports:/m);
  assert.match(gate, /- \.\/staging\/gate:\/gate:ro/);
  // DP-535: measured limit, one scrypt check at a time, and no Node process for the health check
  // (each one cost 16–30 MiB inside the gate's limit and caused the exit-137 OOMs at 96m).
  assert.match(gate, /mem_limit: 128m/);
  assert.match(gate, /DP_GATE_VERIFY_CONCURRENCY: "1"/);
  assert.match(gate, /DP_GATE_VERIFY_QUEUE: "\d+"/);
  const health = /healthcheck:\s*\n\s*test:([\s\S]*?)\n\s*interval:/.exec(gate)?.[1] ?? "";
  assert.match(health, /- bash\s*\n\s*- -c\s*\n\s*- ".*\/dev\/tcp\/127\.0\.0\.1\/8080.*\/healthz/);
  assert.doesNotMatch(health, /node/);

  const api = body("api");
  const line = (v) => api.split("\n").find((l) => l.includes(`${v}:`)) ?? "";
  assert.match(line("DP_ALLOWED_ORIGINS_WEB_BV"), /,https:\/\/\$\{STAGING_HOST\}$/);
  assert.match(line("DP_ALLOWED_ORIGINS_ADMIN"), /,https:\/\/\$\{STAGING_HOST\}:10000$/);
  assert.doesNotMatch(
    line("DP_ALLOWED_ORIGINS_WEB_CORPORATE"),
    /10000|\$\{STAGING_HOST\},|\$\{STAGING_HOST\}$/,
  );
  // The tailnet origin stays first (preview and enrolment links use the first one).
  assert.match(
    line("DP_ALLOWED_ORIGINS_WEB_BV"),
    /DP_ALLOWED_ORIGINS_WEB_BV: https:\/\/\$\{STAGING_HOST\}:\$\{STAGING_PORT_BV/,
  );

  const sh = read("infra/docker/staging/staging.sh");
  assert.match(
    sh,
    /EXT_FUNNEL=\("443:\$\{STAGING_LOCAL_PORT_EXT_BV:-18447\}" "10000:\$\{STAGING_LOCAL_PORT_EXT_ADMIN:-18448\}"\)/,
  );
  const code = sh
    .split("\n")
    .filter((l) => !/^\s*#/.test(l))
    .join("\n");
  const funnels = [...code.matchAll(/\$TAILSCALE" funnel [^\n]*/g)].map((m) => m[0]);
  assert.ok(funnels.length > 0);
  for (const f of funnels) assert.doesNotMatch(f, /reset|8443|8444|8445|8446|:22\b/, f);
  // The gate is proven to redirect before anything is published, and off stops it.
  assert.ok(
    sh.indexOf('die "external on: port $p is not gated') <
      sh.indexOf("funnel --bg --yes --proxy-protocol 2"),
  );
  assert.match(sh, /dc --profile external stop gate/);
  // DP-517: the hash ($-separated) is written single-quoted, so neither bash nor Compose expands it.
  assert.match(sh, /printf "DP_GATE_PASSWORD_SCRYPT='%s'\\n" "\$hash"/);
  // The password is generated on the host and never echoed.
  assert.doesNotMatch(code, /echo[^\n]*\$pw\b|log[^\n]*\$pw\b/);
});
