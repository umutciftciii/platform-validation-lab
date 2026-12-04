// DP-427: the rest of the Staff account actions on the existing IAM endpoints — MFA reset, a new
// invitation link, ending every session and closing the account. The buttons follow the list's
// `actions` exactly (what the API would allow), the calls send exactly the endpoints' bodies, a
// step-up refusal asks for a code, and every text exists in English and Turkish.
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MFA_RESET_VERIFICATION_METHODS } from "@dream/contracts";
import { LocaleProvider } from "../components/i18n/locale-provider";
import type { AdminLocale } from "../lib/i18n/config";
import { staff as STAFF_EN } from "../lib/i18n/messages/staff/en";
import { staff as STAFF_TR } from "../lib/i18n/messages/staff/tr";
import { NO_ACTIONS, STAFF, STAFF_API, id, list } from "./support/staff-fixtures";

const ui = vi.hoisted(() => ({ locale: "en" as AdminLocale }));
const reads = new Map<string, unknown>();

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (name === "dp-admin-locale" ? { value: ui.locale } : undefined),
    has: () => false,
  }),
  headers: async () => new Headers(),
}));
vi.mock("../lib/server-api", () => ({
  serverRead: async (path: string, schema: { parse(v: unknown): unknown }) =>
    reads.has(path)
      ? { ok: true, data: schema.parse(reads.get(path)) }
      : { ok: false, status: 404, code: "NOT_FOUND" },
}));
vi.mock("../lib/server-session", () => ({ requireStaffSession: async () => ({}) }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
  usePathname: () => "/",
}));

const staffModule = await import("../app/(console)/staff/page");
const client = await import("../lib/staff-client");

async function render(locale: AdminLocale = "en"): Promise<string> {
  ui.locale = locale;
  const tree = (await staffModule.default()) as ReactElement;
  return renderToStaticMarkup(<LocaleProvider locale={locale}>{tree}</LocaleProvider>);
}

const ALL = {
  suspend: true,
  reactivate: false,
  unlock: true,
  mfaReset: true,
  enrolmentLink: false,
  revokeSessions: true,
  deactivate: true,
};

beforeEach(() => reads.clear());
afterEach(() => {
  ui.locale = "en";
  vi.unstubAllGlobals();
});

