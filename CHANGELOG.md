# Changelog

All notable changes to MediaHarbor are documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [1.0.6] - 2026-12-31

### Fixed

- YouTube adaptive MP4 downloads (480p/720p/1080p H.264 + AAC) could play in VLC with sound only in part of the video and with visual corruption. The merged file was a fragmented MP4 whose `moof`/`mdat` layout VLC's fragmented demuxer ran behind the playback clock (logged `Fragment sequence discontinuity`, `STTS table of 0 entries`, hundreds of `buffer too late: dropped` audio buffers and `More than 100 late frames` video drops). `lib/mp4.js` now remuxes the two fMP4 inputs into one regular, non-fragmented faststart MP4: it reads every `moof`/`traf`/`tfhd`/`tfdt`/`trun` sample table, writes standard `stts`/`ctts`/`stss`/`stsc`/`stsz`/`stco` (or `co64` over 4 GB) boxes, preserves the codec boxes (`stsd`), rescales audio track/edit-list durations to the movie timescale, sets `mvhd.duration` to the longest track, and interleaves the media bytes by decode time in a single `mdat` after `moov`. Version 0/1 `mvhd`/`tkhd`/`mdhd`/`elst`/`tfdt`, numbered composition offsets (signed `ctts` v1), sample flags/sync samples and 32/64-bit `mdat` headers are supported; invalid or non-fragmented inputs are rejected. Verified on the reported video and two longer 1080p streams: ffmpeg decodes each file start to finish with exit 0, VLC 3.0.24 plays them without late/dropped buffers or frames, and VLC's decoded audio is identical to the 1.0.5 output.
- Background mux jobs now call `MHMP4.muxMp4Parts` instead of the fragmented muxer.

### Tests

- Reworked the synthetic fMP4 fixtures to carry complete `minf`/`stbl`/`trun` sample tables and replaced the fragmented-muxer tests with regular-MP4 muxer tests: faststart layout, interleaved media order, `stco` offsets, track ID renumbering, audio duration/edit-list rescaling, version 1 boxes, `ctts`/`stss`/sample flags, negative composition offsets, and invalid input rejection. 82 tests total.

## [1.0.5] - 2026-12-30

### Fixed

- YouTube muxed MP4 downloads could have missing/out-of-sync audio or fail in strict players because the merged audio track's `tkhd.duration` and `edts/elst` segment durations were left in the audio stream's movie timescale (for example 44100) inside a movie using the video timescale (for example 12800), so the container reported the audio track about 3.4x longer than the video. `lib/mp4.js` now rescales audio track/edit-list durations to the movie timescale, sets `mvhd.duration` to the longest track, and supports version 1 `mvhd`/`tkhd`/`elst` boxes.
- Incomplete YouTube video/audio fetches could be accepted silently when a connection ended early or delivered fewer bytes than announced, producing a truncated or broken file. `fetchStreamBytes` and `fetchStreamBlob` now verify the received byte count against `Content-Length`/the format's expected size and retry as a network error instead of saving incomplete data.
- Large MP4 downloads now preallocate the announced size directly (up to 1 GB) and avoid per-chunk duplicate copies; the Firefox MV3 background event page is kept alive while a job is downloading, merging or saving so long downloads do not lose their blob URL mid-save.

### Tests

- Added MP4 muxer tests for audio `tkhd`/`elst` timescale rescaling, `mvhd.duration`, and version 1 boxes; added a YouTube integration test that a truncated chunked stream fails without handing a file to the downloads API. 79 tests total.

## [1.0.4] - 2026-12-27

### Fixed

- YouTube 1080p (and other adaptive MP4) muxed downloads failed with `The server refused the request (HTTP error).` because the legacy `ANDROID_VR`/`IOS` InnerTube clients returned `googlevideo` URLs that answered `403 Forbidden` to full and larger range requests. The primary player client is now `IOS_PRODUCER`, which returns direct H.264/AAC MP4 URLs that remain downloadable (verified with the reported videos in Firefox), while `ANDROID_VR` is still queried only to enrich the list with optional WebM qualities when it succeeds and `IOS` remains a last-resort fallback. New `mergeYouTubeWebmFormats` keeps the reliable MP4 formats and adds only higher-resolution WebM formats not already covered.

### Tests

- Updated YouTube helper and background integration tests for the new client order, the reported scenario where legacy clients require sign-in while `IOS_PRODUCER` succeeds, WebM enrichment merging, and the three-client fallback chain.

## [1.0.3] - 2026-12-26

### Fixed

