// DP-039 / DP-040 (ADR-037): the Members screen's pure parts — filters, links, error messages.
import { describe, expect, it } from "vitest";
import { createTranslator } from "../lib/i18n/translate";
import { memberErrorMessage } from "../lib/members-client";
import {
  hasMemberFilters,
  MEMBER_STATUS_TONE,
  memberListHref,
  memberListQuery,
  readMemberFilters,
} from "../lib/members-view";

const SITE = "0192f0e1-1111-7222-8333-944445555666";
const err = (code: string, details: unknown[] = []) => ({
  error: { code, message: "x", requestId: "r", details },
});

describe("Members screen", () => {
  it("reads only valid filters from the address", () => {
    expect(
      readMemberFilters({ q: "  grace ", site: SITE.toUpperCase(), status: "ACTIVE", page: "3" }),
    ).toEqual({
      q: "grace",
      site: SITE,
      status: "ACTIVE",
      page: 3,
    });
    expect(readMemberFilters({ site: "BV", status: "OWNER", page: "-1" })).toEqual({
      q: "",
      site: "",
      status: "",
      page: 1,
    });
    expect(readMemberFilters({ status: ["SUSPENDED", "ACTIVE"] }).status).toBe("SUSPENDED");
  });

  it("builds the API query and the screen links", () => {
    const f = { q: "a b", site: SITE, status: "PENDING_APPROVAL" as const, page: 2 };
    expect(memberListQuery(f)).toBe(`?siteId=${SITE}&status=PENDING_APPROVAL&q=a+b&page=2`);
    expect(memberListQuery({ q: "", site: "", status: "", page: 1 })).toBe("");
    expect(memberListHref({ status: "ACTIVE" })).toBe("/members?status=ACTIVE");
    expect(memberListHref({})).toBe("/members");
    expect(hasMemberFilters({ q: "", site: "", status: "", page: 4 })).toBe(false);
    expect(hasMemberFilters(f)).toBe(true);
  });

  it("gives every status a tone", () => {
    expect(MEMBER_STATUS_TONE).toEqual({
      PENDING_VERIFICATION: "neutral",
      PENDING_APPROVAL: "amber",
      ACTIVE: "success",
      SUSPENDED: "danger",
    });
  });

  it.each(["en", "tr"] as const)(
    "names a refused change by its rule, else its code (%s)",
    (locale) => {
      const t = createTranslator(locale);
      expect(
        memberErrorMessage(err("CONFLICT_STATE", [{ path: "version", rule: "stale" }]), t),
      ).toEqual({
        message: t("members.errors.stale"),
        stepUp: false,
      });
      expect(
        memberErrorMessage(err("CONFLICT_STATE", [{ path: "status", rule: "transition" }]), t)
          .message,
      ).toBe(t("members.errors.transition"));
      expect(
        memberErrorMessage(err("VALIDATION_FAILED", [{ path: "reason", rule: "required" }]), t)
          .message,
      ).toBe(t("members.errors.required"));
      expect(memberErrorMessage(err("FORBIDDEN"), t).message).toBe(t("members.errors.forbidden"));
      expect(memberErrorMessage(err("AUTH_STEP_UP_REQUIRED"), t).stepUp).toBe(true);
      expect(memberErrorMessage(null, t).message).toBe(t("members.errors.failed"));
    },
  );
});
