/**
 * EMAIL-SETUP E2: isolated IMAP and SMTP servers for the unit tests, on 127.0.0.1 and a free port,
 * in this process (no Docker, no outside network). Certificates are made at run time: a test CA
 * and a server certificate for `mail.dream-test.example`, plus an untrusted self-signed one
 * (certificate errors). The adapters reach them through an injected MailNet (the name resolves to
 * 127.0.0.1 only here; production refuses every such address).
 *
 * The IMAP server speaks the subset imapflow uses: greeting with capabilities, STARTTLS,
 * AUTHENTICATE PLAIN, CAPABILITY, LIST / LSUB (with \Sent), EXAMINE / SELECT (UIDVALIDITY, UIDNEXT),
 * UID SEARCH (UID set, SINCE, HEADER), UID FETCH (UID, RFC822.SIZE, INTERNALDATE,
 * BODY.PEEK[HEADER.FIELDS (...)] (EMAIL-SETUP E3), BODY.PEEK[] and
 * partial), APPEND (synchronising literal; APPENDUID), NOOP, CLOSE, LOGOUT. Tests change folders,
 * UIDVALIDITY and failures directly.
 */
import { once } from "node:events";
import {
  createServer as createNetServer,
  type AddressInfo,
  type Server,
  type Socket,
} from "node:net";
import { createSecureContext, createServer as createTlsServer, TLSSocket } from "node:tls";
import { generate } from "selfsigned";
import { SMTPServer } from "smtp-server";

export const TEST_HOST = "mail.dream-test.example";

export interface TestCerts {
  ca: string;
  key: string;
  cert: string;
  /** An untrusted self-signed certificate for the same name. */
  selfKey: string;
  selfCert: string;
}

export async function makeCerts(): Promise<TestCerts> {
  const now = new Date();
  const ca = await generate([{ name: "commonName", value: "Dream Test CA" }], {
    keyType: "ec",
    algorithm: "sha256",
    notBeforeDate: new Date(now.getTime() - 86_400_000),
    notAfterDate: new Date(now.getTime() + 86_400_000),
    extensions: [
      { name: "basicConstraints", cA: true, critical: true },
      { name: "keyUsage", keyCertSign: true, cRLSign: true, critical: true },
    ],
  });
  const server = await generate([{ name: "commonName", value: TEST_HOST }], {
    keyType: "ec",
    algorithm: "sha256",
    notBeforeDate: new Date(now.getTime() - 86_400_000),
    notAfterDate: new Date(now.getTime() + 86_400_000),
    ca: { key: ca.private, cert: ca.cert },
    extensions: [
      { name: "subjectAltName", altNames: [{ type: 2, value: TEST_HOST }] },
      { name: "extKeyUsage", serverAuth: true },
    ],
  });
  const self = await generate([{ name: "commonName", value: TEST_HOST }], {
    keyType: "ec",
    algorithm: "sha256",
    notBeforeDate: new Date(now.getTime() - 86_400_000),
    notAfterDate: new Date(now.getTime() + 86_400_000),
    extensions: [{ name: "subjectAltName", altNames: [{ type: 2, value: TEST_HOST }] }],
  });
  return {
    ca: ca.cert,
    key: server.private,
    cert: server.cert,
    selfKey: self.private,
    selfCert: self.cert,
  };
}

// --- IMAP --------------------------------------------------------------------------------------

export interface StoredMessage {
  uid: number;
  raw: Buffer;
  internalDate: Date;
  flags: string[];
}

export interface TestFolder {
  name: string;
  specialUse: string | null;
  uidValidity: number;
  uidNext: number;
  messages: StoredMessage[];
}

export interface ImapTestOptions {
  certs: TestCerts;
  /** "tls" (993-like) or "starttls" (143-like). */
  security: "tls" | "starttls";
  user: string;
  pass: string;
  /** Present the untrusted self-signed certificate. */
  selfSigned?: boolean;
  /** Accept the TCP connection and never greet (timeout tests). */
  silent?: boolean;
  /** STARTTLS port that does not offer STARTTLS. */
  noStarttls?: boolean;
}

const quote = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

