// COM-1: the corporate interface texts exist in both languages with the same keys.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { UI_FORM_SECTIONS, UI_TEXT_SEED, flattenDictionary } from "@dream/contracts";

import {
  FORM_SECTIONS,
  clearLiveTexts,
  dictionary,
  setLiveTexts,
  uiFormsComplete,
} from "./i18n.ts";
import { PREBUILT_LOCALES as ROUTE_LOCALES } from "./locale-routing.ts";

function keys(value: unknown, prefix = ""): string[] {
  if (typeof value !== "object" || value === null) return [prefix];
  return Object.entries(value).flatMap(([k, v]) => keys(v, prefix ? `${prefix}.${k}` : k));
}

describe("dictionary", () => {
  it("has every key, non-empty, in every route language", () => {
    const en = keys(dictionary("en")).sort();
    for (const locale of ROUTE_LOCALES) {
      const d = dictionary(locale);
      assert.deepEqual(keys(d).sort(), en, locale);
      for (const k of en) {
        const v = k.split(".").reduce<unknown>((o, p) => (o as Record<string, unknown>)[p], d);
        assert.ok(typeof v === "string" && v.trim().length > 0, `${locale} ${k}`);
      }
    }
    assert.notEqual(dictionary("tr").notFound.title, dictionary("en").notFound.title);
  });
});

describe("interpolate (COM-2a)", () => {
  it("fills named placeholders and keeps unknown ones", async () => {
    const { interpolate } = await import("./i18n.ts");
    assert.equal(
      interpolate("Show the {label} submenu", { label: "Services" }),
      "Show the Services submenu",
    );
    assert.equal(interpolate("{x} {y}", { x: "a" }), "a {y}");
  });

  it("every submenu label names its item", () => {
    for (const locale of ROUTE_LOCALES) {
      assert.match(dictionary(locale).openSubmenu, /\{label\}/, locale);
    }
  });
});

// ML-ADMIN-B (DP-437, B2–B4): the dictionaries as data.
describe("interface texts as data (ML-ADMIN-B)", () => {
  it("the generated seed equals the code dictionaries word for word (lossless move)", () => {
    const seed = UI_TEXT_SEED.CORPORATE;
    assert.equal(seed.sourceLocale, "en");
    assert.deepEqual(seed.locales["en"], flattenDictionary(dictionary("en")));
    assert.deepEqual(seed.locales["tr"], flattenDictionary(dictionary("tr")));
    assert.deepEqual(Object.keys(seed.locales).sort(), ["en", "tr"]);
  });

  it("the form sections are the contract's", () => {
    assert.deepEqual([...FORM_SECTIONS], [...UI_FORM_SECTIONS.CORPORATE]);
  });

  it("a live language: own text, else source; a missing form key closes its form", () => {
    clearLiveTexts();
    const source = flattenDictionary(dictionary("en"));
    const texts: Record<string, string> = { ...source, "notFound.title": "Seite nicht gefunden" };
    delete texts["contactForm.send"];
    assert.equal(setLiveTexts("de", "en", texts, source), false);
    assert.equal(dictionary("de").notFound.title, "Seite nicht gefunden");
    assert.equal(dictionary("de").contactForm.send, dictionary("en").contactForm.send);
    assert.equal(uiFormsComplete("de"), false);
    assert.equal(setLiveTexts("de", "en", source, source), true);
    assert.equal(uiFormsComplete("de"), true);
    assert.equal(uiFormsComplete("tr"), true);
    assert.equal(uiFormsComplete("fr"), false);
    clearLiveTexts();
  });
});
