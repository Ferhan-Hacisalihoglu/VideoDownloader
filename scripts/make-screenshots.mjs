#!/usr/bin/env node
/*
 * Regenerates the store / README screenshots from the real popup and options UI.
 *
 * Each screenshot is rendered by headless Firefox from the extension's own HTML,
 * CSS and JS, with a small mock `browser` API feeding realistic demo data. The
 * popup/options pages are then placed on a marketing canvas (1280x800 for AMO,
 * 1280x640 for the GitHub social preview).
 *
 * Usage:
 *   npm run screenshots               # uses an installed Firefox
 *   FIREFOX_BIN=/path/to/firefox npm run screenshots
 *
 * Requirements: Node 20+ and Firefox 142+ (headless screenshot support).
 * Everything is written to docs/screenshots/ and docs/social-preview.png.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'docs', 'screenshots');
const SOCIAL_OUT = path.join(ROOT, 'docs', 'social-preview.png');
const WORK = path.join(ROOT, '.screenshot-work');

const FIREFOX_PREFS = [
  'user_pref("layout.css.prefers-color-scheme.content-override", 1);',
  'user_pref("ui.systemUsesDarkTheme", 0);',
  'user_pref("browser.shell.checkDefaultBrowser", false);',
  'user_pref("browser.aboutwelcome.enabled", false);',
  'user_pref("datareporting.policy.dataSubmissionEnabled", false);',
  'user_pref("toolkit.telemetry.enabled", false);',
  'user_pref("app.update.auto", false);',
  'user_pref("browser.startup.homepage_override.mstone", "ignore");',
  '',
].join('\n');

/* ------------------------------------------------------------------ */
/* Firefox discovery and capture                                       */
/* ------------------------------------------------------------------ */

function findFirefox() {
  const candidates = [];
  if (process.env.FIREFOX_BIN) candidates.push(process.env.FIREFOX_BIN);
  if (process.platform === 'win32') {
    if (process.env.ProgramFiles) candidates.push(path.join(process.env.ProgramFiles, 'Mozilla Firefox', 'firefox.exe'));
    if (process.env['ProgramFiles(x86)']) candidates.push(path.join(process.env['ProgramFiles(x86)'], 'Mozilla Firefox', 'firefox.exe'));
    if (process.env.LOCALAPPDATA) candidates.push(path.join(process.env.LOCALAPPDATA, 'Mozilla Firefox', 'firefox.exe'));
  } else if (process.platform === 'darwin') {
    candidates.push('/Applications/Firefox.app/Contents/MacOS/firefox');
  } else {
    candidates.push('/usr/bin/firefox', '/usr/bin/firefox-esr', '/snap/bin/firefox');
  }
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  for (const name of ['firefox', 'firefox-esr']) {
    const probe = spawnSync(process.platform === 'win32' ? 'where' : 'which', [name], { encoding: 'utf8' });
    if (probe.status === 0) {
      const found = probe.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)[0];
      if (found) return found;
    }
  }
  throw new Error('Firefox was not found. Set FIREFOX_BIN to the Firefox executable (Firefox 142+).');
}

function capture(firefox, htmlPath, outPath, width, height) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'mh-shot-profile-'));
  try {
    fs.writeFileSync(path.join(profile, 'user.js'), FIREFOX_PREFS, 'utf8');
    fs.rmSync(outPath, { force: true });
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    const args = [
      '--headless',
      '--no-remote',
      '--profile',
      profile,
      '--screenshot',
      outPath,
      `--window-size=${width},${height}`,
      pathToFileURL(htmlPath).href,
    ];
    const res = spawnSync(firefox, args, {
      encoding: 'utf8',
      timeout: 120000,
      windowsHide: true,
      env: { ...process.env, MOZ_HEADLESS: '1' },
    });
    if (res.error) throw res.error;
    if (!fs.existsSync(outPath)) {
      throw new Error(`Firefox did not produce ${outPath}\n${res.stdout || ''}\n${res.stderr || ''}`);
    }
  } finally {
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
    } catch (e) {
      /* Firefox can hold profile files for a moment after exiting; the temp profile is harmless. */
    }
  }
}

