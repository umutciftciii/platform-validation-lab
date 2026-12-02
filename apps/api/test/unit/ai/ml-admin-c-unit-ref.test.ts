// ML-ADMIN-C (DP-438): what the TRANSLATION task's input names a unit by.
import { AiTranslationUnitRefSchema, aiTranslationInputText } from "@dream/contracts";
import { describe, expect, it } from "vitest";
import { personalDataIn } from "../../../src/ai/engine/input-policy.js";
import { unitRef } from "../../../src/ai-translation/unit-ref.js";

const CMS = "cms:01a23241-79a5-7ff1-9cdf-b1368433ac6c:content.sections.@about-hero.eyebrow";

describe("ML-ADMIN-C: unit references in the AI input", () => {
  it("a CMS key with a section id reads as an e-mail address to the input check", () => {
    expect(personalDataIn(CMS)).toBe("email");
  });

  it("the reference is short, stable, distinct per key and passes the input check", () => {
    const ref = unitRef(CMS);
    expect(AiTranslationUnitRefSchema.parse(ref)).toBe(ref);
    expect(unitRef(CMS)).toBe(ref);
    expect(unitRef(`${CMS}x`)).not.toBe(ref);
    const input = aiTranslationInputText({
      format: "dream-ai-translation",
      version: 2,
      sourceLocale: "en",
      targetLocale: "de",
      units: [{ id: ref, text: "Company", maxLength: null, context: "/about-us · About Us" }],
    });
    expect(input).not.toContain("@");
    expect(personalDataIn(input)).toBeNull();
  });
});
