/**
 * COM-1: the corporate site's own interface texts (frame, language selector, 404), per language. Content texts (menus, footer, pages) come from the CMS, never from here.
 * The Turkish texts are interface labels only. COM-2a adds the labels of the designed frame
 * (menu buttons, submenus, footer, contact details, preview); COM-2b the labels of the product
 * portfolio around its CMS content (section list, table headings); COM-3 the labels of the news
 * list and articles (dates, pages, back link, a withdrawn article); COM-4 the contact form's
 * labels and answers (its notice is the published legal text, never from here). The COM-2a
 * placeholder home
 * is gone: the home page is the CMS page `corporate.home`.
 *
 * Pure (no Next.js, no `@/` imports) so `node --test` runs it as is.
 *
 * ML-ADMIN-B (DP-437, docs/i18n/ml-admin-b-design.md B3/B4): the texts are data (`SiteUiText`).
 * The server reads them per language (lib/ui-texts-api.ts `ensureUi`, cached 30 s) and stores the
 * built dictionary here (`setLiveTexts`); `dictionary(locale)` answers the live one, else the
 * bundled one of the language, else English. `uiFormsComplete(locale)` is false while a form key
 * (contact form, privacy, cookies) is missing in the language: its form stays closed.
 */
import type { RouteLocale } from "./locale-routing.ts";

/** COM-4: the contact form's labels and answers ({count}: minutes, {version}: notice version). */
export interface ContactFormLabels {
  name: string;
  email: string;
  company: string;
  country: string;
  phone: string;
  subject: string;
  message: string;
  optional: string;
  requiredNote: string;
  select: string;
  website: string;
  tooManyOne: string;
  tooManyOther: string;
  checkFields: string;
  unavailable: string;
  failed: string;
  noConnection: string;
  thankYou: string;
  received: string;
  outdated: string;
  reload: string;
  noticeTitle: string;
  noticeVersion: string;
  readPrivacyPolicy: string;
  newTab: string;
  send: string;
  sending: string;
  /** Shown with the disabled form where the notice of the page's language is not approved. */
  notInLanguage: string;
}

/** COM-6: the cookie choice (components/cookie-consent.tsx). Interface texts, not a legal text. */
export interface CookieLabels {
  title: string;
  text: string;
  privacy: string;
  accept: string;
  reject: string;
  preferences: string;
  preferencesTitle: string;
  necessaryTitle: string;
  necessaryText: string;
  alwaysOn: string;
  analyticsTitle: string;
  analyticsText: string;
  save: string;
  saved: string;
  settings: string;
}

export interface SiteDictionary {
  skipToContent: string;
  menu: string;
  languages: string;
  comingSoon: string;
  footerContact: string;
  /** COM-2a: the phone menu's buttons and the label of a submenu button ({label}: the item). */
  openMenu: string;
  closeMenu: string;
  openSubmenu: string;
  /** Read after a link that opens in a new tab. */
  newTab: string;
  homeLink: string;
  footer: { label: string; social: string; legal: string };
  contact: { phone: string; email: string; address: string; map: string };
  preview: { badge: string; text: string; unavailable: string };
  notFound: { title: string; text: string; home: string };
  /** COM-2b: the product portfolio's own labels (its texts come from the CMS). */
  portfolio: { onThisPage: string; property: string; unit: string };
  /** COM-3: the news list and article labels ({page}, {pages}: page numbers). */
  news: {
    listLabel: string;
    readMore: string;
    back: string;
    notPublishedYet: string;
    pagination: string;
    previous: string;
    next: string;
    pageOf: string;
    pageTitle: string;
    removedTitle: string;
    removedText: string;
  };
  privacy: { title: string; draft: string; draftText: string; version: string };
  contactForm: ContactFormLabels;
  unavailable: string;
  cookies: CookieLabels;
  /** COM-7: the home page's activity area switcher and lists (interface labels only). */
  home: { areas: string; areaOf: string; latest: string };
}

