import type { Metadata } from "next";

import { MemberFrame, memberMetadata } from "@/components/member/member-frame";
import { VerifyView } from "@/components/member/member-forms";
import { privacyLocale } from "@/lib/catalog-locale";
import { dictionary, memberUi } from "@/lib/i18n";
import { localizeHref } from "@/lib/locale-routing";

export async function generateMetadata(): Promise<Metadata> {
  const locale = await privacyLocale();
  return memberMetadata(dictionary(locale).member.metaVerify);
}

/** DP-039: the e-mailed confirmation link (`#t=<token>`; the token never reaches a server log). */
export default async function VerifyPage() {
  const locale = await privacyLocale();
  return (
    <MemberFrame locale={locale} path="/account" title={dictionary(locale).member.verifyTitle}>
      <VerifyView ui={memberUi(locale)} signInHref={localizeHref(locale, "/account/sign-in")} />
    </MemberFrame>
  );
}
