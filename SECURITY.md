# Security policy

## Supported versions

Only the latest released version of MediaHarbor (currently the 1.0.x series) receives security fixes. Please make sure you are testing with the latest version from addons.mozilla.org or the newest GitHub release before reporting an issue.

## Reporting a vulnerability

Please **do not** open a public issue for security problems.

Use GitHub's private vulnerability reporting:

1. Go to the repository's **Security** tab → **Advisories** → **Report a vulnerability**.
2. Describe the problem, including:
   - Firefox version and MediaHarbor version,
   - steps to reproduce,
   - impact (for example: data exposure, permission bypass, unexpected network request),
   - any proof-of-concept you can share safely.

You can expect an initial reply within a few days. If the report is accepted, a fix will be prepared and released through GitHub and addons.mozilla.org, and you will be credited unless you prefer otherwise.

Please do not attach copyrighted media, private URLs or DRM-protected stream details.

## Scope

**In scope:** the extension code in this repository — `background.js`, `content.js`, `popup/`, `options/`, `lib/`, `manifest.json` — including permission handling, data handling, message validation and the build/packaging configuration.

**Out of scope:**

- Requests to bypass DRM, record live streams or defeat site-specific protections. These are refused by design.
- Vulnerabilities in the websites you visit or in Firefox itself (report those to the site owner or to Mozilla).
- Missing features or compatibility with individual streaming sites (open a regular issue instead).