/* ------------------------------------------------------------------ */
/* Demo data (fictional URLs and titles)                               */
/* ------------------------------------------------------------------ */

const EN = JSON.parse(fs.readFileSync(path.join(ROOT, '_locales', 'en', 'messages.json'), 'utf8'));
const TR = JSON.parse(fs.readFileSync(path.join(ROOT, '_locales', 'tr', 'messages.json'), 'utf8'));

function heroData(lang) {
  const tr = lang === 'tr';
  const tab = {
    id: 1,
    url: 'https://example.org/watch/aurora',
    title: tr ? 'Kuzey Işıkları – Demo Medya Sayfası' : 'Aurora – Demo Media Page',
  };
  return {
    lang,
    tab,
    items: [
      {
        id: 'i1',
        url: 'https://cdn.example.org/media/aurora-2160p.mp4',
        kind: 'direct',
        type: 'video',
        contentType: 'video/mp4',
        size: 192937984,
        resolution: 2160,
        duration: 134,
        title: tr ? 'Kuzey Işıkları – 4K Timelapse' : 'Aurora – 4K Timelapse',
        pageUrl: tab.url,
        hlsInfo: null,
      },
      {
        id: 'i2',
        url: 'https://stream.example.org/vod/keynote/master.m3u8',
        kind: 'hls',
        type: 'video',
        title: tr ? 'Ürün Lansmanı Konuşması' : 'Product Launch Keynote',
        pageUrl: tab.url,
        hlsInfo: {
          master: true,
          drm: false,
          live: false,
          variants: [
            { url: 'https://stream.example.org/vod/keynote/1080p.m3u8', label: '1920×1080 · 6.2 Mbps', height: 1080 },
            { url: 'https://stream.example.org/vod/keynote/720p.m3u8', label: '1280×720 · 3.0 Mbps', height: 720 },
            { url: 'https://stream.example.org/vod/keynote/480p.m3u8', label: '854×480 · 1.2 Mbps', height: 480 },
          ],
        },
      },
      {
        id: 'i3',
        url: 'https://stream.example.org/course/lesson-03/index.m3u8',
        kind: 'hls',
        type: 'video',
        title: tr ? 'Yemek Kursu – Ders 3' : 'Cooking Course – Lesson 3',
        duration: 1840,
        pageUrl: tab.url,
        hlsInfo: { master: false, drm: false, live: false, encrypted: true, fmp4: true, segments: 48 },
      },
    ],
    jobs: [
      {
        id: 'j1',
        tabId: 1,
        type: 'hls',
        state: 'downloading',
        done: 27,
        total: 48,
        title: tr ? 'Ürün Lansmanı Konuşması' : 'Product Launch Keynote',
        filename: '',
        resolution: 1080,
        error: '',
        createdAt: 2,
      },
      {
        id: 'j2',
        tabId: 1,
        type: 'direct',
        state: 'done',
        done: 0,
        total: 0,
        title: '',
        filename: (tr ? 'Kuzey Işıkları – 4K Timelapse' : 'Aurora – 4K Timelapse') + ' - 2160p.mp4',
        resolution: 2160,
        error: '',
        createdAt: 1,
      },
    ],
    settings: { showAudio: true, minSizeKB: 0, saveAs: false },
  };
}