const EN: SiteDictionary = {
  skipToContent: "Skip to content",
  menu: "Main menu",
  languages: "Language",
  comingSoon: "coming soon",
  footerContact: "Contact",
  openMenu: "Open menu",
  closeMenu: "Close menu",
  openSubmenu: "Show the {label} submenu",
  newTab: "(opens in a new tab)",
  homeLink: "Dream Petroleum home page",
  footer: { label: "Site footer", social: "Follow us", legal: "Legal" },
  contact: {
    phone: "Phone",
    email: "E-mail",
    address: "Address",
    map: "View on map",
  },
  preview: {
    badge: "Preview",
    text: "Draft preview. Not published and not indexed; the link expires after 15 minutes.",
    unavailable: "This preview link is invalid or has expired. Open a new preview from the admin.",
  },
  notFound: {
    title: "Page not found",
    text: "The page you are looking for does not exist or has moved.",
    home: "Go to the home page",
  },
  portfolio: { onThisPage: "On this page", property: "Property", unit: "Unit" },
  news: {
    listLabel: "Articles",
    readMore: "Read article",
    back: "All news",
    notPublishedYet: "Not published yet",
    pagination: "News pages",
    previous: "Newer articles",
    next: "Older articles",
    pageOf: "Page {page} of {pages}",
    pageTitle: "{title} · Page {page}",
    removedTitle: "This article is no longer available",
    removedText: "It has been taken off the site. The other news and insights are still available.",
  },
  privacy: {
    title: "Privacy Policy",
    draft: "Draft — not for publication",
    draftText: "Not shown in production until these are settled:",
    version: "Version",
  },
  contactForm: {
    name: "Your name",
    email: "Your e-mail",
    company: "Company",
    country: "Country",
    phone: "Phone number",
    subject: "Subject",
    message: "Your message",
    optional: "(optional)",
    requiredNote: "Fields marked * are required.",
    select: "Select…",
    website: "Website",
    tooManyOne: "Too many messages. Please try again in about {count} minute.",
    tooManyOther: "Too many messages. Please try again in about {count} minutes.",
    checkFields: "Please check these fields:",
    unavailable: "The contact form is not available right now. Please call or e-mail us.",
    failed: "Something went wrong. Please try again in a moment, or call or e-mail us.",
    noConnection: "No connection. Please try again.",
    thankYou: "Thank you",
    received: "We have received your message and will reply by e-mail.",
    outdated:
      "Our privacy information was updated after you opened this page. Read the current version, then send your message again.",
    reload: "Reload the page",
    noticeTitle: "How we use your details",
    noticeVersion: "Notice version {version}",
    readPrivacyPolicy: "Read the Privacy Policy",
    newTab: "(opens in a new tab)",
    send: "Send message",
    sending: "Sending…",
    notInLanguage:
      "The contact form is not available in this language yet. Please call or e-mail us, or use the English version of this page.",
  },
  unavailable: "This page is temporarily unavailable. Please try again in a moment.",
  cookies: {
    title: "Cookies on this site",
    text: "We use necessary cookies to run this site. With your permission we also use Google Analytics cookies to see how the site is used. You can change your choice at any time under “Cookie settings”.",
    privacy: "Privacy Policy",
    accept: "Accept analytics",
    reject: "Reject analytics",
    preferences: "Preferences",
    preferencesTitle: "Cookie preferences",
    necessaryTitle: "Necessary",
    necessaryText: "Needed for the site to work and to remember your choice.",
    alwaysOn: "Always on",
    analyticsTitle: "Analytics (Google Analytics)",
    analyticsText: "Measures visits and the pages viewed; loaded only with your permission.",
    save: "Save preferences",
    saved: "Your cookie preferences were saved.",
    settings: "Cookie settings",
  },
  home: { areas: "Activity areas", areaOf: "{n} of {total}", latest: "Latest articles" },
};

