import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";

import { MemberFallback, MemberFrame, memberMetadata } from "@/components/member/member-frame";
import { SignInForm } from "@/components/member/member-forms";
import { privacyLocale } from "@/lib/catalog-locale";
import { dictionary, memberUi } from "@/lib/i18n";
import { localizeHref, type RouteLocale } from "@/lib/locale-routing";
import { memberLocale, memberSession, safeNext } from "@/lib/member-api";

export async function generateMetadata(): Promise<Metadata> {
  const locale = await privacyLocale();
  return memberMetadata(dictionary(locale).member.metaSignIn);
}

/** DP-039: sign in; `?next=` is a same-site path (a members-only download), else the account. */
export default async function SignInPage({ searchParams }: PageProps<"/[locale]/account/sign-in">) {
  const locale = await privacyLocale();
  const ui = dictionary(locale).member;
  return (
    <MemberFrame locale={locale} path="/account" title={ui.signInTitle} intro={ui.signInIntro}>
      <Suspense fallback={<MemberFallback />}>
        <SignIn locale={locale} searchParams={searchParams} />
      </Suspense>
    </MemberFrame>
  );
}

async function SignIn({
  locale,
  searchParams,
}: {
  locale: RouteLocale;
  searchParams: PageProps<"/[locale]/account/sign-in">["searchParams"];
}) {
  await connection();
  const raw = (await searchParams)["next"];
  const account = localizeHref(locale, "/account");
  const next = safeNext(typeof raw === "string" ? raw : null, account);
  const session = await memberSession((await headers()).get("cookie"));
  if (session.ok) redirect(next);
  return (
    <SignInForm
      ui={memberUi(locale)}
      locale={memberLocale(locale)}
      next={next}
      registerHref={localizeHref(locale, "/account/register")}
      forgotHref={localizeHref(locale, "/account/forgot")}
    />
  );
}
