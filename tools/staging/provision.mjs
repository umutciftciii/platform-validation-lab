// STG-1 / DATA-1 (DP-417, DP-419): synthetic staging data through the real API, on a FRESH staging
// database. Nothing is copied from localhost or any other environment; every person, company,
// product and message here is fictitious (".test" / ".example" addresses, "[TEST]" products).
//
// Runs inside the staging app image on the staging network (tools/staging/provision.sh), so it
// talks HTTPS to https://api:3000 with the admin proxy key and verifies the staging CA. Users are
// created the way an operator would: `iam-cli bootstrap` + the enrolment API (password + TOTP),
// then real logins. Credentials go to /out/credentials.json (mode 600) on the host only.
//
// What it creates (docs/ops/staging-data.md):
//  - 7 staff test users and their roles (super admin, BV+Corporate publisher, editor, sales ×2,
//    customer-data officer, read-only);
//  - BV CMS: the repository's BV seeds imported and published (the BV content accepted on localhost);
//  - Corporate CMS: the COM-5 seeds imported as DRAFTS only (CON-1/DP-003: not published here);
//    the 163-row redirect file checked with a dry run only (not imported);
//  - catalogue: one "[TEST]" category, three "[TEST]" products with a generated image and a
//    generated TDS (lead-gated), published on BV;
//  - CRM: companies, people, timeline, tasks, meetings; leads through the public lead endpoints
//    (contact form + document request) so notifications and captured mail are produced.
import { createHmac, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { deflateSync, crc32 } from "node:zlib";
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const API = "https://api:3000";
const OUT = "/out";
const env = (k) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is not set`);
  return v;
};
const ADMIN_KEY = env("DP_PROXY_KEY_ADMIN");
const BV_KEY = env("DP_PROXY_KEY_WEB_BV");
const ADMIN_ORIGIN = env("STAGING_ADMIN_ORIGIN");
const BV_ORIGIN = env("STAGING_BV_ORIGIN");
const DB = env("POSTGRES_DB");
const DOMAIN = "staging.dream-petroleum.test";
const report = { startedAt: new Date().toISOString(), steps: [] };
const step = (name, detail) => {
  report.steps.push({ name, detail });
  console.log(
    `- ${name}${detail === undefined ? "" : `: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`,
  );
};

// ---------- TOTP (RFC 6238, SHA1, 6 digits, 30 s; the API's parameters) ----------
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
/** A code of a step later than the last one used (the API refuses replays). */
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

// ---------- HTTP ----------
async function http(
  method,
  path,
  { body, raw, type, cookie, key = ADMIN_KEY, origin = ADMIN_ORIGIN, headers = {}, ok = true } = {},
) {
  const h = { "x-dp-proxy-key": key, "x-dp-client-ip": "100.64.0.10", origin, ...headers };
  if (cookie) h.cookie = cookie;
  let payload;
  if (raw) {
    payload = raw;
    h["content-type"] = type;
  } else if (method !== "GET") {
    payload = JSON.stringify(body ?? {});
    h["content-type"] = "application/json";
  }
  const res = await fetch(`${API}${path}`, { method, headers: h, body: payload });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* not json */
  }
  if (ok && !res.ok) throw new Error(`${method} ${path} → ${res.status} ${text.slice(0, 400)}`);
  return { status: res.status, json, setCookies: res.headers.getSetCookie?.() ?? [] };
}
const cookieOf = (setCookies, name) => {
  const c = setCookies.find((x) => x.startsWith(`${name}=`));
  return c ? c.split(";")[0] : null;
};

// ---------- users ----------
const store = existsSync(`${OUT}/credentials.json`)
  ? JSON.parse(readFileSync(`${OUT}/credentials.json`, "utf8"))
  : { users: {} };
const save = () =>
  writeFileSync(`${OUT}/credentials.json`, JSON.stringify(store, null, 2), { mode: 0o600 });
const password = () => `Stg!${randomBytes(18).toString("base64url")}9`;
const tokenOf = (link) => {
  const m = /#t=([A-Za-z0-9_-]{43})/.exec(link);
  if (!m) throw new Error("no token in enrolment link");
  return m[1];
};

