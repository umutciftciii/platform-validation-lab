// DP-514: the requirements of "What validation would require" light up in order and stay lit.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { validationFrame } from "./validation-frame.ts";

const at = (p: number) => validationFrame(p, 3);

describe("validation frame", () => {
  it("starts dark and ends fully lit, the caveat last", () => {
    assert.deepEqual(at(0).fills, [0, 0, 0]);
    assert.equal(at(0).final, 0);
    const end = at(1);
    assert.deepEqual([end.head, end.intro, ...end.fills, end.final], [1, 1, 1, 1, 1, 1]);
    assert.deepEqual(end.glows, [0, 0, 0]);
  });

  it("lights the requirements one after another; an earlier one never dims", () => {
    let previous = at(0);
    for (let p = 0.01; p <= 1.0001; p += 0.01) {
      const frame = at(p);
      frame.fills.forEach((fill, i) => {
        assert.ok(fill >= previous.fills[i]! - 1e-9, `fill ${i} dims at ${p}`);
        if (i > 0) assert.ok(fill <= frame.fills[i - 1]! + 1e-9, `fill ${i} before ${i - 1} at ${p}`);
      });
      assert.ok(frame.final <= frame.fills[2]! + 1e-9, `caveat before the last requirement at ${p}`);
      previous = frame;
    }
  });

  it("the heading arrives before the intro, both before the first requirement", () => {
    const early = at(0.1);
    assert.ok(early.head > early.intro);
    assert.equal(early.fills[0], 0);
    assert.equal(at(0.24).head, 1);
  });

  it("glows only the requirement being lit", () => {
    const mid = at(0.5); // the second requirement is filling
    assert.equal(mid.fills[0], 1);
    assert.ok(mid.glows[1]! > 0);
    assert.equal(mid.glows[2], 0);
    assert.ok(mid.glows[0]! < mid.glows[1]!);
  });
});
