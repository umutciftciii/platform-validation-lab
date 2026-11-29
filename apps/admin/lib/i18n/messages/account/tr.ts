/**
 * A1 (DP-117, ADR-033): Ayarlar → Hesap ekranının Türkçe metinleri — oturum açmış personelin kendi
 * profili, parolası, cihazları, doğrulayıcısı ve kurtarma kodları. Veri (ad, adres, tarayıcı adı)
 * burada yer almaz.
 */
import type { Messages } from "../../types";

export const account: Messages["account"] = {
  title: "Hesap ayarları",
  description:
    "Profiliniz, parolanız, oturum açık cihazlarınız ve doğrulayıcınız. Değişiklikler yalnız kendi hesabınıza uygulanır.",
  loadError: "Hesabınız yüklenemedi",
  notSet: "Belirtilmedi",
  profile: {
    title: "Hesap",
    name: "Ad",
    email: "E-posta adresi",
    created: "Hesap oluşturma",
    roles: "Roller",
    noRoles: "Henüz rol yok. Rolleri platform yöneticisi atar.",
    platform: "Tüm siteler",
    until: "{date} tarihine kadar",
    nameHint: "Adınızı ve e-posta adresinizi platform yöneticisi değiştirir.",
  },
  stepUp: {
    label: "Doğrulayıcı kodu",
    hint: "Bu değişikliği onaylamak için doğrulayıcı uygulamanızdaki 6 haneli kodu girin.",
    confirm: "Onayla",
    cancel: "Vazgeç",
  },
  password: {
    title: "Parola",
    description:
      "Parolayı değiştirmek diğer cihazlarınızdaki oturumları kapatır. Bu cihaz açık kalır.",
    lastChanged: "Son değişiklik {date}",
    never: "Kayıtlı parola değişikliği yok",
    current: "Mevcut parola",
    next: "Yeni parola",
    repeat: "Yeni parolayı tekrarlayın",
    rules:
      "En az 12 karakter; adınız veya e-posta adresiniz olmasın, bilinen sızıntılarda yer almasın.",
    mismatch: "İki yeni parola aynı değil.",
    same: "Mevcut paroladan farklı bir yeni parola seçin.",
    submit: "Parolayı değiştir",
    busy: "Değiştiriliyor…",
    done: "Parola değiştirildi. Diğer cihazlarınızdaki oturumlar kapatıldı.",
    wrongCurrent: "Mevcut parolanız bu değil.",
    policy: "Daha güçlü bir parola seçin:",
  },
  sessions: {
    title: "Oturum açık cihazlar",
    description:
      "Hesabınızın şu an oturum açık olduğu cihazlar. Tanımadığınız bir cihaz varsa oturumunu kapatın.",
    current: "Bu cihaz",
    started: "Oturum açılışı {date}",
    lastSeen: "Son etkinlik {date}",
    unknownBrowser: "Bilinmeyen tarayıcı",
    network: "Ağ {prefix}",
    signOut: "Oturumu kapat",
    signOutOthers: "Diğer tüm cihazlarda oturumu kapat",
    signOutThis: "Bu cihazda oturumu kapat",
    busy: "Kapatılıyor…",
    doneOne: "Cihazın oturumu kapatıldı.",
    doneOthers: "Diğer tüm cihazlardaki oturumlar kapatıldı.",
    onlyThis: "Başka cihazda açık oturum yok.",
    failed: "Cihazlar yüklenemedi.",
  },
  mfa: {
    title: "Doğrulayıcı ve kurtarma kodları",
    description:
      "Oturum açmak için doğrulayıcı uygulamanızdaki kod gerekir. Uygulamayı kaybederseniz kurtarma kodlarıyla oturum açabilirsiniz; her kod bir kez kullanılır.",
    enrolled: "Doğrulayıcı kurulumu {date}",
    notEnrolled: "Doğrulayıcı kurulmamış",
    remaining: {
      one: "{total} kurtarma kodundan {count} tanesi kaldı",
      other: "{total} kurtarma kodundan {count} tanesi kaldı",
    },
    low: "Az sayıda kurtarma kodu kaldı. Yeni bir set oluşturup güvenli bir yerde saklayın.",
    none: "Hiç kurtarma kodu kalmadı. Hemen yeni bir set oluşturun.",
    regenerate: "Yeni kurtarma kodları oluştur",
    regenerateHint: "Eski kurtarma kodlarınız hemen geçersiz olur.",
    busy: "Oluşturuluyor…",
    newTitle: "Yeni kurtarma kodlarınız",
    newText:
      "Yalnız şimdi gösterilir. İndirin veya kopyalayın ve çevrimdışı, güvenli bir yerde saklayın. Eski kodlar artık çalışmaz.",
    hide: "Kaydettim — kodları gizle",
    resetNote:
      "Doğrulayıcı uygulamanızı mı kaybettiniz? Platform yöneticisinden sıfırlamasını isteyin; ardından yeni bir bağlantıyla yeniden kurarsınız.",
  },
  errors: {
    failed: "İşlem tamamlanamadı. Lütfen tekrar deneyin.",
  },
};
