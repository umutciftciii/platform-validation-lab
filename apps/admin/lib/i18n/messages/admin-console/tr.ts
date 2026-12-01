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
      "Public siteler, alan adları ve dilleri. Salt okunur: diller İçerik bölümünde, modüller Sistem yönetiminde yönetilir.",
    forbiddenTitle: "Sitelere erişiminiz yok",
    forbiddenBody: "Siteleri okumak için platform yöneticisi rolü gerekir.",
    errorTitle: "Siteler yüklenemedi",
    errorBody: "Biraz sonra tekrar deneyin.",
    emptyTitle: "Site yok",
  },
  site: {
    key: "Site anahtarı",
    domain: "Alan adı",
    defaultLanguage: "Varsayılan dil",
    languages: "Diller",
    noLanguages: "Henüz dil yok",
    open: "{domain} adresini aç",
  },
  locale: {
    default: "varsayılan",
    public: "public",
    notPublic: "public değil",
    disabled: "kapalı",
  },
};
