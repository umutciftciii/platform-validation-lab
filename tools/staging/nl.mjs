// NL-1 (DP-431): the Dutch BV content on STAGING, through the real admin API only.
//
// Owner decision 2026-12-02 (NL-1 revised): there is no Dutch content to transfer (localhost and
// staging both hold none), so Dutch DRAFTS are written outside the platform (AI-assisted, marked
// "AI draft — review required") as an ML-13 translation package of the staging English texts,
// imported as drafts, published on staging for the company's review, and BV `nl` is made public
// with the NL-1 language switch (site:manage, MFA step-up, audit `site.locale_changed`).
//
// Runs inside the staging app image on the staging network (tools/staging/nl.sh). Stages:
//   export    write the current English source package (cms + catalog) to /out/nl/
//   dry-run   dry run of the Dutch package (default /release/docs/i18n/nl-drafts/bv-nl.json)
//   import    dry run → import (origin ai_draft) → second dry run that must write nothing
//   publish   publish every Dutch CMS draft of BV and republish every live BV product so its
//             snapshot carries the Dutch texts (English snapshot texts must stay byte-identical)
//   public    switch BV `nl` public (step-up: a fresh TOTP sign-in right before the call)
//   status    counts only (default when no stage is given)
// Without --apply every stage only reads. Never touches users, leads, CRM, e-mail or Corporate,
// never deletes anything, never changes the default language.
import { createHash, createHmac } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";

