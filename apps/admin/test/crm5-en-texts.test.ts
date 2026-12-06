// CRM-5 (DP-337, DP-342): the English renders of the Leads area changed only where approved.
//
// leads-en was recorded again with CRM5_RECORD_EN=1; the recording it replaces is kept in
// fixtures/crm5-en. Two changes, nothing else — not one tag or attribute:
//   1. DP-342: the lead notification settings name PDF requests too (the same outbox notifies
//      staff of document requests since CRM-4): five texts, word for word in DP342_CHANGED.
//   2. DP-337: the lead list's status filter offers "Open (new, contacted, qualified)", the CRM
//      dashboard's "open leads" link.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { DP342_CHANGED } from "./support/dp342-texts";

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");

function load(dir: string, file: string): Record<string, string> {
  return JSON.parse(
    gunzipSync(readFileSync(path.join(FIXTURES, dir, `${file}.json.gz`))).toString("utf8"),
  );
}

const escape = (s: string) => s.replaceAll("'", "&#x27;");

/** The old render with the approved changes applied. */
function approved(html: string): string {
  let out = html;
  for (const [was, is] of Object.values(DP342_CHANGED)) {
    // React writes apostrophes as &#x27;; one pass (a new text may contain the old one).
    out = out.replaceAll(escape(was), escape(is));
  }
  // The "Any status" option, selected or not, is followed by the new "Open" option.
  return out.replace(
    /(<option value=""(?: selected="")?>Any status<\/option>)/g,
    '$1<option value="OPEN">Open (new, contacted, qualified)</option>',
  );
}

describe("CRM-5: EN renders of the Leads area changed only where approved", () => {
  const before = load("crm5-en", "leads-en");
  // A1.1 recorded leads-en again; the recording it replaced is kept in fixtures/a11-en.
  const after = load("a11-en", "leads-en");

  it("keeps every render and changes only the notification texts and the Open filter", () => {
    expect(Object.keys(after).sort()).toEqual(Object.keys(before).sort());
    const changed = Object.keys(before).filter((k) => after[k] !== before[k]);
    expect(changed.length).toBeGreaterThan(0);
    for (const k of Object.keys(before)) expect(after[k], k).toBe(approved(before[k]!));
  });

  it("names PDF requests in the notification settings and never the old wording", () => {
    const all = Object.values(after).join("\n");
    expect(all).toContain("E-mail staff about new contact-form messages and PDF requests");
    expect(all).not.toContain("E-mail staff about new contact-form messages<");
    expect(all).toContain('<option value="OPEN">Open (new, contacted, qualified)</option>');
  });
});
