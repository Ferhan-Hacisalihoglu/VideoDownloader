# Publishing checklist (GitHub + addons.mozilla.org)

Everything in the repository is already prepared for publication. This guide lists the steps that need **your accounts** (GitHub and addons.mozilla.org) and how the automation behaves.

> The links below assume the repository will be **`https://github.com/Ferhan-Hacisalihoglu/VideoDownloader`**. If you choose a different owner or repository name, search and replace `Ferhan-Hacisalihoglu/VideoDownloader` in `README.md`, `package.json`, `manifest.json`, `PRIVACY.md`, `docs/` and `.github/` before pushing.

## What is already done

- **Manifest**: final add-on ID `mediaharbor@users.noreply.github.com`, Firefox 142+, Manifest V3, `data_collection_permissions.required = ["none"]`, homepage and developer info.
- **Icons** (`icons/`), English and Turkish locales, tests, linter setup.
- **Listing assets**: three AMO screenshots at 1280×800 (`docs/screenshots/01-…03`), a Turkish screenshot and a 1280×640 GitHub social preview (`docs/social-preview.png`). All are rendered from the real UI by `scripts/make-screenshots.mjs`.
- **Listing copy**: `docs/amo-listing.md` — name, summaries, full descriptions (EN + TR), categories, tags, URLs, permission justifications and reviewer notes.
- **GitHub extras**: issue forms, pull request template, `SECURITY.md`, `PRIVACY.md`, `CONTRIBUTING.md`, `CHANGELOG.md`, MIT `LICENSE`.
- **CI workflow** (`.github/workflows/build.yml`):
  - every push / PR: `npm test`, `npm run lint`, `npm run build`, zip uploaded as the `mediaharbor-package` artifact;
  - version tags `v*`: additionally submits the new version to AMO (only when secrets are set, the add-on exists and the version is not on AMO yet) and creates a GitHub Release with the built zip attached.

---

## 1. Push the repository to GitHub

Create an empty repository named **`VideoDownloader`** at <https://github.com/new> (no README, no `.gitignore`, no license — the local repository already has them). Then, in this folder:

```bash
git remote add origin https://github.com/Ferhan-Hacisalihoglu/VideoDownloader.git
git push -u origin main
```

Then configure the repository page:

1. **About** (gear icon next to the repo description):
   - Description: `Free, open-source Firefox extension that detects and downloads videos, audio and HLS streams locally in the browser.`
   - Website: the AMO listing URL once approved (step 3).
   - Topics: `firefox-extension`, `firefox-addon`, `video-downloader`, `hls-downloader`, `m3u8`, `audio-downloader`, `webextension`, `manifest-v3`, `open-source`, `privacy`.
2. **Social preview**: *Settings → General → Social preview → Edit* → upload `docs/social-preview.png`.
3. **Security**: *Settings → Code security → Private vulnerability reporting* → enable it (so `SECURITY.md` works).
4. **Actions**: open the *Actions* tab and check that the `Build` workflow is green.

## 2. First AMO submission (one time, through the website)

The AMO signing API can only submit **new versions of an add-on that already exists**. The very first version is therefore uploaded once through the AMO developer hub; after that, releases can be submitted automatically (step 4).

```bash
npm ci
npm test
npm run lint
npm run build        # -> web-ext-artifacts/mediaharbor-1.0.1.zip
```

1. Sign in at <https://addons.mozilla.org/developers/> and choose **Submit a New Add-on**.
2. Select **On this site** and upload `web-ext-artifacts/mediaharbor-1.0.1.zip`.
3. Choose the channel:
   - **Listed** — public in Firefox Add-ons after review (recommended).
   - **Unlisted** — signed XPI for self-distribution; you can still request listing later.
4. Fill in the form using `docs/amo-listing.md`:
   - name, summary and description (English; add the Turkish versions if the form offers translations),
   - category **Download Management**, secondary **Photos, Music & Videos**,
   - tags,
   - license **MIT**,
   - privacy policy: link to `PRIVACY.md` and/or paste its text,
   - homepage and support URL (GitHub repo / issues),
   - screenshots `01-popup-downloads.png`, `02-safe-by-design.png`, `03-settings.png` in that order,
   - **Notes to reviewer**: paste the reviewer notes from `docs/amo-listing.md`.
