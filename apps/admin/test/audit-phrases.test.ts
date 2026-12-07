// UI-1 (F-14) + DP-489: the overview's audit sentences cover exactly the event codes the platform
// writes, in English and Turkish, and a code without a sentence never shows as a raw code.
//
// The codes are read from the sources, not from a hand-kept list:
// - every "ns.event" string literal of apps/api/src (not tests) in an audit namespace: codes
//   written as `action: "…"`, chosen in a ternary or a map, or passed to an audit helper;
// - every 'ns.event' literal of the Prisma migrations in an audit namespace: the database
//   triggers' `db.*` codes and the codes SQL functions write;
// - the codes built at run time from a template, expanded from their own source of truth (the
//   permission catalogue's modules, the cross-reference actions, the calendar sync statuses).
// A new code, a new audit namespace or a new code template fails this test until it has its
// sentences (or, for a literal that is not an event, until it is listed as such below).
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CROSS_REFERENCE_ACTIONS } from "@dream/contracts";
import { describe, expect, it } from "vitest";
import { AUDIT_PHRASE_CODES, auditPhrase, auditSentence } from "../lib/i18n/audit-phrases";

const API = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../api");
const API_SRC = path.join(API, "src");
const MIGRATIONS = path.join(API, "prisma/migrations");

/** First segments of the audit codes. A code in another namespace fails "every audit call". */
const AUDIT_NAMESPACES = new Set([
  "admin",
  "ai",
  "audit",
  "automation",
  "calendar",
  "calendar_sync",
  "catalog",
  "cms",
  "crm",
  "customer_portal",
  "db",
  "email",
  "email_tracking",
  "iam",
  "integrations",
  "leads",
  "legal_text",
  "media",
  "member",
  "membership",
  "mfa",
  "notifications",
  "owner",
  "platform",
  "rbac",
  "seo",
  "site",
  "translation",
]);

/** Literals in an audit namespace that are not event codes. */
const NOT_EVENTS = new Set([
  "seo.title", // translation package field names
  "seo.description",
  "iam.user_admin", // fallback key of a map whose values are listed codes
  "iam.owner_designation", // a PostgreSQL setting name
  "media.db.insert", // fault-injection points of the image upload
  "media.put.display",
]);

const CODE = /^[a-z][a-z_]*(?:\.[a-z][a-z_]*){1,2}$/;

function files(dir: string, keep: (name: string) => boolean, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const file = path.join(dir, name);
    if (statSync(file).isDirectory()) files(file, keep, out);
    else if (keep(name)) out.push(file);
  }
  return out;
}

const API_FILES = files(API_SRC, (n) => n.endsWith(".ts") && !n.endsWith(".test.ts"));
const SQL_FILES = files(MIGRATIONS, (n) => n === "migration.sql");
const read = (f: string) => readFileSync(f, "utf8");

function literalCodes(sources: string[], quote: '"' | "'"): Set<string> {
  const out = new Set<string>();
  const re = new RegExp(`${quote}([a-z][a-z_]*(?:\\.[a-z][a-z_]*){1,2})${quote}`, "g");
  for (const file of sources)
    for (const m of read(file).matchAll(re))
      if (AUDIT_NAMESPACES.has(m[1]!.split(".")[0]!) && !NOT_EVENTS.has(m[1]!)) out.add(m[1]!);
  return out;
}

