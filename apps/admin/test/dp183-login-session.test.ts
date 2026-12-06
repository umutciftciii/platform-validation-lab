// DP-183: after a successful MFA step the sign-in form asks the API whether the browser now holds
// a console session before it leaves the page. A refused cookie (DP-119) ends the wait with the
// cookie message instead of "Verifying…" forever; the API is still the only judge of a session.
import { describe, expect, it, vi } from "vitest";
import { sessionAfterMfa } from "../components/auth/login-form";
import { createTranslator } from "../lib/i18n/translate";

const reply = (status: number) => vi.fn(async () => new Response("{}", { status }));

describe("DP-183 session check after the second step", () => {
  it("leaves the page only when the API sees a session", async () => {
    const f = reply(200);
    expect(await sessionAfterMfa(f as unknown as typeof fetch)).toBe("signedIn");
    expect(f).toHaveBeenCalledWith(
      "/api/v1/auth/staff/session",
      expect.objectContaining({ credentials: "same-origin", cache: "no-store" }),
    );
  });

  it.each([401, 403])("reports a missing cookie for %i", async (status) => {
    expect(await sessionAfterMfa(reply(status) as unknown as typeof fetch)).toBe("cookieMissing");
  });

  it.each([500, 502, 503])("reports an unavailable service for %i", async (status) => {
    expect(await sessionAfterMfa(reply(status) as unknown as typeof fetch)).toBe("unavailable");
  });

  it("has the cookie message in English and Turkish", () => {
    const en = createTranslator("en")("auth.cookiesBlocked");
    const tr = createTranslator("tr")("auth.cookiesBlocked");
    expect(en).toMatch(/did not keep the secure sign-in cookie/);
    expect(tr).toMatch(/güvenli oturum çerezini saklamadı/);
  });
});
