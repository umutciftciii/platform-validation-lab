import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";

import { COUNTRY_CODES, MEMBER_PRIVACY_NOTICE_TEXT } from "@dream/contracts";
import { MemberFallback, MemberFrame, memberMetadata } from "@/components/member/member-frame";
import { DownloadLink } from "@/components/products/download-link";
import {
  MemberNoticeForm,
  PasswordChangeForm,
  ProfileForm,
  SignOutButton,
} from "@/components/member/member-forms";
import { privacyLocale } from "@/lib/catalog-locale";
import { countryOptions, dictionary, formatDate, interpolate, memberUi } from "@/lib/i18n";
import { localizeHref, type RouteLocale } from "@/lib/locale-routing";
import { memberDocuments, memberLocale, memberSession } from "@/lib/member-api";
import { STATUS_KEY } from "@/lib/member-paths";

export async function generateMetadata(): Promise<Metadata> {
  const locale = await privacyLocale();
  return memberMetadata(dictionary(locale).member.metaAccount);
}

/**
 * DP-039 / DP-040 (ADR-037): the member's account — membership status, the member documents
 * opened to the member (downloads through `/product-documents/<id>?m=<locale>`), the profile, the
 * password and signing out. Signed out: the sign-in page.
 */
export default async function AccountPage({ searchParams }: PageProps<"/[locale]/account">) {
  const locale = await privacyLocale();
  return (
    <MemberFrame locale={locale} path="/account" title={dictionary(locale).member.accountTitle}>
      <Suspense fallback={<MemberFallback />}>
        <Account locale={locale} searchParams={searchParams} />
      </Suspense>
    </MemberFrame>
  );
}

async function Account({
  locale,
  searchParams,
}: {
  locale: RouteLocale;
  searchParams: PageProps<"/[locale]/account">["searchParams"];
}) {
  await connection();
  const cookie = (await headers()).get("cookie");
  const [session, docs, query] = await Promise.all([
    memberSession(cookie),
    memberDocuments(cookie, locale),
    searchParams,
  ]);
  if (!session.ok && session.reason === "signed_out") {
    redirect(localizeHref(locale, "/account/sign-in"));
  }
  const ui = memberUi(locale);
  if (!session.ok) {
    return (
      <p className="tp-contact-alert tp-contact-alert-error" role="alert">
        {ui.failed}
      </p>
    );
  }
  const { member, access, downloads } = session.data;
  const ml = memberLocale(locale);
  const denied = query["denied"] === "1";
  // DP-466: a member download refused because the notice or the profile is missing.
  const blocked =
    query["download"] === "notice" ? ui.blockedNotice : query["download"] === "profile" ? ui.blockedProfile : null;
  return (
    <>
      {denied ? (
        <p className="tp-contact-alert tp-contact-alert-error mb-6" role="alert">
          {ui.denied}
        </p>
      ) : null}
      {blocked ? (
        <p className="tp-contact-alert tp-contact-alert-error mb-6" role="alert">
          {blocked}
        </p>
      ) : null}
      <div className="tp-contact-form">
        <p className="tp-contact-field-label">{ui.statusLabel}</p>
        <p className="member-status" data-status={member.status}>
          {ui.status[STATUS_KEY[member.status]]}
        </p>
        <p className="mt-3 text-glass/90">{ui.statusText[STATUS_KEY[member.status]]}</p>
        <p className="member-hint mt-3">
          {member.email} · {interpolate(ui.memberSince, { date: formatDate(locale, member.memberSince) })}
        </p>
      </div>

      {access ? (
        <section className="member-section" id="member-downloads" aria-labelledby="member-downloads-title">
          <h2 id="member-downloads-title" className="member-section-title">
            {ui.downloadsTitle}
          </h2>
          {!downloads.open ? (
            <p className="member-hint">{ui.downloadsClosed}</p>
          ) : (
            <>
              <p className="member-hint">{ui.downloadsReady}</p>
              {downloads.noticeAcknowledged ? (
                <p className="member-hint" data-notice="confirmed">
                  {ui.noticeConfirmed}
                </p>
              ) : (
                <MemberNoticeForm
                  ui={ui}
                  locale={ml}
                  notice={{ version: downloads.noticeVersion, text: MEMBER_PRIVACY_NOTICE_TEXT[ml] }}
                  source="ACCOUNT_PAGE"
                />
              )}
              {downloads.profileComplete ? null : (
                <p className="tp-contact-alert tp-contact-alert-error mt-4" data-profile="incomplete">
                  {ui.profileIncomplete}
                </p>
              )}
            </>
          )}
        </section>
      ) : null}

      <section className="member-section" aria-labelledby="member-documents">
        <h2 id="member-documents" className="member-section-title">
          {ui.documentsTitle}
        </h2>
        {!docs.ok ? (
          <p className="member-hint">{ui.documentsUnavailable}</p>
        ) : !access || docs.data.length === 0 ? (
          <p className="member-hint">{ui.noDocuments}</p>
        ) : (
          <ul className="member-documents">
            {docs.data.map((d) => (
              <li key={d.id}>
                <DownloadLink
                  href={`/product-documents/${d.id}?m=${ml}`}
                  className="tp-contact-inline-link"
                >
                  {d.title}
                </DownloadLink>
                <span className="member-hint">
                  {d.productName} · {d.type} · {d.language.toUpperCase()}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="member-section" aria-labelledby="member-profile">
        <h2 id="member-profile" className="member-section-title">
          {ui.profileTitle}
        </h2>
        <ProfileForm
          ui={ui}
          locale={ml}
          countries={countryOptions(locale, COUNTRY_CODES)}
          initial={{
            displayName: member.displayName ?? "",
            company: member.company ?? "",
            jobTitle: member.jobTitle ?? "",
            phone: member.phone ?? "",
            country: member.country ?? "",
            locale: member.locale,
          }}
        />
      </section>

      <section className="member-section" aria-labelledby="member-password">
        <h2 id="member-password" className="member-section-title">
          {ui.passwordTitle}
        </h2>
        <PasswordChangeForm ui={ui} locale={ml} />
      </section>

      <SignOutButton ui={ui} after={localizeHref(locale, "/account/sign-in")} />
    </>
  );
}
