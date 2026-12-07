/**
 * ML-12e (DP-243): Dashboard alanının Türkçe metinleri. Anahtarlar İngilizce sözlükle birebir aynıdır
 * (eksik/fazla anahtar derleme hatası). Terimler docs/i18n/admin-glossary.md.
 */
import type { Messages } from "../../types";

export const dashboard: Messages["dashboard"] = {
  /** Genel bakış sayfası. */
  overview: {
    title: "Genel bakış",
    greeting: "{greeting}, {name}",
    intro: "Rollerinizin okuyabildiği Dream Petroleum sitelerinin güncel rakamları.",
    writePage: "Sayfa yaz",
    summary: "Bugün",
    chips: {
      newLeads: { one: "{count} yeni talep", other: "{count} yeni talep" },
      overdueTasks: { one: "{count} gecikmiş görev", other: "{count} gecikmiş görev" },
      review: { one: "{count} inceleme bekliyor", other: "{count} inceleme bekliyor" },
    },
  },
  /** Rakam şeridi (ADM-1 / DP-083): okuyabildiğiniz sitelerin canlı sayıları. */
  kpi: {
    title: "Bir bakışta",
    description: "Okuyabildiğiniz sitelerin güncel rakamları",
    noAccess: "Erişim yok",
    bySite: "{site} {count}",
    shareLabel: "Site başına: {parts}",
    leads: { label: "Açık talepler", hint: "{count} yeni" },
    customers: { label: "Müşteriler", hint: "CRM'deki firmalar" },
    tasks: { label: "Açık görevler", hint: "{overdue} gecikmiş · {mine} sizde" },
    products: { label: "Yayındaki ürünler", hint: "{listed} listelenmiş" },
    content: { label: "Yayındaki sayfalar", hint: "{pages} sayfa · {news} haber yayında" },
    loading: "Rakamlar yükleniyor",
    errorTitle: "Rakamlar yüklenemedi",
    errorText: "Biraz sonra tekrar deneyin.",
    emptyTitle: "Rolleriniz için rakam yok",
    emptyText:
      "Rolleriniz henüz hiçbir sitenin talep, müşteri, görev, ürün veya sayfalarını okumuyor.",
  },
  /** Son etkinlikler: okuyabildiğiniz denetim kaydının en yeni girişleri (olay kodları olduğu gibi). */
  activity: {
    title: "Son etkinlikler",
    description: "Okuyabildiğiniz denetim kaydının son girişleri",
    open: "Denetim kaydını aç",
    system: "Sistem",
    unknownActor: "Eski personel",
    emptyTitle: "Henüz etkinlik yok",
    emptyText: "Yayınlar, düzenlemeler ve erişim değişiklikleri gerçekleştikçe burada görünür.",
    forbiddenTitle: "Denetim kaydına erişiminiz yok",
    forbiddenText: "Rolleriniz denetim kaydını okuma yetkisi içermiyor.",
    errorTitle: "Son etkinlikler yüklenemedi",
    errorText: "Biraz sonra tekrar deneyin.",
    loading: "Son etkinlikler yükleniyor",
  },
  /** Hızlı işlemler. */
  quickActions: {
    title: "Hızlı işlemler",
    content: { label: "Sayfa yaz", detail: "Her iki site için taslak" },
    products: { label: "Ürün ekle", detail: "Yeni ürün ana kaydı" },
    leads: {
      label: "Talepleri yanıtla",
      detail: "Açık talepler",
      detailCount: "{count} yeni bekliyor",
    },
    meeting: { label: "Toplantı planla", detail: "CRM takvimi" },
  },
  /** İnceleme kuyruğu paneli (ML-12a/b terimleri). */
  review: {
    title: "İnceleme bekleyenler",
    description: "Ürün ana kayıtları, en eskisi önce",
    descriptionTotal: "Ürün ana kayıtları, en eskisi önce · İncelemede: {total}",
    open: "Kuyruğu aç",
    forbiddenTitle: "Ürün kataloğuna erişiminiz yok",
    forbiddenText:
      "Rolleriniz ürünleri okuma yetkisi içermiyor, bu nedenle sizin için inceleme kuyruğu yok.",
    errorTitle: "İnceleme kuyruğu yüklenemedi",
    errorText: "Biraz sonra tekrar deneyin.",
    emptyTitle: "İnceleme bekleyen kayıt yok",
    emptyText: "Bir ürün ana kaydı gönderildiğinde onay için burada görünür.",
    loading: "İnceleme kuyruğu yükleniyor",
  },
  /** Oturum kartı. */
  session: {
    title: "Oturumunuz",
    secondFactor: "İkinci faktör",
    authenticator: "Doğrulayıcı",
    recoveryCode: "Kurtarma kodu",
    idle: "Hareketsizlikte oturum kapanır",
    endsAt: "Oturumun bitişi",
    sensitive: "Hassas işlemler",
    confirmedUntil: "{time} saatine kadar doğrulandı",
    askForCode: "Kod istenir",
    recoveryNote:
      "Bir kurtarma koduyla oturum açtınız. Doğrulayıcınıza yeniden eriştiğinizde yeni kurtarma kodları oluşturun.",
  },
  /** Siteler paneli: her sitenin kendi rakamları. */
  sites: {
    title: "Siteler",
    description: "Her site ayrı",
    pages: "Sayfalar",
    pagesValue: "{total} sayfadan {published} yayında",
    news: "Haberler",
    newsValue: "{total} haberden {published} yayında",
    products: "Ürünler",
    productsValue: "{listed} listelenmişten {published} yayında",
    leads: "Talepler",
    leadsValue: "{open} açık · {new} yeni",
    customers: "Müşteriler",
    tasks: "Görevler",
    tasksValue: "{open} açık · {overdue} gecikmiş",
    loading: "Siteler yükleniyor",
  },
};
