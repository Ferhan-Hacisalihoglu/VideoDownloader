# Contributing to MediaHarbor

Thanks for your interest! Issues and pull requests are welcome. Please use the issue forms, and read [SECURITY.md](SECURITY.md) before reporting a vulnerability (do not open a public issue for security problems).

## Development setup

```bash
npm install
npm test            # node --test: unit tests, background integration tests, localization checks
npm run lint        # web-ext lint
npm start           # run Firefox with the extension temporarily loaded
npm run build       # produce web-ext-artifacts/mediaharbor-<version>.zip
npm run icons       # regenerate icons after editing scripts/make-icons.mjs
npm run screenshots # regenerate docs/screenshots and docs/social-preview.png (needs Firefox 142+)
```

There is no bundler: the extension runs directly from the repository root. `lib/util.js` and `lib/hls.js` are classic scripts shared by the background page, popup, options page and Node tests (`require('../lib/...')`).

`npm run screenshots` looks for Firefox in the default install location; set `FIREFOX_BIN=/path/to/firefox` if it is installed elsewhere. The screenshots are built from the real popup/options UI with fictional demo data — update the demo data in `scripts/make-screenshots.mjs` when the UI changes.

## Tests

- `tests/util.test.cjs` — URL classification, filename building, formatting and settings helpers.
- `tests/hls.test.cjs` — M3U8 parser: master and media playlists, keys/IVs, byte ranges, fMP4, DRM and live detection.
- `tests/background.test.cjs` — loads `background.js` with a mocked `browser` API and a local HTTP server to test detection, HLS downloading (AES-128, byte ranges, fMP4), cancellation, DRM/live refusal, settings and message validation.
- `tests/locales.test.cjs` — both locales contain the same keys with valid placeholders; every UI key and manifest-referenced file exists.

Please add or update tests for your change and run `npm test` and `npm run lint` before opening a pull request.

## Guidelines

- Keep the extension dependency-free at runtime. No remote code, no `eval`, no inline scripts.
- Do not add DRM circumvention, live-stream recording of protected services, or site-specific signature/obfuscation bypasses. DRM and live streams must remain refused.
- Build DOM with `createElement` / `textContent`; never inject page-controlled strings through `innerHTML`.
- Add strings to both `_locales/en/messages.json` and `_locales/tr/messages.json`.
- Keep `PRIVACY.md` accurate if behaviour or permissions change, and keep the manifest's `data_collection_permissions` declaration truthful.
- Bump `version` in `manifest.json` and `package.json`, update `CHANGELOG.md`, and regenerate screenshots with `npm run screenshots` if the UI changed. The release process is described in [docs/publishing.md](docs/publishing.md).

## Reporting bugs

Please include Firefox version, MediaHarbor version, steps to reproduce, the kind of media (direct file, HLS, DASH), and any relevant popup error message. Never attach copyrighted content or DRM-protected stream URLs.
