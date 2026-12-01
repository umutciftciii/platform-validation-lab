// STG-1 / UAT-1 (DP-417, DP-420): browser acceptance of the staging stack in a throwaway headless
// Chrome over the DevTools protocol (no Playwright dependency; Node >= 20 with WebSocket).
//
//   node --experimental-websocket tools/staging/e2e.mjs --cdp <port> --out <dir> --creds <credentials.json>
//
// Targets the staging edge through an SSH tunnel to its loopback ports (https://localhost:18443/4/5),
// so the origins are the staging ones. Chrome runs with a temporary profile; each staff user gets
// its own browser context (separate cookie jar). Test users are the synthetic ones written by
// provision.mjs; their TOTP codes are computed here. No real e-mail, no OAuth, no real customer.
//
// Result per check: PASS, FAIL, or BLOCKED (cannot be tested because content is missing on
// purpose, e.g. Corporate pages not published until CON-1); BLOCKED never counts as passed.
import { createHmac } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const arg = (k, d) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const PORT = arg("cdp", "9361");
const OUT = arg("out", "./e2e-out");
const CREDS = JSON.parse(readFileSync(arg("creds"), "utf8")).users;
const BV = arg("bv", "https://localhost:18443");
const CO = arg("corporate", "https://localhost:18444");
const AD = arg("admin", "https://localhost:18445");
const WIDTHS = [390, 606, 1440];
mkdirSync(OUT, { recursive: true });
const STAMP = new Date().toISOString().replace(/\D/g, "").slice(0, 12);

