# AMO listing kit

Copy-paste content for the [addons.mozilla.org (AMO) developer hub](https://addons.mozilla.org/developers/).
Everything here matches version 1.0.0 of the extension.

## At a glance

| AMO field | Value |
| --- | --- |
| Add-on name | `MediaHarbor – Video Downloader` |
| Add-on ID (already in `manifest.json`) | `mediaharbor@users.noreply.github.com` — permanent, do not change it after the first submission |
| Version | `1.0.0` |
| License | MIT License |
| Primary category | **Download Management** |
| Secondary category | **Photos, Music & Videos** |
| Suggested tags | video downloader, hls, m3u8, audio downloader, download manager, streaming, privacy |
| Homepage | `https://github.com/Ferhan-Hacisalihoglu/VideoDownloader` |
| Support site | `https://github.com/Ferhan-Hacisalihoglu/VideoDownloader/issues` |
| Support email | *(optional — leave empty or add your email)* |
| Privacy policy | `https://github.com/Ferhan-Hacisalihoglu/VideoDownloader/blob/main/PRIVACY.md` |
| Source code / license link | `https://github.com/Ferhan-Hacisalihoglu/VideoDownloader` |
| Data collection | None — `data_collection_permissions.required = ["none"]` is already declared in the manifest |
| Compatibility | Firefox 142+ on desktop (Windows, macOS, Linux) |
| Required add-on file | `web-ext-artifacts/mediaharbor-1.0.0.zip` (from `npm run build`) |

## Screenshots (upload in this order)

All screenshots are 1280×800 PNG, rendered from the real popup/settings UI with fictional demo data.

1. `docs/screenshots/01-popup-downloads.png` — popup with an active HLS download, a finished download, a direct 4K video, an HLS master playlist with quality selector and an AES-128 encrypted playlist.
2. `docs/screenshots/02-safe-by-design.png` — live HLS, DRM-protected HLS and DASH items: live and DRM have no download button, DASH is listed for reference only.
3. `docs/screenshots/03-settings.png` — the options page.

Optional: `docs/screenshots/04-popup-turkish.png` shows the Turkish interface (useful for the GitHub README).

Regenerate them any time with `npm run screenshots` (needs a local Firefox 142+).

---

## Summary (English, max 250 characters)

```text
Detect and download videos, audio and HLS streams from web pages. Quality selection, AES-128 support, local-only, open source, no tracking.
```

## Summary (Turkish, max 250 characters)

```text
Web sayfalarındaki video, ses ve HLS yayınlarını algılayın ve indirin. Kalite seçimi, AES-128 desteği, tamamen yerel, açık kaynak, izleme yok.
```

---

## Description (English)

```markdown
MediaHarbor is a free, open-source Firefox extension that finds videos, audio files and HLS streams on the pages you visit and saves them directly to your computer. Detection, downloading, decryption and segment merging all happen locally in your browser — there are no accounts, no servers, no analytics and no tracking.

### What it does

- Detects HTML5 video and audio players, direct media files (MP4, WebM, MOV, MKV, MP3, M4A, OGG, FLAC…) and HLS playlists (.m3u8).
- Lets you pick the resolution and bitrate from HLS master playlists.
- Downloads HLS streams itself: segments are fetched in parallel, AES-128 encrypted streams are decrypted and the result is saved as one .ts (MPEG-TS) or .mp4 (fMP4) file. EXT-X-BYTERANGE and EXT-X-MAP init segments are supported.
- Saves direct files through Firefox's download manager with clean names (page title + resolution), duplicate-name handling and optional "always ask where to save".
- Shows a download manager in the popup with progress, cancel and dismiss. Downloads keep running after the popup is closed.
- Remembers detected media per tab and shows a badge with the number of items found.
- Two interface languages: English and Turkish.

### Privacy and safety

- No data collection, no analytics, no advertising, no remote code. The extension declares data_collection_permissions.required = ["none"].
- DRM-protected streams (Widevine, PlayReady, FairPlay, SAMPLE-AES, non-identity KEYFORMAT, EME players) are detected and refused.
- Live HLS streams without an end marker are not recorded.
- MPEG-DASH manifests are listed for reference only; copy the URL to use another tool.

### Limitations

- There is no ffmpeg/WebAssembly muxer: HLS audio renditions that are served as a separate playlist and DASH streams are not downloaded or merged.
- MPEG-TS playlists are saved as .ts, not .mp4 (they play in VLC, mpv, ffmpeg and most players).
- Very long HLS videos are assembled in memory, so they can be slow or fail on low-RAM systems.
- Sites that require special headers, obfuscated manifests or signature deciphering (for example YouTube) are not specifically supported.

### Responsible use

Only download content you own or have permission to save. You are responsible for complying with copyright law and with the terms of service of the sites you visit. MediaHarbor deliberately contains no DRM circumvention and no site-specific bypass logic.

MediaHarbor is an original project, not affiliated with or derived from any commercial downloader extension. It is free software under the MIT license — source code, issue tracker and documentation: https://github.com/Ferhan-Hacisalihoglu/VideoDownloader
```

## Description (Turkish)

```markdown
MediaHarbor, ziyaret ettiğiniz web sayfalarındaki video, ses dosyaları ve HLS yayınlarını bulan ve doğrudan bilgisayarınıza kaydeden ücretsiz, açık kaynaklı bir Firefox eklentisidir. Algılama, indirme, şifre çözme ve parça birleştirme tamamen tarayıcınızda yerel olarak gerçekleşir; hesap, sunucu, analiz veya izleme yoktur.

### Neler yapar?

- HTML5 video ve ses oynatıcılarını, doğrudan medya dosyalarını (MP4, WebM, MOV, MKV, MP3, M4A, OGG, FLAC…) ve HLS oynatma listelerini (.m3u8) algılar.
- HLS ana oynatma listelerindeki çözünürlük ve bit hızı seçeneklerinden seçim yapmanızı sağlar.
- HLS yayınlarını kendisi indirir: parçalar paralel olarak alınır, AES-128 şifreli yayınların şifresi çözülür ve sonuç tek bir .ts (MPEG-TS) veya .mp4 (fMP4) dosyası olarak kaydedilir. EXT-X-BYTERANGE ve EXT-X-MAP başlangıç parçaları desteklenir.
- Doğrudan dosyaları Firefox'un indirme yöneticisiyle kaydeder: sayfa başlığı ve çözünürlükten oluşan temiz dosya adları, aynı ada sahip dosyalarda çakışma yönetimi ve isteğe bağlı "her zaman nereye kaydedileceğini sor".
- Pop-up içinde ilerleme, iptal ve kaldırma seçenekleriyle bir indirme yöneticisi gösterir. Pop-up kapansa bile indirmeler arka planda sürer.
- Sekme başına algılanan medyayı hatırlar ve araç çubuğu simgesinde bulunan öğe sayısını rozet olarak gösterir.
- İki arayüz dili: İngilizce ve Türkçe.

### Gizlilik ve güvenlik

- Veri toplama, analiz, reklam ve uzaktan kod yoktur. Eklenti data_collection_permissions.required = ["none"] beyanında bulunur.
- DRM korumalı yayınlar (Widevine, PlayReady, FairPlay, SAMPLE-AES, kimlik dışı KEYFORMAT, EME oynatıcılar) algılanır ve reddedilir.
- Bitiş işareti olmayan canlı HLS yayınları kaydedilmez.
- MPEG-DASH manifestleri yalnızca bilgi amacıyla listelenir; başka bir araç kullanmak için URL'yi kopyalayın.

### Sınırlamalar

- ffmpeg/WebAssembly muxer yoktur: ayrı bir oynatma listesi olarak sunulan HLS ses akışları ve DASH yayınları indirilmez veya birleştirilmez.
- MPEG-TS oynatma listeleri .mp4 değil .ts olarak kaydedilir (VLC, mpv, ffmpeg ve çoğu oynatıcıda açılır).
- Çok uzun HLS videoları bellekte birleştirilir; bu nedenle yavaş olabilir veya düşük RAM'li sistemlerde başarısız olabilir.
- Özel başlıklar, gizlenmiş manifestler veya imza çözme gerektiren siteler (örneğin YouTube) özel olarak desteklenmez.

### Sorumlu kullanım

Yalnızca sahibi olduğunuz veya kaydetme izniniz bulunan içerikleri indirin. Telif hakkı yasalarına ve ziyaret ettiğiniz sitelerin kullanım koşullarına uymak sizin sorumluluğunuzdadır. MediaHarbor'da bilinçli olarak DRM atlatma veya siteye özel engel aşma mantığı bulunmaz.

MediaHarbor özgün bir projedir; herhangi bir ticari indirici eklentisiyle bağlantılı değildir veya ondan türetilmemiştir. MIT lisanslı özgür yazılımdır — kaynak kodu, sorun takipçisi ve belgeler: https://github.com/Ferhan-Hacisalihoglu/VideoDownloader
```

---

## Notes to reviewer

```text
Thanks for reviewing MediaHarbor! This is a free, open-source (MIT) Firefox extension that detects media on web pages and downloads it locally. It is plain, unminified JavaScript built directly from the repository source: no bundler, no transpiler, no minification and no remote code. Source code: https://github.com/Ferhan-Hacisalihoglu/VideoDownloader

WHAT IT DOES
The extension lists <video>/<audio> sources, direct media files (video/audio responses), HLS playlists (.m3u8) and DASH manifests (.mpd) for the current tab. Users can download direct files and HLS streams (including AES-128 encrypted, fMP4 and byte-range playlists) with a built-in local HLS downloader. DRM-protected streams and live HLS streams are refused; DASH is listed for reference only.

PERMISSIONS
- downloads: saves detected files through Firefox's download manager (direct URLs and finished HLS blobs).
- storage: storage.local keeps three user settings (showAudio, minSizeKB, saveAs); storage.session keeps the per-tab detection list while Firefox is running.
- webRequest: read-only observation in onHeadersReceived for request types media, xmlhttprequest and other. It never blocks, redirects or modifies requests. It reads Content-Type, Content-Length, Content-Range and the response URL only to classify media files and playlists and to show their size.
- <all_urls>: media and playlists can be hosted on any domain, and the HLS downloader fetches playlists, segments and AES-128 keys from the same servers the page already uses.
- content_scripts on http/https pages: reads src/currentSrc, videoWidth/videoHeight and duration from <video>/<audio> elements (including open shadow roots) and skips EME/DRM players via mediaKeys. It does not read page text or cookies.

PRIVACY
- Manifest declares browser_specific_settings.gecko.data_collection_permissions.required = ["none"]. There is no analytics, no telemetry, no remote code, no eval and no inline script.
- No data leaves the browser except the requests needed to detect the media the user is viewing and the requests the user starts by clicking Download.
- Privacy policy: https://github.com/Ferhan-Hacisalihoglu/VideoDownloader/blob/main/PRIVACY.md

HOW TO TEST
1. Direct file: open https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4 (or any page with an HTML5 <video>) and press play. The toolbar icon shows a badge. Open the popup: the MP4 is listed with resolution, size and format. Click Download -> a file named "flower - 720p.mp4" (or similar) is saved to the Downloads folder through Firefox's download manager.
2. HLS: open the hls.js demo page https://hlsjs.video-dev.org/demo/ and load the public test stream https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8, then press play. Open the popup: the master playlist is listed with a quality selector (best first). Click Download -> progress is shown in the popup's Downloads section (e.g. "Downloading segments: 27 / 48", with a Cancel button) -> the merged .ts file is saved. Closing and reopening the popup keeps the job running.
3. DRM: on a DRM-protected page (for example a subscription video service) the stream is either not listed or marked DRM, and the Download button is hidden.
4. Live: a live HLS playlist without #EXT-X-ENDLIST is marked LIVE and has no Download button.
5. Options: about:addons -> MediaHarbor -> Settings; toggle "Show audio files", set a minimum file size, or enable "Always ask where to save".

AUTOMATED TESTS (reproducible locally)
The repository's npm test suite runs the background script against a mocked WebExtension API and a local HTTP server. It downloads and decrypts an AES-128 encrypted HLS stream, handles EXT-X-BYTERANGE and fMP4 EXT-X-MAP init segments, verifies quality selection and cancellation, and checks that DRM and live streams are refused. It also validates both locales and all UI message keys.

NOTES
- DRM circumvention and live-stream recording are intentionally not implemented; DRM and live streams are refused and clearly labelled in the UI.
- The store screenshots were rendered from the extension's own popup and options UI with fictional demo data (script: scripts/make-screenshots.mjs).
- No special headers, signature tricks or site-specific bypasses are used. Sites that require them (e.g. YouTube) are not specifically supported.
```
