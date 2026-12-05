import type { Metadata } from "next";

import { MemberFrame, memberMetadata } from "@/components/member/member-frame";
import { ForgotForm } from "@/components/member/member-forms";
import { privacyLocale } from "@/lib/catalog-locale";
import { dictionary, memberUi } from "@/lib/i18n";
import { memberLocale } from "@/lib/member-api";

export async function generateMetadata(): Promise<Metadata> {
  const locale = await privacyLocale();
  return memberMetadata(dictionary(locale).member.metaForgot);
}

/** DP-039: ask for a password reset link (always the same answer, whatever the address). */
export default async function ForgotPage() {
  const locale = await privacyLocale();
  const ui = dictionary(locale).member;
  return (
    <MemberFrame locale={locale} path="/account" title={ui.forgotTitle} intro={ui.forgotIntro}>
      <ForgotForm ui={memberUi(locale)} locale={memberLocale(locale)} />
    </MemberFrame>
  );
}