const TR: SiteDictionary = {
  skipToContent: "İçeriğe geç",
  menu: "Ana menü",
  languages: "Dil",
  comingSoon: "yakında",
  footerContact: "İletişim",
  openMenu: "Menüyü aç",
  closeMenu: "Menüyü kapat",
  openSubmenu: "{label} alt menüsünü göster",
  newTab: "(yeni sekmede açılır)",
  homeLink: "Dream Petroleum ana sayfası",
  footer: { label: "Site alt bilgisi", social: "Bizi takip edin", legal: "Yasal" },
  contact: {
    phone: "Telefon",
    email: "E-posta",
    address: "Adres",
    map: "Haritada göster",
  },
  preview: {
    badge: "Önizleme",
    text: "Taslak önizlemesi. Yayımlanmadı ve dizine eklenmez; bağlantı 15 dakika sonra geçersiz olur.",
    unavailable:
      "Bu önizleme bağlantısı geçersiz veya süresi dolmuş. Yönetim panelinden yeni bir önizleme açın.",
  },
  notFound: {
    title: "Sayfa bulunamadı",
    text: "Aradığınız sayfa mevcut değil veya taşındı.",
    home: "Ana sayfaya git",
  },
  portfolio: { onThisPage: "Bu sayfada", property: "Özellik", unit: "Birim" },
  news: {
    listLabel: "Yazılar",
    readMore: "Yazıyı oku",
    back: "Tüm haberler",
    notPublishedYet: "Henüz yayımlanmadı",
    pagination: "Haber sayfaları",
    previous: "Daha yeni yazılar",
    next: "Daha eski yazılar",
    pageOf: "Sayfa {page} / {pages}",
    pageTitle: "{title} · Sayfa {page}",
    removedTitle: "Bu yazı artık yayında değil",
    removedText: "Yazı siteden kaldırıldı. Diğer haber ve yazılar yayında.",
  },
  privacy: {
    title: "Gizlilik Politikası",
    draft: "Taslak — yayın için değil",
    draftText: "Bunlar tamamlanana kadar production ortamında gösterilmez:",
    version: "Sürüm",
  },
  contactForm: {
    name: "Adınız",
    email: "E-posta adresiniz",
    company: "Şirket",
    country: "Ülke",
    phone: "Telefon numarası",
    subject: "Konu",
    message: "Mesajınız",
    optional: "(isteğe bağlı)",
    requiredNote: "* ile işaretli alanlar zorunludur.",
    select: "Seçin…",
    website: "Web sitesi",
    tooManyOne: "Çok fazla mesaj gönderildi. Lütfen yaklaşık {count} dakika sonra tekrar deneyin.",
    tooManyOther:
      "Çok fazla mesaj gönderildi. Lütfen yaklaşık {count} dakika sonra tekrar deneyin.",
    checkFields: "Lütfen şu alanları kontrol edin:",
    unavailable: "İletişim formu şu anda kullanılamıyor. Lütfen bizi arayın veya e-posta gönderin.",
    failed:
      "Bir sorun oluştu. Lütfen biraz sonra tekrar deneyin ya da bizi arayın veya e-posta gönderin.",
    noConnection: "Bağlantı yok. Lütfen tekrar deneyin.",
    thankYou: "Teşekkür ederiz",
    received: "Mesajınızı aldık; size e-posta ile dönüş yapacağız.",
    outdated:
      "Bu sayfayı açtıktan sonra gizlilik bilgilendirmemiz güncellendi. Güncel metni okuyun, ardından mesajınızı yeniden gönderin.",
    reload: "Sayfayı yenile",
    noticeTitle: "Bilgilerinizi nasıl kullanıyoruz",
    noticeVersion: "Bilgilendirme sürümü {version}",
    readPrivacyPolicy: "Gizlilik Politikasını okuyun",
    newTab: "(yeni sekmede açılır)",
    send: "Mesajı gönder",
    sending: "Gönderiliyor…",
    notInLanguage:
      "İletişim formu bu dilde henüz kullanılamıyor. Lütfen bizi arayın veya e-posta gönderin ya da sayfanın İngilizce sürümünü kullanın.",
  },
  unavailable: "Bu sayfa geçici olarak kullanılamıyor. Lütfen biraz sonra tekrar deneyin.",
  cookies: {
    title: "Bu sitede çerezler",
    text: "Sitenin çalışması için zorunlu çerezler kullanıyoruz. İzin verirseniz sitenin nasıl kullanıldığını görmek için Google Analytics çerezlerini de kullanırız. Seçiminizi istediğiniz zaman “Çerez ayarları” bölümünden değiştirebilirsiniz.",
    privacy: "Gizlilik Politikası",
    accept: "Analitiği kabul et",
    reject: "Analitiği reddet",
    preferences: "Tercihler",
    preferencesTitle: "Çerez tercihleri",
    necessaryTitle: "Zorunlu",
    necessaryText: "Sitenin çalışması ve seçiminizin hatırlanması için gereklidir.",
    alwaysOn: "Her zaman açık",
    analyticsTitle: "Analitik (Google Analytics)",
    analyticsText: "Ziyaretleri ve görüntülenen sayfaları ölçer; yalnız izninizle yüklenir.",
    save: "Tercihleri kaydet",
    saved: "Çerez tercihleriniz kaydedildi.",
    settings: "Çerez ayarları",
  },
  home: { areas: "Faaliyet alanları", areaOf: "{n} / {total}", latest: "Son yazılar" },
};

