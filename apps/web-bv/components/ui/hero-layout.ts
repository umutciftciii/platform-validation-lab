/**
 * DP-533: which hero a screen gets.
 *
 * - "cinematic": the sticky 3D scroll scene. Wide and tall screens only.
 * - "flow": phones, tablets and short screens. The hero is a normal block in the page:
 *   title, tagline, the vessel image, then the cards in their own rows. Nothing is
 *   sticky and nothing is driven by scroll position, so the Safari toolbar growing or
 *   shrinking cannot move anything.
 *
 * The same breakpoints are written in globals.css (.hero-flow-only / .hero-wide-only).
 * They decide what the server-rendered page shows before any script runs, so a phone
 * never paints the cinematic layout first. Keep the two in step (hero-layout.test.mts).
 */
export const HERO_FLOW_MAX_WIDTH = 899.98;
export const HERO_FLOW_MAX_HEIGHT = 659.98;

export const HERO_FLOW_QUERY = `(max-width: ${HERO_FLOW_MAX_WIDTH}px), (max-height: ${HERO_FLOW_MAX_HEIGHT}px)`;

export type HeroMode = "flow" | "cinematic";

/**
 * The brand on two lines: the first word, then the rest ("ICCSYN" / "BASE OILS").
 * A one-word brand stays one line. Text comes from the CMS and is never changed.
 */
export function brandLines(brand: string): string[] {
  const text = brand.trim().replace(/\s+/g, " ");
  const space = text.indexOf(" ");
  return space < 0 ? [text] : [text.slice(0, space), text.slice(space + 1)];
}

/**
 * Cards already on screen when the reveal starts are shown at once; only cards below the
 * fold wait for their fade. Otherwise a card the reader can already see would blink out
 * and back in after hydration.
 */
export function initiallyVisible(cardTops: readonly number[], viewportHeight: number): number[] {
  return cardTops.flatMap((top, index) => (top < viewportHeight ? [index] : []));
}