async function enrol(key, email, displayName, link) {
  const u = store.users[key] ?? { email, displayName };
  if (u.enrolled) return u;
  const token = tokenOf(link);
  await http("POST", "/api/v1/auth/staff/enrol/inspect", { body: { token } });
  u.password = password();
  await http("POST", "/api/v1/auth/staff/enrol/password", {
    body: { token, password: u.password },
  });
  const setup = await http("POST", "/api/v1/auth/staff/enrol/mfa/setup", { body: { token } });
  u.totpSecret = setup.json.secret;
  const conf = await http("POST", "/api/v1/auth/staff/enrol/mfa/confirm", {
    body: { token, code: await freshCode(u) },
  });
  u.recoveryCodes = conf.json.recoveryCodes;
  u.enrolled = true;
  store.users[key] = u;
  save();
  return u;
}

async function login(key) {
  const u = store.users[key];
  const a = await http("POST", "/api/v1/auth/staff/login", {
    body: { email: u.email, password: u.password },
  });
  const challenge = cookieOf(a.setCookies, "__Host-dp_admin_challenge");
  const b = await http("POST", "/api/v1/auth/staff/login/mfa", {
    body: { code: await freshCode(u) },
    cookie: challenge,
  });
  const session = cookieOf(b.setCookies, "__Host-dp_admin_session");
  if (!session) throw new Error(`login ${key}: no session cookie`);
  save();
  return session;
}

const cli = (args, extraEnv) =>
  execFileSync("node", ["dist/iam/iam-cli.js", ...args, "--confirm-database", DB], {
    cwd: "/repo/apps/api",
    env: { ...process.env, ...extraEnv },
    encoding: "utf8",
  });

