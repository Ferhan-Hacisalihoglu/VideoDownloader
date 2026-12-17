# Yayınlama rehberi (GitHub + addons.mozilla.org)

Depodaki her şey yayına hazır durumda. Bu rehber yalnızca **sizin hesaplarınızı** (GitHub ve addons.mozilla.org) gerektiren adımları ve otomasyonun nasıl davrandığını anlatır.

> Aşağıdaki bağlantılar depo adresinin **`https://github.com/Ferhan-Hacisalihoglu/VideoDownloader`** olacağını varsayar. Farklı bir kullanıcı adı veya depo adı seçerseniz, push etmeden önce `README.md`, `package.json`, `manifest.json`, `PRIVACY.md`, `docs/` ve `.github/` içindeki `Ferhan-Hacisalihoglu/VideoDownloader` metnini değiştirin.

## Hazır olanlar

- **Manifest**: kalıcı eklenti kimliği `mediaharbor@users.noreply.github.com`, Firefox 142+, Manifest V3, `data_collection_permissions.required = ["none"]`, ana sayfa ve geliştirici bilgisi.
- **İkonlar** (`icons/`), İngilizce ve Türkçe diller, testler, lint kurulumu.
- **Mağaza görselleri**: 1280×800 AMO ekran görüntüleri (`docs/screenshots/01-…03`), Türkçe ekran görüntüsü ve 1280×640 GitHub sosyal önizlemesi (`docs/social-preview.png`). Hepsi gerçek arayüzden `scripts/make-screenshots.mjs` ile üretilir.
- **Mağaza metinleri**: `docs/amo-listing.md` — ad, kısa özetler, tam açıklamalar (EN + TR), kategoriler, etiketler, bağlantılar, izin gerekçeleri ve inceleyici notları.
- **GitHub dosyaları**: sorun şablonları, PR şablonu, `SECURITY.md`, `PRIVACY.md`, `CONTRIBUTING.md`, `CHANGELOG.md`, MIT `LICENSE`.
- **CI iş akışı** (`.github/workflows/build.yml`):
  - her push / PR: `npm test`, `npm run lint`, `npm run build`, zip `mediaharbor-package` artifact'i olarak yüklenir;
  - `v*` etiketleri: ayrıca AMO'ya yeni sürüm gönderir (yalnızca secret'lar tanımlıysa, eklenti AMO'da varsa ve sürüm henüz AMO'da yoksa) ve oluşturulan zip'i ekleyerek GitHub Release oluşturur.

---

## 1. Depoyu GitHub'a push edin

<https://github.com/new> adresinden **`VideoDownloader`** adında boş bir depo oluşturun (README, `.gitignore` veya lisans eklemeyin; hepsi yerel depoda var). Ardından bu klasörde:

```bash
git remote add origin https://github.com/Ferhan-Hacisalihoglu/VideoDownloader.git
git push -u origin main
```

Depo sayfasında şunları ayarlayın:

1. **About** (açıklamanın yanındaki dişli):
   - Açıklama: `Free, open-source Firefox extension that detects and downloads videos, audio and HLS streams locally in the browser.`
   - Website: onaydan sonra AMO listeleme adresi (3. adım).
   - Topics: `firefox-extension`, `firefox-addon`, `video-downloader`, `hls-downloader`, `m3u8`, `audio-downloader`, `webextension`, `manifest-v3`, `open-source`, `privacy`.
2. **Social preview**: *Settings → General → Social preview → Edit* → `docs/social-preview.png` dosyasını yükleyin.
3. **Security**: *Settings → Code security → Private vulnerability reporting* seçeneğini açın (`SECURITY.md` için).
4. **Actions**: *Actions* sekmesinde `Build` iş akışının yeşil olduğunu kontrol edin.

## 2. İlk AMO gönderimi (tek seferlik, web sitesinden)

