import {
  cmsRenderAsset,
  isCmsLibrarySrc,
  type BvHomeExtras,
  type CmsPublicArticle,
  type PublicCategory,
} from "@dream/contracts";
import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";

import { MarketCards } from "@/components/home/market-cards";
import { browseHref } from "@/components/products/browse";
import { categoryArt } from "@/components/products/catalog-visuals";
import { dictionary, formatDate, plural } from "@/lib/i18n";
import { localizeHref, type RouteLocale } from "@/lib/locale-routing";

/**
 * DP-513: the optional sections of the BV home (portfolio, markets, partnership, insights and a
 * closing call), in the site's template language (`tp-*`, `news-*`). Every text comes from the
 * published `bv.home` revision; a section without a title is not shown. The portfolio lists only
 * categories the live catalogue has (name and count from the API, art from the catalogue's own
 * files); insights lists the newest published articles. Server-rendered; DP-514: the markets
 * become picture cards with a light reveal (market-cards.tsx) once a region has an image.
 */
type Extras = BvHomeExtras;
type Head = { eyebrow: string | null; title: string | null; intro: string | null };

function SectionHead({ id, head, action }: { id: string; head: Head; action?: ReactNode }) {
  return (
    <div className="hx-head">
      <div>
        {head.eyebrow ? <p className="tp-eyebrow">{head.eyebrow}</p> : null}
        <h2 id={id} className="tp-title hx-title">
          {head.title}
        </h2>
        {head.intro ? <p className="tp-intro">{head.intro}</p> : null}
      </div>
      {action}
    </div>
  );
}

/** A CMS link: site paths through next/link, anything else (mailto:, external) as a plain anchor. */
function CmsLink({ href, className, children }: { href: string; className: string; children: ReactNode }) {
  return href.startsWith("/") ? (
    <Link href={href} className={className}>
      {children}
    </Link>
  ) : (
    <a href={href} className={className}>
      {children}
    </a>
  );
}

function OutlineLink({ link }: { link: { label: string; href: string } | null }) {
  return link ? (
    <CmsLink href={link.href} className="tp-button tp-button-outline hx-action">
      {link.label}
    </CmsLink>
  ) : null;
}

