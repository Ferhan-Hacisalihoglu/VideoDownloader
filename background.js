/*
 * MediaHarbor background script (Firefox MV3 event page).
 *
 * Responsibilities:
 *  - Detect media requests (direct files, HLS, DASH) through webRequest headers.
 *  - Collect <video>/<audio> sources reported by content.js.
 *  - Persist per-tab detections in storage.session (survives event page suspension).
 *  - Download direct media with the downloads API and HLS streams by fetching
 *    and merging segments (AES-128 decryption supported, DRM is refused).
 */
'use strict';

const api = globalThis.browser || globalThis.chrome;
const {
  DEFAULT_SETTINGS,
  classifyUrl,
  isSegmentUrl,
  typeFromUrl,
  buildMediaFilename,
  hashString,
  stripHash,
  clampSettings,
} = MHUtil;
const { parsePlaylist, sortVariants, variantLabel, ivForSegment } = MHHls;

const STATE_KEY = 'tabsState';
const MAX_ITEMS_PER_TAB = 60;
const MAX_JOBS = 40;
const JOB_TTL_MS = 15 * 60 * 1000;
const HLS_WORKERS = 4;

const state = { tabs: {} };
const jobs = new Map();
const downloadJobs = new Map(); // downloadId -> jobId
let settings = { ...DEFAULT_SETTINGS };
let jobSeq = 0;

class JobError extends Error {
  constructor(code) {
    super(code);
    this.name = 'JobError';
    this.code = code;
  }
}

/* ------------------------------------------------------------------ */
/* Bootstrap / persistence                                             */
/* ------------------------------------------------------------------ */

const ready = (async () => {
  try {
    const [saved, local] = await Promise.all([
      api.storage.session.get(STATE_KEY),
      api.storage.local.get(DEFAULT_SETTINGS),
    ]);
    const persisted = saved && saved[STATE_KEY];
    if (persisted && typeof persisted === 'object' && persisted.tabs && typeof persisted.tabs === 'object') {
      state.tabs = persisted.tabs;
    }
    settings = clampSettings(local);
  } catch (e) {
    console.warn('[MediaHarbor] hydrate failed', e);
  }
})();

let persistTimer = null;
function persist() {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    try {
      const p = api.storage.session.set({ [STATE_KEY]: { tabs: state.tabs } });
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch (e) {
      /* ignore */
    }
  }, 120);
}

