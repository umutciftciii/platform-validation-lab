#!/usr/bin/env node
// LEGAL-FOOTER (2026-12-07): creates the prepared BV and Corporate legal texts
// (packages/contracts/legal-drafts) as SITE DRAFTS in Admin → Legal texts, through the real admin
// API with the operator's own staff session (legal_text:edit; audit, triggers and validation apply
// exactly as in the console).
//
//   node tools/legal/import-drafts.mjs                      # dry run: prints the plan, writes nothing
//   node tools/legal/import-drafts.mjs --apply --confirm N  # creates the N drafts the dry run listed
//
// Never publishes, never approves, never edits or deletes a draft or a published version: where a
// draft of the same site, document and language exists it is skipped (the API keeps one). Needs
// `pnpm --filter @dream/contracts build` first (reads the contracts' dist).
//
// Environment (never on the command line): DP_IMPORT_API_URL, DP_PROXY_KEY_ADMIN,
// DP_IMPORT_SESSION_TOKEN (the operator's __Host-dp_admin_session), DP_IMPORT_ORIGIN.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../..");
const C = await import(path.join(REPO, "packages/contracts/dist/index.js"));

const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const confirmAt = args.indexOf("--confirm");
const CONFIRM = confirmAt >= 0 ? Number(args[confirmAt + 1]) : undefined;

const env = (k) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is not set`);
  return v;
};
const BASE = `${env("DP_IMPORT_API_URL").replace(/\/+$/, "")}${"/api/v1/admin/legal-texts"}`;
const HEADERS = {
  "x-dp-proxy-key": env("DP_PROXY_KEY_ADMIN"),
  "x-dp-client-ip": "127.0.0.1",
  cookie: `__Host-dp_admin_session=${env("DP_IMPORT_SESSION_TOKEN")}`,
};
const ORIGIN = env("DP_IMPORT_ORIGIN");

async function call(method, p, body) {
  const res = await fetch(`${BASE}${p}`, {
    method,
    headers:
      method === "POST"
        ? { ...HEADERS, origin: ORIGIN, "content-type": "application/json" }
        : HEADERS,
    body: method === "POST" ? JSON.stringify(body) : undefined,
    redirect: "error",
  });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : undefined;
  if (!res.ok) throw new Error(`${method} ${p} -> ${res.status} ${text.slice(0, 300)}`);
  return parsed;
}

// The drafts, checked with the API's own rules before anything is sent.
const ROOT = path.join(REPO, "packages/contracts/legal-drafts");
const drafts = [];
for (const folder of readdirSync(ROOT)) {
  for (const file of readdirSync(path.join(ROOT, folder))) {
    const d = C.legalDraftFromFile(
      folder,
      file,
      readFileSync(path.join(ROOT, folder, file), "utf8"),
    );
    if (!d) throw new Error(`unexpected file ${folder}/${file}`);
    const problem = C.legalDraftProblem(d);
    if (problem) throw new Error(`${folder}/${file}: ${problem}`);
    drafts.push(d);
  }
}

// Site ids, and the drafts that exist already (per site, document and language).
const overview = await call("GET", "");
const siteId = new Map(overview.sites.map((s) => [s.key, s.id]));
const existing = new Set();
for (const d of drafts) {
  const id = siteId.get(d.site);
  if (!id) throw new Error(`site ${d.site} not found`);
  const h = await call("GET", `/documents/${d.key}/${d.locale}?site=${encodeURIComponent(id)}`);
  if (h.versions.some((v) => v.status === "DRAFT" && v.siteId === id)) {
    existing.add(`${d.site}|${d.key}|${d.locale}`);
  }
}
const plan = C.planLegalDrafts(drafts, (d) => existing.has(`${d.site}|${d.key}|${d.locale}`));

const label = (d) => `${d.site} ${d.key} ${d.locale}`;
console.log(`mode: ${APPLY ? "apply" : "dry-run"}`);
for (const d of plan.create) {
  console.log(`  create  ${label(d)}  (${C.legalDraftOpenPoints(d).length} open legal points)`);
}
for (const s of plan.skip) console.log(`  skip    ${label(s.draft)}  (${s.reason})`);
console.log(`to create: ${plan.create.length}, skipped: ${plan.skip.length}`);

if (!APPLY) process.exit(0);
if (CONFIRM !== plan.create.length) {
  throw new Error(`--confirm ${CONFIRM} does not match the plan (${plan.create.length})`);
}
for (const d of plan.create) {
  await call("POST", "/drafts", {
    key: d.key,
    locale: d.locale,
    text: d.text,
    siteId: siteId.get(d.site),
    reviewNote:
      "LEGAL-FOOTER 2026-12-07: from the company's Word document; open points are marked [[LEGAL-REVIEW: …]].",
  });
  console.log(`  created ${label(d)}`);
}
