/**
 * DP-514: the scroll frame of "What validation would require" (applications-validation.tsx), from
 * the block's scroll progress (0: its top at 92% of the viewport, 1: its bottom at 62%). The
 * heading rises in first, the intro a little later; the requirements light up one after another
 * and stay lit; the caveat and the contact link come forward last.
 */
const HEAD: readonly [number, number] = [0, 0.16];
const INTRO: readonly [number, number] = [0.06, 0.24];
/** Where the first requirement starts filling, how long each takes and the step to the next. */
const ITEM_START = 0.22;
const ITEM_SPAN = 0.14;
const ITEM_STEP = 0.18;
const FINAL: readonly [number, number] = [0.76, 0.92];

function ramp(value: number, [start, end]: readonly [number, number]) {
  const t = Math.min(1, Math.max(0, (value - start) / (end - start)));
  return t * t * (3 - 2 * t);
}

/** The lit share of each requirement and the glow of the one being lit (0 at rest). */
export function validationFrame(progress: number, count: number) {
  const fills = Array.from({ length: count }, (_, i) =>
    ramp(progress, [ITEM_START + i * ITEM_STEP, ITEM_START + i * ITEM_STEP + ITEM_SPAN]),
  );
  const final = ramp(progress, FINAL);
  const glows = fills.map((fill, i) => fill * (1 - (i + 1 < count ? fills[i + 1]! : final)));
  return {
    head: ramp(progress, HEAD),
    intro: ramp(progress, INTRO),
    fills,
    glows,
    final,
  };
}