function safetyData() {
  const tab = { id: 2, url: 'https://example.org/watch/streaming-demo', title: 'Streaming – Demo Media Page' };
  return {
    lang: 'en',
    tab,
    items: [
      {
        id: 's1',
        url: 'https://live.example.org/hls/news.m3u8',
        kind: 'hls',
        type: 'video',
        title: 'News Channel – Live Broadcast',
        pageUrl: tab.url,
        hlsInfo: { master: false, drm: false, live: true, segments: 5 },
      },
      {
        id: 's2',
        url: 'https://drm.example.org/vod/movie/master.m3u8',
        kind: 'hls',
        type: 'video',
        title: 'Subscription Movie Night',
        pageUrl: tab.url,
        hlsInfo: { master: true, drm: true, live: false, variants: [] },
      },
      {
        id: 's3',
        url: 'https://cdn.example.org/dash/manifest.mpd',
        kind: 'dash',
        type: 'video',
        title: 'Adaptive Stream (DASH)',
        pageUrl: tab.url,
        hlsInfo: null,
      },
    ],
    jobs: [],
    settings: { showAudio: true, minSizeKB: 0, saveAs: false },
  };
}

function socialData() {
  const tab = { id: 3, url: 'https://example.org/watch/aurora', title: 'Aurora – Demo Media Page' };
  return {
    lang: 'en',
    tab,
    items: [
      {
        id: 'i1',
        url: 'https://cdn.example.org/media/aurora-2160p.mp4',
        kind: 'direct',
        type: 'video',
        contentType: 'video/mp4',
        size: 192937984,
        resolution: 2160,
        duration: 134,
        title: 'Aurora – 4K Timelapse',
        pageUrl: tab.url,
        hlsInfo: null,
      },
      {
        id: 'i2',
        url: 'https://stream.example.org/vod/keynote/master.m3u8',
        kind: 'hls',
        type: 'video',
        title: 'Product Launch Keynote',
        pageUrl: tab.url,
        hlsInfo: {
          master: true,
          drm: false,
          live: false,
          variants: [
            { url: 'https://stream.example.org/vod/keynote/1080p.m3u8', label: '1920×1080 · 6.2 Mbps', height: 1080 },
            { url: 'https://stream.example.org/vod/keynote/720p.m3u8', label: '1280×720 · 3.0 Mbps', height: 720 },
            { url: 'https://stream.example.org/vod/keynote/480p.m3u8', label: '854×480 · 1.2 Mbps', height: 480 },
          ],
        },
      },
    ],
    jobs: [
      {
        id: 'j1',
        tabId: 3,
        type: 'hls',
        state: 'downloading',
        done: 27,
        total: 48,
        title: 'Product Launch Keynote',
        filename: '',
        resolution: 1080,
        error: '',
        createdAt: 2,
      },
    ],
    settings: { showAudio: true, minSizeKB: 0, saveAs: false },
  };
}

/* ------------------------------------------------------------------ */
/* Harness pages built from the extension's own files                  */
/* ------------------------------------------------------------------ */

