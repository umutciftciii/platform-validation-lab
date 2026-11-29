import type { Metadata } from "next";
import { AuthFrame } from "../../../../../components/auth/auth-frame";
import { CalendarCallback } from "../../../../../components/crm/calendar-callback";
import { getTranslator } from "../../../../../lib/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return { title: t("crmCalendarSync.callback.title"), referrer: "no-referrer" };
}

/**
 * CRM R2 (ADR-032 D17): where Google and Microsoft send the browser back after the consent (the
 * registered redirect URI). The page posts `state` and `code` to the API once and removes them
 * from the address bar at once; the API exchanges the code (PKCE) and connects the calendar.
 *
 * DP-365: the provider's redirect is a cross-site navigation, on which the SameSite=Strict
 * session cookie is not sent. The page is therefore outside the console layout and public in
 * proxy.ts (this exact path only): the server renders only the frame and never sees the code.
 * The browser's same-origin post carries the cookie; the API checks the session (401 without
 * one: nothing is connected), the state's owner, expiry and single use, and the module switch.
 */
export default async function CalendarCallbackPage() {
  const t = await getTranslator();
  return (
    <AuthFrame>
      <h1 className="type-display mb-6 text-[2rem] font-semibold leading-tight text-ink">
        {t("crmCalendarSync.callback.title")}
      </h1>
      <CalendarCallback />
    </AuthFrame>
  );
}
