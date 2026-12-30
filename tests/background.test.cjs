'use strict';

/*
 * Integration tests for background.js with a mocked WebExtension API and a
 * local HTTP server that serves real HLS playlists/segments (including an
 * AES-128 encrypted stream). Run with: node --test
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { resolveObjectURL } = require('node:buffer');

const EXT_ID = 'mediaharbor@test';

const env = {
  listeners: {
    message: [],
    headers: [],
    beforeSendHeaders: [],
    downloadChanged: [],
    tabUpdated: [],
    tabRemoved: [],
    storageChanged: [],
  },
  downloads: [],
  downloadOptionsById: new Map(),
  sent: [],
  badge: {},
  sessionStore: {},
  localStore: { showAudio: true, minSizeKB: 0, saveAs: false },
  scanResponses: new Map(),
  nextDownloadId: 1,
};

const browser = {
  storage: {
    session: {
      get: async (key) => ({ [key]: env.sessionStore[key] }),
      set: async (obj) => Object.assign(env.sessionStore, obj),
    },
    local: {
      get: async (defaults) => ({ ...defaults, ...env.localStore }),
      set: async (obj) => Object.assign(env.localStore, obj),
    },
    onChanged: { addListener: (fn) => env.listeners.storageChanged.push(fn) },
  },
  runtime: {
    id: EXT_ID,
    getURL: (p) => 'moz-extension://test/' + p,
    onMessage: { addListener: (fn) => env.listeners.message.push(fn) },
    sendMessage: (msg) => {
      env.sent.push(msg);
      return Promise.resolve();
    },
  },
  webRequest: {
    onHeadersReceived: {
      addListener: (fn, filter) => {
        env.listeners.headers.push(fn);
        env.headerFilter = filter;
      },
    },
    onBeforeSendHeaders: {
      addListener: (fn, filter, extra) => {
        env.listeners.beforeSendHeaders.push(fn);
        env.beforeSendHeadersFilter = filter;
        env.beforeSendHeadersExtra = extra;
      },
    },
  },
  downloads: {
    download: async (opts) => {
      const id = env.nextDownloadId++;
      env.downloads.push({ id, opts, state: 'in_progress', createdAt: Date.now() });
      env.downloadOptionsById.set(id, opts);
      return id;
    },
    cancel: async (id) => {
      emitDownloadChanged(id, { state: { current: 'interrupted' }, error: { current: 'USER_CANCELED' } });
    },
    onChanged: { addListener: (fn) => env.listeners.downloadChanged.push(fn) },
  },
  tabs: {
    sendMessage: async (tabId, msg) => {
      env.sent.push({ toTab: tabId, msg });
      if (msg && msg.type === 'scan') {
        const r = env.scanResponses.get(tabId);
        return r ? r() : { pageUrl: '', title: '', items: [] };
      }
      return undefined;
    },
    onUpdated: { addListener: (fn) => env.listeners.tabUpdated.push(fn) },
    onRemoved: { addListener: (fn) => env.listeners.tabRemoved.push(fn) },
  },
  action: {
    setBadgeText: async ({ tabId, text }) => {
      env.badge[tabId] = text;
    },
    setBadgeBackgroundColor: async () => {},
  },
};

globalThis.browser = browser;

/*
 * Simulate Firefox's blocking webRequest.onBeforeSendHeaders: every fetch()
 * made by the background script passes through the registered listener before
 * it reaches the (local) HTTP server, so Referer forwarding is exercised for
 * real. Node's fetch does not run extension listeners by itself.
 */
