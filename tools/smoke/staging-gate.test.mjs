// DP-517: the staging external access gate (infra/docker/staging/gate/gate.mjs), exercised over
// real HTTP on a loopback port. No dependencies; the password below exists only in this test.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import {
  COOKIE,
  createGate,
  hashPassword,
  parseHash,
  safeNext,
} from "../../infra/docker/staging/gate/gate.mjs";

const PASSWORD = "test-only-gate-password-0001";
const HOST = "stg.example.test";
let server;
let port;
let clock = 1_000_000;
const events = [];

before(async () => {
  const gate = createGate({
    passwordHash: hashPassword(PASSWORD),
    sessionHours: 1,
    now: () => clock,
    log: (e) => events.push(e),
    perClientFailures: 3,
    globalFailures: 6,
  });
  server = createServer(gate.handler);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  port = server.address().port;
});
after(() => server.close());

function call(method, path, headers = {}, body) {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port, method, path, headers: { host: HOST, ...headers } },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () =>
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString(),
          }),
        );
      },
    );
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}
const form = (fields) => new URLSearchParams(fields).toString();
const login = (password, client = "203.0.113.10", extra = {}) =>
  call(
    "POST",
    "/__gate/login",
    {
      origin: `https://${HOST}`,
      "content-type": "application/x-www-form-urlencoded",
      "x-forwarded-for": client,
      ...extra,
    },
    form({ password, next: "/en/products?q=x" }),
  );
const check = (headers) => call("GET", "/__gate/check", headers);
const sid = (res) => /__Host-dp_gate=([^;]*)/.exec(res.headers["set-cookie"]?.[0] ?? "")?.[1];

test("the hash format is strict and the password never appears in it", () => {
  const h = hashPassword(PASSWORD);
  assert.match(h, /^scrypt\$32768\$8\$1\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]{43}$/);
  assert.ok(!h.includes(PASSWORD));
  assert.throws(() => parseHash(""), /missing or malformed/);
  assert.throws(() => parseHash(undefined), /missing or malformed/);
  assert.throws(() => parseHash(h.replace("$32768$", "$1024$")), /too weak/);
  assert.throws(() => hashPassword("short"), /12 characters/);
  assert.throws(() => createGate({ passwordHash: h, sessionHours: 0 }), /SESSION_HOURS/);
});

test("next is kept on this origin", () => {
  assert.equal(safeNext("/en/products?q=1"), "/en/products?q=1");
  for (const bad of [
    "https://evil.test/",
    "//evil.test",
    "/\\evil.test",
    "/__gate/login",
    "",
    undefined,
    "x",
  ])
    assert.equal(safeNext(bad), "/", String(bad));
});

test("without a session: a page visit goes to the login page, anything else gets 401", async () => {
  const nav = await check({
    accept: "text/html,application/xhtml+xml",
    "sec-fetch-mode": "navigate",
    "x-forwarded-method": "GET",
    "x-forwarded-uri": "/en/products",
  });
  assert.equal(nav.status, 302);
  assert.equal(nav.headers.location, "/__gate/login?next=%2Fen%2Fproducts");
  assert.equal(nav.headers["cache-control"], "no-store");
  for (const h of [
    { accept: "application/json", "x-forwarded-method": "GET", "x-forwarded-uri": "/api/v1/x" },
    { accept: "*/*", "sec-fetch-mode": "cors", "x-forwarded-method": "GET" },
    { accept: "text/html", "x-forwarded-method": "POST", "x-forwarded-uri": "/en/contact" },
    { accept: "application/pdf", "x-forwarded-method": "GET", "x-forwarded-uri": "/media/a.pdf" },
  ]) {
    const r = await check(h);
    assert.equal(r.status, 401, JSON.stringify(h));
    assert.match(r.body, /ACCESS_GATE_REQUIRED/);
  }
  const forged = await check({ cookie: `${COOKIE}=${"A".repeat(43)}`, accept: "application/json" });
  assert.equal(forged.status, 401);
});

