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
    noUi: "Bu dilde henüz site arayüz metni yok: metinler eklendiğinde public yapılabilir.",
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
    },
    notCovered: "Burada henüz sayılmayanlar: sitenin arayüz metinleri ve hukuki metinler.",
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
    ui_unavailable: "Sitenin bu dilde henüz arayüz metni yok.",
    order: "Sıra, sitenin her dilini bir kez içermeli. Sayfayı yenileyip tekrar deneyin.",
    changed:
      "Bu dil bu arada başka biri tarafından değiştirildi. Sayfayı yenileyip tekrar deneyin.",
  },
};