AMO imzalama API'si yalnızca **AMO'da zaten var olan bir eklentinin yeni sürümlerini** gönderebilir. Bu yüzden ilk sürüm bir kez AMO geliştirici panelinden yüklenir; sonrasında sürümler otomatik gönderilebilir (5. adım).

```bash
npm ci
npm test
npm run lint
npm run build        # -> web-ext-artifacts/mediaharbor-1.0.0.zip
```

1. <https://addons.mozilla.org/developers/> adresinde oturum açın ve **Submit a New Add-on** seçin.
2. **On this site** seçeneğiyle `web-ext-artifacts/mediaharbor-1.0.0.zip` dosyasını yükleyin.
3. Kanalı seçin:
   - **Listed** — incelemeden sonra Firefox Eklentileri'nde herkese açık (önerilen).
   - **Unlisted** — kendi dağıtımınız için imzalı XPI; sonradan listeleme de isteyebilirsiniz.
4. Formu `docs/amo-listing.md` içeriğiyle doldurun:
   - ad, kısa özet ve açıklama (İngilizce; form çeviriye izin veriyorsa Türkçelerini de ekleyin),
   - kategori **Download Management**, ikincil **Photos, Music & Videos**,
   - etiketler,
   - lisans **MIT**,
   - gizlilik politikası: `PRIVACY.md` bağlantısı ve/veya metni,
   - ana sayfa ve destek adresi (GitHub depo / issues),
   - ekran görüntüleri: `01-popup-downloads.png`, `02-safe-by-design.png`, `03-settings.png` (bu sırayla),
   - **Notes to reviewer**: `docs/amo-listing.md` içindeki inceleyici notlarını yapıştırın.
5. İncelemeye gönderin.
   - **Listed**: inceleme birkaç saatten birkaç güne sürebilir. Onaylandığında veya inceleyicinin sorusu olduğunda e-posta gelir.
   - **Unlisted**: genellikle birkaç dakika içinde otomatik imzalanır.
   - Kaynak kodu yüklemesi **gerekmez**: paket küçültülmemiş ve depoyla birebir aynı. İnceleyici isterse `v1.0.0` etiketinin GitHub bağlantısını verin.
   - Veri toplama onayı manifestteki beyandan (`none`) üretilir; "veri toplanmıyor" seçeneklerini işaretleyin.

> **İpucu:** `v1.0.0` etiketini göndermek (5. adım) ile AMO gönderimini istediğiniz sırada yapabilirsiniz. Eklenti veya sürüm AMO'da yoksa imzalama işi bir notla atlanır ve GitHub Release yine oluşturulur; böylece mükerrer gönderim olmaz.

## 3. Onaydan sonra

