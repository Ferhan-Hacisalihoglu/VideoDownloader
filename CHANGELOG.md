# Changelog

All notable changes to MediaHarbor are documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [1.0.0] – 2026-12-17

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
