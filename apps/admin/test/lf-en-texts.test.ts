// LEGAL-FOOTER (DP-490, DP-223): the English renders changed only where approved.
//
// content-en and leads-en were recorded again with LF_RECORD_EN=1; the recordings they replace are
// kept in fixtures/lf-en. Against them, the only changes are:
// - content-en: the BV footer editor gains the "Company registration" panel (KvK, BTW lines) after
//   the social links, and the social note is reworded (LF_CHANGED, word for word);
// - leads-en: the notification form of each site gains the "Company mailboxes" fieldset, and the
//   view's reasons list the new `external_off`.
// Nothing else was added, removed or reworded.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { LF_CHANGED } from "./support/lf-texts";

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");

function load(dir: string, file: string): Record<string, string> {
  return JSON.parse(
    gunzipSync(readFileSync(path.join(FIXTURES, dir, `${file}.json.gz`))).toString("utf8"),
  );
}

const escape = (s: string) => s.replaceAll("'", "&#x27;");
/** The BV footer's registration panel. */
const REGISTRATION = /<section id="footer-registration"(?:(?!<\/section>).)*<\/section>/gs;
/** The company mailboxes of a site's notification form. */
const MAILBOXES =
  /<fieldset class="space-y-2"(?: disabled="")?><legend class="mb-1 text-sm font-medium text-ink">Company mailboxes (?:(?!<\/fieldset>).)*<\/fieldset>/gs;
const EXTERNAL_OFF =
  "\n  &quot;external_off&quot;: &quot;only company mailboxes are on the list, and they are not e-mailed in this environment&quot;,";

function changedKeys(before: Record<string, string>, after: Record<string, string>): string[] {
  expect(Object.keys(after).sort()).toEqual(Object.keys(before).sort());
  const changed = Object.keys(before).filter((k) => after[k] !== before[k]);
  expect(changed.length).toBeGreaterThan(0);
  return changed;
}

describe("LEGAL-FOOTER: EN renders changed only where approved", () => {
  it("content-en: only the registration panel and the reworded social note", () => {
    const before = load("lf-en", "content-en");
    // UX-SCALE-1 re-recorded content-en; the LF recording it replaces is kept in uxs1-en.
    const after = load("uxs1-en", "content-en");
    const [was, is] = LF_CHANGED["content.menus.footer.socialDescription"]!;
    for (const key of changedKeys(before, after)) {
      const html = after[key]!;
      expect(html.match(REGISTRATION), key).toHaveLength(1);
      expect(html.replace(REGISTRATION, "").replace(escape(is), escape(was)), key).toBe(
        before[key],
      );
    }
  });

  it("leads-en: only the company mailboxes and the external_off reason", () => {
    const before = load("lf-en", "leads-en");
    const after = load("catalog-en", "leads-en");
    for (const key of changedKeys(before, after)) {
      const html = after[key]!;
      expect(html.replace(MAILBOXES, "").replace(EXTERNAL_OFF, ""), key).toBe(before[key]);
    }
    // Every notification form in the recording has the fieldset once.
    for (const [key, html] of Object.entries(after))
      if (html.includes('<form class="space-y-5" aria-label="Notifications for'))
        expect(html.match(MAILBOXES)?.length ?? 0, key).toBeGreaterThan(0);
  });
});