const DICTIONARIES: Record<string, SiteDictionary> = { en: EN, tr: TR };

/** B4: the sections whose words must exist in the page's language (as `UI_FORM_SECTIONS.CORPORATE`). */
export const FORM_SECTIONS: readonly string[] = ["contactForm", "privacy", "cookies"];

interface Live {
  dictionary: SiteDictionary;
  formsComplete: boolean;
}

const live = new Map<string, Live>();

function rebuild<T>(skeleton: T, pick: (key: string, code: string) => string, prefix = ""): T {
  if (typeof skeleton === "string") return pick(prefix, skeleton) as T;
  if (skeleton === null || typeof skeleton !== "object") return skeleton;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(skeleton as Record<string, unknown>)) {
    out[k] = rebuild(v, pick, prefix ? `${prefix}.${k}` : k);
  }
  return out as T;
}

/**
 * Builds and stores a language's live dictionary from the API's answer (own text, else source
 * text, else code text); true when every form key has its own text (always for the source).
 */
export function setLiveTexts(
  locale: string,
  sourceLocale: string,
  texts: Readonly<Record<string, string>>,
  source: Readonly<Record<string, string>>,
): boolean {
  const isSource = locale === sourceLocale;
  const own = isSource ? source : texts;
  const skeleton = DICTIONARIES[locale] ?? EN;
  const dict = rebuild(skeleton, (key, code) => own[key] ?? source[key] ?? code);
  const formsComplete =
    isSource ||
    Object.keys(source).every(
      (key) => !FORM_SECTIONS.includes(key.split(".")[0] ?? "") || key in texts,
    );
  live.set(locale, { dictionary: dict, formsComplete });
  return formsComplete;
}

/** For tests: forget the live dictionaries. */
export function clearLiveTexts(): void {
  live.clear();
}

export function dictionary(locale: RouteLocale): SiteDictionary {
  return live.get(locale)?.dictionary ?? DICTIONARIES[locale] ?? EN;
}

/** B4: whether the language's form may be shown (bundled languages are complete). */
export function uiFormsComplete(locale: string): boolean {
  const l = live.get(locale);
  if (l) return l.formsComplete;
  return locale in DICTIONARIES;
}

/** `{name}` placeholders filled from `values` (unknown names stay as they are). */
export function interpolate(text: string, values: Record<string, string>): string {
  return text.replace(/\{(\w+)\}/g, (m, name: string) => values[name] ?? m);
}
