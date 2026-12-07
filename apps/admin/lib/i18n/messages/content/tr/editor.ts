import type { Messages } from "../../../types";

export const editor: Messages["content"]["editor"] = {
  /** components/cms/page-editor.tsx PageEditor: sayfa bilgileri, bölümler, taslak paneli. */
  page: {
    saved: "Taslak kaydedildi.",
    title: "Sayfa",
    description: "{site} üzerinde, içerik dili: {locale}.",
    articleTitle: "Makale başlığı",
    pageTitle: "Sayfa başlığı",
    address: "Adres",
    addressFixedHint: "Sabit: sayfa, sitenin tasarımının bir parçasıdır.",
    addressSiteWide: "Her sayfada gösterilir (site geneli bölüm)",
    addressSlugHint: "Değiştirilirse sayfanın URL'si değişir.",
    articleFields: {
      title: "Özet ve kapak",
      description: "Haber listesinde ve makalenin en üstünde gösterilir.",
    },
    cookies: {
      noPreview:
        "Önizleme yok: siteler yalnızca yayımlanmış çerez ayarlarını okur. Metinleri burada kontrol edip yayımlayın; site bir dakika içinde gösterir.",
      category: {
        necessary: "Zorunlu",
        preferences: "Tercihler",
        analytics: "Analitik",
        marketing: "Pazarlama",
      },
      consent: {
        title: "Onay",
        description:
          "Ziyaretçiye tercihi bir kez sorulur; aşağıdaki sürüm ya da kullanılan isteğe bağlı kategoriler değişince yeniden sorulur.",
        revision: "Onay sürümü",
        revisionHint:
          "Çerez politikasının kapsamı önemli ölçüde değiştiğinde artırın: yayımlanınca her ziyaretçiye yeniden sorulur.",
        inUse: "Kullanılan kategoriler (envanterden)",
        bannerShown:
          "Site ilk ziyarette çerez çubuğunu gösterir: sorulacak isteğe bağlı bir şey var.",
        bannerHidden:
          "Yalnızca zorunlu çerezler: site çerez çubuğu göstermez. Alt bilgideki “Çerez ayarları” yine de listeler.",
        stored: "Her tercihle birlikte {revision} sürümü olarak saklanır.",
      },
      banner: {
        title: "Çerez çubuğu",
        description:
          "İlk ziyarette ekranın altında, eşit üç seçenekle gösterilir: tümünü kabul et, isteğe bağlıları reddet, özelleştir.",
        heading: "Başlık",
        text: "Metin",
      },
      labels: {
        title: "Düğmeler ve etiketler",
        description: "Çubuğun, ayarlar panelinin ve çerez tablosunun bu dildeki sözcükleri.",
        acceptAll: "Tümünü kabul et",
        rejectOptional: "İsteğe bağlıları reddet",
        customize: "Özelleştir",
        save: "Tercihleri kaydet",
        alwaysOn: "Her zaman açık (zorunlu)",
        settings: "Çerez ayarları (panel başlığı ve alt bilgi bağlantısı)",
        policyLink: "Çerez politikası (bağlantı ve sayfa başlığı)",
        saved: "Kaydettikten sonraki onay (ekran okuyucular okur)",
        inventoryTitle: "Çerez tablosunun başlığı",
        cookieName: "Sütun: çerez",
        provider: "Sütun: sağlayıcı",
        duration: "Sütun: süre",
        purpose: "Sütun: amaç",
        noOptional: "Yalnızca zorunlu çerez kullanıldığında gösterilen not",
      },
      categories: {
        title: "Kategoriler",
        description:
          "İsteğe bağlı kategoriler ziyaretçi açana kadar kapalıdır. Bir kategori yalnızca envanterde çerezi olduğu sürece sunulur.",
        alwaysOn: "Her zaman açık",
        offered: "Sunuluyor",
        notOffered: "Sunulmuyor (çerez yok)",
        name: "Ad",
        text: "Açıklama",
        add: "Kategori ekle: {category}",
        remove: "{category} kategorisini kaldır (yalnızca hiçbir çerez kullanmıyorsa)",
      },
      inventory: {
        title: "Çerez envanteri",
        description:
          "{count} kayıt. Sitenin yerleştirdiği her çerez kendi kategorisiyle burada yer alır; ziyaretçi bir kategoriyi reddedince site o kategorinin birinci taraf çerezlerini siler.",
        empty: "Henüz çerez eklenmedi.",
        add: "Çerez ekle",
        up: "Yukarı taşı",
        down: "Aşağı taşı",
        remove: "Çerezi kaldır",
        name: "Ad",
        nameHint:
          "Yalnızca harf, rakam ve _ . - kullanılabilir. “Şununla başlar” seçiliyse bir ailenin ortak başlangıcı (_ga_).",
        match: "Eşleşme",
        exact: "Tam ad",
        prefix: "Şununla başlar",
        category: "Kategori",
        provider: "Sağlayıcı",
        party: "Yerleştiren",
        first: "Bu site (birinci taraf)",
        third: "Başka bir alan adı (üçüncü taraf)",
        duration: "Süre",
        purpose: "Amaç",
      },
    },
    menu: {
      title: "Menü",
      invalid:
        "Bu menünün taslağı menü alanlarıyla uyuşmuyor. Düzenlemek için geçmişten bir revizyonu geri yükleyin.",
    },
    sections: {
      title: "Bölümler",
      articleTitle: "Makale gövdesi",
      descriptionPage: "{count} bölüm (en fazla {max}). Sayfada bu sırayla gösterilir.",
      descriptionArticle: "{count} bölüm (en fazla {max}). Makalede bu sırayla gösterilir.",
      emptyPage:
        "Henüz bölüm yok. İlk bölümü aşağıdan ekleyin; bir sayfa genellikle bir açılış bölümüyle başlar.",
      emptyArticle:
        "Henüz gövde yok. Aşağıdan bir Metin bölümü ekleyin; bir makalenin yayınlanabilmesi için en az bir bölüm gerekir.",
    },
    draft: {
      title: "Taslak",
      version: "Sürüm {version}",
      unsaved: "· kaydedilmemiş değişiklikler",
      note: "Kaydetmek taslağı CMS'te saklar; site yalnızca yayınlananı gösterir.",
      save: "Taslağı kaydet",
      readOnly: "Bu sitede sizin için salt okunur.",
    },
  },
  /** components/cms/page-editor.tsx SectionCard ve AddSection. */
  section: {
    moveUp: "{n}. bölümü yukarı taşı",
    moveDown: "{n}. bölümü aşağı taşı",
    remove: "{n}. bölümü kaldır",
    unknown: "Bilinmeyen bölüm tipi. Sayfayı kaydetmek için bu bölümü kaldırın.",
    add: "Bölüm ekle",
  },
  /** components/cms/page-editor.tsx DesignFields: tasarım sayfasının üst düzey alanları. */
  designContent: "İçerik",
  /** components/cms/page-editor.tsx PageSeoPanel (sayfa editörünün SEO paneli). */
  seo: {
    title: "SEO",
    description:
      "Arama sonuçları ve bağlantı önizlemeleri. Taslakla birlikte kaydedilir; site bunları yayından sonra gösterir.",
    titleFallback: "“{title}”",
    fallbackSummary: "sayfanın özeti",
    fallbackSiteDescription: "sitenin varsayılan açıklaması",
    ogImageLabel: "Open Graph görseli",
    ogImageHint: "Boşsa: önce sayfanın kendi görseli, sonra sitenin varsayılan görseli.",
  },
  /** components/cms/page-editor.tsx SiteSeoPreview (bv.site-seo bölümü). */
  siteSeoPreview: {
    title: "Önizleme",
    description:
      "Kendi SEO değerleri olmayan bir sayfa, bu varsayılanlarla (ana sayfanın göstereceği gibi).",
    siteName: "Site adı",
    defaultTitle: "Varsayılan başlık",
  },
  /** components/cms/field-form.tsx Fields: kontrat alanlarından üretilen form. */
  fields: {
    optional: "{label} (isteğe bağlı)",
    hrefHint: "İsteğe bağlı. /page, #section, https://…, mailto: veya tel:",
    assetChosen: "{width} × {height} px · kayıtlı site dosyası",
    assetChosenLibrary: "{width} × {height} px · medya kütüphanesi",
    newerVersion: "Bu dosyanın daha yeni bir sürümü kütüphanede (sürüm {version}).",
    useNewerVersion: "Sürüm {version}'i kullan",
    assetChoose: "Kayıtlı bir site dosyası veya sitenin medya kütüphanesinden bir dosya seçin.",
    noImage: "Görsel yok",
    choose: "Seçin…",
    linkLabel: "Etiket",
    link: "Bağlantı",
    linkHint: "/page, #section, https://…, mailto: veya tel:",
    listCountExact: "({n}, tam olarak {min})",
    listCountRange: "({n}, {min}–{max})",
    item: "{item} {n}",
    moveUp: "{item} {n} öğesini yukarı taşı",
    moveDown: "{item} {n} öğesini aşağı taşı",
    remove: "{item} {n} öğesini kaldır",
    add: "{item} ekle",
  },
  /** components/cms/publication-panel.tsx PublicationPanel ve ConfirmBox. */
  publication: {
    title: "Yayın",
    revision: "revizyon {n}",
    published: "{date} tarihinde {name} tarafından, taslak sürüm {version} üzerinden yayınlandı.",
    unpublished:
      "{date} tarihinde {name} tarafından yayından kaldırıldı. Mevcut taslağı göstermek için yeniden yayınlayın.",
    unpublishedByFallback: "personel",
    systemPublisher:
      "“System”, sistem sahibi hesabıdır. Kartta yayımlayanın adının görünmesi için kendi personel hesabınızla yayımlayın.",
    notOnSite: "Henüz sitede değil. Site bu sayfa için hiçbir şey göstermiyor.",
    saveFirst: "Önce taslağı kaydedin: önizleme ve yayın kaydedilmiş sürümü kullanır.",
    preview: "Taslağı önizle",
    previewUnavailable: "Önizleme BV sitesinin sayfalarını gösterir; bu sitenin henüz sayfası yok.",
    previewOpened: {
      before: "Yeni sekmede açıldı. ",
      link: "Önizlemeyi yeniden açın",
      after: " (15 dakika geçerlidir).",
    },
    confirmPublish: "Taslak sürüm {version} yayındaki sitede yayınlansın mı?",
    publishNow: "Şimdi yayınla",
    publishChanges: "Değişiklikleri yayınla",
    publish: "Yayınla",
    needsPublisher: "Yayın için bu sitenin yayıncısı olmanız gerekir (content:publish).",
    confirmUnpublish:
      "Bu sayfa siteden kaldırılsın mı? Yeniden yayınlanana kadar ziyaretçiler sayfayı kullanılamaz olarak görür.",
    unpublish: "Yayından kaldır",
    notice: {
      published: "Revizyon {n} olarak yayınlandı.",
      unpublished: "Yayından kaldırıldı. Sayfa artık sitede gösterilmiyor.",
    },
    cancel: "İptal",
  },
  /** components/cms/history-panel.tsx HistoryPanel. */
  history: {
    title: "Yayın geçmişi",
    description: "Her yayın bir revizyon olarak saklanır.",
    loadFailed: "Geçmiş yüklenemedi. Biraz sonra tekrar deneyin.",
    empty: "Henüz yayınlanmadı. Her yayın buraya bir revizyon ekler.",
    list: "Revizyonlar, en yenisi önce",
    revision: "Revizyon {n}",
    live: "Yayında",
    meta: "{date}, {name} · taslak sürüm {version}",
    confirm:
      "Mevcut taslak revizyon {n} ile değiştirilsin mi? Siz yayınlayana kadar site değişmez.",
    restore: "Taslağa geri yükle",
    saveFirst: "Bir revizyonu geri yüklemeden önce taslağı kaydedin.",
    restored: "Revizyon {n} taslağa geri yüklendi. Göstermek için yayınlayın.",
    unpublished: "Siteden kaldırıldı",
    unpublishedMeta: "{date}, {name}",
    unpublishedRevision: "O zamana kadar {n}. revizyon yayındaydı.",
  },
  /** components/cms/translation-tabs.tsx TranslationTabs, TranslationSummary, MenuLinkWarnings. */
  translationTabs: {
    label: "Bu sayfanın dilleri",
    nav: "Sayfa dili",
    source: "Kaynak",
    structure:
      "Yapı kaynak sayfadan farklı ({list}). Buna izin verilir; yayınlamadan önce önizlemeyi kontrol edin.",
    /** API'nin yapı uyarısı kodları (CMS_STRUCTURE_WARNINGS). */
    structureWarning: {
      sections: "bölümler",
      lists: "listeler",
      images: "görseller",
      links: "bağlantılar",
    },
    notPublic:
      "Henüz sitede herkese açık değil: {languages}. Bu dillerde yayınlanan içerik yalnızca personele (önizleme) görünür, ziyaretçilere asla görünmez.",
    summary: {
      sourceFallback: "kaynak dildeki",
      notPublished: "{source} sayfa henüz yayınlanmadı.",
      notPublishedNoSource: "Kaynak dildeki sayfa henüz yayınlanmadı.",
      outdated:
        "{source} sayfa revizyon {latest} durumunda; bu çeviri {from} temel alınarak yapıldı. Metinleri güncelleyin, ardından çeviriyi güncel olarak işaretleyin.",
      fromEarlierDraft: "daha önceki bir taslak",
      fromRevision: "revizyon {n}",
      upToDate: "Güncel: {source} sayfa, revizyon {latest}.",
    },
    menuWarnings: {
      label: "Yayınlamadan önce kontrol edilecek bağlantılar",
      heading: {
        one: "1 bağlantı {language} dilinde bağlantı olarak gösterilmeyecek",
        other: "{count} bağlantı {language} dilinde bağlantı olarak gösterilmeyecek",
      },
      item: " — {text}",
      /** CMS_MENU_LINK_WARNINGS kuralları. */
      rule: {
        not_live: "içeriği yayında değil: “henüz hazır değil” notuyla metin olarak gösterilir",
        no_translation: "sayfanın bu dilde yayınlanmış sürümü yok: menüye alınmaz",
        not_in_language: "bu adres veya katalog öğesi bu dilde henüz yok: dışarıda bırakılır",
        unknown_target: "bağlantı verilen sayfa, ürün veya kategori artık yok",
      },
      footer:
        "Yayınlamak yine de mümkün. Önizlemeyi kontrol edin; bağlantının gerektiği yerlerde eksik sayfaları önce çevirin veya yayınlayın.",
    },
  },
  /** components/cms/translation-actions.tsx TranslationActions. */
  translationActions: {
    markUpToDate: "Revizyon {n} ile güncel olarak işaretle",
    create: "{language} çeviri oluştur",
    copyNote:
      "Yeni sayfa, bu sayfanın bölümlerini, görsellerini ve bağlantılarını boş metinlerle kopyalar. Taslak olarak oluşturulur; hiçbir şey yayınlanmaz.",
    proposal:
      "Metinleri hazırlanmış çeviri önerisiyle doldurun (elle yazılmıştır, makine çevirisi değildir; önerisi olmayan metinler boş kalır). Taslağın yayınlanmadan önce yine de dil incelemesinden geçmesi gerekir. Şirket adı, adres, telefon ve e-posta olduğu gibi kalır.",
    title: "Çevrilmiş başlık",
    slug: "Bu dildeki adres",
    slugHint: "Küçük harf ve kısa çizgi. Kaynakla aynı adrese izin verilir.",
    submit: "Taslak çeviri oluştur",
    cancel: "İptal",
  },
};
