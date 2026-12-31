# MediaHarbor – İkinci Beyin

> Bu dosya projenin kalıcı hafızasıdır. Büyük değişikliklerden sonra güncel tutulur.
> Son güncelleme: 2026-12-31

## Proje özeti

- **Ürün:** MediaHarbor – Firefox (Manifest V3, Firefox 142+) için açık kaynak video/ses indirici eklenti. Güncel sürüm: **1.0.6**.
- **Konum:** `C:\Projects\Other\VideoDownloader`
- **Teknoloji:** Düz JavaScript (classic script, build adımı yok, çalışma zamanı bağımlılığı yok), WebExtension API'leri, Node.js testleri (`node --test`), `web-ext lint/build`.
- **Temel ilkeler:** Tamamen yerel işlem, uzaktan kod yok, analitik/izleme yok, DRM atlatma yok, canlı yayın kaydı yok. Arayüz dilleri: İngilizce + Türkçe (`_locales/en`, `_locales/tr`); iki dosyada anahtar seti aynı olmalı (`tests/locales.test.cjs`).

## Mimari

| Dosya | Görev |
| --- | --- |
| `background.js` | Event page. `webRequest.onHeadersReceived` ile medya algılama, sayfa/iframe `Referer` ekleme ve YouTube isteklerinde `Origin` düzeltmesi (`onBeforeSendHeaders`, yalnızca eklentinin kendi istekleri), HLS zenginleştirme, indirme işleri (direct / HLS / YouTube), popup mesaj API'si, sekme güncellemeleri. Stream indirmelerinde `Content-Length`/beklenen boyut doğrulaması ve iş sürerken event page keep-alive zamanlayıcısı vardır. |
| `content.js` | Her çerçevede `<video>/<audio>` taraması, EME korumalı oyuncuları atlar, açık shadow DOM'a girer, `pageMedia`/`pageUnload` mesajları gönderir. |
| `popup/popup.js` | Medya kartları, kalite seçici, indirme yöneticisi, i18n (`ERROR_KEYS`), ilerleme çubukları. |
| `lib/util.js` | URL sınıflandırma, playlist sniffing, dosya adı üretme, biçimlendirme. |
| `lib/hls.js` | M3U8 ayrıştırma (master/media, varyantlar, ses rendition'ları, AES-128 anahtar/IV, byte-range, DRM). |
| `lib/ts.js` | MPEG-TS inceleme + ayrı video/ses TS akışlarını tek programa birleştiren muxer (`MHTS`). |
| `lib/mp4.js` | fMP4 kutu ayrıştırıcı + video-only ve audio-only fMP4'leri tek parça, standart (faststart) MP4'e dönüştüren muxer (`MHMP4.muxMp4Parts`/`muxMp4`). `moof`/`trun` örneklerinden `stts`/`ctts`/`stss`/`stsc`/`stsz`/`stco` tabloları üretir, örnekleri decode zamanına göre tek `mdat`'ta harmanlar, ses `tkhd`/`elst` sürelerini film timescale'ine ölçekler, `mvhd.duration`'ı en uzun track'e göre ayarlar, v0/v1 kutu sürümlerini destekler. |
| `lib/webm.js` | **Yeni:** EBML/WebM ayrıştırıcı + VP9/AV1 video ve Opus ses WebM'lerini tek dosyada birleştiren eşzamanlı (`muxWebmParts`/`muxWebm`) ve Blob dilimleriyle çalışan eşzamansız (`muxWebmBlobs`) muxer (`MHWebM`). |
| `lib/youtube.js` | **Yeni:** YouTube URL/video kimliği ayrıştırma, `googlevideo` parça filtresi, InnerTube player isteği ve yanıt ayrıştırıcı (`MHYT`); MP4 (H.264/AAC) ve WebM (VP9/AV1 + Opus) biçim seçimi, canlı/DRM/erişilemez durumları. |
| `options/` | Ayarlar: ses göster, minimum boyut, her zaman kaydetme penceresi. |
| `tests/` | Birim + entegrasyon testleri (mock WebExtension API + yerel HTTP sunucusu). |

### Durum ve mesaj akışı

- Sekme başına durum `background.js` içinde `state.tabs[tabId]` altında tutulur; `storage.session`'a yazılır. Öğe türleri: `direct`, `hls`, `dash`, `youtube`.
- Popup açılınca `getMedia` gönderir (`pageUrl` ipucu ile). Background `tabs.sendMessage('scan')` yapar, bekleyen HLS'leri zenginleştirir, YouTube sayfasıysa oynatıcı bilgisini getirir ve `sanitizeItem` ile popup'a gönderir.
- `sanitizeItem` HLS `variantUrls` ve YouTube oynatma URL'lerini (`url`, `videoUrl`, `audioUrl`) popup'a göndermez; yalnızca görünen meta veri ve biçim kimlikleri gider.
- İndirme mesajları: `downloadDirect`, `startHls`, `startYoutube` (`formatId` ile). İşler `jobUpdate` yayınıyla popup'a canlı iletilir. `mediaUpdate` popup'ın listeyi yenilemesini sağlar.
- İptal (`cancelJob`): `preparing/downloading/merging` durumlarında `controller.abort()` ve varsa `downloads.cancel(job.downloadId)`; `saving` durumunda indirme iptali.

## YouTube desteği (2026-12-20'de eklendi)

### Sorun

YouTube web oynatıcısı SABR/UMP ve `googlevideo` aralık (`Range`) parçaları kullanır. Eski eklenti bu parçaları / ses olarak yanlış etiketlenmiş akışları doğrudan medya sanıp indiriyordu: sonuç bozuk MP3 / ses parçasıydı ve gerçek video biçimi yoktu.

### Çözüm

1. **Algılama:** `MHYT.parseYouTubeUrl` ile `watch?v=`, `youtu.be/`, `/shorts/`, `/embed/`, `/live/`, `/v/`, `/e/`, `m.` ve `music.` adresleri tanınır. Tetikleyiciler:
   - `handlePageMedia` (üst çerçeve veya YouTube iframe'i),
   - `tabs.onUpdated` (`loading` ve SPA `url` değişimi; video değişince eski YouTube öğeleri silinir),
   - `handleGetMedia` (`pageUrl` ipucu — sekme durumu boşsa popup'tan gelen URL).
   - `MHYT.isYouTubeChunkUrl` (`*.googlevideo.com`, `/videoplayback`, `/api/manifest`, `/youtubei/v1/`) `onHeadersReceived`, `pageMedia` ve `getMedia` listesinde erken filtrelenir; ham parçalar asla listelenmez/kaydedilmez.
2. **Oynatıcı bilgisi:** `fetchYouTubePlayerJson` doğrudan tarayıcıdan `POST https://www.youtube.com/youtubei/v1/player?prettyPrint=false` isteği atar (API anahtarı yok, `credentials: 'omit'`, 15 sn zaman aşımı). `MHYT.CLIENTS`: `IOS_PRODUCER` (birincil, güvenilir H.264/AAC MP4 URL'leri) → `ANDROID_VR` (yalnızca isteğe bağlı yüksek çözünürlüklü WebM zenginleştirmesi) → `IOS` (son yedek). Birincil yanıt başarılıysa yalnızca `ANDROID_VR` denenir; `mergeYouTubeWebmFormats` MP4 biçimlerini koruyup kapsanmayan yüksek WebM çözünürlüklerini ekler. Aynı video için uçuşta olan istekler `ytInflight` ile tekilleştirilir; hatalı öğeler 5 saniye sonra yeniden denenebilir. Başarısız isteklerde öğe `ytInfo.error` taşır; popup yerelleştirilmiş mesaj gösterir.
3. **Biçim listesi (`parseYouTubePlayerResponse`):**
   - `direct-<itag>`: `video/mp4` + `mp4a` ses içeren progressive biçim (tipik olarak itag 18, 360p). `contentLength` yoksa `bitrate * approxDurationMs / 8000` ile yaklaşık boyut hesaplanır.
   - `mux-<videoItag>-<audioItag>`: uyarlanabilir `video/mp4` + `avc1` video (çözünürlük başına en yüksek bit hızı) ile `audio/mp4` ses (AAC-LC `mp4a.40.2` tercih edilir, en yüksek bit hızı) eşleştirilir. Aynı çözünürlükte progressive varsa o tercih edilir.
   - `webm-<videoItag>-<opusItag>`: uyarlanabilir `video/webm` (VP9/VP8/AV1) video ile `audio/webm` Opus ses eşleştirilir. Aynı yükseklik/fps'de VP9, AV1'e tercih edilir (oynatıcı uyumluluğu); en yüksek bit hızı seçilir. Aynı çözünürlükte MP4 biçimi varsa MP4 korunur; WebM 1440p/4K/8K ve MP4 eşleşmesi olmayan çözünürlükleri ekler.
   - Biçimler çözünürlük (yüksekten düşüğe), fps ve boyuta göre sıralanır; etiketler `2160p60 · WebM` gibi kabı belirtir.
   - `live` (`videoDetails.isLive === true`, `LIVE_STREAM`, `liveBroadcastDetails.isLiveNow`; bitmiş yayınların `isLiveContent: true` olması indirmeyi engellemez). Canlı yanıt `streamingData.hlsManifestUrl` içeriyorsa `video.live=true, hlsUrl` döner; `background` bunu canlı öğe olarak işaretler, indirme düğmesini gizler ve indirmeyi `live` hatasıyla reddeder. HLS manifest yoksa doğrudan `live` hatası döner. `drm` (reason içinde drm/widevine/playready/fairplay/protected) ve `unavailable`/`unsupported` durumları ayrılır.
4. **İndirme (`startYoutube`):**
   - **Direct:** `downloads.download({ url, filename: "<Başlık> - 360p.mp4", conflictAction:'uniquify' })`; başlık/Referer başlığı eklenmez. İş `downloads.onChanged` ile `done`/`error`/`canceled` olur.
   - **MP4 mux:** `runYouTubeMuxJob` video ve ses URL'lerini paralel `fetchStreamBytes` (`ReadableStream`, `job.bytes/total`, % ilerleme; ağ hatalarında 2 yeniden deneme) ile indirir, ardından `MHMP4.muxMp4Parts(videoBytes, audioBytes)` çalışır; `Blob` + `URL.createObjectURL` ile `<Başlık> - 1080p.mp4` olarak kaydedilir. Her iki stream yolu da `Content-Length` veya `contentLength` beklenen boyutla karşılaştırır; eksik veri `network` hatasıyla yeniden denenir ve bozuk dosya kaydedilmez.
   - **WebM mux:** `fetchStreamBlob` akışı 8 MB'lık gruplar hâlinde tarayıcı yönetimli `Blob` parçalarına sıkıştırır (Firefox bunları diske taşırabilir); `MHWebM.muxWebmBlobs(videoBlob, audioBlob)` video kümelerini Blob dilimleri olarak korur, ses kümelerini tek tek yamalar ve zaman koduyla harmanlar. Olağandışı WebM düzenlerinde bellekte `muxWebmParts` yedeğine düşer. Çıktı `video/webm` olarak `<Başlık> - 2160p.webm` adıyla kaydedilir.
   - Hata kodları popup `ERROR_KEYS` ile çevrilir; hata durumunda dosya kaydedilmez; blob URL indirme tamamlanınca iptal edilir. İş `downloading/merging/saving` durumundayken 15 saniyelik `runtime.getPlatformInfo()` keep-alive event page'in askıya alınmasını engeller.
5. **MP4 muxer (`muxMp4Parts`/`muxMp4`):**
   - Girişlerin her `moof`/`traf`/`tfhd`/`tfdt`/`trun` kutusu okunur; örnek süreleri/boyutları/bayrakları/kompozisyon ofsetleri (`trex` varsayılanları dâhil) çıkarılır. `tfhd` `base-data-offset` ve `default-base-is-moof` (0x020000) konumlandırması desteklenir; geçersiz/eksik örnek verisi hata verir.
   - Her track için standart `stts`, `ctts` (negatif ofset varsa v1), `stss` (video senkron örnekleri; `sample_flags` 0x10000), `stsc`, `stsz`, `stco` (4 GB üstünde `co64`) tabloları yazılır; `stsd` ve diğer kodlama kutuları korunur.
   - Video `trak`'ı ve ses `trak`'ı tek `moov`'da birleştirilir; çakışan ses `track_ID`'si yeniden numaralandırılır (`tkhd`), `mvhd.next_track_ID` güncellenir; `mvex` çıkarılır. Çıktı `ftyp` + `moov` + tek `mdat` (faststart) düzenindedir.
   - Ses `tkhd.duration` ve `edts/elst` segment süreleri sesin giriş film timescale'inden video `mvhd` film timescale'ine ölçeklenir (`media_time` medya timescale'inde kalır); track süresi `elst` toplamından, yoksa `mdhd`/`tkhd` süresinden hesaplanır; `mvhd.duration` en uzun track'in süresidir. v0 ve v1 `mvhd`/`tkhd`/`mdhd`/`elst`/`tfdt` ofsetleri desteklenir.
   - Örnekler video/ses chunk'ları decode zamanına göre (eşitlikte video önce) sıralanıp tek `mdat`'a yazılır; chunk ofsetleri `ftyp+moov+mdat` başlığı kadar kaydırılır. Giriş tamponları değiştirilmez (Node `Buffer` dilimleri kopyalanır).
   - Gerçek YouTube akışları (itag 137/140, 160/140, 299/140) ile doğrulandı: `tfhd` bayraklarında `default-base-is-moof` var; `trun` veri ofseti `moof` boyu + 8. Çıktı ffmpeg'de baştan sona hatasız çözülür ve VLC 3.0.24'te gecikmeli/düşen ses veya video karesi olmadan oynar.
6. **WebM muxer (`MHWebM`):**
   - Video WebM'un EBML başlığı ve Info'su korunur; iki `TrackEntry` tek `Tracks` altında birleştirilir, ses parça numarası 2'ye (veya video hangi numaradaysa ondan farklıya) yeniden verilir, `TrackUID` çakışması giderilir.
   - Ses `Cluster`'larındaki `SimpleBlock`/`Block` parça numaraları yamalanır; video ve ses kümeleri zaman koduna göre harmanlanır; `BlockGroup` ve bilinmeyen üst düzey öğeler korunur.
   - `muxWebmBlobs` video kümelerini `Blob` dilimleri olarak tutar ve yalnızca ses kümelerini tek tek bellekte işler; gerçek 4K akışlarda eşzamanlı `muxWebm` ile bayt bayt aynı çıktıyı üretir.

### Doğrulanan gerçek YouTube davranışı (Aralık 2026)

- **31 Aralık 2026 – 1.0.6 VLC uyumluluğu (standart MP4):** Kullanıcının 1.0.5 ile indirdiği `Amazing 3D Tools Built Around One idea - 1080p.mp4` (`XCMCPaleBx4`, 534 sn) dosyası kaynak akışlarla bayt bayt aynıydı ve ffmpeg'de hatasız çözülüyordu; ancak VLC 3.0.24'te gerçek zamanlı oynatımda fragmanlı MP4 demux yolu `Fragment sequence discontinuity detected 1 != 0`, `STTS table of 0 entries`, yüzlerce `buffer too late: dropped` ses ve `More than 100 late frames, dropping frame` video uyarısı üretiyordu (sesin büyük kısmı düşüyor, görüntü bozuluyordu). Aynı dosyanın ffmpeg ile fragmansız MP4'e remux edilmiş hâli ve yeni `muxMp4` çıktısı VLC'de temiz oynadı; VLC'nin çözdüğü PCM ses eski dosyayla birebir aynıydı (MD5 eşit). `XCMCPaleBx4`, `b7wsiWvZocU` (1778 sn) ve `m1080` (349 sn) akışlarında ffmpeg tam çözme exit 0, VLC'de late/drop uyarısı 0.
- **30 Aralık 2026 – 1.0.5 ses süresi / bütünlük düzeltmesi:** `m1080-muxed.mp4` dosyasında ses `tkhd.duration` 15416320 (44100 timescale) olarak kalmış, 12800 film timescale'inde 1204.4 sn (gerçek 349.576 sn) görünüyordu. Ölçekleme sonrası ses `tkhd.duration` ve `mvhd.duration` 4474578 oldu; ffmpeg hatasız çözdü. Stream indirmeleri artık `Content-Length`/`contentLength` doğrulaması yapar; eksik veri kaydedilmez.
- **27 Aralık 2026 – 1080p MP4 403 hatası:** Bildirilen iki videoda (`MEz3HaqPcV0`, `G1T2ihl8TBc`) eski `ANDROID_VR` istemcisi `LOGIN_REQUIRED` döndürdü; eski `IOS` istemcisi biçim döndürse de `googlevideo` URL'leri tam `GET` ve birçok `Range` isteğine `403 Forbidden` verdi (küçük aralıklar 206 dönüyordu, bu yüzden popup biçimleri gösteriyor ama 1080p mux indirmesi `http` hatasıyla bitiyordu). `IOS_PRODUCER` (`clientVersion: 0.147.945`, yalnızca H.264/AAC MP4) düz InnerTube isteğiyle aynı videolarda tam `GET` için `200 OK` döndü; Firefox eklenti arka planındaki gerçek `fetch` ile de doğrulandı. Bu yüzden birincil istemci `IOS_PRODUCER` yapıldı; `ANDROID_VR` yalnızca başarılıysa WebM ekler, `IOS` son yedektir.
- `ANDROID_VR` istemcisi `dQw4w9WgXcQ` için biçimler: 1080p (137+140), 720p (136+140), 480p (135+140), 360p direct-18, 240p (133+140), 144p (160+140). Uyarlanabilir URL'lere tam `GET` 200 döndürdü; `content-length` `contentLength` ile eşleşti, `range=` parametresi yoktu. Progressive biçimde `contentLength` yok; `approxDurationMs` ve `bitrate` var.
- 4K örnek `bXStb-v0cyk` (`IOS` istemcisi): itag 308 VP9 video (2.933.122 bayt) + itag 249 Opus ses (53.702 bayt), imza şifrelemesi yok, doğrudan URL. Muxed `.webm` 2.986.569 bayt; eşzamanlı ve eşzamansız muxer çıktıları bayt bayt aynı. Edge headless video/sesi çözebildi (bu ortamda `ffmpeg`/`ffprobe` yok).
- Canlı yayın araştırması: `ANDROID_VR`, `IOS`, `WEB`, `MWEB`, `TVHTML5`, `ANDROID`, `TVHTML5_SIMPLY_EMBEDDED_PLAYER`, `WEB_EMBEDDED_PLAYER` canlı yayınlarda HLS manifest döndürmedi (`UNPLAYABLE`/`LOGIN_REQUIRED`). `IOS_PRODUCER` istemcisi HLS manifesti döndürdü ve segmentler erişilebilirdi; ancak HLS akışı ayrı H.264 MPEG-TS video (itag 270/137) + ID3/ADTS ham AAC ses (itag 233/234) parçalarından oluşuyor. Kayıt için yeni bir H.264/AAC (ADTS→TS/MP4) muxer'ı, canlı playlist takibi ve durdur-kaydet akışı gerekir; bu sürümde canlı yayın kaydı yoktur ve reddedilir.
- Not: `ffmpeg`/`ffprobe` bu ortamda yok; mux çıktıları yapısal ayrıştırıcı, sentetik fixture testleri, gerçek akışla yapılan kutu/EBML incelemesi ve mümkün olduğunda Edge headless çözme ile doğrulandı.

## Arayüz (1.0.2'de yenilendi)

- Popup ve ayarlar sayfası sıcak nötr yüzeyler + kobalt vurgu kullanır: ince çizgili düz kartlar, noktalı monospace rozetler, sade çerçeveli chip'ler, koyu mürekkep birincil düğmeler ve net tipografi. Eski indigo/pembe pastel "AI slop" görünümü kaldırıldı.
- Ayarlar sayfasında `input[type=checkbox]` görünmez tutulup yanındaki `.toggle` ile özel switch çizilir; `options.js` yalnızca ID'ler üzerinden çalışmaya devam eder (JS değişmedi). Klavye odağı `:focus-visible` ile toggle üzerinde gösterilir.
- `scripts/make-screenshots.mjs` yeni paletle güncellendi; ekran görüntüleri `npm run screenshots` ile gerçek popup/options HTML'inden üretilir. Geçici Firefox profili silinirken oluşan EBUSY hatası tolere edilir; options harness'ında geçişler kapatılır (toggle animasyonu ekran görüntüsünde yarım kalmasın).
- AMO'daki "Version 1.0.1 already exists" hatası için `manifest.json`, `package.json`, `package-lock.json` ve yayın dokümanları **1.0.2**'ye yükseltildi; `CHANGELOG.md` 1.0.2 bölümü YouTube/WebM özellikleri ve arayüz yenilemesini içerir.

## Test durumu

- Komutlar: `npm test` (node --test), `npm run lint` (`web-ext lint`).
- Son doğrulama: **82 test geçti**, lint **0 hata / 0 uyarı**.
- Test dosyaları:
  - `tests/mp4-fixtures.cjs`: sentetik fMP4 init/fragment üretici.
  - `tests/mp4.test.cjs`: 32/64-bit kutu başlıkları, düzenli faststart MP4 düzeni, örnek tabloları (`stts`/`ctts`/`stss`/`stsc`/`stsz`/`stco`), decode zamanına göre harmanlama, kimlik yamaları, ses `tkhd`/`elst` timescale ölçekleme, `mvhd.duration`, v0/v1 kutular, negatif kompozisyon ofseti, hatalı girdiler.
  - `tests/webm-fixtures.cjs`: sentetik WebM (EBML/Tracks/Cluster/SimpleBlock/BlockGroup) üretici.
  - `tests/webm.test.cjs`: küme harmanlama, parça numarası yamalama, `BlockGroup`, eşzamanlı/eşzamansız bayt eşitliği, sıfır dışı Blob dilimleri, hatalı girdiler.
  - `tests/youtube.test.cjs`: URL ayrıştırma, parça filtresi, InnerTube isteği, biçim listesi/sıralama, `IOS_PRODUCER` birincil istemcisi, WebM zenginleştirme birleştirme, MP4/WebM seçimi, canlı HLS manifesti, canlı/DRM/erişilemez ve bitmiş canlı yayın durumları.
  - `tests/background.test.cjs`: YouTube algılama (pageMedia + tabUpdated + popup pageUrl), chunk filtresi, sanitize edilmiş yük, direct 360p indirme, 1080p MP4 mux + blob byte doğrulaması, 4K WebM mux + blob byte doğrulaması, kesik/eksik stream reddi, `IOS_PRODUCER` önceliği, üç istemcili yedek zinciri, SPA geçişi, canlı reddi (HLS manifestli dâhil).
- `tests/locales.test.cjs`: iki dilde anahtar eşitliği ve popup'ta kullanılan tüm anahtarların varlığı.

## Önemli teknik notlar / tuzaklar

- `tests/background.test.cjs` içindeki `globalThis.fetch` sarmalayıcısı `https://www.youtube.com/youtubei/v1/player` isteğini `ytMock.responder` ile yakalar; varsayılan olarak ağa çıkmaz. Testlerde `ytMock.requests` / `ytRoutes` kullanılır.
- `content.js` `pageMedia` mesajı `pageUrl` taşır ama arka planda üst çerçeve URL'si / SPA geçişi `tabs.onUpdated` ve `handleGetMedia(pageUrl)` ile tamamlanır.
- `storage.session` oynatma URL'lerini oturum boyunca tutabilir; popup'a asla gönderilmez (`sanitizeItem`).
- `manifest.json` background script sırası: `lib/util.js`, `lib/hls.js`, `lib/ts.js`, `lib/mp4.js`, `lib/webm.js`, `lib/youtube.js`, `background.js`. Yeni lib dosyası eklenecekse buraya ve testlerdeki `require` sırasına eklenmeli.
- `_locales/*/messages.json` dosyaları UTF-8/LF; düzenlemelerde edit aracı kullanılmalı (PowerShell konsolu Türkçe karakterleri bozuk gösterebilir).
- Locale placeholder biçimi: `"message": "İndiriliyor… %$PERCENT$"`, `placeholders.percent.content = "$1"`.

## Bilinen sınırlamalar / sonraki adımlar

- Canlı YouTube yayınları, DRM'li, yaş/bölge kısıtlı, üyelere özel veya bot kontrolü isteyen videolar reddedilir. Canlı HLS manifesti dönen yanıtlar da `live` olarak işaretlenip indirilmez.
- Kalite, YouTube'un genel istemciye döndürdüğü biçimlerle sınırlıdır: H.264/AAC MP4 1080p'ye kadar, VP9/AV1 + Opus WebM 1440p/4K/8K (ve MP4 eşleşmesi olmayan çözünürlükler) için kullanılır. Aynı çözünürlükte VP9, AV1'e tercih edilir; aynı çözünürlükte MP4 varsa MP4 korunur. İmza çözme / PO token / DRM atlatma yoktur.
- MP4 uyarlanabilir akışlar ve HLS yayınları bellekte birleştirilir (çok büyük dosyalarda RAM yüksek olabilir). `fetchStreamBytes` duyurulan boyutu 1 GB'a kadar önceden ayırır ve parça kopyalarını azaltır; `mv3` event page'i iş sürerken keep-alive ile açık tutulur. WebM akışları 8 MB'lık Blob grupları ve eşzamansız Blob dilimi muxer'ı ile daha düşük tepe RAM kullanır; yine de çok büyük dosyalar yavaş veya depolama açısından ağır olabilir.
- HLS fMP4'te ayrı ses rendition'ı hâlâ desteklenmez (MPEG-TS ayrı ses ve YouTube WebM/MP4 uyarlanabilir akışları desteklenir).
- YouTube InnerTube istemci sürümleri zamanla değişebilir; kırılma olursa `lib/youtube.js` içindeki `CLIENTS` güncellenmeli ve gerçek akışla doğrulanmalı.
- Gelecek fikirler: kalan süre tahmini, mux işini parça parça diske/OPFS'e yazma, altyazı/biçim seçenekleri (kapsam dışı bırakılmadıysa).
