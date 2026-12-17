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
require('../lib/util.js');
require('../lib/hls.js');
require('../background.js');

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
  };

  server = http.createServer((req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    if (path.startsWith('/slow-') && path.endsWith('.ts')) {
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'video/mp2t' });
        res.end('SLOW-' + path + '|');
      }, 250);
      return;
    }
    const route = routes[path];
    if (!route) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': route.type });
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