api.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  const next = { ...settings };
  let touched = false;
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (changes[key]) {
      next[key] = changes[key].newValue;
      touched = true;
    }
  }
  if (touched) settings = clampSettings(next);
});

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function broadcast(msg) {
  try {
    const p = api.runtime.sendMessage(msg);
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch (e) {
    /* no receiver */
  }
}

function headerValue(headers, name) {
  if (!Array.isArray(headers)) return '';
  const lower = name.toLowerCase();
  for (const h of headers) {
    if (h && typeof h.name === 'string' && h.name.toLowerCase() === lower) {
      return h.value == null ? '' : String(h.value);
    }
  }
  return '';
}

function codeOfError(err) {
  if (err && err.code) return err.code;
  if (err && err.name === 'AbortError') return 'timeout';
  return 'unknown';
}

/* ------------------------------------------------------------------ */
/* Per-tab media state                                                 */
/* ------------------------------------------------------------------ */

function tabState(tabId, create) {
  const key = String(tabId);
  let t = state.tabs[key];
  if (!t && create) {
    t = state.tabs[key] = { pageUrl: '', title: '', items: {}, order: [], dismissed: {}, pendingNav: null };
  }
  return t || null;
}

function itemCount(tabId) {
  const t = state.tabs[String(tabId)];
  return t && Array.isArray(t.order) ? t.order.length : 0;
}

function updateBadge(tabId) {
  try {
    const count = itemCount(tabId);
    const p = api.action.setBadgeText({ tabId, text: count > 0 ? String(Math.min(99, count)) : '' });
    if (p && typeof p.catch === 'function') p.catch(() => {});
    const p2 = api.action.setBadgeBackgroundColor({ tabId, color: '#4f46e5' });
    if (p2 && typeof p2.catch === 'function') p2.catch(() => {});
  } catch (e) {
    /* tab may be gone */
  }
}

function resetTab(tabId, pendingNav) {
  const key = String(tabId);
  state.tabs[key] = {
    pageUrl: '',
    title: '',
    items: {},
    order: [],
    dismissed: {},
    pendingNav: pendingNav || null,
  };
  persist();
  updateBadge(tabId);
  broadcast({ type: 'mediaUpdate', tabId });
}

function isKnownVariantOfExisting(t, url) {
  for (const id of t.order) {
    const other = t.items[id];
    if (!other || other.url === url || !other.hlsInfo) continue;
    if (Array.isArray(other.hlsInfo.variantUrls) && other.hlsInfo.variantUrls.includes(url)) return true;
  }
  return false;
}

function addItem(tabId, data) {
  if (typeof tabId !== 'number' || tabId < 0 || !data || typeof data.url !== 'string') return null;
  const t = tabState(tabId, true);
  const url = data.url;
  const id = hashString(url);
  if (t.dismissed && t.dismissed[url]) return null;

  const existing = t.items[id];
  if (existing) {
    let changed = false;
    const fields = ['contentType', 'size', 'resolution', 'duration', 'title', 'pageUrl'];
    for (const f of fields) {
      const val = data[f];
      if (val == null || val === '' || val === 0) continue;
      if (existing[f] !== val) {
        // Do not let a page-reported 0/unknown value overwrite richer data
        if (f === 'size' && !data.size) continue;
        existing[f] = val;
        changed = true;
      }
    }
    if (data.source === 'network' && existing.source !== 'network') {
      existing.source = 'network';
      changed = true;
    }
    if (data.type && data.type !== existing.type && data.type !== 'video') {
      existing.type = data.type;
      changed = true;
    }
    if (existing.kind === 'hls' && !existing.hlsInfo && !existing.enriching) {
      const now = Date.now();
      if (!existing.hlsTriedAt || now - existing.hlsTriedAt > 10000) enrichHls(existing, tabId);
    }
    if (changed) persist();
    return existing;
  }

  if (data.kind === 'hls' && isKnownVariantOfExisting(t, url)) return null;

  const item = {
    id,
    url,
    kind: data.kind || 'direct',
    source: data.source || 'network',
    type: data.type || 'video',
    contentType: data.contentType || '',
    size: data.size || 0,
    resolution: data.resolution || 0,
    duration: data.duration || 0,
    pageUrl: data.pageUrl || t.pageUrl || '',
    title: data.title || '',
    firstSeen: Date.now(),
  };
  t.items[id] = item;
  t.order.unshift(id);
  while (t.order.length > MAX_ITEMS_PER_TAB) {
    const oldId = t.order.pop();
    delete t.items[oldId];
  }
  persist();
  updateBadge(tabId);
  broadcast({ type: 'mediaUpdate', tabId });
  if (item.kind === 'hls') enrichHls(item, tabId);
  return item;
}

function cleanupVariantItems(tabId, master) {
  const t = tabState(tabId, false);
  if (!t || !master || !master.hlsInfo || !Array.isArray(master.hlsInfo.variantUrls)) return;
  const variants = new Set(master.hlsInfo.variantUrls);
  let removed = false;
  for (const id of t.order.slice()) {
    const it = t.items[id];
    if (it && it !== master && variants.has(it.url)) {
      delete t.items[id];
      removed = true;
    }
  }
  if (removed) {
    t.order = t.order.filter((id) => !!t.items[id]);
    updateBadge(tabId);
  }
}

function sanitizeItem(i) {
  let hlsInfo = null;
  if (i.hlsInfo) {
    hlsInfo = { ...i.hlsInfo };
    if (Array.isArray(hlsInfo.variants)) hlsInfo.variants = hlsInfo.variants.map((v) => ({ ...v }));
    delete hlsInfo.variantUrls;
  }
  return {
    id: i.id,
    url: i.url,
    kind: i.kind,
    source: i.source,
    type: i.type,
    contentType: i.contentType || '',
    size: i.size || 0,
    resolution: i.resolution || 0,
    duration: i.duration || 0,
    title: i.title || '',
    pageUrl: i.pageUrl || '',
    hlsInfo,
  };
}

/* ------------------------------------------------------------------ */
/* Network fetching helpers                                            */
/* ------------------------------------------------------------------ */

async function fetchText(url, opts = {}) {
  const { signal, timeoutMs = 20000 } = opts;
  if (signal && signal.aborted) throw new DOMException('Aborted', 'AbortError');
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    let res;
    try {
      res = await fetch(url, { credentials: 'include', signal: ctrl.signal, cache: 'no-store' });
    } catch (e) {
      if (signal && signal.aborted) throw new DOMException('Aborted', 'AbortError');
      throw new JobError(ctrl.signal.aborted ? 'timeout' : 'network');
    }
    if (!res.ok) throw new JobError('http');
    return await res.text();
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

function abortError() {
  return new DOMException('Aborted', 'AbortError');
}

async function fetchBytes(url, opts = {}) {
  const { signal, range, retries = 2, timeoutMs = 30000 } = opts;
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (signal && signal.aborted) throw abortError();
    const ctrl = new AbortController();
    const onAbort = () => ctrl.abort();
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let retryable = false;
    try {
      const headers = {};
      if (range) headers.Range = 'bytes=' + range.offset + '-' + (range.offset + range.length - 1);
      const res = await fetch(url, { credentials: 'include', signal: ctrl.signal, headers, cache: 'no-store' });
      if (!res.ok) {
        const retryStatus = res.status >= 500 || res.status === 429 || res.status === 408;
        lastErr = new JobError(retryStatus ? 'network' : 'http');
        retryable = retryStatus;
        if (!retryStatus) throw lastErr;
      } else {
        const buf = new Uint8Array(await res.arrayBuffer());
        if (!buf.byteLength) throw new JobError('network');
        if (range && res.status === 200) {
          // The server ignored our Range header and sent the whole resource:
          // cut the requested slice out ourselves.
          const slice = buf.subarray(range.offset, range.offset + range.length);
          if (slice.byteLength !== range.length) throw new JobError('http');
          return slice.slice();
        }
        return buf;
      }
    } catch (e) {
      if (signal && signal.aborted) throw abortError();
      if (e instanceof JobError) {
        if (e.code !== 'network') throw e;
        lastErr = e;
      } else {
        lastErr = new JobError(ctrl.signal.aborted ? 'timeout' : 'network');
      }
      retryable = true;
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
    if (!retryable || attempt === retries) break;
    // short backoff, but wake up early if the job is cancelled
    await sleep(300 * (attempt + 1));
  }
  throw lastErr || new JobError('network');
}

async function getCryptoKey(uri, keyCache, signal) {
  let p = keyCache.get(uri);
  if (!p) {
    p = (async () => {
      const bytes = await fetchBytes(uri, { signal, retries: 2 });
      if (bytes.byteLength !== 16) throw new JobError('decrypt');
      return crypto.subtle.importKey('raw', bytes, { name: 'AES-CBC' }, false, ['decrypt']);
    })();
    keyCache.set(uri, p);
    p.catch(() => keyCache.delete(uri));
  }
  return p;
}

async function decryptSegment(data, key, seq, keyCache, signal) {
  if (!key.uri) throw new JobError('decrypt');
  const cryptoKey = await getCryptoKey(key.uri, keyCache, signal);
  const iv = ivForSegment(key, seq);
  try {
    const plain = await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, cryptoKey, data);
    return new Uint8Array(plain);
  } catch (e) {
    if (signal && signal.aborted) throw abortError();
    throw new JobError('decrypt');
  }
}

/* ------------------------------------------------------------------ */
/* HLS playlist enrichment                                             */
/* ------------------------------------------------------------------ */

async function enrichHls(item, tabId) {
  if (!item || item.kind !== 'hls' || item.hlsInfo || item.enriching) return;
  item.enriching = true;
  item.hlsTriedAt = Date.now();
  try {
    const text = await fetchText(item.url, { timeoutMs: 8000 });
    const pl = parsePlaylist(text, item.url);
    if (pl.master) {
      const sorted = sortVariants(pl.variants);
      const variants = sorted.map((v) => ({
        url: v.url,
        bandwidth: v.bandwidth,
        resolution: v.resolution,
        width: v.width,
        height: v.height,
        codecs: v.codecs,
        label: variantLabel(v),
      }));
      item.hlsInfo = {
        master: true,
        drm: !!pl.drm,
        variants,
        variantUrls: variants.map((v) => v.url),
      };
      cleanupVariantItems(tabId, item);
    } else {
      item.hlsInfo = {
        master: false,
        drm: !!pl.drm,
        live: !!pl.live,
        encrypted: !!pl.encrypted,
        fmp4: !!pl.fmp4,
        segments: pl.segments.length,
        duration: Math.round(pl.totalDuration || 0),
      };
      if (pl.totalDuration > 0 && !item.duration) item.duration = Math.round(pl.totalDuration);
    }
    item.hlsError = '';
  } catch (e) {
    item.hlsError = codeOfError(e);
  } finally {
    item.enriching = false;
    persist();
    broadcast({ type: 'mediaUpdate', tabId });
  }
}

/* ------------------------------------------------------------------ */
/* webRequest detection                                                */
/* ------------------------------------------------------------------ */

function handleHeaders(details) {
  try {
    if (!details || typeof details.tabId !== 'number' || details.tabId < 0) return;
    const url = details.url;
    if (!/^https?:\/\//i.test(url)) return;
    if (details.statusCode < 200 || details.statusCode >= 400) return;
    if (url.startsWith(api.runtime.getURL(''))) return;

    const ct = headerValue(details.responseHeaders, 'content-type');
    let kind = classifyUrl(url);
    if (kind === 'segment' || isSegmentUrl(url)) return;
    // Playlists served from extension-less URLs are recognised by content type
    if (!kind && /mpegurl/i.test(ct)) kind = 'hls';
    if (!kind && /dash\+xml/i.test(ct)) kind = 'dash';

    let len = parseInt(headerValue(details.responseHeaders, 'content-length'), 10) || 0;
    const contentRange = headerValue(details.responseHeaders, 'content-range');
    const hasRange = !!contentRange;
    // For 206 responses content-length is only the size of the partial range:
    // use the total size advertised in Content-Range (bytes 0-99/12345) instead.
    const totalMatch = /\/(\d+)\s*$/.exec(contentRange);
    if (totalMatch) {
      const totalLen = parseInt(totalMatch[1], 10) || 0;
      if (totalLen > 0) len = totalLen;
    }
    const rtype = details.type || '';
    const pageUrl = details.originUrl || details.documentUrl || '';

    if (kind === 'hls' || kind === 'dash') {
      ready.then(() => {
        addItem(details.tabId, { url, kind, type: 'video', contentType: ct, source: 'network', pageUrl });
      });
      return;
    }

    const isMediaCt = /^(video|audio)\//i.test(ct);
    let direct = false;
    if (rtype === 'media') {
      direct = true;
    } else if (kind === 'direct' && !hasRange) {
      if (isMediaCt) direct = true;
      else if (!ct) direct = rtype === 'other';
      else direct = /^(application\/octet-stream|binary\/octet-stream|application\/mp4|application\/ogg)/i.test(ct);
    }
    if (!direct) return;
    if (kind !== 'direct' && !isMediaCt && rtype !== 'media') return;
    // Reject obvious non-media payloads served under a media-looking URL
    if (!isMediaCt && ct && /html|json|xml|javascript|css|text\//i.test(ct)) return;

    ready.then(() => {
      if (settings.minSizeKB > 0 && len > 0 && len < settings.minSizeKB * 1024) return;
      const type = /^audio\//i.test(ct) || typeFromUrl(url) === 'audio' ? 'audio' : 'video';
      addItem(details.tabId, {
        url,
        kind: 'direct',
        type,
        contentType: ct,
        size: len,
        source: 'network',
        pageUrl,
      });
    });
  } catch (e) {
    /* never let a listener error break requests */
  }
}

api.webRequest.onHeadersReceived.addListener(handleHeaders, {
  urls: ['<all_urls>'],
  types: ['media', 'xmlhttprequest', 'other', 'object'],
});

/* ------------------------------------------------------------------ */
/* Content-script messages                                             */
/* ------------------------------------------------------------------ */

async function handlePageMedia(msg, sender) {
  await ready;
  const tabId = sender.tab && sender.tab.id;
  if (typeof tabId !== 'number' || tabId < 0) return;
  const t = tabState(tabId, true);
  const pageUrl = typeof msg.pageUrl === 'string' && /^https?:\/\//i.test(msg.pageUrl) ? msg.pageUrl : '';
  const title = typeof msg.title === 'string' ? msg.title : '';

  if (pageUrl) {
    const cmp = stripHash(pageUrl);
    if (t.pendingNav) {
      if (cmp === t.pendingNav) {
        t.pendingNav = null;
      } else if (t.pageUrl && stripHash(t.pageUrl) !== cmp) {
        // A navigation started earlier but the document changed again
        t.pendingNav = null;
      }
    }
    if (t.pageUrl !== pageUrl) {
      t.pageUrl = pageUrl;
      persist();
    }
  }
  if (title && title !== t.title) {
    t.title = title;
    persist();
  }

  const candidates = Array.isArray(msg.items) ? msg.items : [];
  for (const cand of candidates) {
    if (!cand || typeof cand.url !== 'string') continue;
    const kind = classifyUrl(cand.url);
    if (kind === 'segment') continue;
    const resolvedKind = kind === 'hls' ? 'hls' : kind === 'dash' ? 'dash' : 'direct';
    addItem(tabId, {
      url: cand.url,
      kind: resolvedKind,
      type: cand.tag === 'AUDIO' ? 'audio' : 'video',
      resolution: Number(cand.resolution) || 0,
      duration: Number.isFinite(cand.duration) ? Math.round(cand.duration) : 0,
      source: 'page',
      pageUrl,
      title: '',
    });
  }
  updateBadge(tabId);
}

function handlePageUnload(msg, tabId) {
  const t = tabState(tabId, false);
  if (!t) return;
  const pageUrl = typeof msg.pageUrl === 'string' ? msg.pageUrl : '';
  if (!t.pageUrl || stripHash(t.pageUrl) === stripHash(pageUrl)) {
    resetTab(tabId, null);
  }
}

/* ------------------------------------------------------------------ */
/* Jobs                                                                */
/* ------------------------------------------------------------------ */

function pruneJobs() {
  const now = Date.now();
  const finished = [];
  for (const [id, job] of jobs) {
    const done = job.state === 'done' || job.state === 'error' || job.state === 'canceled';
    if (done && now - (job.finishedAt || job.createdAt) > JOB_TTL_MS) finished.push([id, job]);
  }
  finished.sort((a, b) => (a[1].finishedAt || 0) - (b[1].finishedAt || 0));
  for (const [id, job] of finished) {
    jobs.delete(id);
    if (job.downloadId) downloadJobs.delete(job.downloadId);
  }
  while (jobs.size > MAX_JOBS) {
    const oldest = jobs.keys().next().value;
    const job = jobs.get(oldest);
    if (job && ['preparing', 'downloading', 'merging', 'saving'].includes(job.state) && !job.finishedAt) break;
    jobs.delete(oldest);
    if (job && job.downloadId) downloadJobs.delete(job.downloadId);
  }
}

function newJobId() {
  jobSeq += 1;
  return 'job-' + Date.now().toString(36) + '-' + jobSeq;
}

function publicJob(j) {
  return {
    id: j.id,
    tabId: j.tabId,
    type: j.type,
    state: j.state,
    done: j.done || 0,
    total: j.total || 0,
    bytes: j.bytes || 0,
    title: j.title || '',
    filename: j.filename || '',
    resolution: j.resolution || 0,
    error: j.error || '',
    errorDetail: j.errorDetail || '',
    createdAt: j.createdAt,
  };
}

function broadcastJob(job) {
  broadcast({ type: 'jobUpdate', job: publicJob(job) });
}

function finishJob(job, newState) {
  job.state = newState;
  job.finishedAt = Date.now();
  if (job.blobUrl) {
    try {
      URL.revokeObjectURL(job.blobUrl);
    } catch (e) {
      /* ignore */
    }
    job.blobUrl = '';
  }
  broadcastJob(job);
}

function mapDownloadError(errCode) {
  if (!errCode) return 'unknown';
  if (/NETWORK/.test(errCode)) return 'network';
  if (/SERVER|FORBIDDEN|HTTP|FILE/.test(errCode)) return 'http';
  return 'unknown';
}

async function handleGetJobs(tabId) {
  await ready;
  pruneJobs();
  const list = [];
  for (const job of jobs.values()) {
    if (job.tabId === tabId) list.push(publicJob(job));
  }
  list.sort((a, b) => b.createdAt - a.createdAt);
  return { ok: true, jobs: list };
}

async function handleCancelJob(jobId) {
  await ready;
  const job = jobs.get(jobId);
  if (!job) return { ok: false, error: 'missing' };
  if (['preparing', 'downloading', 'merging'].includes(job.state)) {
    job.state = 'canceled';
    job.finishedAt = Date.now();
    try {
      job.controller.abort();
    } catch (e) {
      /* ignore */
    }
    broadcastJob(job);
    return { ok: true };
  }
  if (job.state === 'saving' && job.downloadId) {
    try {
      await api.downloads.cancel(job.downloadId);
    } catch (e) {
      /* ignore */
    }
    return { ok: true };
  }
  return { ok: false, error: 'notActive' };
}

async function handleDismissJob(jobId) {
  await ready;
  const job = jobs.get(jobId);
  if (!job) return { ok: true };
  if (!['done', 'error', 'canceled'].includes(job.state)) return { ok: false, error: 'active' };
  jobs.delete(jobId);
  if (job.downloadId) downloadJobs.delete(job.downloadId);
  return { ok: true };
}

/* ------------------------------------------------------------------ */
/* Downloads                                                           */
/* ------------------------------------------------------------------ */

async function handleDownloadDirect(tabId, itemId, hintTitle) {
  await ready;
  const t = tabState(tabId, false);
  const item = t && t.items[itemId];
  if (!item) return { ok: false, error: 'missing' };
  if (item.kind !== 'direct') return { ok: false, error: 'unsupported' };

  pruneJobs();
  const title = item.title || t.title || hintTitle || '';
  const filename = buildMediaFilename({
    title,
    url: item.url,
    resolution: item.resolution,
    type: item.type,
    contentType: item.contentType,
  });
  const job = {
    id: newJobId(),
    type: 'direct',
    tabId,
    state: 'downloading',
    title,
    filename,
    createdAt: Date.now(),
    controller: null,
  };

  const pageUrl = item.pageUrl || t.pageUrl || '';
  const headers = /^https?:\/\//i.test(pageUrl) ? [{ name: 'Referer', value: pageUrl }] : [];
  const baseOpts = {
    url: item.url,
    filename,
    conflictAction: 'uniquify',
    // When the option is off, omit saveAs so Firefox's own download preference applies.
    ...(settings.saveAs ? { saveAs: true } : {}),
  };

  let downloadId;
  try {
    try {
      downloadId = await api.downloads.download(headers.length ? { ...baseOpts, headers } : baseOpts);
    } catch (e) {
      if (!headers.length) throw e;
      downloadId = await api.downloads.download(baseOpts);
    }
  } catch (e) {
    job.state = 'error';
    job.error = 'start';
    job.errorDetail = String((e && e.message) || e || '');
    job.finishedAt = Date.now();
    jobs.set(job.id, job);
    broadcastJob(job);
    return { ok: false, error: 'start', message: job.errorDetail };
  }

  job.downloadId = downloadId;
  jobs.set(job.id, job);
  downloadJobs.set(downloadId, job.id);
  broadcastJob(job);
  return { ok: true, jobId: job.id, job: publicJob(job) };
}

async function handleStartHls(tabId, itemId, variantUrl, hintTitle) {
  await ready;
  const t = tabState(tabId, false);
  const item = t && t.items[itemId];
  if (!item) return { ok: false, error: 'missing' };
  if (item.kind !== 'hls') return { ok: false, error: 'unsupported' };

  let chosenVariant = typeof variantUrl === 'string' && /^https?:\/\//i.test(variantUrl) ? variantUrl : '';
  let chosenHeight = 0;
  if (chosenVariant && chosenVariant !== item.url) {
    const match = item.hlsInfo && Array.isArray(item.hlsInfo.variants)
      ? item.hlsInfo.variants.find((v) => v.url === chosenVariant)
      : null;
    if (match) {
      chosenHeight = match.height || 0;
    } else {
      chosenVariant = '';
    }
  }

  pruneJobs();
  const job = {
    id: newJobId(),
    type: 'hls',
    tabId,
    state: 'preparing',
    done: 0,
    total: 0,
    bytes: 0,
    title: item.title || t.title || hintTitle || '',
    filename: '',
    resolution: chosenHeight || item.resolution || 0,
    createdAt: Date.now(),
    controller: new AbortController(),
  };
  jobs.set(job.id, job);
  broadcastJob(job);

  runHlsJob(job, item, chosenVariant).catch((err) => {
    // runHlsJob handles its own errors; this is a last-resort guard
    job.state = 'error';
    job.error = codeOfError(err);
    job.errorDetail = String((err && err.message) || err || '');
    job.finishedAt = Date.now();
    broadcastJob(job);
  });

  return { ok: true, jobId: job.id, job: publicJob(job) };
}

async function runHlsJob(job, item, variantUrl) {
  const signal = job.controller.signal;
  try {
    let playlistUrl = variantUrl || item.url;
    let text = await fetchText(playlistUrl, { signal });
    let pl = parsePlaylist(text, playlistUrl);
    let resolution = job.resolution;

    if (pl.master) {
      if (pl.drm) throw new JobError('drm');
      const variants = sortVariants(pl.variants);
      if (!variants.length) throw new JobError('empty');
      const chosen = variants.find((v) => v.url === variantUrl) || variants[0];
      playlistUrl = chosen.url;
      if (chosen.height) resolution = chosen.height;
      job.resolution = resolution;
      text = await fetchText(playlistUrl, { signal });
      pl = parsePlaylist(text, playlistUrl);
      if (pl.master) throw new JobError('unsupported');
    }

    if (pl.drm) throw new JobError('drm');
    if (pl.live) throw new JobError('live');
    const segments = pl.segments || [];
    const n = segments.length;
    if (!n) throw new JobError('empty');

    job.total = n;
    job.done = 0;
    job.state = 'downloading';
    broadcastJob(job);

    const results = new Array(n);
    const keyCache = new Map();
    let next = 0;
    let lastBroadcast = 0;

    const worker = async () => {
      for (;;) {
        if (signal.aborted) throw abortError();
        const i = next;
        next += 1;
        if (i >= n) return;
        const seg = segments[i];
        let data = await fetchBytes(seg.url, { signal, range: seg.byteRange, retries: 2 });
        if (seg.key && seg.key.method === 'AES-128') {
          data = await decryptSegment(data, seg.key, seg.seq, keyCache, signal);
        }
        results[i] = data;
        job.done += 1;
        job.bytes += data.byteLength;
        const now = Date.now();
        if (job.done === n || now - lastBroadcast > 200) {
          lastBroadcast = now;
          broadcastJob(job);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(HLS_WORKERS, n) }, worker));

    if (signal.aborted) throw abortError();
    job.state = 'merging';
    broadcastJob(job);

    // Assemble: init segments (EXT-X-MAP) followed by media segments
    const parts = [];
    const mapBytes = new Map();
    let lastMapUri = null;
    for (let i = 0; i < n; i++) {
      const seg = segments[i];
      if (seg.map && seg.map.uri && seg.map.uri !== lastMapUri) {
        let init = mapBytes.get(seg.map.uri);
        if (!init) {
          init = await fetchBytes(seg.map.uri, { signal, retries: 2 });
          mapBytes.set(seg.map.uri, init);
        }
        parts.push(init);
        lastMapUri = seg.map.uri;
      }
      parts.push(results[i]);
      results[i] = null;
    }

    const isFmp4 = !!pl.fmp4;
    const blob = new Blob(parts, { type: isFmp4 ? 'video/mp4' : 'video/mp2t' });
    parts.length = 0;
    const blobUrl = URL.createObjectURL(blob);
    const filename = buildMediaFilename(
      {
        title: job.title,
        url: item.url,
        resolution,
        type: 'video',
        contentType: isFmp4 ? 'video/mp4' : 'video/mp2t',
      },
      isFmp4 ? '.mp4' : '.ts'
    );
    job.filename = filename;

    let downloadId;
    try {
      downloadId = await api.downloads.download({
        url: blobUrl,
        filename,
        conflictAction: 'uniquify',
        ...(settings.saveAs ? { saveAs: true } : {}),
      });
    } catch (e) {
      URL.revokeObjectURL(blobUrl);
      throw new JobError('start');
    }
    job.blobUrl = blobUrl;
    job.downloadId = downloadId;
    downloadJobs.set(downloadId, job.id);
    job.state = 'saving';
    broadcastJob(job);
  } catch (err) {
    if (signal.aborted || (err && err.name === 'AbortError')) {
      job.state = 'canceled';
      job.finishedAt = Date.now();
      broadcastJob(job);
      return;
    }
    job.state = 'error';
    job.error = codeOfError(err);
    job.errorDetail = String((err && err.message) || err || '');
    job.finishedAt = Date.now();
    broadcastJob(job);
  }
}

api.downloads.onChanged.addListener((delta) => {
  const jobId = downloadJobs.get(delta.id);
  if (!jobId) return;
  ready.then(() => {
    const job = jobs.get(jobId);
    if (!job) {
      downloadJobs.delete(delta.id);
      return;
    }
    const stateVal = delta.state && delta.state.current;
    if (stateVal === 'complete') {
      downloadJobs.delete(delta.id);
      finishJob(job, 'done');
    } else if (stateVal === 'interrupted') {
      downloadJobs.delete(delta.id);
      const errCode = (delta.error && delta.error.current) || '';
      if (errCode === 'USER_CANCELED' || job.state === 'canceled') {
        finishJob(job, 'canceled');
      } else {
        job.error = mapDownloadError(errCode);
        job.errorDetail = errCode;
        finishJob(job, 'error');
      }
    }
  });
});

/* ------------------------------------------------------------------ */
/* Popup API                                                           */
/* ------------------------------------------------------------------ */

async function handleGetMedia(tabId) {
  await ready;
  try {
    await Promise.race([
      Promise.resolve(api.tabs.sendMessage(tabId, { type: 'scan' })).catch(() => {}),
      sleep(1200),
    ]);
  } catch (e) {
    /* restricted page or no content script */
  }

  let t = tabState(tabId, false);
  let items = t ? t.order.map((id) => t.items[id]).filter(Boolean) : [];
  const now = Date.now();
  const pending = items.filter(
    (i) => i.kind === 'hls' && !i.hlsInfo && !i.enriching && (!i.hlsTriedAt || now - i.hlsTriedAt > 10000)
  );
  if (pending.length) await Promise.allSettled(pending.map((i) => enrichHls(i, tabId)));

  t = tabState(tabId, false);
  items = t ? t.order.map((id) => t.items[id]).filter(Boolean) : [];
  const minBytes = Math.max(0, Number(settings.minSizeKB) || 0) * 1024;
  const list = [];
  for (const i of items) {
    if (!settings.showAudio && i.kind === 'direct' && i.type === 'audio') continue;
    if (i.kind === 'direct' && minBytes > 0 && i.size > 0 && i.size < minBytes) continue;
    list.push(sanitizeItem(i));
  }
  return {
    ok: true,
    items: list,
    total: items.length,
    pageUrl: t ? t.pageUrl : '',
    title: t ? t.title : '',
    settings: { ...settings },
  };
}

async function handleClearTab(tabId) {
  await ready;
  const t = tabState(tabId, false);
  if (t) {
    for (const id of t.order) {
      const it = t.items[id];
      if (it) t.dismissed[it.url] = true;
    }
    t.items = {};
    t.order = [];
    persist();
    updateBadge(tabId);
    broadcast({ type: 'mediaUpdate', tabId });
  }
  try {
    Promise.resolve(api.tabs.sendMessage(tabId, { type: 'reset' })).catch(() => {});
  } catch (e) {
    /* ignore */
  }
  return { ok: true };
}

/* ------------------------------------------------------------------ */
/* Event wiring                                                        */
/* ------------------------------------------------------------------ */

api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return;
  const fromExtensionPage = sender && sender.id === api.runtime.id && !sender.tab;

  if (msg.type === 'pageMedia') {
    handlePageMedia(msg, sender).catch((e) => console.warn('[MediaHarbor] pageMedia', e));
    return;
  }
  if (msg.type === 'pageUnload') {
    if (sender && sender.tab && typeof sender.tab.id === 'number') {
      const tabId = sender.tab.id;
      ready.then(() => handlePageUnload(msg, tabId));
    }
    return;
  }
  if (!fromExtensionPage) return;

  let work;
  switch (msg.type) {
    case 'getMedia':
      work = handleGetMedia(msg.tabId);
      break;
    case 'getJobs':
      work = handleGetJobs(msg.tabId);
      break;
    case 'downloadDirect':
      work = handleDownloadDirect(msg.tabId, msg.id, msg.title);
      break;
    case 'startHls':
      work = handleStartHls(msg.tabId, msg.id, msg.variantUrl, msg.title);
      break;
    case 'cancelJob':
      work = handleCancelJob(msg.jobId);
      break;
    case 'dismissJob':
      work = handleDismissJob(msg.jobId);
      break;
    case 'clearTab':
      work = handleClearTab(msg.tabId);
      break;
    default:
      return;
  }
  work.then(
    (res) => sendResponse(res),
    (err) => sendResponse({ ok: false, error: 'internal', message: String((err && err.message) || err || '') })
  );
  return true;
});

api.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  ready.then(() => {
    const t = tabState(tabId, false);
    if (changeInfo.status === 'loading') {
      const u = changeInfo.url || (tab && tab.url) || '';
      if (/^https?:\/\//i.test(u)) {
        resetTab(tabId, stripHash(u));
      }
      return;
    }
    if (changeInfo.title && changeInfo.title !== (t ? t.title : '')) {
      const ts = tabState(tabId, false);
      // Only track titles for tabs where we already collected media
      if (ts) {
        ts.title = changeInfo.title;
        persist();
      }
    }
  });
});

api.tabs.onRemoved.addListener((tabId) => {
  ready.then(() => {
    delete state.tabs[String(tabId)];
    persist();
  });
});
