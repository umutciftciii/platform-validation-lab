// DP-517: the staging external access gate. A password page in front of the two ports that
// Tailscale Funnel publishes to the internet (BV and admin, Caddyfile.staging "gated" sites); the
// edge asks it about every request (forward_auth GET /__gate/check) and proxies /__gate/* to it.
//
// A separate layer from the apps: one shared test password opens a browser session of the gate
// only; the admin's own staff login, MFA and roles stay exactly as they are behind it.
//
//   - Password: only its scrypt hash is configured (DP_GATE_PASSWORD_SCRYPT, .env.staging); the
//     password itself is never in the repository, the environment, a log or a response.
//   - Session: a random 256-bit id in a `__Host-` cookie (Secure, HttpOnly, SameSite=Lax), kept in
//     memory with a fixed lifetime. Logout deletes it on the server; a restart ends every session.
//   - Rate limit: failed logins per client address (the edge passes the visitor's address, which
//     it gets from the PROXY protocol header of the Funnel forwarder) and for all clients together.
//   - Fail closed: no hash, a bad hash or a short session lifetime → the gate does not start, and
//     the edge answers 502 for the gated ports while the gate is down.
//   - Memory (DP-535): one scrypt check needs 128·N·r = 32 MiB. Checks run off the event loop
//     (async scrypt) through a bounded FIFO queue, by default one at a time, so the gate's memory
//     stays flat however many logins arrive together and session checks of the visitors already
//     inside are never held up by a login. A full queue answers 503 (not a failure). The rate limit
//     is decided when a queued attempt's turn comes, so attempts queued together cannot overshoot it.
//
// No dependencies (node: modules only); runs with the app image's Node (compose service "gate").
//   node gate.mjs                 serve (port DP_GATE_PORT, default 8080)
//   node gate.mjs hash            read a password on stdin, print its DP_GATE_PASSWORD_SCRYPT value
import { createServer } from "node:http";
import { randomBytes, scrypt, scryptSync, timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";

export const COOKIE = "__Host-dp_gate";
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const MAX_BODY = 4096;

export function hashPassword(password, salt = randomBytes(16)) {
  if (typeof password !== "string" || password.length < 12)
    throw new Error("password: at least 12 characters");
  const hash = scryptSync(password, salt, 32, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString("base64url")}$${hash.toString("base64url")}`;
}

export function parseHash(value) {
  const m = /^scrypt\$(\d+)\$(\d+)\$(\d+)\$([A-Za-z0-9_-]{16,})\$([A-Za-z0-9_-]{43})$/.exec(
    (value ?? "").trim(),
  );
  if (!m) throw new Error("DP_GATE_PASSWORD_SCRYPT is missing or malformed (node gate.mjs hash)");
  const [N, r, p] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (N < 16384 || r < 8 || p < 1)
    throw new Error("DP_GATE_PASSWORD_SCRYPT parameters are too weak");
  return { N, r, p, salt: Buffer.from(m[4], "base64url"), hash: Buffer.from(m[5], "base64url") };
}

function verifyPassword(parsed, password) {
  return new Promise((resolve, reject) => {
    scrypt(
      String(password ?? ""),
      parsed.salt,
      parsed.hash.length,
      { N: parsed.N, r: parsed.r, p: parsed.p, maxmem: 128 * parsed.N * parsed.r * 2 },
      (error, got) => (error ? reject(error) : resolve(timingSafeEqual(got, parsed.hash))),
    );
  });
}

/**
 * DP-535: at most `concurrency` tasks at a time, at most `queue` more waiting (FIFO). `run` returns
 * the task's promise, or null when the queue is full (nothing is started then).
 */
export function createLimiter({ concurrency = 1, queue = 32 } = {}) {
  if (!(Number.isInteger(concurrency) && concurrency >= 1 && concurrency <= 4))
    throw new Error("DP_GATE_VERIFY_CONCURRENCY must be 1–4");
  if (!(Number.isInteger(queue) && queue >= 0 && queue <= 256))
    throw new Error("DP_GATE_VERIFY_QUEUE must be 0–256");
  let active = 0;
  const waiting = [];
  const next = () => {
    while (active < concurrency && waiting.length) {
      const { task, resolve, reject } = waiting.shift();
      active++;
      Promise.resolve()
        .then(task)
        .then(resolve, reject)
        .finally(() => {
          active--;
          next();
        });
    }
  };
  return {
    run(task) {
      if (active >= concurrency && waiting.length >= queue) return null;
      return new Promise((resolve, reject) => {
        waiting.push({ task, resolve, reject });
        next();
      });
    },
    stats: () => ({ active, waiting: waiting.length }),
  };
}

/** A same-site path to return to after login; anything else becomes "/". */
export function safeNext(value) {
  const v = typeof value === "string" ? value : "";
  if (!v.startsWith("/") || v.startsWith("//") || v.startsWith("/\\") || v.startsWith("/__gate"))
    return "/";
  if (v.length > 2000 || /[\u0000-\u001f]/.test(v)) return "/";
  return v;
}

function cookieValue(header, name) {
  for (const part of String(header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

/** The visitor: the last X-Forwarded-For entry, which the edge (the only hop) appended. */
function clientOf(req) {
  const xff = String(req.headers["x-forwarded-for"] ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return xff.at(-1) ?? req.socket.remoteAddress ?? "unknown";
}

export function createGate(options) {
  const parsed = parseHash(options.passwordHash);
  const ttlMs = Number(options.sessionHours ?? 12) * 3600_000;
  if (!(ttlMs >= 600_000 && ttlMs <= 7 * 24 * 3600_000))
    throw new Error("DP_GATE_SESSION_HOURS must be 0.17–168");
  const now = options.now ?? (() => Date.now());
  const log =
    options.log ??
    ((event) => console.log(JSON.stringify({ at: new Date(now()).toISOString(), ...event })));
  const limits = {
    perClient: options.perClientFailures ?? 5,
    global: options.globalFailures ?? 30,
    windowMs: options.windowMs ?? 15 * 60_000,
    maxSessions: options.maxSessions ?? 500,
  };
  const verifier = createLimiter({
    concurrency: Number(options.verifyConcurrency ?? 1),
    queue: Number(options.verifyQueue ?? 32),
  });
  const sessions = new Map(); // id -> expiresAt
  const failures = new Map(); // client -> [timestamps]
  let globalFailures = [];

  const prune = () => {
    const t = now();
    for (const [id, exp] of sessions) if (exp <= t) sessions.delete(id);
    for (const [c, list] of failures) {
      const kept = list.filter((x) => x > t - limits.windowMs);
      if (kept.length) failures.set(c, kept);
      else failures.delete(c);
    }
    globalFailures = globalFailures.filter((x) => x > t - limits.windowMs);
  };
  const locked = (client) =>
    (failures.get(client)?.length ?? 0) >= limits.perClient ||
    globalFailures.length >= limits.global;
  const sessionOf = (req) => {
    const id = cookieValue(req.headers.cookie, COOKIE);
    if (!id || !/^[A-Za-z0-9_-]{43}$/.test(id)) return undefined;
    const exp = sessions.get(id);
    if (exp === undefined || exp <= now()) {
      sessions.delete(id);
      return undefined;
    }
    return id;
  };

  const SECURITY_HEADERS = {
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin",
    "X-Frame-Options": "DENY",
    "Content-Security-Policy":
      "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  };
  const send = (res, status, headers, body = "") => {
    res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
    res.end(body);
  };
  const clearCookie = `${COOKIE}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax`;

  const page = (title, inner) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="robots" content="noindex, nofollow"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title><style>
body{font:16px/1.5 system-ui,sans-serif;background:#f4f5f7;color:#1c2430;display:grid;place-items:center;min-height:100vh;margin:0}
main{background:#fff;border-radius:12px;box-shadow:0 2px 12px #0002;padding:32px;max-width:380px;width:calc(100% - 48px)}
h1{font-size:20px;margin:0 0 4px}p{margin:0 0 16px;color:#4a5568;font-size:14px}
label{display:block;font-size:14px;margin-bottom:6px}input{width:100%;box-sizing:border-box;padding:10px;font-size:16px;border:1px solid #cbd2dc;border-radius:8px}
button{margin-top:16px;width:100%;padding:10px;font-size:16px;border:0;border-radius:8px;background:#0b4f8a;color:#fff;cursor:pointer}
.err{color:#b42318;font-size:14px;margin:12px 0 0}.ok{color:#1d6b3a;font-size:14px;margin:0 0 12px}
</style></head><body><main>${inner}</main></body></html>`;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const loginPage = (next, message, kind = "err") =>
    page(
      "Dream Petroleum — test environment",
      `<h1>Dream Petroleum — test environment</h1>
<p>Test ortamı / staging. Erişim şifresi gereklidir. Access password required.</p>
${kind === "ok" && message ? `<p class="ok">${esc(message)}</p>` : ""}
<form method="post" action="/__gate/login" autocomplete="off">
<input type="hidden" name="next" value="${esc(next)}">
<label for="pw">Erişim şifresi / Access password</label>
<input id="pw" name="password" type="password" required autofocus autocomplete="current-password">
<button type="submit">Giriş / Enter</button>
${kind === "err" && message ? `<p class="err">${esc(message)}</p>` : ""}
</form>`,
    );

  const tooMany = (res) =>
    send(
      res,
      429,
      {
        "Content-Type": "text/html; charset=utf-8",
        "Retry-After": String(Math.ceil(limits.windowMs / 1000)),
      },
      loginPage(
        "/",
        "Çok fazla hatalı deneme; lütfen daha sonra tekrar deneyin. Too many attempts; try again later.",
      ),
    );

  /**
   * A form POST must come from the gated origin itself (the edge keeps the visitor's Host). A
   * browser may send `Origin: null` for a form post (privacy settings, a no-referrer policy); then
   * only its own Sec-Fetch-Site: same-origin counts.
   */
  const sameOrigin = (req) => {
    const origin = req.headers.origin;
    const host = req.headers.host;
    if (!host) return false;
    if (origin !== undefined && origin !== "null") return origin === `https://${host}`;
    return req.headers["sec-fetch-site"] === "same-origin";
  };

  const readForm = (req) =>
    new Promise((resolve) => {
      const type = String(req.headers["content-type"] ?? "")
        .split(";")[0]
        .trim()
        .toLowerCase();
      if (type !== "application/x-www-form-urlencoded") {
        req.resume();
        resolve(null);
        return;
      }
      let size = 0;
      const chunks = [];
      req.on("data", (c) => {
        size += c.length;
        if (size > MAX_BODY) {
          req.destroy();
          resolve(null);
        } else chunks.push(c);
      });
      req.on("end", () => resolve(new URLSearchParams(Buffer.concat(chunks).toString("utf8"))));
      req.on("error", () => resolve(null));
    });

  async function handle(req, res) {
    const url = new URL(req.url ?? "/", "http://gate.invalid");
    const method = (req.method ?? "GET").toUpperCase();
    prune();

    if (url.pathname === "/healthz") return send(res, 200, { "Content-Type": "text/plain" }, "ok");

    // forward_auth: the edge forwards the original request's headers (no body).
    if (url.pathname === "/__gate/check") {
      if (sessionOf(req)) return send(res, 204, {});
      const fwdMethod = String(req.headers["x-forwarded-method"] ?? "GET").toUpperCase();
      const fwdUri = String(req.headers["x-forwarded-uri"] ?? "/");
      const accept = String(req.headers.accept ?? "");
      const mode = req.headers["sec-fetch-mode"];
      const navigation =
        (fwdMethod === "GET" || fwdMethod === "HEAD") &&
        accept.includes("text/html") &&
        (mode === undefined || mode === "navigate");
      if (navigation) {
        return send(res, 302, {
          Location: `/__gate/login?next=${encodeURIComponent(safeNext(fwdUri))}`,
        });
      }
      return send(
        res,
        401,
        { "Content-Type": "application/json" },
        JSON.stringify({ error: "ACCESS_GATE_REQUIRED" }),
      );
    }

    if (url.pathname === "/__gate/login" && (method === "GET" || method === "HEAD")) {
      if (sessionOf(req))
        return send(res, 303, { Location: safeNext(url.searchParams.get("next")) });
      const out = url.searchParams.get("out") === "1";
      return send(
        res,
        200,
        { "Content-Type": "text/html; charset=utf-8" },
        loginPage(
          safeNext(url.searchParams.get("next")),
          out ? "Çıkış yapıldı. Signed out." : "",
          "ok",
        ),
      );
    }

    if (url.pathname === "/__gate/login" && method === "POST") {
      const client = clientOf(req);
      if (!sameOrigin(req)) {
        req.resume();
        log({ event: "gate.login.rejected", reason: "origin", client });
        return send(res, 403, { "Content-Type": "text/plain" }, "Forbidden");
      }
      if (locked(client)) {
        req.resume();
        log({ event: "gate.login.locked", client, global: globalFailures.length });
        return tooMany(res);
      }
      const form = await readForm(req);
      const next = safeNext(form?.get("next"));
      // The lock is decided again when this attempt's turn comes, and a failure is recorded
      // before the next attempt's turn: attempts queued together (one at a time by default)
      // cannot overshoot the limit. A locked attempt costs no scrypt.
      const recordFailure = () => {
        const t = now();
        failures.set(client, [...(failures.get(client) ?? []), t]);
        globalFailures.push(t);
        return "failed";
      };
      const outcome = form
        ? verifier.run(async () => {
            if (locked(client)) return "locked";
            const ok = await verifyPassword(parsed, form.get("password"));
            return ok ? "ok" : recordFailure();
          })
        : Promise.resolve(recordFailure());
      if (outcome === null) {
        log({ event: "gate.login.busy", client, ...verifier.stats() });
        return send(
          res,
          503,
          { "Content-Type": "text/html; charset=utf-8", "Retry-After": "5" },
          loginPage(
            next,
            "Sistem meşgul; birkaç saniye sonra tekrar deneyin. Busy; try again shortly.",
          ),
        );
      }
      const result = await outcome;
      if (result === "locked") {
        log({ event: "gate.login.locked", client, global: globalFailures.length });
        return tooMany(res);
      }
      if (result === "ok") {
        if (sessions.size >= limits.maxSessions) {
          // Oldest first (Map keeps insertion order).
          sessions.delete(sessions.keys().next().value);
        }
        const id = randomBytes(32).toString("base64url");
        sessions.set(id, now() + ttlMs);
        failures.delete(client);
        log({ event: "gate.login.ok", client, sessions: sessions.size });
        return send(res, 303, {
          Location: next,
          "Set-Cookie": `${COOKIE}=${id}; Path=/; Max-Age=${Math.floor(ttlMs / 1000)}; Secure; HttpOnly; SameSite=Lax`,
        });
      }
      log({
        event: "gate.login.failed",
        client,
        clientFailures: failures.get(client).length,
        global: globalFailures.length,
      });
      return send(
        res,
        401,
        { "Content-Type": "text/html; charset=utf-8" },
        loginPage(next, "Şifre hatalı. Wrong password."),
      );
    }

    if (url.pathname === "/__gate/logout" && (method === "GET" || method === "HEAD")) {
      return send(
        res,
        200,
        { "Content-Type": "text/html; charset=utf-8" },
        page(
          "Sign out",
          `<h1>Test ortamından çıkış / Sign out</h1><p>Erişim kapısı oturumu kapanır; uygulama oturumları ayrıdır.</p>
<form method="post" action="/__gate/logout"><button type="submit">Çıkış / Sign out</button></form>`,
        ),
      );
    }
    if (url.pathname === "/__gate/logout" && method === "POST") {
      req.resume();
      if (!sameOrigin(req)) return send(res, 403, { "Content-Type": "text/plain" }, "Forbidden");
      const id = cookieValue(req.headers.cookie, COOKIE);
      if (id) sessions.delete(id);
      log({ event: "gate.logout", client: clientOf(req), sessions: sessions.size });
      return send(res, 303, { Location: "/__gate/login?out=1", "Set-Cookie": clearCookie });
    }

    req.resume();
    return send(res, 404, { "Content-Type": "text/plain" }, "Not found");
  }

  return {
    handler: (req, res) => {
      handle(req, res).catch((error) => {
        log({ event: "gate.error", message: String(error?.message ?? error) });
        if (!res.headersSent) send(res, 500, { "Content-Type": "text/plain" }, "Error");
        else res.destroy();
      });
    },
    sessionCount: () => sessions.size,
    verifyStats: () => verifier.stats(),
  };
}

async function main() {
  if (process.argv[2] === "hash") {
    const chunks = [];
    for await (const c of process.stdin) chunks.push(c);
    process.stdout.write(
      `${hashPassword(
        Buffer.concat(chunks)
          .toString("utf8")
          .replace(/\r?\n$/, ""),
      )}\n`,
    );
    return;
  }
  const gate = createGate({
    passwordHash: process.env.DP_GATE_PASSWORD_SCRYPT,
    sessionHours: process.env.DP_GATE_SESSION_HOURS || 12,
    verifyConcurrency: process.env.DP_GATE_VERIFY_CONCURRENCY || 1,
    verifyQueue: process.env.DP_GATE_VERIFY_QUEUE || 32,
  });
  const port = Number(process.env.DP_GATE_PORT || 8080);
  const server = createServer(gate.handler);
  server.headersTimeout = 10_000;
  server.requestTimeout = 15_000;
  server.listen(port, "0.0.0.0", () =>
    console.log(JSON.stringify({ event: "gate.listening", port })),
  );
  const stop = () => server.close(() => process.exit(0));
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(`gate: ${error.message}`);
    process.exit(1);
  });
}