1. AMO geliştirici panelinden herkese açık listeleme adresini kopyalayın, örn. `https://addons.mozilla.org/firefox/addon/mediaharbor-video-downloader/` (gerçek slug AMO'da görünür).
2. `README.md` başındaki rozetlerin altına kurulum rozetini ekleyin:

   ```md
   [![Install from Firefox Add-ons](https://img.shields.io/badge/Firefox%20Add--ons-Install%20MediaHarbor-ff7139?logo=firefoxbrowser&logoColor=white)](https://addons.mozilla.org/firefox/addon/<slug>/)
   ```

3. Aynı adresi GitHub **About → Website** alanına ve `docs/amo-listing.md` içindeki "At a glance" tablosuna ekleyin.

## 4. Otomatik AMO güncellemelerini açma (isteğe bağlı, önerilir)

1. <https://addons.mozilla.org/developers/addon/api/key/> adresinden API anahtarı oluşturun. **JWT issuer** `user:12345:67` biçimindedir.
2. GitHub'da *Settings → Secrets and variables → Actions → New repository secret*:
   - `AMO_JWT_ISSUER` — JWT issuer;
   - `AMO_JWT_SECRET` — JWT secret.
3. İsteğe bağlı deneme: *Actions → Build → Run workflow* → **unlisted** (veya **listed**). Eklenti/sürüm zaten AMO'daysa veya secret'lar yoksa iş akışı imzalamayı atlar ve nedenini iş özetinde belirtir.

## 5. Yeni sürüm yayınlama

1. `manifest.json` **ve** `package.json` içindeki `version` değerini aynı numarayla artırın, gerekirse `npm install --package-lock-only` çalıştırın ve `CHANGELOG.md` dosyasını güncelleyin.
2. Değişiklikleri `main` dalına commit edin.
3. Etiketleyip push edin:

   ```bash
   git tag v1.0.1
   git push origin main v1.0.1
   ```

4. İş akışı şunları yapar:
   - testler, lint ve derlemeyi çalıştırır;
   - secret'lar tanımlıysa, eklenti AMO'da varsa ve sürüm yeniyse `web-ext sign --channel=listed --approval-timeout=0` çağırır — bu, **sürümü AMO incelemesine gönderir ve beklemeden döner** (listelenen sürümlerin incelemesi zaman alır; imzalı eklentiyi onaydan sonra AMO kullanıcılara sunar);
   - etiket adıyla bir **GitHub Release** oluşturur, otomatik sürüm notları ekler ve derlenen `.zip` dosyasını (manuel unlisted çalıştırmasında üretildiyse imzalı `.xpi` dosyasını da) ekler.

Her sürümü AMO'ya elle yüklemeyi tercih ederseniz iki secret'ı hiç tanımlamayın: imzalama işi notla atlanır, zip'li GitHub Release yine oluşturulur.

## İmzalama işi nasıl karar verir?

| Durum | Sonuç |
| --- | --- |
| Secret'lar tanımlı değil | İmzalama atlanır (not), GitHub Release yine oluşturulur |
| Eklenti kimliği henüz AMO'da yok (ilk gönderim) | İmzalama atlanır (yönlendirme notu), GitHub Release yine oluşturulur |
| `manifest.json` sürümü o kanal için AMO'da zaten var (herhangi bir durumda) | İmzalama atlanır (not), GitHub Release yine oluşturulur |
| Yeni sürüm, listed kanalı (etiket push'u) | Sürüm AMO incelemesine gönderilir; iş beklemeden biter |
| Yeni sürüm, unlisted kanalı (manuel çalıştırma) | İmzalı XPI için en fazla 15 dakika bekler ve `mediaharbor-signed` artifact'i olarak yükler |

## Sorun giderme

- **`Submission failed` / 401 / 403**: `AMO_JWT_ISSUER` (API anahtarı, e-postanız değil) ve `AMO_JWT_SECRET` değerlerini kontrol edin. Anahtarlar AMO API sayfasından iptal/yenilenebilir; sonrasında GitHub secret'larını güncelleyin.
- **Etiket iş akışında `sign` işi kırmızı**: iş günlüğünü açın. "Sürüm zaten AMO'da" diyorsa atlama mantığı incelemedeki gönderimi görmemiş olabilir; kırmızı çalıştırmayı silebilir veya yok sayabilirsiniz — GitHub Release imzalamadan bağımsızdır.
- **GitHub Release oluşmadı**: etiketin `v` ile başladığından (örn. `v1.0.1`) ve `test-build` işinin başarılı olduğundan emin olun. Release'i her zaman elle oluşturup `web-ext-artifacts/mediaharbor-<sürüm>.zip` dosyasını ekleyebilirsiniz.
- **AMO ilk sürüm için değişiklik istedi**: kodu düzenleyin, `npm test`, `npm run lint`, `npm run build` çalıştırın ve AMO geliştirici panelinden yeni paketi yükleyin (onaydan önce aynı sürüm numarası kullanılabilir).
- **Eklenti kimliğini yanlışlıkla değiştirmek**: `manifest.json` içindeki kimlik kalıcı AMO kimliğidir. Değiştirmek yeni bir eklenti oluşturur; `mediaharbor@users.noreply.github.com` olarak kalmalıdır.
