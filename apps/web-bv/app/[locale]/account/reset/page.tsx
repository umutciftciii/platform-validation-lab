import type { Metadata } from "next";

import { MemberFrame, memberMetadata } from "@/components/member/member-frame";
import { ResetForm } from "@/components/member/member-forms";
import { privacyLocale } from "@/lib/catalog-locale";
import { dictionary, memberUi } from "@/lib/i18n";
import { localizeHref } from "@/lib/locale-routing";
import { memberLocale } from "@/lib/member-api";

export async function generateMetadata(): Promise<Metadata> {
  const locale = await privacyLocale();
  return memberMetadata(dictionary(locale).member.metaReset);
}

/** DP-039: the e-mailed reset link (`#t=<token>`, valid 30 minutes); every session ends. */
export default async function ResetPage() {
  const locale = await privacyLocale();
  return (
    <MemberFrame locale={locale} path="/account" title={dictionary(locale).member.resetTitle}>
      <ResetForm
        ui={memberUi(locale)}
        locale={memberLocale(locale)}
        signInHref={localizeHref(locale, "/account/sign-in")}
        forgotHref={localizeHref(locale, "/account/forgot")}
      />
    </MemberFrame>
  );
}
