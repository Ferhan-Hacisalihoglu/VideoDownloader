# AMO listing kit

Copy-paste content for the [addons.mozilla.org (AMO) developer hub](https://addons.mozilla.org/developers/).
Everything here matches version 1.0.6 of the extension.

## At a glance

| AMO field | Value |
| --- | --- |
| Add-on name | `MediaHarbor – Video Downloader` |
| Add-on ID (already in `manifest.json`) | `mediaharbor@users.noreply.github.com` — permanent, do not change it after the first submission |
| Version | `1.0.6` |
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
| Required add-on file | `web-ext-artifacts/mediaharbor-1.0.6.zip` (from `npm run build`) |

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
Detect and download videos, audio, HLS streams and YouTube videos from web pages. Quality selection, AES-128 support, real MP4/WebM output up to 4K, local-only, open source, no tracking.
```

## Summary (Turkish, max 250 characters)

```text
Web sayfalarındaki video, ses, HLS yayınlarını ve YouTube videolarını algılayın ve indirin. Kalite seçimi, AES-128 desteği, 4K'ya kadar gerçek MP4/WebM çıktısı, tamamen yerel, açık kaynak, izleme yok.
```

---

## Description (English)

```markdown
MediaHarbor is a free, open-source Firefox extension that finds videos, audio files, HLS streams and YouTube videos on the pages you visit and saves them directly to your computer. Detection, downloading, decryption and segment merging all happen locally in your browser — there are no MediaHarbor accounts, no MediaHarbor servers, no analytics and no tracking.

### What it does

- Detects HTML5 video and audio players (including players inside iframes and open shadow roots), direct media files (MP4, WebM, MOV, MKV, MP3, M4A, OGG, FLAC…), and HLS playlists (.m3u8, or playlists recognized by content even when served under another extension or content type such as .txt / text/plain).
- Downloads YouTube videos as real MP4 or WebM files: progressive 360p MP4 with sound is saved directly, higher MP4 resolutions (480p/720p/1080p) download H.264 video and AAC audio streams and mux them into one standard faststart MP4 locally, and when the legacy player client still offers WebM streams, 1440p/4K/8K or WebM-only resolutions download VP9/AV1 video and Opus audio streams and mux them into one playable WebM locally (VP9 preferred over AV1 at the same resolution; MP4 kept when both containers exist at that resolution). WebM streams are downloaded in bounded Blob batches and muxed asynchronously to reduce peak memory. Raw googlevideo chunks are never listed as files. Live, DRM-protected or unavailable videos are refused with a clear message.
- Lets you pick the resolution and bitrate from HLS master playlists and the resolution/container from YouTube formats.
- Downloads HLS streams itself: segments are fetched in parallel, AES-128 encrypted streams are decrypted and the result is saved as one .ts (MPEG-TS) or .mp4 (fMP4) file. EXT-X-BYTERANGE and EXT-X-MAP init segments are supported. Separate audio renditions (EXT-X-MEDIA:TYPE=AUDIO) are downloaded and muxed with the video into a single MPEG-TS program.
- When the extension fetches playlists, keys or segments itself, it forwards the URL of the page or embed frame where the media was found as the HTTP Referer header, so CDNs with hotlink protection work. Requests made by the web page itself are never modified.
- Saves direct files through Firefox's download manager with clean names (page title + resolution), duplicate-name handling, the frame URL as Referer and optional "always ask where to save".
- Shows a download manager in the popup with progress, cancel and dismiss. Downloads keep running after the popup is closed.
- Remembers detected media per tab and shows a badge with the number of items found.
- Two interface languages: English and Turkish.

### Privacy and safety

- No data collection, no analytics, no advertising, no remote code. The extension declares data_collection_permissions.required = ["none"].
- DRM-protected streams (Widevine, PlayReady, FairPlay, SAMPLE-AES, non-identity KEYFORMAT, EME players) are detected and refused.
- Live HLS streams without an end marker are not recorded; live YouTube broadcasts are refused too.
- MPEG-DASH manifests are listed for reference only; copy the URL to use another tool.
- YouTube player information is requested directly from YouTube's public player endpoint (`youtube.com/youtubei/v1/player`) using the video ID of the page the user is viewing; no data is sent anywhere else. YouTube streams (MP4 or WebM) are fetched directly from YouTube's servers when the user clicks Download and combined locally.

### Limitations

- Separate audio is merged for MPEG-TS streams only: HLS fMP4 streams with a separate audio playlist are refused with an "unsupported" message, and DASH streams are not downloaded. (YouTube adaptive H.264 + AAC fMP4 streams are muxed by the built-in MP4 muxer, and VP9/AV1 + Opus WebM streams by the built-in WebM muxer.)
- MPEG-TS playlists are saved as .ts, not .mp4 (they play in VLC, mpv, ffmpeg and most players).
- Very long HLS videos and adaptive MP4 streams are assembled in memory, so they can be slow or fail on low-RAM systems. High-resolution YouTube WebM streams use bounded Blob batches and async Blob-slice muxing to reduce peak RAM, but very large files can still be slow or storage-heavy.
- DRM-protected and live streams are refused by design. On YouTube, age-restricted, region-locked, members-only or bot-checked videos are also reported as unavailable.
- YouTube quality depends on the formats the public player endpoint returns: the primary client supplies H.264/AAC MP4 up to 1080p, and VP9/AV1 + Opus WebM for 1440p/4K/8K or WebM-only resolutions is added when the legacy client still returns usable WebM streams (VP9 preferred over AV1 at the same height/fps). If the legacy client is refused, only MP4 formats up to 1080p are listed. No signature deciphering, PO-token bypass or DRM circumvention is included; if YouTube requires those for a video, it is reported as unavailable or limited to MP4.
- Sites that require custom headers or tokens beyond the page Referer, obfuscated manifests or anti-automation checks (other than the YouTube player flow above) are not supported.

### Responsible use

Only download content you own or have permission to save. You are responsible for complying with copyright law and with the terms of service of the sites you visit. MediaHarbor deliberately contains no DRM circumvention, paywall bypass or signature bypass logic.

MediaHarbor is an original project, not affiliated with or derived from any commercial downloader extension. It is free software under the MIT license — source code, issue tracker and documentation: https://github.com/Ferhan-Hacisalihoglu/VideoDownloader
```

## Description (Turkish)

```markdown
MediaHarbor, ziyaret ettiğiniz web sayfalarındaki video, ses dosyaları, HLS yayınları ve YouTube videolarını bulan ve doğrudan bilgisayarınıza kaydeden ücretsiz, açık kaynaklı bir Firefox eklentisidir. Algılama, indirme, şifre çözme ve parça birleştirme tamamen tarayıcınızda yerel olarak gerçekleşir; MediaHarbor hesabı, MediaHarbor sunucusu, analiz veya izleme yoktur.

### Neler yapar?

- HTML5 video ve ses oynatıcılarını (iframe'ler ve açık shadow DOM içindekiler dahil), doğrudan medya dosyalarını (MP4, WebM, MOV, MKV, MP3, M4A, OGG, FLAC…) ve HLS oynatma listelerini (.m3u8; ayrıca .txt / text/plain gibi başka bir uzantı veya içerik türüyle sunulan listeleri içeriğinden tanır) algılar.
- YouTube videolarını gerçek MP4 veya WebM dosyası olarak indirir: sesli 360p MP4 doğrudan kaydedilir; daha yüksek MP4 çözünürlükleri (480p/720p/1080p) H.264 video ve AAC ses akışlarını indirip yerel olarak tek parçalı MP4 dosyasında birleştirir; eski oynatıcı istemcisi hâlâ WebM akışı döndürdüğünde 1440p/4K/8K veya yalnızca WebM sunulan çözünürlükler VP9/AV1 video ve Opus ses akışlarıyla indirilip yerel olarak tek oynatılabilir WebM dosyasında birleştirilir (aynı çözünürlükte VP9, AV1'e tercih edilir; aynı çözünürlükte iki kap da varsa MP4 korunur). WebM akışları sınırlı boyutlu Blob grupları hâlinde indirilip en yüksek bellek kullanımını azaltmak için eşzamansız olarak birleştirilir. Ham googlevideo parçaları dosya olarak listelenmez. Canlı, DRM korumalı veya erişilemeyen videolar açık bir mesajla reddedilir.
- HLS ana oynatma listelerindeki çözünürlük ve bit hızı ile YouTube biçimlerindeki çözünürlük/kap seçeneklerinden seçim yapmanızı sağlar.
- HLS yayınlarını kendisi indirir: parçalar paralel olarak alınır, AES-128 şifreli yayınların şifresi çözülür ve sonuç tek bir .ts (MPEG-TS) veya .mp4 (fMP4) dosyası olarak kaydedilir. EXT-X-BYTERANGE ve EXT-X-MAP başlangıç parçaları desteklenir. Ayrı ses akışları (EXT-X-MEDIA:TYPE=AUDIO) indirilip video ile tek bir MPEG-TS programında birleştirilir.
- Eklenti oynatma listesi, anahtar veya parçaları kendisi alırken medyanın bulunduğu sayfanın ya da gömülü çerçevenin URL'sini HTTP Referer başlığı olarak gönderir; böylece hotlink korumalı CDN'ler çalışır. Web sayfasının kendi istekleri hiçbir zaman değiştirilmez.
- Doğrudan dosyaları Firefox'un indirme yöneticisiyle kaydeder: sayfa başlığı ve çözünürlükten oluşan temiz dosya adları, aynı ada sahip dosyalarda çakışma yönetimi, çerçeve URL'sinin Referer olarak kullanılması ve isteğe bağlı "her zaman nereye kaydedileceğini sor".
- Pop-up içinde ilerleme, iptal ve kaldırma seçenekleriyle bir indirme yöneticisi gösterir. Pop-up kapansa bile indirmeler arka planda sürer.
- Sekme başına algılanan medyayı hatırlar ve araç çubuğu simgesinde bulunan öğe sayısını rozet olarak gösterir.
- İki arayüz dili: İngilizce ve Türkçe.

### Gizlilik ve güvenlik

- Veri toplama, analiz, reklam ve uzaktan kod yoktur. Eklenti data_collection_permissions.required = ["none"] beyanında bulunur.
- DRM korumalı yayınlar (Widevine, PlayReady, FairPlay, SAMPLE-AES, kimlik dışı KEYFORMAT, EME oynatıcılar) algılanır ve reddedilir.
- Bitiş işareti olmayan canlı HLS yayınları kaydedilmez; canlı YouTube yayınları da reddedilir.
- MPEG-DASH manifestleri yalnızca bilgi amacıyla listelenir; başka bir araç kullanmak için URL'yi kopyalayın.
- YouTube oynatıcı bilgileri, kullanıcının görüntülediği sayfanın video kimliğiyle doğrudan YouTube'un genel oynatıcı uç noktasından (`youtube.com/youtubei/v1/player`) istenir; başka bir yere veri gönderilmez. YouTube akışları (MP4 veya WebM) yalnızca kullanıcı İndir'e bastığında doğrudan YouTube sunucularından alınır ve yerel olarak birleştirilir.

### Sınırlamalar

- Ayrı ses birleştirme yalnızca MPEG-TS akışlarında yapılır: ayrı ses oynatma listesi olan HLS fMP4 akışları "desteklenmiyor" mesajıyla reddedilir, DASH yayınları indirilmez. (YouTube'un uyarlanabilir H.264 + AAC fMP4 akışları yerleşik MP4 birleştiriciyle, VP9/AV1 + Opus WebM akışları yerleşik WebM birleştiriciyle birleştirilir.)
- MPEG-TS oynatma listeleri .mp4 değil .ts olarak kaydedilir (VLC, mpv, ffmpeg ve çoğu oynatıcıda açılır).
- Çok uzun HLS videoları ve uyarlanabilir MP4 akışları bellekte birleştirilir; bu nedenle yavaş olabilir veya düşük RAM'li sistemlerde başarısız olabilir. Yüksek çözünürlüklü YouTube WebM akışları en yüksek RAM kullanımını azaltmak için sınırlı Blob grupları ve eşzamansız Blob dilimi birleştirme kullanır; ancak çok büyük dosyalar yine de yavaş veya depolama açısından ağır olabilir.
- DRM korumalı ve canlı yayınlar tasarım gereği reddedilir. YouTube'da yaş kısıtlı, bölge kısıtlı, üyelere özel veya bot kontrolü isteyen videolar da erişilemez olarak bildirilir.
- YouTube kalitesi genel oynatıcı uç noktasının döndürdüğü biçimlere bağlıdır: birincil istemci 1080p'ye kadar H.264/AAC MP4 sağlar; eski istemci hâlâ kullanılabilir WebM döndürdüğünde 1440p/4K/8K ya da yalnızca WebM sunulan çözünürlükler için VP9/AV1 + Opus WebM eklenir (aynı yükseklik/fps'de VP9, AV1'e tercih edilir). Eski istemci reddedilirse yalnızca 1080p'ye kadar MP4 biçimleri listelenir. İmza çözme, PO-token atlatma veya DRM atlatma içermez; YouTube bir video için bunları gerektirirse video erişilemez olarak veya MP4 ile sınırlı olarak bildirilir.
- Sayfa Referer'ı dışında özel başlık veya token isteyen, gizlenmiş manifest veya bot/otomasyon engeli kullanan siteler (yukarıdaki YouTube oynatıcı akışı hariç) desteklenmez.

### Sorumlu kullanım

Yalnızca sahibi olduğunuz veya kaydetme izniniz bulunan içerikleri indirin. Telif hakkı yasalarına ve ziyaret ettiğiniz sitelerin kullanım koşullarına uymak sizin sorumluluğunuzdadır. MediaHarbor'da bilinçli olarak DRM atlatma, ödeme duvarı atlatma veya imza atlatma mantığı bulunmaz.

MediaHarbor özgün bir projedir; herhangi bir ticari indirici eklentisiyle bağlantılı değildir veya ondan türetilmemiştir. MIT lisanslı özgür yazılımdır — kaynak kodu, sorun takipçisi ve belgeler: https://github.com/Ferhan-Hacisalihoglu/VideoDownloader
```

---

## Notes to reviewer

```text
Thanks for reviewing MediaHarbor! This is a free, open-source (MIT) Firefox extension that detects media on web pages and downloads it locally. It is plain, unminified JavaScript built directly from the repository source: no bundler, no transpiler, no minification and no remote code. Source code: https://github.com/Ferhan-Hacisalihoglu/VideoDownloader

WHAT IT DOES
The extension lists <video>/<audio> sources (in the page and its iframes, including open shadow roots), direct media files (video/audio responses, including extension-less XHR media), HLS playlists (.m3u8 or playlists sniffed as #EXTM3U when served with a misleading content type) and DASH manifests (.mpd or sniffed <MPD) for the current tab. Users can download direct files and HLS streams (including AES-128 encrypted, fMP4 and byte-range playlists) with a built-in local HLS downloader. Separate MPEG-TS audio renditions (EXT-X-MEDIA:TYPE=AUDIO) are downloaded and muxed with the video variant into one TS program by the extension's own muxer (lib/ts.js); HLS fMP4 streams with separate audio are refused as unsupported. DRM-protected streams and live HLS streams are refused; DASH is listed for reference only.

On a YouTube video page, the extension sends the viewed video's ID to YouTube's public player endpoint (youtube.com/youtubei/v1/player) to read the available formats, hides the raw googlevideo range chunks the page requests, and lists one YouTube card with real MP4/WebM formats. The primary IOS_PRODUCER client supplies reliable H.264/AAC MP4 URL; a second legacy-client request enriches the list with higher WebM qualities when available. Progressive 360p (video + audio) is downloaded directly through Firefox's downloads API. Higher MP4 qualities (up to 1080p H.264 + AAC) fetch the two adaptive fMP4 streams and are muxed locally into one standard faststart MP4 by the extension's own pure-JS muxer (lib/mp4.js). WebM qualities (1440p/4K/8K, VP9/AV1 video + Opus audio) fetch the two adaptive WebM streams in bounded Blob batches and are muxed locally into one WebM by the extension's own pure-JS WebM muxer (lib/webm.js), using Blob slices asynchronously to reduce peak memory; MP4 is preferred when both containers exist at the same resolution. Live, DRM-protected, restricted or unavailable videos are refused with a clear message. No signature deciphering, PO-token bypass or DRM circumvention is implemented.

PERMISSIONS
- downloads: saves detected files through Firefox's download manager (direct URLs, YouTube progressive URLs and finished HLS/YouTube blobs).
- storage: storage.local keeps three user settings (showAudio, minSizeKB, saveAs); storage.session keeps the per-tab detection list while Firefox is running.
- webRequest: observation in onHeadersReceived for request types media, xmlhttprequest, other and object. Reads Content-Type, Content-Length, Content-Range and the response URL only to classify media files and playlists and to show their size. It never blocks or redirects page requests. googlevideo/YouTube chunk requests are ignored and never listed.
- webRequestBlocking: a single blocking webRequest.onBeforeSendHeaders listener (required by Firefox for blocking listeners). It only acts on HTTP requests initiated by the extension itself (tabId -1 / moz-extension origin) and adds the URL of the page or embed frame where the detected media was found as the Referer header; some CDNs refuse playlist/segment/key requests without it. For the extension's own YouTube player-info request it also rewrites the browser-added Origin: moz-extension://... header to https://www.youtube.com (YouTube rejects the extension origin). Requests from web pages (tabId >= 0) or other origins are returned untouched; nothing is cancelled, blocked or redirected, and no other header is read or changed.
- <all_urls>: media and playlists can be hosted on any domain, the content script runs on http/https pages and their frames, and the HLS downloader fetches playlists, segments, audio renditions and AES-128 keys from the same servers the page already uses. It also allows the YouTube player-info request to youtube.com and direct fetching of the selected YouTube streams when the user clicks Download.
- content_scripts on http/https pages, all_frames + match_about_blank: reads src/currentSrc, videoWidth/videoHeight and duration from <video>/<audio> elements (including open shadow roots) and reports the frame URL so the Referer is correct; it skips EME/DRM players via mediaKeys. It does not read page text or cookies.

PRIVACY
- Manifest declares browser_specific_settings.gecko.data_collection_permissions.required = ["none"]. There is no analytics, no telemetry, no remote code, no eval and no inline script.
- No data leaves the browser except the requests needed to detect the media the user is viewing (including the video ID sent to YouTube's player endpoint on a YouTube page) and the requests the user starts by clicking Download.
- Privacy policy: https://github.com/Ferhan-Hacisalihoglu/VideoDownloader/blob/main/PRIVACY.md

HOW TO TEST
1. Direct file: open https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4 (or any page with an HTML5 <video>) and press play. The toolbar icon shows a badge. Open the popup: the MP4 is listed with resolution, size and format. Click Download -> a file named "flower - 720p.mp4" (or similar) is saved to the Downloads folder through Firefox's download manager.
2. HLS: open the hls.js demo page https://hlsjs.video-dev.org/demo/ and load the public test stream https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8, then press play. Open the popup: the master playlist is listed with a quality selector (best first). Click Download -> progress is shown in the popup's Downloads section (e.g. "Downloading segments: 27 / 48", with a Cancel button) -> the merged .ts file is saved. Closing and reopening the popup keeps the job running.
3. DRM: on a DRM-protected page (for example a subscription video service) the stream is either not listed or marked DRM, and the Download button is hidden.
4. Live: a live HLS playlist without #EXT-X-ENDLIST is marked LIVE and has no Download button.
5. YouTube: open https://www.youtube.com/watch?v=dQw4w9WgXcQ. The popup lists one YouTube card with author, duration and a quality selector (best first) plus container chips. Raw googlevideo MP3/chunk responses must not appear. Click Download on a 360p entry: an MP4 with sound is saved directly. Click Download on a 720p/1080p entry: progress is shown while the video and audio streams are fetched, then a single muxed .mp4 with sound is saved. On a 1440p/4K video, pick a WebM entry: the two adaptive WebM streams are fetched in Blob batches and a single .webm with sound is saved. Live/DRM/unavailable videos show a message and have no Download button.
6. Options: about:addons -> MediaHarbor -> Settings; toggle "Show audio files", set a minimum file size, or enable "Always ask where to save".
7. Referer / separate audio fixtures can be reproduced locally with npm test: the integration server has a Referer-protected, text/plain playlist behind an iframe-style page URL with two EXT-X-MEDIA audio renditions; the job must pick the default rendition and mux it into one TS file.

AUTOMATED TESTS (reproducible locally)
The repository's npm test suite (82 tests) runs the background script against a mocked WebExtension API and a local HTTP server. It downloads and decrypts an AES-128 encrypted HLS stream, handles EXT-X-BYTERANGE and fMP4 EXT-X-MAP init segments, verifies quality selection and cancellation, checks that DRM and live streams are refused, sniffs a mislabeled playlist, verifies that Referer is injected only into the extension's own fetches and that YouTube Origin is rewritten for the extension's own player request only, muxes a separate-audio TS stream (checking PAT/PMT, PID remapping and PTS/DTS interleaving), tests iframe/top-frame and bfcache handling, verifies YouTube detection from page messages/tab updates/popup hints, googlevideo chunk filtering, IOS_PRODUCER priority with legacy-client fallback and WebM enrichment, SPA navigation, progressive direct download, adaptive video+audio muxed MP4 blob output, 4K WebM VP9+Opus muxed blob output, live refusal including live HLS manifests and sanitized format data, and validates both locales and all UI message keys. The MPEG-TS muxer, MP4 muxer, WebM muxer, M3U8 and YouTube helpers have their own unit tests.

NOTES
- DRM circumvention and live-stream recording are intentionally not implemented; DRM and live streams are refused and clearly labelled in the UI.
- The store screenshots were rendered from the extension's own popup and options UI with fictional demo data (script: scripts/make-screenshots.mjs).
- Request modifications are limited to the extension's own fetches: adding the page/frame Referer, and rewriting the browser-added Origin to https://www.youtube.com for the extension's own YouTube player-info request (YouTube rejects the extension origin). YouTube support uses YouTube's public player endpoint for the video the user is viewing and the direct stream URLs it returns; no signature deciphering, PO-token bypass or DRM circumvention is implemented. Sites that require custom tokens, obfuscated manifests or anti-automation checks beyond that are not supported.
```