- YouTube video info and downloads failed in Firefox because the background `POST` to YouTube's InnerTube player API carried `Origin: moz-extension://...` and YouTube rejected it with `403 Forbidden`. The extension's own YouTube requests now rewrite that `Origin` to `https://www.youtube.com` via the existing blocking `webRequest.onBeforeSendHeaders` listener. Page requests and non-YouTube extension requests are left untouched.

### Tests

- Background tests now simulate Firefox's extension `Origin` on InnerTube requests and verify the rewrite; page requests and other origins keep their original headers.

## [1.0.2] - 2026-12-20

### Added

- **YouTube video downloads**: YouTube video pages (watch, Shorts, embed, `youtu.be`, mobile/music/live URLs) now produce a dedicated YouTube card with real video formats instead of broken audio/MP3 fragments.
  - Video details and formats are resolved at runtime from YouTube's public InnerTube player endpoint (ANDROID_VR client with an IOS fallback), directly from the browser; no remote code or project servers are involved.
  - Progressive 360p MP4 (video + audio in one file) downloads directly through Firefox's downloads API as a valid `.mp4` with sound.
  - Higher resolutions (480p/720p/1080p) download the adaptive H.264 video stream and AAC audio stream with progress and are muxed locally into one fragmented `.mp4` by the new pure-JS muxer (`lib/mp4.js`, `MHMP4`), which merges the tracks, renumbers track IDs, adds the audio `trex`, and interleaves fragments by decode time.
  - 1440p/4K/8K and other WebM-only resolutions are supported through adaptive VP9/AV1 video + Opus audio WebM streams, muxed locally into one playable `.webm` by the new pure-JS WebM muxer (`lib/webm.js`, `MHWebM`). VP9 is preferred over AV1 at the same height/fps, and MP4 is kept when both containers exist at the same resolution. WebM formats are labelled with their container and the popup shows container chips.
  - High-resolution WebM streams are downloaded in bounded Blob batches (`fetchStreamBlob`) and muxed asynchronously with Blob slices (`MHWebM.muxWebmBlobs`) to keep peak JS memory lower (with an in-memory fallback for unusual layouts).
  - Raw `googlevideo` and player-API responses are filtered out of the media list and popup payload (playback URLs stay in the background).
  - Live broadcasts, DRM-protected, age/region-restricted or otherwise unavailable videos are shown as errors and refused without saving a file. Live responses that expose only an HLS manifest are labelled live and refused.
  - YouTube detection also runs on tab updates and SPA navigation (resetting stale video items), and falls back to the popup's page URL hint when the tab state is empty.
- New pure YouTube helpers (`lib/youtube.js`, `MHYT`): URL/video-ID parsing, chunk-URL detection, InnerTube request builder, player-response parser (formats sorted best first, MP4 and WebM selection, size estimation for progressive streams, live/DRM detection).
- New pure fragmented MP4 helpers (`lib/mp4.js`, `MHMP4`): box parser and video+audio fMP4 muxer, unit-tested with synthetic fixtures.
- New pure WebM/Matroska helpers (`lib/webm.js`, `MHWebM`): EBML parser, sync video+audio WebM muxer and async Blob-slice muxer, unit-tested with synthetic fixtures.
- Popup: YouTube badge/card, quality selector with size labels, container chips, loading/error notes and download progress for muxed YouTube jobs; new localized strings in English and Turkish (`youtubeLoadingInfo`, `youtubeLoadError`, `youtubeUnavailableInfo`, `jobDownloadingPercent`, `jobErrorUnavailable`, `jobErrorNotReady`).
- Docs: `README.md`, `PRIVACY.md` and `docs/amo-listing.md` now document YouTube support, limitations and the local player-info request; project second brain added (`IKINCI_BEYIN.md`).

### Changed

- Download cancellation now also cancels a direct YouTube download that was handed to Firefox's download manager.
- Extension description in both locales mentions YouTube videos.
- Redesigned the popup and settings interface: warm neutral surfaces with a cobalt accent, clearer typographic hierarchy, flat hairline cards instead of stacked shadow boxes, restrained status badges and metadata chips, custom toggle switches on the settings page, and refreshed store screenshots/social preview. Version bumped to `1.0.2` so it can be uploaded to AMO without colliding with the existing `1.0.1`.

### Tests

- New `tests/mp4.test.cjs` (box parser, track merging, track-ID/mvhd/trex/tfhd/mfhd patching, fragment interleaving, invalid inputs), `tests/youtube.test.cjs` (URL parsing, chunk filtering, request builder, format parsing, MP4/WebM selection, live/DRM/unavailable handling) and `tests/webm.test.cjs` (cluster interleaving, track renumbering, BlockGroup handling, sync/async byte equality, non-zero Blob slices, malformed inputs).
- YouTube integration tests in `tests/background.test.cjs` (page/network detection, chunk filtering, sanitized popup payload, direct 360p download, muxed 1080p download with blob validation, 4K WebM VP9+Opus download and mux validation, live refusal including live HLS manifests, IOS fallback, SPA navigation, popup pageUrl hint) — 74 tests total.

