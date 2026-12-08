/**
 * DP-515: the scroll frame of the strategic partnership's connected stages (partnership-stages.tsx),
 * from the scroll progress of the stages' track (0: its top at 90% of the viewport, 1: its bottom
 * at 45%). The stages light up one after another and stay lit, the amber line running on from one
 * stage to the next as that one lights; the "Learn More" link comes forward last.
 */
/** Where the first stage starts lighting, how long each takes and the step to the next. */
const STAGE_START = 0.1;
const STAGE_SPAN = 0.14;
const FINAL_GAP = 0.04;
const FINAL_SPAN = 0.12;
/** The stages share what is left between the first stage and the final link. */
const STAGES_END = 1 - FINAL_GAP - FINAL_SPAN;

function ramp(value: number, [start, end]: readonly [number, number]) {
  const t = Math.min(1, Math.max(0, (value - start) / (end - start)));
  return t * t * (3 - 2 * t);
}

/** The step between two stages, so that the last one is lit when the final link begins. */
function step(count: number) {
  return count > 1 ? (STAGES_END - STAGE_SPAN - STAGE_START) / (count - 1) : 0;
}

/**
 * The lit share of each stage (the line into a stage fills with it), the emphasis of the active
 * one (0 once the next takes over) and the final link (0 at rest).
 */
export function partnershipFrame(progress: number, count: number) {
  const gap = step(count);
  const fills = Array.from({ length: count }, (_, i) =>
    ramp(progress, [STAGE_START + i * gap, STAGE_START + i * gap + STAGE_SPAN]),
  );
  const final = ramp(progress, [STAGES_END + FINAL_GAP, 1]);
  const active = fills.map((fill, i) => fill * (1 - (i + 1 < count ? fills[i + 1]! : final)));
  return { fills, active, final };
}
