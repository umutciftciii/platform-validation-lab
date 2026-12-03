import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";

import { CookieInventoryTable, CookieSettingsButton } from "@dream/ui";
import { SiteFrame } from "@/components/site-frame";
import { getSiteFrame } from "@/lib/cms";
import { COOKIE_POLICY_PATH, cookiePolicyGate } from "@/lib/cookie-settings";
import { dictionary } from "@/lib/i18n";
import { type RouteLocale } from "@/lib/locale-routing";
import { readyLocale } from "@/lib/page-locale";
import { privacyPolicyHref, sitePrivacy } from "@/lib/privacy";

type Params = PageProps<"/[locale]/cookies">["params"];

async function localeOf(params: Params): Promise<RouteLocale> {
  const { locale } = await params;
  return readyLocale(locale);
}

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const locale = await localeOf(params);
  const { settings } = await cookiePolicyGate(locale);
  return {
    title: `${settings?.labels.policyLink ?? "Cookies"} — Dream Petroleum`,
    // Like the privacy policy: never indexed while it may still be a draft (DP-095).
    robots: { index: false, follow: false },
  };
}

/**
 * COOKIE-1 (ADR-035): the corporate site's cookie policy — the site's own published `COOKIE_POLICY`
 * of the page's language (never BV's, never a shared text) and the cookie inventory of the
 * published `corporate.site-cookies` fragment. A wording without legal approval is a draft: shown
 * locally and on staging with the draft notice, a 404 in production (also decided by the proxy).
 */
export default async function CookiePolicyPage({ params }: { params: Params }) {
  await connection();
  const locale = await localeOf(params);
  const [{ settings, gate }, privacy] = await Promise.all([
    cookiePolicyGate(locale),
    sitePrivacy(locale),
  ]);
  if (!gate.publish || !settings?.policy) notFound();
  const t = dictionary(locale);
  const frame = await getSiteFrame(COOKIE_POLICY_PATH, locale);
  const policy = settings.policy;
  const paragraphs = policy.text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  const categories = settings.categories.filter((c) =>
    settings.cookies.some((k) => k.category === c.key),
  );
  return (
    <SiteFrame
      locale={locale}
      nav={frame.nav}
      footer={frame.footer}
      languages={frame.languages}
      privacyHref={
        privacy.gate.publish && privacy.texts ? privacyPolicyHref(locale, privacy.locales) : null
      }
    >
      <article className="section cookie-policy">
        <div className="container-site">
          <div className="prose-width legal-text">
            <h1 className="section-title">{settings.labels.policyLink}</h1>
            {gate.draft ? (
              <div role="note" className="notice mt-6">
                <p>
                  <strong>{t.privacy.draft}</strong>
                </p>
                <p>{t.privacy.draftText}</p>
                <ul>
                  {gate.blockers.map((b) => (
                    <li key={b}>{b}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            <p className="text-sm text-ink-3">
              {t.privacy.version} {policy.version}
            </p>
            {paragraphs.map((p, i) => (
              <p key={i} className="whitespace-pre-line">
                {p}
              </p>
            ))}
            <h2>{settings.labels.inventoryTitle}</h2>
            {categories.map((c) => (
              <section key={c.key} id={`cookies-${c.key}`}>
                <h3>{c.title}</h3>
                <p>{c.description}</p>
                <CookieInventoryTable settings={settings} category={c.key} />
              </section>
            ))}
            <p>
              <CookieSettingsButton
                label={settings.labels.settings}
                className="cookie-settings-link"
              />
            </p>
          </div>
        </div>
      </article>
    </SiteFrame>
  );
}
