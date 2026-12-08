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
import { PartnershipStages } from "@/components/home/partnership-stages";
import { browseHref } from "@/components/products/browse";
import { categoryArt } from "@/components/products/catalog-visuals";
import { HOME_INSIGHTS_MAX } from "@/lib/cms-home";
import { dictionary, formatDate, plural } from "@/lib/i18n";
import { localizeHref, type RouteLocale } from "@/lib/locale-routing";

/**
 * DP-513: the optional sections of the BV home (portfolio, markets, partnership, insights and a
 * closing call), in the site's template language (`tp-*`, `news-*`). Every text comes from the
 * published `bv.home` revision; a section without a title is not shown. The portfolio lists only
 * categories the live catalogue has (name and count from the API, art from the catalogue's own
 * files); insights lists the newest published articles. Server-rendered; DP-514: the markets
 * become picture cards with a light reveal (market-cards.tsx) once a region has an image.
 * DP-515: the partnership becomes connected stages (partnership-stages.tsx), insights a featured
 * article; the closing call is no longer shown (the footer's call closes the home page).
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
  // DP-515: the points as connected stages on an amber line (partnership-stages.tsx).
  return <PartnershipStages section={section} />;
}

/** The cover of an article, sized for where it sits (the featured one is wide). */
function ArticleCover({
  article,
  sizes,
  className,
}: {
  article: CmsPublicArticle;
  sizes: string;
  className: string;
}) {
  if (!article.coverImage) return null;
  const asset = cmsRenderAsset(article.coverImage);
  return (
    <Image
      src={article.coverImage}
      alt={article.coverAlt ?? ""}
      width={asset?.width ?? 1448}
      height={asset?.height ?? 1086}
      sizes={sizes}
      // DP-452: library files bypass the optimiser cache (ADR-036 D8).
      unoptimized={isCmsLibrarySrc(article.coverImage)}
      className={className}
    />
  );
}

/**
 * DP-515: the newest article as a wide editorial feature (picture about 55%, text 45%; one under
 * the other on phones), the next two (at most) as smaller cards beside each other under it. The
 * date is the article's own (its original date where the CMS has one, COM-5); the whole feature is
 * one link (the title's), "Read article" is its visible cue.
 */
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
  const [featured, ...rest] = articles.slice(0, HOME_INSIGHTS_MAX);
  return (
    <section id="insights" className="hx ins" aria-labelledby="insights-title">
      <div className="tp-inner">
        <SectionHead id="insights-title" head={section} action={<OutlineLink link={section.all} />} />
        <article
          aria-labelledby={`insight-${featured!.slug}`}
          className="ins-feature"
          data-cover={Boolean(featured!.coverImage)}
        >
          {featured!.coverImage ? (
            <div className="ins-feature-media">
              <ArticleCover
                article={featured!}
                sizes="(min-width: 900px) 55vw, 100vw"
                className="ins-feature-image"
              />
              <div className="ins-feature-shade" aria-hidden="true" />
            </div>
          ) : null}
          <div className="ins-feature-text">
            <time dateTime={featured!.firstPublishedAt} className="news-date ins-date">
              {formatDate(locale, featured!.firstPublishedAt)}
            </time>
            <h3 id={`insight-${featured!.slug}`} className="ins-feature-title">
              <Link href={featured!.path} className="news-card-link">
                {featured!.title}
              </Link>
            </h3>
            <p className="ins-feature-excerpt">{featured!.excerpt}</p>
            <span className="ins-read" aria-hidden="true">
              {ui.readMore}
              <span className="ins-read-arrow">→</span>
            </span>
          </div>
        </article>
        {rest.length > 0 ? (
          <ul className="ins-more" aria-label={ui.articlesLabel}>
            {rest.map((a) => {
              const titleId = `insight-${a.slug}`;
              return (
                <li key={a.slug} className="news-card ins-card">
                  <article aria-labelledby={titleId} className="ins-card-body">
                    {a.coverImage ? (
                      <div className="ins-card-media">
                        <ArticleCover
                          article={a}
                          sizes="(min-width: 900px) 18vw, (min-width: 600px) 40vw, 100vw"
                          className="ins-card-image"
                        />
                      </div>
                    ) : null}
                    <div className="ins-card-text">
                      <time dateTime={a.firstPublishedAt} className="news-date">
                        {formatDate(locale, a.firstPublishedAt)}
                      </time>
                      <h3 id={titleId} className="ins-card-title">
                        <Link href={a.path} className="news-card-link">
                          {a.title}
                        </Link>
                      </h3>
                      <span className="news-card-more" aria-hidden="true">
                        {ui.readMore} →
                      </span>
                    </div>
                  </article>
                </li>
              );
            })}
          </ul>
        ) : null}
      </div>
    </section>
  );
}
