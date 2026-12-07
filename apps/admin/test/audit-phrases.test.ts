// UI-1 (F-14): the overview's audit sentences cover exactly the event codes the API writes, in
// English and Turkish; a code without a sentence falls back to the code.
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { AUDIT_PHRASE_CODES, auditPhrase } from "../lib/i18n/audit-phrases";

const API_SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../api/src");

function apiCodes(dir: string, out = new Set<string>()): Set<string> {
  for (const name of readdirSync(dir)) {
    const file = path.join(dir, name);
    if (statSync(file).isDirectory()) apiCodes(file, out);
    else if (/\.ts$/.test(name) && !/\.test\.ts$/.test(name))
      for (const m of readFileSync(file, "utf8").matchAll(/action: "([a-z_]+\.[a-z_.]+)"/g))
        out.add(m[1]!);
  }
  return out;
}

describe("audit sentences", () => {
  it("cover every event code of the API, and no other", () => {
    expect([...AUDIT_PHRASE_CODES].sort()).toEqual([...apiCodes(API_SRC)].sort());
  });

  it("have an English and a Turkish sentence for each code", () => {
    for (const code of AUDIT_PHRASE_CODES) {
      expect(auditPhrase(code, "en"), code).toMatch(/^[a-z]/);
      const tr = auditPhrase(code, "tr");
      expect(tr, code).toBeTruthy();
      expect(tr, code).not.toBe(auditPhrase(code, "en"));
    }
  });

  it("fall back to the code for an unknown event", () => {
    expect(auditPhrase("cms.something_new", "en")).toBeNull();
    expect(auditPhrase("toString", "tr")).toBeNull();
  });
});
