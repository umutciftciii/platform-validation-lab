/**
 * ADM-1: denetim kaydı (DP-070) ve Siteler (DP-316) ekranlarının Türkçe metinleri. Anahtarlar
 * İngilizce sözlükle birebir aynıdır. Olay kodları, kaynak türleri, site anahtarları, alan adları ve
 * dil etiketleri veridir, olduğu gibi gösterilir. Terimler docs/i18n/admin-glossary.md.
 */
import type { Messages } from "../../types";

export const auditLog: Messages["auditLog"] = {
  page: {
    title: "Denetim kaydı",
    description:
      "Okuyabildiğiniz sitelerin oturum açmaları, yetki değişiklikleri ve yayınları, en yenisi önce. Korumalı sistem sahibi olayları Sistem yönetiminde kalır.",
    forbiddenTitle: "Denetim kaydına erişiminiz yok",
    forbiddenBody: "Rolleriniz denetim kaydını okuma yetkisi içermiyor.",
    errorTitle: "Denetim kaydı yüklenemedi",
    errorBody: "Biraz sonra tekrar deneyin.",
    emptyTitle: "Kayıt yok",
    emptyBody: "Bu filtrelere uyan denetim kaydı yok.",
  },
  filters: {
    form: "Denetim kaydını filtreleyin",
    site: "Site",
    allSites: "Tüm siteler",
    platform: "Platform (site yok)",
    outcome: "Sonuç",
    anyOutcome: "Tüm sonuçlar",
    action: "Olay kodu şununla başlar",
    actionHint: "Örneğin iam. veya cms.page",
    apply: "Uygula",
    reset: "Filtreleri temizle",
  },
  list: {
    label: "Denetim kayıtları",
    when: "Zaman",
    actor: "İşlemi yapan",
    event: "Olay",
    resource: "Kaynak",
    site: "Site",
    outcome: "Sonuç",
    reason: "Gerekçe",
    platform: "Platform",
    otherSite: "Diğer site",
    system: "Sistem",
    unknownActor: "Eski personel",
    older: "Daha eski kayıtlar",
    newest: "En yenilere dön",
  },
  outcome: { SUCCESS: "Başarılı", DENIED: "Reddedildi", FAILURE: "Başarısız" },
};