function jsonForScript(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

function browserMock(data) {
  const locale = data.lang === 'tr' ? TR : EN;
  return `(() => {
  const locale = ${jsonForScript(locale)};
  const items = ${jsonForScript(data.items || [])};
  const jobs = ${jsonForScript(data.jobs || [])};
  const tab = ${jsonForScript(data.tab)};
  const settings = ${jsonForScript(data.settings || {})};
  function getMessage(key, subs) {
    const entry = locale[key];
    if (!entry) return '';
    return entry.message.replace(/\\$([A-Z0-9_]+)\\$/g, (all, name) => {
      const ph = entry.placeholders && entry.placeholders[name.toLowerCase()];
      if (!ph) return all;
      const ref = /^\\$(\\d+)$/.exec(ph.content);
      return ref && subs ? String(subs[Number(ref[1]) - 1] ?? '') : ph.content;
    });
  }
  const handlers = [];
  window.browser = {
    i18n: { getUILanguage: () => ${JSON.stringify(data.lang === 'tr' ? 'tr-TR' : 'en-US')}, getMessage },
    tabs: { query: async () => [tab] },
    runtime: {
      onMessage: { addListener: (fn) => handlers.push(fn) },
      sendMessage: async (msg) => {
        if (msg.type === 'getMedia') return { ok: true, items, title: tab.title, settings };
        if (msg.type === 'getJobs') return { ok: true, jobs };
        return { ok: true };
      },
      openOptionsPage: () => {},
    },
    storage: {
      local: {
        get: async (defaults) => ({ ...defaults, ...settings }),
        set: async () => {},
      },
    },
  };
})();`;
}

function popupHarness(name, data) {
  const source = fs.readFileSync(path.join(ROOT, 'popup', 'popup.html'), 'utf8');
  const html = source
    .replace(
      '<link rel="stylesheet" href="popup.css">',
      '<link rel="stylesheet" href="popup.css">\n  <style>html, body { max-height: none !important; overflow: visible !important; height: auto !important; }</style>'
    )
    .replace(
      '<script src="../lib/util.js"></script>',
      `<script>${browserMock(data)}</script>\n  <script src="../lib/util.js"></script>`
    );
  const file = path.join(WORK, 'popup', `shot-${name}.html`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, html, 'utf8');
  return file;
}

function optionsHarness(name, lang, settings) {
  const source = fs.readFileSync(path.join(ROOT, 'options', 'options.html'), 'utf8');
  const mock = browserMock({ lang, tab: { id: 0, url: '', title: '' }, items: [], jobs: [], settings });
  const html = source
    .replace(
      '<link rel="stylesheet" href="options.css">',
      '<link rel="stylesheet" href="options.css">\n  <style>* { transition: none !important; animation: none !important; }</style>'
    )
    .replace(
      '<script src="../lib/util.js"></script>',
      `<script>${mock}</script>\n  <script src="../lib/util.js"></script>`
    );
  const file = path.join(WORK, 'options', `shot-${name}.html`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, html, 'utf8');
  return file;
}

/* ------------------------------------------------------------------ */
/* Marketing canvases                                                  */
/* ------------------------------------------------------------------ */

const CHECK_SVG =
  '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><rect x="1" y="1" width="22" height="22" rx="6" fill="#e5ebfa"/><path d="M7.2 12.4l3.2 3.2 6.4-7.2" fill="none" stroke="#1d54d4" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const LOCK_SVG =
  '<svg viewBox="0 0 24 24" width="11" height="11" aria-hidden="true"><rect x="5" y="10.5" width="14" height="10" rx="2.5" fill="#8a8d84"/><path d="M8.2 10.5V7.8a3.8 3.8 0 017.6 0v2.7" fill="none" stroke="#8a8d84" stroke-width="2.2"/></svg>';

const BASE_CSS = `
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body { font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", "Helvetica Neue", Arial, sans-serif; color: #1d1f1c; -webkit-font-smoothing: antialiased; }
.scene { position: relative; overflow: hidden; display: flex; align-items: center; justify-content: space-between;
  background: linear-gradient(180deg, #f3f1ea 0%, #eceae2 100%); }
.scene::before { content: ""; position: absolute; inset: 0; pointer-events: none;
  background-image: linear-gradient(90deg, rgba(29, 31, 28, 0.055) 1px, transparent 1px); background-size: 72px 100%;
  -webkit-mask-image: linear-gradient(90deg, rgba(0,0,0,.75) 0%, rgba(0,0,0,0) 62%);
  mask-image: linear-gradient(90deg, rgba(0,0,0,.75) 0%, rgba(0,0,0,0) 62%); }
.scene.popup-shot { width: 1280px; height: 800px; padding: 0 62px 0 74px; gap: 34px; }
.scene.options-shot { width: 1280px; height: 800px; padding: 0 34px 0 62px; gap: 30px; }
.scene.social { width: 1280px; height: 640px; padding: 0 52px 0 66px; gap: 34px; }
.copy { position: relative; z-index: 1; flex: 0 0 auto; width: 612px; }
.options-shot .copy { width: 532px; }
.social .copy { width: 690px; }
.brand { display: flex; align-items: center; gap: 12px; margin-bottom: 30px; }
.brand img { width: 52px; height: 52px; border-radius: 12px; box-shadow: 0 12px 24px -14px rgba(29, 31, 28, 0.55); }
.brand-name { display: block; font-size: 21px; font-weight: 800; letter-spacing: -0.025em; line-height: 1.1; }
.brand-sub { display: block; margin-top: 3px; font-family: ui-monospace, "Cascadia Mono", Consolas, monospace; font-size: 10.5px; font-weight: 700; color: #1d54d4; letter-spacing: 0.12em; text-transform: uppercase; }
h1 { margin: 0 0 18px; font-size: 48px; line-height: 1.07; letter-spacing: -0.04em; font-weight: 800; }
.options-shot h1 { font-size: 44px; }
h1 .accent { color: #1d54d4; }
h1 .green { color: #167a55; }
.lead { margin: 0 0 25px; max-width: 565px; font-size: 17.5px; line-height: 1.5; color: #5c5f58; }
.options-shot .lead { font-size: 16.5px; }
.points { list-style: none; margin: 0 0 27px; padding: 0; display: flex; flex-direction: column; gap: 13px; }
.points li { display: flex; align-items: flex-start; gap: 11px; max-width: 580px; font-size: 15.5px; line-height: 1.42; font-weight: 500; color: #2a2c28; }
.options-shot .points li { font-size: 15px; }
.points svg { flex: 0 0 auto; margin-top: 1px; }
.foot { margin: 0; font-size: 12px; font-weight: 600; letter-spacing: 0.01em; color: #7d8077; }
.preview { position: relative; z-index: 1; flex: 0 0 auto; }
.browser { background: #fbfaf6; border: 1px solid #d5d0c4; border-radius: 12px; overflow: hidden;
  box-shadow: 0 34px 64px -34px rgba(29, 31, 28, 0.48), 0 10px 24px -16px rgba(29, 31, 28, 0.22); }
.chrome { height: 38px; display: flex; align-items: center; gap: 6px; padding: 0 13px; background: #e9e6dd; border-bottom: 1px solid #d9d5ca; }
.dot { flex: 0 0 auto; width: 8px; height: 8px; border-radius: 50%; background: #bfbbae; }
.urlbar { flex: 1 1 auto; min-width: 0; height: 24px; margin-left: 8px; padding: 0 9px; border: 1px solid #dcd8cd; border-radius: 5px; background: #fbfaf6;
  display: flex; align-items: center; gap: 6px; font-size: 11.5px; font-weight: 500; color: #62655e; white-space: nowrap; overflow: hidden; }
.urlbar svg { flex: 0 0 auto; }
iframe { display: block; border: 0; background: #f2f0e9; }
.social .brand { margin-bottom: 24px; }
.social .brand img { width: 58px; height: 58px; border-radius: 14px; }
.social .brand-name { font-size: 25px; }
.social h1 { margin-bottom: 14px; font-size: 62px; line-height: 1.04; }
.social .lead { margin-bottom: 24px; max-width: 620px; font-size: 19px; }
.pills { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 22px; }
.pill { display: inline-flex; align-items: center; padding: 5px 10px; border-radius: 4px; border: 1px solid rgba(29, 31, 28, 0.24); background: transparent;
  font-family: ui-monospace, "Cascadia Mono", Consolas, monospace; font-size: 11px; font-weight: 600; letter-spacing: 0.02em; color: #2a2c28; }
.pill.green { color: #167a55; border-color: rgba(22, 122, 85, 0.38); }
`;

function composite({ cls, iconHref, brandSub, heading, lead, points, foot, iframeSrc, frameWidth, iframeHeight, urlLabel, pills }) {
  const body = points ? `<ul class="points">${points.map((p) => `<li>${CHECK_SVG}<span>${p}</span></li>`).join('')}</ul>` : '';
  const pillRow = pills ? `<div class="pills">${pills.map((p) => `<span class="pill${p.green ? ' green' : ''}">${p.text}</span>`).join('')}</div>` : '';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<style>${BASE_CSS}</style>
</head>
<body>
<div class="scene ${cls}">
  <section class="copy">
    <div class="brand">
      <img src="${iconHref}" alt="">
      <div><span class="brand-name">MediaHarbor</span><span class="brand-sub">${brandSub}</span></div>
    </div>
    <h1>${heading}</h1>
    <p class="lead">${lead}</p>
    ${pillRow}
    ${body}
    <p class="foot">${foot}</p>
  </section>
  <section class="preview">
    <div class="browser">
      <div class="chrome">
        <span class="dot"></span><span class="dot"></span><span class="dot"></span>
        <div class="urlbar">${LOCK_SVG}<span>${urlLabel}</span></div>
      </div>
      <iframe src="${iframeSrc}" width="${frameWidth}" height="${iframeHeight}" scrolling="no"></iframe>
    </div>
  </section>
</div>
</body>
</html>`;
}

/* ------------------------------------------------------------------ */
/* Build all screenshots                                               */
/* ------------------------------------------------------------------ */

function copyTree() {
  fs.rmSync(WORK, { recursive: true, force: true });
  for (const rel of ['popup/popup.html', 'popup/popup.css', 'popup/popup.js', 'options/options.html', 'options/options.css', 'options/options.js', 'lib/util.js']) {
    const dest = path.join(WORK, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(ROOT, rel), dest);
  }
  fs.mkdirSync(path.join(WORK, 'icons'), { recursive: true });
  for (const name of fs.readdirSync(path.join(ROOT, 'icons'))) {
    if (name.endsWith('.png')) fs.copyFileSync(path.join(ROOT, 'icons', name), path.join(WORK, 'icons', name));
  }
}

function main() {
  const firefox = findFirefox();
  console.log('Using Firefox:', firefox);
  copyTree();
  fs.mkdirSync(OUT_DIR, { recursive: true });

  // Harness pages rendered inside the frames
  popupHarness('hero-en', heroData('en'));
  popupHarness('hero-tr', heroData('tr'));
  popupHarness('safety', safetyData());
  popupHarness('social', socialData());
  optionsHarness('en', 'en', { showAudio: true, minSizeKB: 250, saveAs: false });

  const pages = [
    {
      out: path.join(OUT_DIR, '01-popup-downloads.png'),
      width: 1280,
      height: 800,
      file: '01-popup-downloads.html',
      html: composite({
        cls: 'popup-shot',
        iconHref: 'icons/icon-128.png',
        brandSub: 'Firefox extension',
        heading: 'Download video,<br>audio &amp; <span class="green">HLS streams.</span>',
        lead:
          'MediaHarbor detects media on the pages you visit and saves it straight to your computer. Quality selection, segment merging and AES-128 decryption all happen locally.',
        points: [
          'Pick the quality on HLS playlists and follow segment-by-segment progress',
          'Cancel anytime — downloads keep running when the popup is closed',
          'Open source, MIT licensed, no accounts, no servers, no tracking',
        ],
        foot: 'Firefox 142+ · Manifest V3 · DRM-protected and live streams are refused',
        iframeSrc: 'popup/shot-hero-en.html',
        frameWidth: 420,
        iframeHeight: 752,
        urlLabel: 'example.org/watch/aurora',
      }),
    },
    {
      out: path.join(OUT_DIR, '02-safe-by-design.png'),
      width: 1280,
      height: 800,
      file: '02-safe-by-design.html',
      html: composite({
        cls: 'popup-shot',
        iconHref: 'icons/icon-128.png',
        brandSub: 'Firefox extension',
        heading: 'Safe by <span class="accent">design.</span>',
        lead:
          'MediaHarbor refuses DRM-protected streams and does not record live broadcasts. No signature tricks, no bypasses — just media you have the right to save.',
        points: [
          'DRM streams (SAMPLE-AES, non-identity KEYFORMAT, EME players) are detected and refused',
          'Live HLS streams without an end marker are not recorded',
          'MPEG-DASH manifests are listed for reference — copy the URL for another tool',
          'Everything stays on your computer: no remote code and no data collection',
        ],
        foot: 'Firefox 142+ · Manifest V3 · English &amp; Turkish interface',
        iframeSrc: 'popup/shot-safety.html',
        frameWidth: 420,
        iframeHeight: 680,
        urlLabel: 'example.org/watch/streaming-demo',
      }),
    },
    {
      out: path.join(OUT_DIR, '03-settings.png'),
      width: 1280,
      height: 800,
      file: '03-settings.html',
      html: composite({
        cls: 'options-shot',
        iconHref: 'icons/icon-128.png',
        brandSub: 'Firefox extension',
        heading: 'Your downloads,<br><span class="accent">your rules.</span>',
        lead: 'Three simple settings decide what the popup lists and how Firefox saves your files.',
        points: [
          'Show or hide audio-only files (MP3, M4A, OGG…)',
          'Hide tiny direct files with a minimum size filter',
          'Always ask where to save, or use the Downloads folder',
          'Settings stay in Firefox storage — nothing is uploaded',
        ],
        foot: 'Firefox 142+ · Manifest V3 · Available in English and Turkish',
        iframeSrc: 'options/shot-en.html',
        frameWidth: 612,
        iframeHeight: 574,
        urlLabel: 'Add-ons Manager — MediaHarbor settings',
      }),
    },
    {
      out: path.join(OUT_DIR, '04-popup-turkish.png'),
      width: 1280,
      height: 800,
      file: '04-popup-turkish.html',
      html: composite({
        cls: 'popup-shot',
        iconHref: 'icons/icon-128.png',
        brandSub: 'Firefox eklentisi',
        heading: 'Video, ses ve <span class="green">HLS yayınlarını</span> indirin.',
        lead:
          'MediaHarbor ziyaret ettiğiniz sayfalardaki medyayı algılar ve doğrudan bilgisayarınıza kaydeder. Kalite seçimi, parça birleştirme ve AES-128 şifre çözme tamamen tarayıcınızda yapılır.',
        points: [
          'HLS oynatma listelerinde kalite seçin, parça parça ilerlemeyi takip edin',
          'Dilediğiniz an iptal edin — pop-up kapansa da indirme arka planda sürer',
          'Açık kaynak, MIT lisanslı; hesap yok, sunucu yok, izleme yok',
        ],
        foot: 'Firefox 142+ · Manifest V3 · DRM korumalı ve canlı yayınlar reddedilir',
        iframeSrc: 'popup/shot-hero-tr.html',
        frameWidth: 420,
        iframeHeight: 752,
        urlLabel: 'example.org/watch/aurora',
      }),
    },
    {
      out: SOCIAL_OUT,
      width: 1280,
      height: 640,
      file: 'social-preview.html',
      html: composite({
        cls: 'social',
        iconHref: 'icons/icon-128.png',
        brandSub: 'Open source Firefox extension',
        heading: 'MediaHarbor<br><span class="accent">Video Downloader</span>',
        lead: 'Detect and download videos, audio and HLS streams from web pages — locally, privately, for free.',
        pills: [
          { text: 'HLS + AES-128' },
          { text: 'Quality selection' },
          { text: 'Local-only', green: true },
          { text: 'MIT license' },
        ],
        foot: 'Firefox 142+ · No tracking · DRM and live streams refused',
        iframeSrc: 'popup/shot-social.html',
        frameWidth: 420,
        iframeHeight: 560,
        urlLabel: 'example.org/watch/aurora',
      }),
    },
  ];

  for (const page of pages) {
    const htmlPath = path.join(WORK, page.file);
    fs.writeFileSync(htmlPath, page.html, 'utf8');
    capture(firefox, htmlPath, page.out, page.width, page.height);
    const stat = fs.statSync(page.out);
    console.log(`  ${path.relative(ROOT, page.out)}  (${page.width}x${page.height}, ${stat.size} bytes)`);
  }
}

try {
  main();
} finally {
  fs.rmSync(WORK, { recursive: true, force: true });
}
