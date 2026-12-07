/**
 * FOOTER-REG: small line icons for the footer's social media links (BV and Corporate).
 *
 * Decorative only: the link keeps its visible text label (the network name from the CMS), so the
 * icon is `aria-hidden`. Drawn in `currentColor` so each site's footer colours apply. Simple
 * outline glyphs drawn for this platform (no third-party icon set, no request to another host).
 * "other" has no icon. A link without a URL never reaches the site: the CMS refuses an empty URL
 * and hidden links are dropped by the API, so no icon is ever shown for an account without one.
 */
import type { ReactElement } from "react";
import type { MenuSocialNetwork } from "@dream/contracts";

const STROKE = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.8,
  strokeLinecap: "round",
  strokeLinejoin: "round",
} as const;

const GLYPHS: Record<Exclude<MenuSocialNetwork, "other">, ReactElement> = {
  linkedin: (
    <>
      <rect x="3" y="3" width="18" height="18" rx="3" {...STROKE} />
      <circle cx="8" cy="8" r="1.2" fill="currentColor" />
      <path d="M8 11v6M12 17v-6M12 13.6c0-1.6 1-2.6 2.3-2.6s2.2 1 2.2 2.6V17" {...STROKE} />
    </>
  ),
  x: <path d="M4.5 4h4l11 16h-4zM19.5 4l-6.2 7.1M10.7 12.9 4.5 20" {...STROKE} />,
  facebook: (
    <>
      <circle cx="12" cy="12" r="9" {...STROKE} />
      <path d="M13.2 21v-8.3a2.2 2.2 0 0 1 2.2-2.2h1.1M10 14h5.6" {...STROKE} />
    </>
  ),
  instagram: (
    <>
      <rect x="3" y="3" width="18" height="18" rx="5" {...STROKE} />
      <circle cx="12" cy="12" r="4" {...STROKE} />
      <circle cx="17.3" cy="6.7" r="1" fill="currentColor" />
    </>
  ),
  youtube: (
    <>
      <rect x="2.5" y="5.5" width="19" height="13" rx="4" {...STROKE} />
      <path d="M10.2 9.3 15 12l-4.8 2.7z" fill="currentColor" />
    </>
  ),
};

export interface SocialIconProps {
  network: MenuSocialNetwork;
  className?: string;
  /** Pixel size of the square icon (default 18). */
  size?: number;
}

/** The icon of a social network, or nothing for "other". */
export function SocialIcon({ network, className, size = 18 }: SocialIconProps) {
  if (network === "other") return null;
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      aria-hidden="true"
      focusable="false"
      className={className}
      data-network={network}
    >
      {GLYPHS[network]}
    </svg>
  );
}
