"use client";

import { cmsMediaRenderRef, type BvHomeExtras } from "@dream/contracts";
import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";

type Region = NonNullable<BvHomeExtras["markets"]>["regions"][number];

/**
 * DP-514: the key target markets as large picture cards, two by two (one column on phones). The
 * pictures are library files chosen per region in the CMS; a region without one keeps a plain dark
 * card. The cards rise in once, in pairs, as they arrive; on a pointer that hovers, the picture
 * grows very slightly and an amber edge appears. Nothing changes size, so the layout never moves.
 * Without script or with reduced motion the cards are simply there.
 */
const REVEAL_QUERY = "(scripting: enabled) and (prefers-reduced-motion: no-preference)";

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

function CardPicture({ region }: { region: Region }) {
  const image = region.image ? cmsMediaRenderRef(region.image) : null;
  if (!image) return null;
  const small = region.imageSmall ? cmsMediaRenderRef(region.imageSmall) : null;
  return (
    <picture className="mk-media">
      {small ? (
        <source
          media="(max-width: 599.98px)"
          srcSet={small.src}
          width={small.width}
          height={small.height}
        />
      ) : null}
      {/* eslint-disable-next-line @next/next/no-img-element -- library files bypass the optimiser (ADR-036 D8). */}
      <img
        className="mk-image"
        src={image.src}
        width={image.width}
        height={image.height}
        alt={region.imageAlt ?? ""}
        loading="lazy"
        decoding="async"
      />
    </picture>
  );
}

export function MarketCards({ regions }: { regions: readonly Region[] }) {
  const listRef = useRef<HTMLUListElement>(null);
  const reveal = useMediaQuery(REVEAL_QUERY);
  const [visible, setVisible] = useState<ReadonlySet<number>>(() => new Set());

  useEffect(() => {
    const list = listRef.current;
    if (!reveal || !list) return;
    const items = [...list.children];
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const index = items.indexOf(entry.target);
          setVisible((current) => new Set(current).add(index));
          observer.unobserve(entry.target);
        }
      },
      { threshold: 0.2 },
    );
    items.forEach((item) => observer.observe(item));
    return () => observer.disconnect();
  }, [reveal]);

  return (
    <ul ref={listRef} className="mk-grid" data-reveal={reveal}>
      {regions.map((region, index) => {
        const titleId = `market-${index}`;
        return (
          <li
            key={region.name}
            className="mk-card"
            data-image={Boolean(region.image)}
            data-visible={visible.has(index)}
            style={{ "--mk-column": index % 2 } as CSSProperties}
          >
            <article aria-labelledby={titleId} className="mk-body">
              <CardPicture region={region} />
              <div className="mk-shade" aria-hidden="true" />
              <div className="mk-text">
                <h3 id={titleId} className="mk-title">
                  {region.name}
                </h3>
                <p className="mk-countries">{region.countries}</p>
              </div>
            </article>
          </li>
        );
      })}
    </ul>
  );
}
