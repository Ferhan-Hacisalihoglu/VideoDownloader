# MediaHarbor Privacy Policy

Last updated: 2026-12-20

MediaHarbor does not collect, store, transmit or sell any personal data.

## What the extension processes and where

- **Settings** (show audio files, minimum file size, always ask where to save) are stored locally in Firefox via `storage.local`. They never leave your device.
- **Detected media lists** are stored in memory and in Firefox's `storage.session` (in-memory session storage that is cleared when Firefox closes). They never leave your device.
- **Page media**: the content script runs in the page and its iframes and reads the `src` URL, resolution and duration of `<video>` / `<audio>` elements on pages you visit, only to show them in the popup.
- **Network requests**: to detect media, the extension reads response headers (content type, length, range) of media, XHR and "other" requests via `webRequest`. To show HLS playlist details, it fetches the detected playlist URL. When you start an HLS download, it fetches the playlist, segments, audio renditions and AES-128 keys from the same servers the page uses. On a YouTube video page, the extension sends the video ID of the page you are viewing to YouTube's public player endpoint (`youtube.com/youtubei/v1/player`) to list available formats and, when you start a download, fetches the selected video/audio streams (MP4 or WebM) directly from YouTube's servers. Downloaded streams are combined locally in memory or in browser-managed Blob storage; nothing is uploaded. For these extension-initiated fetches only, the URL of the page or embed frame where the media was found is sent as the HTTP `Referer` header (some media servers require it). Requests made by web pages themselves are never modified, blocked or redirected, and no other headers are changed.

All requests go directly from your browser to the servers hosting the media you chose to view or download. MediaHarbor operates no servers, uses no analytics, no crash reporting, no advertising and no remote code. No data is shared with the developer or any third party.

## Permissions explained

- `downloads` — save detected media to your computer through Firefox's download manager.
- `storage` — remember your settings and the current tab's detected media list.
- `webRequest` — observe response headers to detect media and playlist URLs.
- `webRequestBlocking` — attach the page/frame URL as `Referer` to the extension's own playlist/segment/key fetches; page requests are left untouched.
- `<all_urls>` — media can be hosted on any domain, the content script runs in pages and iframes on any site, HLS downloads must fetch playlists/segments from those domains, and YouTube downloads fetch player information and the selected video/audio streams from YouTube's servers.

## Data collection declaration

Firefox manifest: `browser_specific_settings.gecko.data_collection_permissions.required = ["none"]`. This accurately reflects the extension's behaviour: no data is collected or transmitted.

## Changes

Any change to this policy will be published in this repository and reflected in the extension's next release. Because the extension collects no data, no other notice is possible or necessary.

## Contact

Open an issue in the GitHub repository of this project: <https://github.com/Ferhan-Hacisalihoglu/VideoDownloader/issues>.

For security problems, please use GitHub's private vulnerability reporting as described in [SECURITY.md](SECURITY.md).
