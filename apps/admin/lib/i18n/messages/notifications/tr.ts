/**
 * DP-404 (ADR-034): Turkish messages of the notification center (same keys as ./en.ts).
 */
import type { Messages } from "../../types";

export const notifications: Messages["notifications"] = {
  nav: "Bildirimler",
  bell: {
    open: "Bildirimler",
    openUnread: {
      one: "Bildirimler, {count} okunmamış",
      other: "Bildirimler, {count} okunmamış",
    },
    title: "Bildirimler",
    empty: "Henüz bildirim yok.",
    emptyText:
      "Yeni e-postalar, lead'ler, görevler, toplantılar ve bağlantı sorunları burada görünür.",
    viewAll: "Tümünü gör",
    settings: "Ayarlar",
    failed: "Bildirimler yüklenemedi. Kısa süre içinde yeniden denenecek.",
  },
  page: {
    title: "Bildirimler",
    description:
      "Konsolun size bildirdiği her şey: posta kutularınıza gelen yeni e-postalar, yeni ve size atanan lead'ler, görevler, toplantılar ve bağlantı sorunları. Yalnızca yönetim konsolunda gösterilir; e-posta, SMS veya tarayıcı bildirimi gönderilmez.",
    loadError: "Bildirimler yüklenemedi",
    empty: "Burada bildirim yok.",
    emptyText: "Başka bir filtre deneyin ya da yeni bir gelişme olduğunda tekrar bakın.",
    older: "Daha eski bildirimler",
    newest: "En yenilere dön",
    settings: "Bildirim ayarları",
  },
  filters: {
    state: "Göster",
    category: "Kategori",
    allCategories: "Tüm kategoriler",
    states: {
      all: "Tümü",
      unread: "Okunmamış",
      read: "Okunmuş",
    },
  },
  categories: {
    EMAIL: "E-posta",
    TASKS: "Görevler",
    MEETINGS: "Toplantılar",
    CRM: "CRM ve lead'ler",
    SYSTEM: "Sistem",
  },
  types: {
    EMAIL_RECEIVED: "Yeni e-posta",
    LEAD_CREATED: "Yeni lead",
    LEAD_ASSIGNED: "Size lead atandı",
    TASK_ASSIGNED: "Size görev atandı",
    TASK_REMINDER: "Görev hatırlatması",
    TASK_OVERDUE: "Görev gecikti",
    MEETING_ASSIGNED: "Size toplantı atandı",
    MEETING_REMINDER: "Yaklaşan toplantı",
    COMPANY_OWNER_ASSIGNED: "Size firma atandı",
    PERSON_OWNER_ASSIGNED: "Size kişi atandı",
    MAILBOX_PROBLEM: "Posta kutusu ilgi bekliyor",
    CALENDAR_PROBLEM: "Takvim ilgi bekliyor",
  },
  detail: {
    from: "Gönderen: {from}",
    leadSources: {
      CONTACT_FORM: "İletişim formu",
      DOCUMENT_REQUEST: "Belge talebi",
    },
    lead: "{source} · {site}",
    person: "Bir ilgili kişi · {site}",
    gone: "Artık erişiminizde değil.",
    at: {
      TASK_REMINDER: "Hatırlatma: {date}",
      TASK_OVERDUE: "Son tarih: {date}",
      MEETING_REMINDER: "Hatırlatma: {date}",
    },
    status: {
      ERROR: "Eşitleme başarısız oldu; otomatik olarak yeniden denenecek.",
      REAUTH_REQUIRED: "Erişim geri alındı: hesabı yeniden bağlayın.",
    },
  },
  state: {
    unread: "Okunmamış",
    read: "Okunmuş",
  },
  unreadCount: { one: "{count} okunmamış", other: "{count} okunmamış" },
  actions: {
    markRead: "Okundu olarak işaretle",
    markUnread: "Okunmadı olarak işaretle",
    markAll: "Tümünü okundu işaretle",
    busy: "Kaydediliyor…",
    failed: "Bildirimler değiştirilemedi. Lütfen tekrar deneyin.",
  },
  settings: {
    title: "Bildirim ayarları",
    description:
      "Hangi bildirimleri alacağınızı seçin. Bildirimler yalnızca yönetim konsolunda gösterilir: e-posta, SMS veya tarayıcı bildirimi gönderilmez.",
    loadError: "Bildirim ayarlarınız yüklenemedi",
    legend: "Şunlar için bildir",
    on: "Açık",
    off: "Kapalı",
    offNote:
      "Bir kategori kapalıyken olayları bildirim oluşturmaz; yeniden açtığınızda da geriye dönük gösterilmez.",
    save: "Ayarları kaydet",
    saving: "Kaydediliyor…",
    saved: "Bildirim ayarlarınız kaydedildi.",
    failed: "Bildirim ayarlarınız kaydedilemedi. Lütfen tekrar deneyin.",
    hints: {
      EMAIL:
        "Bağladığınız posta kutularına gelen yeni e-postalar (yalnız yeni posta; geçmiş tarama asla).",
      TASKS: "Size atanan görevler, görev hatırlatmaları ve geciken görevler.",
      MEETINGS: "Size atanan toplantılar ve toplantı hatırlatmaları.",
      CRM: "Sitelerinizdeki yeni lead'ler; size atanan lead'ler, firmalar ve ilgili kişiler.",
      SYSTEM: "Bağladığınız posta kutuları ve takvimlerle ilgili sorunlar.",
    },
  },
};