test("the login page is a no-store, noindex form without scripts", async () => {
  const r = await call("GET", "/__gate/login?next=%2Fen");
  assert.equal(r.status, 200);
  assert.match(r.body, /name="robots" content="noindex/);
  assert.match(r.body, /name="next" value="\/en"/);
  assert.doesNotMatch(r.body, /<script/i);
  assert.match(r.headers["content-security-policy"], /default-src 'none'/);
  assert.equal(r.headers["referrer-policy"], "same-origin");
  assert.equal(r.headers["x-frame-options"], "DENY");
});

test("login: cross-origin and non-form posts are refused, a wrong password is 401", async () => {
  assert.equal(
    (await login(PASSWORD, "198.51.100.1", { origin: "https://evil.test" })).status,
    403,
  );
  const noOrigin = await call(
    "POST",
    "/__gate/login",
    { "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "cross-site" },
    form({ password: PASSWORD }),
  );
  assert.equal(noOrigin.status, 403);
  // A browser that sends Origin: null (DP-517 staging finding) passes only with its own
  // Sec-Fetch-Site: same-origin.
  const nullCross = await call(
    "POST",
    "/__gate/login",
    {
      origin: "null",
      "sec-fetch-site": "cross-site",
      "content-type": "application/x-www-form-urlencoded",
    },
    form({ password: PASSWORD }),
  );
  assert.equal(nullCross.status, 403);
  const nullSame = await call(
    "POST",
    "/__gate/login",
    {
      origin: "null",
      "sec-fetch-site": "same-origin",
      "content-type": "application/x-www-form-urlencoded",
      "x-forwarded-for": "198.51.100.9",
    },
    form({ password: PASSWORD, next: "/en" }),
  );
  assert.equal(nullSame.status, 303);
  const json = await call(
    "POST",
    "/__gate/login",
    {
      origin: `https://${HOST}`,
      "content-type": "application/json",
      "x-forwarded-for": "198.51.100.2",
    },
    JSON.stringify({ password: PASSWORD }),
  );
  assert.equal(json.status, 401);
  const wrong = await login("not-the-password", "198.51.100.3");
  assert.equal(wrong.status, 401);
  assert.equal(wrong.headers["set-cookie"], undefined);
  assert.ok(!JSON.stringify(events).includes(PASSWORD), "the password is never logged");
});

test("login → session cookie → check passes → logout → check fails again", async () => {
  const ok = await login(PASSWORD, "198.51.100.20");
  assert.equal(ok.status, 303);
  assert.equal(ok.headers.location, "/en/products?q=x");
  const cookie = ok.headers["set-cookie"][0];
  assert.match(
    cookie,
    /^__Host-dp_gate=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=3600; Secure; HttpOnly; SameSite=Lax$/,
  );
  const id = sid(ok);
  assert.equal(
    (await check({ cookie: `a=1; ${COOKIE}=${id}; b=2`, accept: "application/json" })).status,
    204,
  );
  assert.ok(!JSON.stringify(events).includes(id), "the session id is never logged");

  const out = await call("POST", "/__gate/logout", {
    origin: `https://${HOST}`,
    cookie: `${COOKIE}=${id}`,
  });
  assert.equal(out.status, 303);
  assert.equal(out.headers.location, "/__gate/login?out=1");
  assert.match(out.headers["set-cookie"][0], /Max-Age=0/);
  // The old cookie is dead on the server even if a browser kept it.
  assert.equal(
    (await check({ cookie: `${COOKIE}=${id}`, accept: "application/json" })).status,
    401,
  );
});

test("a session expires after its lifetime", async () => {
  const id = sid(await login(PASSWORD, "198.51.100.21"));
  clock += 3600_000 - 1;
  assert.equal((await check({ cookie: `${COOKIE}=${id}` })).status, 204);
  clock += 2;
  assert.equal((await check({ cookie: `${COOKIE}=${id}` })).status, 401);
});

test("rate limit: per client, then for everyone, and the window ends", async () => {
  for (let i = 0; i < 3; i++) assert.equal((await login("wrong", "192.0.2.50")).status, 401);
  const locked = await login(PASSWORD, "192.0.2.50");
  assert.equal(locked.status, 429, "even the right password while locked");
  assert.equal(locked.headers["set-cookie"], undefined);
  assert.ok(Number(locked.headers["retry-after"]) > 0);
  // Another client still gets in until the global budget (6) is spent.
  assert.equal((await login(PASSWORD, "192.0.2.51")).status, 303);
  for (let i = 0; i < 3; i++) await login("wrong", `192.0.2.${60 + i}`);
  assert.equal((await login(PASSWORD, "192.0.2.70")).status, 429, "global limit");
  clock += 15 * 60_000 + 1;
  assert.equal((await login(PASSWORD, "192.0.2.50")).status, 303, "window over");
});
