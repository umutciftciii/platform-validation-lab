import Image from "next/image";
import { CookieConsent, CookieSettingsButton, SocialIcon } from "@dream/ui";

import { type FooterLink, type SiteFooterContent } from "@/content/site-footer";
import { cookiePolicyHref, cookieSettings } from "@/lib/cookie-settings";
import { sitePrivacyNow } from "@/lib/legal-texts-api";
import { isRouteLocale, splitLocale, type RouteLocale } from "@/lib/locale-routing";
import { PRIVACY_PATH, privacyPolicyHref } from "@/lib/privacy";

/**
 * DP-095 D-T5: the policy link of the legal line renders as text where the policy is not
 * published. ML-3: the link arrives with its language prefix (`/en/privacy`) and points at the
 * policy in a language that has one (a Dutch page links the English policy, ADR-028 D12).
 * DP-298: `policy` is the API's snapshot (null: not published here, or not readable).
 */
function legalLink(
  link: FooterLink,
  policy: { locales: readonly RouteLocale[] } | null,
): FooterLink {
  const split = splitLocale(link.href ?? "");
  const isPolicy = link.href === PRIVACY_PATH || split?.rest === PRIVACY_PATH;
  if (!isPolicy) return link;
  if (!policy) return { ...link, href: null };
  return split ? { ...link, href: privacyPolicyHref(split.locale, policy.locales) } : link;
}

/**
 * Page footer. A server component with no client script: every link works with
 * JavaScript off, and the entrance is CSS only (see `.site-footer` in globals.css). CMS S2: the
 * content comes from the published `bv.site-footer` fragment (lib/cms-home.ts).
 *
 * COOKIE-1 (ADR-035): the cookie consent (@dream/ui CookieConsent, the page's only client part
 * here) from the published `bv.site-cookies` fragment of the page's language; "Cookie settings"
 * and the cookie policy in the legal line, where they exist.
 *
 * DP-515: `variant="home"` stages the call (headline and button) as the home page's one closing
 * call: larger, over a faint amber light, its own entrance (CSS only, see `.site-footer[data-variant]`).
 * The content, the markup and every other page's footer are unchanged.
 */