## [1.0.1] - 2026-12-17

### Added

- **Page Referer forwarding for extension fetches**: a blocking `webRequest.onBeforeSendHeaders` listener (`webRequestBlocking` permission) attaches the page or embed-frame URL as `Referer` to playlist, key, segment and probe requests initiated by the extension itself, so CDNs with hotlink protection work. Web page requests are never modified.
- **All-frame and shadow DOM detection**: the content script now runs in every frame (`all_frames`, `match_about_blank`), traverses open shadow roots even when light-DOM media exists, and reports the frame URL separately. Only the top frame sets the tab title/URL; iframe unloads and back/forward-cache `pagehide` events no longer reset the tab. Each detected item keeps the URL of the frame it came from so direct downloads use the correct Referer.
- **Playlist sniffing**: playlists served with misleading headers (`text/plain`, `application/octet-stream`, no content type) on playlist-like URLs or extension-less XHR requests are recognised by inspecting their first bytes (`#EXTM3U` for HLS, `<MPD` for DASH), with per-tab deduplication and a bounded probe budget.
- **Separate audio renditions in HLS**: `#EXT-X-MEDIA:TYPE=AUDIO` renditions are parsed and the default rendition of the selected variant's `AUDIO` group is downloaded together with the video variant. New pure MPEG-TS muxer (`lib/ts.js`, `MHTS`) combines video-only and audio-only transport streams into one single-program TS: rebuilt PAT/PMT with MPEG-2 CRC, colliding PIDs remapped, PES packets interleaved by DTS/PTS including 33-bit timestamp wrap-around, and language descriptors preserved. fMP4 streams with separate audio are refused with a clear "unsupported" error instead of saving a silent or broken file.
- **Extension-less XHR/fetch media**: media responses without a file extension are listed as direct files when a substantial progressive resource is fetched (large advertised size, or a large range chunk of a large resource). Tiny fragments, `video/mp2t` / `video/iso.segment` content types and segment-looking URLs stay ignored.
- `Range`/`206` responses with a media content type and a large total size are accepted as direct downloads even when the URL has a media-looking path.

### Fixed

- Removing child variant/audio playlist entries after a master playlist is enriched now persists and refreshes the media list.
- Direct media item `pageUrl` is no longer overwritten by later network metadata, preserving the correct Referer.

### Tests

- New MPEG-TS muxer unit tests (synthetic TS fixtures, CRC check value, PID remapping, timestamp interleaving, wrap-around, PAT/PMT repetition, invalid input).
- Integration tests for playlist sniffing, Referer injection and request filtering, separate-audio download + mux end-to-end, extension-less XHR media detection, non-playlist text rejection, iframe/top-frame handling, back/forward-cache unload and unsupported split-audio fMP4 (51 tests total).

## [1.0.0] - 2026-12-17

### Added

- Initial public release, built from scratch for Firefox (Manifest V3 event page, Firefox 142+).
- Detection of `<video>`/`<audio>` sources, direct media files, HLS playlists and DASH manifests.
- HLS master playlist parsing with quality selection (resolution and bandwidth, best first).
- Built-in HLS downloader: parallel segment fetching, progress reporting, cancel, MPEG-TS and fMP4 output, `EXT-X-BYTERANGE` and `EXT-X-MAP` support, AES-128 decryption via WebCrypto.
- Refusal of DRM-protected streams (`SAMPLE-AES`, non-identity `KEYFORMAT`, EME players) and live HLS streams.
- Direct downloads via the Firefox downloads API with safe filenames, duplicate handling, Referer fallback and "always ask where to save" option.
- Popup UI with live updates, per-tab badge, download manager, copy URL, clear list and refresh.
- Options page: show/hide audio, minimum file size filter, save-as dialog.
- English and Turkish localization.
- Generated PNG icons, unit tests for playlist parsing and helpers, background integration tests (mocked WebExtension API + local HLS/AES-128 test server), localization checks, `web-ext` lint/build setup and GitHub Actions workflow.
- Store and community assets: 1280×800 listing screenshots and a GitHub social preview rendered from the real popup/settings UI (`npm run screenshots`), AMO listing kit with English and Turkish copy (`docs/amo-listing.md`), publishing checklists (`docs/publishing.md`, `docs/publishing.tr.md`), issue forms, pull request template and security policy.
- Manifest metadata: `homepage_url` and `developer`.
- CI: version tags create a GitHub Release with the packaged zip and submit new versions to AMO when the add-on exists and the version is not already listed; manual runs can sign unlisted builds.