const results = [];
const rec = (flow, status, check, detail = "") => {
  results.push({ flow, status, check, detail });
  console.log(`${status.padEnd(7)} [${flow}] ${check}${detail ? ` — ${detail}` : ""}`);
};
const pass = (f, c, ok, d) => rec(f, ok ? "PASS" : "FAIL", c, d);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- TOTP ----------
const b32 = (s) => {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0,
    v = 0;
  const o = [];
  for (const c of s) {
    v = (v << 5) | A.indexOf(c);
    bits += 5;
    if (bits >= 8) {
      o.push((v >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(o);
};
const totp = (secret, step) => {
  const m = Buffer.alloc(8);
  m.writeBigUInt64BE(BigInt(step));
  const h = createHmac("sha1", b32(secret)).update(m).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, "0");
};
const lastStep = {};
async function code(user) {
  for (;;) {
    const s = Math.floor(Date.now() / 30000);
    if (s > (lastStep[user] ?? 0)) {
      lastStep[user] = s;
      return totp(CREDS[user].totpSecret, s);
    }
    await pause(1000);
  }
}

// ---------- CDP ----------
const version = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json();
const ws = new WebSocket(version.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let seq = 0;
const pending = new Map();
const listeners = new Set();
ws.addEventListener("message", (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)(m);
    pending.delete(m.id);
  } else if (m.method) for (const l of listeners) l(m);
});
const raw = (method, params = {}, sessionId) =>
  new Promise((r) => {
    const id = ++seq;
    pending.set(id, r);
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });

async function newPage() {
  const { result: ctx } = await raw("Target.createBrowserContext", { disposeOnDetach: true });
  const { result: t } = await raw("Target.createTarget", {
    url: "about:blank",
    browserContextId: ctx.browserContextId,
  });
  const { result: a } = await raw("Target.attachToTarget", { targetId: t.targetId, flatten: true });
  const sid = a.sessionId;
  const page = { sid, docStatus: 0, errors: [] };
  listeners.add((m) => {
    if (m.sessionId !== sid) return;
    if (
      m.method === "Network.responseReceived" &&
      m.params.type === "Document" &&
      !m.params.response.url.startsWith("data:")
    )
      page.docStatus = m.params.response.status;
    if (m.method === "Runtime.exceptionThrown")
      page.errors.push(m.params.exceptionDetails?.text ?? "exception");
  });
  page.send = (method, params) =>
    raw(method, params, sid).then((m) => {
      if (m.error) throw new Error(`${method}: ${m.error.message}`);
      return m.result;
    });
  page.eval = async (expression) => {
    const r = await page.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (r.exceptionDetails)
      throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  page.go = async (url, wait = 2500) => {
    page.docStatus = 0;
    await page.send("Page.navigate", { url });
    await pause(wait);
    return page.docStatus;
  };
  page.viewport = (w) =>
    page.send("Emulation.setDeviceMetricsOverride", {
      width: w,
      height: w < 768 ? 844 : 1000,
      deviceScaleFactor: 1,
      mobile: w < 768,
    });
  page.shot = async (name) => {
    const s = await page.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(`${OUT}/${name}.png`, Buffer.from(s.data, "base64"));
  };
  page.api = (method, path, body) =>
    page.eval(
      `fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: ${method === "GET" ? "{}" : "{'content-type':'application/json'}"}, ${body !== undefined ? `body: ${JSON.stringify(JSON.stringify(body))},` : method === "GET" ? "" : "body: '{}',"} credentials: 'same-origin' }).then(async r => ({ status: r.status, json: await r.json().catch(() => null) }))`,
    );
  await page.send("Page.enable");
  await page.send("Runtime.enable");
  await page.send("Network.enable");
  return page;
}
const LAYOUT = `(() => ({ inner: innerWidth, scroll: document.documentElement.scrollWidth, lang: document.documentElement.lang,
  h1: document.querySelector('h1')?.textContent.trim().slice(0, 80) ?? null,
  appError: /Application error|Internal Server Error/i.test(document.body?.innerText ?? '') }))()`;
const setValue = (
  sel,
  v,
) => `(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false;
  const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(v)});
  el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`;

async function pageCheck(page, flow, url, name, w, expect = 200) {
  await page.viewport(w);
  const st = await page.go(url);
  const l = await page.eval(LAYOUT);
  const ok = st === expect && (expect !== 200 || (l.scroll <= l.inner && !l.appError));
  pass(
    flow,
    `${name} @${w}px`,
    ok,
    `HTTP ${st}${expect !== 200 ? ` (want ${expect})` : ""}, overflow ${l.scroll - l.inner}px, h1 "${l.h1 ?? "-"}"`,
  );
  if (w === 390 || w === 1440) await page.shot(`${flow}-${name.replace(/\W+/g, "_")}-${w}`);
  return { st, l };
}

async function loginUi(page, user, lang = "en") {
  await page.send("Network.setCookie", {
    name: "dp-admin-locale",
    value: lang,
    url: AD,
    path: "/",
    sameSite: "Lax",
  });
  await page.go(`${AD}/login`);
  await page.eval(setValue("#email", CREDS[user].email));
  await page.eval(setValue("#password", CREDS[user].password));
  await page.eval(`document.querySelector('form button[type=submit]').click()`);
  for (let i = 0; i < 20 && !(await page.eval(`!!document.querySelector('#answer')`)); i++)
    await pause(300);
  await page.eval(setValue("#answer", await code(user)));
  await page.eval(`document.querySelector('form button[type=submit]').click()`);
  for (let i = 0; i < 30; i++) {
    await pause(400);
    if (!(await page.eval("location.pathname")).startsWith("/login")) break;
  }
  const s = await page.api("GET", "/api/v1/auth/staff/session");
  return s.status === 200;
}

// =============================== 1. BV pages ===============================
{
  const p = await newPage();
  const PAGES = [
    ["home", "/en"],
    ["about-us", "/en/about-us"],
    ["products", "/en/products"],
    ["product", "/en/products/stg-test-engine-oil-10w-40"],
    ["news", "/en/news"],
    ["contact", "/en/contact"],
    ["privacy", "/en/privacy"],
  ];
  for (const w of WIDTHS) for (const [n, u] of PAGES) await pageCheck(p, "1-bv", `${BV}${u}`, n, w);
  await pageCheck(p, "1-bv", `${BV}/nl`, "nl not public (fail closed)", 1440, 404);
  const sm = await p.eval(`fetch('/sitemap.xml').then(r => r.text())`).catch(() => "");
  pass(
    "1-bv",
    "sitemap lists published pages + test products",
    /stg-test-engine-oil/.test(sm) && /about-us/.test(sm),
    `${(sm.match(/<loc>/g) ?? []).length} URLs`,
  );
  pass(
    "1-bv",
    "sitemap uses the staging origin",
    /https:\/\/[a-z0-9.-]+:8443\//.test(sm) || /https:\/\/localhost:18443\//.test(sm),
    (sm.match(/<loc>([^<]+)/) ?? [])[1] ?? "",
  );
}

// =============================== 2. Corporate pages ===============================
{
  const p = await newPage();
  for (const w of WIDTHS) await pageCheck(p, "2-corporate", `${CO}/en/privacy`, "privacy", w);
  for (const [n, u] of [
    ["home", "/en"],
    ["about-us", "/en/about-us"],
    ["products", "/en/products"],
    ["news", "/en/news"],
    ["contact", "/en/contact"],
  ]) {
    await p.viewport(1440);
    const st = await p.go(`${CO}${u}`);
    if (st === 200) pass("2-corporate", n, true, "200");
    else
      rec(
        "2-corporate",
        "BLOCKED",
        n,
        `HTTP ${st}: Corporate content imported as drafts only, not published (CON-1 / DP-003)`,
      );
  }
  await pageCheck(p, "2-corporate", `${CO}/tr`, "tr not public (fail closed)", 1440, 404);
  const sm = await p.eval(`fetch('/sitemap.xml').then(r => r.text())`).catch(() => "");
  rec(
    "2-corporate",
    (sm.match(/<loc>/g) ?? []).length > 0 ? "PASS" : "BLOCKED",
    "sitemap",
    `${(sm.match(/<loc>/g) ?? []).length} URLs (empty until Corporate pages are published)`,
  );
}

// =============================== 3. Admin login (UI) TR/EN × widths ===============================
const pub = await newPage();
pass(
  "3-admin-login",
  "publisher signs in (password + TOTP, UI)",
  await loginUi(pub, "publisher", "en"),
);
for (const lang of ["tr", "en"]) {
  await pub.send("Network.setCookie", {
    name: "dp-admin-locale",
    value: lang,
    url: AD,
    path: "/",
    sameSite: "Lax",
  });
  for (const w of WIDTHS) {
    const { l } = await pageCheck(pub, "3-admin-login", `${AD}/`, `overview ${lang}`, w);
    pass("3-admin-login", `admin language ${lang} @${w}px`, l.lang === lang, `html lang=${l.lang}`);
  }
}
{
  const p = await newPage();
  await p.go(`${AD}/login`);
  await p.eval(setValue("#email", CREDS.publisher.email));
  await p.eval(setValue("#password", "Wrong-password-123!"));
  await p.eval(`document.querySelector('form button[type=submit]').click()`);
  await pause(1500);
  const s = await p.api("GET", "/api/v1/auth/staff/session");
  pass(
    "3-admin-login",
    "wrong password is refused",
    s.status === 401 && !(await p.eval(`!!document.querySelector('#answer')`)),
    `session ${s.status}`,
  );
}

// =============================== 4. CMS create → preview → publish ===============================
const ctx = (await pub.api("GET", "/api/v1/admin/cms/context")).json;
const bvSite = ctx.sites.find((s) => s.key === "BV");
const slug = `stg-e2e-${STAMP}`;
{
  const c = await pub.api("POST", `/api/v1/admin/cms/sites/${bvSite.id}/pages`, {
    title: `STG E2E test page ${STAMP}`,
    slug,
  });
  pass("4-cms", "create page (BV)", c.status === 201, `HTTP ${c.status}`);
  const id = c.json?.page?.id;
  if (id) {
    const pv = await pub.api("POST", `/api/v1/admin/cms/pages/${id}/preview`);
    pass(
      "4-cms",
      "preview link issued",
      pv.status === 200 && /^https:/.test(pv.json?.url ?? ""),
      `HTTP ${pv.status}`,
    );
    if (pv.json?.url) {
      const prev = await newPage();
      const u = new URL(pv.json.url);
      const st = await prev.go(`${BV}${u.pathname}${u.search}${u.hash}`);
      pass("4-cms", "preview opens on the BV site", st === 200, `HTTP ${st}`);
      await prev.shot("4-cms-preview-1440");
    }
    const before = await (await newPage()).go(`${BV}/en/${slug}`);
    pass("4-cms", "unpublished page is not public", before === 404, `HTTP ${before}`);
    const v = (await pub.api("GET", `/api/v1/admin/cms/pages/${id}`)).json.page.version;
    const pb = await pub.api("POST", `/api/v1/admin/cms/pages/${id}/publish`, { version: v });
    pass("4-cms", "publish (content:publish)", pb.status === 200, `HTTP ${pb.status}`);
    const pg = await newPage();
    await pageCheck(pg, "4-cms", `${BV}/en/${slug}`, "published page on BV", 1440);
  }
}

// =============================== 5. Product → catalogue ===============================
{
  const cat = (await pub.api("GET", "/api/v1/admin/catalog/context")).json;
  const bv = cat.sites.find((s) => s.key === "BV").id;
  const code = `STG-E2E-${STAMP}`.slice(0, 40);
  const pslug = `stg-e2e-product-${STAMP}`;
  const c = await pub.api("POST", "/api/v1/admin/catalog/products", {
    code,
    slug: pslug,
    name: `[TEST] E2E product ${STAMP}`,
    summary: "Synthetic E2E product.",
  });
  pass("5-product", "create product master", c.status === 201, `HTTP ${c.status}`);
  const id = c.json?.product?.id;
  if (id) {
    const l = await pub.api("POST", `/api/v1/admin/catalog/products/${id}/listings/${bv}`, {
      version: null,
      visibility: "VISIBLE",
      title: `[TEST] E2E product ${STAMP}`,
      summary: "Synthetic E2E product.",
    });
    pass("5-product", "BV listing", l.status < 300, `HTTP ${l.status}`);
    const img =
      await pub.eval(`(async () => { const c = document.createElement('canvas'); c.width = 1200; c.height = 800; const g = c.getContext('2d');
      g.fillStyle = '#204a87'; g.fillRect(0, 0, 1200, 800); g.fillStyle = '#fff'; g.font = '64px sans-serif'; g.fillText('STG E2E', 420, 420);
      const b = await new Promise(r => c.toBlob(r, 'image/png'));
      const r = await fetch('/api/catalog-upload/${id}', { method: 'POST', headers: { 'content-type': 'image/png', 'x-dp-upload-filename': 'e2e.png' }, body: b });
      return r.status; })()`);
    pass("5-product", "image upload (admin upload proxy → API → S3)", img === 201, `HTTP ${img}`);
    const cur = (await pub.api("GET", `/api/v1/admin/catalog/products/${id}?siteId=${bv}`)).json;
    const pb = await pub.api(
      "POST",
      `/api/v1/admin/catalog/products/${id}/publications/${bv}/publish`,
      {
        version: cur.product.version,
        listingVersion: (cur.listing ?? {}).version,
        approvalMode: "DIRECT",
        makeVisible: true,
      },
    );
    pass(
      "5-product",
      "publish on BV (DIRECT)",
      pb.status < 300,
      `HTTP ${pb.status} ${pb.status >= 400 ? JSON.stringify(pb.json).slice(0, 200) : ""}`,
    );
    const v = await newPage();
    for (const w of WIDTHS)
      await pageCheck(v, "5-product", `${BV}/en/products/${pslug}`, "product page", w);
    await v.go(`${BV}/en/products`, 4000);
    pass(
      "5-product",
      "listed in the catalogue",
      await v.eval(
        `document.documentElement.outerHTML.includes(${JSON.stringify(`E2E product ${STAMP}`)})`,
      ),
    );
    const imgOk = await v.eval(
      `(async () => { await new Promise(r => setTimeout(r, 1500)); const i = [...document.images].find(x => /images|media|_next\\/image/.test(x.currentSrc)); return i ? (i.complete && i.naturalWidth > 0) : false; })()`,
    );
    pass("5-product", "product image served (S3 → site)", imgOk);
  }
}

// =============================== 6. PDF request → lead (UI) ===============================
const leadEmail = `e2e.pdf.${STAMP}@acme-lubricants.example`;
{
  const p = await newPage();
  await p.viewport(390);
  await p.go(`${BV}/en/products/stg-test-engine-oil-10w-40`);
  const href = await p.eval(
    `[...document.querySelectorAll('a')].map(a => a.getAttribute('href')).find(h => /\\/documents\\//.test(h ?? '')) ?? null`,
  );
  pass("6-pdf-lead", "product shows its gated TDS", Boolean(href), href ?? "no link");
  if (href) {
    const st = await p.go(new URL(href, BV).href);
    pass("6-pdf-lead", "document request page @390px", st === 200, `HTTP ${st}`);
    for (const [k, v] of [
      ["fullName", "E2E Pieter"],
      ["company", "Acme Lubricants (test)"],
      ["email", leadEmail],
    ])
      await p.eval(setValue(`[name=${k}]`, v));
    await p.eval(setValue("[name=country]", "NL"));
    await p.eval(
      `(() => { const c = document.querySelector('[name=privacyNoticeAccepted]'); if (c && !c.checked) c.click(); })()`,
    );
    await p.shot("6-pdf-form-390");
    await p.eval(`document.querySelector('form button[type=submit]').click()`);
    await pause(3500);
    const done = await p.eval(
      `(() => ({ text: document.body.innerText.slice(0, 4000), links: [...document.querySelectorAll('a')].map(a => a.getAttribute('href')).filter(h => /product-documents|download/.test(h ?? '')) }))()`,
    );
    pass(
      "6-pdf-lead",
      "request accepted, download offered",
      done.links.length > 0 || /download|reference/i.test(done.text),
      done.links[0] ?? "",
    );
    await p.shot("6-pdf-done-390");
  }
}

// =============================== 7. Contact form → lead (UI) ===============================
const contactEmail = `e2e.contact.${STAMP}@baltic-oils.example`;
{
  const p = await newPage();
  await p.viewport(606);
  await p.go(`${BV}/en/contact`);
  for (const [k, v] of [
    ["fullName", "E2E Klaus"],
    ["email", contactEmail],
    ["company", "Baltic Oils (test)"],
    ["phone", "+49 40 000 000"],
    ["subject", "E2E staging test"],
    ["message", "Automated staging acceptance message, please ignore."],
  ])
    await p.eval(setValue(`[name=${k}]`, v));
  await p.eval(setValue("[name=country]", "DE"));
  await p.eval(
    `(() => { document.querySelectorAll('form input[type=checkbox]').forEach(c => { if (!c.checked && c.name !== 'website') c.click(); }); })()`,
  );
  await p.shot("7-contact-form-606");
  await p.eval(`document.querySelector('form button[type=submit]').click()`);
  await pause(3500);
  const txt = await p.eval(`document.body.innerText`);
  pass(
    "7-contact-lead",
    "contact form accepted",
    /thank|received|sent/i.test(txt),
    (txt.match(/(thank[^\n]{0,80}|received[^\n]{0,80})/i) ?? [""])[0],
  );
  await p.shot("7-contact-done-606");
}

// =============================== 8. CRM (sales-bv) ===============================
const sales = await newPage();
pass("8-crm", "sales-bv signs in (UI)", await loginUi(sales, "sales-bv", "tr"));
{
  await pause(4000); // lead notifications are written by the form transaction; give the UI a moment
  const leads = await sales.api("GET", "/api/v1/admin/crm/overview");
  pass("8-crm", "CRM overview API", leads.status === 200, `HTTP ${leads.status}`);
  for (const lang of ["tr", "en"]) {
    await sales.send("Network.setCookie", {
      name: "dp-admin-locale",
      value: lang,
      url: AD,
      path: "/",
      sameSite: "Lax",
    });
    for (const w of WIDTHS)
      for (const [n, u] of [
        ["crm", "/crm"],
        ["companies", "/crm/companies"],
        ["tasks", "/crm/tasks"],
        ["calendar", "/crm/calendar"],
        ["leads", "/leads"],
      ])
        await pageCheck(sales, "8-crm", `${AD}${u}`, `${n} ${lang}`, w);
  }
  await sales.go(`${AD}/crm/companies`);
  const companyHref = await sales.eval(
    `[...document.querySelectorAll('a')].map(a => a.getAttribute('href')).find(h => /^\\/crm\\/companies\\/[0-9a-f-]{36}$/.test(h ?? '')) ?? null`,
  );
  if (companyHref)
    await pageCheck(sales, "8-crm", `${AD}${companyHref}`, "company 360° view", 1440);
  else rec("8-crm", "FAIL", "company 360° view", "no company link");
  const owners = (await sales.api("GET", "/api/v1/admin/crm/owners")).json;
  const site = owners.sites[0].site.id,
    me = owners.sites[0].owners[0].id;
  const company = ((await sales.api("GET", `/api/v1/admin/crm/companies?siteId=${site}`)).json
    .items ?? [])[0]?.id;
  const t = await sales.api("POST", "/api/v1/admin/crm/tasks", {
    siteId: site,
    ownerUserId: me,
    title: `E2E follow-up ${STAMP}`,
    companyId: company,
    dueAt: new Date(Date.now() + 86400000).toISOString(),
    priority: "NORMAL",
  });
  pass(
    "8-crm",
    "create task",
    t.status === 201 || t.status === 200,
    `HTTP ${t.status} ${t.status >= 400 ? JSON.stringify(t.json).slice(0, 200) : ""}`,
  );
  const m = await sales.api("POST", "/api/v1/admin/crm/meetings", {
    siteId: site,
    ownerUserId: me,
    title: `E2E meeting ${STAMP}`,
    companyId: company,
    startsAt: new Date(Date.now() + 2 * 86400000).toISOString(),
    endsAt: new Date(Date.now() + 2 * 86400000 + 3600000).toISOString(),
    personIds: [],
    reminderMinutes: 30,
    allowConflict: true,
  });
  pass(
    "8-crm",
    "plan meeting",
    m.status === 201 || m.status === 200,
    `HTTP ${m.status} ${m.status >= 400 ? JSON.stringify(m.json).slice(0, 200) : ""}`,
  );
  const lead = await sales.api("GET", "/api/v1/admin/leads?siteId=" + site);
  const all = JSON.stringify(lead.json ?? {});
  pass(
    "8-crm",
    "PDF request lead visible to sales",
    all.includes(leadEmail) || all.includes("E2E Pieter"),
    `HTTP ${lead.status}`,
  );
  pass(
    "8-crm",
    "contact-form lead visible to sales",
    all.includes(contactEmail) || all.includes("E2E Klaus"),
    "",
  );
}

// =============================== 9. Notification center ===============================
{
  const s = await sales.api("GET", "/api/v1/admin/notifications/summary");
  pass(
    "9-notifications",
    "unread notifications for sales-bv",
    s.status === 200 && s.json.unread > 0,
    `unread ${s.json?.unread}`,
  );
  for (const lang of ["tr", "en"]) {
    await sales.send("Network.setCookie", {
      name: "dp-admin-locale",
      value: lang,
      url: AD,
      path: "/",
      sameSite: "Lax",
    });
    for (const w of WIDTHS)
      await pageCheck(
        sales,
        "9-notifications",
        `${AD}/notifications`,
        `notification list ${lang}`,
        w,
      );
  }
  const target = await sales.eval(
    `[...document.querySelectorAll('main a')].map(a => a.getAttribute('href')).find(h => /^\\/(leads|crm)\\//.test(h ?? '')) ?? null`,
  );
  if (target)
    await pageCheck(
      sales,
      "9-notifications",
      `${AD}${target}`,
      "notification opens its record",
      1440,
    );
  else
    rec("9-notifications", "FAIL", "notification opens its record", "no record link in the list");
}

// =============================== 10. Users and roles ===============================
{
  const ed = await newPage();
  pass("10-roles", "content_editor signs in", await loginUi(ed, "editor", "en"));
  const pages = (await ed.api("GET", `/api/v1/admin/cms/sites/${bvSite.id}/pages`)).json;
  const any = (pages.items ?? []).find((x) => x.publication) ?? (pages.items ?? [])[0];
  if (any) {
    const r = await ed.api("POST", `/api/v1/admin/cms/pages/${any.id}/publish`, {
      version: any.version ?? 1,
    });
    const after = (await pub.api("GET", `/api/v1/admin/cms/pages/${any.id}`)).json.page.version;
    // 403, or 404 when the permission filter hides the page (the API does not reveal it): refused either way.
    pass(
      "10-roles",
      "content_editor cannot publish",
      (r.status === 403 || r.status === 404) && after === any.version,
      `HTTP ${r.status}, page version unchanged ${after === any.version}`,
    );
  }
  const crm = await ed.api("GET", "/api/v1/admin/crm/owners");
  pass("10-roles", "content_editor has no CRM access", crm.status === 403, `HTTP ${crm.status}`);
  const ro = await newPage();
  pass("10-roles", "read_only signs in", await loginUi(ro, "readonly", "en"));
  const c = await ro.api("POST", `/api/v1/admin/cms/sites/${bvSite.id}/pages`, {
    title: "should fail",
    slug: `ro-${STAMP}`,
  });
  pass("10-roles", "read_only cannot create content", c.status === 403, `HTTP ${c.status}`);
  const inv = await ro.api("POST", "/api/v1/admin/users/invite", {
    email: `x-${STAMP}@staging.dream-petroleum.test`,
    displayName: "x",
    siteId: bvSite.id,
    roleKey: "read_only",
  });
  pass("10-roles", "read_only cannot invite staff", inv.status === 403, `HTTP ${inv.status}`);
  const corp = ctx.sites.find((s) => s.key === "CORPORATE").id;
  const sc = await sales.api("GET", `/api/v1/admin/crm/companies?siteId=${corp}`);
  pass(
    "10-roles",
    "BV sales cannot read Corporate CRM",
    sc.status === 403 || sc.status === 404,
    `HTTP ${sc.status}`,
  );
  const staff = await pub.api("GET", "/api/v1/admin/staff");
  pass(
    "10-roles",
    "staff list (admin) shows the 7 test users",
    staff.status === 200 && (staff.json.staff ?? []).length >= 7,
    `${(staff.json.staff ?? []).length} staff`,
  );
  for (const w of WIDTHS) await pageCheck(pub, "10-roles", `${AD}/staff`, "staff page", w);
  const lo = await sales.api("POST", "/api/v1/auth/staff/logout");
  const after = await sales.api("GET", "/api/v1/auth/staff/session");
  pass(
    "10-roles",
    "logout ends the session",
    (lo.status === 204 || lo.status === 200) && after.status === 401,
    `logout ${lo.status}, session ${after.status}`,
  );
}

const summary = results.reduce((a, r) => ({ ...a, [r.status]: (a[r.status] ?? 0) + 1 }), {});
writeFileSync(
  `${OUT}/results.json`,
  JSON.stringify(
    { at: new Date().toISOString(), stamp: STAMP, leadEmail, contactEmail, summary, results },
    null,
    2,
  ),
);
console.log(`\nE2E: ${JSON.stringify(summary)}  (screenshots and results.json in ${OUT})`);
ws.close();
process.exit(0);
