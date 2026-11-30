/**
 * ML-12e (DP-243): Owner alanının Türkçe metinleri. Anahtarlar İngilizce sözlükle birebir aynıdır
 * (eksik/fazla anahtar derleme hatası). Terimler docs/i18n/admin-glossary.md.
 */
import type { Messages } from "../../types";

export const owner: Messages["owner"] = {
  // Sistem sahibi konsolu.
  console: {
    title: "Sistem sahibi konsolu",
    description:
      "Sistem sahibinin Sistem Yönetimi alanı. İsteğe bağlı modülleri site başına açıp kapatın ve korumalı denetim kaydını inceleyin. Bu sayfayı yalnız siz görürsünüz; başkasına devredilemez.",
    auditLink: "Korumalı denetim kaydı",
    loadError: "Sistem sahibi konsolu yüklenemedi",
    loadErrorText: "Biraz sonra tekrar deneyin.",
    ownerPanel: "Sistem sahibi",
    account: "Hesap",
    designated: "Atanma tarihi",
    transfer: "Devir",
    notTransferable: "Devredilemez",
    modulesPanel: "İsteğe bağlı modüller",
    modulesDescription:
      "Kapalı bir modülün verileri korunur; işlevleri, siz dahil herkes için yeniden açılana kadar kapalı kalır. Her değişiklik için gerekçe gerekir.",
    moduleColumn: "Modül",
    lastReason: "Son gerekçe: {reason}",
    core: "Her zaman açık (çekirdek): {modules}.",
    platformPanel: "Platform modülleri",
    platformDescription:
      'Tüm platform için tek seferde ve yalnız sizin tarafınızdan açılıp kapatılır; başka kimse değiştiremez, bu yetki kimseye verilemez. Kapalı bir modül tüm menülerden gizlenir ve API\'si "bulunamadı" yanıtı verir; anahtarları, ayarları ve geçmişi korunur.',
    platformState: "Tüm platform",
    chainPanel: "Korumalı denetim zinciri",
    chainDescription:
      "Sizin işlemleriniz ve hesabınızı hedef alan her işlem SHA-256 ile zincirlenir ve personel ekranlarında hiçbir zaman gösterilmez.",
  },
  // Modül adları ve açıklamaları (modül anahtarına göre).
  modules: {
    rbac: {
      name: "Roller ve erişim",
      description: "RBAC, site kapsamı, kullanıcılar ve rol atamaları",
    },
    audit: { name: "Denetim kaydı", description: "Yalnız eklenebilen denetim olayları" },
    mfa: {
      name: "Çok faktörlü kimlik doğrulama",
      description: "MFA kaydı, ek doğrulama ve kurtarma",
    },
    platform: {
      name: "Platform yönetimi",
      description: "Siteler ve Sistem Yönetimi modül kataloğu",
    },
    cms: { name: "İçerik yönetimi", description: "Sayfalar, bölümler, medya ve yayınlama" },
    catalog: { name: "Ürün kataloğu", description: "Ürünler, teknik veriler ve belgeler" },
    leads: { name: "Talepler", description: "İletişim ve belge talebi kayıtları" },
    membership: {
      name: "Üyelik",
      description: "Üye hesapları ve yalnız üyelere açık teknik veriler",
    },
    crm: {
      name: "CRM 360°",
      description: "Firmalar, kişiler, müşteri sorumluları ve iletişim geçmişi",
    },
    automation: {
      name: "Otomasyon",
      description: "Kurala dayalı takipler ve bildirimler (isteğe bağlı)",
    },
    integrations: {
      name: "Entegrasyonlar",
      description: "Dışa giden entegrasyonlar ve webhook'lar (isteğe bağlı)",
    },
    customer_portal: {
      name: "Müşteri portalı",
      description: "Şirket düzeyinde belge ve talep geçmişi (isteğe bağlı)",
    },
    ai: {
      name: "Yapay Zekâ Merkezi",
      description:
        "Yapay zekâ sağlayıcıları, modeller, bütçeler ve kullanım (isteğe bağlı; sistem sahibi tarafından tüm platform için açılıp kapatılır)",
    },
    email_tracking: {
      name: "E-posta entegrasyonu",
      description:
        "CRM'e senkronize edilen Gmail ve Microsoft 365 posta kutuları (isteğe bağlı; sistem sahibi tarafından tüm platform için açılıp kapatılır)",
    },
    calendar_sync: {
      name: "Takvim entegrasyonu",
      description:
        "CRM toplantıları bağlı Google ve Microsoft Outlook takvimlerine yazılır (isteğe bağlı; sistem sahibi tarafından tüm platform için açılıp kapatılır)",
    },
  },
  // Ek doğrulama istemi.
  stepUp: {
    form: "Doğrulayıcınızla onaylayın",
    code: "Doğrulama kodu",
    hint: "Bu değişiklik, doğrulayıcı uygulamanızdan yeni bir onay gerektirir.",
    confirm: "Onayla",
    cancel: "İptal",
  },
  // Modül anahtarı.
  switch: {
    alwaysOn: "Her zaman açık",
    on: "Açık",
    off: "Kapalı",
    switchOn: "Aç",
    switchOff: "Kapat",
    switchOnLabel: "{module} modülünü {site} sitesinde aç",
    switchOffLabel: "{module} modülünü {site} sitesinde kapat",
    form: "{module} modülünü değiştir",
    reason: "Gerekçe",
    hintOff: "Kapatmak verileri silmez; modülün işlevleri herkes için durur.",
    hintOn: "Korumalı denetim kaydına yazılır.",
    platformOnLabel: "{module} modülünü tüm platformda aç",
    platformOffLabel: "{module} modülünü tüm platformda kapat",
    hintPlatformOff:
      "Modülü her yerde gizler ve yeni işleri hemen durdurur; hiçbir iş yeniden denenmez. Anahtarlar, ayarlar ve geçmiş korunur.",
    hintPlatformOn:
      "Modülü kullanma yetkisi olan personele görünür kılar. Korumalı denetim kaydına yazılır.",
    cancel: "İptal",
  },
  // Zincir doğrulama.
  chain: {
    state: "Durum",
    intact: "Sağlam",
    broken: "#{seq} numarada kırık",
    events: "Korumalı olaylar",
    checked: "Denetlendi",
    headHash: "Son hash (#{seq})",
    verify: "Şimdi doğrula",
  },
  // Korumalı denetim kaydı.
  audit: {
    title: "Korumalı denetim kaydı",
    description:
      "Personel ekranlarında hiçbir zaman gösterilmez ve silinmez. Her olay hash zincirindeki yerini taşır.",
    back: "Sistem sahibi konsolu",
    events: "Olaylar",
    empty: "Henüz korumalı olay yok.",
    load: "Korumalı olayları yükle",
    older: "Daha eski olaylar",
    outcome: { SUCCESS: "başarılı", DENIED: "reddedildi", FAILURE: "başarısız" },
    actor: { USER: "kullanıcı", SYSTEM: "sistem", BOOTSTRAP: "ilk kurulum" },
  },
  // Sistem sahibi atamasının onayı.
  confirm: {
    title: "Sistem sahibi atamasını onaylayın",
    description:
      "Sistem sahibi olarak belirlendiniz. Onaydan sonra hesabınız Sistem Yönetimi yetkisine sahip olur; bu yetki başka birine devredilemez.",
    panel: "Parolanız ve doğrulayıcınızla onaylayın",
    noLink:
      "Bu sayfa operatörden gelen onay bağlantısını gerektirir. Bağlantının tamamını yeniden açın.",
    success: "Artık sistem sahibisiniz. Sistem sahibi konsolu gezinme menüsündedir.",
    form: "Sistem sahibi atamasını onaylayın",
    password: "Mevcut parolanız",
    passwordHint: "Bu hesabın size ait olduğunu doğrular. Atama geri alınamaz ve devredilemez.",
    submit: "Atamayı onayla",
  },
  // Tarayıcı çağrıları.
  api: {
    unreachable: "Yönetim API'sine ulaşılamıyor.",
    failed: "İstek başarısız oldu. Biraz sonra tekrar deneyin.",
  },
  // DP-391 (ADR-032 D24): Sistem yönetimi → E-posta gönderimi (gönderim politikası).
  emailSending: {
    title: "E-posta gönderimi",
    description:
      "CRM e-postalarının kime gönderilebileceği. Test modu yalnız izinli alıcılara, gerçek gönderim modu geçerli her adrese gönderir. Kural Gmail, Microsoft 365 ve IMAP / SMTP hesaplarında aynıdır.",
    loadError: "Gönderim politikası yüklenemedi.",
    mode: "Gönderim modu",
    modes: {
      TEST: "Test modu",
      LIVE: "Gerçek gönderim",
    },
    modeText: {
      TEST: "Yalnız aşağıdaki izinli adres ve alan adları e-posta alır. Diğer her alıcı, hiçbir şey gönderilmeden reddedilir.",
      LIVE: "Personel kendi bağlı hesabından geçerli her adrese gönderir. Hesap yetkileri, sağlayıcı sınırları, gönderim geçmişi ve mükerrer gönderim koruması geçerliliğini korur.",
    },
    current: "Geçerli mod",
    neverChanged: "Hiç değiştirilmedi (varsayılan test modu).",
    lastChanged: "Son değişiklik {date} · {who}",
    switchTo: { TEST: "Test moduna geç", LIVE: "Gerçek gönderime geç" },
    confirmLive:
      "Gerçek gönderime geçilsin mi? Bundan sonra personel bağlı hesaplarından geçerli her adrese CRM e-postası gönderebilir.",
    confirmTest:
      "Test moduna geçilsin mi? Bundan sonra CRM e-postasını yalnız aşağıdaki izinli alıcılar alır.",
    reason: "Değişiklik gerekçesi",
    reasonHint: "Korumalı denetim kaydına yazılır (en az 3 karakter).",
    reasonRequired: "Bir gerekçe girin (en az 3 karakter).",
    modeSaved: "Kaydedildi. Yeni mod bir sonraki gönderimden itibaren geçerli.",
    allowList: "İzinli alıcılar (test modu)",
    allowListText:
      "Adresler (ad@ornek.com) veya alan adının tamamı (@ornek.com). Gerçek gönderim modunda bu liste uygulanmaz.",
    entry: "Adres veya @alanadı",
    entryPlaceholder: "ad@ornek.com veya @ornek.com",
    add: "Ekle",
    added: "Eklendi.",
    remove: "Kaldır",
    removed: "Kaldırıldı.",
    removeConfirm: "{entry} izinli alıcılardan kaldırılsın mı?",
    source: { database: "Burada kaydedildi", environment: "Ortam ayarı (.env)" },
    environmentNote:
      "Ortam ayarındaki (DP_EMAIL_SEND_ALLOWLIST) girdiler test modunda da geçerlidir ve yalnız orada değiştirilir.",
    emptyList: "Liste boş: test modunda hiçbir alıcıya e-posta gönderilmez.",
    invalidEntry: "Bir adres (ad@ornek.com) veya alan adı (@ornek.com) girin.",
    transport: "Senkronizasyon: {state}",
    rules: {
      stale_version: "Mod bu arada değiştirildi. Sayfayı yenileyip tekrar deneyin.",
      entry_exists: "Bu girdi listede zaten var.",
      list_full: "Liste dolu (500 girdi).",
      entry_not_saved: "Bu girdi burada kayıtlı değil.",
    },
    toIntegrations: "E-posta entegrasyonları",
  },
  // EMAIL-SETUP E1 (DP-368, ADR-032 D20): Sistem Yönetimi → E-posta Entegrasyonları.
  emailIntegrations: {
    title: "E-posta entegrasyonları",
    description:
      "Personelin kendi posta kutusunu bağlarken kullandığı platform düzeyindeki Google ve Microsoft OAuth uygulamaları. Personel bu ayarları hiçbir zaman görmez; yalnız “Gmail ile bağlan” veya “Microsoft 365 ile bağlan” düğmesine basar.",
    loadError: "E-posta entegrasyonları yüklenemedi.",
    deployment: "Bu kurulum",
    transport: "Senkronizasyon",
    transportState: {
      off: "Kurulmadı (kapalı)",
      fake: "Test modu (yerleşik test sağlayıcısı)",
      live: "Gerçek sağlayıcılar",
    },
    keyring: "Şifreleme anahtarı",
    keyringReady: "Hazır",
    keyringNotReady: "Eksik",
    module: "E-posta modülü",
    moduleOn: "Açık",
    moduleOff: "Kapalı",
    moduleLink: "Modül anahtarları",
    environmentNote:
      "Senkronizasyon, şifreleme anahtarı ve yönlendirme adresi kurulumun ortam ayarlarında kalır. Burada kaydedilen istemci ortam ayarındakinden önceliklidir; kaldırılırsa ortam ayarındaki kullanılır. E-postanın kime gönderilebileceği: E-posta gönderimi.",
    redirect: "Yönlendirme URI'si",
    redirectText:
      "Bu adresi iki OAuth uygulamasında da (Google Cloud Console ve Microsoft Entra) yetkili yönlendirme URI'si olarak kaydedin.",
    copy: "Kopyala",
    copied: "Kopyalandı.",
    copyFailed: "Kopyalanamadı; adresi seçip elle kopyalayın.",
    provider: {
      GMAIL: "Google (Gmail / Google Workspace)",
      MICROSOFT: "Microsoft (Microsoft 365 / Outlook)",
    },
    providerText: {
      GMAIL:
        "Google Cloud Console'da Gmail API'si etkin, “Web uygulaması” türünde bir OAuth istemcisi.",
      MICROSOFT:
        "Microsoft Entra'da gizli anahtarı ve Mail.Read ile Mail.Send temsilci izinleri olan bir uygulama kaydı (okundu eşitlemesini açan personel için Mail.ReadWrite da).",
    },
    source: {
      database: "Burada kaydedildi",
      environment: "Ortam ayarlarından",
      none: "Kurulmadı",
    },
    usable: "Bağlantıya hazır",
    notUsable: "Kullanılamıyor",
    /** DP-387: hangi istemcinin kullanıldığı (istemcilerin tanımlı olduğu yere göre). */
    sourceHint: {
      environment:
        "Ortam ayarlarındaki istemci kullanılıyor; burada kaydederseniz bu kayıt öncelikli olur.",
      both: "Burada kaydedilen kullanılıyor; kaldırılırsa ortam ayarlarındaki kullanılır.",
      database: "Burada kaydedilen istemci kullanılıyor.",
    },
    problem: {
      secret_unreadable:
        "Kayıtlı gizli anahtar mevcut şifreleme anahtarıyla çözülemiyor. Gizli anahtarı yeniden kaydedin.",
      keyring_missing:
        "Bir istemci kayıtlı, ancak bu kurulumda kullanılabilir şifreleme anahtarı olmadığından okunamıyor.",
      environment_invalid: "Bu sağlayıcı için ortam ayarlarındaki istemci eksik veya hatalı.",
    },
    secretStored: "Kayıtlı gizli anahtar",
    updated: "Son değişiklik",
    clientId: "İstemci kimliği (Client ID)",
    clientSecret: "Gizli anahtar (Client secret)",
    secretKeep:
      "Kayıtlı gizli anahtarı korumak için boş bırakın. Kaydedildikten sonra bir daha gösterilmez.",
    secretNew: "İlk kayıtta gereklidir. Kaydedildikten sonra bir daha gösterilmez.",
    tenant: "Kiracı (tenant)",
    tenantHint:
      "Kiracı kimliği veya alan adı; boş: “organizations” (herhangi bir kiracının iş ve okul hesapları).",
    reason: "Değişiklik nedeni",
    reasonHint: "Korumalı denetim kaydına yazılır (en az 3 karakter).",
    keyringMissing:
      "Gizli anahtar kaydedilemez: kurulumda kullanılabilir şifreleme anahtarı (DP_EMAIL_ENC_KEYS) yok.",
    required: "İstemci kimliğini, gizli anahtarı (ilk kayıt) ve bir nedeni girin.",
    reasonRequired: "Kaldırmadan önce bir neden girin.",
    save: "Kaydet",
    saved: "Kaydedildi. Bağlantılarda bundan sonra yeni istemci kullanılır.",
    remove: "Kayıtlı istemciyi kaldır",
    removed: "Kaldırıldı. Varsa ortam ayarlarındaki istemci yeniden kullanılır.",
    removeConfirmEnv:
      "Burada kaydedilen istemci kaldırılsın mı? Kurulumun ortam ayarlarındaki istemci yeniden kullanılır.",
    removeConfirmNone:
      "Burada kaydedilen istemci kaldırılsın mı? Başka istemci tanımlı değil: personel bu sağlayıcıyla bağlanamaz ve bağlı posta kutularının senkronizasyonu yeni bir istemci kurulana kadar durur.",
    diagnose: "Teşhis çalıştır",
    diagnosisOk: "Tüm kontroller geçti.",
    diagnosisNotOk: "Bazı kontroller dikkat gerektiriyor.",
    outcome: { pass: "Tamam", warn: "Not", fail: "Sorun", skipped: "Atlandı" },
    check: {
      transport: "Senkronizasyon",
      keyring: "Şifreleme anahtarı",
      client: "OAuth istemcisi",
      redirect: "Yönlendirme URI'si",
      provider: "Sağlayıcı kontrolü",
    },
    code: {
      live: "Gerçek sağlayıcılar kullanılıyor.",
      fake: "Test modu: gerçek sağlayıcıya bağlanılmaz.",
      off: "Bu kurulumda senkronizasyon kurulmadı.",
      ready: "Kullanılabilir.",
      missing: "Eksik.",
      setup_problem: "Kurulumun yapılandırmasında bir sorun var (yukarıya bakın).",
      database: "Burada kaydedilen istemci kullanılıyor.",
      environment: "Ortam ayarlarındaki istemci kullanılıyor.",
      not_configured: "İstemci kurulmadı.",
      not_live: "Yalnız gerçek sağlayıcılarla kontrol edilir.",
      secret_unreadable: "Kayıtlı gizli anahtar çözülemiyor.",
      keyring_missing: "Kayıtlı istemciyi okuyacak şifreleme anahtarı yok.",
      google_localhost:
        "Google *.localhost yönlendirme URI'lerini kabul etmez; yalın localhost adresini kullanın.",
      https: "Yönlendirme URI'si HTTPS kullanıyor.",
      not_https: "Yönlendirme URI'si HTTPS kullanmıyor (yalnız localhost'ta kabul edilebilir).",
      no_client: "Kontrol edilecek istemci yok.",
      client_accepted: "Sağlayıcı istemci kimliğini ve gizli anahtarı kabul ediyor.",
      invalid_client: "Sağlayıcı istemci kimliğini veya gizli anahtarı reddediyor.",
      redirect_uri_mismatch: "Sağlayıcı bu istemci için bu yönlendirme URI'sini tanımıyor.",
      rate_limited: "Sağlayıcı yavaşlamayı istedi; birkaç dakika sonra yeniden deneyin.",
      unreachable: "Sağlayıcıya ulaşılamadı.",
      unexpected_answer: "Sağlayıcı beklenmeyen bir yanıt verdi.",
      other: "Sonuç: {code}",
    },
    rules: {
      stale_version: "Bu ayar bu arada başka bir yerden değiştirildi. Sayfayı yenileyin.",
      secret_required: "Gizli anahtarı girin (henüz kayıtlı değil).",
      keyring_missing:
        "Gizli anahtar kaydedilemez: kurulumda kullanılabilir şifreleme anahtarı yok.",
      nothing_stored: "Bu sağlayıcı için kayıtlı bir şey yok.",
      microsoft_only: "Kiracı yalnız Microsoft için geçerlidir.",
    },
    toCrm: "CRM e-posta sayfasına",
  },
};