// ---------- generated media ----------
function png(width, height, rgb) {
  const row = Buffer.alloc(1 + width * 3);
  const rows = [];
  for (let y = 0; y < height; y++) {
    const r = Buffer.from(row);
    r[0] = 0;
    const band = Math.floor(y / 80) % 2;
    for (let x = 0; x < width; x++) {
      const k = 1 + x * 3;
      const d = band ? 30 : 0;
      r[k] = Math.min(255, rgb[0] + d);
      r[k + 1] = Math.min(255, rgb[1] + d);
      r[k + 2] = Math.min(255, rgb[2] + d);
    }
    rows.push(r);
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
function pdf(title) {
  const text = `BT /F1 18 Tf 72 720 Td (${title.replace(/[()\\]/g, "")}) Tj ET BT /F1 11 Tf 72 690 Td (Synthetic staging document - not a real data sheet.) Tj ET`;
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offs = [];
  objs.forEach((o, i) => {
    offs.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

// ======================================================================================
const A = "superadmin";
if (!store.users[A]?.enrolled) {
  const email = `stg-superadmin@${DOMAIN}`;
  cli(["bootstrap", "--email", email, "--name", "Staging Super Admin"], {
    IAM_BOOTSTRAP_DATABASE_URL: env("IAM_BOOTSTRAP_DATABASE_URL"),
  });
  const out = cli(["enrol-link", "--email", email], { DATABASE_URL: env("DATABASE_URL") });
  await enrol(A, email, "Staging Super Admin", out.match(/https?:\S+/)[0]);
  step("bootstrap administrator enrolled", email);
}
const sA = await login(A);
step("login (password + TOTP)", "superadmin");

const staff = (await http("GET", "/api/v1/admin/staff", { cookie: sA })).json;
const siteId = (k) => staff.sites.find((s) => s.key === k).id;
const BV = siteId("BV"),
  CORP = siteId("CORPORATE");
step("sites from iam sync", { BV, CORPORATE: CORP });

const PLAN = [
  {
    key: "publisher",
    name: "Staging Publisher",
    site: BV,
    role: "site_admin",
    extra: [{ roleKey: "site_admin", siteId: CORP }, { roleKey: "platform_super_admin" }],
  },
  { key: "editor", name: "Staging Content Editor", site: BV, role: "content_editor" },
  { key: "sales-bv", name: "Sanne Visser (test)", site: BV, role: "sales_crm_user" },
  { key: "sales-corp", name: "Mehmet Yilmaz (test)", site: CORP, role: "sales_crm_user" },
  { key: "officer", name: "Lotte Bakker (test)", site: BV, role: "platform_customer_data_officer" },
  { key: "readonly", name: "Staging Read Only", site: BV, role: "read_only" },
];
for (const p of PLAN) {
  if (store.users[p.key]?.enrolled) continue;
  const email = `stg-${p.key}@${DOMAIN}`;
  const inv = await http("POST", "/api/v1/admin/users/invite", {
    cookie: sA,
    body: { email, displayName: p.name, siteId: p.site, roleKey: p.role },
  });
  for (const r of p.extra ?? [])
    await http("POST", `/api/v1/admin/staff/${inv.json.userId}/roles`, { cookie: sA, body: r });
  await enrol(p.key, email, p.name, inv.json.enrolmentLink);
  store.users[p.key].roles = [p.role, ...(p.extra ?? []).map((r) => r.roleKey)];
  save();
  step("staff invited + enrolled", `${p.key} (${store.users[p.key].roles.join(", ")})`);
}

// ---------- CMS ----------
const sP = await login("publisher");
step("login", "publisher");
const pageVersion = async (id) =>
  (await http("GET", `/api/v1/admin/cms/pages/${id}`, { cookie: sP })).json.page.version;
async function importSeed(site, key) {
  const r = await http("POST", `/api/v1/admin/cms/sites/${site}/import`, {
    cookie: sP,
    body: { key, dryRun: false },
    ok: false,
  });
  if (r.status === 409) return null;
  if (r.status >= 300) throw new Error(`import ${key}: ${r.status} ${JSON.stringify(r.json)}`);
  return r.json.pageId;
}
const { CMS_SEEDS: BV_SEEDS } = await import("/repo/apps/api/dist/cms/seed/bv.js");
const { CMS_PAGE_SEEDS, CMS_ARTICLE_SEEDS } =
  await import("/repo/apps/api/dist/cms/seed/bv-pages.js");
const { CORPORATE_SEEDS } = await import("/repo/apps/api/dist/cms/seed/corporate.js");
const { CORPORATE_PAGE_SEEDS } = await import("/repo/apps/api/dist/cms/seed/corporate-pages.js");
const { CORPORATE_ARTICLE_SEEDS } =
  await import("/repo/apps/api/dist/cms/seed/corporate-articles.js");
const FRAG = /site-(nav|footer|seo)$/;
const ordered = (keys) => [
  ...keys.filter((k) => k.endsWith(".contact")),
  ...keys.filter((k) => !k.endsWith(".contact") && !FRAG.test(k)),
  ...keys.filter((k) => FRAG.test(k)),
];
const bvKeys = ordered(
  [
    ...new Set([
      ...Object.keys(BV_SEEDS),
      ...Object.keys(CMS_PAGE_SEEDS),
      ...Object.keys(CMS_ARTICLE_SEEDS),
    ]),
  ].filter((k) => k.startsWith("bv.")),
);
let bvPublished = 0;
for (const key of bvKeys) {
  const id = await importSeed(BV, key);
  if (!id) continue;
  const r = await http("POST", `/api/v1/admin/cms/pages/${id}/publish`, {
    cookie: sP,
    body: { version: await pageVersion(id) },
    ok: false,
  });
  if (r.ok || r.status < 300) bvPublished++;
  else step(`BV publish refused ${key}`, `${r.status} ${JSON.stringify(r.json)?.slice(0, 200)}`);
}
step("BV CMS seeds imported + published", `${bvPublished}/${bvKeys.length}`);
const corpKeys = ordered(
  [
    ...new Set([
      ...Object.keys(CORPORATE_SEEDS),
      // COM-4: corporate.contact lives in the shared CMS_PAGE_SEEDS (CON-1 found it missing).
      ...Object.keys(CMS_PAGE_SEEDS),
      ...Object.keys(CORPORATE_PAGE_SEEDS),
      ...Object.keys(CORPORATE_ARTICLE_SEEDS),
    ]),
  ].filter((k) => k.startsWith("corporate.")),
);
let corpImported = 0;
for (const key of corpKeys) if (await importSeed(CORP, key)) corpImported++;
step(
  "Corporate CMS seeds imported as DRAFTS (not published: CON-1 / DP-003)",
  `${corpImported}/${corpKeys.length}`,
);
try {
  const csv = readFileSync(
    "/release/docs/cms/corporate-content/redirects/corporate-redirects.import.csv",
    "utf8",
  );
  const dry = await http("POST", `/api/v1/admin/seo/sites/${CORP}/redirects/import`, {
    cookie: sP,
    body: { csv, dryRun: true },
  });
  const s = dry.json.summary ?? dry.json;
  step("Corporate redirects dry run (NOT imported)", {
    rows: csv.trim().split("\n").length - 1,
    summary: s,
  });
} catch (e) {
  step("Corporate redirects dry run FAILED", String(e.message).slice(0, 300));
}

// ---------- catalogue ----------
const cat = await http("POST", `/api/v1/admin/catalog/sites/${BV}/categories`, {
  cookie: sP,
  body: {
    name: "[TEST] Staging lubricants",
    slug: "staging-test-lubricants",
    parentId: null,
    description: "Synthetic staging category.",
  },
  ok: false,
});
const categoryId = cat.json?.category?.id;
const PRODUCTS = [
  {
    code: "STG-TEST-001",
    slug: "stg-test-engine-oil-10w-40",
    name: "[TEST] Staging Engine Oil 10W-40",
    rgb: [20, 70, 140],
  },
  {
    code: "STG-TEST-002",
    slug: "stg-test-hydraulic-oil-hv-46",
    name: "[TEST] Staging Hydraulic Oil HV 46",
    rgb: [140, 90, 20],
  },
  {
    code: "STG-TEST-003",
    slug: "stg-test-gear-oil-80w-90",
    name: "[TEST] Staging Gear Oil 80W-90",
    rgb: [30, 120, 60],
  },
];
const products = [];
for (const p of PRODUCTS) {
  const summary = "Synthetic staging product; not a real Dream Petroleum product.";
  const pr = await http("POST", "/api/v1/admin/catalog/products", {
    cookie: sP,
    body: {
      code: p.code,
      slug: p.slug,
      name: p.name,
      summary,
      description: "Created by tools/staging/provision.mjs for staging acceptance tests only.",
    },
    ok: false,
  });
  if (pr.status === 409) {
    const found = (
      await http("GET", `/api/v1/admin/catalog/products?siteId=${BV}&q=${p.code}`, { cookie: sP })
    ).json.items.find((x) => x.code === p.code);
    const docs = (
      await http("GET", `/api/v1/admin/catalog/products/${found.id}/documents`, { cookie: sP })
    ).json;
    products.push({
      code: p.code,
      id: found.id,
      slug: p.slug,
      documentId: (docs.documents ?? docs.items ?? [])[0]?.id,
      published: true,
      existing: true,
    });
    continue;
  }
  if (pr.status >= 300)
    throw new Error(`product ${p.code}: ${pr.status} ${JSON.stringify(pr.json)}`);
  const id = pr.json.product.id;
  await http("POST", `/api/v1/admin/catalog/products/${id}/listings/${BV}`, {
    cookie: sP,
    body: {
      version: null,
      ...(categoryId ? { categoryId } : {}),
      visibility: "VISIBLE",
      title: p.name,
      summary,
      description: "Synthetic staging product for acceptance tests. Not for sale.",
    },
  });
  await http("PUT", `/api/v1/admin/catalog/products/${id}/images`, {
    cookie: sP,
    raw: png(1200, 800, p.rgb),
    type: "image/png",
    headers: { "x-dp-upload-filename": `${p.slug}.png` },
  });
  const doc = await http("POST", `/api/v1/admin/catalog/products/${id}/documents`, {
    cookie: sP,
    body: {
      type: "TDS",
      title: "Technical data sheet (test)",
      accessPolicy: "LEAD_REQUIRED",
      language: "en",
    },
  });
  const rev = await http(
    "PUT",
    `/api/v1/admin/catalog/documents/${doc.json.document.id}/revisions`,
    {
      cookie: sP,
      raw: pdf(`${p.name} - TDS`),
      type: "application/pdf",
      headers: { "x-dp-upload-filename": `${p.slug}-tds.pdf` },
    },
  );
  const d2 = rev.json.document ?? rev.json;
  const revisionId = d2.activeRevision?.id ?? rev.json.revision?.id;
  await http("POST", `/api/v1/admin/catalog/documents/${doc.json.document.id}/sites/${BV}`, {
    cookie: sP,
    body: { visible: true, version: d2.version, revisionId },
  });
  const cur = (
    await http("GET", `/api/v1/admin/catalog/products/${id}?siteId=${BV}`, { cookie: sP })
  ).json;
  const listing = cur.listing ?? cur.listings?.find?.((l) => l.siteId === BV);
  const pub = await http(
    "POST",
    `/api/v1/admin/catalog/products/${id}/publications/${BV}/publish`,
    {
      cookie: sP,
      body: {
        version: cur.product.version,
        listingVersion: listing.version,
        approvalMode: "DIRECT",
        makeVisible: true,
      },
      ok: false,
    },
  );
  products.push({
    code: p.code,
    id,
    slug: p.slug,
    documentId: doc.json.document.id,
    published: pub.status < 300,
  });
  if (pub.status >= 300)
    step(`publish refused ${p.code}`, `${pub.status} ${JSON.stringify(pub.json).slice(0, 300)}`);
}
step(
  "[TEST] products (image in S3, lead-gated TDS) published on BV",
  products.map((p) => `${p.code}:${p.published ? "published" : "NOT published"}`),
);
report.products = products;

// ---------- lead notification e-mails (DP-221): BV sales test user, delivered to Mailpit ----------
const sS = await login("sales-bv");
step("login", "sales-bv");
const call = (m, p, b) => http(m, `/api/v1/admin${p}`, { cookie: sS, body: b }).then((r) => r.json);
{
  const ns = (await call("GET", "/lead-notifications")).sites.find((x) => x.site.id === BV);
  const rcpt = ns.candidates.filter((c) => /Sanne/.test(c.displayName)).map((c) => c.id);
  if (!ns.enabled)
    await call("POST", `/lead-notifications/sites/${BV}`, {
      version: ns.version,
      enabled: true,
      recipientUserIds: rcpt,
    });
  step("BV lead notifications on (recipient: sales-bv test user)", rcpt.length);
}

// ---------- public leads (the forms' API; web-bv sends the same with its own key) ----------
const legal = (await http("GET", "/api/v1/public/legal-texts", { key: BV_KEY, origin: BV_ORIGIN }))
  .json;
const set = legal.sets?.find?.((s) => s.locale === "en") ?? legal.sets?.[0] ?? legal;
const contactV = set.contactNotice?.version,
  privacyV = set.privacyNotice?.version,
  marketingV = set.marketingConsent?.version ?? null;
const leadIp = { "x-dp-client-ip": "100.64.0.21" };
const contacts = [
  {
    fullName: "Ann Jansen",
    company: "Acme Lubricants B.V.",
    email: "ann.jansen@acme-lubricants.example",
    country: "NL",
    phone: "+31 10 000 0202",
    subject: "Quote for 200 drums of 10W-40",
    message: "Please send a quote for 200 drums, delivery to Rotterdam. (staging test)",
  },
  {
    fullName: "Klaus Richter",
    company: "Baltic Oils GmbH",
    email: "klaus.richter@baltic-oils.example",
    country: "DE",
    phone: "",
    subject: "Base oil supply",
    message: "Looking for Group III base oil, two containers per quarter. (staging test)",
  },
];
for (const c of contacts) {
  await http("POST", "/api/v1/public/leads/contact-messages", {
    key: BV_KEY,
    origin: BV_ORIGIN,
    headers: leadIp,
    body: { ...c, privacyNoticeVersion: contactV, locale: "en", website: "" },
  });
}
let docReq = null;
if (products[0]) {
  docReq = (
    await http("POST", "/api/v1/public/leads/document-requests", {
      key: BV_KEY,
      origin: BV_ORIGIN,
      headers: leadIp,
      body: {
        documentId: products[0].documentId,
        fullName: "Pieter de Bruin",
        company: "Acme Lubricants B.V.",
        email: "pieter.debruin@acme-lubricants.example",
        country: "NL",
        privacyNoticeVersion: privacyV,
        privacyNoticeAccepted: true,
        marketingConsent: false,
        marketingConsentVersion: null,
        locale: "en",
        website: "",
      },
    })
  ).json;
}
step("public leads", {
  contactMessages: contacts.length,
  documentRequest: docReq?.reference ?? null,
  notices: { contactV, privacyV, marketingV },
});

// ---------- CRM ----------
const owners = await call("GET", "/crm/owners");
const bvOwners = owners.sites.find((s) => s.site.id === BV) ?? owners.sites[0];
const me =
  bvOwners.owners.find((o) => o.displayName.startsWith("Sanne"))?.id ?? bvOwners.owners[0].id;
const already =
  (await call("GET", `/crm/companies?siteId=${BV}&q=${encodeURIComponent("Acme")}`)).items?.length >
  0;
if (already) {
  step("CRM data exists (kept)");
} else {
  const mk = (b) => call("POST", "/crm/companies", { siteId: BV, ...b }).then((r) => r.company.id);
  const acme = await mk({
    name: "Acme Lubricants B.V. (test)",
    country: "NL",
    city: "Rotterdam",
    website: "https://acme-lubricants.example",
    phone: "+31 10 000 0000",
    email: "info@acme-lubricants.example",
    description: "Fictitious staging company.",
    ownerUserId: me,
  });
  const baltic = await mk({
    name: "Baltic Oils GmbH (test)",
    country: "DE",
    city: "Hamburg",
    website: "https://baltic-oils.example",
  });
  const nordic = await mk({
    name: "Nordic Fuel Trading AB (test)",
    country: "SE",
    city: "Göteborg",
    ownerUserId: me,
  });
  const mira = (
    await call("POST", "/crm/people", {
      siteId: BV,
      firstName: "Mira",
      lastName: "Kaya",
      email: "mira.kaya@harbour-logistics.example",
      phone: "+31 10 000 0101",
      title: "Fleet manager",
      companyId: acme,
    })
  ).person.id;
  const lars = (
    await call("POST", "/crm/people", {
      siteId: BV,
      firstName: "Lars",
      lastName: "Holm",
      email: "lars.holm@nordicfuel.example",
      title: "Purchasing",
      companyId: nordic,
    })
  ).person.id;
  const hour = 3_600_000,
    at = (h) => new Date(Date.now() + h * hour).toISOString();
  await call("POST", `/crm/companies/${acme}/timeline`, {
    type: "CALL",
    occurredAt: at(-3),
    subject: "Delivery window for January",
    body: "Dock free on 14 and 15 January. (staging test)",
    personId: mira,
  });
  await call("POST", `/crm/companies/${acme}/notes`, {
    body: "Annual contract talks planned for March. (staging test)",
  });
  const task = (b) =>
    call("POST", "/crm/tasks", { siteId: BV, ownerUserId: me, ...b }).then((r) => r.task.id);
  const tasks = [
    await task({
      title: "Send the revised quote (test)",
      companyId: acme,
      personId: mira,
      dueAt: at(-26),
      priority: "HIGH",
    }),
    await task({
      title: "Track the sample shipment (test)",
      companyId: acme,
      dueAt: at(3),
      priority: "NORMAL",
      remindAt: at(-0.25),
    }),
    await task({
      title: "Prepare base oil contract draft (test)",
      companyId: baltic,
      dueAt: at(50),
      priority: "LOW",
      remindAt: at(26),
    }),
    await task({
      title: "Intro call with Lars (test)",
      personId: lars,
      dueAt: at(120),
      priority: "NORMAL",
    }),
  ];
  const meet = (b) =>
    call("POST", "/crm/meetings", {
      siteId: BV,
      ownerUserId: me,
      reminderMinutes: 30,
      allowConflict: true,
      ...b,
    }).then((r) => r.meeting.id);
  const meetings = [
    await meet({
      title: "Plant visit - annual contract (test)",
      startsAt: at(26),
      endsAt: at(27.5),
      location: "Rotterdam",
      companyId: acme,
      personIds: [mira],
    }),
    await meet({
      title: "Base oil supply (online, test)",
      startsAt: at(50),
      endsAt: at(51),
      onlineUrl: "https://meet.example/baltic",
      companyId: baltic,
      personIds: [],
    }),
    await meet({
      title: "Weekly sales call (test)",
      startsAt: at(0.4),
      endsAt: at(1),
      companyId: nordic,
      personIds: [lars],
    }),
  ];
  const notif = await call("GET", "/notifications/summary");
  step("CRM data", {
    companies: 3,
    people: 2,
    tasks: tasks.length,
    meetings: meetings.length,
    notificationsUnread: notif.unread,
  });
}

report.finishedAt = new Date().toISOString();
report.users = Object.fromEntries(
  Object.entries(store.users).map(([k, u]) => [
    k,
    { email: u.email, roles: u.roles ?? ["platform_super_admin"] },
  ]),
);
writeFileSync(`${OUT}/provision-report.json`, JSON.stringify(report, null, 2), { mode: 0o600 });
console.log(
  "provision: DONE (credentials in out/credentials.json, report in out/provision-report.json)",
);