export function HomePortfolio({
  section,
  categories,
  locale,
}: {
  section: Extras["portfolio"];
  categories: readonly PublicCategory[];
  locale: RouteLocale;
}) {
  if (!section?.title) return null;
  const live = new Map(categories.filter((c) => c.count > 0).map((c) => [c.slug, c]));
  const cards = section.items.flatMap((item) => {
    const category = live.get(item.category);
    return category ? [{ ...item, category }] : [];
  });
  if (cards.length === 0) return null;
  const count = dictionary(locale).catalogue.count;
  return (
    <section id="portfolio" className="hx" aria-labelledby="portfolio-title">
      <div className="tp-inner">
        <SectionHead id="portfolio-title" head={section} action={<OutlineLink link={section.all} />} />
        <ul className="tp-card-grid hx-grid">
          {cards.map(({ category, description }) => {
            const art = categoryArt(category.slug);
            const titleId = `portfolio-${category.slug}`;
            return (
              <li key={category.slug} className="news-card">
                <article aria-labelledby={titleId} className="news-card-body">
                  {art ? (
                    <div className="news-card-media hx-media">
                      <Image
                        src={art}
                        alt=""
                        width={640}
                        height={480}
                        unoptimized
                        sizes="(min-width: 1100px) 25vw, (min-width: 640px) 50vw, 100vw"
                        className="hx-media-image"
                      />
                    </div>
                  ) : null}
                  <div className="news-card-text">
                    <h3 id={titleId} className="news-card-title">
                      <Link
                        href={localizeHref(locale, browseHref({ category: category.slug }))}
                        className="news-card-link"
                      >
                        {category.name}
                      </Link>
                    </h3>
                    {description ? <p className="news-card-excerpt">{description}</p> : null}
                    <p className="hx-count">{plural(locale, count, category.count)}</p>
                    {section.cardLink ? (
                      <span className="news-card-more" aria-hidden="true">
                        {section.cardLink} →
                      </span>
                    ) : null}
                  </div>
                </article>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}

export function HomeMarkets({ section }: { section: Extras["markets"] }) {
  if (!section?.title || section.regions.length === 0) return null;
  // DP-514: with a region image the markets are large picture cards; without, the plain cards.
  const pictures = section.regions.some((r) => r.image);
  return (
    <section id="markets" className="hx" aria-labelledby="markets-title">
      <div className="tp-inner">
        <SectionHead id="markets-title" head={section} />
        {pictures ? (
          <>
            <MarketCards regions={section.regions} />
            {section.imageNote ? <p className="mk-note">{section.imageNote}</p> : null}
          </>
        ) : (
          <ul className="tp-card-grid hx-grid">
            {section.regions.map((r) => (
              <li key={r.name} className="tp-card">
                <h3 className="tp-card-title">{r.name}</h3>
                <p className="tp-card-text">{r.countries}</p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

export function HomePartnership({ section }: { section: Extras["partnership"] }) {
  if (!section?.title) return null;
  return (
    <section id="partnership" className="hx hx-band" aria-labelledby="partnership-title">
      <div className="tp-inner hx-split">
        <div>
          <SectionHead id="partnership-title" head={section} />
          {section.cta ? (
            <CmsLink href={section.cta.href} className="tp-button">
              {section.cta.label}
            </CmsLink>
          ) : null}
        </div>
        {section.points.length > 0 ? (
          <ul className="hx-points">
            {section.points.map((p) => (
              <li key={p.text}>{p.text}</li>
            ))}
          </ul>
        ) : null}
      </div>
    </section>
  );
}

export function HomeInsights({
  section,
  articles,
  locale,
}: {
  section: Extras["insights"];
  articles: readonly CmsPublicArticle[];
  locale: RouteLocale;
}) {
  if (!section?.title || articles.length === 0) return null;
  const ui = dictionary(locale).news;
  return (
    <section id="insights" className="hx" aria-labelledby="insights-title">
      <div className="tp-inner">
        <SectionHead id="insights-title" head={section} action={<OutlineLink link={section.all} />} />
        <ul className="news-grid hx-grid" aria-label={ui.articlesLabel}>
          {articles.map((a) => {
            const titleId = `insight-${a.slug}`;
            return (
              <li key={a.slug} className="news-card">
                <article aria-labelledby={titleId} className="news-card-body">
                  {a.coverImage ? (
                    <div className="news-card-media">
                      <Image
                        src={a.coverImage}
                        alt={a.coverAlt ?? ""}
                        width={cmsRenderAsset(a.coverImage)?.width ?? 1448}
                        height={cmsRenderAsset(a.coverImage)?.height ?? 1086}
                        sizes="(min-width: 900px) 33vw, 100vw"
                        // DP-452: library files bypass the optimiser cache (ADR-036 D8).
                        unoptimized={isCmsLibrarySrc(a.coverImage)}
                        className="news-card-image"
                      />
                    </div>
                  ) : null}
                  <div className="news-card-text">
                    <time dateTime={a.firstPublishedAt} className="news-date">
                      {formatDate(locale, a.firstPublishedAt)}
                    </time>
                    <h3 id={titleId} className="news-card-title">
                      <Link href={a.path} className="news-card-link">
                        {a.title}
                      </Link>
                    </h3>
                    <p className="news-card-excerpt">{a.excerpt}</p>
                    <span className="news-card-more" aria-hidden="true">
                      {ui.readMore} →
                    </span>
                  </div>
                </article>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}

export function HomeClosing({ section }: { section: Extras["closing"] }) {
  if (!section?.title) return null;
  return (
    <section className="hx tp-cta" aria-labelledby="closing-title">
      <div className="tp-inner">
        <div className="tp-cta-inner">
          <div>
            <h2 id="closing-title" className="tp-cta-title hx-closing-title">
              {section.title}
            </h2>
            {section.text ? <p className="tp-intro">{section.text}</p> : null}
          </div>
          {section.button ? (
            <CmsLink href={section.button.href} className="tp-button tp-button-outline">
              {section.button.label}
            </CmsLink>
          ) : null}
        </div>
      </div>
    </section>
  );
}
