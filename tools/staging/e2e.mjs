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
// purpose); BLOCKED never counts as passed.
//
// CON-1 / DATA-1 (2026-12-01): the real BV catalogue and the Corporate content are published on
// staging. The product flows use a real product (`--product <slug>`, one with a lead-gated PDF);
// the E2E test page and the "[TEST] E2E" product are unpublished again at the end of their flow,
// so repeated runs never leave test content on the public sites. Flow 11 edits, unpublishes and
// republishes a real Corporate page and a real product, and restores them exactly.
//
// ADM-1 (2026-12-01): flow 12 checks the completed admin — the overview's live figures per site
// and role, the audit log and Sites screens (TR/EN, 390/606/1440) and the Staff account actions
// through the UI (the read-only test user is suspended, reactivated and unlocked; it ends ACTIVE).
//
// NL-1 (2026-12-02, DP-431): `--nl public` when BV Dutch is public on staging (default `hidden`,
// the fail-closed check of flow 1). Flow 13 then checks the Dutch site (390/606/1440: pages,
// products, language selector, hreflang/canonical, sitemap, noindex, menu and footer links, a
// missing translation answers 404 without English fallback), the admin (Sites switch shown,
// "AI drafts waiting for review" on Translations, the Dutch page editor), an edit of a Dutch page
// draft that is saved and published again unchanged, and unpublish → 404 → republish → 200.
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
const PRODUCT = arg("product", "base-oil-2-150n");
const CORP_ARTICLE = arg(
  "article",
  "/en/news/why-are-oil-prices-rising-again-impacts-on-the-base-oil-industry",
);
const WIDTHS = [390, 606, 1440];
const NL_PUBLIC = arg("nl", "hidden") === "public";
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

const contexts = [];
async function newPage() {
  const { result: ctx } = await raw("Target.createBrowserContext", { disposeOnDetach: true });
  contexts.push(ctx.browserContextId);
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

/** Waits until `expr` is true in the page (a navigation has committed and rendered), up to `ms`. */
async function waitFor(page, expr, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) {
    const ok = await page
      .eval(`document.readyState === 'complete' && !!(${expr})`)
      .catch(() => false);
    if (ok || Date.now() > end) return ok;
    await pause(400);
  }
}

/**
 * ML-ADMIN-B (DP-437): what a visitor gets from a page, for comparing a page before and after a
 * change. Raw HTML is no fingerprint: with streamed SSR the hidden `S:n` segments and Suspense
 * fallbacks arrive in a different order and at a different stage on every request, so equal pages
 * hashed differently (the false FAILs of the ML-ADMIN-A acceptance). This reads the page in the
 * browser after the stream has completed (no `div[hidden][id^="S:"]` left, no pending `B:`
 * template) and returns its language, title, description, canonical, hreflang alternates, h1, the
 * main text and the main links. `skip` drops head links that must change (e.g. "x-default").
 */
async function renderedPage(page, url, skip = []) {
  const st = await page.go(url, 800);
  await waitFor(
    page,
    `!document.querySelector('div[hidden][id^="S:"]') && !document.querySelector('template[id^="B:"]')`,
    20000,
  );
  const view = await page.eval(`(() => {
    const abs = (h) => (h ?? '').replace(/^https?:\\/\\/[^/]+/, '');
    const main = document.querySelector('main') ?? document.body;
    return {
      lang: document.documentElement.lang,
      title: document.title,
      description: document.querySelector('meta[name="description"]')?.content ?? null,
      canonical: abs(document.querySelector('link[rel="canonical"]')?.getAttribute('href')),
      alternates: [...document.querySelectorAll('link[rel="alternate"][hreflang]')]
        .map((l) => l.getAttribute('hreflang') + ' ' + abs(l.getAttribute('href'))).sort(),
      h1: document.querySelector('h1')?.textContent.trim() ?? null,
      text: (main.innerText ?? '').replace(/\\s+/g, ' ').trim(),
      links: [...main.querySelectorAll('a[href]')].map((a) => abs(a.getAttribute('href'))).sort(),
    };
  })()`);
  view.alternates = view.alternates.filter((a) => !skip.some((k) => a.startsWith(`${k} `)));
  return { status: st, ...view };
}

