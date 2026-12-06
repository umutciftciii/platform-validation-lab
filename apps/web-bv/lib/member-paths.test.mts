import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  MEMBER_DOWNLOAD_NOTICE_REQUIRED,
  MEMBER_DOWNLOAD_PROFILE_INCOMPLETE,
  MEMBER_PRIVACY_NOTICE_TEXT,
  MEMBER_SESSION_COOKIE,
} from "@dream/contracts";

import {
  downloadOpFrom,
  isRelayableMemberCookie,
  memberDownloadBlock,
  memberDownloadBlockTarget,
  memberLocale,
  memberTokenFrom,
  newDownloadOp,
  safeNext,
  withDownloadOp,
} from "./member-paths.ts";
import { en } from "./i18n/en.ts";
import { nl } from "./i18n/nl.ts";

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

  it("DP-468: a fresh, well-formed operation key per download click", () => {
    const a = newDownloadOp();
    const b = newDownloadOp();
    assert.notEqual(a, b);
    assert.equal(downloadOpFrom(a), a);
    for (const bad of ["short", "a".repeat(65), "with space 123456789", "x/y-0123456789abcdef", "", null, undefined]) {
      assert.equal(downloadOpFrom(bad), undefined, String(bad));
    }
    assert.equal(withDownloadOp("/product-documents/x", a), `/product-documents/x?op=${a}`);
    assert.equal(withDownloadOp("/product-documents/x?m=nl", a), `/product-documents/x?m=nl&op=${a}`);
    // A second click replaces the key of the first one (never two keys).
    assert.equal(withDownloadOp(`/product-documents/x?m=nl&op=${b}`, a), `/product-documents/x?m=nl&op=${a}`);
    assert.equal(withDownloadOp(`/product-documents/x?op=${b}&m=nl`, a), `/product-documents/x?m=nl&op=${a}`);
  });

  it("DP-466: reads why a member download was refused and sends the member to the account page", () => {
    const conflict = (d: unknown) => ({ error: { code: "CONFLICT_STATE", details: [d] } });
    assert.equal(memberDownloadBlock(conflict(MEMBER_DOWNLOAD_NOTICE_REQUIRED)), "notice");
    assert.equal(memberDownloadBlock(conflict(MEMBER_DOWNLOAD_PROFILE_INCOMPLETE)), "profile");
    assert.equal(memberDownloadBlock(conflict({ path: "version", rule: "stale" })), null);
    assert.equal(memberDownloadBlock({ error: { code: "NOT_FOUND", details: [MEMBER_DOWNLOAD_NOTICE_REQUIRED] } }), null);
    assert.equal(memberDownloadBlock(null), null);
    assert.equal(memberDownloadBlockTarget("nl", "notice"), "/nl/account?download=notice#member-downloads");
    assert.equal(memberDownloadBlockTarget("de", "profile"), "/en/account?download=profile#member-downloads");
  });

  it("DP-466: the member notice is contracts' one text, never a site UI text the site may edit", () => {
    for (const d of [en, nl]) assert.equal("privacyText" in d.member, false);
    assert.match(MEMBER_PRIVACY_NOTICE_TEXT.en, /download/);
    assert.match(MEMBER_PRIVACY_NOTICE_TEXT.nl, /download/);
  });
});