const APPLY = process.argv.includes("--apply");
const STAGES = process.argv.slice(2).filter((a) => !a.startsWith("--") && !a.includes("/"));
const PKG_ARG = process.argv.find((a) => a.includes("/") && a.endsWith(".json"));
const API = "https://api:3000";
const OUT = "/out";
const DIR = `${OUT}/nl`;
const STAMP = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
const env = (k) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is not set`);
  return v;
};
const ADMIN_KEY = env("DP_PROXY_KEY_ADMIN");
const ADMIN_ORIGIN = env("STAGING_ADMIN_ORIGIN");
mkdirSync(DIR, { recursive: true, mode: 0o700 });
const summary = { mode: APPLY ? "apply" : "read-only", startedAt: new Date().toISOString() };
const note = (stage, detail) => {
  summary[stage] = detail;
  console.log(`- ${stage}: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`);
};

// ---------- staff login (password + TOTP of the synthetic publisher, provision.mjs) ----------
function base32(s) {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0,
    val = 0;
  const out = [];
  for (const c of s.replace(/=+$/, "")) {
    val = (val << 5) | A.indexOf(c);
    bits += 5;
    if (bits >= 8) {
      out.push((val >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}
function totp(secret, stepNo) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(stepNo));
  const h = createHmac("sha1", base32(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const store = JSON.parse(readFileSync(`${OUT}/credentials.json`, "utf8"));
async function freshCode(u) {
  for (;;) {
    const s = Math.floor(Date.now() / 30_000);
    if (s > (u.lastStep ?? 0)) {
      u.lastStep = s;
      writeFileSync(`${OUT}/credentials.json`, JSON.stringify(store, null, 2), { mode: 0o600 });
      return totp(u.totpSecret, s);
    }
    await sleep(1000);
  }
}
async function http(method, path, { body, cookie, ok = true } = {}) {
  const h = { "x-dp-proxy-key": ADMIN_KEY, "x-dp-client-ip": "100.64.0.10", origin: ADMIN_ORIGIN };
  if (cookie) h.cookie = cookie;
  let payload;
  if (method !== "GET") {
    payload = JSON.stringify(body ?? {});
    h["content-type"] = "application/json";
  }
  let res;
  try {
    res = await fetch(`${API}${path}`, { method, headers: h, body: payload });
  } catch (e) {
    if (e?.cause?.code !== "UND_ERR_SOCKET") throw e;
    res = await fetch(`${API}${path}`, { method, headers: h, body: payload });
  }
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* not json */
  }
  if (ok && !res.ok) throw new Error(`${method} ${path} → ${res.status} ${text.slice(0, 600)}`);
  return { status: res.status, ok: res.ok, json, setCookies: res.headers.getSetCookie?.() ?? [] };
}
const cookieOf = (list, name) => list.find((x) => x.startsWith(`${name}=`))?.split(";")[0] ?? null;
async function login(key) {
  const u = store.users[key];
  if (!u?.enrolled) throw new Error(`test user ${key} missing (run provision.sh first)`);
  const a = await http("POST", "/api/v1/auth/staff/login", {
    body: { email: u.email, password: u.password },
  });
  const b = await http("POST", "/api/v1/auth/staff/login/mfa", {
    body: { code: await freshCode(u) },
    cookie: cookieOf(a.setCookies, "__Host-dp_admin_challenge"),
  });
  const s = cookieOf(b.setCookies, "__Host-dp_admin_session");
  if (!s) throw new Error(`login ${key}: no session`);
  return s;
}
let session = await login("publisher");
const get = async (p) => (await http("GET", p, { cookie: session })).json;
const post = (p, body, o = {}) => http("POST", p, { cookie: session, body, ...o });

const sites = (await get("/api/v1/admin/sites")).sites;
const BV = sites.find((s) => s.key === "BV");
const nlState = () => BV.locales.find((l) => l.locale === "nl");
note(
  "bv locales",
  BV.locales
    .map(
      (l) =>
        `${l.locale}:${l.enabled ? "on" : "off"}/${l.public ? "public" : "hidden"}${l.isDefault ? "/default" : ""}`,
    )
    .join(" "),
);
const TP = "/api/v1/admin/translation-packages";
const sha = (s) => createHash("sha256").update(s).digest("hex");

const wanted = STAGES.length ? STAGES : ["status"];

// ---------- export ----------
if (wanted.includes("export")) {
  const pkg = await get(`${TP}/export?siteId=${BV.id}&locale=nl&types=cms,catalog`);
  const file = `${DIR}/bv-en-source-${STAMP}.json`;
  writeFileSync(file, JSON.stringify(pkg, null, 2), { mode: 0o600 });
  const byKind = {};
  for (const u of pkg.units) byKind[u.kind] = (byKind[u.kind] ?? 0) + 1;
  const withCurrent = pkg.units.filter((u) => u.current !== null).length;
  note("export", { file, pages: pkg.pages.length, units: pkg.units.length, byKind, withCurrent });
}

// ---------- dry run / import ----------
function loadPackage() {
  const file = PKG_ARG ?? "/release/docs/i18n/nl-drafts/bv-nl.json";
  const pkg = JSON.parse(readFileSync(file, "utf8"));
  return { file, pkg };
}
const brief = (r) => ({
  canImport: r.canImport,
  missing: r.missingPermissions,
  counts: r.counts,
  pages: r.pages.reduce((m, p) => ((m[p.action] = (m[p.action] ?? 0) + 1), m), {}),
  rules: r.units
    .filter((u) => u.rule)
    .reduce(
      (m, u) => ((m[`${u.status}:${u.rule}`] = (m[`${u.status}:${u.rule}`] ?? 0) + 1), m),
      {},
    ),
  written: r.written,
});
if (wanted.includes("dry-run") || wanted.includes("import")) {
  const { file, pkg } = loadPackage();
  const dry = (await post(`${TP}/dry-run`, { package: pkg })).json;
  writeFileSync(`${DIR}/dry-run-${STAMP}.json`, JSON.stringify(dry, null, 2), { mode: 0o600 });
  note("dry-run", { file, digest: dry.digest, ...brief(dry) });
  if (wanted.includes("import") && APPLY) {
    const bad = ["outdated", "conflict", "invalid", "not_found"].reduce(
      (n, s) => n + (dry.counts[s] ?? 0),
      0,
    );
    if (bad > 0)
      throw new Error(`import refused: ${bad} unit(s) would be skipped; fix the package`);
    const imp = (await post(`${TP}/import`, { package: pkg, origin: "ai_draft" })).json;
    writeFileSync(`${DIR}/import-${STAMP}.json`, JSON.stringify(imp, null, 2), { mode: 0o600 });
    note("import", brief(imp));
    const again = (await post(`${TP}/dry-run`, { package: pkg })).json;
    const writes = (again.counts.create ?? 0) + (again.counts.update ?? 0);
    note("second dry-run", brief(again));
    if (writes !== 0) throw new Error(`second dry run still writes ${writes} unit(s)`);
  }
}

// ---------- publish (staging review copy) ----------
const CAT = "/api/v1/admin/catalog";
async function allProducts() {
  const all = [];
  for (let p = 1; ; p++) {
    const r = await get(`${CAT}/products?siteId=${BV.id}&pageSize=100&page=${p}`);
    all.push(...r.items);
    if (p * r.pageSize >= r.total) break;
  }
  return all;
}
if (wanted.includes("publish")) {
  // CMS: every Dutch page of BV whose draft is not live; pages before menus/fragments.
  const list = (await get(`/api/v1/admin/cms/sites/${BV.id}/pages?locale=nl`)).items;
  const FRAG = (p) => p.kind === "FRAGMENT";
  const order = [...list.filter((p) => !FRAG(p)), ...list.filter(FRAG)];
  const cms = { pages: list.length, alreadyPublished: 0, toPublish: 0, published: 0, refused: [] };
  for (const p of order) {
    const live = p.publication?.status === "PUBLISHED" && p.publication.pageVersion === p.version;
    if (live) {
      cms.alreadyPublished++;
      continue;
    }
    cms.toPublish++;
    if (!APPLY) continue;
    const r = await post(
      `/api/v1/admin/cms/pages/${p.id}/publish`,
      { version: p.version },
      { ok: false },
    );
    if (r.ok) cms.published++;
    else
      cms.refused.push(
        `${p.templateKey} ${p.path ?? ""}: ${r.status} ${JSON.stringify(r.json).slice(0, 200)}`,
      );
  }
  note("publish cms (nl)", cms);
  if (cms.refused.length) throw new Error(`CMS publish refused: ${cms.refused.join(" | ")}`);

  // Catalogue: every product live on BV whose live snapshot lacks Dutch (or is outdated) is
  // published again, DIRECT (owner decision 2026-12-01), naming Dutch (`locales`, ML-8b) so the
  // snapshot carries the Dutch texts; English is written from the same rows as before. Dutch has
  // no reviewed claim word list (DP-257), so the publication needs `manualReview: ["nl"]`: owner
  // decision 2026-12-02 (NL-1) to publish the AI drafts on staging for the company's review; the
  // sensitive wording the scan finds is listed in the report, and every Dutch text keeps its
  // review mark until a person marks it reviewed (DP-432).
  const cat = {
    live: 0,
    current: 0,
    toPublish: 0,
    published: 0,
    missing: [],
    claims: [],
    refused: [],
  };
  for (const prod of await allProducts()) {
    const w = await get(`${CAT}/products/${prod.id}/workflow`);
    const site = w.sites.find((x) => x.siteKey === "BV");
    if (site?.publication?.status !== "PUBLISHED") continue;
    cat.live++;
    const nl = (site.languages ?? []).find((l) => l.locale === "nl");
    if (nl?.claims?.length)
      cat.claims.push(`${prod.code}: ${nl.claims.map((c) => c.label).join(", ")}`);
    if (nl?.requiredMissing?.length) {
      cat.missing.push(`${prod.code}: ${nl.requiredMissing.slice(0, 5).join(", ")}`);
      continue;
    }
    if (nl?.live && !site.outdated.master && !site.outdated.listing) {
      cat.current++;
      continue;
    }
    cat.toPublish++;
    if (!APPLY) continue;
    const cur = await get(`${CAT}/products/${prod.id}?siteId=${BV.id}`);
    const r = await post(
      `${CAT}/products/${prod.id}/publications/${BV.id}/publish`,
      {
        version: cur.product.version,
        listingVersion: cur.listing.version,
        approvalMode: "DIRECT",
        makeVisible: true,
        locales: ["nl"],
        manualReview: ["nl"],
      },
      { ok: false },
    );
    if (r.ok) cat.published++;
    else cat.refused.push(`${prod.code}: ${r.status} ${JSON.stringify(r.json).slice(0, 300)}`);
  }
  note("publish catalogue", cat);
  if (cat.refused.length) throw new Error(`catalogue publish refused: ${cat.refused.join(" | ")}`);
}

// ---------- public (BV nl) ----------
if (wanted.includes("public")) {
  const before = nlState();
  if (!before?.enabled) throw new Error("BV nl is not enabled");
  if (before.public) note("public", "BV nl is already public (nothing to do)");
  else if (APPLY) {
    // The switch needs a fresh MFA step-up: a new sign-in (password + TOTP) right before it.
    session = await login("publisher");
    const r = await post(`/api/v1/admin/sites/${BV.id}/locales/nl/visibility`, { public: true });
    const after = r.json.site.locales.find((l) => l.locale === "nl");
    note("public", { changed: r.json.changed, nl: after });
  } else note("public", "would make BV nl public (read-only run)");
}

// ---------- status ----------
if (wanted.includes("status")) {
  const review = await http("GET", `${TP}/review?siteId=${BV.id}&locale=nl`, {
    cookie: session,
    ok: false,
  });
  note("review marks", review.ok ? review.json.counts : `unavailable (${review.status})`);
}

writeFileSync(`${DIR}/summary-${STAMP}.json`, JSON.stringify(summary, null, 2), { mode: 0o600 });
console.log(`summary: ${DIR}/summary-${STAMP}.json`);
void sha;