function imapDate(d: Date): string {
  const m = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getUTCDate())}-${m[d.getUTCMonth()]}-${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} +0000`;
}

/** Tokens of an IMAP command line: atoms, quoted strings, parenthesised lists (flat). */
function tokens(line: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < line.length) {
    const c = line[i]!;
    if (c === " ") {
      i++;
    } else if (c === '"') {
      let v = "";
      i++;
      while (i < line.length && line[i] !== '"') {
        if (line[i] === "\\") i++;
        v += line[i++] ?? "";
      }
      i++;
      out.push(v);
    } else if (c === "(" || c === ")") {
      out.push(c);
      i++;
    } else {
      let v = "";
      while (i < line.length && line[i] !== " " && line[i] !== ")" && line[i] !== "(") {
        // keep BODY.PEEK[...]<...> together
        if (line[i] === "[") {
          const end = line.indexOf("]", i);
          v += line.slice(i, end + 1);
          i = end + 1;
          continue;
        }
        v += line[i++];
      }
      out.push(v);
    }
  }
  return out;
}

function inSet(uid: number, set: string, max: number): boolean {
  return set.split(",").some((part) => {
    const [a, b] = part.split(":");
    const lo = a === "*" ? max : Number(a);
    if (b === undefined) return uid === lo;
    const hi = b === "*" ? Math.max(max, lo) : Number(b);
    return uid >= Math.min(lo, hi) && uid <= Math.max(lo, hi);
  });
}

export class ImapTestServer {
  readonly folders = new Map<string, TestFolder>();
  /** Every command line received (tests check e.g. that nothing selected read-write). */
  readonly commands: string[] = [];
  logins = 0;
  private server: Server | null = null;
  port = 0;

  constructor(readonly options: ImapTestOptions) {
    this.folders.set("INBOX", {
      name: "INBOX",
      specialUse: null,
      uidValidity: 1,
      uidNext: 1,
      messages: [],
    });
    this.folders.set("Sent", {
      name: "Sent",
      specialUse: "\\Sent",
      uidValidity: 7,
      uidNext: 1,
      messages: [],
    });
  }

  add(folder: string, raw: string | Buffer, internalDate = new Date()): number {
    const f = this.folders.get(folder)!;
    const uid = f.uidNext++;
    f.messages.push({
      uid,
      raw: Buffer.isBuffer(raw) ? raw : Buffer.from(raw, "utf8"),
      internalDate,
      flags: [],
    });
    return uid;
  }

  /** The server renumbers a folder (new UIDVALIDITY, UIDs from 1 again). */
  renumber(folder: string): void {
    const f = this.folders.get(folder)!;
    f.uidValidity += 100;
    f.uidNext = 1;
    for (const m of f.messages) m.uid = f.uidNext++;
  }

  async start(): Promise<number> {
    const o = this.options;
    const context = createSecureContext({
      key: o.selfSigned ? o.certs.selfKey : o.certs.key,
      cert: o.selfSigned ? o.certs.selfCert : o.certs.cert,
    });
    const handler = (socket: Socket) => this.session(socket, context);
    this.server =
      o.security === "tls"
        ? createTlsServer(
            {
              key: o.selfSigned ? o.certs.selfKey : o.certs.key,
              cert: o.selfSigned ? o.certs.selfCert : o.certs.cert,
            },
            (s) => handler(s as unknown as Socket),
          )
        : createNetServer(handler);
    this.server.on("tlsClientError", () => undefined);
    this.server.listen(0, "127.0.0.1");
    await once(this.server, "listening");
    this.port = (this.server.address() as AddressInfo).port;
    return this.port;
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    this.server.close();
    this.server = null;
  }

  private capabilities(secure: boolean): string {
    const caps = ["IMAP4rev1", "SPECIAL-USE", "UIDPLUS"];
    if (!secure && this.options.security === "starttls" && !this.options.noStarttls)
      caps.push("STARTTLS", "LOGINDISABLED");
    if (secure || this.options.security === "tls") caps.push("AUTH=PLAIN");
    return caps.join(" ");
  }

  private session(raw: Socket, context: ReturnType<typeof createSecureContext>): void {
    let socket: Socket = raw;
    let secure = this.options.security === "tls";
    let authed = false;
    let selected: TestFolder | null = null;
    let buffer = Buffer.alloc(0);
    let pending:
      | { tag: string; kind: "auth" }
      | { tag: string; kind: "append"; folder: string; size: number; flags: string[] }
      | null = null;
    socket.on("error", () => undefined);
    if (this.options.silent) return;
    const send = (s: string | Buffer) => {
      if (!socket.destroyed) socket.write(s);
    };
    send(`* OK [CAPABILITY ${this.capabilities(secure)}] Dream test IMAP ready\r\n`);

    const handleLine = (line: string) => {
      this.commands.push(line);
      const [tag = "*", cmdRaw = "", ...rest] = tokens(line);
      let cmd = cmdRaw.toUpperCase();
      let args = rest;
      let uidMode = false;
      if (cmd === "UID") {
        uidMode = true;
        cmd = (args[0] ?? "").toUpperCase();
        args = args.slice(1);
      }
      const ok = (text = "completed") => send(`${tag} OK ${text}\r\n`);
      switch (cmd) {
        case "CAPABILITY":
          send(`* CAPABILITY ${this.capabilities(secure)}\r\n`);
          return ok();
        case "NOOP":
          return ok();
        case "STARTTLS": {
          if (secure || this.options.noStarttls) return send(`${tag} BAD no STARTTLS\r\n`);
          ok("Begin TLS");
          socket.removeAllListeners("data");
          const tlsSocket = new TLSSocket(socket, { isServer: true, secureContext: context });
          tlsSocket.on("error", () => undefined);
          socket = tlsSocket as unknown as Socket;
          secure = true;
          buffer = Buffer.alloc(0);
          socket.on("data", onData);
          return;
        }
        case "AUTHENTICATE": {
          if (!secure) return send(`${tag} NO [PRIVACYREQUIRED] TLS first\r\n`);
          pending = { tag, kind: "auth" };
          if (args[1]) return handleAuth(args[1]);
          return send("+ \r\n");
        }
        case "LOGIN":
          return send(`${tag} NO LOGIN disabled\r\n`);
        case "LIST":
        case "LSUB": {
          if (!authed) return send(`${tag} BAD not authenticated\r\n`);
          const pattern = args[1] ?? "*";
          // LIST "" "": the hierarchy delimiter only (RFC 3501 6.3.8).
          if (pattern === "") {
            send(`* ${cmd} (\\Noselect) "/" ""\r\n`);
            return ok();
          }
          for (const f of this.folders.values()) {
            if (pattern !== "*" && pattern !== "%" && pattern !== f.name) continue;
            const flags = ["\\HasNoChildren", ...(f.specialUse ? [f.specialUse] : [])].join(" ");
            send(`* ${cmd} (${flags}) "/" ${quote(f.name)}\r\n`);
          }
          return ok();
        }
        case "SELECT":
        case "EXAMINE": {
          const f = this.folders.get(args[0] ?? "");
          if (!authed || !f) return send(`${tag} NO [NONEXISTENT] no such folder\r\n`);
          selected = f;
          send(`* FLAGS (\\Seen \\Answered \\Flagged \\Deleted \\Draft)\r\n`);
          send(`* OK [PERMANENTFLAGS ()] none\r\n`);
          send(`* ${f.messages.length} EXISTS\r\n* 0 RECENT\r\n`);
          send(`* OK [UIDVALIDITY ${f.uidValidity}] uids\r\n* OK [UIDNEXT ${f.uidNext}] next\r\n`);
          return ok(`[${cmd === "EXAMINE" ? "READ-ONLY" : "READ-WRITE"}] ${cmd} completed`);
        }
        case "CLOSE":
        case "UNSELECT":
          selected = null;
          return ok();
        case "SEARCH": {
          if (!selected) return send(`${tag} BAD no folder\r\n`);
          const max = selected.messages.at(-1)?.uid ?? 0;
          let found = selected.messages;
          for (let i = 0; i < args.length; i++) {
            const a = (args[i] ?? "").toUpperCase();
            if (a === "UID") {
              const set = args[++i]!;
              found = found.filter((m) => inSet(m.uid, set, max));
            } else if (a === "SINCE") {
              const since = new Date(`${args[++i]} 00:00:00 UTC`);
              found = found.filter((m) => m.internalDate.getTime() >= since.getTime());
            } else if (a === "HEADER") {
              const key = (args[++i] ?? "").toLowerCase();
              const value = (args[++i] ?? "").toLowerCase();
              found = found.filter((m) =>
                m.raw
                  .toString("utf8")
                  .split("\r\n\r\n")[0]!
                  .toLowerCase()
                  .split("\r\n")
                  .some((l) => l.startsWith(`${key}:`) && l.includes(value)),
              );
            } else if (/^[0-9*:,]+$/.test(a) && !uidMode) {
              found = found.filter((_, idx) => inSet(idx + 1, a, selected!.messages.length));
            }
          }
          send(`* SEARCH${found.map((m) => ` ${m.uid}`).join("")}\r\n`);
          return ok();
        }
        case "FETCH": {
          if (!selected) return send(`${tag} BAD no folder\r\n`);
          const set = args[0] ?? "";
          const items = args
            .slice(1)
            .filter((t) => t !== "(" && t !== ")")
            .map((t) => t.toUpperCase());
          const max = selected.messages.at(-1)?.uid ?? 0;
          selected.messages.forEach((m, idx) => {
            if (
              !(uidMode ? inSet(m.uid, set, max) : inSet(idx + 1, set, selected!.messages.length))
            )
              return;
            const parts: (string | Buffer)[] = [`* ${idx + 1} FETCH (UID ${m.uid}`];
            for (const it of items) {
              if (it === "RFC822.SIZE") parts.push(` RFC822.SIZE ${m.raw.length}`);
              else if (it === "INTERNALDATE")
                parts.push(` INTERNALDATE "${imapDate(m.internalDate)}"`);
              else if (it === "FLAGS") parts.push(` FLAGS (${m.flags.join(" ")})`);
              else if (it === "BODYSTRUCTURE")
                parts.push(
                  ` BODYSTRUCTURE ("text" "plain" ("charset" "utf-8") NIL NIL "7bit" ${m.raw.length} 1)`,
                );
              else if (/^BODY(?:\.PEEK)?\[HEADER\.FIELDS \(/.test(it)) {
                // EMAIL-SETUP E3: only the named header fields (the sync's Message-ID check).
                const names = (/\(([^)]*)\)/.exec(it)?.[1] ?? "").toLowerCase().split(/\s+/);
                const text = m.raw.toString("latin1");
                const end = text.indexOf("\r\n\r\n");
                const lines = (end >= 0 ? text.slice(0, end) : text).split(/\r\n(?![ \t])/);
                const kept = lines.filter((l) =>
                  names.includes(l.split(":")[0]!.trim().toLowerCase()),
                );
                const body = Buffer.from(kept.map((l) => `${l}\r\n`).join("") + "\r\n", "latin1");
                const label = it.replace(/^BODY\.PEEK/, "BODY");
                parts.push(` ${label} {${body.length}}\r\n`, body);
              } else if (it.startsWith("BODY.PEEK[]") || it.startsWith("BODY[]")) {
                const partial = /<(\d+)\.(\d+)>$/.exec(it);
                const body = partial
                  ? m.raw.subarray(Number(partial[1]), Number(partial[1]) + Number(partial[2]))
                  : m.raw;
                parts.push(` BODY[]${partial ? `<${partial[1]}>` : ""} {${body.length}}\r\n`, body);
              }
            }
            parts.push(")\r\n");
            for (const p of parts) send(p);
          });
          return ok();
        }
        case "APPEND": {
          const folder = args[0] ?? "";
          const lit = /^\{(\d+)\}$/.exec(args.at(-1) ?? "");
          const flags: string[] = [];
          const open = args.indexOf("(");
          if (open >= 0)
            for (let i = open + 1; args[i] !== ")" && i < args.length; i++) flags.push(args[i]!);
          if (!this.folders.has(folder) || !lit) return send(`${tag} NO [TRYCREATE] no folder\r\n`);
          pending = { tag, kind: "append", folder, size: Number(lit[1]), flags };
          return send("+ Ready\r\n");
        }
        case "LOGOUT":
          send("* BYE logging out\r\n");
          ok();
          socket.end();
          return;
        default:
          return send(`${tag} BAD unknown command\r\n`);
      }
    };

    const handleAuth = (b64: string) => {
      const p = pending as { tag: string };
      pending = null;
      const [, user = "", pass = ""] = Buffer.from(b64, "base64").toString("utf8").split("\u0000");
      if (user === this.options.user && pass === this.options.pass) {
        authed = true;
        this.logins++;
        send(`${p.tag} OK [CAPABILITY ${this.capabilities(true)}] authenticated\r\n`);
      } else {
        send(`${p.tag} NO [AUTHENTICATIONFAILED] Invalid credentials\r\n`);
      }
    };

    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        if (pending?.kind === "append") {
          if (buffer.length < pending.size + 2) return;
          const body = buffer.subarray(0, pending.size);
          buffer = buffer.subarray(pending.size);
          const nl = buffer.indexOf("\r\n");
          buffer = buffer.subarray(nl + 2);
          const f = this.folders.get(pending.folder)!;
          const uid = f.uidNext++;
          f.messages.push({
            uid,
            raw: Buffer.from(body),
            internalDate: new Date(),
            flags: pending.flags,
          });
          send(`${pending.tag} OK [APPENDUID ${f.uidValidity} ${uid}] APPEND completed\r\n`);
          pending = null;
          continue;
        }
        const nl = buffer.indexOf("\r\n");
        if (nl < 0) return;
        const line = buffer.subarray(0, nl).toString("utf8");
        buffer = buffer.subarray(nl + 2);
        if (pending?.kind === "auth") handleAuth(line.trim());
        else handleLine(line);
      }
    };
    socket.on("data", onData);
  }
}

// --- SMTP --------------------------------------------------------------------------------------

export interface SmtpReceived {
  from: string;
  to: string[];
  raw: Buffer;
}

export interface SmtpTestOptions {
  certs: TestCerts;
  security: "tls" | "starttls";
  user: string;
  pass: string;
  selfSigned?: boolean;
  /** Reject these recipients (550). */
  rejectRecipients?: string[];
  /** Drop the connection after the message data was received, before answering (uncertain). */
  dropAfterData?: boolean;
  /** Answer the message with 451 (deferred). */
  deferData?: boolean;
}

export class SmtpTestServer {
  readonly received: SmtpReceived[] = [];
  logins = 0;
  private server: SMTPServer | null = null;
  port = 0;

  constructor(readonly options: SmtpTestOptions) {}

  async start(): Promise<number> {
    const o = this.options;
    this.server = new SMTPServer({
      secure: o.security === "tls",
      key: o.selfSigned ? o.certs.selfKey : o.certs.key,
      cert: o.selfSigned ? o.certs.selfCert : o.certs.cert,
      authMethods: ["PLAIN", "LOGIN"],
      allowInsecureAuth: false,
      logger: false,
      disableReverseLookup: true,
      onAuth: (auth, _session, cb) => {
        if (auth.username === o.user && auth.password === o.pass) {
          this.logins++;
          cb(null, { user: auth.username });
        } else {
          cb(Object.assign(new Error("Invalid credentials"), { responseCode: 535 }));
        }
      },
      onRcptTo: (address, _session, cb) => {
        if (o.rejectRecipients?.includes(address.address.toLowerCase())) {
          cb(Object.assign(new Error("No such user"), { responseCode: 550 }));
        } else cb();
      },
      onData: (stream, session, cb) => {
        const chunks: Buffer[] = [];
        stream.on("data", (c: Buffer) => chunks.push(c));
        stream.on("end", () => {
          const raw = Buffer.concat(chunks);
          if (o.dropAfterData) {
            this.received.push({
              from: String(session.envelope.mailFrom && session.envelope.mailFrom.address),
              to: session.envelope.rcptTo.map((r) => r.address),
              raw,
            });
            (session as unknown as { _socket?: { destroy(): void } })._socket?.destroy();
            for (const s of this.sockets) s.destroy();
            return;
          }
          if (o.deferData) return cb(Object.assign(new Error("Try later"), { responseCode: 451 }));
          this.received.push({
            from: session.envelope.mailFrom ? session.envelope.mailFrom.address : "",
            to: session.envelope.rcptTo.map((r) => r.address),
            raw,
          });
          cb();
        });
      },
    });
    this.server.on("error", () => undefined);
    // Track sockets to be able to drop them (dropAfterData).
    const inner = (this.server as unknown as { server: Server }).server;
    inner.on("connection", (s: Socket) => {
      this.sockets.add(s);
      s.on("close", () => this.sockets.delete(s));
    });
    await new Promise<void>((resolve) => this.server!.listen(0, "127.0.0.1", () => resolve()));
    this.port = (inner.address() as AddressInfo).port;
    return this.port;
  }

  private readonly sockets = new Set<Socket>();

  async stop(): Promise<void> {
    if (!this.server) return;
    for (const s of this.sockets) s.destroy();
    await new Promise<void>((resolve) => this.server!.close(() => resolve()));
    this.server = null;
  }
}

/** A TCP port with nothing listening (connection refused). */
export async function closedPort(): Promise<number> {
  const s = createNetServer();
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  const port = (s.address() as AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}
