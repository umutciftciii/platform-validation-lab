/**
 * COOKIE-1 (ADR-035): the starting content of the cookie fragments — what "Import into CMS"
 * (English) and "Create translation" with a proposal (Dutch on BV, Turkish on Corporate) put into
 * a NEW DRAFT. Nothing here is published by itself: an editor reviews, previews and publishes it.
 *
 * DRAFT WORDING — PENDING LEGAL REVIEW. The banner, category and inventory texts describe what the
 * code does today (inventory: docs/legal/cookie-inventory.md); they are not approved legal texts.
 * The cookie policy itself is a separate legal text (`COOKIE_POLICY`), never seeded as published.
 *
 * Inventory as found by COOKIE-1 (2026-12-03):
 *  - BV sets necessary cookies only: the choice cookie and, after the document request form, a
 *    short-lived HttpOnly download grant per document (`dp_dlg_<id>`, `__Secure-` on https);
 *    since DP-039 also the customer account's sign-in (`__Host-dp_member_session`, only after a
 *    registered customer signs in; added to the inventory 2026-12-07). No
 *    analytics, no marketing, no third-party script, no localStorage. Its banner therefore does
 *    not appear (nothing optional to ask about); the categories stay described for later use.
 *  - Corporate sets the choice cookie and, only after consent, the Google Analytics 4 cookies
 *    (`_ga`, `_ga_<container>`) where GA4 is configured for the environment (COM-6).
 */
import type { CookieSettingsContent } from "./cookie-consent.js";

const BV_EN: CookieSettingsContent = {
  consentRevision: 1,
  banner: {
    title: "Cookies on this site",
    text: "We use cookies that are necessary for this site to work. With your permission we would also use optional cookies, as described in each category. Optional cookies stay off until you turn them on, and you can change your choice at any time under “Cookie settings”.",
  },
  labels: {
    acceptAll: "Accept all",
    rejectOptional: "Reject optional",
    customize: "Customize",
    save: "Save choices",
    alwaysOn: "Always on",
    settings: "Cookie settings",
    policyLink: "Cookie policy",
    saved: "Your cookie choices were saved.",
    inventoryTitle: "Cookies used on this site",
    cookieName: "Cookie",
    provider: "Provider",
    duration: "Duration",
    purpose: "Purpose",
    noOptional:
      "This site currently uses only necessary cookies. There is nothing to turn on or off.",
  },
  categories: [
    {
      key: "necessary",
      title: "Necessary",
      description:
        "Needed for the site to work and to remember your cookie choice, and to deliver a technical document you requested. They cannot be turned off.",
    },
    {
      key: "preferences",
      title: "Preferences",
      description: "Remember settings you choose on the site, such as display options.",
    },
    {
      key: "analytics",
      title: "Analytics",
      description: "Help us understand how the site is used, so that we can improve it.",
    },
    {
      key: "marketing",
      title: "Marketing",
      description: "Used to show relevant content or advertising on other websites.",
    },
  ],
  cookies: [
    {
      name: "dp_consent",
      match: "exact",
      category: "necessary",
      provider: "Dream Petroleum BV",
      party: "first",
      duration: "6 months",
      purpose: "Remembers your cookie choice and the version of the cookie settings you saw.",
    },
    {
      name: "dp_dlg_",
      match: "prefix",
      category: "necessary",
      provider: "Dream Petroleum BV",
      party: "first",
      duration: "15 minutes",
      purpose:
        "Set after you request a technical document; allows the download of that one document. Not readable by scripts.",
    },
    {
      name: "__Secure-dp_dlg_",
      match: "prefix",
      category: "necessary",
      provider: "Dream Petroleum BV",
      party: "first",
      duration: "15 minutes",
      purpose:
        "The same download permission on a secure (https) connection. Not readable by scripts.",
    },
    {
      // LEGAL-FOOTER (2026-12-07): the customer account's sign-in (DP-039), set only when a
      // registered customer signs in; ends at sign-out, after 7 days without use, at most 30 days.
      name: "__Host-dp_member_session",
      match: "exact",
      category: "necessary",
      provider: "Dream Petroleum BV",
      party: "first",
      duration: "30 days at most (7 days without use)",
      purpose:
        "Keeps a registered customer signed in to the customer account. Only set when you sign in. Not readable by scripts.",
    },
  ],
};

