# AMO listing kit

Copy-paste content for the [addons.mozilla.org (AMO) developer hub](https://addons.mozilla.org/developers/).
Everything here matches version 1.0.1 of the extension.

## At a glance

| AMO field | Value |
| --- | --- |
| Add-on name | `MediaHarbor – Video Downloader` |
| Add-on ID (already in `manifest.json`) | `mediaharbor@users.noreply.github.com` — permanent, do not change it after the first submission |
| Version | `1.0.1` |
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
| Required add-on file | `web-ext-artifacts/mediaharbor-1.0.1.zip` (from `npm run build`) |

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

- Detects HTML5 video and audio players (including players inside iframes and open shadow roots), direct media files (MP4, WebM, MOV, MKV, MP3, M4A, OGG, FLAC…), and HLS playlists (.m3u8, or playlists recognized by content even when served under another extension or content type such as .txt / text/plain).
- Lets you pick the resolution and bitrate from HLS master playlists.
- Downloads HLS streams itself: segments are fetched in parallel, AES-128 encrypted streams are decrypted and the result is saved as one .ts (MPEG-TS) or .mp4 (fMP4) file. EXT-X-BYTERANGE and EXT-X-MAP init segments are supported. Separate audio renditions (EXT-X-MEDIA:TYPE=AUDIO) are downloaded and muxed with the video into a single MPEG-TS program.
- When the extension fetches playlists, keys or segments itself, it forwards the URL of the page or embed frame where the media was found as the HTTP Referer header, so CDNs with hotlink protection work. Requests made by the web page itself are never modified.
- Saves direct files through Firefox's download manager with clean names (page title + resolution), duplicate-name handling, the frame URL as Referer and optional "always ask where to save".
- Shows a download manager in the popup with progress, cancel and dismiss. Downloads keep running after the popup is closed.
- Remembers detected media per tab and shows a badge with the number of items found.
- Two interface languages: English and Turkish.

### Privacy and safety

- No data collection, no analytics, no advertising, no remote code. The extension declares data_collection_permissions.required = ["none"].
- DRM-protected streams (Widevine, PlayReady, FairPlay, SAMPLE-AES, non-identity KEYFORMAT, EME players) are detected and refused.
- Live HLS streams without an end marker are not recorded.
- MPEG-DASH manifests are listed for reference only; copy the URL to use another tool.

### Limitations

- Separate audio is merged for MPEG-TS streams only: fMP4 streams with a separate audio playlist are refused with an "unsupported" message, and DASH streams are not downloaded.
- MPEG-TS playlists are saved as .ts, not .mp4 (they play in VLC, mpv, ffmpeg and most players).
- Very long HLS videos are assembled in memory, so they can be slow or fail on low-RAM systems.
- DRM-protected and live streams are refused by design.
- Sites that require custom headers or tokens beyond the page Referer, obfuscated manifests, anti-automation checks or signature deciphering (for example YouTube) are not supported; there is no site-specific bypass logic.

### Responsible use

Only download content you own or have permission to save. You are responsible for complying with copyright law and with the terms of service of the sites you visit. MediaHarbor deliberately contains no DRM circumvention and no site-specific bypass logic.

MediaHarbor is an original project, not affiliated with or derived from any commercial downloader extension. It is free software under the MIT license — source code, issue tracker and documentation: https://github.com/Ferhan-Hacisalihoglu/VideoDownloader
```

## Description (Turkish)

```markdown
MediaHarbor, ziyaret ettiğiniz web sayfalarındaki video, ses dosyaları ve HLS yayınlarını bulan ve doğrudan bilgisayarınıza kaydeden ücretsiz, açık kaynaklı bir Firefox eklentisidir. Algılama, indirme, şifre çözme ve parça birleştirme tamamen tarayıcınızda yerel olarak gerçekleşir; hesap, sunucu, analiz veya izleme yoktur.

### Neler yapar?

- HTML5 video ve ses oynatıcılarını (iframe'ler ve açık shadow DOM içindekiler dahil), doğrudan medya dosyalarını (MP4, WebM, MOV, MKV, MP3, M4A, OGG, FLAC…) ve HLS oynatma listelerini (.m3u8; ayrıca .txt / text/plain gibi başka bir uzantı veya içerik türüyle sunulan listeleri içeriğinden tanır) algılar.
- HLS ana oynatma listelerindeki çözünürlük ve bit hızı seçeneklerinden seçim yapmanızı sağlar.
- HLS yayınlarını kendisi indirir: parçalar paralel olarak alınır, AES-128 şifreli yayınların şifresi çözülür ve sonuç tek bir .ts (MPEG-TS) veya .mp4 (fMP4) dosyası olarak kaydedilir. EXT-X-BYTERANGE ve EXT-X-MAP başlangıç parçaları desteklenir. Ayrı ses akışları (EXT-X-MEDIA:TYPE=AUDIO) indirilip video ile tek bir MPEG-TS programında birleştirilir.
- Eklenti oynatma listesi, anahtar veya parçaları kendisi alırken medyanın bulunduğu sayfanın ya da gömülü çerçevenin URL'sini HTTP Referer başlığı olarak gönderir; böylece hotlink korumalı CDN'ler çalışır. Web sayfasının kendi istekleri hiçbir zaman değiştirilmez.
- Doğrudan dosyaları Firefox'un indirme yöneticisiyle kaydeder: sayfa başlığı ve çözünürlükten oluşan temiz dosya adları, aynı ada sahip dosyalarda çakışma yönetimi, çerçeve URL'sinin Referer olarak kullanılması ve isteğe bağlı "her zaman nereye kaydedileceğini sor".
- Pop-up içinde ilerleme, iptal ve kaldırma seçenekleriyle bir indirme yöneticisi gösterir. Pop-up kapansa bile indirmeler arka planda sürer.
- Sekme başına algılanan medyayı hatırlar ve araç çubuğu simgesinde bulunan öğe sayısını rozet olarak gösterir.
- İki arayüz dili: İngilizce ve Türkçe.

### Gizlilik ve güvenlik

- Veri toplama, analiz, reklam ve uzaktan kod yoktur. Eklenti data_collection_permissions.required = ["none"] beyanında bulunur.
- DRM korumalı yayınlar (Widevine, PlayReady, FairPlay, SAMPLE-AES, kimlik dışı KEYFORMAT, EME oynatıcılar) algılanır ve reddedilir.
- Bitiş işareti olmayan canlı HLS yayınları kaydedilmez.
- MPEG-DASH manifestleri yalnızca bilgi amacıyla listelenir; başka bir araç kullanmak için URL'yi kopyalayın.

### Sınırlamalar

- Ayrı ses birleştirme yalnızca MPEG-TS akışlarında yapılır: ayrı ses oynatma listesi olan fMP4 akışları "desteklenmiyor" mesajıyla reddedilir, DASH yayınları indirilmez.
- MPEG-TS oynatma listeleri .mp4 değil .ts olarak kaydedilir (VLC, mpv, ffmpeg ve çoğu oynatıcıda açılır).
- Çok uzun HLS videoları bellekte birleştirilir; bu nedenle yavaş olabilir veya düşük RAM'li sistemlerde başarısız olabilir.
- DRM korumalı ve canlı yayınlar tasarım gereği reddedilir.
- Sayfa Referer'ı dışında özel başlık veya token isteyen, gizlenmiş manifest, bot/otomasyon engeli veya imza çözme kullanan siteler (örneğin YouTube) desteklenmez; siteye özel engel aşma mantığı yoktur.

### Sorumlu kullanım

Yalnızca sahibi olduğunuz veya kaydetme izniniz bulunan içerikleri indirin. Telif hakkı yasalarına ve ziyaret ettiğiniz sitelerin kullanım koşullarına uymak sizin sorumluluğunuzdadır. MediaHarbor'da bilinçli olarak DRM atlatma veya siteye özel engel aşma mantığı bulunmaz.

MediaHarbor özgün bir projedir; herhangi bir ticari indirici eklentisiyle bağlantılı değildir veya ondan türetilmemiştir. MIT lisanslı özgür yazılımdır — kaynak kodu, sorun takipçisi ve belgeler: https://github.com/Ferhan-Hacisalihoglu/VideoDownloader
```

---

## Notes to reviewer

```text
Thanks for reviewing MediaHarbor! This is a free, open-source (MIT) Firefox extension that detects media on web pages and downloads it locally. It is plain, unminified JavaScript built directly from the repository source: no bundler, no transpiler, no minification and no remote code. Source code: https://github.com/Ferhan-Hacisalihoglu/VideoDownloader

WHAT IT DOES
The extension lists <video>/<audio> sources (in the page and its iframes, including open shadow roots), direct media files (video/audio responses, including extension-less XHR media), HLS playlists (.m3u8 or playlists sniffed as #EXTM3U when served with a misleading content type) and DASH manifests (.mpd or sniffed <MPD) for the current tab. Users can download direct files and HLS streams (including AES-128 encrypted, fMP4 and byte-range playlists) with a built-in local HLS downloader. Separate MPEG-TS audio renditions (EXT-X-MEDIA:TYPE=AUDIO) are downloaded and muxed with the video variant into one TS program by the extension's own muxer (lib/ts.js); fMP4 streams with separate audio are refused as unsupported. DRM-protected streams and live HLS streams are refused; DASH is listed for reference only.

PERMISSIONS
- downloads: saves detected files through Firefox's download manager (direct URLs and finished HLS blobs).
- storage: storage.local keeps three user settings (showAudio, minSizeKB, saveAs); storage.session keeps the per-tab detection list while Firefox is running.
- webRequest: observation in onHeadersReceived for request types media, xmlhttprequest, other and object. Reads Content-Type, Content-Length, Content-Range and the response URL only to classify media files and playlists and to show their size. It never blocks or redirects page requests.
- webRequestBlocking: a single blocking webRequest.onBeforeSendHeaders listener (required by Firefox for blocking listeners). It only acts on HTTP requests initiated by the extension itself (tabId -1 / moz-extension origin) and adds the URL of the page or embed frame where the detected media was found as the Referer header; some CDNs refuse playlist/segment/key requests without it. Requests from web pages (tabId >= 0) or other origins are returned untouched; nothing is cancelled, blocked or redirected, and no other header is read or changed.
- <all_urls>: media and playlists can be hosted on any domain, the content script runs on http/https pages and their frames, and the HLS downloader fetches playlists, segments, audio renditions and AES-128 keys from the same servers the page already uses.
- content_scripts on http/https pages, all_frames + match_about_blank: reads src/currentSrc, videoWidth/videoHeight and duration from <video>/<audio> elements (including open shadow roots) and reports the frame URL so the Referer is correct; it skips EME/DRM players via mediaKeys. It does not read page text or cookies.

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
6. Referer / separate audio fixtures can be reproduced locally with npm test: the integration server has a Referer-protected, text/plain playlist behind an iframe-style page URL with two EXT-X-MEDIA audio renditions; the job must pick the default rendition and mux it into one TS file.

AUTOMATED TESTS (reproducible locally)
The repository's npm test suite (51 tests) runs the background script against a mocked WebExtension API and a local HTTP server. It downloads and decrypts an AES-128 encrypted HLS stream, handles EXT-X-BYTERANGE and fMP4 EXT-X-MAP init segments, verifies quality selection and cancellation, checks that DRM and live streams are refused, sniffs a mislabeled playlist, verifies that Referer is injected only into the extension's own fetches, muxes a separate-audio TS stream (checking PAT/PMT, PID remapping and PTS/DTS interleaving), tests iframe/top-frame and bfcache handling, and validates both locales and all UI message keys. The MPEG-TS muxer and M3U8/URL helpers have their own unit tests.

NOTES
- DRM circumvention and live-stream recording are intentionally not implemented; DRM and live streams are refused and clearly labelled in the UI.
- The store screenshots were rendered from the extension's own popup and options UI with fictional demo data (script: scripts/make-screenshots.mjs).
- No signature tricks or site-specific bypasses are used. The only request modification is adding the page/frame Referer to the extension's own fetches; sites that require more (custom tokens, obfuscated manifests, anti-automation checks, e.g. YouTube) are not specifically supported.
```
