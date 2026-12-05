/**
 * E-mails of the member flows (DP-039, ADR-037), in the member's site language (en, nl).
 *
 * ADR-037 D6: a token-bearing e-mail is composed and handed to the mail sender right after the
 * transaction that stored the token's hash commits; the raw token exists only in memory and in
 * the message (no outbox row holds it). A failed send is audited with a reason code and the member
 * asks for a new link (resend / forgot), which invalidates the old token.
 */
import type { MailMessage } from "../../notifications/mail.js";
import type { MemberLocale } from "@dream/contracts";

type Kind = "verify" | "reset" | "already_registered";

const TEXT: Readonly<
  Record<MemberLocale, Record<Kind, { subject: string; body: (link: string) => string }>>
> = {
  en: {
    verify: {
      subject: "Confirm your e-mail address – Dream Petroleum BV",
      body: (link) =>
        [
          "Thank you for registering at Dream Petroleum BV.",
          "",
          "Please confirm your e-mail address with this link (valid for 24 hours):",
          link,
          "",
          "After the confirmation our team reviews your registration; you will be able to sign in right away.",
          "If you did not register, you can ignore this e-mail.",
        ].join("\n"),
    },
    reset: {
      subject: "Reset your password – Dream Petroleum BV",
      body: (link) =>
        [
          "A new password was requested for your Dream Petroleum BV member account.",
          "",
          "Choose a new password with this link (valid for 30 minutes):",
          link,
          "",
          "If you did not ask for this, you can ignore this e-mail; your password stays the same.",
        ].join("\n"),
    },
    already_registered: {
      subject: "Your Dream Petroleum BV member account",
      body: (link) =>
        [
          "Someone tried to register with this e-mail address at Dream Petroleum BV, but an account already exists.",
          "",
          "If it was you, sign in or choose a new password here:",
          link,
          "",
          "If it was not you, you can ignore this e-mail.",
        ].join("\n"),
    },
  },
  nl: {
    verify: {
      subject: "Bevestig uw e-mailadres – Dream Petroleum BV",
      body: (link) =>
        [
          "Bedankt voor uw registratie bij Dream Petroleum BV.",
          "",
          "Bevestig uw e-mailadres met deze link (24 uur geldig):",
          link,
          "",
          "Na de bevestiging beoordeelt ons team uw registratie; u kunt direct inloggen.",
          "Heeft u zich niet geregistreerd? Dan kunt u deze e-mail negeren.",
        ].join("\n"),
    },
    reset: {
      subject: "Stel uw wachtwoord opnieuw in – Dream Petroleum BV",
      body: (link) =>
        [
          "Er is een nieuw wachtwoord aangevraagd voor uw ledenaccount bij Dream Petroleum BV.",
          "",
          "Kies een nieuw wachtwoord met deze link (30 minuten geldig):",
          link,
          "",
          "Heeft u dit niet aangevraagd? Dan kunt u deze e-mail negeren; uw wachtwoord blijft ongewijzigd.",
        ].join("\n"),
    },
    already_registered: {
      subject: "Uw ledenaccount bij Dream Petroleum BV",
      body: (link) =>
        [
          "Iemand probeerde zich met dit e-mailadres te registreren bij Dream Petroleum BV, maar er bestaat al een account.",
          "",
          "Was u dat? Log dan in of kies hier een nieuw wachtwoord:",
          link,
          "",
          "Was u het niet? Dan kunt u deze e-mail negeren.",
        ].join("\n"),
    },
  },
};

export function memberMail(
  kind: Kind,
  locale: MemberLocale,
  to: string,
  link: string,
): MailMessage {
  const t = TEXT[locale][kind];
  return { to: [to], subject: t.subject, text: t.body(link) };
}

/** The page a member signs in on (link of the "already registered" e-mail). */
export function memberSignInLink(siteBaseUrl: string, locale: MemberLocale): string {
  return `${siteBaseUrl.replace(/\/+$/, "")}/${locale}/account/forgot`;
}
