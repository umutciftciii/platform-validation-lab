// CON-1 + DATA-1 (DP-038, DP-419): the real content of both sites on STAGING, through the real
// admin API and the repository's own import tools. Owner decision 2026-12-01: on staging no prior
// approval is needed; the company reviews, edits or unpublishes everything itself in the admin.
//
// Runs inside the staging app image on the staging network (tools/staging/content.sh). Dry run by
// default: every stage prints its plan and writes nothing. `--apply` runs each stage as
// dry run → apply with the dry run's own confirm count → second dry run that must find nothing
// left (idempotent: a repeated run creates no duplicate product, document, image or redirect).
//
// Stages (docs/ops/staging-data.md):
//  CON-1 corporate   publish every Corporate draft of the COM-5 seeds (pages, articles, designs,
//                    menus) in the default language; TR drafts are left as they are
//  CON-1 redirects   the 163-row Corporate redirect file (COM-6), dry run → import → dry run
//  DATA-1 mapping    docs/catalog/bv-catalog-mapping.json (DP-037: 72 products, categories,
//                    definitions, values) with the catalogue import CLI
//  DATA-1 proposals  docs/catalog/proposals/bv-content-proposals.json (DP-171, Company Review)
//  DATA-1 texts      `apply-text`: the proposals' customer text into empty listing texts (DP-180)
//  DATA-1 media      DP-158 manifest (live-site product images + compiled PDFs, SHA-256 checked)
//  DATA-1 covers     DP-165: the owner-approved family image becomes the cover, older images
//                    are hidden (kept), alt text set
//  DATA-1 documents  DP-205 manifest: the live site's PDFs linked to BV (lead-gated)
//  DATA-1 publish    every real product published on BV (DIRECT) and visible
//  DATA-1 test       "[TEST]"/STG-* products unpublished and archived (data kept)
//
// Never sends mail, never touches leads/CRM/users, never deletes anything.
import { createHmac } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";

