import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";

import { COUNTRY_CODES, MEMBER_PRIVACY_NOTICE_TEXT, MEMBER_PRIVACY_NOTICE_VERSION } from "@dream/contracts";
import { MemberFallback, MemberFrame, memberMetadata } from "@/components/member/member-frame";
import { RegisterForm } from "@/components/member/member-forms";
import { privacyLocale } from "@/lib/catalog-locale";
import { countryOptions, dictionary, memberUi } from "@/lib/i18n";
import { sitePrivacyNow } from "@/lib/legal-texts-api";
import { localizeHref, type RouteLocale } from "@/lib/locale-routing";
import { memberLocale } from "@/lib/member-api";
import { privacyPolicyHref } from "@/lib/privacy";

export async function generateMetadata(): Promise<Metadata> {
  const locale = await privacyLocale();
  return memberMetadata(dictionary(locale).member.metaRegister);
}

/**
 * DP-039 (ADR-037 D10): registration. The member privacy notice is shown and must be confirmed;
 * its version (MEMBER_PRIVACY_NOTICE_VERSION) travels with the registration. A registration never
 * creates a staff account and never touches the lead / CRM records.
 */
export default async function RegisterPage() {
  const locale = await privacyLocale();
  const ui = dictionary(locale).member;
  return (
    <MemberFrame locale={locale} path="/account" title={ui.registerTitle} intro={ui.registerIntro}>
      <Suspense fallback={<MemberFallback />}>
        <Register locale={locale} />
      </Suspense>
    </MemberFrame>
  );
}

async function Register({ locale }: { locale: RouteLocale }) {
  await connection();
  const privacy = await sitePrivacyNow().catch(() => null);
  return (
    <RegisterForm
      ui={memberUi(locale)}
      locale={memberLocale(locale)}
      countries={countryOptions(locale, COUNTRY_CODES)}
      privacy={{
        version: MEMBER_PRIVACY_NOTICE_VERSION,
        // DP-466 (ADR-039 D3): the one source of the member notice (not a UI text the site edits).
        text: MEMBER_PRIVACY_NOTICE_TEXT[memberLocale(locale)],
        href: privacy && privacy.gate.publish ? privacyPolicyHref(locale, privacy.locales) : null,
      }}
      signInHref={localizeHref(locale, "/account/sign-in")}
    />
  );
}
