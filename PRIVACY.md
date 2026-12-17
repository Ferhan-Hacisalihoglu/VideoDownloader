# MediaHarbor Privacy Policy

Last updated: 2026-12-17

MediaHarbor does not collect, store, transmit or sell any personal data.

## What the extension processes and where

- **Settings** (show audio files, minimum file size, always ask where to save) are stored locally in Firefox via `storage.local`. They never leave your device.
- **Detected media lists** are stored in memory and in Firefox's `storage.session` (in-memory session storage that is cleared when Firefox closes). They never leave your device.
- **Page media**: the content script reads the `src` URL, resolution and duration of `<video>` / `<audio>` elements on pages you visit, only to show them in the popup.
- **Network requests**: to detect media, the extension reads response headers (content type, length) of media, XHR and "other" requests via `webRequest`. It does not modify, block or redirect requests. To show HLS playlist details, it fetches the detected playlist URL. When you start an HLS download, it fetches the playlist, segments and AES-128 keys from the same servers the page uses.

All requests go directly from your browser to the servers hosting the media you chose to view or download. MediaHarbor operates no servers, uses no analytics, no crash reporting, no advertising and no remote code. No data is shared with the developer or any third party.

## Permissions explained

- `downloads` — save detected media to your computer through Firefox's download manager.
- `storage` — remember your settings and the current tab's detected media list.
- `webRequest` — observe response headers to detect media and playlist URLs.
- `<all_urls>` — media can be hosted on any domain, and HLS downloads must fetch playlists/segments from those domains.

## Data collection declaration

Firefox manifest: `browser_specific_settings.gecko.data_collection_permissions.required = ["none"]`. This accurately reflects the extension's behaviour: no data is collected or transmitted.

## Changes

Any change to this policy will be published in this repository and reflected in the extension's next release. Because the extension collects no data, no other notice is possible or necessary.

## Contact

Open an issue in the GitHub repository of this project: <https://github.com/Ferhan-Hacisalihoglu/VideoDownloader/issues>.

For security problems, please use GitHub's private vulnerability reporting as described in [SECURITY.md](SECURITY.md).