export const sitesPage: Messages["sitesPage"] = {
  page: {
    title: "Siteler",
    description:
      "Public siteler, alan adları ve dilleri. Platform yöneticileri dil ekler, dilleri ziyaretçilere açar veya gizler, ziyaretçi varsayılanını seçer ve ne kadarının çevrildiğini görür; içerik İçerik bölümünde, modüller Sistem yönetiminde yönetilir.",
    forbiddenTitle: "Sitelere erişiminiz yok",
    forbiddenBody: "Siteleri okumak için platform yöneticisi rolü gerekir.",
    errorTitle: "Siteler yüklenemedi",
    errorBody: "Biraz sonra tekrar deneyin.",
    emptyTitle: "Site yok",
  },
  site: {
    key: "Site anahtarı",
    domain: "Alan adı",
    sourceLanguage: "Kaynak dil",
    sourceHint: "Tüm çeviriler bu dilden yapılır; yalnız platform migration'ı ile değişir.",
    visitorDefault: "Ziyaretçi varsayılanı",
    visitorDefaultHint:
      "Ziyaretçinin sitenin ana adresinde gördüğü dil; hreflang x-default değeri de budur.",
    languages: "Diller",
    noLanguages: "Henüz dil yok",
    open: "{domain} adresini aç",
  },
  locale: {
    default: "ziyaretçi varsayılanı",
    source: "kaynak",
    public: "public",
    notPublic: "public değil",
    disabled: "kapalı",
  },
  visibility: {
    show: "Public yap",
    hide: "Ziyaretçilerden gizle",
    showLabel: "{site} sitesinde {locale} dilini public yap",
    hideLabel: "{site} sitesinde {locale} dilini ziyaretçilerden gizle",
    showTitle: "{site} sitesinde {locale} public yapılsın mı?",
    hideTitle: "{site} sitesinde {locale} gizlensin mi?",
    showText:
      "Ziyaretçiler yayındaki {locale} sayfalarını ve ürünlerini, dil seçiciyi, hreflang bağlantılarını ve site haritasını görür. Yayınlanmamış taslaklar gizli kalır. Doğrulama kodunuz istenir ve işlem denetim kaydına yazılır.",
    hideText:
      "Ziyaretçiler için tüm {locale} adresleri 404 döner; dil seçiciden, hreflang bağlantılarından ve site haritasından çıkar. İçerik ve taslaklar korunur. Doğrulama kodunuz istenir ve işlem denetim kaydına yazılır.",
    confirmShow: "Public yap",
    confirmHide: "Gizle",
    cancel: "Vazgeç",
    doneShown: "{locale} artık {site} sitesinde public.",
    doneHidden: "{locale} artık {site} sitesinde gizli.",
    unchanged: "Değişiklik yok: {locale} zaten bu ayardaydı.",
    failed: "Dil ayarı değiştirilemedi.",
    noUi: "Bu dilde {count} arayüz metni hâlâ eksik: tüm metinler tamamlanınca public yapılabilir.",
  },
  manage: {
    up: "Yukarı taşı",
    down: "Aşağı taşı",
    upLabel: "{site} sitesinde {locale} dilini yukarı taşı",
    downLabel: "{site} sitesinde {locale} dilini aşağı taşı",
    enable: "Düzenlemeye aç",
    disable: "Kapat",
    makeDefault: "Ziyaretçi varsayılanı yap",
    enableLabel: "{site} sitesinde {locale} dilini düzenlemeye aç",
    disableLabel: "{site} sitesinde {locale} dilini kapat",
    makeDefaultLabel: "{site} sitesinde {locale} dilini ziyaretçi varsayılanı yap",
    enableTitle: "{site} sitesinde {locale} düzenlemeye açılsın mı?",
    disableTitle: "{site} sitesinde {locale} kapatılsın mı?",
    makeDefaultTitle: "{site} sitesinde {locale} ziyaretçi varsayılanı olsun mu?",
    orderTitle: "{site} sitesinde dillerin sırası değişsin mi?",
    enableText:
      "Editörler {locale} içerik yazabilir ve çevirebilir. Siz public yapana kadar ziyaretçiler {locale} dilinde hiçbir şey görmez. Doğrulama kodunuz istenir ve işlem denetim kaydına yazılır.",
    disableText:
      "Editörler artık {locale} içerik ekleyemez; hiçbir şey silinmez ve dil yeniden açılabilir. Doğrulama kodunuz istenir ve işlem denetim kaydına yazılır.",
    makeDefaultText:
      "Sitenin ana adresini açan ziyaretçiler {locale} sayfalarını görür; her dil kendi adreslerini korur, hreflang ve site haritası x-default olarak {locale} dilini gösterir. Çeviriler yine kaynak dilden yapılır. Doğrulama kodunuz istenir ve işlem denetim kaydına yazılır.",
    orderText:
      "Dil seçici ve admin listeleri bu sırayı izler. Doğrulama kodunuz istenir ve işlem denetim kaydına yazılır.",
    confirmEnable: "Düzenlemeye aç",
    confirmDisable: "Kapat",
    confirmDefault: "Ziyaretçi varsayılanı yap",
    confirmOrder: "Sırayı kaydet",
    cancel: "Vazgeç",
    doneEnable: "{locale} artık {site} sitesinde düzenlemeye açık.",
    doneDisable: "{locale} artık {site} sitesinde kapalı.",
    doneDefault: "{locale} artık {site} sitesinin ziyaretçi varsayılanı.",
    doneOrder: "{site} sitesinde dillerin sırası kaydedildi.",
    unchanged: "Değişiklik yok.",
    failed: "Dil değiştirilemedi.",
  },
  add: {
    title: "Dil ekle",
    field: "Dil etiketi",
    hint: "de, fr veya pt-BR gibi bir BCP 47 etiketi. Yeni dil düzenlemeye açık ve ziyaretçilerden gizli başlar.",
    submit: "Dil ekle",
    confirmTitle: "{site} sitesine {locale} eklensin mi?",
    confirmText:
      "{name}, {site} sitesine dil olarak eklenir: düzenlemeye açık, ziyaretçilerden gizli, hiçbir zaman ziyaretçi varsayılanı değil. Doğrulama kodunuz istenir ve işlem denetim kaydına yazılır.",
    confirm: "Dil ekle",
    cancel: "Vazgeç",
    invalid: "de veya pt-BR gibi bir dil etiketi girin.",
    done: "{locale}, {site} sitesine eklendi. Ziyaretçilerden gizli.",
  },
  completeness: {
    show: "Çeviri durumu",
    showLabel: "{site} sitesinde {locale} dilinin çeviri durumunu göster",
    hide: "Durumu gizle",
    loading: "İçerik sayılıyor…",
    failed: "Çeviri durumu yüklenemedi.",
    summary: "%{percent} güncel: {total} metnin {current} tanesi",
    table: "{site} sitesinde {locale} çeviri durumu",
    kind: "İçerik",
    total: "Metin",
    current: "Güncel",
    outdated: "Kaynak değişti",
    missing: "Eksik",
    reviewPending: "AI taslağı, inceleme bekliyor",
    reviewed: "İncelendi",
    kinds: {
      cms: "Sayfalar, menüler ve alt bilgiler",
      listing: "Ürün metinleri",
      category: "Kategoriler",
      spec: "Özellik adları",
      image: "Görsel metinleri",
      ui: "Arayüz metinleri",
      legal: "Formların hukuki metinleri",
    },
    notCovered: "Burada sayılmayanlar: {kinds}.",
  },
  uiTexts: {
    link: "Arayüz metinleri",
    linkLabel: "{site} sitesinin {locale} arayüz metinleri",
    missing: "{count} eksik",
    complete: "Tamam",
    formsClosed:
      "Bu dilde formlar kapalı: bu site için dilin hukuki metinleri (gizlilik politikası ve form bildirimleri) yayımlanmamış.",
  },
  rules: {
    exists: "Bu dil zaten sitenin dilleri arasında.",
    invalid_tag:
      "Bu, sitenin kullanabileceği bir dil etiketi değil. de veya pt-BR gibi bir BCP 47 etiketi kullanın.",
    too_many: "Site en fazla dil sayısına ulaştı.",
    is_source: "Kaynak dil her zaman açık ve public kalır.",
    is_default:
      "Ziyaretçi varsayılanı her zaman açık ve public kalır. Önce başka bir ziyaretçi varsayılanı seçin.",
    is_public: "Kapatmadan önce dili ziyaretçilerden gizleyin.",
    not_enabled: "Önce dili düzenlemeye açın.",
    not_public: "Önce dili public yapın.",
    ui_unavailable:
      "Bu dilde hâlâ eksik arayüz metinleri var. Önce Arayüz metinleri ekranında tamamlayın.",
    order: "Sıra, sitenin her dilini bir kez içermeli. Sayfayı yenileyip tekrar deneyin.",
    changed:
      "Bu dil bu arada başka biri tarafından değiştirildi. Sayfayı yenileyip tekrar deneyin.",
  },
};

