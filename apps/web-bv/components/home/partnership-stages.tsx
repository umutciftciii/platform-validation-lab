"use client";

import { type BvHomeExtras } from "@dream/contracts";
import { useMotionValueEvent, useScroll, useSpring } from "motion/react";
import Link from "next/link";
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type RefObject,
} from "react";

import { partnershipFrame } from "@/components/home/partnership-frame";

type Section = NonNullable<BvHomeExtras["partnership"]>;

/**
 * DP-515: the strategic partnership as one connected story: the points are stages on an amber line
 * (Structured Solutions → Risk Management → Reliable Execution → Long-Term Partnerships, as the
 * CMS names them), the heading and intro above, "Learn More" after the last stage. One DOM for
 * every layout, so the text and its order never change:
 * - Scroll (wide screens with motion): the page's own scroll lights the stages one after another;
 *   the amber line runs on into each stage as it lights, the active one is the strongest, the
 *   earlier ones stay lit a step back, and the link comes forward last. Nothing is sticky and
 *   nothing holds the wheel.
 * - Reveal (phones, short screens): the stages stand one under another on a vertical line, each
 *   lighting once as it arrives.
 * - Static (reduced motion, no script): every stage lit, the whole line drawn.
 * Only opacity, transform and colours change, so the layout never moves (no CLS). A keyboard
 * focus inside the section shows everything at full strength.
 */
const SCROLL_QUERY =
  "(scripting: enabled) and (min-width: 900px) and (min-height: 560px) and (prefers-reduced-motion: no-preference)";
const REVEAL_QUERY =
  "(scripting: enabled) and (prefers-reduced-motion: no-preference) and ((max-width: 899.98px) or (max-height: 559.98px))";

/** Same follow speed as the other scroll scenes on this page. */
const SCROLL_SPRING = { stiffness: 80, damping: 25, restDelta: 0.001 };
/** 0 when the track's top is at 90% of the viewport, 1 when its bottom is at 45%. */
const OFFSET = ["start 0.9", "end 0.45"] as const;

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

/** A site path through next/link, anything else (mailto:, external) as a plain anchor. */
function StageLink({ link }: { link: NonNullable<Section["cta"]> }) {
  const content = (
    <>
      {link.label}
      <span className="pt-cta-arrow" aria-hidden="true">
        →
      </span>
    </>
  );
  return link.href.startsWith("/") ? (
    <Link href={link.href} className="tp-button pt-cta">
      {content}
    </Link>
  ) : (
    <a href={link.href} className="tp-button pt-cta">
      {content}
    </a>
  );
}

export function PartnershipStages({ section }: { section: Section }) {
  const sectionRef = useRef<HTMLElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const stageRefs = useRef<(HTMLLIElement | null)[]>([]);
  const scroll = useMediaQuery(SCROLL_QUERY);
  const reveal = useMediaQuery(REVEAL_QUERY);
  const [visible, setVisible] = useState<ReadonlySet<number>>(() => new Set());
  const stages = section.points;
  const count = stages.length;

  // Written straight to the elements, so scrolling never re-renders the section.
  const paint = (value: number) => {
    const frame = partnershipFrame(value, count);
    sectionRef.current?.style.setProperty("--pt-final", frame.final.toFixed(4));
    frame.fills.forEach((fill, i) => {
      const stage = stageRefs.current[i];
      if (!stage) return;
      stage.style.setProperty("--pt-fill", fill.toFixed(4));
      stage.style.setProperty("--pt-active", frame.active[i]!.toFixed(4));
      // The line after a stage runs on into the next one as that one lights.
      stage.style.setProperty("--pt-line", (frame.fills[i + 1] ?? 1).toFixed(4));
    });
  };

  // Leaving the scroll layout clears every written value: the stylesheet alone decides then.
  useEffect(() => {
    if (scroll) return;
    sectionRef.current?.style.removeProperty("--pt-final");
    stageRefs.current.forEach((stage) => {
      stage?.style.removeProperty("--pt-fill");
      stage?.style.removeProperty("--pt-active");
      stage?.style.removeProperty("--pt-line");
    });
  }, [scroll]);

  // Reveal: each stage lights once as it arrives (in reading order on a vertical line). A stage
  // that arrives lights every stage before it too, and one already scrolled past (a fast fling
  // can carry it over the viewport between two frames) counts as arrived: nothing stays dark.
  useEffect(() => {
    if (!reveal) return;
    const items = stageRefs.current.filter((s): s is HTMLLIElement => s !== null);
    const observer = new IntersectionObserver(
      (entries) => {
        let upTo = -1;
        for (const entry of entries) {
          const arrived = entry.isIntersecting && entry.intersectionRatio >= 0.5;
          if (!arrived && entry.boundingClientRect.top > 0) continue;
          upTo = Math.max(upTo, items.indexOf(entry.target as HTMLLIElement));
        }
        if (upTo < 0) return;
        setVisible((current) => {
          const next = new Set(current);
          for (let i = 0; i <= upTo; i += 1) next.add(i);
          return next;
        });
        items.slice(0, upTo + 1).forEach((item) => observer.unobserve(item));
      },
      { threshold: [0, 0.5], rootMargin: "0px 0px -10% 0px" },
    );
    items.forEach((item) => observer.observe(item));
    return () => observer.disconnect();
  }, [reveal]);

  const motion = scroll ? "scroll" : reveal ? "reveal" : undefined;
  const finalShown = motion !== "reveal" || visible.size === count;

  return (
    <section
      ref={sectionRef}
      id="partnership"
      className="hx pt"
      aria-labelledby="partnership-title"
      data-motion={motion}
    >
      {scroll ? <ScrollDriver target={trackRef} onProgress={paint} /> : null}
      <div className="pt-glow" aria-hidden="true" />
      <div className="tp-inner">
        <div className="pt-head">
          {section.eyebrow ? <p className="tp-eyebrow">{section.eyebrow}</p> : null}
          <h2 id="partnership-title" className="pt-title">
            {section.title}
          </h2>
          {section.intro ? <p className="pt-intro">{section.intro}</p> : null}
        </div>

        {count > 0 ? (
          <div ref={trackRef} className="pt-track">
            <ol className="pt-stages" style={{ "--pt-count": count } as CSSProperties}>
              {stages.map((stage, index) => (
                <li
                  key={`${index}-${stage.text}`}
                  ref={(node) => {
                    stageRefs.current[index] = node;
                  }}
                  className="pt-stage"
                  data-visible={motion === "reveal" ? visible.has(index) : undefined}
                  style={{ "--pt-index": index } as CSSProperties}
                >
                  <span className="pt-node" aria-hidden="true">
                    {String(index + 1).padStart(2, "0")}
                  </span>
                  {stage.title ? <h3 className="pt-stage-title">{stage.title}</h3> : null}
                  <p className="pt-stage-text">{stage.text}</p>
                </li>
              ))}
            </ol>
          </div>
        ) : null}

        {section.cta ? (
          <div className="pt-final" data-visible={motion === "reveal" ? finalShown : undefined}>
            <StageLink link={section.cta} />
          </div>
        ) : null}
      </div>
    </section>
  );
}