5. Submit for review.
   - **Listed**: review can take from a few hours to several days. You will receive an email when it is approved or if the reviewer has questions.
   - **Unlisted**: usually signed automatically within a few minutes.
   - Source code upload is **not** required: the package is unminified and identical to the repository. If a reviewer asks, link to the GitHub tag `v1.0.1`.
   - The data-collection consent is generated from the manifest declaration (`none`); choose the "no data collected" options.

> **Tip:** Push the `v1.0.1` tag (step 4) *before or after* submitting. If the add-on or the version is not on AMO yet, the signing job skips with a notice and still creates the GitHub Release, so there is no duplicate submission.

## 3. After approval

1. Copy the public listing URL from the AMO developer hub, e.g. `https://addons.mozilla.org/firefox/addon/mediaharbor-video-downloader/` (the real slug is shown in AMO).
2. Add the install badge at the top of `README.md`, right below the existing badges:

   ```md
   [![Install from Firefox Add-ons](https://img.shields.io/badge/Firefox%20Add--ons-Install%20MediaHarbor-ff7139?logo=firefoxbrowser&logoColor=white)](https://addons.mozilla.org/firefox/addon/<slug>/)
   ```

3. Add the same URL to the GitHub **About → Website** field and to the "At a glance" table in `docs/amo-listing.md`.

## 4. Enable automated AMO updates (optional, recommended)

1. Create API keys at <https://addons.mozilla.org/developers/addon/api/key/>. The **JWT issuer** looks like `user:12345:67`.
2. In GitHub: *Settings → Secrets and variables → Actions → New repository secret*:
   - `AMO_JWT_ISSUER` — the JWT issuer;
   - `AMO_JWT_SECRET` — the JWT secret.
3. Optional smoke test: *Actions → Build → Run workflow* and pick **unlisted** (or **listed**). The workflow skips signing when the add-on/version is already on AMO or the secrets are missing, and reports why in the job summary.

## 5. Release a new version

1. Bump `version` in **both** `manifest.json` and `package.json` (same number), run `npm install --package-lock-only` if needed, and update `CHANGELOG.md`.
2. Commit the changes to `main`.
3. Tag and push:

   ```bash
   git tag v1.0.1
   git push origin main v1.0.1
   ```

4. The workflow then:
   - runs tests, linter and build;
   - if the secrets are set, the add-on exists on AMO and the version is new, calls `web-ext sign --channel=listed --approval-timeout=0` — this **uploads the version for AMO review and returns immediately** (listed reviews take time; the signed add-on is delivered by AMO after approval);
   - creates a **GitHub Release** named after the tag with auto-generated notes and attaches the built `.zip` (and a signed `.xpi` if one was produced by a manual unlisted run).

If you prefer to upload each new version by hand on AMO, simply leave the two secrets unset: the signing job skips with a notice, and the GitHub Release with the zip is still created.

## How the signing job decides

| Situation | Result |
| --- | --- |
| Secrets not configured | Signing skipped (notice), GitHub Release still created |
| Add-on ID not on AMO yet (first submission) | Signing skipped (notice with instructions), GitHub Release still created |
| `manifest.json` version already on AMO for that channel (any status) | Signing skipped (notice), GitHub Release still created |
| New version, listed channel (tag push) | Version submitted for AMO review; job finishes without waiting |
| New version, unlisted channel (manual run) | Waits up to 15 minutes for the signed XPI and uploads it as the `mediaharbor-signed` artifact |

## Troubleshooting

- **`Submission failed` / 401 / 403**: re-check `AMO_JWT_ISSUER` (API key, not your email) and `AMO_JWT_SECRET`. Keys can be revoked/regenerated on the AMO API keys page; update the GitHub secrets afterwards.
- **The tag workflow has a red `sign` job**: open the job log. If it says the version is already on AMO, the skip logic did not detect an in-review submission; simply delete the failed run or ignore it — the GitHub Release is independent of signing.
- **GitHub Release was not created**: make sure the tag starts with `v` (e.g. `v1.0.1`) and the `test-build` job succeeded. You can always create the release manually and attach `web-ext-artifacts/mediaharbor-<version>.zip`.
- **AMO asks for changes to the first version**: edit the code, run `npm test`, `npm run lint`, `npm run build`, and upload a new build in the AMO developer hub (same version is fine before approval).
- **Changed the add-on ID by accident**: the ID in `manifest.json` is the permanent AMO identity. Changing it creates a different add-on; keep `mediaharbor@users.noreply.github.com`.
