// DP-466 / DP-468 (ADR-039 D3/D6): the member notice evidence, the production gate, the profile
// rule of a member download and the download operation key — pure rules, no database.
import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  DOWNLOAD_OPERATION_HEADER,
  DOWNLOAD_OPERATION_KEY_PATTERN,
  MEMBER_PRIVACY_NOTICE_REVIEW,
  MEMBER_PRIVACY_NOTICE_TEXT,
  MEMBER_PRIVACY_NOTICE_VERSION,
  MemberNoticeAcknowledgeRequestSchema,
  MemberRegisterRequestSchema,
  memberNoticePublishable,
  memberNoticeVersion,
} from "@dream/contracts";
import {
  memberNoticeEvidence,
  memberProfileComplete,
} from "../../../src/iam/member/member-notice.js";

describe("DP-466 member notice (ADR-039 D3)", () => {
  it("names version and language; the evidence is the SHA-256 of exactly the text shown", () => {
    expect(MEMBER_PRIVACY_NOTICE_VERSION).toBe("2026-12-06");
    expect(memberNoticeVersion("en")).toBe("2026-12-06.en");
    expect(memberNoticeVersion("nl")).toBe("2026-12-06.nl");
    for (const locale of ["en", "nl"] as const) {
      const evidence = memberNoticeEvidence(locale);
      expect(evidence).toEqual({
        version: `2026-12-06.${locale}`,
        locale,
        sha256: createHash("sha256")
          .update(MEMBER_PRIVACY_NOTICE_TEXT[locale], "utf8")
          .digest("hex"),
      });
      // The stored version fits the column (VARCHAR(20)).
      expect(evidence.version.length).toBeLessThanOrEqual(20);
    }
    expect(memberNoticeEvidence("en").sha256).not.toBe(memberNoticeEvidence("nl").sha256);
  });

  it("covers the download record, the watermark and the CRM follow-up in both languages", () => {
    expect(MEMBER_PRIVACY_NOTICE_TEXT.en).toMatch(/download/);
    expect(MEMBER_PRIVACY_NOTICE_TEXT.en).toMatch(/customer records/);
    expect(MEMBER_PRIVACY_NOTICE_TEXT.en).toMatch(/member reference/);
    expect(MEMBER_PRIVACY_NOTICE_TEXT.en).toMatch(/not use your details for marketing/);
    expect(MEMBER_PRIVACY_NOTICE_TEXT.nl).toMatch(/download/);
    expect(MEMBER_PRIVACY_NOTICE_TEXT.nl).toMatch(/klantenbestand/);
    expect(MEMBER_PRIVACY_NOTICE_TEXT.nl).toMatch(/ledenreferentie/);
    expect(MEMBER_PRIVACY_NOTICE_TEXT.nl).toMatch(/niet voor marketing/);
  });

  it("stays closed in production until DP-465 approves it; open elsewhere", () => {
    expect(MEMBER_PRIVACY_NOTICE_REVIEW).toBe("DRAFT");
    expect(memberNoticePublishable("production")).toBe(false);
    expect(memberNoticePublishable("production", "APPROVED")).toBe(true);
    expect(memberNoticePublishable("staging")).toBe(true);
    expect(memberNoticePublishable("local")).toBe(true);
  });

  it("accepts a confirmation of the current version from the account or the document page only", () => {
    expect(
      MemberNoticeAcknowledgeRequestSchema.parse({
        version: "2026-12-06",
        locale: "nl",
        source: "DOCUMENT_PAGE",
      }),
    ).toEqual({ version: "2026-12-06", locale: "nl", source: "DOCUMENT_PAGE" });
    for (const bad of [
      { version: "2026-12-06", locale: "de", source: "ACCOUNT_PAGE" },
      { version: "2026-12-06", locale: "en", source: "REGISTRATION" },
      { version: "", locale: "en", source: "ACCOUNT_PAGE" },
      { version: "2026-12-06", locale: "en", source: "ACCOUNT_PAGE", extra: 1 },
    ]) {
      expect(MemberNoticeAcknowledgeRequestSchema.safeParse(bad).success).toBe(false);
    }
    const reg = {
      email: "a@b.example",
      // Generated at run time: a literal looks like a credential to the secret scanner.
      password: `${randomBytes(18).toString("base64url")}-Aa1`,
      displayName: "A",
      company: "",
      jobTitle: "",
      phone: "",
      country: "",
      locale: "en",
      privacyNoticeAccepted: true,
      privacyNoticeVersion: "2026-12-06",
    };
    expect(MemberRegisterRequestSchema.safeParse(reg).success).toBe(true);
    expect(
      MemberRegisterRequestSchema.safeParse({ ...reg, privacyNoticeLocale: "nl" }).success,
    ).toBe(true);
    expect(
      MemberRegisterRequestSchema.safeParse({ ...reg, privacyNoticeLocale: "de" }).success,
    ).toBe(false);
  });
});

describe("DP-466 profile of a member download", () => {
  it("needs a name, a company and a country (the lead's required details)", () => {
    expect(memberProfileComplete("Ada", { company: "Oils BV", country: "NL" })).toBe(true);
    expect(memberProfileComplete(" ", { company: "Oils BV", country: "NL" })).toBe(false);
    expect(memberProfileComplete(null, { company: "Oils BV", country: "NL" })).toBe(false);
    expect(memberProfileComplete("Ada", { company: " ", country: "NL" })).toBe(false);
    expect(memberProfileComplete("Ada", { company: null, country: "NL" })).toBe(false);
    expect(memberProfileComplete("Ada", { company: "Oils BV", country: null })).toBe(false);
  });
});

describe("DP-468 download operation key (ADR-039 D6)", () => {
  it("is 16–64 URL-safe characters in one lower-case header", () => {
    expect(DOWNLOAD_OPERATION_HEADER).toBe("x-dp-download-op");
    for (const ok of [
      "a".repeat(16),
      "A-b_0".repeat(12) + "abcd",
      "0123456789abcdef0123456789abcdef",
    ]) {
      expect(DOWNLOAD_OPERATION_KEY_PATTERN.test(ok), ok).toBe(true);
    }
    for (const bad of [
      "a".repeat(15),
      "a".repeat(65),
      "with space 012345",
      "slash/0123456789ab",
      "",
    ]) {
      expect(DOWNLOAD_OPERATION_KEY_PATTERN.test(bad), bad).toBe(false);
    }
  });
});