describe("Staff account actions (DP-427): what is offered", () => {
  // Sam Sales (ACTIVE): everything a platform administrator may do on an active account.
  // Pia Pending (an invitation): only the new invitation link. Everyone else: nothing.
  const withActions = () =>
    list({
      staff: STAFF.map((p, i) =>
        i === 2
          ? { ...p, actions: ALL }
          : i === 3
            ? { ...p, actions: { ...NO_ACTIONS, enrolmentLink: true } }
            : { ...p, actions: NO_ACTIONS },
      ),
    });

  it("offers exactly the actions the API allows, named for the person (EN)", async () => {
    reads.set(STAFF_API, withActions());
    const en = await render();
    for (const label of [
      "End every session of Sam Sales",
      "Reset the authenticator of Sam Sales",
      "Close the account of Sam Sales permanently",
      "Create a new invitation link for Pia Pending",
    ])
      expect(en).toContain(`aria-label="${label}"`);
    expect(en).not.toContain('aria-label="Create a new invitation link for Sam Sales"');
    for (const label of [
      "End every session of Pia Pending",
      "Reset the authenticator of Pia Pending",
      "Close the account of Pia Pending permanently",
    ])
      expect(en).not.toContain(`aria-label="${label}"`);
    expect(en.match(/aria-label="Account actions for /g)).toHaveLength(2);
    // The buttons open a dialog; nothing is done from the list itself.
    expect(en.match(/aria-haspopup="dialog"/g)?.length).toBeGreaterThanOrEqual(6);
  });

  it("a site administrator's list (MFA reset only) shows no session or closing button (TR)", async () => {
    reads.set(
      STAFF_API,
      list({
        staff: STAFF.map((p, i) =>
          i === 2
            ? { ...p, actions: { ...NO_ACTIONS, suspend: true, unlock: true, mfaReset: true } }
            : { ...p, actions: NO_ACTIONS },
        ),
      }),
    );
    const tr = await render("tr");
    expect(tr).toContain('aria-label="Sam Sales için doğrulama uygulamasını sıfırla"');
    expect(tr).toContain(">Doğrulama uygulamasını sıfırla<");
    expect(tr).not.toContain("Oturumları kapat");
    expect(tr).not.toContain("Hesabı kapat");
    expect(tr).not.toContain("Yeni davet bağlantısı");
  });

  it("nothing is offered when the API offers nothing (self, other site, closed account)", async () => {
    reads.set(STAFF_API, list({ staff: STAFF.map((p) => ({ ...p, actions: NO_ACTIONS })) }));
    const en = await render();
    expect(en).not.toContain('aria-label="Account actions for ');
  });
});

describe("Staff account actions (DP-427): the calls", () => {
  it("sends exactly the existing endpoints' paths and bodies", async () => {
    const calls: { url: string; body: unknown }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      if (url.endsWith("/mfa-reset"))
        return Response.json({ reenrolmentLink: "http://admin.test/enrol#t=abc" });
      if (url.endsWith("/enrolment-link"))
        return Response.json({ enrolmentLink: "http://admin.test/enrol#t=def" });
      return new Response(null, { status: 204 });
    });
    const u = id(3);
    const r1 = await client.resetMfa(u, "Phone lost, verified", "video_call");
    expect(r1).toEqual({ ok: true, data: { reenrolmentLink: "http://admin.test/enrol#t=abc" } });
    const r2 = await client.reissueEnrolmentLink(u);
    expect(r2).toEqual({ ok: true, data: { enrolmentLink: "http://admin.test/enrol#t=def" } });
    expect((await client.accountAction(u, "revokeSessions", "Laptop stolen today")).ok).toBe(true);
    expect((await client.deactivateStaff(u, "Left the company", "sam@x.test")).ok).toBe(true);
    expect(calls).toEqual([
      {
        url: `/api/v1/admin/users/${u}/mfa-reset`,
        body: { reason: "Phone lost, verified", verificationMethod: "video_call" },
      },
      { url: `/api/v1/admin/users/${u}/enrolment-link`, body: {} },
      { url: `/api/v1/admin/users/${u}/sessions/revoke`, body: { reason: "Laptop stolen today" } },
      {
        url: `/api/v1/admin/users/${u}/deactivate`,
        body: { reason: "Left the company", confirmEmail: "sam@x.test" },
      },
    ]);
  });

  const refusal = (status: number, code: string) =>
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(
          JSON.stringify({ error: { code, message: "x", requestId: "r", details: [] } }),
          { status, headers: { "content-type": "application/json" } },
        ),
    );

  it("asks for a confirmation code when the API wants a step-up", async () => {
    refusal(403, "AUTH_STEP_UP_REQUIRED");
    expect(await client.resetMfa(id(3), "Phone lost, verified", "in_person")).toMatchObject({
      ok: false,
      stepUp: true,
    });
    expect(await client.deactivateStaff(id(3), "Left the company", "a@x.test")).toMatchObject({
      ok: false,
      stepUp: true,
    });
  });

  it("explains a wrong e-mail confirmation and the last administrator in the UI language", async () => {
    refusal(422, "CONFIRMATION_MISMATCH");
    const en = await client.deactivateStaff(id(3), "Left the company", "a@x.test");
    expect(en).toMatchObject({
      ok: false,
      stepUp: false,
      message: "The confirmation does not match.",
    });
    refusal(409, "CONFLICT_LAST_ADMIN");
    const last = await client.deactivateStaff(id(3), "Left the company", "a@x.test");
    expect(last).toMatchObject({ message: "The last platform administrator cannot be removed." });
    refusal(404, "NOT_FOUND");
    const gone = await client.accountAction(id(3), "revokeSessions", "Laptop stolen today");
    expect(gone).toMatchObject({ ok: false, stepUp: false });
  });
});

describe("Staff account actions (DP-427): texts", () => {
  const KEYS = ["revokeSessions", "mfaReset", "enrolmentLink", "deactivate"] as const;

  it("every new action has its button, label, title, text, confirmation and result in EN and TR", () => {
    for (const dict of [STAFF_EN, STAFF_TR]) {
      const l = dict.lifecycle as unknown as Record<string, unknown>;
      for (const k of KEYS)
        for (const suffix of ["", "Label", "Title", "Text"])
          expect(typeof l[`${k}${suffix}`], `${k}${suffix}`).toBe("string");
      for (const c of [
        "confirmRevokeSessions",
        "confirmMfaReset",
        "confirmEnrolmentLink",
        "confirmDeactivate",
        "sessionsRevoked",
        "mfaResetDone",
        "enrolmentLinkDone",
        "deactivated",
      ])
        expect(typeof l[c], c).toBe("string");
    }
  });

  it("names every verification method the API accepts", () => {
    for (const m of MFA_RESET_VERIFICATION_METHODS) {
      expect(STAFF_EN.lifecycle.verificationMethods[m]).toBeTruthy();
      expect(STAFF_TR.lifecycle.verificationMethods[m]).toBeTruthy();
    }
  });

  it("says that closing an account cannot be undone and that the links are shown once", () => {
    expect(STAFF_EN.lifecycle.deactivateText).toContain("cannot be undone");
    expect(STAFF_TR.lifecycle.deactivateText).toContain("geri alınamaz");
    expect(STAFF_EN.lifecycle.mfaResetDone).toContain("shown only once");
    expect(STAFF_TR.lifecycle.enrolmentLinkDone).toContain("yalnız bir kez");
  });
});
