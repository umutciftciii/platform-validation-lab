import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MEMBER_SESSION_COOKIE } from "@dream/contracts";

import { isRelayableMemberCookie, memberLocale, memberTokenFrom, safeNext } from "./member-paths.ts";

const TOKEN = "A".repeat(43);

describe("DP-039 member area helpers", () => {
  it("reads only a well-formed member session token from the Cookie header", () => {
    assert.equal(memberTokenFrom(`a=b; ${MEMBER_SESSION_COOKIE}=${TOKEN}; c=d`), TOKEN);
    assert.equal(memberTokenFrom(`${MEMBER_SESSION_COOKIE}=short`), undefined);
    assert.equal(memberTokenFrom(`${MEMBER_SESSION_COOKIE}=${TOKEN}x`), undefined);
    assert.equal(memberTokenFrom(`__Host-dp_session=${TOKEN}`), undefined);
    assert.equal(memberTokenFrom(null), undefined);
  });

  it("relays exactly the API's member cookie, nothing else", () => {
    const set = `${MEMBER_SESSION_COOKIE}=${TOKEN}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=2592000`;
    assert.equal(isRelayableMemberCookie(set), true);
    assert.equal(
      isRelayableMemberCookie(`${MEMBER_SESSION_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`),
      true,
    );
    assert.equal(isRelayableMemberCookie(set.replace("SameSite=Lax", "SameSite=None")), false);
    assert.equal(isRelayableMemberCookie(set.replace("; HttpOnly", "")), false);
    assert.equal(isRelayableMemberCookie(`__Host-dp_session=${TOKEN}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=1`), false);
    assert.equal(isRelayableMemberCookie(`${set}; Domain=evil.example`), false);
  });

  it("goes back only to a same-site path after signing in", () => {
    const fallback = "/en/account";
    assert.equal(safeNext("/product-documents/x?m=en", fallback), "/product-documents/x?m=en");
    for (const bad of ["https://evil.example", "//evil.example", "/\\evil", "evil", "/a\nb", "", null, `/${"a".repeat(300)}`]) {
      assert.equal(safeNext(bad, fallback), fallback, String(bad));
    }
  });

  it("e-mails members in English or Dutch only", () => {
    assert.equal(memberLocale("nl"), "nl");
    assert.equal(memberLocale("en"), "en");
    assert.equal(memberLocale("de"), "en");
  });
});
