// CRM R4 (DP-354, item 7A): the English renders of the Owner Console changed only where approved.
//
// owner-en was recorded again; the recording it replaces is kept in fixtures/crmr4-en. "God Mode"
// is no longer shown: the console's description and the designation notice say "system
// administration" (support/crmr4-texts.ts, word for word). Nothing else changed: not one tag or
// attribute. Module, permission and API names are unchanged.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { CRMR4_CHANGED } from "./support/crmr4-texts";

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");

function load(dir: string, file: string): Record<string, string> {
  return JSON.parse(
    gunzipSync(readFileSync(path.join(FIXTURES, dir, `${file}.json.gz`))).toString("utf8"),
  );
}

/** The old render with the approved changes applied. */
function approved(html: string): string {
  let out = html;
  for (const [was, is] of Object.values(CRMR4_CHANGED)) out = out.replaceAll(was, is);
  return out;
}

describe("CRM R4: EN renders of the Owner Console changed only where approved", () => {
  const before = load("crmr4-en", "owner-en");
  // The recording R4 made, kept by DP-478 when it recorded owner-en again (its own change, the
  // step-up prompt as a group, is checked in crm-email-mfa-step-up.test.tsx).
  const after = load("dp478-en", "owner-en");

  it("keeps every render and changes only the texts that named God Mode", () => {
    expect(Object.keys(after).sort()).toEqual(Object.keys(before).sort());
    const changed = Object.keys(before).filter((k) => after[k] !== before[k]);
    expect(changed.length).toBeGreaterThan(0);
    for (const k of Object.keys(before)) expect(after[k], k).toBe(approved(before[k]!));
  });

  it("never shows God Mode", () => {
    const all = Object.values(after).join("\n");
    expect(all).not.toContain("God Mode");
    expect(all).toContain("System administration by the system owner.");
  });
});
