// DP-515: the partnership's stages light up in order, stay lit, and the final link comes last.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { partnershipFrame } from "./partnership-frame.ts";

const at = (p: number, count = 4) => partnershipFrame(p, count);

describe("partnership frame", () => {
  it("starts dark and ends with every stage lit and the link forward", () => {
    const start = at(0);
    assert.deepEqual([...start.fills, start.final], [0, 0, 0, 0, 0]);
    const end = at(1);
    assert.deepEqual([...end.fills, end.final], [1, 1, 1, 1, 1]);
    assert.deepEqual(end.active, [0, 0, 0, 0]);
  });

  it("lights the stages one after another; an earlier one never dims", () => {
    let previous = at(0);
    for (let p = 0.01; p <= 1.0001; p += 0.01) {
      const frame = at(p);
      frame.fills.forEach((fill, i) => {
        assert.ok(fill >= previous.fills[i]! - 1e-9, `stage ${i} dims at ${p}`);
        if (i > 0) assert.ok(fill <= frame.fills[i - 1]! + 1e-9, `stage ${i} before ${i - 1} at ${p}`);
      });
      assert.ok(frame.final <= frame.fills[3]! + 1e-9, `the link before the last stage at ${p}`);
      previous = frame;
    }
  });

  it("emphasises one stage at a time: the one being lit", () => {
    for (let p = 0; p <= 1.0001; p += 0.02) {
      const strong = at(p).active.filter((a) => a > 0.5);
      assert.ok(strong.length <= 1, `two active stages at ${p}`);
    }
    // Somewhere each stage is the active one.
    for (let i = 0; i < 4; i += 1) {
      const peak = Math.max(...Array.from({ length: 101 }, (_, k) => at(k / 100).active[i]!));
      assert.ok(peak > 0.6, `stage ${i} is never the active one`);
    }
  });

  it("the next stage starts only once the previous one is fully lit", () => {
    for (let p = 0; p <= 1.0001; p += 0.005) {
      const { fills } = at(p);
      for (let i = 1; i < 4; i += 1) {
        if (fills[i]! > 0) assert.equal(fills[i - 1], 1, `stage ${i} before ${i - 1} is lit at ${p}`);
      }
    }
  });

  it("works for any number of stages", () => {
    assert.deepEqual(at(1, 1).fills, [1]);
    assert.equal(at(0, 6).fills.length, 6);
    assert.deepEqual(at(1, 6).fills, [1, 1, 1, 1, 1, 1]);
  });
});
