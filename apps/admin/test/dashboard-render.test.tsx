// DP-U / ADM-1 (DP-083): dashboard widgets render server-side from the API — the overview's
// figures per site (BV and Corporate apart, a module the viewer cannot read never shown as 0),
// recent activity from the audit log — and no sample data or sample-data marker is left anywhere.
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  BV_SITE,
  COM_SITE,
  OVERVIEW_PATH,
  PRODUCTS_ONLY,
  RECENT_AUDIT_PATH,
  auditPage,
  overview,
} from "./support/overview-fixtures";

const reads = new Map<string, unknown>();
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, has: () => false }),
  headers: async () => new Headers(),
}));
vi.mock("../lib/server-api", () => ({
  serverRead: async (p: string, schema: { parse(v: unknown): unknown }) =>
    reads.has(p)
      ? { ok: true, data: schema.parse(reads.get(p)) }
      : { ok: false, status: 500, code: "INTERNAL_ERROR" },
}));

const { messageFor } = await import("../components/auth/login-form");
const { ActivityFeed } = await import("../components/dashboard/activity-feed");
const { KpiStrip } = await import("../components/dashboard/kpi-strip");
const { SessionCard } = await import("../components/dashboard/session-card");
const { SiteStatusPanel } = await import("../components/dashboard/site-status");
const { RingMotif } = await import("../components/icons");
const { Spinner } = await import("../components/ui");
const { createTranslator } = await import("../lib/i18n/translate");

const EN = createTranslator("en");
const L = { t: EN, locale: "en" } as const;
const NOW = new Date("2026-11-11T12:00:00Z");
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const render = async (el: Promise<ReactElement | null> | ReactElement | null) => {
  const node = await el;
  return node ? renderToStaticMarkup(node) : "";
};

beforeEach(() => reads.clear());

describe("no sample data (ADM-1)", () => {
  it("has no sample datasets or marker any more", () => {
    expect(existsSync(path.join(ROOT, "lib/demo-data.ts"))).toBe(false);
    expect(existsSync(path.join(ROOT, "components/demo-badge.tsx"))).toBe(false);
    expect(readFileSync(path.join(ROOT, "app/(console)/page.tsx"), "utf8")).not.toMatch(
      /demo|sample/i,
    );
  });
});

describe("dashboard widgets", () => {
  it("figures strip: sums over the sites the viewer reads, each site's share named", async () => {
    reads.set(OVERVIEW_PATH, overview(BV_SITE, COM_SITE));
    const html = await render(KpiStrip());
    expect(html).not.toContain("data-demo-marker");
    // Open leads 11 + 2; customers only BV (Corporate: no CRM access, so it is not listed).
    expect(html).toMatch(/Open leads<\/dt><dd[^>]*><span[^>]*>13</);
    expect(html).toContain("Dream Petroleum BV 11");
    expect(html).toContain("Corporate 2");
    expect(html).toMatch(/Customers<\/dt><dd[^>]*><span[^>]*>1,240</);
    expect(html).not.toContain("Corporate 1,240");
    expect(html).toContain("2 overdue · 3 yours");
    expect(html).toContain("64 pages · 29 news articles published");
    // Something needs attention: new leads and overdue tasks carry the amber bar.
    expect(html.match(/h-\[3px\] bg-amber/g)).toHaveLength(2);
  });

  it("figures strip: a module read nowhere says No access, never 0", async () => {
    reads.set(OVERVIEW_PATH, overview(PRODUCTS_ONLY));
    const html = await render(KpiStrip());
    expect(html.match(/No access/g)).toHaveLength(2); // leads, published pages
    expect(html).toContain("Products online");
    expect(html).toContain('href="/products"');
    expect(html).not.toContain('href="/leads"');
  });

  it("sites panel: each site apart, only its readable blocks", async () => {
    reads.set(OVERVIEW_PATH, overview(BV_SITE, COM_SITE));
    const html = await render(SiteStatusPanel());
    const [bv, com] = html.split("dreampetroleum.com<");
    expect(bv).toContain("68 online of 72 listed");
    expect(bv).toContain("11 open · 3 new");
    expect(com).not.toContain("Products");
    expect(com).not.toContain("Customers");
    expect(com).toContain("33 of 33 published");
  });

  it("recent activity: audit entries with outcome, site and actor; never metadata", async () => {
    reads.set(RECENT_AUDIT_PATH, auditPage());
    const html = await render(ActivityFeed({ now: NOW }));
    expect(html).toContain("cms.page_published");
    expect(html).toContain("Platform");
    expect(html).toContain("Other site");
    expect(html).toContain('href="/audit"');
  });

  it("brand ring motif and spinner are hidden from assistive technology", () => {
    expect(renderToStaticMarkup(<RingMotif />)).toMatch(/^<svg aria-hidden="true"/);
    expect(renderToStaticMarkup(<Spinner />)).toMatch(/^<svg aria-hidden="true"/);
  });

  it("session card shows the real session", () => {
    const html = renderToStaticMarkup(
      <SessionCard
        {...L}
        now={NOW}
        session={{
          user: { id: randomUUID(), email: "staff@example.com", displayName: null },
          mfaVerifiedAt: null,
          stepUpValidUntil: null,
          idleExpiresAt: "2026-11-11T12:30:00.000Z",
          absoluteExpiresAt: "2026-11-11T20:00:00.000Z",
        }}
      />,
    );
    expect(html).toContain("Recovery code");
    expect(html).toContain("in 30 min");
  });
});

describe("sign-in error messages", () => {
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  it("uses the contract text for a known error code", async () => {
    const res = json(401, {
      error: {
        code: "AUTH_INVALID_CREDENTIALS",
        message: "anything",
        requestId: randomUUID(),
        details: [],
      },
    });
    expect(await messageFor(res)).toEqual({
      code: "AUTH_INVALID_CREDENTIALS",
      text: "The e-mail address or password is incorrect.",
    });
  });

  it("says where to sign in when the API rejects the origin", async () => {
    const res = json(403, {
      error: { code: "AUTH_CSRF_REJECTED", message: "x", requestId: randomUUID(), details: [] },
    });
    expect((await messageFor(res)).text).toMatch(/not allowed from this address/);
  });

  it("explains rate limiting and hides unexpected bodies", async () => {
    expect((await messageFor(json(429, {}))).text).toMatch(/Too many attempts/);
    expect((await messageFor(json(500, { stack: "secret" }))).text).toMatch(/not available/);
  });
});