const APPLY = process.argv.includes("--apply");
const ONLY = (() => {
  const i = process.argv.indexOf("--only");
  return i > 0 ? new Set(process.argv[i + 1].split(",")) : null;
})();
const API = "https://api:3000";
const OUT = "/out";
const REPORTS = `${OUT}/content-reports/${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}`;
const env = (k) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is not set`);
  return v;
};
const ADMIN_KEY = env("DP_PROXY_KEY_ADMIN");
const ADMIN_ORIGIN = env("STAGING_ADMIN_ORIGIN");
const IMPORT = "/import"; // host ~/dream-petroleum-staging/import (media bundles, read-only)
const REL = "/release"; // the release directory (repository files, read-only)
mkdirSync(REPORTS, { recursive: true, mode: 0o700 });
const summary = {
  mode: APPLY ? "apply" : "dry-run",
  startedAt: new Date().toISOString(),
  stages: {},
};
const note = (stage, detail) => {
  summary.stages[stage] = detail;
  console.log(`- ${stage}: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`);
};
const wanted = (s) => !ONLY || ONLY.has(s);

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
      return totp(u.totpSecret, s);
    }
    await sleep(1000);
  }
}

async function http(method, path, { body, raw, type, cookie, headers = {}, ok = true } = {}) {
  const h = {
    "x-dp-proxy-key": ADMIN_KEY,
    "x-dp-client-ip": "100.64.0.10",
    origin: ADMIN_ORIGIN,
    ...headers,
  };
  if (cookie) h.cookie = cookie;
  let payload;
  if (raw) {
    payload = raw;
    h["content-type"] = type;
  } else if (method !== "GET") {
    payload = JSON.stringify(body ?? {});
    h["content-type"] = "application/json";
  }
  // The import CLIs run synchronously (execFileSync) for minutes; the API closes the idle
  // keep-alive sockets meanwhile and the first reuse fails before the request is sent. One retry.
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
  if (ok && !res.ok) throw new Error(`${method} ${path} → ${res.status} ${text.slice(0, 400)}`);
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
  // The API refuses a TOTP step twice: keep the last one used (like provision.mjs) so a run right
  // after another waits for the next step.
  writeFileSync(`${OUT}/credentials.json`, JSON.stringify(store, null, 2), { mode: 0o600 });
  return s;
}
const session = await login("publisher");
const sessionToken = session.slice(session.indexOf("=") + 1);
const get = async (p) => (await http("GET", p, { cookie: session })).json;
const post = (p, body, o = {}) => http("POST", p, { cookie: session, body, ...o });

// ---------- the repository's import CLIs (dry run → apply --confirm n → dry run) ----------
const CLI_ENV = {
  ...process.env,
  DP_IMPORT_API_URL: API,
  DP_IMPORT_SESSION_TOKEN: sessionToken,
  DP_IMPORT_ORIGIN: ADMIN_ORIGIN,
};
function cli(script, args, report) {
  try {
    return execFileSync("node", [script, ...args, "--report", report], {
      cwd: "/repo/apps/api",
      env: CLI_ENV,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (e) {
    throw new Error(
      `${script} ${args.join(" ")} failed:\n${e.stdout ?? ""}${e.stderr ?? ""}`.slice(0, 4000),
    );
  }
}
// Import CLIs print "--apply --confirm n"; the proposal CLIs print "dry-run: CREATE n, …" /
// "dry-run: APPLY n, …" (n = their confirm count).
const confirmOf = (out) =>
  Number(
    (/--apply --confirm (\d+)/.exec(out) ??
      /^dry-run: (?:CREATE|APPLY) (\d+)/m.exec(out) ??
      [])[1] ?? 0,
  );
function stageCli(name, script, args) {
  const dry = cli(script, args, `${REPORTS}/${name}-dry.json`);
  const n = confirmOf(dry);
  const res = { plan: dry.trim().split("\n").slice(0, 6), toApply: n };
  if (APPLY && n > 0) {
    const ap = cli(
      script,
      [...args, "--apply", "--confirm", String(n)],
      `${REPORTS}/${name}-apply.json`,
    );
    if (/STOPPED:/.test(ap)) throw new Error(`${name} stopped:\n${ap}`);
    res.applied = ap.trim().split("\n").slice(-3);
    const again = cli(script, args, `${REPORTS}/${name}-dry2.json`);
    res.secondDryRunToApply = confirmOf(again);
    if (res.secondDryRunToApply !== 0)
      throw new Error(`${name}: second dry run still plans ${res.secondDryRunToApply}`);
  }
  note(name, res);
  return res;
}

const cms = await get("/api/v1/admin/cms/context");
const siteId = (k) => (cms.sites ?? []).find((s) => s.key === k)?.id;
const BV = siteId("BV");
const CORP = siteId("CORPORATE");
if (!BV || !CORP) throw new Error("sites BV/CORPORATE not visible to the publisher");

// =============================== CON-1: Corporate CMS ===============================
if (wanted("corporate")) {
  // Every corporate.* seed of the repository is imported first (409 = already there). The COM-4
  // contact page lives in the shared CMS_PAGE_SEEDS (bv-pages.ts), which STG-1 provisioning missed.
  const { CMS_SEEDS } = await import("/repo/apps/api/dist/cms/seed/bv.js");
  const { CMS_PAGE_SEEDS, CMS_ARTICLE_SEEDS } =
    await import("/repo/apps/api/dist/cms/seed/bv-pages.js");
  const { CORPORATE_SEEDS } = await import("/repo/apps/api/dist/cms/seed/corporate.js");
  const { CORPORATE_PAGE_SEEDS } = await import("/repo/apps/api/dist/cms/seed/corporate-pages.js");
  const { CORPORATE_ARTICLE_SEEDS } =
    await import("/repo/apps/api/dist/cms/seed/corporate-articles.js");
  const seedKeys = [
    ...new Set(
      [
        CMS_SEEDS,
        CMS_PAGE_SEEDS,
        CMS_ARTICLE_SEEDS,
        CORPORATE_SEEDS,
        CORPORATE_PAGE_SEEDS,
        CORPORATE_ARTICLE_SEEDS,
      ]
        .flatMap((m) => Object.keys(m ?? {}))
        .filter((k) => k.startsWith("corporate.")),
    ),
  ];
  const imp = { seeds: seedKeys.length, exists: 0, toImport: [], imported: 0 };
  for (const key of seedKeys) {
    const dry = await post(
      `/api/v1/admin/cms/sites/${CORP}/import`,
      { key, dryRun: true },
      { ok: false },
    );
    if (dry.status === 409) {
      imp.exists++;
      continue;
    }
    if (!dry.ok)
      throw new Error(
        `import dry run ${key}: ${dry.status} ${JSON.stringify(dry.json).slice(0, 200)}`,
      );
    imp.toImport.push(key);
    if (!APPLY) continue;
    const r = await post(
      `/api/v1/admin/cms/sites/${CORP}/import`,
      { key, dryRun: false },
      { ok: false },
    );
    if (r.ok) imp.imported++;
    else throw new Error(`import ${key}: ${r.status} ${JSON.stringify(r.json).slice(0, 200)}`);
  }
  note("con1-corporate-import", imp);
  const list = (await get(`/api/v1/admin/cms/sites/${CORP}/pages?locale=en`)).items;
  const FRAG = (p) => p.kind === "FRAGMENT";
  // Pages first (menus link to them), the contact page before the rest (forms point at it).
  const order = [
    ...list.filter((p) => !FRAG(p) && /contact/.test(p.templateKey)),
    ...list.filter((p) => !FRAG(p) && !/contact/.test(p.templateKey)),
    ...list.filter(FRAG),
  ];
  const plan = {
    pages: list.length,
    alreadyPublished: 0,
    toPublish: [],
    published: 0,
    refused: [],
  };
  for (const p of order) {
    const live = p.publication?.status === "PUBLISHED" && p.publication.pageVersion === p.version;
    if (live) {
      plan.alreadyPublished++;
      continue;
    }
    plan.toPublish.push(p.templateKey);
    if (!APPLY) continue;
    const r = await post(
      `/api/v1/admin/cms/pages/${p.id}/publish`,
      { version: p.version },
      { ok: false },
    );
    if (r.ok) plan.published++;
    else plan.refused.push(`${p.templateKey}: ${r.status} ${JSON.stringify(r.json).slice(0, 200)}`);
  }
  if (plan.refused.length)
    throw new Error(`Corporate publish refused: ${plan.refused.join(" | ")}`);
  note("con1-corporate-publish", { ...plan, toPublish: plan.toPublish.length });
}

async function importRedirects(name, site, file) {
  const csv = readFileSync(file, "utf8");
  const dry = (
    await post(`/api/v1/admin/seo/sites/${site}/redirects/import`, { csv, dryRun: true })
  ).json;
  const res = { rows: dry.summary.rows, dryRun: dry.summary };
  if (dry.summary.error > 0)
    throw new Error(`${name}: ${dry.summary.error} row error(s) in the dry run`);
  if (APPLY && dry.summary.create + dry.summary.update > 0) {
    const imp = (
      await post(`/api/v1/admin/seo/sites/${site}/redirects/import`, {
        csv,
        dryRun: false,
        planHash: dry.planHash,
      })
    ).json;
    res.imported = imp.summary;
    const again = (
      await post(`/api/v1/admin/seo/sites/${site}/redirects/import`, { csv, dryRun: true })
    ).json;
    res.secondDryRun = again.summary;
    if (again.summary.create + again.summary.update !== 0)
      throw new Error(`${name}: second dry run not empty`);
  }
  note(name, res);
}
if (wanted("redirects"))
  await importRedirects(
    "con1-corporate-redirects",
    CORP,
    `${REL}/docs/cms/corporate-content/redirects/corporate-redirects.import.csv`,
  );

// =============================== DATA-1: BV catalogue ===============================
const IMPORT_CLI = "dist/catalog/import/cli.js";
const PROPOSAL_CLI = "dist/catalog/proposals/cli.js";
if (wanted("mapping"))
  stageCli("data1-mapping", IMPORT_CLI, [
    "--mapping",
    `${REL}/docs/catalog/bv-catalog-mapping.json`,
  ]);
if (wanted("proposals"))
  stageCli("data1-proposals", PROPOSAL_CLI, [
    "--dataset",
    `${REL}/docs/catalog/proposals/bv-content-proposals.json`,
  ]);
if (wanted("texts"))
  stageCli("data1-texts", PROPOSAL_CLI, ["apply-text", "--site", "BV", "--locale", "en"]);
if (wanted("media"))
  stageCli("data1-media", IMPORT_CLI, [
    "--media",
    `${IMPORT}/dp158/manifest.json`,
    "--media-root",
    `${IMPORT}/dp158`,
  ]);

// Catalogue helpers over the admin API.
const CAT = "/api/v1/admin/catalog";
async function allProducts() {
  const all = [];
  for (let p = 1; ; p++) {
    const r = await get(`${CAT}/products?siteId=${BV}&pageSize=100&page=${p}`);
    all.push(...r.items);
    if (p * r.pageSize >= r.total) break;
  }
  return all;
}
// The BV publication of a product and whether it shows the current master and listing.
async function bvPublication(id) {
  const w = await get(`${CAT}/products/${id}/workflow`);
  const site = w.sites.find((x) => x.siteKey === "BV");
  const pub = site?.publication ?? null;
  return {
    pub,
    live: pub?.status === "PUBLISHED" && !site.outdated.master && !site.outdated.listing,
  };
}
const mapping = JSON.parse(readFileSync(`${REL}/docs/catalog/bv-catalog-mapping.json`, "utf8"));
const REAL = new Set(mapping.products.map((p) => p.code));

// DP-165: one owner-approved family image per product becomes the cover (older images hidden).
if (wanted("covers")) {
  const { createHash } = await import("node:crypto");
  const man = JSON.parse(readFileSync(`${IMPORT}/dp165/manifest.json`, "utf8"));
  const inv = JSON.parse(readFileSync(`${IMPORT}/dp165/inventory.json`, "utf8"));
  const FILE = {};
  for (const it of inv.items) {
    const name = it.file.split("/").pop();
    const bytes = readFileSync(`${IMPORT}/dp165/files/${name}`);
    if (createHash("sha256").update(bytes).digest("hex") !== it.sha256)
      throw new Error(`DP-165 file integrity: ${it.family}`);
    FILE[it.family] = {
      bytes,
      sha: it.sha256,
      name,
      mime: name.endsWith(".png") ? "image/png" : "image/webp",
      label: it.label,
    };
  }
  const ALT = {
    "bo-neutral": "Amber glass laboratory sample bottle",
    "bo-waterwhite": "Clear glass sample bottle with a colourless, clear liquid",
    "bo-pale": "Clear glass sample bottle with a pale, clear liquid",
    "bo-lightamber": "Clear glass sample bottle with a light amber, clear liquid",
    "wo-clear": "Laboratory beaker and sample vial with a colourless, clear liquid",
    "to-neutral": "Wide amber glass laboratory sample bottle",
    "so-neutral": "Amber glass bottle with a ground-glass stopper",
    "lub-neutral": "Amber glass laboratory sample bottle with a steel gear in the background",
    "saf-neutral": "Tall amber glass laboratory sample bottle",
    "rpo-neutral": "Amber glass laboratory sample bottle with rubber pellets",
    "pj-white": "White petroleum jelly in a glass dish",
    "pj-yellow": "Yellow petroleum jelly in a glass dish",
    "pj-neutral": "Closed amber glass laboratory jar",
  };
  const alt = (f) => (FILE[f].label ? `${ALT[f]} with a Dream Petroleum BV label` : ALT[f]);
  const byCode = new Map((await allProducts()).map((p) => [p.code, p]));
  const res = { products: 0, ALREADY_DONE: 0, UPLOAD_COVER_HIDE: 0, missing: [] };
  for (const m of man.products) {
    const p = byCode.get(m.code);
    const f = FILE[m.family];
    if (!p || !f) {
      res.missing.push(m.code);
      continue;
    }
    res.products++;
    const imgs = (await get(`${CAT}/products/${p.id}/images`)).items;
    const fresh = imgs.filter((i) => i.sha256 === f.sha);
    const olds = imgs.filter((i) => i.sha256 !== f.sha);
    if (fresh.length > 1) throw new Error(`${m.code}: ${fresh.length} copies of the family image`);
    const done =
      fresh.length === 1 &&
      fresh[0].isCover &&
      fresh[0].isPublic &&
      fresh[0].altText === alt(m.family) &&
      olds.every((o) => !o.isPublic && !o.isCover);
    if (done) {
      res.ALREADY_DONE++;
      continue;
    }
    res.UPLOAD_COVER_HIDE++;
    if (!APPLY) continue;
    let img = fresh[0];
    if (!img) {
      const up = await http("PUT", `${CAT}/products/${p.id}/images`, {
        cookie: session,
        raw: f.bytes,
        type: f.mime,
        headers: { "x-dp-upload-filename": encodeURIComponent(f.name.replace("-branded", "")) },
      });
      img = up.json.image;
    }
    if (img.altText !== alt(m.family))
      img = (
        await post(`${CAT}/images/${img.id}`, { altText: alt(m.family), version: img.version })
      ).json.image;
    let items = img.isCover
      ? (await get(`${CAT}/products/${p.id}/images`)).items
      : (await post(`${CAT}/images/${img.id}/cover`, { version: img.version })).json.items;
    for (const o of olds) {
      const cur = items.find((i) => i.id === o.id);
      if (cur?.isPublic)
        items = (
          await post(`${CAT}/images/${o.id}/visibility`, { isPublic: false, version: cur.version })
        ).json.items;
    }
  }
  if (res.missing.length && APPLY)
    throw new Error(`DP-165: products or files missing: ${res.missing.join(", ")}`);
  note("data1-covers", res);
}

if (wanted("documents"))
  stageCli("data1-documents", IMPORT_CLI, [
    "--documents",
    `${IMPORT}/dp205/manifest.json`,
    "--media-root",
    `${IMPORT}/dp205`,
  ]);

// Publication on BV: every product of the mapping, DIRECT (owner decision 2026-12-01), visible.
if (wanted("publish")) {
  const res = { real: 0, alreadyPublished: 0, toPublish: 0, published: 0, refused: [] };
  for (const p of await allProducts()) {
    if (!REAL.has(p.code)) continue;
    res.real++;
    const cur = await get(`${CAT}/products/${p.id}?siteId=${BV}`);
    const listing = cur.listing;
    const { live } = await bvPublication(p.id);
    if (live) {
      res.alreadyPublished++;
      continue;
    }
    res.toPublish++;
    if (!APPLY) continue;
    const r = await post(
      `${CAT}/products/${p.id}/publications/${BV}/publish`,
      {
        version: cur.product.version,
        listingVersion: listing.version,
        approvalMode: "DIRECT",
        makeVisible: true,
      },
      { ok: false },
    );
    if (r.ok) res.published++;
    else res.refused.push(`${p.code}: ${r.status} ${JSON.stringify(r.json).slice(0, 300)}`);
  }
  note("data1-publish", res);
}

// "[TEST]" products: out of the public catalogue and the active admin list; rows, images,
// documents, leads and audit stay (evidence of the STG-1 acceptance).
if (wanted("test")) {
  const res = { test: 0, unpublished: 0, archived: 0, already: 0, refused: [] };
  for (const p of await allProducts()) {
    if (REAL.has(p.code) || !(/^STG-/.test(p.code) || /\[TEST\]/.test(p.name))) continue;
    res.test++;
    const cur = await get(`${CAT}/products/${p.id}?siteId=${BV}`);
    const { pub } = await bvPublication(p.id);
    const needUnpub = pub?.status === "PUBLISHED";
    const needArchive = cur.product.status !== "ARCHIVED";
    if (!needUnpub && !needArchive) {
      res.already++;
      continue;
    }
    if (!APPLY) continue;
    if (needUnpub) {
      const r = await post(
        `${CAT}/products/${p.id}/publications/${BV}/unpublish`,
        {
          version: pub.version,
          comment: "Staging: [TEST] product removed from the real catalogue (DATA-1)",
        },
        { ok: false },
      );
      if (r.ok) res.unpublished++;
      else
        res.refused.push(
          `${p.code} unpublish: ${r.status} ${JSON.stringify(r.json).slice(0, 200)}`,
        );
    }
    if (needArchive) {
      const v = (await get(`${CAT}/products/${p.id}?siteId=${BV}`)).product.version;
      const r = await post(`${CAT}/products/${p.id}/archive`, { version: v }, { ok: false });
      if (r.ok) res.archived++;
      else
        res.refused.push(`${p.code} archive: ${r.status} ${JSON.stringify(r.json).slice(0, 200)}`);
    }
  }
  note("data1-test-products", res);
}

summary.finishedAt = new Date().toISOString();
summary.reports = REPORTS;
writeFileSync(`${REPORTS}/summary.json`, JSON.stringify(summary, null, 2), { mode: 0o600 });
await http("POST", "/api/v1/auth/staff/logout", { cookie: session, ok: false });
console.log(`content: ${summary.mode} done; reports ${REPORTS}`);
