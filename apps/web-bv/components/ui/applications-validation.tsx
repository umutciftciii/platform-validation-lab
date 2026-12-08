"use client";

import { useMotionValueEvent, useScroll, useSpring } from "motion/react";
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type RefObject,
} from "react";

import { validationFrame } from "@/components/ui/validation-frame";
import { type ApplicationsCopy } from "@/content/applications-showcase";

/**
 * DP-514: "What validation would require", with motion that follows the page's own scroll. One DOM
 * for every layout, so the text and its order never change:
 * - Scroll (wide screens with motion): the heading rises in as the block arrives, the intro a
 *   little later; the requirements light up one after another, the amber line of each growing
 *   while it is the active one and staying lit after it; the caveat and the contact link come
 *   forward last. Nothing is sticky and nothing holds the wheel: the block simply scrolls by.
 * - Reveal (phones, short screens): everything fades up once, in reading order, as it arrives.
 * - Static (reduced motion, no script): the stylesheet's plain layout, fully visible.
 * Only opacity, transform and colours change, so the layout never moves (no CLS).
 */
const SCROLL_QUERY =
  "(scripting: enabled) and (min-width: 900px) and (min-height: 560px) and (prefers-reduced-motion: no-preference)";
const REVEAL_QUERY =
  "(scripting: enabled) and (prefers-reduced-motion: no-preference) and ((max-width: 899.98px) or (max-height: 559.98px))";

/** Same follow speed as the other scroll scenes on this page. */
const SCROLL_SPRING = { stiffness: 80, damping: 25, restDelta: 0.001 };
/** 0 when the block's top is at 92% of the viewport, 1 when its bottom is at 62%. */
const OFFSET = ["start 0.92", "end 0.62"] as const;

function useMediaQuery(query: string) {
  return useSyncExternalStore(
    (notify) => {
      const list = window.matchMedia(query);
      list.addEventListener("change", notify);
      return () => list.removeEventListener("change", notify);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}

/** Mounted only in the scroll layout, so the other layouts never track scroll. */
function ScrollDriver({
  target,
  onProgress,
}: {
  target: RefObject<HTMLDivElement | null>;
  onProgress: (value: number) => void;
}) {
  const { scrollYProgress } = useScroll({ target, offset: [...OFFSET] });
  const progress = useSpring(scrollYProgress, SCROLL_SPRING);
  useMotionValueEvent(progress, "change", onProgress);

  // Paints the position the page is already at, for a reload partway down.
  const latest = useRef(onProgress);
  useEffect(() => {
    latest.current = onProgress;
  });
  useEffect(() => {
    latest.current(scrollYProgress.get());
  }, [scrollYProgress]);
  return null;
}

export default function ApplicationsValidation({
  validation,
}: {
  validation: ApplicationsCopy["validation"];
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLLIElement | null)[]>([]);
  const scroll = useMediaQuery(SCROLL_QUERY);
  const reveal = useMediaQuery(REVEAL_QUERY);
  const [visible, setVisible] = useState(false);
  const count = validation.requirements.length;

  // Written straight to the elements, so scrolling never re-renders the block.
  const paint = (value: number) => {
    const root = rootRef.current;
    if (!root) return;
    const frame = validationFrame(value, count);
    root.style.setProperty("--v-head", frame.head.toFixed(4));
    root.style.setProperty("--v-intro", frame.intro.toFixed(4));
    root.style.setProperty("--v-final", frame.final.toFixed(4));
    frame.fills.forEach((fill, i) => {
      const item = itemRefs.current[i];
      if (!item) return;
      item.style.setProperty("--v-fill", fill.toFixed(4));
      item.style.setProperty("--v-glow", frame.glows[i]!.toFixed(4));
    });
  };

  // Leaving the scroll layout clears every written value: the stylesheet alone decides then.
  useEffect(() => {
    if (scroll) return;
    const root = rootRef.current;
    for (const name of ["--v-head", "--v-intro", "--v-final"]) root?.style.removeProperty(name);
    itemRefs.current.forEach((item) => {
      item?.style.removeProperty("--v-fill");
      item?.style.removeProperty("--v-glow");
    });
  }, [scroll]);

  useEffect(() => {
    const root = rootRef.current;
    if (!reveal || !root) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        setVisible(true);
        observer.disconnect();
      },
      { threshold: 0.15 },
    );
    observer.observe(root);
    return () => observer.disconnect();
  }, [reveal]);

  const motion = scroll ? "scroll" : reveal ? "reveal" : undefined;

  return (
    <div
      ref={rootRef}
      id="applications-validation"
      tabIndex={-1}
      className="apps-validation"
      data-motion={motion}
      data-visible={motion === "reveal" ? visible : undefined}
    >
      {scroll ? <ScrollDriver target={rootRef} onProgress={paint} /> : null}
      <h3 className="apps-validation-title">{validation.title}</h3>
      <div className="apps-validation-body">
        <p className="apps-validation-intro">{validation.intro}</p>
        <ul className="apps-validation-list">
          {validation.requirements.map((requirement, index) => (
            <li
              key={requirement}
              ref={(node) => {
                itemRefs.current[index] = node;
              }}
              style={{ "--v-index": index } as CSSProperties}
            >
              {requirement}
            </li>
          ))}
        </ul>
        <p className="apps-validation-note">{validation.note}</p>
        <a href={validation.cta.href} className="apps-cta apps-validation-cta">
          {validation.cta.label}
        </a>
      </div>
    </div>
  );
}
