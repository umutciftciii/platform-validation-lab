// DP-533: the mobile hero is a flow layout; the breakpoint lives in code and in CSS.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  brandLines,
  HERO_FLOW_MAX_HEIGHT,
  HERO_FLOW_MAX_WIDTH,
  HERO_FLOW_QUERY,
  initiallyVisible,
} from "./hero-layout.ts";

const css = readFileSync(new URL("../../app/globals.css", import.meta.url), "utf8");

describe("hero layout", () => {
  it("puts the brand on two lines without changing its text", () => {
    assert.deepEqual(brandLines("ICCSYN BASE OILS"), ["ICCSYN", "BASE OILS"]);
    assert.deepEqual(brandLines("  ICCSYN   BASE  OILS "), ["ICCSYN", "BASE OILS"]);
    assert.deepEqual(brandLines("ICCSYN"), ["ICCSYN"]);
    assert.equal(brandLines("ICCSYN BASE OILS").join(" "), "ICCSYN BASE OILS");
  });

  it("uses the flow hero below 900 px wide or 660 px tall", () => {
    assert.equal(HERO_FLOW_QUERY, "(max-width: 899.98px), (max-height: 659.98px)");
  });

  it("the stylesheet picks the same hero before script runs", () => {
    assert.ok(
      css.includes(
        `@media (max-width: ${HERO_FLOW_MAX_WIDTH}px), (max-height: ${HERO_FLOW_MAX_HEIGHT}px) {\n  .hero-wide-only {\n    display: none;`,
      ),
      "wide hero hidden on flow screens",
    );
    const minWidth = Math.ceil(HERO_FLOW_MAX_WIDTH);
    const minHeight = Math.ceil(HERO_FLOW_MAX_HEIGHT);
    assert.ok(
      css.includes(
        `@media (min-width: ${minWidth}px) and (min-height: ${minHeight}px) {\n  .hero-flow-only {\n    display: none;`,
      ),
      "flow hero hidden on wide screens",
    );
  });

  it("the flow hero has no sticky frame and no viewport-height sizing", () => {
    // Its own rules, after the two queries that choose the hero.
    const start = css.indexOf("\n.hero-flow {");
    const end = css.indexOf("/* Keyboard ---", start);
    const block = css.slice(start, end);
    assert.ok(start > css.indexOf("/* Flow hero:") && end > start);
    assert.doesNotMatch(block, /position:\s*(sticky|fixed)/);
    assert.doesNotMatch(block, /\b\d+(\.\d+)?(dvh|lvh|vh)\b/);
    assert.doesNotMatch(block, /\b\d+(\.\d+)?svh\b/);
    assert.doesNotMatch(block, /\((min|max)-height/);
  });

  it("flow cards keep their shape at any screen height (Safari toolbar)", () => {
    const start = css.indexOf("/* Flow hero:");
    const block = css.slice(start, css.indexOf("/* Keyboard ---", start));
    assert.match(block, /\.hero-flow \.glass-plate \{\n  aspect-ratio: 3 \/ 2;\n  padding-top: 30%;/);
    assert.match(block, /\.hero-flow \.plate-text \{\n  padding-top: 2\.6rem;/);
  });

  it("shows the cards already on screen at once and holds back only the rest", () => {
    assert.deepEqual(initiallyVisible([620, 900, 1180], 844), [0]);
    assert.deepEqual(initiallyVisible([1200, 1500], 844), []);
    assert.deepEqual(initiallyVisible([-40, 300], 844), [0, 1]);
  });
});