/** ML-ADMIN-B (DP-437): bir sitenin tek dildeki arayüz metinleri (Siteler > Arayüz metinleri). */
export const uiTextsPage = {
  page: {
    title: "Arayüz metinleri — {site} {locale}",
    description:
      "Public sitenin bu dildeki arayüz sözcükleri: menüler, düğmeler, form etiketleri, hata mesajları ve ekran okuyucu metinleri. Kaydedilen metin yaklaşık bir dakika içinde sitede görünür.",
    back: "Sitelere dön",
    forbiddenTitle: "Arayüz metinlerine erişim yok",
    forbiddenBody: "Rolleriniz bu sitenin metinlerini okumayı içermiyor.",
    errorTitle: "Arayüz metinleri yüklenemedi",
    errorBody: "Biraz sonra yeniden deneyin.",
  },
  summary: {
    source:
      "Kaynak dil: tüm çevirilerin yapıldığı metinler. Bir değişiklik çevirileri güncel değil olarak işaretler.",
    total: "{count} anahtar",
    missing: "{count} eksik",
    outdated: "{count} güncel değil",
    current: "{count} güncel",
    percent: "%{percent} çevrildi",
    formMissing: "{count} form metni eksik: tamamlanana kadar bu dilde formlar kapalı kalır.",
    gateClosed: "Eksik metin varken bu dil public yapılamaz.",
    gateOpen: "Tamam: dil Siteler ekranında public yapılabilir.",
    legalOpen: "Formların hukuki metinleri bu site için yayımlanmış.",
    legalClosed:
      "Formların hukuki metinleri bu dilde bu site için yayımlanmamış: formlar kapalı kalır.",
    packages: "Tüm metinleri çeviri paketi olarak dışa veya içe aktar",
  },
  filters: {
    label: "Göster",
    all: "Tümü",
    missing: "Eksik",
    outdated: "Güncel değil",
    current: "Güncel",
    search: "Anahtar veya metin ara",
    formsOnly: "Yalnızca form metinleri",
    count: "{total} metinden {shown}",
    none: "Bu filtrelere uyan metin yok.",
  },
  row: {
    source: "Kaynak",
    form: "Form",
    aiDraft: "AI taslağı — inceleme gerekli",
    edit: "Düzenle",
    editLabel: "{key} metnini düzenle",
    save: "Kaydet",
    cancel: "Vazgeç",
    saved: "Kaydedildi",
    readOnly: "Bu metinleri okuyabilirsiniz; değiştirmek için site yönetimi yetkisi gerekir.",
    placeholders: "Yer tutucuları kaynaktaki gibi aynen koruyun: {list}",
    sourceWas: "Çevrildiği metin: {text}",
    states: { missing: "Eksik", outdated: "Güncel değil", current: "Güncel" },
  },
  rules: {
    placeholders: "Metin, kaynak metindeki yer tutucuların tamamını aynen içermelidir.",
    changed: "Bu metni bu arada başka biri değiştirdi. Sayfayı yenileyip yeniden deneyin.",
    blank: "Bir metin girin.",
  },
} as const;
