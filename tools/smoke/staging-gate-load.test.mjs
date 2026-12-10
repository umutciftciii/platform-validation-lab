// DP-535: the gate under concurrent logins (infra/docker/staging/gate/gate.mjs). The OOM of
// 2026-12-10 came from scrypt (32 MiB a check) running on the event loop while health-check Node
// processes piled up; checks now run off the event loop, one at a time, through a bounded queue.
// These tests pin the queue, the rate limit under a burst and the responsiveness of session checks.
// No dependencies; the password below exists only in this test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { createGate, createLimiter, hashPassword } from "../../infra/docker/staging/gate/gate.mjs";

const PASSWORD = "test-only-gate-password-0535";
const HASH = hashPassword(PASSWORD);
const HOST = "stg.example.test";

async function startGate(options = {}) {
  const gate = createGate({ passwordHash: HASH, sessionHours: 1, log: () => {}, ...options });
  const server = createServer(gate.handler);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const call = (method, path, headers = {}, body) =>
    new Promise((resolve, reject) => {
      const req = request(
        { host: "127.0.0.1", port, method, path, headers: { host: HOST, ...headers } },
        (res) => {
          res.resume();
          res.on("end", () => resolve({ status: res.statusCode, headers: res.headers }));
        },
      );
      req.on("error", reject);
      if (body !== undefined) req.write(body);
      req.end();
    });
  const login = (password, client) =>
    call(
      "POST",
      "/__gate/login",
      {
        origin: `https://${HOST}`,
        "content-type": "application/x-www-form-urlencoded",
        "x-forwarded-for": client,
      },
      new URLSearchParams({ password, next: "/" }).toString(),
    );
  return { gate, call, login, close: () => new Promise((r) => server.close(r)) };
}
const sid = (res) => /__Host-dp_gate=([^;]*)/.exec(res.headers["set-cookie"]?.[0] ?? "")?.[1];
const count = (results) =>
  results.reduce((m, r) => ({ ...m, [r.status]: (m[r.status] ?? 0) + 1 }), {});

test("limiter: one at a time in arrival order, a full queue refuses, bad settings fail", async () => {
  const limiter = createLimiter({ concurrency: 1, queue: 2 });
  let active = 0;
  let peak = 0;
  const order = [];
  const task = (i) => async () => {
    active++;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 10));
    order.push(i);
    active--;
    return i;
  };
  const runs = [1, 2, 3, 4].map((i) => limiter.run(task(i)));
  assert.equal(runs[3], null, "1 running + 2 waiting: the 4th is refused");
  assert.deepEqual(await Promise.all(runs.slice(0, 3)), [1, 2, 3]);
  assert.deepEqual(order, [1, 2, 3]);
  assert.equal(peak, 1);
  assert.deepEqual(limiter.stats(), { active: 0, waiting: 0 });
  // A failing task frees its slot.
  await assert.rejects(
    limiter.run(async () => {
      throw new Error("x");
    }),
  );
  assert.equal(await limiter.run(async () => "after"), "after");
  for (const bad of [{ concurrency: 0 }, { concurrency: 5 }, { concurrency: 1.5 }, { queue: -1 }])
    assert.throws(() => createLimiter(bad), /DP_GATE_VERIFY_/);
  assert.throws(
    () => createGate({ passwordHash: HASH, verifyConcurrency: 9 }),
    /DP_GATE_VERIFY_CONCURRENCY/,
  );
});

test("1, 5, 10 and 20 logins at once: right ones all get a session, wrong ones all 401", async () => {
  const g = await startGate({ perClientFailures: 5, globalFailures: 100 });
  try {
    for (const n of [1, 5, 10, 20]) {
      const ok = await Promise.all(
        Array.from({ length: n }, (_, i) => g.login(PASSWORD, `198.51.100.${i}`)),
      );
      assert.deepEqual(count(ok), { 303: n }, `${n} right`);
      assert.equal(new Set(ok.map(sid)).size, n, "one session each");
      const bad = await Promise.all(
        Array.from({ length: n }, (_, i) => g.login("wrong", `198.51.101.${n}.${i}`)),
      );
      assert.deepEqual(count(bad), { 401: n }, `${n} wrong`);
    }
    assert.deepEqual(g.gate.verifyStats(), { active: 0, waiting: 0 });
    assert.equal(g.gate.sessionCount(), 36);
  } finally {
    await g.close();
  }
});

test("a burst of wrong passwords from one visitor cannot overshoot the rate limit", async () => {
  const g = await startGate({ perClientFailures: 3, globalFailures: 100 });
  try {
    const res = await Promise.all(Array.from({ length: 8 }, () => g.login("wrong", "192.0.2.99")));
    assert.deepEqual(count(res), { 401: 3, 429: 5 }, "exactly the limit, then locked");
    assert.equal((await g.login(PASSWORD, "192.0.2.99")).status, 429, "locked for the right one");
    assert.equal((await g.login(PASSWORD, "192.0.2.100")).status, 303, "others unaffected");
  } finally {
    await g.close();
  }
});

test("the global limit holds under a burst from many visitors", async () => {
  const g = await startGate({ perClientFailures: 5, globalFailures: 4 });
  try {
    const res = await Promise.all(
      Array.from({ length: 10 }, (_, i) => g.login("wrong", `203.0.113.${i}`)),
    );
    assert.deepEqual(count(res), { 401: 4, 429: 6 });
  } finally {
    await g.close();
  }
});

test("a full queue answers 503 (Retry-After), records no failure and starts no check", async () => {
  const g = await startGate({ verifyQueue: 1, perClientFailures: 2, globalFailures: 100 });
  try {
    const res = await Promise.all(Array.from({ length: 6 }, () => g.login("wrong", "192.0.2.200")));
    const c = count(res);
    assert.ok(c[503] >= 1, `some refused as busy: ${JSON.stringify(c)}`);
    assert.equal(c[401], 2, "only the limit's worth of failures");
    for (const r of res.filter((x) => x.status === 503))
      assert.equal(r.headers["retry-after"], "5");
    // The queue drains; nothing is left running.
    assert.deepEqual(g.gate.verifyStats(), { active: 0, waiting: 0 });
  } finally {
    await g.close();
  }
});

test("visitors already inside are not held up while logins are being checked", async () => {
  const g = await startGate({ globalFailures: 100 });
  try {
    const cookie = `__Host-dp_gate=${sid(await g.login(PASSWORD, "192.0.2.1"))}`;
    let loginsDone = 0;
    const burst = Array.from({ length: 6 }, (_, i) =>
      g.login(PASSWORD, `192.0.2.${10 + i}`).then((r) => {
        loginsDone++;
        return r;
      }),
    );
    // Wait until checks are queued, then ask for the session check of the visitor inside.
    while (g.gate.verifyStats().waiting === 0) await new Promise((r) => setImmediate(r));
    const check = await g.call("GET", "/__gate/check", { cookie });
    assert.equal(check.status, 204);
    assert.ok(loginsDone < 6, `check answered while logins were still queued (${loginsDone}/6)`);
    assert.deepEqual(count(await Promise.all(burst)), { 303: 6 });
    // The existing session survived the burst.
    assert.equal((await g.call("GET", "/__gate/check", { cookie })).status, 204);
  } finally {
    await g.close();
  }
});