/** Dutch proposal of the BV texts (formal register; brand names and cookie names unchanged). */
const BV_NL: CookieSettingsContent = {
  ...BV_EN,
  banner: {
    title: "Cookies op deze website",
    text: "Wij gebruiken cookies die nodig zijn om deze website te laten werken. Met uw toestemming gebruiken wij ook optionele cookies, zoals per categorie beschreven. Optionele cookies blijven uit totdat u ze inschakelt, en u kunt uw keuze altijd wijzigen via “Cookie-instellingen”.",
  },
  labels: {
    acceptAll: "Alles accepteren",
    rejectOptional: "Optionele weigeren",
    customize: "Aanpassen",
    save: "Keuzes opslaan",
    alwaysOn: "Altijd aan",
    settings: "Cookie-instellingen",
    policyLink: "Cookiebeleid",
    saved: "Uw cookiekeuzes zijn opgeslagen.",
    inventoryTitle: "Cookies op deze website",
    cookieName: "Cookie",
    provider: "Aanbieder",
    duration: "Bewaartermijn",
    purpose: "Doel",
    noOptional:
      "Deze website gebruikt momenteel alleen noodzakelijke cookies. Er is niets in of uit te schakelen.",
  },
  categories: [
    {
      key: "necessary",
      title: "Noodzakelijk",
      description:
        "Nodig om de website te laten werken, om uw cookiekeuze te onthouden en om een technisch document te leveren dat u hebt aangevraagd. Deze kunnen niet worden uitgeschakeld.",
    },
    {
      key: "preferences",
      title: "Voorkeuren",
      description: "Onthouden instellingen die u op de website kiest, zoals weergaveopties.",
    },
    {
      key: "analytics",
      title: "Analyse",
      description:
        "Helpen ons te begrijpen hoe de website wordt gebruikt, zodat wij deze kunnen verbeteren.",
    },
    {
      key: "marketing",
      title: "Marketing",
      description:
        "Worden gebruikt om relevante inhoud of advertenties op andere websites te tonen.",
    },
  ],
  cookies: [
    {
      ...(BV_EN.cookies[0] as CookieSettingsContent["cookies"][number]),
      duration: "6 maanden",
      purpose: "Onthoudt uw cookiekeuze en de versie van de cookie-instellingen die u zag.",
    },
    {
      ...(BV_EN.cookies[1] as CookieSettingsContent["cookies"][number]),
      duration: "15 minuten",
      purpose:
        "Wordt geplaatst nadat u een technisch document hebt aangevraagd; maakt het downloaden van dat ene document mogelijk. Niet leesbaar voor scripts.",
    },
    {
      ...(BV_EN.cookies[2] as CookieSettingsContent["cookies"][number]),
      duration: "15 minuten",
      purpose:
        "Dezelfde downloadtoestemming via een beveiligde (https-)verbinding. Niet leesbaar voor scripts.",
    },
    {
      ...(BV_EN.cookies[3] as CookieSettingsContent["cookies"][number]),
      duration: "maximaal 30 dagen (7 dagen zonder gebruik)",
      purpose:
        "Houdt een geregistreerde klant ingelogd in het klantaccount. Wordt alleen geplaatst wanneer u inlogt. Niet leesbaar voor scripts.",
    },
  ],
};

const CORPORATE_EN: CookieSettingsContent = {
  consentRevision: 1,
  banner: {
    title: "Cookies on this site",
    text: "We use cookies that are necessary for this site to work. With your permission we also use Google Analytics cookies to see how the site is used. Optional cookies stay off until you turn them on, and you can change your choice at any time under “Cookie settings”.",
  },
  labels: { ...BV_EN.labels },
  categories: [
    {
      key: "necessary",
      title: "Necessary",
      description:
        "Needed for the site to work and to remember your cookie choice. They cannot be turned off.",
    },
    BV_EN.categories[1] as CookieSettingsContent["categories"][number],
    {
      key: "analytics",
      title: "Analytics",
      description:
        "Google Analytics helps us understand how the site is used, so that we can improve it. Advertising features are off.",
    },
    BV_EN.categories[3] as CookieSettingsContent["categories"][number],
  ],
  cookies: [
    {
      name: "dp_consent",
      match: "exact",
      category: "necessary",
      provider: "Dream Petroleum",
      party: "first",
      duration: "6 months",
      purpose: "Remembers your cookie choice and the version of the cookie settings you saw.",
    },
    {
      name: "_ga",
      match: "exact",
      category: "analytics",
      provider: "Google (Google Analytics 4)",
      party: "first",
      duration: "2 years",
      purpose: "Distinguishes visitors to count visits and page views.",
    },
    {
      name: "_ga_",
      match: "prefix",
      category: "analytics",
      provider: "Google (Google Analytics 4)",
      party: "first",
      duration: "2 years",
      purpose: "Keeps the state of a visit for Google Analytics 4.",
    },
  ],
};

