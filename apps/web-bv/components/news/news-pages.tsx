import Image from "next/image";
import Link from "next/link";

import { cmsRenderAsset, isCmsLibrarySrc, type CmsPublicArticle } from "@dream/contracts";

import { PreviewBanner } from "@/components/home/home-page";
import { HashScroll } from "@/components/hash-scroll";
import { Section } from "@/components/template/template-page";
import SiteFooter from "@/components/ui/site-footer";
import SiteNav from "@/components/ui/site-nav";
import type { SiteFooterContent } from "@/content/site-footer";
import type { SiteNavContent } from "@/content/site-nav";
import type { ArticleView, NewsView } from "@/lib/cms-home";
import { dictionary, formatDate } from "@/lib/i18n";
import { localizeHref, type RouteLocale } from "@/lib/locale-routing";
import { pageHref, pageLocale } from "@/lib/page-locale";

/**
 * DP-020: the news list (/news) and article (/news/<slug>) pages of the BV site, in the language
 * of the CMS template pages (ink ground, glass type, amber accents, Archivo 108%). Server
 * components; every word of an article and of the list heading comes from the CMS (DP-153:
 * `bv.news-index`). ML-6: the interface labels are the `news` part of the site UI dictionary
 * (lib/i18n), dates in the page's format (`en-GB` / `nl-NL`, Europe/Amsterdam).
 */

function Shell({
  nav,
  footer,
  locale,
  preview = false,
  children,
}: {
  nav: SiteNavContent | null;
  footer: SiteFooterContent | null;
  locale: RouteLocale;
  preview?: boolean;
  children: React.ReactNode;
}) {
  return (
    <>
      {preview ? <PreviewBanner locale={locale} /> : null}
      {nav ? <SiteNav content={nav} /> : null}
      <main id="top" className="tp news">
        {children}
      </main>
      {footer ? <SiteFooter content={footer} /> : null}
      <HashScroll />
    </>
  );
}

function Cover({
  src,
  alt,
  sizes,
  priority = false,
  className,
}: {
  src: string;
  alt: string;
  sizes: string;
  priority?: boolean;
  className: string;
}) {
  const size = cmsRenderAsset(src);
  return (
    <Image
      src={src}
      alt={alt}
      width={size?.width ?? 1448}
      height={size?.height ?? 1086}
      sizes={sizes}
      priority={priority}
      // DP-452: library files bypass the optimiser cache (ADR-036 D8).
      unoptimized={isCmsLibrarySrc(src)}
      className={className}
    />
  );
}

/**
 * /news: the published articles, newest first by their first publication, under the heading of the
 * published `bv.news-index` page (or its draft in a preview).
 */
export function NewsList({ view }: { view: NewsView }) {
  const copy = view.heading.copy;
  const ui = dictionary(view.locale).news;
  return (
    <Shell nav={view.nav} footer={view.footer} locale={view.locale} preview={view.preview}>
      <header className="tp-hero news-head">
        <div className="tp-inner">
          <p className="tp-eyebrow">{copy.eyebrow}</p>
          <h1 className="tp-display">{copy.title}</h1>
          <p className="tp-lead">{copy.intro}</p>
        </div>
      </header>
      <section className="news-list" aria-label={ui.articlesLabel}>
        <div className="tp-inner">
          {view.articles.length === 0 ? (
            <div className="news-empty" role="status">
              <h2 className="tp-title">{copy.empty.title}</h2>
              <p className="tp-intro">{copy.empty.text}</p>
            </div>
          ) : (
            <ol className="news-grid">
              {view.articles.map((a, i) => (
                <ArticleCard key={a.path} article={a} lead={i === 0} locale={view.locale} />
              ))}
            </ol>
          )}
        </div>
      </section>
    </Shell>
  );
}

function ArticleCard({
  article,
  lead,
  locale,
}: {
  article: CmsPublicArticle;
  lead: boolean;
  locale: RouteLocale;
}) {
  const titleId = `news-${article.slug}`;
  return (
    <li className={lead ? "news-card news-card-lead" : "news-card"}>
      <article aria-labelledby={titleId} className="news-card-body">
        {article.coverImage ? (
          <div className="news-card-media">
            <Cover
              src={article.coverImage}
              alt={article.coverAlt ?? ""}
              sizes={lead ? "(min-width: 900px) 60vw, 100vw" : "(min-width: 900px) 33vw, 100vw"}
              priority={lead}
              className="news-card-image"
            />
          </div>
        ) : null}
        <div className="news-card-text">
          <time dateTime={article.firstPublishedAt} className="news-date">
            {formatDate(locale, article.firstPublishedAt)}
          </time>
          <h2 id={titleId} className="news-card-title">
            <Link href={article.path} className="news-card-link">
              {article.title}
            </Link>
          </h2>
          <p className="news-card-excerpt">{article.excerpt}</p>
          <span className="news-card-more" aria-hidden="true">
            {dictionary(locale).news.readMore} →
          </span>
        </div>
      </article>
    </li>
  );
}

/** /news/<slug>: the article's header, cover and body sections (ML-3: links in its language). */
export function ArticlePage({ view }: { view: ArticleView }) {
  // DP-250: the article's own language (also in a preview, whose address has none).
  const newsHref = localizeHref(view.locale, "/news");
  const ui = dictionary(view.locale).news;
  return (
    <Shell nav={view.nav} footer={view.footer} locale={view.locale} preview={view.preview}>
      <article className="news-article">
        <header className="news-article-head">
          <div className="tp-inner">
            <div className="tp-measure">
              <Link href={newsHref} className="news-back">
                <span aria-hidden="true">←</span> {ui.back}
              </Link>
              {view.firstPublishedAt ? (
                <p className="news-date">
                  <time dateTime={view.firstPublishedAt}>{formatDate(view.locale, view.firstPublishedAt)}</time>
                </p>
              ) : (
                <p className="news-date">{ui.notPublishedYet}</p>
              )}
              <h1 className="tp-display news-article-title">{view.title}</h1>
              <p className="tp-lead">{view.excerpt}</p>
            </div>
          </div>
        </header>
        {view.coverImage ? (
          <figure className="news-article-cover">
            <div className="tp-inner">
              <Cover
                src={view.coverImage}
                alt={view.coverAlt ?? ""}
                sizes="(min-width: 1152px) 72rem, 100vw"
                priority
                className="news-article-image"
              />
            </div>
          </figure>
        ) : null}
        <div className="news-article-body">
          {view.sections.map((s) => (
            <Section
              key={s.id}
              section={s}
              first={false}
              contact={null}
              locale={view.locale}
              preview={view.preview}
            />
          ))}
        </div>
      </article>
    </Shell>
  );
}

/** An article that was published here and has been taken off the site. */
export async function ArticleRemoved({
  nav,
  footer,
}: {
  nav: SiteNavContent | null;
  footer: SiteFooterContent | null;
}) {
  const newsHref = await pageHref("/news");
  const locale = await pageLocale();
  const ui = dictionary(locale).news;
  return (
    <Shell nav={nav} footer={footer} locale={locale}>
      <div className="tp-hero news-removed" role="status">
        <div className="tp-inner">
          <p className="tp-eyebrow">{ui.eyebrow}</p>
          <h1 className="tp-display">{ui.removedTitle}</h1>
          <p className="tp-lead">{ui.removedText}</p>
          <Link href={newsHref} className="tp-button news-removed-link">
            {ui.back}
          </Link>
        </div>
      </div>
    </Shell>
  );
}
