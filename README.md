# MediaHarbor – Video Downloader

[![Build](https://github.com/Ferhan-Hacisalihoglu/VideoDownloader/actions/workflows/build.yml/badge.svg)](https://github.com/Ferhan-Hacisalihoglu/VideoDownloader/actions/workflows/build.yml)
[![Install from Firefox Add-ons](https://img.shields.io/badge/Firefox%20Add--ons-Install%20MediaHarbor-ff7139?logo=firefoxbrowser&logoColor=white)](https://addons.mozilla.org/firefox/addon/mediaharbor-video-downloader/)
[![License: MIT](https://img.shields.io/badge/license-MIT-0f9d6b.svg)](LICENSE)
![Firefox 142+](https://img.shields.io/badge/Firefox-142%2B-ff7139)
![Manifest V3](https://img.shields.io/badge/manifest-V3-4f46e5)
![Data collection: none](https://img.shields.io/badge/data%20collection-none-0f9d6b)

![MediaHarbor – Video Downloader for Firefox](docs/social-preview.png)

MediaHarbor is a free, open-source Firefox extension that detects videos, audio files and HLS streams on web pages and saves them to your computer. All detection, downloading, decryption (AES-128) and segment merging happen locally in your browser — there are no remote servers, no accounts and no tracking.

It is built independently from scratch with plain JavaScript (no build step, no runtime dependencies) and is packaged for GitHub and [addons.mozilla.org (AMO)](https://addons.mozilla.org/).

> [!NOTE]
> MediaHarbor is an original project and is **not affiliated with, endorsed by, or derived from** Video DownloadHelper or any other commercial extension. It does **not** bypass DRM. Streams protected by Widevine, PlayReady, FairPlay, SAMPLE-AES or similar technologies are detected and refused.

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
- **Quality selection** for HLS master playlists (resolution / bitrate list, best first).
- **HLS downloader built in**
  - Fetches media segments with a small worker pool, shows segment progress, and merges them into a single `.ts` (MPEG-TS) or `.mp4` (fMP4) file.
  - Supports AES-128 encrypted HLS (`#EXT-X-KEY:METHOD=AES-128`) using WebCrypto.
  - Supports separate audio renditions (`#EXT-X-MEDIA:TYPE=AUDIO`): the default audio track of the selected variant's `AUDIO` group is downloaded and muxed with the video track into one MPEG-TS program.
  - Refuses live streams (no `#EXT-X-ENDLIST`) and DRM schemes (`SAMPLE-AES`, non-identity `KEYFORMAT`, etc.).
  - Supports `#EXT-X-BYTERANGE` and `#EXT-X-MAP` init segments.
  - Forwards the page or embed-frame URL as `Referer` on its own playlist, key, segment and probe requests, so CDNs with hotlink protection work.
- **One-click direct downloads** through the Firefox downloads API, with page title, resolution and correct extension in the filename, duplicate-name handling, optional "save as" dialog and the frame URL as Referer header.
- **Download manager** inside the popup: progress, cancel active HLS jobs, dismiss finished ones. Jobs keep running if the popup is closed.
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
| `_locales/` | English and Turkish strings. |
| `icons/` | PNG icons generated by `scripts/make-icons.mjs`. |
| `scripts/` | Tooling: icon generator and screenshot generator (not part of the packaged extension). |

Permissions used:

- `downloads` — save files through Firefox's download manager.
- `storage` — remember settings and the per-tab media list across event page suspensions (`storage.session`).
- `webRequest` — read response headers to detect media/playlist URLs.
- `webRequestBlocking` — used only by an `onBeforeSendHeaders` listener that adds the page/embed-frame URL as `Referer` to fetch requests started by the extension itself (playlist/segment/key downloads), because many CDNs reject requests without it. Requests coming from web pages are never modified or blocked.
- `<all_urls>` host permission — needed to detect media on any site, to run the content script in pages and their iframes, and to fetch playlists/segments for HLS downloads.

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

`npm test` covers the pure helpers, the M3U8 parser and the MPEG-TS muxer, localization completeness, and an integration suite that runs `background.js` against a mocked WebExtension API and a local HTTP server serving HLS playlists (including an AES-128 encrypted stream, byte-range and fMP4 playlists, a DRM-flagged stream, a mislabeled `.txt` playlist behind a Referer check with separate audio tracks that are muxed, and iframe/Referer handling).

Or load it manually: open `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on…** → select `manifest.json`.

The add-on ID `mediaharbor@users.noreply.github.com` in `manifest.json` is the permanent AMO identity. Do not change it after the first submission — changing the ID creates a different add-on.

## Manual testing checklist

1. Open a page with an HTML5 video (for example `https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4`) and start playback. The toolbar icon shows a badge; the popup lists the file with resolution/size and **Download** saves it.
2. Open the hls.js demo page (`https://hlsjs.video-dev.org/demo/`) with a public HLS test stream such as `https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8`. The popup lists the master playlist, lets you pick a quality, and downloads a `.ts` file (playable in VLC, mpv, ffmpeg, and most modern players). For an fMP4 stream the result is `.mp4`.
3. Start an HLS job and close the popup: reopening it should still show progress.
4. Open a DRM-protected page (e.g. a subscription streaming service): the stream is either not listed or marked **DRM** with the download button hidden.
5. Change settings in the options page and verify the popup respects them.

## Build and publish

```bash
npm run build                  # creates web-ext-artifacts/mediaharbor-1.0.1.zip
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
- **Large HLS streams** are assembled in the background page memory before saving. Very long videos may use a lot of RAM or fail on low-memory systems.
- **DRM is refused by design** (Widevine, PlayReady, FairPlay, SAMPLE-AES, etc.). EME-protected `<video>` elements are skipped.
- **Live HLS streams** (without `#EXT-X-ENDLIST`) are not recorded.
- **Sites that require special headers or tokens**: the page or embed-frame URL is forwarded as `Referer` on the extension's own fetches, and cookie-based sessions are included. Other custom headers (`User-Agent`, `Origin`, custom tokens), short-lived signed URLs produced by obfuscated JavaScript, anti-automation/anti-debug checks, or playback URLs that are only resolved inside a proprietary player can still block detection or downloads. Direct downloads retry without the Referer header if Firefox rejects it; there is no header spoofing beyond the page/frame Referer.
- **Sites using proprietary players, obfuscated manifests or signature deciphering** (for example YouTube) are not specifically supported. The extension does not attempt to bypass such protections, and "works everywhere" is not guaranteed: pages whose streams never reach the browser as a fetchable URL, or that actively block automated/extension requests, cannot be supported.
- **Firefox for Android** is not a target (desktop Firefox 142+ is required by `data_collection_permissions`).

## Legal and responsible use

MediaHarbor is intended for downloading content you own or have permission to save (your own uploads, public-domain/CC media, content whose license or terms allow it). You are responsible for complying with copyright law and with the terms of service of the sites you visit. The extension deliberately contains no DRM circumvention and no site-specific bypass logic.

## License

MIT — see [LICENSE](LICENSE). You are free to fork, rebrand and publish your own version; see [PRIVACY.md](PRIVACY.md), [CHANGELOG.md](CHANGELOG.md) and [CONTRIBUTING.md](CONTRIBUTING.md) for the release and contribution workflow.

## Türkçe

MediaHarbor, web sayfalarındaki video, ses dosyaları ve HLS yayınlarını algılayan ve tarayıcınızda yerel olarak indiren ücretsiz, açık kaynaklı bir Firefox eklentisidir. Kalite seçimi, AES-128 şifreli HLS desteği ve indirme yöneticisi içerir. DRM korumalı yayınlar ve canlı yayınlar reddedilir; hiçbir veri toplanmaz.

- 1.0.1 ile birlikte: sayfa/iframe URL'si eklentinin kendi isteklerinde `Referer` olarak gönderilir; tüm çerçevelerde ve açık shadow DOM'larda algılama yapılır; `.txt` gibi yanıltıcı adreslerdeki HLS/DASH listeleri içerikten tanınır; ayrı ses parçaları (`#EXT-X-MEDIA:TYPE=AUDIO`, MPEG-TS) video ile tek dosyada birleştirilir. DRM'li, canlı ve bot/anti-debug korumalı yayınlar desteklenmez.
- Kurulum (AMO): <https://addons.mozilla.org/firefox/addon/mediaharbor-video-downloader/>
- Türkçe yayınlama adımları: [docs/publishing.tr.md](docs/publishing.tr.md)
- Türkçe arayüz ekran görüntüsü: [docs/screenshots/04-popup-turkish.png](docs/screenshots/04-popup-turkish.png)
- Mağaza metinleri (EN + TR): [docs/amo-listing.md](docs/amo-listing.md)