/** Which fields of two `renderedPage` answers differ (empty: the same page for a visitor). */
function pageDiff(a, b) {
  return Object.keys({ ...a, ...b }).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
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
    ["product", `/en/products/${PRODUCT}`],
    ["news", "/en/news"],
    ["contact", "/en/contact"],
    ["privacy", "/en/privacy"],
  ];
  for (const w of WIDTHS) for (const [n, u] of PAGES) await pageCheck(p, "1-bv", `${BV}${u}`, n, w);
  if (NL_PUBLIC) await pageCheck(p, "1-bv", `${BV}/nl`, "nl public (NL-1)", 1440, 200);
  else await pageCheck(p, "1-bv", `${BV}/nl`, "nl not public (fail closed)", 1440, 404);
  const sm = await p.eval(`fetch('/sitemap.xml').then(r => r.text())`).catch(() => "");
  pass(
    "1-bv",
    "sitemap lists published pages + real products",
    sm.includes(`/products/${PRODUCT}`) && /about-us/.test(sm) && !/stg-test-/.test(sm),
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
  for (const w of WIDTHS)
    for (const [n, u] of [
      ["home", "/en"],
      ["about-us", "/en/about-us"],
      ["products", "/en/products"],
      ["news", "/en/news"],
      ["article", CORP_ARTICLE],
      ["contact", "/en/contact"],
    ])
      await pageCheck(p, "2-corporate", `${CO}${u}`, n, w);
  await p.viewport(1440);
  await p.go(`${CO}/en`);
  const nav = await p.eval(
    `[...new Set([...document.querySelectorAll('header a[href], footer a[href]')].map(a => a.getAttribute('href')).filter(h => h.startsWith('/') && !h.startsWith('//')))]`,
  );
  let broken = [];
  for (const h of nav) {
    const st = await p.eval(
      `fetch(${JSON.stringify(h)}, { redirect: 'follow' }).then(r => r.status, () => 0)`,
    );
    if (st !== 200) broken.push(`${h}:${st}`);
  }
  pass(
    "2-corporate",
    "every header/footer link answers 200",
    nav.length > 0 && broken.length === 0,
    `${nav.length} links${broken.length ? `, broken ${broken.join(" ")}` : ""}`,
  );
  await pageCheck(p, "2-corporate", `${CO}/tr`, "tr not public (fail closed)", 1440, 404);
  const sm = await p.eval(`fetch('/sitemap.xml').then(r => r.text())`).catch(() => "");
  pass(
    "2-corporate",
    "sitemap lists the published pages and articles",
    /about-us/.test(sm) && sm.includes(CORP_ARTICLE.replace(/^\/en/, "")),
    `${(sm.match(/<loc>/g) ?? []).length} URLs`,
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
    const cur = (await pub.api("GET", `/api/v1/admin/cms/pages/${id}`)).json.page;
    const un = await pub.api("POST", `/api/v1/admin/cms/pages/${id}/unpublish`, {
      publicationVersion: cur.publication?.version,
    });
    const gone = await pg.go(`${BV}/en/${slug}`);
    pass(
      "4-cms",
      "test page unpublished again (404)",
      un.status === 200 && gone === 404,
      `HTTP ${un.status}, page ${gone}`,
    );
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
    // The E2E product leaves the public catalogue and the active admin list again (data kept).
    const wf = (await pub.api("GET", `/api/v1/admin/catalog/products/${id}/workflow`)).json;
    const pubn = wf.sites.find((x) => x.siteId === bv)?.publication;
    const un = await pub.api(
      "POST",
      `/api/v1/admin/catalog/products/${id}/publications/${bv}/unpublish`,
      {
        version: pubn?.version,
        comment: "E2E test product: removed again",
      },
    );
    const v2 = (await pub.api("GET", `/api/v1/admin/catalog/products/${id}?siteId=${bv}`)).json
      .product.version;
    const ar = await pub.api("POST", `/api/v1/admin/catalog/products/${id}/archive`, {
      version: v2,
    });
    const gone = await v.go(`${BV}/en/products/${pslug}`);
    pass(
      "5-product",
      "E2E product unpublished + archived (404)",
      un.status === 200 && ar.status === 200 && gone === 404,
      `unpublish ${un.status}, archive ${ar.status}, page ${gone}`,
    );
  }
}