/** Modules of the permission catalogue: `<module>.access_denied` (iam/staff/access.ts). */
function permissionModules(): string[] {
  const src = read(path.join(API_SRC, "iam/catalog.ts"));
  const mods = [...src.matchAll(/perm\(\s*"[^"]+",\s*"[^"]+",\s*"([a-z_]+)"/g)].map((m) => m[1]!);
  return [...new Set([...mods, "iam"])];
}

/** The statuses a calendar sync ends with: `calendar.sync_<status>` (calendar-sync.service.ts). */
function calendarSyncStatuses(): string[] {
  const src = read(path.join(API_SRC, "crm/calendar/calendar-sql.ts"));
  const union = /interface DoneResult \{\s*status: ([^;]+);/.exec(src)?.[1] ?? "";
  return [...union.matchAll(/"([A-Z_]+)"/g)].map((m) => m[1]!.toLowerCase());
}

/** Each code template of the API, with the codes it can produce. */
const TEMPLATES: Record<string, () => string[]> = {
  '${PERMISSION_BY_KEY.get(permission)?.module ?? "iam"}.access_denied': () =>
    permissionModules().map((m) => `${m}.access_denied`),
  'member.${decision === "activate" ? "activated" : decision === "suspend" ? "suspended" : "reopened"}':
    () => ["member.activated", "member.suspended", "member.reopened"],
  "catalog.cross_reference_${input.action.toLowerCase()}": () =>
    CROSS_REFERENCE_ACTIONS.map((a) => `catalog.cross_reference_${a.toLowerCase()}`),
  "calendar.sync_${result.status.toLowerCase()}": () =>
    calendarSyncStatuses().map((s) => `calendar.sync_${s}`),
};

/** Code-shaped templates that are not event codes. */
const NOT_TEMPLATES = new Set([
  "seo.${k}", // a translation field key
  "${provider.toLowerCase()}.fake", // the fake AI provider's model name
  "${name.slice(0, 251)}.pdf",
  "${base}.gif",
]);

/** Templates that look like a code: `ns.something${…}` or `${…}.something`. */
function codeTemplates(): Set<string> {
  const out = new Set<string>();
  for (const file of API_FILES)
    for (const m of read(file).matchAll(/`((?:[a-z_]+\.)?[a-z_]*\$\{[^`]*\}[a-z_.]*)`/g)) {
      const t = m[1]!;
      const prefixed = /^([a-z_]+)\.[a-z_]*\$\{/.exec(t);
      if ((prefixed && AUDIT_NAMESPACES.has(prefixed[1]!)) || /^\$\{[^}]*\}\.[a-z_]+$/.test(t))
        out.add(t);
    }
  return out;
}

function platformCodes(): Set<string> {
  const out = new Set([...literalCodes(API_FILES, '"'), ...literalCodes(SQL_FILES, "'")]);
  for (const expand of Object.values(TEMPLATES)) for (const code of expand()) out.add(code);
  return out;
}

describe("audit sentences", () => {
  it("cover every event code of the platform, and no other", () => {
    expect([...AUDIT_PHRASE_CODES].sort()).toEqual([...platformCodes()].sort());
  });

  it("know every code template of the API", () => {
    const found = codeTemplates();
    const unknown = [...found].filter((t) => !(t in TEMPLATES) && !NOT_TEMPLATES.has(t));
    expect(unknown, "a new code template: list its codes in TEMPLATES").toEqual([]);
    for (const [template, expand] of Object.entries(TEMPLATES)) {
      expect(found.has(template), `template no longer in the API: ${template}`).toBe(true);
      const codes = expand();
      expect(codes.length, template).toBeGreaterThan(1);
      for (const code of codes) expect(code, template).toMatch(CODE);
    }
  });

  it("every audit call writes a code in a known namespace", () => {
    const re = /(?:action:\s*|audit\w*\([^)]*?)"([a-z][a-z_]*\.[a-z_.]+)"/g;
    for (const file of API_FILES)
      for (const m of read(file).matchAll(re))
        expect(AUDIT_NAMESPACES.has(m[1]!.split(".")[0]!), `${m[1]} (${file})`).toBe(true);
  });

  it("include the codes seen on staging (DP-489)", () => {
    for (const code of [
      "db.staff_session_created",
      "audit.access_denied",
      "catalog.access_denied",
      "member.suspended",
      "catalog.cross_reference_created",
      "catalog.product_published_direct",
      "iam.user_invited",
      "ai.operation.create",
    ])
      expect(AUDIT_PHRASE_CODES, code).toContain(code);
  });

  it("have an English and a Turkish sentence for each code", () => {
    for (const code of AUDIT_PHRASE_CODES) {
      expect(auditPhrase(code, "en"), code).toMatch(/^[a-z]/);
      const tr = auditPhrase(code, "tr");
      expect(tr, code).toBeTruthy();
      expect(tr, code).not.toBe(auditPhrase(code, "en"));
      // Terminology (glossary): a lead is "talep" in Turkish.
      expect(tr, code).not.toMatch(/lead/i);
    }
  });

  it("read an unknown code as a sentence, never as the code", () => {
    expect(auditPhrase("cms.something_new", "en")).toBeNull();
    expect(auditPhrase("toString", "tr")).toBeNull();
    expect(auditSentence("cms.something_new", "en")).toBe(
      "did something recorded in the audit log",
    );
    expect(auditSentence("cms.something_new", "tr")).toBe("denetim kaydına geçen bir işlem yaptı");
    expect(auditSentence("newmodule.access_denied", "en")).toBe("was refused access");
    expect(auditSentence("newmodule.access_denied", "tr")).toBe("bir erişimde reddedildi");
    expect(auditSentence("toString", "en")).not.toContain("toString");
    expect(auditSentence("catalog.product_published", "tr")).toBe(
      auditPhrase("catalog.product_published", "tr"),
    );
  });
});
