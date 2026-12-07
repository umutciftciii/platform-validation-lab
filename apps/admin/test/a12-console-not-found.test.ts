// DP-296: the console addresses that answer a real 404 (decided in the console layout, before the
// page streams).
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CONSOLE_SEGMENTS, consoleNotFound } from "../lib/console-not-found";
import { findSection } from "../lib/navigation";

const APP = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "app", "(console)");
const staff = { isSystemOwner: false, features: { aiCenter: false, emailTracking: false } };
const owner = { isSystemOwner: true, features: { aiCenter: true, emailTracking: true } };

describe("DP-296 console not-found decision", () => {
  it("knows every route folder of the console (no stale or missing entry)", () => {
    const folders = readdirSync(APP, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith("[") && !d.name.startsWith("("))
      .map((d) => d.name)
      .sort();
    expect([...CONSOLE_SEGMENTS].sort()).toEqual(folders);
  });

  it("an unknown address is a 404; the overview, real routes and placeholders are not", () => {
    expect(consoleNotFound("/nope-xyz", owner)).toBe(true);
    expect(consoleNotFound("/nope-xyz/", owner)).toBe(true);
    expect(consoleNotFound("/", staff)).toBe(false);
    for (const p of ["/seo", "/seo/redirects", "/products/abc", "/content/new", "/staff/"])
      expect(consoleNotFound(p, staff), p).toBe(false);
    // A navigation module that is not built yet keeps its placeholder page.
    const placeholder = ["analytics", "forms", "media", "orders"].find((s) => {
      const item = findSection(s);
      return item && !item.ready && !CONSOLE_SEGMENTS.has(s);
    });
    if (placeholder) {
      expect(consoleNotFound(`/${placeholder}`, staff)).toBe(false);
      expect(consoleNotFound(`/${placeholder}/x`, staff)).toBe(true);
    }
  });

  it("the system owner's pages are a 404 for staff, the confirmation page is not", () => {
    for (const p of [
      "/owner",
      "/owner/audit",
      "/owner/email-sending",
      "/owner/email-integrations",
    ]) {
      expect(consoleNotFound(p, staff), p).toBe(true);
      expect(consoleNotFound(p, owner), p).toBe(false);
    }
    expect(consoleNotFound("/owner/confirm", staff)).toBe(false);
  });

  it("CRM → E-mail → Settings is the system owner's, also before e-mail tracking is on", () => {
    const ownerOff = { isSystemOwner: true, features: { aiCenter: false, emailTracking: false } };
    const staffOn = { isSystemOwner: false, features: { aiCenter: false, emailTracking: true } };
    expect(consoleNotFound("/crm/email/configuration", staff)).toBe(true);
    expect(consoleNotFound("/crm/email/configuration", staffOn)).toBe(true);
    expect(consoleNotFound("/crm/email/configuration", ownerOff)).toBe(false);
    expect(consoleNotFound("/crm/email/configuration", owner)).toBe(false);
    // The Accounts tab: staff with the module on.
    expect(consoleNotFound("/crm/email/accounts", staffOn)).toBe(false);
  });

  it("the AI centre is a 404 while AI is off", () => {
    expect(consoleNotFound("/ai", staff)).toBe(true);
    expect(consoleNotFound("/ai", { isSystemOwner: true, features: { aiCenter: false } })).toBe(
      true,
    );
    expect(consoleNotFound("/ai", owner)).toBe(false);
    expect(consoleNotFound("/ai", { isSystemOwner: false })).toBe(true);
  });

  it("the e-mail pages that need e-mail tracking are a 404 while it is off; the others stay", () => {
    for (const p of [
      "/crm/email/compose",
      "/crm/email/settings",
      "/crm/email/accounts",
      "/crm/email/messages/x",
    ]) {
      expect(consoleNotFound(p, staff), p).toBe(true);
      expect(consoleNotFound(p, owner), p).toBe(false);
    }
    for (const p of ["/crm/email/inbox", "/crm/email/callback", "/crm/calendar/callback", "/crm"])
      expect(consoleNotFound(p, staff), p).toBe(false);
  });

  it("the console layout throws notFound with the decision, after the review-only redirect", () => {
    const src = readFileSync(path.join(APP, "layout.tsx"), "utf8");
    const redirectAt = src.indexOf("redirect(COMPANY_REVIEW_PATH)");
    const notFoundAt = src.indexOf("notFound();");
    expect(src).toContain("consoleNotFound(pathname");
    expect(redirectAt).toBeGreaterThan(0);
    expect(notFoundAt).toBeGreaterThan(redirectAt);
  });
});
