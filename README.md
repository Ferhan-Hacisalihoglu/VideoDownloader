# MediaHarbor – Video Downloader

[![Build](https://github.com/Ferhan-Hacisalihoglu/VideoDownloader/actions/workflows/build.yml/badge.svg)](https://github.com/Ferhan-Hacisalihoglu/VideoDownloader/actions/workflows/build.yml)
[![Install from Firefox Add-ons](https://img.shields.io/badge/Firefox%20Add--ons-Install%20MediaHarbor-ff7139?logo=firefoxbrowser&logoColor=white)](https://addons.mozilla.org/firefox/addon/mediaharbor-video-downloader/)
[![License: MIT](https://img.shields.io/badge/license-MIT-0f9d6b.svg)](LICENSE)
![Firefox 142+](https://img.shields.io/badge/Firefox-142%2B-ff7139)
![Manifest V3](https://img.shields.io/badge/manifest-V3-4f46e5)
![Data collection: none](https://img.shields.io/badge/data%20collection-none-0f9d6b)

![MediaHarbor – Video Downloader for Firefox](docs/social-preview.png)

MediaHarbor is a free, open-source Firefox extension that detects videos, audio files, HLS streams and YouTube videos on web pages and saves them to your computer. All detection, downloading, decryption (AES-128) and segment merging happen locally in your browser — there are no MediaHarbor servers, no accounts and no tracking.

It is built independently from scratch with plain JavaScript (no build step, no runtime dependencies) and is packaged for GitHub and [addons.mozilla.org (AMO)](https://addons.mozilla.org/).

> [!NOTE]
> MediaHarbor is an original project and is **not affiliated with, endorsed by, or derived from** Video DownloadHelper or any other commercial extension. It does **not** bypass DRM. Streams protected by Widevine, PlayReady, FairPlay, SAMPLE-AES or similar technologies are detected and refused. YouTube support uses the public player endpoint for the video page you are already viewing; it does not bypass paywalls, DRM or signature protections.

## Screenshots

![Popup: active HLS download with progress, quality selector, AES-128 playlist and a finished download](docs/screenshots/01-popup-downloads.png)

| Safe by design | Settings |
| --- | --- |
| ![Live and DRM-protected streams are refused; DASH manifests are listed for reference](docs/screenshots/02-safe-by-design.png) | ![MediaHarbor settings page](docs/screenshots/03-settings.png) |

<details>
<summary>Turkish interface</summary>

![MediaHarbor popup in Turkish](docs/screenshots/04-popup-turkish.png)

</details>

All screenshots are rendered from the real popup and settings UI with fictional demo data by `npm run screenshots` (`scripts/make-screenshots.mjs`).

## Features

- **Automatic media detection**
  - `<video>` / `<audio>` elements in the page and in iframes (including open shadow roots), with resolution and duration when available.
  - Direct media files (MP4, WebM, MOV, MKV, MP3, M4A, OGG, FLAC…) observed in network responses, including extension-less XHR/fetch media responses and larger `Range`/`206` progressive loads.
  - HLS playlists (`.m3u8`) — both master playlists with quality variants and single media playlists. Playlists served from extension-less or misleadingly typed URLs (e.g. `.txt` returned as `text/plain`) are recognised by content sniffing (`#EXTM3U`).
  - DASH manifests (`.mpd`, or sniffed `<MPD`) are listed for reference (copy URL), not downloaded.
- **YouTube video downloads** (watch, Shorts, embed, `youtu.be`, live URLs)
  - Resolves the video shown on the page through YouTube's public InnerTube player endpoint and lists real video formats sorted best first: progressive 360p MP4, adaptive H.264/AAC MP4 up to 1080p, and adaptive WebM (VP9 or AV1 video + Opus audio) for 1440p/4K/8K or whenever no MP4 pairing exists at that resolution. MP4 is preferred when both containers are available at the same resolution for broader player support. The primary `IOS_PRODUCER` client provides reliable H.264/AAC MP4 streams; when the legacy client is available, higher-resolution WebM qualities are merged into the list.
  - Progressive 360p MP4 (video + audio in one file) downloads directly through Firefox's download manager as a valid `.mp4` with sound.
  - Higher-resolution MP4 formats (480p/720p/1080p) download the H.264 video stream and AAC audio stream with progress and mux them locally into a single regular (faststart) `.mp4` with `lib/mp4.js` — no re-encoding, no external tools.
  - High-resolution WebM formats (1440p/4K/8K, VP9 preferred over AV1 at the same resolution/fps) are downloaded in bounded Blob batches and muxed locally into one playable `.webm` with `lib/webm.js` (`muxWebmBlobs`), keeping large streams out of a single contiguous JS buffer where possible; an in-memory fallback handles unusual layouts.
  - Raw `googlevideo` range chunks are ignored so broken MP3/audio fragments are never listed or saved.
  - Live broadcasts, DRM-protected, age/region-restricted or otherwise unavailable videos are refused with a clear message instead of saving a broken file.
- **Quality selection** for HLS master playlists and YouTube formats (resolution / size list, best first).
- **HLS downloader built in**
  - Fetches media segments with a small worker pool, shows segment progress, and merges them into a single `.ts` (MPEG-TS) or `.mp4` (fMP4) file.
  - Supports AES-128 encrypted HLS (`#EXT-X-KEY:METHOD=AES-128`) using WebCrypto.
  - Supports separate audio renditions (`#EXT-X-MEDIA:TYPE=AUDIO`): the default audio track of the selected variant's `AUDIO` group is downloaded and muxed with the video track into one MPEG-TS program.
  - Refuses live streams (no `#EXT-X-ENDLIST`) and DRM schemes (`SAMPLE-AES`, non-identity `KEYFORMAT`, etc.).
  - Supports `#EXT-X-BYTERANGE` and `#EXT-X-MAP` init segments.
  - Forwards the page or embed-frame URL as `Referer` on its own playlist, key, segment and probe requests, so CDNs with hotlink protection work.
- **One-click direct downloads** through the Firefox downloads API, with page title, resolution and correct extension in the filename, duplicate-name handling, optional "save as" dialog and the frame URL as Referer header.
- **Download manager** inside the popup: progress, cancel active HLS and YouTube jobs, dismiss finished ones. Jobs keep running if the popup is closed.
- **Popup UI** with live updates while it is open, per-tab item badge, clear list, copy URL, refresh.
- **Options**: show/hide audio files, minimum file size filter, always ask where to save.
- **Localized** in English and Turkish (`_locales`).
- **Privacy friendly**: `data_collection_permissions: none`, no analytics, no remote code.
- **Private by design**: DRM-protected streams and live broadcasts are refused and clearly labelled in the UI.

## How it works

| File | Role |
| --- | --- |
| `background.js` | Event page. Observes responses via `webRequest.onHeadersReceived`, keeps per-tab detections in memory and `storage.session`, sniffs mislabeled playlists, enriches HLS playlists, forwards the page/frame `Referer` on its own fetches via `webRequest.onBeforeSendHeaders`, runs downloads and HLS jobs. |
| `content.js` | Runs in every frame and scans `<video>` / `<audio>` elements (skips EME-protected players, walks open shadow roots), reports changes and the frame URL to the background script. |
| `popup/` | Toolbar popup: detected media, quality selector, download buttons, active/recent jobs. |
| `options/` | Settings page (embedded in about:addons). |
| `lib/util.js` | Shared pure helpers (URL classification, playlist sniffing, filename building, formatting). Also unit-tested in Node. |
| `lib/hls.js` | Pure M3U8 parser (master/media playlists, variants, separate audio renditions, keys, IV, byte ranges, DRM detection). Unit-tested in Node. |
| `lib/ts.js` | Pure MPEG-TS helpers: PAT/PMT inspection and a muxer that combines separate video/audio TS renditions into one program. Unit-tested in Node. |
| `lib/mp4.js` | Pure MP4 helpers: box parser and a muxer that combines a video-only and an audio-only fMP4 (merged `moov`, renumbered track IDs, sample tables, decode-time interleaved media in a single `mdat`) into one standard faststart `.mp4`. Unit-tested in Node. |
| `lib/webm.js` | Pure WebM/Matroska helpers (`MHWebM`): EBML element parser, sync muxer that merges VP9/AV1 video + Opus audio WebM tracks and interleaves clusters, and async Blob-slice muxer (`muxWebmBlobs`) for memory-efficient high-resolution YouTube output. Unit-tested in Node. |
| `lib/youtube.js` | Pure YouTube helpers: URL/video-ID parsing, googlevideo chunk filtering, InnerTube player request builder and player-response parser (direct 360p, adaptive H.264/AAC MP4 and VP9/AV1 + Opus WebM format lists, live/DRM/unavailable detection). Unit-tested in Node. |
| `_locales/` | English and Turkish strings. |
| `icons/` | PNG icons generated by `scripts/make-icons.mjs`. |
| `scripts/` | Tooling: icon generator and screenshot generator (not part of the packaged extension). |

Permissions used:

- `downloads` — save files through Firefox's download manager.
- `storage` — remember settings and the per-tab media list across event page suspensions (`storage.session`).
- `webRequest` — read response headers to detect media/playlist URLs.
- `webRequestBlocking` - used only by an `onBeforeSendHeaders` listener that adds the page/embed-frame URL as `Referer` to fetch requests started by the extension itself (playlist/segment/key downloads), because many CDNs reject requests without it. For the extension's own YouTube player-info request, the browser-added `Origin: moz-extension://…` is rewritten to `https://www.youtube.com` (YouTube rejects the extension origin). Requests coming from web pages are never modified or blocked.
- `<all_urls>` host permission — needed to detect media on any site, to run the content script in pages and their iframes, and to fetch playlists/segments for HLS downloads and player info/streams for YouTube downloads.

## Install

### From Firefox Add-ons

Once the first review is complete, install MediaHarbor from addons.mozilla.org:

**<https://addons.mozilla.org/firefox/addon/mediaharbor-video-downloader/>**

### From source (development)

Requirements: Firefox 142 or newer and Node.js 20+ (only for tooling/tests).

```bash
npm install
npm run lint        # web-ext lint (0 errors, 0 warnings expected)
npm test            # node --test: unit tests + background integration tests + locale checks
npm start           # launches Firefox with the extension loaded temporarily
npm run screenshots # optional: regenerate listing screenshots (needs a local Firefox)
```

`npm test` covers the pure helpers, the M3U8 parser, the MPEG-TS, MP4 and WebM muxers and the YouTube helpers, localization completeness, and an integration suite that runs `background.js` against a mocked WebExtension API and a local HTTP server serving HLS playlists (including an AES-128 encrypted stream, byte-range and fMP4 playlists, a DRM-flagged stream, a mislabeled `.txt` playlist behind a Referer check with separate audio tracks that are muxed, and iframe/Referer handling) and mocked YouTube player responses with progressive, muxed MP4 and 4K WebM downloads (including googlevideo chunk filtering, client fallback, SPA navigation, live refusal and sanitized format data).

Or load it manually: open `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on…** → select `manifest.json`.

The add-on ID `mediaharbor@users.noreply.github.com` in `manifest.json` is the permanent AMO identity. Do not change it after the first submission — changing the ID creates a different add-on.

## Manual testing checklist

1. Open a page with an HTML5 video (for example `https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4`) and start playback. The toolbar icon shows a badge; the popup lists the file with resolution/size and **Download** saves it.
2. Open the hls.js demo page (`https://hlsjs.video-dev.org/demo/`) with a public HLS test stream such as `https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8`. The popup lists the master playlist, lets you pick a quality, and downloads a `.ts` file (playable in VLC, mpv, ffmpeg, and most modern players). For an fMP4 stream the result is `.mp4`.
3. Start an HLS job and close the popup: reopening it should still show progress.
4. Open a DRM-protected page (e.g. a subscription streaming service): the stream is either not listed or marked **DRM** with the download button hidden.
5. Open a YouTube video (for example `https://www.youtube.com/watch?v=dQw4w9WgXcQ`). The popup lists a **YouTube** card with author, duration and a quality selector (best quality first), plus container chips (`MP4`, `MP4 / WebM` or `WebM`). Download 360p to verify the direct MP4 with sound, and download 1080p/720p to verify the locally muxed MP4 plays with video and audio in sync. On a 1440p/4K video, choose the **WebM** format to verify the downloaded `.webm` plays with video and audio in sync. No raw `googlevideo` MP3 fragments should appear in the list.
6. Change settings in the options page and verify the popup respects them.

## Build and publish

```bash
npm run build                  # creates web-ext-artifacts/mediaharbor-1.0.6.zip
```

- **Publishing checklists:** [docs/publishing.md](docs/publishing.md) (English) · [docs/publishing.tr.md](docs/publishing.tr.md) (Türkçe)
- **AMO listing kit:** [docs/amo-listing.md](docs/amo-listing.md) — names, summaries, descriptions (EN + TR), categories, tags, reviewer notes and permission rationale.
- **Listing images:** `docs/screenshots/` (1280×800) and `docs/social-preview.png` (1280×640 for GitHub).

The first version is submitted once through the [AMO developer hub](https://addons.mozilla.org/developers/) (the signing API only creates new versions of an existing add-on). After that, the GitHub Actions workflow (`.github/workflows/build.yml`) handles releases:

- every push and pull request runs tests, `web-ext lint` and builds the zip, uploaded as the `mediaharbor-package` artifact;
- pushing a `v*` tag creates a **GitHub Release** with the built zip attached and, when the repository secrets `AMO_JWT_ISSUER` and `AMO_JWT_SECRET` are configured, submits the new version to AMO for review (`--channel=listed`);
- the signing job skips with a clear notice when the secrets are missing, the add-on is not on AMO yet, or the version is already on AMO — the GitHub Release is still created;
- a manual workflow run (or `npm run sign` locally, with `WEB_EXT_API_KEY` / `WEB_EXT_API_SECRET` set) signs an **unlisted** build and uploads the XPI.

API keys are created at <https://addons.mozilla.org/developers/addon/api/key/>. For the release checklist, workflow details and troubleshooting see [docs/publishing.md](docs/publishing.md).

## Project docs

- [PRIVACY.md](PRIVACY.md) — privacy policy and data handling.
- [CHANGELOG.md](CHANGELOG.md) — release history.
- [CONTRIBUTING.md](CONTRIBUTING.md) — development setup and guidelines.
- [SECURITY.md](SECURITY.md) — how to report vulnerabilities privately.
- [docs/publishing.md](docs/publishing.md) / [docs/publishing.tr.md](docs/publishing.tr.md) — publishing steps for GitHub and AMO.
- [docs/amo-listing.md](docs/amo-listing.md) — copy-paste AMO listing kit.

## Known limitations

- **Separate audio is merged for MPEG-TS only**: HLS variants with muxed audio work everywhere; video-only TS variants plus `#EXT-X-MEDIA:TYPE=AUDIO` audio TS renditions are combined into one `.ts` program by the built-in muxer. Separate audio in fMP4 streams (`.m4s`) would need a full MP4 muxer and is refused with an "unsupported" error; DASH streams are not downloaded at all.
- **HLS output containers**: MPEG-TS playlists are saved as `.ts` (not `.mp4`); fMP4 playlists (`EXT-X-MAP` / `.m4s` segments) are saved as `.mp4`. Both are standard and play in VLC, mpv, ffmpeg and most players; some basic players only accept `.mp4` with H.264/AAC.
- **Large HLS and MP4 streams** are assembled in the background page memory before saving. Very long videos may use a lot of RAM or fail on low-memory systems. High-resolution YouTube WebM streams use Blob-batched downloads and an asynchronous Blob-slice muxer to reduce peak RAM, but the final file still has to be written and very long recordings can be slow or storage-heavy.
- **DRM is refused by design** (Widevine, PlayReady, FairPlay, SAMPLE-AES, etc.). EME-protected `<video>` elements are skipped.
- **Live HLS streams** (without `#EXT-X-ENDLIST`) are not recorded.
- **Sites that require special headers or tokens**: the page or embed-frame URL is forwarded as `Referer` on the extension's own fetches, and cookie-based sessions are included. Other custom headers (`User-Agent`, `Origin`, custom tokens), short-lived signed URLs produced by obfuscated JavaScript, anti-automation/anti-debug checks, or playback URLs that are only resolved inside a proprietary player can still block detection or downloads. Direct downloads retry without the Referer header if Firefox rejects it; there is no header spoofing beyond the page/frame Referer.
- **YouTube limitations**: live broadcasts are not recorded; DRM-protected, age-restricted, region-locked, members-only or bot-checked videos are refused with a message. Video quality depends on the streams YouTube returns to the public player clients: the primary `IOS_PRODUCER` client supplies H.264/AAC MP4 up to 1080p, and VP9/AV1 + Opus WebM for 1440p/4K/8K or WebM-only resolutions is added when the legacy client still returns usable WebM streams (VP9 is preferred over AV1 at the same height/fps; MP4 is kept when both exist at the same resolution). When the legacy client is refused, only the MP4 formats up to 1080p are listed. Raw chunks are never saved as standalone files. If YouTube changes its player API or begins requiring signature deciphering/PO tokens for a video, that video may be reported as unavailable or limited to MP4; no signature bypass is included. MP4 adaptive streams are assembled in memory; WebM streams use bounded Blob batches and async Blob muxing to lower peak RAM, but very large files still consume memory/storage.
- **Sites using proprietary players, obfuscated manifests or signature deciphering** are not supported beyond the YouTube player flow described above. The extension does not attempt to bypass such protections, and "works everywhere" is not guaranteed: pages whose streams never reach the browser as a fetchable URL, or that actively block automated/extension requests, cannot be supported.
- **Firefox for Android** is not a target (desktop Firefox 142+ is required by `data_collection_permissions`).

## Legal and responsible use

MediaHarbor is intended for downloading content you own or have permission to save (your own uploads, public-domain/CC media, content whose license or terms allow it). You are responsible for complying with copyright law and with the terms of service of the sites you visit. The extension deliberately contains no DRM circumvention and no site-specific bypass logic.

## License

MIT — see [LICENSE](LICENSE). You are free to fork, rebrand and publish your own version; see [PRIVACY.md](PRIVACY.md), [CHANGELOG.md](CHANGELOG.md) and [CONTRIBUTING.md](CONTRIBUTING.md) for the release and contribution workflow.

## Türkçe

MediaHarbor, web sayfalarındaki video, ses dosyaları, HLS yayınları ve YouTube videolarını algılayan ve tarayıcınızda yerel olarak indiren ücretsiz, açık kaynaklı bir Firefox eklentisidir. Kalite seçimi, AES-128 şifreli HLS desteği, sessiz bozuk parçalar yerine gerçek video dosyası indiren YouTube desteği ve indirme yöneticisi içerir. DRM korumalı yayınlar ve canlı yayınlar reddedilir; hiçbir veri toplanmaz.

- YouTube videoları artık gerçek video biçiminde indirilir: 360p MP4 (ses + görüntü) doğrudan kaydedilir; 480p/720p/1080p H.264 video ve AAC ses akışları indirilip tarayıcıda tek `.mp4` dosyasında birleştirilir. Birincil `IOS_PRODUCER` istemcisi güvenilir MP4 akışlarını sağlar; eski istemci hâlâ kullanılabilir WebM döndürdüğünde 1440p/4K/8K ya da aynı çözünürlükte MP4 eşleşmesi olmayan videolar için VP9 (tercih edilir) veya AV1 video + Opus ses içeren WebM akışları da eklenir. Bu akışlar sınırlı boyutlu Blob grupları hâlinde alınıp `lib/webm.js` içindeki eşzamansız Blob birleştiriciyle tek `.webm` dosyasına dönüştürülür. Aynı çözünürlükte hem MP4 hem WebM varsa daha geniş oynatıcı uyumluluğu için MP4 tercih edilir. Ham `googlevideo` parçaları listelenmez; canlı, DRM'li veya erişilemeyen videolar bozuk dosya kaydetmek yerine açık bir mesajla reddedilir.
- 1.0.6 ile birlikte: YouTube uyarlanabilir MP4 indirmeleri artık parçalı (fMP4) yerine tek parça, standart (faststart) bir `.mp4` olarak birleştirilir; böylece VLC gibi oynatıcılarda ses kesilmesi ve görüntü bozulması yaşanmaz.
- 1.0.1 ile birlikte: sayfa/iframe URL'si eklentinin kendi isteklerinde `Referer` olarak gönderilir; tüm çerçevelerde ve açık shadow DOM'larda algılama yapılır; `.txt` gibi yanıltıcı adreslerdeki HLS/DASH listeleri içerikten tanınır; ayrı ses parçaları (`#EXT-X-MEDIA:TYPE=AUDIO`, MPEG-TS) video ile tek dosyada birleştirilir.
- Kurulum (AMO): <https://addons.mozilla.org/firefox/addon/mediaharbor-video-downloader/>
- Türkçe yayınlama adımları: [docs/publishing.tr.md](docs/publishing.tr.md)
- Türkçe arayüz ekran görüntüsü: [docs/screenshots/04-popup-turkish.png](docs/screenshots/04-popup-turkish.png)
- Mağaza metinleri (EN + TR): [docs/amo-listing.md](docs/amo-listing.md)