export default async function SiteFooter({
  content,
  variant,
}: {
  content: SiteFooterContent;
  variant?: "home";
}) {
  const { contact } = content;
  const locale = isRouteLocale(content.locale) ? content.locale : null;
  const [privacy, cookies, cookiePolicy] = await Promise.all([
    sitePrivacyNow(),
    locale ? cookieSettings(locale) : null,
    locale ? cookiePolicyHref(locale) : null,
  ]);
  const policy = privacy.gate.publish ? { locales: privacy.locales } : null;

  return (
    <>
    <footer className="site-footer" data-variant={variant}>
      <div className="site-footer-inner">
        <div className="site-footer-call">
          {variant ? <div className="site-footer-glow" aria-hidden="true" /> : null}
          <h2 className="site-footer-headline">{content.headline}</h2>
          {content.cta === null ? null : content.cta.href === null ? (
            // DP-219: the button's page is not live: text instead of a link that would 404.
            <span className="site-footer-cta" aria-disabled="true">
              {content.cta.label}
              <span className="sr-only"> ({content.pendingNote})</span>
            </span>
          ) : (
            <a href={content.cta.href} className="site-footer-cta" {...newTabProps(content.cta)}>
              {content.cta.label}
              {variant ? (
                <span className="site-footer-cta-arrow" aria-hidden="true">
                  →
                </span>
              ) : null}
              {content.cta.newTab ? <span className="sr-only"> {content.newTab}</span> : null}
            </a>
          )}
        </div>

        <div className="site-footer-line" aria-hidden="true" />

        <div className="site-footer-main">
          <div className="site-footer-about">
            <a
              href={content.homeHref}
              className="site-footer-logo"
              aria-label={`${content.logo.alt}, ${content.homeLabel}`}
            >
              <Image
                src={content.logo.src}
                alt=""
                width={content.logo.width}
                height={content.logo.height}
              />
            </a>
            <p className="site-footer-intro">{content.intro}</p>

            <h3 className="site-footer-heading">{contact.title}</h3>
            <address className="site-footer-contact">
              <p>
                {contact.company}
                {contact.addressLines.map((line) => (
                  <span key={line} className="site-footer-address-line">
                    {line}
                  </span>
                ))}
              </p>
              {contact.phone.visible ? (
                <p>
                  <a href={contact.phone.href} className="site-footer-link">
                    {contact.phone.label}
                  </a>
                  <span className="site-footer-note">{contact.phone.note}</span>
                </p>
              ) : null}
              {contact.email.visible ? (
                <p>
                  <a href={contact.email.href} className="site-footer-link">
                    {contact.email.label}
                  </a>
                  <span className="site-footer-note">{contact.email.note}</span>
                </p>
              ) : null}
            </address>
            {content.social.length ? (
              // DP-219: social media links from the CMS, as text links in the footer's own style.
              // FOOTER-REG: with the network's icon (decorative; the label stays the name).
              <ul aria-label={content.socialLabel} className="site-footer-social">
                {content.social.map((link, i) => (
                  <li key={`${i}-${link.href}`}>
                    <a
                      href={link.href}
                      className="site-footer-link site-footer-social-link"
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <SocialIcon network={link.network} className="site-footer-social-icon" />
                      {link.label}
                      <span className="sr-only"> {content.newTab}</span>
                    </a>
                  </li>
                ))}
              </ul>
            ) : null}
            {content.registration.length ? (
              // FOOTER-REG: the company's registration details (BV only; CMS-managed).
              <dl className="site-footer-registration">
                {content.registration.map((r) => (
                  <div key={r.label} className="site-footer-registration-item">
                    <dt>{r.label}</dt>
                    <dd>{r.value}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
          </div>

          <nav aria-label={content.navLabel} className="site-footer-nav">
            {content.columns.map((column) => (
              <div key={column.title} className="site-footer-column">
                <h3 className="site-footer-heading">{column.title}</h3>
                <ul>
                  {column.links.map((link) => (
                    <li key={link.label}>
                      <FooterItem
                        link={link}
                        pendingNote={content.pendingNote}
                        newTabNote={content.newTab}
                      />
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
        </div>

        <div className="site-footer-base">
          <p>{content.copyright}</p>
          <ul aria-label={content.legalLabel} className="site-footer-legal">
            {content.legal.map((link) => (
              <li key={link.label}>
                <FooterItem
                  link={legalLink(link, policy)}
                  pendingNote={content.pendingNote}
                  newTabNote={content.newTab}
                />
              </li>
            ))}
            {cookies && cookiePolicy ? (
              <li>
                <a href={cookiePolicy} className="site-footer-link">
                  {cookies.labels.policyLink}
                </a>
              </li>
            ) : null}
            {cookies ? (
              <li>
                <CookieSettingsButton
                  label={cookies.labels.settings}
                  className="site-footer-link site-footer-cookie-settings"
                />
              </li>
            ) : null}
          </ul>
        </div>
      </div>
    </footer>
    {/* After the footer, not inside it: the bar sticks to the bottom of the screen (COOKIE-1). */}
    <CookieConsent settings={cookies} policyHref={cookiePolicy} />
    </>
  );
}

function newTabProps(link: FooterLink) {
  return link.newTab ? ({ target: "_blank", rel: "noopener noreferrer" } as const) : {};
}

/** A real link, or plain text when the page does not exist yet. */
function FooterItem({
  link,
  pendingNote,
  newTabNote,
}: {
  link: FooterLink;
  pendingNote: string;
  newTabNote: string;
}) {
  if (link.href === null) {
    return (
      <span className="site-footer-pending">
        {link.label}
        <span className="sr-only"> ({pendingNote})</span>
      </span>
    );
  }
  return (
    <a href={link.href} className="site-footer-link" {...newTabProps(link)}>
      {link.label}
      {link.newTab ? <span className="sr-only"> {newTabNote}</span> : null}
    </a>
  );
}