/** Turkish proposal of the Corporate texts. */
const CORPORATE_TR: CookieSettingsContent = {
  ...CORPORATE_EN,
  banner: {
    title: "Bu sitede çerezler",
    text: "Bu sitenin çalışması için gerekli çerezleri kullanıyoruz. İzin vermeniz hâlinde, sitenin nasıl kullanıldığını görmek için Google Analytics çerezlerini de kullanırız. İsteğe bağlı çerezler siz açana kadar kapalı kalır; tercihinizi istediğiniz zaman “Çerez ayarları” bölümünden değiştirebilirsiniz.",
  },
  labels: {
    acceptAll: "Tümünü kabul et",
    rejectOptional: "İsteğe bağlıları reddet",
    customize: "Özelleştir",
    save: "Tercihleri kaydet",
    alwaysOn: "Her zaman açık",
    settings: "Çerez ayarları",
    policyLink: "Çerez politikası",
    saved: "Çerez tercihleriniz kaydedildi.",
    inventoryTitle: "Bu sitede kullanılan çerezler",
    cookieName: "Çerez",
    provider: "Sağlayıcı",
    duration: "Süre",
    purpose: "Amaç",
    noOptional:
      "Bu site şu anda yalnızca zorunlu çerezleri kullanıyor. Açılıp kapatılacak bir şey yok.",
  },
  categories: [
    {
      key: "necessary",
      title: "Zorunlu",
      description:
        "Sitenin çalışması ve çerez tercihinizin hatırlanması için gereklidir. Kapatılamaz.",
    },
    {
      key: "preferences",
      title: "Tercihler",
      description: "Sitede seçtiğiniz görüntüleme seçenekleri gibi ayarları hatırlar.",
    },
    {
      key: "analytics",
      title: "Analitik",
      description:
        "Google Analytics, sitenin nasıl kullanıldığını anlamamıza ve siteyi geliştirmemize yardımcı olur. Reklam özellikleri kapalıdır.",
    },
    {
      key: "marketing",
      title: "Pazarlama",
      description: "Başka web sitelerinde ilgili içerik veya reklam göstermek için kullanılır.",
    },
  ],
  cookies: [
    {
      ...(CORPORATE_EN.cookies[0] as CookieSettingsContent["cookies"][number]),
      duration: "6 ay",
      purpose: "Çerez tercihinizi ve gördüğünüz çerez ayarları sürümünü hatırlar.",
    },
    {
      ...(CORPORATE_EN.cookies[1] as CookieSettingsContent["cookies"][number]),
      duration: "2 yıl",
      purpose:
        "Ziyaretleri ve sayfa görüntülemelerini saymak için ziyaretçileri birbirinden ayırır.",
    },
    {
      ...(CORPORATE_EN.cookies[2] as CookieSettingsContent["cookies"][number]),
      duration: "2 yıl",
      purpose: "Google Analytics 4 için ziyaretin durumunu tutar.",
    },
  ],
};

/** The English seeds ("Import into CMS"). */
export const COOKIE_SETTINGS_SEEDS = {
  "bv.site-cookies": { title: "Cookie settings", content: BV_EN },
  "corporate.site-cookies": { title: "Cookie settings", content: CORPORATE_EN },
} as const;

/** The translation proposals ("Create translation" with a proposal): same structure, own texts. */
export const COOKIE_SETTINGS_PROPOSALS: Readonly<
  Record<string, Readonly<Record<string, { title: string; content: CookieSettingsContent }>>>
> = {
  "bv.site-cookies": { nl: { title: "Cookie-instellingen", content: BV_NL } },
  "corporate.site-cookies": { tr: { title: "Çerez ayarları", content: CORPORATE_TR } },
};