const realFetch = globalThis.fetch;
const fetchLog = [];
const ytMock = { responder: null, requests: [] };
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === 'string' ? input : input && input.url ? input.url : String(input);
  let options = { ...(init || {}) };
  if (/^https:\/\/www\.youtube\.com\/youtubei\/v1\/player/i.test(url)) {
    // Firefox adds `Origin: moz-extension://...` to the background POST.
    // Simulate that and require the blocking listener to rewrite it, because
    // YouTube otherwise rejects the player request with 403.
    const reqHeaders = new Headers(options.headers || {});
    if (!reqHeaders.has('Origin')) reqHeaders.set('Origin', 'moz-extension://test');
    const before = [];
    reqHeaders.forEach((value, name) => before.push({ name, value }));
    const modified = beforeSendHeaders({
      url,
      tabId: -1,
      type: 'xmlhttprequest',
      originUrl: 'moz-extension://test/_generated_background_page.html',
      requestHeaders: before,
    });
    const finalOrigin = (() => {
      if (!modified || !Array.isArray(modified.requestHeaders)) return reqHeaders.get('Origin') || '';
      const h = modified.requestHeaders.find((x) => x && String(x.name).toLowerCase() === 'origin');
      return h ? String(h.value) : '';
    })();
    if (finalOrigin !== 'https://www.youtube.com') {
      return new Response('<html><body>Sorry...</body></html>', {
        status: 403,
        headers: { 'content-type': 'text/html' },
      });
    }
    let body = {};
    try {
      body = JSON.parse(options.body || '{}');
    } catch (e) {
      body = {};
    }
    const clientName = body && body.context && body.context.client ? body.context.client.clientName : '';
    ytMock.requests.push({ videoId: body.videoId, clientName });
    if (ytMock.responder) {
      const out = await ytMock.responder(body, options);
      if (out instanceof Response) return out;
      if (typeof out === 'string') {
        return new Response(out, { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify(out), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({ playabilityStatus: { status: 'ERROR', reason: 'unmocked' } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  let referer = null;
  if (/^https?:\/\//i.test(url)) {
    const headers = new Headers(options.headers || {});
    const list = [];
    headers.forEach((value, name) => list.push({ name, value }));
    const res = beforeSendHeaders({
      url,
      tabId: -1,
      type: 'xmlhttprequest',
      originUrl: 'moz-extension://test/_generated_background_page.html',
      requestHeaders: list,
    });
    if (res && Array.isArray(res.requestHeaders)) {
      const out = {};
      for (const hh of res.requestHeaders) {
        out[hh.name] = String(hh.value);
        if (hh.name.toLowerCase() === 'referer') referer = hh.value;
      }
      options = { ...options, headers: out };
    }
  }
  fetchLog.push({ url, referer });
  return realFetch(input, options);
};

require('../lib/util.js');
require('../lib/hls.js');
require('../lib/ts.js');
require('../lib/mp4.js');
require('../lib/webm.js');
require('../lib/youtube.js');
require('../background.js');
const tsLib = require('../lib/ts.js');
const mp4Lib = require('../lib/mp4.js');
const webmLib = require('../lib/webm.js');
const { buildTs, VIDEO_STREAMS, AUDIO_STREAMS, pesStarts } = require('./ts-fixtures.cjs');
const { buildFmp4 } = require('./mp4-fixtures.cjs');
const { buildWebm } = require('./webm-fixtures.cjs');

/* ------------------------- helpers ------------------------- */

const tick = (ms = 35) => new Promise((r) => setTimeout(r, ms));

function call(msg, sender = { id: EXT_ID }) {
  return new Promise((resolve) => {
    let settled = false;
    const sendResponse = (r) => {
      if (!settled) {
        settled = true;
        resolve(r);
      }
    };
    for (const fn of env.listeners.message) {
      const ret = fn(msg, sender, sendResponse);
      if (ret === true) return;
    }
  });
}

function notify(msg, sender) {
  for (const fn of env.listeners.message) fn(msg, sender, () => {});
}

function emitDownloadChanged(downloadId, delta) {
  for (const fn of env.listeners.downloadChanged) fn({ id: downloadId, ...delta });
}

function headersResponse(details) {
  for (const fn of env.listeners.headers) fn(details);
}

function beforeSendHeaders(details) {
  for (const fn of env.listeners.beforeSendHeaders) {
    const r = fn(details);
    if (r) return r;
  }
  return undefined;
}

function tabUpdated(tabId, changeInfo) {
  for (const fn of env.listeners.tabUpdated) fn(tabId, changeInfo, { id: tabId, url: changeInfo.url || '' });
}

function headerList(obj) {
  return Object.entries(obj).map(([name, value]) => ({ name, value: String(value) }));
}

function findJob(jobId) {
  let found = null;
  for (const m of env.sent) {
    if (m && m.type === 'jobUpdate' && m.job && m.job.id === jobId) found = m.job;
  }
  return found;
}

async function waitJob(jobId, predicate, timeoutMs = 5000) {
  const start = Date.now();
  for (;;) {
    const job = findJob(jobId);
    if (job && predicate(job)) return job;
    if (Date.now() - start > timeoutMs) throw new Error('Timed out waiting for job ' + jobId + '; last=' + JSON.stringify(job));
    await tick(25);
  }
}

async function blobText(downloadId) {
  const opts = env.downloadOptionsById.get(downloadId);
  if (!opts || !opts.url.startsWith('blob:')) return null;
  const blob = resolveObjectURL(opts.url);
  return Buffer.from(await blob.arrayBuffer());
}

function makeTab() {
  tabUpdated(makeTab.next++, { status: 'loading', url: 'about:blank' });
  return makeTab.next - 1;
}
makeTab.next = 100;

/* ------------------------- test server ------------------------- */

const KEY = Buffer.from('00112233445566778899aabbccddeeff', 'hex');
const PLAIN_A = Buffer.from('FIRST-SEGMENT-PLAINTEXT-'.repeat(20));
const PLAIN_B = Buffer.from('SECOND-SEGMENT-PLAINTEXT-'.repeat(25));

function encryptAes128Cbc(plain, ivLastByte) {
  const iv = Buffer.alloc(16, 0);
  iv[15] = ivLastByte;
  const cipher = crypto.createCipheriv('aes-128-cbc', KEY, iv);
  return Buffer.concat([cipher.update(plain), cipher.final()]);
}

const CIPHER_A = encryptAes128Cbc(PLAIN_A, 0);
const CIPHER_B = encryptAes128Cbc(PLAIN_B, 1);

let baseUrl = '';
let server = null;
let refLog = []; // requests under /ref/*: { path, referer }
let refRoutes = {};
let ytRoutes = {}; // dynamically registered YouTube stream routes

/** Build the referer-protected stream used by the sniff + referer + mux test. */
function buildRefRoutes() {
  const ts = (kind, start) => {
    if (kind === 'video') {
      return buildTs({
        streams: VIDEO_STREAMS,
        frames: [
          { pts: start + 300, dts: start, streamId: 0xe0, payload: Buffer.from('VIDEO-A'), packets: 2 },
          { pts: start + 4050, dts: start + 3750, streamId: 0xe0, payload: Buffer.from('VIDEO-B') },
        ],
      });
    }
    return buildTs({
      streams: AUDIO_STREAMS,
      frames: [
        { pts: start, streamId: 0xc0, payload: Buffer.from('AUDIO-A') },
        { pts: start + 1920, streamId: 0xc0, payload: Buffer.from('AUDIO-B') },
        { pts: start + 3840, streamId: 0xc0, payload: Buffer.from('AUDIO-C'), packets: 2 },
      ],
    });
  };
  const m3u8 = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-TARGETDURATION:2',
    '#EXT-X-MEDIA-SEQUENCE:0',
    '#EXTINF:1.0,',
    'v0.jpg',
    '#EXTINF:1.0,',
    'v1.jpg',
    '#EXT-X-ENDLIST',
  ].join('\n');
  return {
    '/ref/txt/master.txt': {
      type: 'text/plain; charset=utf-8',
      body: [
        '#EXTM3U',
        '#EXT-X-VERSION:3',
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Turkish",LANGUAGE="tr",DEFAULT=YES,AUTOSELECT=YES,URI="/ref/audio/index.m3u8"',
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Original",LANGUAGE="en",DEFAULT=NO,AUTOSELECT=NO,URI="/ref/audio/orig.m3u8"',
        '#EXT-X-STREAM-INF:BANDWIDTH=2806512,RESOLUTION=1920x804,CODECS="avc1.640028,mp4a.40.2",AUDIO="aud"',
        '/ref/video/index.m3u8',
      ].join('\n'),
    },
    '/ref/video/index.m3u8': { type: 'application/vnd.apple.mpegurl', body: m3u8 },
    '/ref/video/v0.jpg': { type: 'image/jpeg', body: ts('video', 90000) },
    '/ref/video/v1.jpg': { type: 'image/jpeg', body: ts('video', 97500) },
    '/ref/audio/index.m3u8': { type: 'application/vnd.apple.mpegurl', body: m3u8.replace(/v(\d)\.jpg/g, 'a$1.jpg') },
    '/ref/audio/a0.jpg': { type: 'image/jpeg', body: ts('audio', 90000) },
    '/ref/audio/a1.jpg': { type: 'image/jpeg', body: ts('audio', 97500) },
    '/ref/audio/orig.m3u8': { type: 'text/plain', status: 500, body: 'the non-default audio rendition must not be requested' },
    // Slow segments (response is delayed) used to test request filtering while a fetch is active.
    '/ref/slow/index.m3u8': {
      type: 'application/vnd.apple.mpegurl',
      body: [
        '#EXTM3U',
        '#EXT-X-VERSION:3',
        '#EXT-X-TARGETDURATION:2',
        '#EXT-X-MEDIA-SEQUENCE:0',
        '#EXTINF:1.0,',
        's0.jpg',
        '#EXTINF:1.0,',
        's1.jpg',
        '#EXT-X-ENDLIST',
      ].join('\n'),
    },
    '/ref/slow/s0.jpg': { type: 'image/jpeg', body: ts('video', 90000) },
    '/ref/slow/s1.jpg': { type: 'image/jpeg', body: ts('video', 97500) },
  };
}

async function startServer() {
  const routes = {
    '/master.m3u8': {
      type: 'application/vnd.apple.mpegurl',
      body: [
        '#EXTM3U',
        '#EXT-X-STREAM-INF:BANDWIDTH=500000,RESOLUTION=640x360,CODECS="avc1.4d401e,mp4a.40.2"',
        'low/index.m3u8',
        '#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2"',
        'high.m3u8',
      ].join('\n'),
    },
    '/high.m3u8': {
      type: 'application/vnd.apple.mpegurl',
      body: [
        '#EXTM3U',
        '#EXT-X-TARGETDURATION:4',
        '#EXT-X-MEDIA-SEQUENCE:0',
        '#EXTINF:4.0,',
        'high-0.ts',
        '#EXTINF:4.0,',
        'high-1.ts',
        '#EXT-X-ENDLIST',
      ].join('\n'),
    },
    '/low/index.m3u8': {
      type: 'application/vnd.apple.mpegurl',
      body: [
        '#EXTM3U',
        '#EXT-X-TARGETDURATION:4',
        '#EXT-X-MEDIA-SEQUENCE:0',
        '#EXTINF:4.0,',
        'low-0.ts',
        '#EXT-X-ENDLIST',
      ].join('\n'),
    },
    '/high-0.ts': { type: 'video/mp2t', body: 'HIGH-SEG-0|' },
    '/high-1.ts': { type: 'video/mp2t', body: 'HIGH-SEG-1|' },
    '/low/low-0.ts': { type: 'video/mp2t', body: 'LOW-SEG-0|' },
    '/live.m3u8': {
      type: 'application/vnd.apple.mpegurl',
      body: ['#EXTM3U', '#EXT-X-TARGETDURATION:4', '#EXTINF:4.0,', 'high-0.ts'].join('\n'),
    },
    '/drm.m3u8': {
      type: 'application/vnd.apple.mpegurl',
      body: [
        '#EXTM3U',
        '#EXT-X-TARGETDURATION:4',
        '#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://key"',
        '#EXTINF:4.0,',
        'high-0.ts',
        '#EXT-X-ENDLIST',
      ].join('\n'),
    },
    '/aes.m3u8': {
      type: 'application/vnd.apple.mpegurl',
      body: [
        '#EXTM3U',
        '#EXT-X-TARGETDURATION:4',
        '#EXT-X-MEDIA-SEQUENCE:0',
        '#EXT-X-KEY:METHOD=AES-128,URI="aes.key"',
        '#EXTINF:4.0,',
        'aes-0.ts',
        '#EXTINF:4.0,',
        'aes-1.ts',
        '#EXT-X-ENDLIST',
      ].join('\n'),
    },
    '/aes.key': { type: 'application/octet-stream', body: KEY },
    '/aes-0.ts': { type: 'video/mp2t', body: CIPHER_A },
    '/aes-1.ts': { type: 'video/mp2t', body: CIPHER_B },
    '/slow.m3u8': {
      type: 'application/vnd.apple.mpegurl',
      body: [
        '#EXTM3U',
        '#EXT-X-TARGETDURATION:4',
        '#EXTINF:4.0,',
        'slow-0.ts',
        '#EXTINF:4.0,',
        'slow-1.ts',
        '#EXTINF:4.0,',
        'slow-2.ts',
        '#EXT-X-ENDLIST',
      ].join('\n'),
    },
    '/byterange.m3u8': {
      type: 'application/vnd.apple.mpegurl',
      body: [
        '#EXTM3U',
        '#EXT-X-TARGETDURATION:4',
        '#EXTINF:4.0,',
        '#EXT-X-BYTERANGE:5@0',
        'combined.ts',
        '#EXTINF:4.0,',
        '#EXT-X-BYTERANGE:5@5',
        'combined.ts',
        '#EXT-X-ENDLIST',
      ].join('\n'),
    },
    // The test server deliberately ignores the Range header and returns 200 + full body
    '/combined.ts': { type: 'video/mp2t', body: 'AAAAABBBBB' },
    '/fmp4.m3u8': {
      type: 'application/vnd.apple.mpegurl',
      body: [
        '#EXTM3U',
        '#EXT-X-TARGETDURATION:4',
        '#EXT-X-MAP:URI="init.mp4"',
        '#EXTINF:4.0,',
        'f0.m4s',
        '#EXTINF:4.0,',
        'f1.m4s',
        '#EXT-X-ENDLIST',
      ].join('\n'),
    },
    '/init.mp4': { type: 'video/mp4', body: 'INIT|' },
    '/f0.m4s': { type: 'video/iso.segment', body: 'F0|' },
    '/f1.m4s': { type: 'video/iso.segment', body: 'F1|' },
    '/junk.txt': { type: 'text/plain', body: 'plain text, definitely not a playlist' },
    '/api/config': { type: 'text/plain', body: '{"ok":true,"player":"html5"}' },
  };

  refLog = [];
  refRoutes = buildRefRoutes();

  server = http.createServer((req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    if (path.startsWith('/ref/')) {
      // Hotlink protection: only requests whose Referer is the embed page work.
      const referer = req.headers.referer || '';
      refLog.push({ path, referer });
      if (referer !== baseUrl + '/ref/embed.html') {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        res.end('hotlink protected');
        return;
      }
      const protectedRoute = refRoutes[path];
      if (!protectedRoute) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('not found');
        return;
      }
      const send = () => {
        res.writeHead(protectedRoute.status || 200, { 'Content-Type': protectedRoute.type });
        res.end(protectedRoute.body);
      };
      if (path.startsWith('/ref/slow/s')) setTimeout(send, 300);
      else send();
      return;
    }
    if (path.startsWith('/slow-') && path.endsWith('.ts')) {
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'video/mp2t' });
        res.end('SLOW-' + path + '|');
      }, 250);
      return;
    }
    const route = routes[path] || ytRoutes[path];
    if (!route) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not found');
      return;
    }
    const extra = {};
    if (!route.noContentLength && (Buffer.isBuffer(route.body) || typeof route.body === 'string')) {
      extra['Content-Length'] = String(Buffer.byteLength(route.body));
    }
    res.writeHead(route.status || 200, { 'Content-Type': route.type, ...extra });
    res.end(route.body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = 'http://127.0.0.1:' + server.address().port;
}

async function stopServer() {
  if (server) await new Promise((resolve) => server.close(resolve));
}

/* ------------------------- tests ------------------------- */

before(startServer);
after(stopServer);

test('direct media: network + page metadata are merged and downloaded', async () => {
  const tabId = makeTab();
  const pageUrl = 'https://site.example/watch?v=1';
  const mediaUrl = 'https://cdn.example/files/clip.mp4';

  notify({ type: 'pageMedia', pageUrl, title: 'My Holiday Clip', items: [{ url: mediaUrl, tag: 'VIDEO', resolution: 1080, duration: 42 }] }, { id: EXT_ID, tab: { id: tabId } });
  headersResponse({
    tabId,
    url: mediaUrl,
    type: 'media',
    statusCode: 206,
    originUrl: pageUrl,
    responseHeaders: headerList({ 'Content-Type': 'video/mp4', 'Content-Length': '12345678', 'Content-Range': 'bytes 0-12345677/12345678' }),
  });
  await tick();

  const res = await call({ type: 'getMedia', tabId });
  assert.equal(res.ok, true);
  assert.equal(res.items.length, 1);
  const item = res.items[0];
  assert.equal(item.kind, 'direct');
  assert.equal(item.type, 'video');
  assert.equal(item.size, 12345678);
  assert.equal(item.resolution, 1080);
  assert.equal(item.duration, 42);
  assert.equal(res.title, 'My Holiday Clip');

  const dl = await call({ type: 'downloadDirect', tabId, id: item.id });
  assert.equal(dl.ok, true);
  assert.equal(env.downloads.length, 1);
  const opts = env.downloads[0].opts;
  assert.equal(opts.url, mediaUrl);
  assert.equal(opts.filename, 'My Holiday Clip - 1080p.mp4');
  assert.equal(opts.saveAs, undefined, 'saveAs is omitted unless the user enabled it');
  assert.deepEqual(opts.headers, [{ name: 'Referer', value: pageUrl }]);

  // Finish the download and verify the job state flips to done
  emitDownloadChanged(env.downloads[0].id, { state: { current: 'complete' } });
  const job = await waitJob(dl.jobId, (j) => j.state === 'done');
  assert.equal(job.filename, 'My Holiday Clip - 1080p.mp4');

  const jobs = await call({ type: 'getJobs', tabId });
  assert.ok(jobs.jobs.some((j) => j.id === dl.jobId && j.state === 'done'));
});

test('webRequest noise is filtered out (segments, ranges, non-media)', async () => {
  const tabId = makeTab();
  const pageUrl = 'https://site.example/page';
  const junk = [
    { url: 'https://cdn.example/hls/seg-1.ts', type: 'xmlhttprequest', ct: 'video/mp2t' },
    { url: 'https://cdn.example/hls/seg-2.m4s', type: 'xmlhttprequest', ct: 'video/iso.segment' },
    { url: 'https://cdn.example/range.mp4', type: 'xmlhttprequest', ct: 'video/mp4', range: 'bytes 0-100/200' },
    { url: 'https://cdn.example/data.mp4', type: 'xmlhttprequest', ct: 'text/html' },
    { url: 'https://cdn.example/init.mp4', type: 'xmlhttprequest', ct: 'video/mp4' },
    { url: 'https://cdn.example/api.json', type: 'xmlhttprequest', ct: 'application/json' },
  ];
  for (const j of junk) {
    const headers = { 'Content-Type': j.ct, 'Content-Length': '500' };
    if (j.range) headers['Content-Range'] = j.range;
    headersResponse({ tabId, url: j.url, type: j.type, statusCode: 200, originUrl: pageUrl, responseHeaders: headerList(headers) });
  }
  // 404 should be ignored too
  headersResponse({ tabId, url: 'https://cdn.example/missing.mp4', type: 'media', statusCode: 404, responseHeaders: headerList({ 'Content-Type': 'text/html' }) });
  await tick();

  const res = await call({ type: 'getMedia', tabId });
  assert.equal(res.items.length, 0);
});

test('HLS master playlist: enriched, variants sorted, child playlist deduplicated', async () => {
  const tabId = makeTab();
  const pageUrl = baseUrl + '/player.html';
  notify({ type: 'pageMedia', pageUrl, title: 'HLS Demo', items: [] }, { id: EXT_ID, tab: { id: tabId } });
  headersResponse({
    tabId,
    url: baseUrl + '/master.m3u8',
    type: 'xmlhttprequest',
    statusCode: 200,
    originUrl: pageUrl,
    responseHeaders: headerList({ 'Content-Type': 'application/vnd.apple.mpegurl' }),
  });
  // hls.js also requests the variant playlist and a segment: only the master should remain
  headersResponse({
    tabId,
    url: baseUrl + '/high.m3u8',
    type: 'xmlhttprequest',
    statusCode: 200,
    originUrl: pageUrl,
    responseHeaders: headerList({ 'Content-Type': 'application/vnd.apple.mpegurl' }),
  });
  headersResponse({
    tabId,
    url: baseUrl + '/high-0.ts',
    type: 'xmlhttprequest',
    statusCode: 200,
    originUrl: pageUrl,
    responseHeaders: headerList({ 'Content-Type': 'video/mp2t' }),
  });
  await tick(80);

  const res = await call({ type: 'getMedia', tabId });
  const hlsItems = res.items.filter((i) => i.kind === 'hls');
  assert.equal(hlsItems.length, 1, 'variant playlist must not be listed separately');
  const master = hlsItems[0];
  assert.equal(master.url, baseUrl + '/master.m3u8');
  assert.equal(master.hlsInfo.master, true);
  assert.equal(master.hlsInfo.drm, false);
  assert.equal(master.hlsInfo.variants.length, 2);
  assert.deepEqual(master.hlsInfo.variants.map((v) => v.height), [720, 360]);
  assert.equal(master.hlsInfo.variants[0].url, baseUrl + '/high.m3u8');
});

test('HLS download: highest quality by default, segments merged in order, job lifecycle', async () => {
  const tabId = makeTab();
  notify({ type: 'pageMedia', pageUrl: baseUrl + '/player.html', title: 'HLS Demo', items: [] }, { id: EXT_ID, tab: { id: tabId } });
  headersResponse({
    tabId,
    url: baseUrl + '/master.m3u8',
    type: 'xmlhttprequest',
    statusCode: 200,
    responseHeaders: headerList({ 'Content-Type': 'application/vnd.apple.mpegurl' }),
  });
  await tick(60);
  const res = await call({ type: 'getMedia', tabId });
  const master = res.items.find((i) => i.kind === 'hls' && i.url.endsWith('/master.m3u8'));
  assert.ok(master);

  const before = env.downloads.length;
  const started = await call({ type: 'startHls', tabId, id: master.id });
  assert.equal(started.ok, true);
  assert.equal(started.job.state, 'preparing');

  const saving = await waitJob(started.jobId, (j) => j.state === 'saving');
  assert.equal(saving.total, 2);
  assert.equal(saving.done, 2);
  assert.equal(saving.resolution, 720);
  assert.equal(saving.filename, 'HLS Demo - 720p.ts');
  assert.equal(env.downloads.length, before + 1);

  const dl = env.downloads[env.downloads.length - 1];
  assert.equal(dl.opts.filename, 'HLS Demo - 720p.ts');
  assert.equal(dl.opts.saveAs, undefined);
  assert.equal(dl.opts.headers, undefined, 'blob downloads must not carry extra headers');
  const bytes = await blobText(dl.id);
  assert.equal(bytes.toString(), 'HIGH-SEG-0|HIGH-SEG-1|');

  emitDownloadChanged(dl.id, { state: { current: 'complete' } });
  const done = await waitJob(started.jobId, (j) => j.state === 'done');
  assert.equal(done.state, 'done');
});

test('HLS download: selected lower-quality variant is used', async () => {
  const tabId = makeTab();
  notify({ type: 'pageMedia', pageUrl: baseUrl + '/player.html', title: '', items: [] }, { id: EXT_ID, tab: { id: tabId } });
  headersResponse({
    tabId,
    url: baseUrl + '/master.m3u8',
    type: 'xmlhttprequest',
    statusCode: 200,
    responseHeaders: headerList({ 'Content-Type': 'application/vnd.apple.mpegurl' }),
  });
  await tick(60);
  const res = await call({ type: 'getMedia', tabId });
  const master = res.items.find((i) => i.url.endsWith('/master.m3u8'));
  const lowUrl = master.hlsInfo.variants.find((v) => v.height === 360).url;

  const started = await call({ type: 'startHls', tabId, id: master.id, variantUrl: lowUrl, title: 'Fallback Title' });
  assert.equal(started.ok, true);
  const saving = await waitJob(started.jobId, (j) => j.state === 'saving');
  assert.equal(saving.resolution, 360);
  assert.equal(saving.total, 1);
  assert.match(saving.filename, /- 360p\.ts$/);

  const dl = env.downloads[env.downloads.length - 1];
  const bytes = await blobText(dl.id);
  assert.equal(bytes.toString(), 'LOW-SEG-0|');
  emitDownloadChanged(dl.id, { state: { current: 'complete' } });
  await waitJob(started.jobId, (j) => j.state === 'done');
});

test('HLS AES-128: encrypted segments are decrypted and concatenated', async () => {
  const tabId = makeTab();
  notify({ type: 'pageMedia', pageUrl: baseUrl + '/aes.html', title: 'Encrypted Clip', items: [] }, { id: EXT_ID, tab: { id: tabId } });
  headersResponse({
    tabId,
    url: baseUrl + '/aes.m3u8',
    type: 'xmlhttprequest',
    statusCode: 200,
    responseHeaders: headerList({ 'Content-Type': 'application/vnd.apple.mpegurl' }),
  });
  await tick(60);
  const res = await call({ type: 'getMedia', tabId });
  const item = res.items.find((i) => i.url.endsWith('/aes.m3u8'));
  assert.ok(item);
  assert.equal(item.hlsInfo.encrypted, true);
  assert.equal(item.hlsInfo.drm, false);
  assert.equal(item.hlsInfo.segments, 2);

  const started = await call({ type: 'startHls', tabId, id: item.id });
  const saving = await waitJob(started.jobId, (j) => j.state === 'saving');
  assert.equal(saving.filename, 'Encrypted Clip.ts');
  const dl = env.downloads[env.downloads.length - 1];
  const bytes = await blobText(dl.id);
  const expected = Buffer.concat([PLAIN_A, PLAIN_B]);
  assert.equal(bytes.length, expected.length);
  assert.ok(bytes.equals(expected), 'decrypted bytes must equal the original plaintext');

  emitDownloadChanged(dl.id, { state: { current: 'complete' } });
  await waitJob(started.jobId, (j) => j.state === 'done');
});

test('DRM-protected HLS is flagged and refused', async () => {
  const tabId = makeTab();
  notify({ type: 'pageMedia', pageUrl: baseUrl + '/drm.html', title: 'DRM Stream', items: [] }, { id: EXT_ID, tab: { id: tabId } });
  headersResponse({
    tabId,
    url: baseUrl + '/drm.m3u8',
    type: 'xmlhttprequest',
    statusCode: 200,
    responseHeaders: headerList({ 'Content-Type': 'application/vnd.apple.mpegurl' }),
  });
  await tick(60);
  const res = await call({ type: 'getMedia', tabId });
  const item = res.items.find((i) => i.url.endsWith('/drm.m3u8'));
  assert.ok(item);
  assert.equal(item.hlsInfo.drm, true);

  const before = env.downloads.length;
  const started = await call({ type: 'startHls', tabId, id: item.id });
  assert.equal(started.ok, true);
  const failed = await waitJob(started.jobId, (j) => j.state === 'error');
  assert.equal(failed.error, 'drm');
  assert.equal(env.downloads.length, before, 'no download may be created for DRM content');
});

test('live HLS (no ENDLIST) is flagged and refused', async () => {
  const tabId = makeTab();
  notify({ type: 'pageMedia', pageUrl: baseUrl + '/live.html', title: 'Live', items: [] }, { id: EXT_ID, tab: { id: tabId } });
  headersResponse({
    tabId,
    url: baseUrl + '/live.m3u8',
    type: 'xmlhttprequest',
    statusCode: 200,
    responseHeaders: headerList({ 'Content-Type': 'application/vnd.apple.mpegurl' }),
  });
  await tick(60);
  const res = await call({ type: 'getMedia', tabId });
  const item = res.items.find((i) => i.url.endsWith('/live.m3u8'));
  assert.ok(item);
  assert.equal(item.hlsInfo.live, true);

  const before = env.downloads.length;
  const started = await call({ type: 'startHls', tabId, id: item.id });
  const failed = await waitJob(started.jobId, (j) => j.state === 'error');
  assert.equal(failed.error, 'live');
  assert.equal(env.downloads.length, before);
});

test('an active HLS job can be canceled', async () => {
  const tabId = makeTab();
  notify({ type: 'pageMedia', pageUrl: baseUrl + '/slow.html', title: 'Slow Stream', items: [] }, { id: EXT_ID, tab: { id: tabId } });
  headersResponse({
    tabId,
    url: baseUrl + '/slow.m3u8',
    type: 'xmlhttprequest',
    statusCode: 200,
    responseHeaders: headerList({ 'Content-Type': 'application/vnd.apple.mpegurl' }),
  });
  await tick(60);
  const res = await call({ type: 'getMedia', tabId });
  const item = res.items.find((i) => i.url.endsWith('/slow.m3u8'));
  assert.ok(item);

  const before = env.downloads.length;
  const started = await call({ type: 'startHls', tabId, id: item.id });
  await waitJob(started.jobId, (j) => j.state === 'downloading');
  const canceled = await call({ type: 'cancelJob', jobId: started.jobId });
  assert.equal(canceled.ok, true);
  const job = await waitJob(started.jobId, (j) => j.state === 'canceled');
  assert.equal(job.state, 'canceled');
  await tick(400);
  assert.equal(env.downloads.length, before, 'canceled job must not create a download');
});

test('clearTab empties the list and suppresses re-adding dismissed URLs', async () => {
  const tabId = makeTab();
  const pageUrl = baseUrl + '/clear.html';
  const mediaUrl = 'https://cdn.example/clear-me.mp4';
  notify({ type: 'pageMedia', pageUrl, title: 'Clear Test', items: [{ url: mediaUrl, tag: 'VIDEO', resolution: 0, duration: 0 }] }, { id: EXT_ID, tab: { id: tabId } });
  await tick();
  let res = await call({ type: 'getMedia', tabId });
  assert.equal(res.items.length, 1);

  const cleared = await call({ type: 'clearTab', tabId });
  assert.equal(cleared.ok, true);
  res = await call({ type: 'getMedia', tabId });
  assert.equal(res.items.length, 0);

  // Re-report by content script (e.g. next scan) must not bring the item back
  notify({ type: 'pageMedia', pageUrl, title: 'Clear Test', items: [{ url: mediaUrl, tag: 'VIDEO', resolution: 0, duration: 0 }] }, { id: EXT_ID, tab: { id: tabId } });
  await tick();
  res = await call({ type: 'getMedia', tabId });
  assert.equal(res.items.length, 0);

  // A new URL still appears
  notify({ type: 'pageMedia', pageUrl, title: 'Clear Test', items: [{ url: 'https://cdn.example/new-file.mp4', tag: 'VIDEO', resolution: 720, duration: 5 }] }, { id: EXT_ID, tab: { id: tabId } });
  await tick();
  res = await call({ type: 'getMedia', tabId });
  assert.equal(res.items.length, 1);
  assert.ok(res.items[0].url.endsWith('new-file.mp4'));
});

test('min size filter and audio filter come from settings', async () => {
  const tabId = makeTab();
  const pageUrl = 'https://site.example/settings';
  notify({ type: 'pageMedia', pageUrl, title: 'Settings Test', items: [] }, { id: EXT_ID, tab: { id: tabId } });
  headersResponse({
    tabId,
    url: 'https://cdn.example/small.mp3',
    type: 'media',
    statusCode: 200,
    originUrl: pageUrl,
    responseHeaders: headerList({ 'Content-Type': 'audio/mpeg', 'Content-Length': '51200' }),
  });
  headersResponse({
    tabId,
    url: 'https://cdn.example/big.mp4',
    type: 'media',
    statusCode: 200,
    originUrl: pageUrl,
    responseHeaders: headerList({ 'Content-Type': 'video/mp4', 'Content-Length': '5242880' }),
  });
  await tick();

  let res = await call({ type: 'getMedia', tabId });
  assert.equal(res.items.length, 2);

  env.localStore.minSizeKB = 100;
  for (const fn of env.listeners.storageChanged) {
    fn({ minSizeKB: { newValue: 100 } }, 'local');
  }
  res = await call({ type: 'getMedia', tabId });
  assert.equal(res.items.length, 1);
  assert.ok(res.items[0].url.endsWith('big.mp4'));

  env.localStore.showAudio = false;
  for (const fn of env.listeners.storageChanged) {
    fn({ showAudio: { newValue: false } }, 'local');
  }
  env.localStore.minSizeKB = 0;
  for (const fn of env.listeners.storageChanged) {
    fn({ minSizeKB: { newValue: 0 } }, 'local');
  }
  res = await call({ type: 'getMedia', tabId });
  assert.equal(res.items.length, 1);
  assert.ok(res.items[0].url.endsWith('big.mp4'));
  assert.equal(res.settings.showAudio, false);
});

test('navigation loading resets the tab state', async () => {
  const tabId = makeTab();
  const pageUrl = 'https://site.example/old';
  notify({ type: 'pageMedia', pageUrl, title: 'Old Page', items: [{ url: 'https://cdn.example/old.mp4', tag: 'VIDEO', resolution: 480, duration: 10 }] }, { id: EXT_ID, tab: { id: tabId } });
  await tick();
  let res = await call({ type: 'getMedia', tabId });
  assert.equal(res.items.length, 1);

  tabUpdated(tabId, { status: 'loading', url: 'https://site.example/new' });
  await tick();
  res = await call({ type: 'getMedia', tabId });
  assert.equal(res.items.length, 0);

  // Items requested during the new page load are kept and linked to the new page
  headersResponse({
    tabId,
    url: 'https://cdn.example/new.mp4',
    type: 'media',
    statusCode: 200,
    originUrl: 'https://site.example/new',
    responseHeaders: headerList({ 'Content-Type': 'video/mp4', 'Content-Length': '2048' }),
  });
  await tick();
  notify({ type: 'pageMedia', pageUrl: 'https://site.example/new', title: 'New Page', items: [] }, { id: EXT_ID, tab: { id: tabId } });
  await tick();
  res = await call({ type: 'getMedia', tabId });
  assert.equal(res.items.length, 1);
  assert.ok(res.items[0].url.endsWith('new.mp4'));
  assert.equal(res.title, 'New Page');
});

test('messages from content scripts cannot trigger privileged actions', async () => {
  const tabId = makeTab();
  notify({ type: 'pageMedia', pageUrl: 'https://site.example/x', title: 'X', items: [{ url: 'https://cdn.example/protected.mp4', tag: 'VIDEO', resolution: 0, duration: 0 }] }, { id: EXT_ID, tab: { id: tabId } });
  await tick();
  const res = await call({ type: 'getMedia', tabId });
  const item = res.items[0];
  const before = env.downloads.length;
  // Simulate a page-context sender trying to call downloadDirect: no response expected
  const spoofed = await Promise.race([
    call({ type: 'downloadDirect', tabId, id: item.id }, { id: EXT_ID, tab: { id: tabId } }).then(() => 'responded'),
    tick(120).then(() => 'ignored'),
  ]);
  assert.equal(spoofed, 'ignored');
  assert.equal(env.downloads.length, before);
});

test('HLS EXT-X-BYTERANGE works even when the server ignores Range and sends 200', async () => {
  const tabId = makeTab();
  notify({ type: 'pageMedia', pageUrl: baseUrl + '/br.html', title: 'Byte Range', items: [] }, { id: EXT_ID, tab: { id: tabId } });
  headersResponse({
    tabId,
    url: baseUrl + '/byterange.m3u8',
    type: 'xmlhttprequest',
    statusCode: 200,
    responseHeaders: headerList({ 'Content-Type': 'application/vnd.apple.mpegurl' }),
  });
  await tick(60);
  const res = await call({ type: 'getMedia', tabId });
  const item = res.items.find((i) => i.url.endsWith('/byterange.m3u8'));
  assert.ok(item);
  assert.equal(item.hlsInfo.segments, 2);

  const started = await call({ type: 'startHls', tabId, id: item.id });
  await waitJob(started.jobId, (j) => j.state === 'saving');
  const dl = env.downloads[env.downloads.length - 1];
  const bytes = await blobText(dl.id);
  assert.equal(bytes.toString(), 'AAAAABBBBB');
  emitDownloadChanged(dl.id, { state: { current: 'complete' } });
  await waitJob(started.jobId, (j) => j.state === 'done');
});

test('HLS fMP4: init segment is prepended and output is saved as .mp4', async () => {
  const tabId = makeTab();
  notify({ type: 'pageMedia', pageUrl: baseUrl + '/fmp4.html', title: 'Fragmented', items: [] }, { id: EXT_ID, tab: { id: tabId } });
  headersResponse({
    tabId,
    url: baseUrl + '/fmp4.m3u8',
    type: 'xmlhttprequest',
    statusCode: 200,
    responseHeaders: headerList({ 'Content-Type': 'application/vnd.apple.mpegurl' }),
  });
  await tick(60);
  const res = await call({ type: 'getMedia', tabId });
  const item = res.items.find((i) => i.url.endsWith('/fmp4.m3u8'));
  assert.ok(item);
  assert.equal(item.hlsInfo.fmp4, true);
  assert.equal(item.hlsInfo.drm, false);

  const started = await call({ type: 'startHls', tabId, id: item.id });
  const saving = await waitJob(started.jobId, (j) => j.state === 'saving');
  assert.equal(saving.filename, 'Fragmented.mp4');
  const dl = env.downloads[env.downloads.length - 1];
  assert.equal(dl.opts.filename, 'Fragmented.mp4');
  const bytes = await blobText(dl.id);
  assert.equal(bytes.toString(), 'INIT|F0|F1|');
  emitDownloadChanged(dl.id, { state: { current: 'complete' } });
  await waitJob(started.jobId, (j) => j.state === 'done');
});

async function waitForItem(tabId, predicate, timeoutMs = 4000) {
  const start = Date.now();
  for (;;) {
    const res = await call({ type: 'getMedia', tabId });
    const item = (res.items || []).find(predicate);
    if (item) return item;
    if (Date.now() - start > timeoutMs) throw new Error('Timed out waiting for item; have=' + JSON.stringify(res.items));
    await tick(30);
  }
}

test('webRequest listeners are registered with the expected filters and blocking mode', () => {
  assert.equal(env.headerFilter.urls[0], '<all_urls>');
  assert.deepEqual(env.headerFilter.types, ['media', 'xmlhttprequest', 'other', 'object']);
  assert.deepEqual(env.beforeSendHeadersFilter.urls, ['<all_urls>']);
  assert.deepEqual(env.beforeSendHeadersExtra, ['blocking', 'requestHeaders']);
});

test('mislabeled HLS playlist is sniffed, fetches carry the page Referer, separate audio is muxed', async () => {
  const tabId = makeTab();
  const pageUrl = baseUrl + '/page.html';
  const embedUrl = baseUrl + '/ref/embed.html';
  notify(
    { type: 'pageMedia', pageUrl, title: 'Referer Film', items: [] },
    { id: EXT_ID, tab: { id: tabId }, frameId: 0 }
  );
  await tick();

  // The player fetches "master.txt" with Content-Type text/plain - only a
  // content sniff can tell that it is an HLS master playlist.
  headersResponse({
    tabId,
    url: baseUrl + '/ref/txt/master.txt',
    type: 'xmlhttprequest',
    statusCode: 200,
    originUrl: embedUrl,
    responseHeaders: headerList({ 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': '520' }),
  });

  const master = await waitForItem(tabId, (i) => i.url === baseUrl + '/ref/txt/master.txt' && i.hlsInfo);
  assert.equal(master.kind, 'hls');
  assert.equal(master.pageUrl, embedUrl, 'the embed page must be remembered as Referer source');
  assert.equal(master.hlsInfo.master, true);
  assert.equal(master.hlsInfo.drm, false);
  assert.equal(master.hlsInfo.variants.length, 1);
  assert.equal(master.hlsInfo.variants[0].height, 804);
  assert.equal(master.hlsInfo.variants[0].audioGroup, 'aud');
  assert.equal(master.hlsInfo.variants[0].url, baseUrl + '/ref/video/index.m3u8');
  assert.equal(master.hlsInfo.audio.length, 2);
  assert.equal(master.hlsInfo.audio[0].name, 'Turkish');
  assert.equal(master.hlsInfo.audio[0].language, 'tr');
  assert.equal(master.hlsInfo.audio[0].isDefault, true);
  assert.equal(master.hlsInfo.audio[0].uri, baseUrl + '/ref/audio/index.m3u8');
  assert.equal(master.hlsInfo.audio[1].isDefault, false);
  assert.equal(master.hlsInfo.variantUrls, undefined, 'internal dedupe list must not leak to the UI');

  // The player (or hls.js) also requests the variant and audio playlists:
  // they are children of the master and must not be listed as separate items.
  for (const child of ['/ref/video/index.m3u8', '/ref/audio/index.m3u8']) {
    headersResponse({
      tabId,
      url: baseUrl + child,
      type: 'xmlhttprequest',
      statusCode: 200,
      originUrl: embedUrl,
      responseHeaders: headerList({ 'Content-Type': 'application/vnd.apple.mpegurl' }),
    });
  }
  // Image-typed TS segments must never be listed as direct files either.
  headersResponse({
    tabId,
    url: baseUrl + '/ref/video/v0.jpg',
    type: 'xmlhttprequest',
    statusCode: 200,
    originUrl: embedUrl,
    responseHeaders: headerList({ 'Content-Type': 'image/jpeg', 'Content-Length': '4000' }),
  });
  await tick(120);
  let res = await call({ type: 'getMedia', tabId });
  assert.equal(res.items.length, 1, 'variant/audio playlists and segments must not create extra items');
  assert.equal(res.title, 'Referer Film');

  const logStart = fetchLog.length;
  const started = await call({ type: 'startHls', tabId, id: master.id });
  assert.equal(started.ok, true);
  const saving = await waitJob(started.jobId, (j) => j.state === 'saving', 8000);
  assert.equal(saving.state, 'saving');
  assert.equal(saving.total, 4, '2 video segments + 2 audio segments');
  assert.equal(saving.done, 4);
  assert.equal(saving.resolution, 804);
  assert.equal(saving.filename, 'Referer Film - 804p.ts');

  // Extension fetches for this job all carried the embed page as Referer,
  // and only the DEFAULT audio rendition was requested.
  const jobFetches = fetchLog.slice(logStart);
  const refPaths = jobFetches.map((f) => new URL(f.url).pathname);
  assert.ok(refPaths.includes('/ref/txt/master.txt'));
  assert.ok(refPaths.includes('/ref/video/index.m3u8'));
  assert.ok(refPaths.includes('/ref/audio/index.m3u8'));
  assert.ok(refPaths.includes('/ref/video/v0.jpg'));
  assert.ok(refPaths.includes('/ref/audio/a1.jpg'));
  assert.ok(!refPaths.includes('/ref/audio/orig.m3u8'), 'non-default audio rendition must not be downloaded');
  for (const f of jobFetches) {
    if (new URL(f.url).pathname.startsWith('/ref/')) {
      assert.equal(f.referer, embedUrl, 'missing Referer on ' + f.url);
    }
  }
  assert.ok(refLog.length > 0);
  for (const entry of refLog) {
    assert.equal(entry.referer, embedUrl, 'server saw a wrong Referer for ' + entry.path);
  }

  // The merged output is one valid TS program with video (0x100) and the
  // remapped audio track (0x101, Turkish language descriptor preserved).
  const dl = env.downloads[env.downloads.length - 1];
  assert.equal(dl.opts.filename, 'Referer Film - 804p.ts');
  const bytes = await blobText(dl.id);
  assert.equal(bytes.length % 188, 0);
  const info = tsLib.inspectStream(bytes);
  assert.equal(info.programNumber, 1);
  assert.equal(info.pmtPid, 0x1000);
  assert.equal(info.pcrPid, 0x100);
  assert.deepEqual(
    info.streams.map((s) => [s.streamType, s.pid]),
    [[0x1b, 0x100], [0x0f, 0x101]]
  );
  assert.deepEqual(Array.from(info.streams[1].descriptors), [0x0a, 0x04, 0x74, 0x75, 0x72, 0x00]);

  // PES packets are interleaved by timestamp: the audio frames at 91920 and
  // 93840 land between video frames at DTS 90000/93750 and 97500/101250.
  const events = pesStarts(bytes, [0x100, 0x101]);
  assert.deepEqual(
    events.map((e) => [e.pid === 0x100 ? 'v' : 'a', e.ts]),
    [
      ['a', 90000], ['v', 90000],
      ['a', 91920], ['v', 93750],
      ['a', 93840], ['a', 97500], ['v', 97500],
      ['a', 99420], ['v', 101250],
      ['a', 101340],
    ]
  );

  emitDownloadChanged(dl.id, { state: { current: 'complete' } });
  const done = await waitJob(started.jobId, (j) => j.state === 'done');
  assert.equal(done.state, 'done');
});

test('extension-less XHR media: large progressive files are listed, tiny chunks and stream segments are ignored', async () => {
  const tabId = makeTab();
  const pageUrl = 'https://site.example/player';
  notify({ type: 'pageMedia', pageUrl, title: 'XHR Player', items: [] }, { id: EXT_ID, tab: { id: tabId }, frameId: 0 });
  await tick();

  const send = (url, headers, extra = {}) =>
    headersResponse({
      tabId,
      url,
      type: 'xmlhttprequest',
      statusCode: 200,
      originUrl: pageUrl,
      responseHeaders: headerList(headers),
      ...extra,
    });

  // Plain XHR download of a big extension-less MP4 (Content-Length = total size).
  send('https://cdn.example/stream?id=1', { 'Content-Type': 'video/mp4', 'Content-Length': '5242880' });
  // Range-based progressive loading: 1 MB of a 5 MB resource.
  send(
    'https://cdn.example/range-progressive',
    { 'Content-Type': 'video/mp4', 'Content-Length': '1048576', 'Content-Range': 'bytes 0-1048575/5242880' },
    { statusCode: 206 }
  );
  // Small chunks (init/fMP4 fragments) and media-typed stream segments.
  send('https://cdn.example/chunk?id=2', { 'Content-Type': 'video/mp4', 'Content-Length': '4096' });
  send('https://cdn.example/chunk?id=3', { 'Content-Type': 'video/mp4', 'Content-Length': '4096', 'Content-Range': 'bytes 0-4095/60000000' }, { statusCode: 206 });
  send('https://cdn.example/ts-segment', { 'Content-Type': 'video/mp2t', 'Content-Length': '500000' });
  send('https://cdn.example/iso-segment', { 'Content-Type': 'video/iso.segment', 'Content-Length': '500000' });
  // Media-looking URL that is actually a numbered segment is still rejected.
  send('https://cdn.example/video/seg-123.ts', { 'Content-Type': 'video/mp4', 'Content-Length': '500000' });
  send('https://cdn.example/init-1.mp4', { 'Content-Type': 'video/mp4', 'Content-Length': '500000' });
  await tick(80);

  const res = await call({ type: 'getMedia', tabId });
  const urls = res.items.map((i) => i.url).sort();
  assert.deepEqual(urls, ['https://cdn.example/range-progressive', 'https://cdn.example/stream?id=1']);
  const ranged = res.items.find((i) => i.url.endsWith('/range-progressive'));
  assert.equal(ranged.kind, 'direct');
  assert.equal(ranged.size, 5242880, 'total size from Content-Range is used, not the 1 MB chunk');
});

test('playlist sniffing ignores text responses that are not HLS/DASH', async () => {
  const tabId = makeTab();
  const pageUrl = baseUrl + '/probe.html';
  notify({ type: 'pageMedia', pageUrl, title: 'Probe', items: [] }, { id: EXT_ID, tab: { id: tabId }, frameId: 0 });
  await tick();

  const logStart = fetchLog.length;
  // Playlist-looking .txt URL with text/plain that is just text.
  headersResponse({
    tabId,
    url: baseUrl + '/junk.txt',
    type: 'xmlhttprequest',
    statusCode: 200,
    originUrl: pageUrl,
    responseHeaders: headerList({ 'Content-Type': 'text/plain', 'Content-Length': '36' }),
  });
  // Extension-less XHR JSON-ish response served as text/plain.
  headersResponse({
    tabId,
    url: baseUrl + '/api/config',
    type: 'xmlhttprequest',
    statusCode: 200,
    originUrl: pageUrl,
    responseHeaders: headerList({ 'Content-Type': 'text/plain', 'Content-Length': '33' }),
  });
  await tick(250);

  const probed = fetchLog.slice(logStart).map((f) => new URL(f.url).pathname).sort();
  assert.deepEqual(probed, ['/api/config', '/junk.txt'], 'both candidates should be sniffed once');
  for (const f of fetchLog.slice(logStart)) assert.equal(f.referer, pageUrl);
  const res = await call({ type: 'getMedia', tabId });
  assert.equal(res.items.length, 0);
});

test('iframe content scripts keep the top page identity and each item keeps its frame Referer', async () => {
  const tabId = makeTab();
  const topUrl = 'https://site.example/watch/1';
  const frameUrl = 'https://embed.example/player/abc';
  const topSender = { id: EXT_ID, tab: { id: tabId }, frameId: 0 };
  const frameSender = { id: EXT_ID, tab: { id: tabId }, frameId: 2 };

  notify({ type: 'pageMedia', pageUrl: topUrl, title: 'Top Title', items: [] }, topSender);
  await tick();
  notify(
    {
      type: 'pageMedia',
      pageUrl: frameUrl,
      title: 'Frame Title',
      items: [{ url: 'https://cdn.example/embed-video.mp4', tag: 'VIDEO', resolution: 720, duration: 12 }],
    },
    frameSender
  );
  await tick();

  let res = await call({ type: 'getMedia', tabId });
  assert.equal(res.pageUrl, topUrl);
  assert.equal(res.title, 'Top Title', 'iframe document titles must not replace the page title');
  assert.equal(res.items.length, 1);
  assert.equal(res.items[0].pageUrl, frameUrl, 'item keeps the iframe URL for Referer/header purposes');

  // The network response for the embedded media agrees on the frame Referer,
  // and adding it via network metadata must not overwrite the frame URL.
  headersResponse({
    tabId,
    url: 'https://cdn.example/embed-video.mp4',
    type: 'media',
    statusCode: 200,
    originUrl: frameUrl,
    responseHeaders: headerList({ 'Content-Type': 'video/mp4', 'Content-Length': '5242880' }),
  });
  // Media loaded directly by the top document gets the top URL as Referer.
  headersResponse({
    tabId,
    url: 'https://cdn.example/top-video.mp4',
    type: 'media',
    statusCode: 200,
    originUrl: topUrl,
    responseHeaders: headerList({ 'Content-Type': 'video/mp4', 'Content-Length': '2097152' }),
  });
  await tick();
  res = await call({ type: 'getMedia', tabId });
  assert.equal(res.items.length, 2);
  const embedItem = res.items.find((i) => i.url.endsWith('/embed-video.mp4'));
  const topItem = res.items.find((i) => i.url.endsWith('/top-video.mp4'));
  assert.equal(embedItem.pageUrl, frameUrl);
  assert.equal(topItem.pageUrl, topUrl);
  assert.equal(res.pageUrl, topUrl);

  // An iframe unloading must not reset the tab...
  notify({ type: 'pageUnload', pageUrl: frameUrl, top: false, persisted: false }, frameSender);
  await tick();
  res = await call({ type: 'getMedia', tabId });
  assert.equal(res.items.length, 2);
  // ...and neither must the top page entering the back/forward cache.
  notify({ type: 'pageUnload', pageUrl: topUrl, top: true, persisted: true }, topSender);
  await tick();
  res = await call({ type: 'getMedia', tabId });
  assert.equal(res.items.length, 2);

  // Direct download of the embedded file uses the iframe URL as Referer.
  const before = env.downloads.length;
  const dl = await call({ type: 'downloadDirect', tabId, id: embedItem.id });
  assert.equal(dl.ok, true);
  assert.equal(env.downloads.length, before + 1);
  assert.deepEqual(env.downloads[env.downloads.length - 1].opts.headers, [
    { name: 'Referer', value: frameUrl },
  ]);

  // The top frame really leaving resets the tab as before.
  notify({ type: 'pageUnload', pageUrl: topUrl, top: true, persisted: false }, topSender);
  await tick();
  res = await call({ type: 'getMedia', tabId });
  assert.equal(res.items.length, 0);
});

test('Referer sessions only touch this extension\u2019s own fetches, never page requests or other origins', async () => {
  const tabId = makeTab();
  const embedUrl = baseUrl + '/ref/embed.html';
  const slowUrl = baseUrl + '/ref/slow/index.m3u8';
  notify({ type: 'pageMedia', pageUrl: embedUrl, title: 'Slow Ref', items: [] }, { id: EXT_ID, tab: { id: tabId }, frameId: 0 });
  await tick();
  headersResponse({
    tabId,
    url: slowUrl,
    type: 'xmlhttprequest',
    statusCode: 200,
    originUrl: embedUrl,
    responseHeaders: headerList({ 'Content-Type': 'application/vnd.apple.mpegurl' }),
  });
  await tick(80);
  const res = await call({ type: 'getMedia', tabId });
  const item = res.items.find((i) => i.url === slowUrl);
  assert.ok(item);
  assert.equal(item.pageUrl, embedUrl);

  const started = await call({ type: 'startHls', tabId, id: item.id });
  assert.equal(started.ok, true);
  await waitJob(started.jobId, (j) => j.state === 'downloading');

  // While the 300 ms segment fetches are in flight, the extension's Referer
  // session is active. Requests from a web page tab or a foreign origin must
  // pass through untouched.
  const segUrl = baseUrl + '/ref/slow/s0.jpg';
  const pageRequest = beforeSendHeaders({
    url: segUrl,
    tabId,
    type: 'xmlhttprequest',
    originUrl: embedUrl,
    requestHeaders: headerList({ Accept: '*/*' }),
  });
  assert.equal(pageRequest, undefined, 'requests from web pages must not be modified');
  const foreignRequest = beforeSendHeaders({
    url: segUrl,
    tabId: -1,
    type: 'xmlhttprequest',
    originUrl: 'https://other-extension.example/page.html',
    requestHeaders: headerList({ Accept: '*/*' }),
  });
  assert.equal(foreignRequest, undefined, 'requests from other origins must not get the Referer');
  const ownRequest = beforeSendHeaders({
    url: segUrl,
    tabId: -1,
    type: 'xmlhttprequest',
    originUrl: 'moz-extension://test/_generated_background_page.html',
    requestHeaders: headerList({ Accept: '*/*', Referer: 'moz-extension://test/' }),
  });
  assert.ok(ownRequest && Array.isArray(ownRequest.requestHeaders));
  const referers = ownRequest.requestHeaders.filter((h) => h.name.toLowerCase() === 'referer');
  assert.deepEqual(referers, [{ name: 'Referer', value: embedUrl }], 'existing Referer is replaced, not duplicated');

  const saving = await waitJob(started.jobId, (j) => j.state === 'saving');
  assert.equal(saving.filename, 'Slow Ref.ts');
  const dl = env.downloads[env.downloads.length - 1];
  const bytes = await blobText(dl.id);
  assert.equal(tsLib.inspectStream(bytes).hasVideo, true);
  emitDownloadChanged(dl.id, { state: { current: 'complete' } });
  await waitJob(started.jobId, (j) => j.state === 'done');
});

test('YouTube InnerTube requests rewrite the extension Origin to youtube.com', () => {
  const ytUrl = 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false';
  const own = beforeSendHeaders({
    url: ytUrl,
    tabId: -1,
    type: 'xmlhttprequest',
    originUrl: 'moz-extension://test/_generated_background_page.html',
    requestHeaders: headerList({
      'Content-Type': 'application/json',
      Origin: 'moz-extension://5d3bb64a-3023-406f-ba51-07c0b8f67370',
    }),
  });
  assert.ok(own && Array.isArray(own.requestHeaders));
  const origin = own.requestHeaders.find((h) => h.name.toLowerCase() === 'origin');
  assert.deepEqual(origin, { name: 'Origin', value: 'https://www.youtube.com' });

  const alreadyYt = beforeSendHeaders({
    url: ytUrl,
    tabId: -1,
    type: 'xmlhttprequest',
    originUrl: 'moz-extension://test/_generated_background_page.html',
    requestHeaders: headerList({ Origin: 'https://www.youtube.com' }),
  });
  assert.equal(alreadyYt, undefined, 'already-correct Origin is left untouched');

  const page = beforeSendHeaders({
    url: ytUrl,
    tabId: 5,
    type: 'xmlhttprequest',
    originUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    requestHeaders: headerList({ Origin: 'https://www.youtube.com' }),
  });
  assert.equal(page, undefined, 'page requests are never modified');

  const other = beforeSendHeaders({
    url: 'https://api.example.com/data',
    tabId: -1,
    type: 'xmlhttprequest',
    originUrl: 'moz-extension://test/_generated_background_page.html',
    requestHeaders: headerList({ Origin: 'moz-extension://test' }),
  });
  assert.equal(other, undefined, 'non-YouTube extension requests keep their Origin');
});

test('fMP4 HLS with a separate audio rendition fails cleanly as unsupported', async () => {
  const tabId = makeTab();
  const pageUrl = baseUrl + '/ref/embed.html';
  const masterUrl = baseUrl + '/ref/fmp4/master.txt';
  refRoutes[new URL(masterUrl).pathname] = {
    type: 'text/plain',
    body: [
      '#EXTM3U',
      '#EXT-X-VERSION:7',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Main",DEFAULT=YES,URI="/ref/fmp4/audio.m3u8"',
      '#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720,AUDIO="aud"',
      '/ref/fmp4/video.m3u8',
    ].join('\n'),
  };
  refRoutes['/ref/fmp4/video.m3u8'] = {
    type: 'application/vnd.apple.mpegurl',
    body: ['#EXTM3U', '#EXT-X-TARGETDURATION:2', '#EXT-X-MAP:URI="init.mp4"', '#EXTINF:2.0,', 'v0.m4s', '#EXT-X-ENDLIST'].join('\n'),
  };
  refRoutes['/ref/fmp4/audio.m3u8'] = {
    type: 'application/vnd.apple.mpegurl',
    body: ['#EXTM3U', '#EXT-X-TARGETDURATION:2', '#EXT-X-MAP:URI="init.mp4"', '#EXTINF:2.0,', 'a0.m4s', '#EXT-X-ENDLIST'].join('\n'),
  };
  refRoutes['/ref/fmp4/init.mp4'] = { type: 'video/mp4', body: 'INIT' };
  refRoutes['/ref/fmp4/v0.m4s'] = { type: 'video/iso.segment', body: 'V0' };
  refRoutes['/ref/fmp4/a0.m4s'] = { type: 'audio/iso.segment', body: 'A0' };

  notify({ type: 'pageMedia', pageUrl, title: 'fMP4 Split', items: [] }, { id: EXT_ID, tab: { id: tabId }, frameId: 0 });
  await tick();
  headersResponse({
    tabId,
    url: masterUrl,
    type: 'xmlhttprequest',
    statusCode: 200,
    originUrl: pageUrl,
    responseHeaders: headerList({ 'Content-Type': 'text/plain' }),
  });
  const master = await waitForItem(tabId, (i) => i.url === masterUrl && i.hlsInfo);
  assert.equal(master.hlsInfo.audio.length, 1);

  const before = env.downloads.length;
  const started = await call({ type: 'startHls', tabId, id: master.id });
  assert.equal(started.ok, true);
  const failed = await waitJob(started.jobId, (j) => j.state === 'error');
  assert.equal(failed.error, 'unsupported');
  assert.equal(env.downloads.length, before, 'no broken file may be saved');
});

/* ------------------------- YouTube tests ------------------------- */

test('YouTube page: player info, googlevideo chunks ignored, progressive and muxed downloads', async () => {
  ytMock.requests = [];
  ytRoutes = {};
  const videoBytes = buildFmp4({
    trackId: 1,
    handler: 'vide',
    timescale: 90000,
    fragments: [
      { seq: 1, decodeTime: 0, payload: 'YT-VIDEO-0' },
      { seq: 2, decodeTime: 180000, payload: 'YT-VIDEO-1' },
    ],
  });
  const audioBytes = buildFmp4({
    trackId: 1,
    handler: 'soun',
    timescale: 48000,
    fragments: [
      { seq: 1, decodeTime: 0, payload: 'YT-AUDIO-0' },
      { seq: 2, decodeTime: 96000, payload: 'YT-AUDIO-1' },
    ],
  });
  ytRoutes['/yt/progressive-18.mp4'] = { type: 'video/mp4', body: Buffer.from('PROGRESSIVE-MP4-WITH-AUDIO') };
  ytRoutes['/yt/video-137.mp4'] = { type: 'video/mp4', body: videoBytes };
  ytRoutes['/yt/audio-140.m4a'] = { type: 'audio/mp4', body: audioBytes };

  ytMock.responder = (body) => {
    assert.equal(body.videoId, 'dQw4w9WgXcQ');
    const client = body.context && body.context.client ? body.context.client.clientName : '';
    // Simulate YouTube refusing the legacy clients while IOS_PRODUCER stays downloadable.
    if (client !== 'IOS_PRODUCER') {
      return { playabilityStatus: { status: 'LOGIN_REQUIRED', reason: 'Sign in to confirm you are not a bot' } };
    }
    return {
      playabilityStatus: { status: 'OK' },
      videoDetails: {
        videoId: 'dQw4w9WgXcQ',
        title: 'YouTube: Test / Clip?',
        author: 'Demo Channel',
        lengthSeconds: '65',
      },
      streamingData: {
        formats: [
          {
            itag: 18,
            mimeType: 'video/mp4; codecs="avc1.42001E, mp4a.40.2"',
            qualityLabel: '360p',
            height: 360,
            fps: 30,
            bitrate: 500000,
            approxDurationMs: '65000',
            url: baseUrl + '/yt/progressive-18.mp4',
          },
        ],
        adaptiveFormats: [
          {
            itag: 137,
            mimeType: 'video/mp4; codecs="avc1.640028"',
            height: 1080,
            fps: 30,
            bitrate: 4000000,
            contentLength: String(videoBytes.length),
            url: baseUrl + '/yt/video-137.mp4',
          },
          {
            itag: 140,
            mimeType: 'audio/mp4; codecs="mp4a.40.2"',
            bitrate: 128000,
            contentLength: String(audioBytes.length),
            url: baseUrl + '/yt/audio-140.m4a',
          },
        ],
      },
    };
  };

  const tabId = makeTab();
  const pageUrl = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
  notify(
    {
      type: 'pageMedia',
      pageUrl,
      title: 'YouTube - old tab title',
      items: [{ url: 'https://rr1---sn-test.googlevideo.com/videoplayback?itag=18', tag: 'VIDEO', resolution: 360 }],
    },
    { id: EXT_ID, tab: { id: tabId }, frameId: 0 }
  );
  // Raw googlevideo range responses from the player must not become items.
  headersResponse({
    tabId,
    url: 'https://rr1---sn-test.googlevideo.com/videoplayback?itag=137&range=0-1000',
    type: 'xmlhttprequest',
    statusCode: 206,
    originUrl: pageUrl,
    responseHeaders: headerList({
      'Content-Type': 'video/mp4',
      'Content-Length': '1001',
      'Content-Range': 'bytes 0-1000/80811999',
    }),
  });

  const loaded = await waitForItem(tabId, (i) => i.kind === 'youtube' && i.ytInfo && !i.ytInfo.loading && i.ytInfo.formats.length > 0);
  assert.equal(loaded.url, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  assert.equal(loaded.ytInfo.videoId, 'dQw4w9WgXcQ');
  assert.equal(loaded.ytInfo.author, 'Demo Channel');
  assert.equal(loaded.title, 'YouTube: Test / Clip?');
  assert.equal(loaded.duration, 65);
  assert.equal(loaded.resolution, 1080);
  assert.deepEqual(
    loaded.ytInfo.formats.map((f) => ({ id: f.id, kind: f.kind, height: f.height })),
    [
      { id: 'mux-137-140', kind: 'mux', height: 1080 },
      { id: 'direct-18', kind: 'direct', height: 360 },
    ]
  );
  for (const f of loaded.ytInfo.formats) {
    assert.equal('url' in f, false);
    assert.equal('videoUrl' in f, false);
    assert.equal('audioUrl' in f, false);
    assert.equal(JSON.stringify(f).includes('/yt/'), false, 'playback URLs stay in the background');
  }
  assert.equal(JSON.stringify(loaded.ytInfo).includes('googlevideo'), false);

  const media = await call({ type: 'getMedia', tabId });
  assert.equal(media.items.length, 1, 'only the YouTube item is listed; raw chunks are ignored');
  assert.equal(media.items[0].kind, 'youtube');

  // Progressive format: handed straight to Firefox's download manager.
  const beforeDirect = env.downloads.length;
  const directStart = await call({ type: 'startYoutube', tabId, id: loaded.id, formatId: 'direct-18' });
  assert.equal(directStart.ok, true);
  assert.equal(directStart.job.type, 'youtube');
  assert.equal(directStart.job.state, 'downloading');
  assert.equal(env.downloads.length, beforeDirect + 1);
  const directDl = env.downloads[env.downloads.length - 1];
  assert.equal(directDl.opts.url, baseUrl + '/yt/progressive-18.mp4');
  assert.equal(directDl.opts.filename, 'YouTube Test Clip - 360p.mp4');
  assert.equal(directDl.opts.headers, undefined);
  assert.equal(directDl.opts.saveAs, undefined);
  emitDownloadChanged(directDl.id, { state: { current: 'complete' } });
  const directDone = await waitJob(directStart.jobId, (j) => j.state === 'done');
  assert.equal(directDone.filename, 'YouTube Test Clip - 360p.mp4');

  // Adaptive 1080p: video + audio fetched, muxed into one fragmented MP4.
  const beforeMux = env.downloads.length;
  const muxStart = await call({ type: 'startYoutube', tabId, id: loaded.id, formatId: 'mux-137-140' });
  assert.equal(muxStart.ok, true);
  assert.equal(muxStart.job.type, 'youtube');
  assert.ok(['preparing', 'downloading'].includes(muxStart.job.state));
  const saving = await waitJob(muxStart.jobId, (j) => j.state === 'saving');
  assert.equal(saving.filename, 'YouTube Test Clip - 1080p.mp4');
  assert.equal(saving.resolution, 1080);
  assert.equal(saving.total, videoBytes.length + audioBytes.length);
  assert.equal(saving.bytes, saving.total);
  assert.equal(env.downloads.length, beforeMux + 1);
  const muxDl = env.downloads[env.downloads.length - 1];
  assert.equal(muxDl.opts.filename, 'YouTube Test Clip - 1080p.mp4');
  assert.equal(muxDl.opts.headers, undefined);
  assert.equal(muxDl.opts.saveAs, undefined);
  const muxedBytes = await blobText(muxDl.id);
  const expected = Buffer.from(mp4Lib.muxFragmentedMp4(videoBytes, audioBytes));
  assert.ok(muxedBytes.equals(expected), 'saved blob is the valid muxed fMP4');
  emitDownloadChanged(muxDl.id, { state: { current: 'complete' } });
  const muxDone = await waitJob(muxStart.jobId, (j) => j.state === 'done');
  assert.equal(muxDone.state, 'done');

  const tried = ytMock.requests.filter((r) => r.videoId === 'dQw4w9WgXcQ').map((r) => r.clientName);
  assert.deepEqual(tried, ['IOS_PRODUCER', 'ANDROID_VR'], 'IOS_PRODUCER is primary; legacy IOS is not needed');
});

test('YouTube download rejects incomplete streams instead of saving a corrupt file', async () => {
  ytMock.requests = [];
  ytRoutes = {};
  const videoBytes = buildFmp4({
    trackId: 1,
    handler: 'vide',
    timescale: 90000,
    fragments: [{ seq: 1, decodeTime: 0, payload: 'TRUNC-VIDEO' }],
  });
  const audioBytes = buildFmp4({
    trackId: 1,
    handler: 'soun',
    timescale: 48000,
    fragments: [{ seq: 1, decodeTime: 0, payload: 'TRUNC-AUDIO' }],
  });
  ytRoutes['/yt/video-trunc.mp4'] = { type: 'video/mp4', body: videoBytes, noContentLength: true };
  ytRoutes['/yt/audio-trunc.m4a'] = { type: 'audio/mp4', body: audioBytes };
  ytMock.responder = (body) => {
    const client = body.context && body.context.client ? body.context.client.clientName : '';
    if (client !== 'IOS_PRODUCER') {
      return { playabilityStatus: { status: 'LOGIN_REQUIRED', reason: 'Sign in to confirm you are not a bot' } };
    }
    return {
      playabilityStatus: { status: 'OK' },
      videoDetails: { videoId: body.videoId, title: 'Truncated Demo', author: 'Demo', lengthSeconds: '10' },
      streamingData: {
        formats: [],
        adaptiveFormats: [
          {
            itag: 137,
            mimeType: 'video/mp4; codecs="avc1.640028"',
            height: 1080,
            fps: 30,
            bitrate: 4000000,
            // The player metadata promises more bytes than the server delivers.
            contentLength: String(videoBytes.length + 5000),
            url: baseUrl + '/yt/video-trunc.mp4',
          },
          {
            itag: 140,
            mimeType: 'audio/mp4; codecs="mp4a.40.2"',
            bitrate: 128000,
            contentLength: String(audioBytes.length),
            url: baseUrl + '/yt/audio-trunc.m4a',
          },
        ],
      },
    };
  };

  const tabId = makeTab();
  tabUpdated(tabId, { status: 'loading', url: 'https://www.youtube.com/watch?v=fffffffffff' });
  const item = await waitForItem(
    tabId,
    (i) => i.kind === 'youtube' && i.ytInfo && !i.ytInfo.loading && i.ytInfo.formats.length > 0
  );
  assert.ok(item.ytInfo.formats.some((f) => f.id === 'mux-137-140'));
  const before = env.downloads.length;
  const start = await call({ type: 'startYoutube', tabId, id: item.id, formatId: 'mux-137-140' });
  assert.equal(start.ok, true);
  const failed = await waitJob(start.jobId, (j) => j.state === 'error');
  assert.equal(failed.error, 'network');
  assert.equal(env.downloads.length, before, 'no truncated file may be handed to downloads');
});

test('YouTube fallback client, SPA navigation reset and live refusal', async () => {
  ytMock.requests = [];
  ytRoutes = {};
  ytRoutes['/yt/fallback.mp4'] = { type: 'video/mp4', body: Buffer.from('FALLBACK-MP4') };
  ytMock.responder = (body) => {
    const client = body.context.client.clientName;
    if (body.videoId === 'aaaaaaaaaaa') {
      if (client !== 'IOS') {
        return { playabilityStatus: { status: 'LOGIN_REQUIRED', reason: 'Sign in to confirm you are not a bot' } };
      }
      return {
        playabilityStatus: { status: 'OK' },
        videoDetails: { videoId: body.videoId, title: 'Fallback Video', author: 'Fallback', lengthSeconds: '12' },
        streamingData: {
          formats: [
            {
              itag: 18,
              mimeType: 'video/mp4; codecs="avc1.42001E, mp4a.40.2"',
              qualityLabel: '360p',
              height: 360,
              fps: 30,
              bitrate: 300000,
              url: baseUrl + '/yt/fallback.mp4',
            },
          ],
          adaptiveFormats: [],
        },
      };
    }
    return {
      playabilityStatus: { status: 'LIVE_STREAM' },
      videoDetails: { videoId: body.videoId, title: 'Live Now', isLiveContent: true },
    };
  };

  const tabId = makeTab();
  tabUpdated(tabId, { status: 'loading', url: 'https://youtu.be/aaaaaaaaaaa?si=share' });
  const item = await waitForItem(tabId, (i) => i.kind === 'youtube' && i.ytInfo && !i.ytInfo.loading);
  assert.equal(item.ytInfo.error, '');
  assert.equal(item.ytInfo.title, 'Fallback Video');
  assert.equal(item.url, 'https://www.youtube.com/watch?v=aaaaaaaaaaa');
  assert.equal(item.ytInfo.formats.length, 1);
  const tried = ytMock.requests.filter((r) => r.videoId === 'aaaaaaaaaaa').map((r) => r.clientName);
  assert.deepEqual(tried, ['IOS_PRODUCER', 'ANDROID_VR', 'IOS']);

  // YouTube SPA navigation to another video replaces the stale item.
  tabUpdated(tabId, { url: 'https://www.youtube.com/watch?v=bbbbbbbbbbb' });
  const live = await waitForItem(tabId, (i) => i.kind === 'youtube' && i.ytInfo && i.ytInfo.videoId === 'bbbbbbbbbbb' && !i.ytInfo.loading);
  assert.equal(live.ytInfo.error, 'live');
  assert.equal(live.ytInfo.formats.length, 0);
  const media = await call({ type: 'getMedia', tabId });
  assert.equal(media.items.filter((i) => i.kind === 'youtube').length, 1, 'old video item is removed on navigation');
  assert.equal(media.items[0].ytInfo.error, 'live');
  assert.equal(media.items[0].ytInfo.videoId, 'bbbbbbbbbbb');

  const before = env.downloads.length;
  const refused = await call({ type: 'startYoutube', tabId, id: live.id, formatId: '' });
  assert.equal(refused.ok, false);
  assert.equal(refused.error, 'live');
  assert.equal(env.downloads.length, before);
});

test('live YouTube broadcast with an HLS manifest is labelled live and refused', async () => {
  ytMock.requests = [];
  ytMock.responder = (body) => ({
    playabilityStatus: { status: 'OK' },
    videoDetails: { videoId: body.videoId, title: 'Live Stream', author: 'Channel', isLive: true },
    streamingData: { hlsManifestUrl: baseUrl + '/yt/live.m3u8' },
  });

  const tabId = makeTab();
  tabUpdated(tabId, { status: 'loading', url: 'https://www.youtube.com/live/ccccccccccc' });
  const item = await waitForItem(
    tabId,
    (i) => i.kind === 'youtube' && i.ytInfo && !i.ytInfo.loading
  );
  assert.equal(item.ytInfo.error, '');
  assert.equal(item.ytInfo.live, true);
  assert.equal(item.ytInfo.title, 'Live Stream');
  assert.deepEqual(item.ytInfo.formats, []);
  assert.equal('hlsUrl' in item.ytInfo, false);

  const media = await call({ type: 'getMedia', tabId });
  const shown = media.items.find((i) => i.kind === 'youtube');
  assert.equal(shown.ytInfo.live, true);
  assert.equal('hlsUrl' in shown.ytInfo, false);

  const before = env.downloads.length;
  const refused = await call({ type: 'startYoutube', tabId, id: item.id, formatId: '' });
  assert.equal(refused.ok, false);
  assert.equal(refused.error, 'live');
  assert.equal(env.downloads.length, before);
});

test('YouTube 4K WebM (VP9 + Opus) is muxed into a playable .webm', async () => {
  ytMock.requests = [];
  ytRoutes = {};
  const videoBytes = buildWebm({
    trackNumber: 1,
    trackUid: 1,
    trackType: 1,
    codecId: 'V_VP9',
    width: 3840,
    height: 2160,
    clusters: [
      { timecode: 0, blocks: [{ trackNumber: 1, relativeTimecode: 0, flags: 0x80, data: Buffer.from('WEBM-VIDEO-0') }] },
      { timecode: 1000, blocks: [{ trackNumber: 1, relativeTimecode: 0, flags: 0x80, data: Buffer.from('WEBM-VIDEO-1') }] },
    ],
  });
  const audioBytes = buildWebm({
    trackNumber: 1,
    trackUid: 1,
    trackType: 2,
    codecId: 'A_OPUS',
    codecPrivate: [0x4f, 0x70, 0x75, 0x73],
    channels: 2,
    clusters: [
      { timecode: 0, blocks: [{ trackNumber: 1, relativeTimecode: 0, flags: 0, data: Buffer.from('WEBM-AUDIO-0') }] },
      { timecode: 500, blocks: [{ trackNumber: 1, relativeTimecode: 0, flags: 0, data: Buffer.from('WEBM-AUDIO-1') }] },
    ],
  });
  ytRoutes['/yt/video-315.webm'] = { type: 'video/webm', body: videoBytes };
  ytRoutes['/yt/audio-251.webm'] = { type: 'audio/webm', body: audioBytes };
  ytMock.responder = (body) => {
    const client = body.context && body.context.client ? body.context.client.clientName : '';
    const details = { videoId: body.videoId, title: '4K Demo', author: 'Demo', lengthSeconds: '10' };
    if (client === 'IOS_PRODUCER') {
      return {
        playabilityStatus: { status: 'OK' },
        videoDetails: details,
        streamingData: {
          formats: [],
          adaptiveFormats: [
            {
              itag: 137,
              mimeType: 'video/mp4; codecs="avc1.640028"',
              height: 1080,
              fps: 30,
              bitrate: 4000000,
              contentLength: '120000000',
              url: baseUrl + '/yt/video-137.mp4',
            },
            {
              itag: 140,
              mimeType: 'audio/mp4; codecs="mp4a.40.2"',
              bitrate: 128000,
              contentLength: '3000000',
              url: baseUrl + '/yt/audio-140.m4a',
            },
          ],
        },
      };
    }
    return {
      playabilityStatus: { status: 'OK' },
      videoDetails: details,
      streamingData: {
        formats: [],
        adaptiveFormats: [
          {
            itag: 315,
            mimeType: 'video/webm; codecs="vp09.00.51.08"',
            height: 2160,
            fps: 60,
            bitrate: 26000000,
            contentLength: String(videoBytes.length),
            url: baseUrl + '/yt/video-315.webm',
          },
          {
            itag: 251,
            mimeType: 'audio/webm; codecs="opus"',
            bitrate: 160000,
            contentLength: String(audioBytes.length),
            url: baseUrl + '/yt/audio-251.webm',
          },
        ],
      },
    };
  };

  const tabId = makeTab();
  tabUpdated(tabId, { status: 'loading', url: 'https://www.youtube.com/watch?v=eeeeeeeeeee' });
  const item = await waitForItem(
    tabId,
    (i) => i.kind === 'youtube' && i.ytInfo && !i.ytInfo.loading && i.ytInfo.formats.length > 0
  );
  assert.deepEqual(
    item.ytInfo.formats.map((f) => ({ id: f.id, kind: f.kind, height: f.height, container: f.container })),
    [
      { id: 'webm-315-251', kind: 'mux', height: 2160, container: 'webm' },
      { id: 'mux-137-140', kind: 'mux', height: 1080, container: 'mp4' },
    ],
    'primary MP4 formats are kept and higher WebM qualities are merged from ANDROID_VR'
  );
  const webmClients = ytMock.requests
    .filter((r) => r.videoId === 'eeeeeeeeeee')
    .map((r) => r.clientName);
  assert.deepEqual(webmClients, ['IOS_PRODUCER', 'ANDROID_VR']);
  assert.equal(item.resolution, 2160);
  assert.equal('videoUrl' in item.ytInfo.formats[0], false);
  assert.equal('audioUrl' in item.ytInfo.formats[0], false);

  const before = env.downloads.length;
  const start = await call({ type: 'startYoutube', tabId, id: item.id, formatId: 'webm-315-251' });
  assert.equal(start.ok, true);
  const saving = await waitJob(start.jobId, (j) => j.state === 'saving');
  assert.equal(saving.filename, '4K Demo - 2160p.webm');
  assert.equal(saving.resolution, 2160);
  assert.equal(saving.bytes, saving.total);
  assert.equal(saving.total, videoBytes.length + audioBytes.length);
  assert.equal(env.downloads.length, before + 1);
  const dl = env.downloads[env.downloads.length - 1];
  assert.equal(dl.opts.filename, '4K Demo - 2160p.webm');
  const blob = resolveObjectURL(dl.opts.url);
  assert.equal(blob.type, 'video/webm');
  const saved = await blobText(dl.id);
  const expected = Buffer.from(webmLib.muxWebm(videoBytes, audioBytes));
  assert.ok(saved.equals(expected), 'saved blob is the valid muxed WebM');

  emitDownloadChanged(dl.id, { state: { current: 'complete' } });
  const done = await waitJob(start.jobId, (j) => j.state === 'done');
  assert.equal(done.state, 'done');
});

test('YouTube detection also works from the popup pageUrl hint on a fresh tab', async () => {
  ytMock.requests = [];
  ytRoutes = {};
  ytRoutes['/yt/short.mp4'] = { type: 'video/mp4', body: Buffer.from('SHORT-MP4') };
  ytMock.responder = (body) => ({
    playabilityStatus: { status: 'OK' },
    videoDetails: { videoId: body.videoId, title: 'Short Clip', author: 'Shorts', lengthSeconds: '9' },
    streamingData: {
      formats: [
        {
          itag: 18,
          mimeType: 'video/mp4; codecs="avc1.42001E, mp4a.40.2"',
          qualityLabel: '360p',
          height: 360,
          fps: 30,
          bitrate: 300000,
          url: baseUrl + '/yt/short.mp4',
        },
      ],
      adaptiveFormats: [],
    },
  });
  const tabId = makeTab();
  const first = await call({ type: 'getMedia', tabId, pageUrl: 'https://www.youtube.com/shorts/ccccccccccc' });
  assert.equal(first.ok, true);
  const item = await waitForItem(tabId, (i) => i.kind === 'youtube' && i.ytInfo && !i.ytInfo.loading && i.ytInfo.formats.length > 0);
  assert.equal(item.url, 'https://www.youtube.com/watch?v=ccccccccccc');
  assert.equal(item.title, 'Short Clip');
  assert.equal(item.ytInfo.author, 'Shorts');
});
