// ML-ADMIN-C (DP-438): wire format, checks and batches of the AI translation.
import { describe, expect, it } from "vitest";
import {
  AI_TRANSLATION_BATCH_CHARS,
  AI_TRANSLATION_BATCH_UNITS,
  aiTranslationBatches,
  aiTranslationInputText,
  aiTranslationProblem,
  parseAiTranslationInput,
  parseAiTranslationOutput,
} from "../src/index.js";

const REF = "u0123456789ab";

describe("ML-ADMIN-C: the TRANSLATION task's input and answer", () => {
  it("round-trips the input and refuses anything else", () => {
    const text = aiTranslationInputText({
      format: "dream-ai-translation",
      version: 2,
      sourceLocale: "en",
      targetLocale: "de",
      units: [{ id: REF, text: "Base oils", maxLength: 80, context: "Home / hero" }],
    });
    expect(parseAiTranslationInput(text)?.units[0]?.id).toBe(REF);
    expect(parseAiTranslationInput("ping")).toBeNull();
    expect(parseAiTranslationInput(JSON.stringify({ format: "x" }))).toBeNull();
  });

  it("names units by a short reference, never by the package key", () => {
    const input = (id: string) => ({
      format: "dream-ai-translation" as const,
      version: 2 as const,
      sourceLocale: "en",
      targetLocale: "de",
      units: [{ id, text: "About Us", maxLength: null, context: "/about-us" }],
    });
    expect(() => aiTranslationInputText(input("u0123456789ab"))).not.toThrow();
    for (const bad of [
      "u1",
      "U0123456789AB",
      "cms:01a23241-79a5-7ff1-9cdf-b1368433ac6c:content.sections.@about-hero.title",
    ])
      expect(() => aiTranslationInputText(input(bad))).toThrow();
    expect(
      parseAiTranslationOutput(JSON.stringify({ units: [{ id: "cms:x:y.z", text: "a" }] })),
    ).toBeNull();
  });

  it("reads an answer, also inside a code fence; refuses duplicates and other shapes", () => {
    const answer = JSON.stringify({ units: [{ id: REF, text: "Grundöle" }] });
    expect(parseAiTranslationOutput(answer)?.units).toEqual([{ id: REF, text: "Grundöle" }]);
    expect(parseAiTranslationOutput("```json\n" + answer + "\n```")?.units).toHaveLength(1);
    expect(parseAiTranslationOutput("Here you go: " + answer)).toBeNull();
    expect(parseAiTranslationOutput(JSON.stringify({ units: [{ id: REF }] }))).toBeNull();
    expect(
      parseAiTranslationOutput(
        JSON.stringify({
          units: [
            { id: REF, text: "a" },
            { id: REF, text: "b" },
          ],
        }),
      ),
    ).toBeNull();
  });
});

describe("ML-ADMIN-C: checks of a translated text", () => {
  const ok = (s: string, t: string, max: number | null = null) => aiTranslationProblem(s, t, max);

  it("accepts a faithful translation (decimal separator may change)", () => {
    expect(
      ok("Viscosity 4.5 cSt at 100 °C (ASTM D445)", "Viskosität 4,5 cSt bei 100 °C (ASTM D445)"),
    ).toBeNull();
    expect(ok("Group II base oil SN150", "Grundöl der Gruppe II SN150")).toBeNull();
    expect(ok("Hello {name}", "Hallo {name}")).toBeNull();
    expect(ok("ICCSYN BASE OILS", "ICCSYN GRUNDÖLE")).toBeNull();
  });

  it("refuses blank, too long, lost placeholders, numbers, codes, names and links", () => {
    expect(ok("Products", "  ")).toBe("blank");
    expect(ok("Products", "Produkte", 5)).toBe("too_long");
    expect(ok("Hello {name}", "Hallo")).toBe("placeholders");
    expect(ok("Viscosity 4.5 cSt", "Viskosität cSt")).toBe("numbers");
    expect(ok("Grade SN150 oil", "Sorte SN-Öl 150")).toBe("codes");
    expect(ok("Tested to ASTM standards", "Nach Normen geprüft")).toBe("codes");
    expect(ok("Made by Dream Petroleum", "Hergestellt von Traum Erdöl")).toBe("terms");
    expect(ok("See https://example.com/a", "Siehe https://example.com/b")).toBe("links");
  });
});

describe("ML-ADMIN-C: batches", () => {
  const unit = (i: number, len: number) => ({
    key: `ui:01a23794-11b3-75b6-b099-62d95b9bf3d${i % 10}:value${i}`,
    source: "x".repeat(len),
    sourceHash: "0".repeat(64),
    maxLength: null,
    context: "c",
  });

  it("keeps the order and the character and unit limits", () => {
    const many = Array.from({ length: 75 }, (_, i) => unit(i, 10));
    const b = aiTranslationBatches(many);
    expect(b.map((x) => x.length)).toEqual([
      AI_TRANSLATION_BATCH_UNITS,
      AI_TRANSLATION_BATCH_UNITS,
      15,
    ]);
    expect(b.flat().map((u) => u.key)).toEqual(many.map((u) => u.key));
    const big = [unit(1, AI_TRANSLATION_BATCH_CHARS - 200), unit(2, 500), unit(3, 10)];
    expect(aiTranslationBatches(big).map((x) => x.length)).toEqual([1, 2]);
    expect(aiTranslationBatches([])).toEqual([]);
  });
});
