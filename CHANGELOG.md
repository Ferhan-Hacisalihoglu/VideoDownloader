# Changelog

All notable changes to MediaHarbor are documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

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
