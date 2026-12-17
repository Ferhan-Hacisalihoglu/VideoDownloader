# Contributing to MediaHarbor

Thanks for your interest! Issues and pull requests are welcome.

## Development setup

```bash
npm install
npm test          # node --test (lib/util.js, lib/hls.js)
npm run lint      # web-ext lint
npm start         # run Firefox with the extension temporarily loaded
npm run build     # produce web-ext-artifacts/*.zip
npm run icons     # regenerate icons after editing scripts/make-icons.mjs
```

There is no bundler: the extension runs directly from the repository root. `lib/util.js` and `lib/hls.js` are classic scripts shared by the background page, popup, options page and Node tests (`require('../lib/...')`).

## Guidelines

- Keep the extension dependency-free at runtime. No remote code, no `eval`, no inline scripts.
- Do not add DRM circumvention, live-stream recording of protected services, or site-specific signature/obfuscation bypasses. DRM and live streams must remain refused.
- Build DOM with `createElement` / `textContent`; never inject page-controlled strings through `innerHTML`.
- Add strings to both `_locales/en/messages.json` and `_locales/tr/messages.json`.
- Add unit tests for new pure functions in `lib/`.
- Run `npm test` and `npm run lint` before opening a pull request; both must be clean.
- Bump `version` in `manifest.json`, update `CHANGELOG.md`, and keep `PRIVACY.md` accurate if behaviour changes.

## Reporting bugs

Please include Firefox version, steps to reproduce, the kind of media (direct file, HLS, DASH), and any relevant popup error message. Never attach copyrighted content or DRM-protected stream URLs.