// =============================== 6. PDF request → lead (UI) ===============================
const leadEmail = `e2e.pdf.${STAMP}@acme-lubricants.example`;
{
  const p = await newPage();
  await p.viewport(390);
  await p.go(`${BV}/en/products/${PRODUCT}`);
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

// =============================== 11. Edit → unpublish → republish (real content) ===============================
{
  const corp = ctx.sites.find((s) => s.key === "CORPORATE").id;
  const list = (await pub.api("GET", `/api/v1/admin/cms/sites/${corp}/pages?locale=en`)).json.items;
  const about = list.find((x) => x.path === "/about-us");
  const v = await newPage();
  if (!about) rec("11-edit", "FAIL", "Corporate about-us page", "not found");
  else {
    const page = (await pub.api("GET", `/api/v1/admin/cms/pages/${about.id}`)).json.page;
    const body = (title, version) => ({
      version,
      title,
      slug: page.slug,
      seo: page.seo,
      content: page.content,
    });
    const marked = `${page.title} (staging edit check)`;
    const d1 = await pub.api(
      "POST",
      `/api/v1/admin/cms/pages/${about.id}/draft`,
      body(marked, page.version),
    );
    const p1 = await pub.api("POST", `/api/v1/admin/cms/pages/${about.id}/publish`, {
      version: d1.json?.page?.version,
    });
    await v.go(`${CO}/en/about-us`);
    const shown = await v.eval(
      `document.title + ' ' + (document.querySelector('h1')?.textContent ?? '')`,
    );
    pass(
      "11-edit",
      "Corporate: edit + publish shows on the site",
      d1.status === 200 && p1.status === 200 && shown.includes("staging edit check"),
      `draft ${d1.status}, publish ${p1.status}`,
    );
    const un = await pub.api("POST", `/api/v1/admin/cms/pages/${about.id}/unpublish`, {
      publicationVersion: p1.json?.page?.publication?.version,
    });
    const gone = await v.go(`${CO}/en/about-us`);
    pass(
      "11-edit",
      "Corporate: unpublish → 404",
      un.status === 200 && gone === 404,
      `unpublish ${un.status}, page ${gone}`,
    );
    const d2 = await pub.api(
      "POST",
      `/api/v1/admin/cms/pages/${about.id}/draft`,
      body(page.title, un.json?.page?.version ?? d1.json.page.version),
    );
    const p2 = await pub.api("POST", `/api/v1/admin/cms/pages/${about.id}/publish`, {
      version: d2.json?.page?.version,
    });
    const back = await v.go(`${CO}/en/about-us`);
    const restored = await v.eval(`!document.title.includes('staging edit check')`);
    pass(
      "11-edit",
      "Corporate: original restored + republished (200)",
      d2.status === 200 && p2.status === 200 && back === 200 && restored,
      `draft ${d2.status}, publish ${p2.status}, page ${back}`,
    );
  }
  const cat = (await pub.api("GET", "/api/v1/admin/catalog/context")).json;
  const bv = cat.sites.find((s) => s.key === "BV").id;
  const found = (
    await pub.api("GET", `/api/v1/admin/catalog/products?siteId=${bv}&q=${PRODUCT}`)
  ).json.items?.find((x) => x.slug === PRODUCT);
  if (!found) rec("11-edit", "FAIL", "real product", `${PRODUCT} not found`);
  else {
    const P = `/api/v1/admin/catalog/products/${found.id}`;
    const cur = (await pub.api("GET", `${P}?siteId=${bv}`)).json;
    const L = cur.listing;
    const listingBody = (title, version) => ({
      version,
      categoryId: L.categoryId ?? null,
      visibility: L.visibility,
      sortOrder: L.sortOrder ?? 0,
      title,
      summary: L.summary ?? null,
      description: L.description ?? null,
    });
    const e1 = await pub.api(
      "POST",
      `${P}/listings/${bv}`,
      listingBody(`${L.title ?? found.name} (staging edit check)`, L.version),
    );
    const c1 = (await pub.api("GET", `${P}?siteId=${bv}`)).json;
    const pb1 = await pub.api("POST", `${P}/publications/${bv}/publish`, {
      version: c1.product.version,
      listingVersion: c1.listing.version,
      approvalMode: "DIRECT",
      makeVisible: true,
    });
    await v.go(`${BV}/en/products/${PRODUCT}`);
    const shown = await v.eval(`document.querySelector('h1')?.textContent ?? ''`);
    pass(
      "11-edit",
      "Product: edit + publish shows on the site",
      e1.status === 200 && pb1.status === 200 && shown.includes("staging edit check"),
      `listing ${e1.status}, publish ${pb1.status}`,
    );
    const wf = (await pub.api("GET", `${P}/workflow`)).json;
    const pubn = wf.sites.find((x) => x.siteId === bv)?.publication;
    const un = await pub.api("POST", `${P}/publications/${bv}/unpublish`, {
      version: pubn?.version,
      comment: "E2E edit check",
    });
    const gone = await v.go(`${BV}/en/products/${PRODUCT}`);
    pass(
      "11-edit",
      "Product: unpublish → 404",
      un.status === 200 && gone === 404,
      `unpublish ${un.status}, page ${gone}`,
    );
    const c2 = (await pub.api("GET", `${P}?siteId=${bv}`)).json;
    const e2 = await pub.api(
      "POST",
      `${P}/listings/${bv}`,
      listingBody(L.title ?? null, c2.listing.version),
    );
    const c3 = (await pub.api("GET", `${P}?siteId=${bv}`)).json;
    // NL-1: after an unpublish the live snapshot is gone, so its Dutch texts are no longer carried
    // (ML-8b); with Dutch public the restore names Dutch again (DP-257 manual check: staging drafts).
    const pb2 = await pub.api("POST", `${P}/publications/${bv}/publish`, {
      version: c3.product.version,
      listingVersion: c3.listing.version,
      approvalMode: "DIRECT",
      makeVisible: true,
      ...(NL_PUBLIC ? { locales: ["nl"], manualReview: ["nl"] } : {}),
    });
    const back = await v.go(`${BV}/en/products/${PRODUCT}`);
    const restored = await v.eval(
      `!(document.querySelector('h1')?.textContent ?? '').includes('staging edit check')`,
    );
    pass(
      "11-edit",
      "Product: original restored + republished (200)",
      e2.status === 200 && pb2.status === 200 && back === 200 && restored,
      `listing ${e2.status}, publish ${pb2.status}, page ${back}`,
    );
  }
}

// =============================== 12. ADM-1 admin completion ===============================
// DP-083 overview (real figures per readable site), DP-070 audit log, DP-316 sites, DP-317 account
// actions through the UI (reason + step-up). The suspended test account is reactivated at the end,
// so the staging users stay as they were.
{
  const F = "12-adm1";
  // Its own browser context, signed in now and in front. The pages of flows 1–11 are closed first:
  // with dozens of contexts left open, the headless browser stopped running new pages' scripts
  // (streamed content and client components never appeared); a fresh browser always passed.
  for (const id of contexts.splice(0))
    await raw("Target.disposeBrowserContext", { browserContextId: id });
  const pub = await newPage();
  pass(F, "publisher signs in (fresh context)", await loginUi(pub, "publisher", "tr"));
  await pub.send("Page.bringToFront");
  const sites = (await pub.api("GET", "/api/v1/admin/sites")).json?.sites ?? [];
  const idOf = (k) => sites.find((x) => x.key === k)?.id;
  pass(
    F,
    "super admin reads both sites (GET /admin/sites)",
    sites.length === 2,
    `${sites.length} sites`,
  );
  for (const lang of ["tr", "en"]) {
    await pub.send("Network.setCookie", {
      name: "dp-admin-locale",
      value: lang,
      url: AD,
      path: "/",
      sameSite: "Lax",
    });
    for (const w of WIDTHS)
      for (const [n, u] of [
        ["overview", "/"],
        ["audit", "/audit"],
        ["sites", "/sites"],
        ["staff", "/staff"],
      ])
        await pageCheck(pub, F, `${AD}${u}`, `${n} ${lang}`, w);
    await pub.viewport(1440);
    await pub.go(`${AD}/`, 1000);
    // ADM-1 closeout: wait for the overview itself (a fixed pause read the previous page when the
    // shared host was slow after the long run).
    if (
      !(await waitFor(pub, `location.pathname === '/' && document.querySelector('#kpi-title')`))
    ) {
      const d = await pub.eval(
        `({ href: location.href, ready: document.readyState, title: document.title, dialogs: document.querySelectorAll('dialog[open]').length, body: (document.body?.innerText ?? '').slice(0, 300) })`,
      );
      console.log(
        `DIAG overview ${lang}: ${JSON.stringify(d)} docStatus ${pub.docStatus} errors ${JSON.stringify(pub.errors.slice(-3))}`,
      );
      await pub.shot(`${F}-diag-overview-${lang}`);
    }
    const view = await pub.eval(
      `({ main: document.querySelector('main')?.innerText ?? '', nav: document.querySelector('nav')?.innerText ?? '' })`,
    );
    const sample = /Sample data|Örnek veri|data-demo-marker/.test(view.main);
    const glance = (lang === "tr" ? /Bir bakışta/ : /At a glance/).test(view.main);
    const soon = /\bSoon\b|Yakında/.test(view.nav);
    pass(
      F,
      `overview has live figures, no sample data (${lang})`,
      !sample && glance && !soon,
      `sample ${sample}, figures ${glance}, "soon" in navigation ${soon}`,
    );
    await pub.go(`${AD}/audit?outcome=DENIED`, 4000);
    const rows = await pub.eval(`document.querySelectorAll('table tbody tr').length`);
    pass(
      F,
      `audit log filtered by outcome renders (${lang})`,
      rows >= 0 && !(await pub.eval(LAYOUT)).appError,
      `${rows} rows`,
    );
  }
  const ov = async (p) => (await p.api("GET", "/api/v1/admin/overview")).json?.sites ?? [];
  const all = await ov(pub);
  pass(
    F,
    "super admin overview: BV and Corporate apart",
    all.map((x) => x.key).join() === "BV,CORPORATE",
    all.map((x) => x.key).join(),
  );
  const sb = await newPage();
  await loginUi(sb, "sales-bv", "tr");
  const sbo = await ov(sb);
  pass(
    F,
    "BV sales overview: BV only, leads+CRM, no content",
    sbo.length === 1 &&
      sbo[0].key === "BV" &&
      sbo[0].leads &&
      sbo[0].crm &&
      sbo[0].content === null,
    JSON.stringify(sbo.map((x) => [x.key, !!x.leads, !!x.crm, !!x.content])),
  );
  const sc = await newPage();
  await loginUi(sc, "sales-corp", "en");
  const sco = await ov(sc);
  pass(
    F,
    "Corporate sales overview: Corporate only",
    sco.length === 1 && sco[0].key === "CORPORATE",
    sco.map((x) => x.key).join(),
  );
  const ed = await newPage();
  await loginUi(ed, "editor", "tr");
  const edo = await ov(ed);
  pass(
    F,
    "content editor overview: no lead or CRM figures",
    edo.length >= 1 && edo.every((x) => x.leads === null && x.crm === null),
    JSON.stringify(edo.map((x) => [x.key, !!x.content, !!x.products])),
  );
  const ea = await ed.api("GET", "/api/v1/admin/audit");
  pass(F, "content editor: audit log 403", ea.status === 403, `HTTP ${ea.status}`);
  const es = await ed.api("GET", "/api/v1/admin/sites");
  pass(F, "content editor: sites 403", es.status === 403, `HTTP ${es.status}`);
  await pageCheck(ed, F, `${AD}/sites`, "sites (no access) tr", 390);
  pass(
    F,
    "sites page explains the refusal (tr)",
    /Sitelere erişiminiz yok/.test(await ed.eval("document.body.innerText")),
  );
  const sa = await sb.api("GET", "/api/v1/admin/audit");
  pass(F, "BV sales: audit log 403", sa.status === 403, `HTTP ${sa.status}`);
  const corpAudit = (await pub.api("GET", `/api/v1/admin/audit?site=${idOf("CORPORATE")}&limit=50`))
    .json;
  pass(
    F,
    "audit site filter returns that site only, no metadata",
    (corpAudit?.items ?? []).every((e) => e.siteId === idOf("CORPORATE") && !("metadata" in e)),
    `${(corpAudit?.items ?? []).length} entries`,
  );

  // Account actions through the UI: readonly → suspend → (cannot sign in) → reactivate → unlock.
  const ro = CREDS.readonly;
  const staffList = async () => (await pub.api("GET", "/api/v1/admin/staff")).json?.staff ?? [];
  const target = (await staffList()).find((x) => x.email === ro.email);
  pass(
    F,
    "staff list offers suspend + unlock on the read-only user",
    !!target?.actions?.suspend && !!target?.actions?.unlock && !target?.actions?.reactivate,
    JSON.stringify(target?.actions),
  );
  const act = async (label, reason, lang) => {
    await pub.send("Network.setCookie", {
      name: "dp-admin-locale",
      value: lang,
      url: AD,
      path: "/",
      sameSite: "Lax",
    });
    await pub.viewport(lang === "tr" ? 390 : 1440);
    await pub.go(`${AD}/staff`, 1000);
    const sel = JSON.stringify(`button[aria-label="${label}"]`);
    if (!(await waitFor(pub, `location.pathname === '/staff' && document.querySelector(${sel})`))) {
      const d = await pub.eval(
        `({ href: location.href, ready: document.readyState, labels: [...document.querySelectorAll('button[aria-label]')].map(b => b.getAttribute('aria-label')).filter(l => /Read Only/.test(l)) })`,
      );
      console.log(`DIAG staff ${label}: ${JSON.stringify(d)}`);
    }
    await pause(1500); // hydration of the client components
    const clicked = await pub.eval(
      `(() => { const b = document.querySelector(${sel}); if (!b) return false; b.click(); return true; })()`,
    );
    if (!clicked) return "no button";
    // The page may still be hydrating: wait for the dialog, click once more if it did not open.
    for (let i = 0; i < 25 && !(await pub.eval(`!!document.querySelector('dialog form')`)); i++) {
      await pause(400);
      if (i === 10) await pub.eval(`document.querySelector(${sel})?.click()`);
    }
    if (!(await pub.eval(`!!document.querySelector('dialog form')`))) return "dialog did not open";
    await pub.eval(setValue("dialog textarea", reason));
    await pub.eval(`document.querySelector('dialog form button[type=submit]').click()`);
    for (let i = 0; i < 20; i++) {
      await pause(400);
      if (await pub.eval(`!!document.querySelector('dialog input[autocomplete=one-time-code]')`)) {
        await pub.eval(
          setValue("dialog input[autocomplete=one-time-code]", await code("publisher")),
        );
        await pub.eval(`document.querySelector('dialog form button[type=submit]').click()`);
        break;
      }
      if (!(await pub.eval(`!!document.querySelector('dialog')`))) break;
    }
    for (let i = 0; i < 20 && (await pub.eval(`!!document.querySelector('dialog')`)); i++)
      await pause(400);
    await pub.shot(`${F}-${label.replace(/\W+/g, "_")}`);
    return (
      // The account action's own notice (the top bar's bell is a status region too).
      (await pub.eval(
        `[...document.querySelectorAll('[role=status]')].map(e => e.textContent ?? '').find(x => x.includes(${JSON.stringify(target?.displayName ?? "")})) ?? ''`,
      )) || "closed"
    );
  };
  const roPage = await newPage();
  await loginUi(roPage, "readonly", "en");
  await pub.send("Page.bringToFront");
  const s1 = await act(
    `${target?.displayName} hesabını askıya al`,
    "ADM-1 staging kabulü: geçici askıya alma",
    "tr",
  );
  const after1 = (await staffList()).find((x) => x.email === ro.email);
  const roSession = await roPage.api("GET", "/api/v1/auth/staff/session");
  pass(
    F,
    "UI suspend (reason + step-up, 390 px, tr)",
    after1?.status === "SUSPENDED" && roSession.status === 401,
    `${s1}; status ${after1?.status}, session ${roSession.status}`,
  );
  const s2 = await act(
    `Reactivate ${target?.displayName}`,
    "ADM-1 staging acceptance: access restored",
    "en",
  );
  const after2 = (await staffList()).find((x) => x.email === ro.email);
  pass(
    F,
    "UI reactivate (1440 px, en)",
    /active again/i.test(s2) && after2?.status === "ACTIVE" && !!after2?.actions?.suspend,
    `${s2}; status ${after2?.status}`,
  );
  const s3 = await act(
    `Unlock sign-in for ${target?.displayName}`,
    "ADM-1 staging acceptance: unlock check",
    "en",
  );
  pass(F, "UI unlock", /unlocked/i.test(s3), s3);
  const roAgain = await newPage();
  pass(
    F,
    "read-only user signs in again after reactivation",
    await loginUi(roAgain, "readonly", "en"),
  );
  const ev =
    (await pub.api("GET", `/api/v1/admin/audit?action=iam.user_&limit=20`)).json?.items ?? [];
  pass(
    F,
    "suspend, reactivate and unlock are in the audit log",
    ["iam.user_suspended", "iam.user_reactivated", "iam.user_unlocked"].every((a) =>
      ev.some((e) => e.action === a && e.resourceId === target?.id),
    ),
    ev
      .slice(0, 3)
      .map((e) => e.action)
      .join(", "),
  );
}

// =============================== 13. NL-1: Dutch BV site and its admin ===============================
if (NL_PUBLIC) {
  const F = "13-nl";
  // Visible text plus form values (an editor shows the title in an input).
  const ADMIN_TEXT = `[document.body.textContent, ...[...document.querySelectorAll('input, textarea')].map(e => e.value)].join(' ')`;
  const p = await newPage();
  const PAGES = [
    ["home", "/nl"],
    ["about-us", "/nl/about-us"],
    ["products", "/nl/products"],
    ["product", `/nl/products/${PRODUCT}`],
    ["news", "/nl/news"],
    ["contact", "/nl/contact"],
  ];
  for (const w of WIDTHS)
    for (const [n, u] of PAGES) await pageCheck(p, F, `${BV}${u}`, `nl ${n}`, w);
  await p.viewport(1440);
  // Language, alternates, canonical and the language selector on a Dutch page and its English twin.
  const HEAD = `(() => ({ lang: document.documentElement.lang,
    alt: [...document.querySelectorAll('link[rel=alternate][hreflang]')].map(l => l.hreflang + '=' + new URL(l.href).pathname),
    canonical: new URL(document.querySelector('link[rel=canonical]')?.href ?? location.href).pathname,
    robots: document.querySelector('meta[name=robots]')?.content ?? '',
    switchTo: [...document.querySelectorAll('a[hreflang], a[lang]')].map(a => (a.getAttribute('hreflang') ?? a.lang) + '=' + a.getAttribute('href')),
    h1: document.querySelector('h1')?.textContent.trim() ?? '' }))()`;
  for (const [n, nl, en] of [
    ["about-us", "/nl/about-us", "/en/about-us"],
    ["product", `/nl/products/${PRODUCT}`, `/en/products/${PRODUCT}`],
  ]) {
    await p.go(`${BV}${nl}`);
    const d = await p.eval(HEAD);
    await p.go(`${BV}${en}`);
    const e = await p.eval(HEAD);
    pass(
      F,
      `${n}: <html lang="nl"> and a Dutch heading`,
      d.lang === "nl" && d.h1 && d.h1 !== e.h1,
      `nl "${d.h1}" / en "${e.h1}"`,
    );
    pass(
      F,
      `${n}: hreflang en+nl on both, canonical is the page itself`,
      [d, e].every(
        (x) => x.alt.some((a) => a === `en=${en}`) && x.alt.some((a) => a === `nl=${nl}`),
      ) &&
        d.canonical === nl &&
        e.canonical === en,
      `nl ${d.alt.join(" ")} canonical ${d.canonical}`,
    );
    pass(
      F,
      `${n}: language selector links EN ↔ NL`,
      d.switchTo.some((a) => a.endsWith(`=${en}`)) && e.switchTo.some((a) => a.endsWith(`=${nl}`)),
      `nl→ ${d.switchTo
        .filter((a) => a.includes("/en"))
        .slice(0, 2)
        .join(" ")}`,
    );
  }
  const hdr = await p.eval(`fetch('/nl').then(r => r.headers.get('x-robots-tag') ?? '')`);
  const robots = await p.eval(`fetch('/robots.txt').then(r => r.text())`);
  pass(
    F,
    "noindex kept (X-Robots-Tag + robots.txt)",
    /noindex/.test(hdr) && /Disallow: \//.test(robots),
    hdr,
  );
  const sm = await p.eval(`fetch('/sitemap.xml').then(r => r.text())`).catch(() => "");
  pass(
    F,
    "sitemap lists the Dutch pages and products",
    sm.includes(`/nl/products/${PRODUCT}`) && /\/nl\/about-us/.test(sm),
    `${(sm.match(/\/nl[/<]/g) ?? []).length} Dutch URLs`,
  );
  await p.go(`${BV}/nl`);
  // The language selector's links (hreflang) lead to English on purpose; every other link stays Dutch.
  const links = await p.eval(
    `[...new Set([...document.querySelectorAll('header a[href]:not([hreflang]), footer a[href]:not([hreflang])')].map(a => a.getAttribute('href')).filter(h => h.startsWith('/') && !h.startsWith('//')))]`,
  );
  const broken = [];
  for (const h of links) {
    const st = await p.eval(
      `fetch(${JSON.stringify(h)}, { redirect: 'follow' }).then(r => r.status, () => 0)`,
    );
    if (st !== 200) broken.push(`${h}:${st}`);
  }
  pass(
    F,
    "every Dutch header/footer link answers 200 and stays Dutch",
    links.length > 0 && broken.length === 0 && links.every((h) => !h.startsWith("/en")),
    `${links.length} links${broken.length ? `, broken ${broken.join(" ")}` : ""}`,
  );
  // No English fallback: a page without a Dutch translation answers 404 (the E2E test pages).
  const missing = await p.go(`${BV}/nl/${slug}`);
  pass(
    F,
    "a page without Dutch translation is 404 (no English fallback)",
    missing === 404,
    `HTTP ${missing}`,
  );
  const privacy = await p.go(`${BV}/nl/privacy`);
  rec(
    F,
    "INFO",
    "Dutch privacy policy (legal text not published: DRAFT, review required)",
    `HTTP ${privacy}`,
  );

  // Admin: Sites shows NL public with the switch; Translations shows the AI drafts to review.
  const ad = await newPage();
  pass(F, "publisher signs in (admin)", await loginUi(ad, "publisher", "en"));
  for (const w of WIDTHS) {
    await ad.viewport(w);
    await ad.go(`${AD}/sites`);
    await waitFor(
      ad,
      "location.pathname === '/sites' && /Hide from visitors|Make public/.test(document.body.textContent)",
    );
    const t = await ad.eval(ADMIN_TEXT);
    const l = await ad.eval(LAYOUT);
    pass(
      F,
      `admin Sites: nl public + "Hide from visitors" @${w}px`,
      /nl[\s\S]{0,40}public/i.test(t) && /Hide from visitors/.test(t) && l.scroll <= l.inner,
      `overflow ${l.scroll - l.inner}px`,
    );
    if (w !== 606) await ad.shot(`${F}-admin-sites-${w}`);
    await ad.go(`${AD}/translations`);
    await waitFor(
      ad,
      "location.pathname === '/translations' && /waiting for review/.test(document.body.textContent)",
    );
    const tt = await ad.eval(ADMIN_TEXT);
    const tl = await ad.eval(LAYOUT);
    pass(
      F,
      `admin Translations: AI drafts waiting for review @${w}px`,
      /AI drafts waiting for review/.test(tt) &&
        /\d+ waiting for review/.test(tt) &&
        tl.scroll <= tl.inner,
      (tt.match(/\d+ waiting for review/) ?? [""])[0],
    );
    if (w !== 606) await ad.shot(`${F}-admin-translations-${w}`);
  }
  const cmsCtx = (await ad.api("GET", "/api/v1/admin/cms/context")).json;
  const bvId = cmsCtx.sites.find((s) => s.key === "BV").id;
  const nlPages =
    (await ad.api("GET", `/api/v1/admin/cms/sites/${bvId}/pages?locale=nl`)).json?.items ?? [];
  const team =
    nlPages.find((x) => x.path === "/our-team") ?? nlPages.find((x) => x.kind === "TEMPLATE");
  pass(
    F,
    "Dutch pages listed in the admin",
    nlPages.length > 0 && !!team,
    `${nlPages.length} pages`,
  );
  if (team) {
    await ad.viewport(1440);
    await ad.go(`${AD}/content/${team.id}`);
    await waitFor(
      ad,
      `location.pathname.endsWith(${JSON.stringify(team.id)}) && ([document.body.textContent, ...[...document.querySelectorAll('input, textarea')].map(e => e.value)].join(' ')).includes(${JSON.stringify(team.title)})`,
    );
    const et = await ad.eval(ADMIN_TEXT);
    pass(F, "Dutch page editor opens with its Dutch title", et.includes(team.title), team.title);
    await ad.shot(`${F}-admin-nl-editor-1440`);
    // Edit: save the Dutch draft unchanged (a new draft version) and publish it again.
    const full = (await ad.api("GET", `/api/v1/admin/cms/pages/${team.id}`)).json.page;
    const save = await ad.api("POST", `/api/v1/admin/cms/pages/${team.id}/draft`, {
      version: full.version,
      title: full.title,
      slug: full.slug,
      seo: full.seo,
      content: full.content,
    });
    const after = (await ad.api("GET", `/api/v1/admin/cms/pages/${team.id}`)).json.page;
    const rp = await ad.api("POST", `/api/v1/admin/cms/pages/${team.id}/publish`, {
      version: after.version,
    });
    pass(
      F,
      "Dutch draft saved and published again (content unchanged)",
      save.status === 200 && rp.status === 200,
      `save ${save.status}, publish ${rp.status}`,
    );
    // Unpublish → 404 → republish → 200.
    const cur = (await ad.api("GET", `/api/v1/admin/cms/pages/${team.id}`)).json.page;
    const un = await ad.api("POST", `/api/v1/admin/cms/pages/${team.id}/unpublish`, {
      publicationVersion: cur.publication?.version,
    });
    const gone = await p.go(`${BV}/nl${team.path}`);
    const again = (await ad.api("GET", `/api/v1/admin/cms/pages/${team.id}`)).json.page;
    const re = await ad.api("POST", `/api/v1/admin/cms/pages/${team.id}/publish`, {
      version: again.version,
    });
    const back = await p.go(`${BV}/nl${team.path}`);
    pass(
      F,
      "Dutch page unpublished (404) and republished (200)",
      un.status === 200 && gone === 404 && re.status === 200 && back === 200,
      `unpublish ${un.status}/${gone}, republish ${re.status}/${back}`,
    );
  }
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
