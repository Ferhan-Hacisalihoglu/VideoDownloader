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
  baseContentType,
  isPlaylistProbeContentType,
  looksLikePlaylistUrl,
  sniffPlaylistText,
  hostOf,
} = MHUtil;
const { parsePlaylist, sortVariants, pickAudioRendition, variantLabel, ivForSegment } = MHHls;
const MHTS = globalThis.MHTS || {};
const MHYT = globalThis.MHYT || {};
const MHMP4 = globalThis.MHMP4 || {};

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
    const fields = ['contentType', 'size', 'resolution', 'duration', 'title'];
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
    // Keep the first known page/frame URL: it is the Referer the media was
    // actually loaded with (important for iframe embeds and hotlink checks).
    if (!existing.pageUrl && data.pageUrl) {
      existing.pageUrl = data.pageUrl;
      changed = true;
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
    persist();
    updateBadge(tabId);
    broadcast({ type: 'mediaUpdate', tabId });
  }
}

function sanitizeItem(i) {
  let hlsInfo = null;
  if (i.hlsInfo) {
    hlsInfo = { ...i.hlsInfo };
    if (Array.isArray(hlsInfo.variants)) hlsInfo.variants = hlsInfo.variants.map((v) => ({ ...v }));
    if (Array.isArray(hlsInfo.audio)) hlsInfo.audio = hlsInfo.audio.map((a) => ({ ...a }));
    delete hlsInfo.variantUrls;
  }
  let ytInfo = null;
  if (i.ytInfo) {
    const src = i.ytInfo;
    // Playback URLs stay in the background state and are never sent to the
    // popup; only display metadata and format IDs are included.
    ytInfo = {
      videoId: src.videoId || '',
      title: src.title || '',
      author: src.author || '',
      duration: src.duration || 0,
      live: !!src.live,
      loading: !!src.loading,
      error: src.error || '',
      formats: Array.isArray(src.formats)
        ? src.formats.map((f) => ({
            id: f.id,
            kind: f.kind,
            height: f.height || 0,
            fps: f.fps || 0,
            size: f.size || 0,
            label: f.label || '',
            container: f.container || 'mp4',
          }))
        : [],
    };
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
    ytInfo,
  };
}

/* ------------------------------------------------------------------ */
/* Page Referer forwarding for extension-initiated media fetches       */
/* ------------------------------------------------------------------ */

// Many CDNs only serve playlists, segments and keys when the request carries
// the embedding page as Referer. fetch() cannot set Referer (forbidden header),
// so every extension fetch registers its referer + target host here and the
// blocking onBeforeSendHeaders listener below attaches it to our own requests
// only. Normal web page requests are never modified.
const refererSessions = new Map(); // id -> { id, referer, hosts:Set, lastUsed, refs }
let refererSessionSeq = 0;
const REFERER_SESSION_TTL_MS = 60000;
const EXTENSION_ORIGIN = (() => {
  try {
    return new URL(api.runtime.getURL('')).origin;
  } catch (e) {
    return '';
  }
})();

function safeReferer(url) {
  return typeof url === 'string' && /^https?:\/\//i.test(url) ? url : '';
}

function pruneRefererSessions(now) {
  for (const [id, s] of refererSessions) {
    if (s.refs <= 0 && now - s.lastUsed > REFERER_SESSION_TTL_MS) refererSessions.delete(id);
  }
}

function acquireReferer(referer, url) {
  const ref = safeReferer(referer);
  if (!ref) return null;
  const host = hostOf(url);
  const now = Date.now();
  pruneRefererSessions(now);
  for (const s of refererSessions.values()) {
    if (s.referer === ref && s.hosts.has(host)) {
      s.refs += 1;
      s.lastUsed = now;
      return s;
    }
  }
  const s = { id: ++refererSessionSeq, referer: ref, hosts: new Set(host ? [host] : []), lastUsed: now, refs: 1 };
  refererSessions.set(s.id, s);
  return s;
}

function releaseReferer(session) {
  if (!session) return;
  session.refs = Math.max(0, session.refs - 1);
  session.lastUsed = Date.now();
  if (session.refs === 0) refererSessions.delete(session.id);
}

function findRefererSession(url) {
  const host = hostOf(url);
  const now = Date.now();
  pruneRefererSessions(now);
  let match = null;
  let fallback = null;
  for (const s of refererSessions.values()) {
    if (s.refs <= 0) continue;
    if (!fallback || s.lastUsed >= fallback.lastUsed) fallback = s;
    if (s.hosts.has(host) && (!match || s.lastUsed >= match.lastUsed)) match = s;
  }
  if (match) return match;
  // A redirect moved an active fetch to another host: follow the most recent session.
  if (fallback && host) {
    fallback.hosts.add(host);
    return fallback;
  }
  return null;
}

const YOUTUBE_ORIGIN = 'https://www.youtube.com';

function isYouTubeOriginTarget(url) {
  try {
    const u = new URL(url);
    return (u.protocol === 'http:' || u.protocol === 'https:') && MHYT.isYouTubeHostname && MHYT.isYouTubeHostname(u.hostname);
  } catch (e) {
    return false;
  }
}

function handleBeforeSendHeaders(details) {
  try {
    if (!details || typeof details.url !== 'string' || !/^https?:\/\//i.test(details.url)) return;
    if (typeof details.tabId === 'number' && details.tabId >= 0) return; // page request
    const headers = Array.isArray(details.requestHeaders) ? details.requestHeaders : [];
    const originHdr = headers.find((h) => h && typeof h.name === 'string' && h.name.toLowerCase() === 'origin');
    const extUrl = api.runtime.getURL('');
    const originUrl = String(details.originUrl || details.documentUrl || '');
    const fromExtension =
      (extUrl && originUrl.startsWith(extUrl)) ||
      (EXTENSION_ORIGIN && originHdr && String(originHdr.value) === EXTENSION_ORIGIN) ||
      (details.tabId === -1 && !originUrl && !originHdr);
    if (!fromExtension) return;

    // Firefox sends `Origin: moz-extension://...` on the background POST to
    // YouTube's InnerTube player API. YouTube rejects that origin with 403, so
    // rewrite it to the site's own origin (same as a normal youtube.com page).
    const rewriteOrigin =
      !!originHdr &&
      String(originHdr.value) !== YOUTUBE_ORIGIN &&
      isYouTubeOriginTarget(details.url);

    const session = findRefererSession(details.url);
    const rewriteReferer = !!(session && session.referer);
    if (!rewriteOrigin && !rewriteReferer) return;

    let out = headers.map((h) => {
      if (!rewriteOrigin || !h || typeof h.name !== 'string') return h;
      return h.name.toLowerCase() === 'origin' ? { ...h, value: YOUTUBE_ORIGIN } : h;
    });
    if (rewriteReferer) {
      out = out.filter((h) => !(h && typeof h.name === 'string' && h.name.toLowerCase() === 'referer'));
      out.push({ name: 'Referer', value: session.referer });
    }
    return { requestHeaders: out };
  } catch (e) {
    return;
  }
}

/* ------------------------------------------------------------------ */
/* Network fetching helpers                                            */
/* ------------------------------------------------------------------ */

async function fetchText(url, opts = {}) {
  const { signal, timeoutMs = 20000, referer = '' } = opts;
  if (signal && signal.aborted) throw new DOMException('Aborted', 'AbortError');
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const refSession = acquireReferer(referer, url);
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
    releaseReferer(refSession);
  }
}

/** Fetch the first bytes of a response as text (for playlist sniffing). */
async function fetchPrefix(url, opts = {}) {
  const { signal, timeoutMs = 8000, referer = '', maxBytes = 65536 } = opts;
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const refSession = acquireReferer(referer, url);
  try {
    const res = await fetch(url, { credentials: 'include', signal: ctrl.signal, cache: 'no-store' });
    if (!res.ok) return '';
    const ct = res.headers && typeof res.headers.get === 'function' ? String(res.headers.get('content-type') || '') : '';
    if (ct && !isPlaylistProbeContentType(ct) && !/mpegurl|dash\+xml/i.test(ct)) {
      try {
        if (res.body && typeof res.body.cancel === 'function') res.body.cancel().catch(() => {});
      } catch (e) {
        /* ignore */
      }
      return '';
    }
    const decoder = new TextDecoder();
    let out = '';
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      let total = 0;
      try {
        for (;;) {
          const chunk = await reader.read();
          if (!chunk || chunk.done) break;
          const value = chunk.value;
          if (!value || !value.byteLength) continue;
          const take = value.byteLength > maxBytes - total ? value.subarray(0, maxBytes - total) : value;
          out += decoder.decode(take, { stream: true });
          total += take.byteLength;
          if (total >= maxBytes) {
            try {
              await reader.cancel();
            } catch (e) {
              /* ignore */
            }
            break;
          }
        }
      } catch (e) {
        /* keep the prefix we already have */
      }
      out += decoder.decode();
    } else {
      out = (await res.text()).slice(0, maxBytes);
    }
    return out;
  } catch (e) {
    return '';
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
    releaseReferer(refSession);
  }
}

function abortError() {
  return new DOMException('Aborted', 'AbortError');
}

async function fetchBytes(url, opts = {}) {
  const { signal, range, retries = 2, timeoutMs = 30000, referer = '' } = opts;
  const refSession = acquireReferer(referer, url);
  let lastErr = null;
  try {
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
  } finally {
    releaseReferer(refSession);
  }
}

async function getCryptoKey(uri, keyCache, signal, referer) {
  let p = keyCache.get(uri);
  if (!p) {
    p = (async () => {
      const bytes = await fetchBytes(uri, { signal, retries: 2, referer });
      if (bytes.byteLength !== 16) throw new JobError('decrypt');
      return crypto.subtle.importKey('raw', bytes, { name: 'AES-CBC' }, false, ['decrypt']);
    })();
    keyCache.set(uri, p);
    p.catch(() => keyCache.delete(uri));
  }
  return p;
}

async function decryptSegment(data, key, seq, keyCache, signal, referer) {
  if (!key.uri) throw new JobError('decrypt');
  const cryptoKey = await getCryptoKey(key.uri, keyCache, signal, referer);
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
  const ts = tabState(tabId, false);
  const referer = safeReferer(item.pageUrl) || safeReferer(ts && ts.pageUrl);
  try {
    const text = await fetchText(item.url, { timeoutMs: 8000, referer });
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
        audioGroup: v.audioGroup || '',
      }));
      const audio = (Array.isArray(pl.audio) ? pl.audio : [])
        .filter((a) => a && a.uri)
        .map((a) => ({
          groupId: a.groupId || '',
          name: a.name || '',
          language: a.language || '',
          isDefault: !!a.isDefault,
          autoselect: !!a.autoselect,
          channels: a.channels || '',
          uri: a.uri,
        }));
      item.hlsInfo = {
        master: true,
        drm: !!pl.drm,
        variants,
        audio,
        // Variant + audio rendition playlists are children of this master and
        // must not be listed as separate downloads.
        variantUrls: [...variants.map((v) => v.url), ...audio.map((a) => a.uri)],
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
/* YouTube detection & player info                                     */
/* ------------------------------------------------------------------ */

const ytInflight = new Map(); // `${tabId}\n${videoId}` -> Promise

function parseYouTubePageUrl(pageUrl) {
  if (!MHYT.parseYouTubeUrl) return null;
  return MHYT.parseYouTubeUrl(pageUrl);
}

function findYouTubeItem(t, videoId) {
  if (!t || !Array.isArray(t.order)) return null;
  for (const id of t.order) {
    const it = t.items[id];
    if (it && it.kind === 'youtube' && it.ytInfo && it.ytInfo.videoId === videoId) return it;
  }
  return null;
}

function removeOtherYouTubeItems(tabId, keepVideoId) {
  const t = tabState(tabId, false);
  if (!t) return;
  let removed = false;
  for (const id of t.order.slice()) {
    const it = t.items[id];
    if (it && it.kind === 'youtube' && it.ytInfo && it.ytInfo.videoId !== keepVideoId) {
      delete t.items[id];
      removed = true;
    }
  }
  if (removed) {
    t.order = t.order.filter((id) => !!t.items[id]);
    persist();
    updateBadge(tabId);
    broadcast({ type: 'mediaUpdate', tabId });
  }
}

async function fetchYouTubePlayerJson(videoId, client) {
  const req = MHYT.buildPlayerRequest(videoId, client);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    let res;
    try {
      res = await fetch(req.url, {
        method: req.method || 'POST',
        headers: req.headers,
        body: req.body,
        credentials: 'omit',
        cache: 'no-store',
        signal: ctrl.signal,
      });
    } catch (e) {
      if (ctrl.signal.aborted) throw new JobError('timeout');
      throw new JobError('network');
    }
    if (!res.ok) throw new JobError('http');
    try {
      return await res.json();
    } catch (e) {
      throw new JobError('unavailable');
    }
  } finally {
    clearTimeout(timer);
  }
}

async function fetchYouTubeInfo(videoId) {
  const clients = Array.isArray(MHYT.CLIENTS) && MHYT.CLIENTS.length ? MHYT.CLIENTS : [undefined];
  let video = null;
  let lastError = 'unavailable';
  for (let i = 0; i < clients.length; i++) {
    // Once the primary client succeeded, only the next client is consulted to
    // enrich the list with optional WebM qualities.
    if (video && i > 1) break;
    const client = clients[i];
    let data;
    try {
      data = await fetchYouTubePlayerJson(videoId, client);
    } catch (e) {
      if (!video) lastError = codeOfError(e);
      continue;
    }
    const parsed = MHYT.parseYouTubePlayerResponse(data, videoId);
    if (parsed && parsed.ok) {
      if (video) {
        video =
          typeof MHYT.mergeYouTubeWebmFormats === 'function'
            ? MHYT.mergeYouTubeWebmFormats(video, parsed.video)
            : video;
        break;
      }
      video = parsed.video;
      const hasWebm = Array.isArray(video.formats) && video.formats.some((f) => f && f.container === 'webm');
      // Only an IOS_PRODUCER-style primary response needs the extra WebM pass.
      if (i === 0 && !video.live && !hasWebm && clients.length > 1) continue;
      break;
    }
    const err = (parsed && parsed.error) || 'unavailable';
    if (video) continue;
    lastError = err;
    // Live and DRM refusals will not change with another client.
    if (lastError === 'live' || lastError === 'drm') break;
  }
  if (video) return video;
  throw new JobError(lastError);
}

async function ensureYouTubeItem(tabId, pageUrl, hintTitle) {
  const parsed = parseYouTubePageUrl(pageUrl);
  if (!parsed) return null;
  await ready;
  const t = tabState(tabId, true);
  if (!t) return null;
  if (t.dismissed && t.dismissed[parsed.url]) return null;

  const existing = findYouTubeItem(t, parsed.videoId);
  const now = Date.now();
  if (existing && existing.ytInfo) {
    if (existing.ytInfo.loading) return existing;
    if (!existing.ytInfo.error && Array.isArray(existing.ytInfo.formats) && existing.ytInfo.formats.length) return existing;
    if (!existing.ytInfo.error && existing.ytInfo.live && existing.ytInfo.triedAt && now - existing.ytInfo.triedAt < 5000) {
      return existing;
    }
    if (existing.ytInfo.error && existing.ytInfo.triedAt && now - existing.ytInfo.triedAt < 5000) return existing;
  }

  removeOtherYouTubeItems(tabId, parsed.videoId);

  const item =
    existing || {
      id: hashString(parsed.url),
      url: parsed.url,
      kind: 'youtube',
      source: 'page',
      type: 'video',
      contentType: 'video/mp4',
      size: 0,
      resolution: 0,
      duration: 0,
      pageUrl: /^https?:\/\//i.test(pageUrl) ? pageUrl : parsed.url,
      title: hintTitle || '',
      firstSeen: Date.now(),
      ytInfo: null,
    };
  if (!existing) {
    t.items[item.id] = item;
    t.order.unshift(item.id);
    while (t.order.length > MAX_ITEMS_PER_TAB) {
      const oldId = t.order.pop();
      delete t.items[oldId];
    }
  }
  if (hintTitle && !item.title) item.title = hintTitle;
  if (parsed.url && !item.pageUrl) item.pageUrl = parsed.url;
  const prevInfo = existing && existing.ytInfo ? existing.ytInfo : null;
  item.ytInfo = {
    videoId: parsed.videoId,
    title: (prevInfo && prevInfo.title) || '',
    author: (prevInfo && prevInfo.author) || '',
    duration: (prevInfo && prevInfo.duration) || 0,
    live: false,
    loading: true,
    error: '',
    triedAt: (prevInfo && prevInfo.triedAt) || 0,
    formats: prevInfo && Array.isArray(prevInfo.formats) ? prevInfo.formats : [],
  };
  persist();
  updateBadge(tabId);
  broadcast({ type: 'mediaUpdate', tabId });

  const key = tabId + '\n' + parsed.videoId;
  let inflight = ytInflight.get(key);
  if (!inflight) {
    inflight = (async () => {
      try {
        const info = await fetchYouTubeInfo(parsed.videoId);
        const ts = tabState(tabId, false);
        const current = ts && ts.items[item.id];
        if (!current || current !== item) return;
        let maxHeight = 0;
        for (const f of info.formats || []) maxHeight = Math.max(maxHeight, Number(f.height) || 0);
        item.title = info.title || item.title || (ts && ts.title) || hintTitle || '';
        item.duration = info.duration || item.duration || 0;
        item.resolution = maxHeight || item.resolution || 0;
        item.ytInfo = {
          videoId: info.videoId || parsed.videoId,
          title: info.title || '',
          author: info.author || '',
          duration: info.duration || 0,
          live: !!info.live,
          loading: false,
          error: '',
          triedAt: Date.now(),
          formats: Array.isArray(info.formats) ? info.formats : [],
        };
      } catch (e) {
        const ts = tabState(tabId, false);
        const current = ts && ts.items[item.id];
        if (!current || current !== item) return;
        item.ytInfo = {
          ...(item.ytInfo || {}),
          videoId: parsed.videoId,
          loading: false,
          error: codeOfError(e),
          triedAt: Date.now(),
          formats: [],
        };
      } finally {
        ytInflight.delete(key);
        persist();
        updateBadge(tabId);
        broadcast({ type: 'mediaUpdate', tabId });
      }
    })();
    ytInflight.set(key, inflight);
  }
  return item;
}

function kickYouTubeDetection(tabId, pageUrl, title) {
  if (!pageUrl || !MHYT.isYouTubeUrl || !MHYT.isYouTubeUrl(pageUrl)) return;
  if (!parseYouTubePageUrl(pageUrl)) return;
  ensureYouTubeItem(tabId, pageUrl, title || '').catch((e) => {
    console.warn('[MediaHarbor] youtube detect', e);
  });
}

/* ------------------------------------------------------------------ */
/* webRequest detection                                                */
/* ------------------------------------------------------------------ */

const probeCache = new Map(); // `${tabId}\n${url}` -> last probe time
const probeBudget = new Map(); // tabId -> { count, resetAt }
const PROBE_TTL_MS = 30000;
const PROBE_WINDOW_MS = 60000;
const PROBE_MAX_PER_WINDOW = 40;

function probeAllowed(tabId, url) {
  const now = Date.now();
  const key = tabId + '\n' + url;
  const seen = probeCache.get(key);
  if (seen && now - seen < PROBE_TTL_MS) return false;
  let b = probeBudget.get(tabId);
  if (!b || now >= b.resetAt) {
    b = { count: 0, resetAt: now + PROBE_WINDOW_MS };
    probeBudget.set(tabId, b);
  }
  if (b.count >= PROBE_MAX_PER_WINDOW) return false;
  if (probeCache.size > 800) probeCache.clear();
  probeCache.set(key, now);
  b.count += 1;
  return true;
}

function isSegmentNumberName(url) {
  if (isSegmentUrl(url)) return true;
  try {
    const path = new URL(url).pathname || '';
    const name = path.split('/').filter(Boolean).pop() || '';
    return /^(?:\d+|seg|segment|chunk|frag|part|init|slice)[-_]?\d*\.(?:mp4|m4v|m4a|webm)$/i.test(name);
  } catch (e) {
    return false;
  }
}

async function probePlaylist(tabId, url, pageUrl) {
  if (!probeAllowed(tabId, url)) return;
  const t0 = tabState(tabId, false);
  if (t0 && t0.items[hashString(url)]) return;
  const ref = safeReferer(pageUrl);
  const text = await fetchPrefix(url, { referer: ref, maxBytes: 65536, timeoutMs: 8000 });
  const kind = sniffPlaylistText(text);
  if (!kind) return;
  await ready;
  const t = tabState(tabId, false);
  if (t && t.dismissed && t.dismissed[url]) return;
  addItem(tabId, { url, kind, type: 'video', contentType: '', source: 'network', pageUrl: ref });
}

function handleHeaders(details) {
  try {
    if (!details || typeof details.tabId !== 'number' || details.tabId < 0) return;
    const url = details.url;
    if (!/^https?:\/\//i.test(url)) return;
    if (details.statusCode < 200 || details.statusCode >= 400) return;
    if (url.startsWith(api.runtime.getURL(''))) return;
    // YouTube serves its player through range/adaptive googlevideo chunks;
    // those are not standalone files and must never be listed as downloads.
    if (MHYT.isYouTubeChunkUrl && MHYT.isYouTubeChunkUrl(url)) return;

    const ct = headerValue(details.responseHeaders, 'content-type');
    const baseCt = baseContentType(ct);
    let kind = classifyUrl(url);
    if (kind === 'segment' || isSegmentUrl(url)) return;
    // Playlists served from extension-less URLs are recognised by content type
    if (!kind && /mpegurl/i.test(ct)) kind = 'hls';
    if (!kind && /dash\+xml/i.test(ct)) kind = 'dash';

    const rawLen = parseInt(headerValue(details.responseHeaders, 'content-length'), 10) || 0;
    let len = rawLen;
    const contentRange = headerValue(details.responseHeaders, 'content-range');
    const hasRange = !!contentRange;
    // For 206 responses content-length is only the size of the partial range:
    // use the total size advertised in Content-Range (bytes 0-99/12345) instead.
    const totalMatch = /\/(\d+)\s*$/.exec(contentRange);
    const rangeTotal = totalMatch ? parseInt(totalMatch[1], 10) || 0 : 0;
    if (rangeTotal > 0) len = rangeTotal;
    const rtype = details.type || '';
    const pageUrl = details.originUrl || details.documentUrl || '';

    if (kind === 'hls' || kind === 'dash') {
      ready.then(() => {
        addItem(details.tabId, { url, kind, type: 'video', contentType: ct, source: 'network', pageUrl });
      });
      return;
    }

    // Mislabeled playlists (text/plain, octet-stream or no Content-Type on a
    // playlist-looking URL / extension-less XHR): sniff the first bytes.
    if (!kind && isPlaylistProbeContentType(ct) && rtype !== 'media' && rtype !== 'image' && rtype !== 'script' && rtype !== 'stylesheet') {
      let pathHasExt = false;
      try {
        pathHasExt = /\.[a-z0-9]{2,5}$/i.test(new URL(url).pathname || '');
      } catch (e) {
        pathHasExt = false;
      }
      const hint = looksLikePlaylistUrl(url);
      const generic =
        !pathHasExt &&
        rtype === 'xmlhttprequest' &&
        (baseCt === 'text/plain' || baseCt === '') &&
        rawLen <= 4 * 1024 * 1024;
      if (hint || generic) {
        probePlaylist(details.tabId, url, pageUrl).catch(() => {});
        return;
      }
    }

    const isMediaCt = /^(video|audio)\//i.test(ct);
    // MPEG-TS / ISO-BMFF segments are often fetched via XHR with a media type;
    // they are stream segments, never standalone downloads.
    const isSegmentCt = /^(?:video\/(?:mp2t|iso\.segment|vnd\.mp2t)|audio\/(?:mp2t|iso\.segment))/i.test(baseCt);
    const directMediaCt = isMediaCt && !isSegmentCt;
    const RANGE_MIN_TOTAL = 128 * 1024;
    const segName = isSegmentNumberName(url);

    let direct = false;
    if (rtype === 'media') {
      direct = true;
    } else if (directMediaCt) {
      if (kind === 'direct') {
        // Direct media URL: accept plain responses and large range-based
        // progressive loads (custom XHR players), skip tiny chunk requests.
        direct = !hasRange || (rangeTotal >= RANGE_MIN_TOTAL && !segName);
      } else if (!kind) {
        // Extension-less media response fetched via XHR/fetch. Real
        // progressive files advertise a large total size (or use chunked
        // encoding), and range loaders fetch substantial chunks; tiny or
        // unknown-size chunks (fMP4/DASH fragments) and anything requested in
        // a tab that already plays an HLS/DASH stream are segments, not files.
        direct = hasRange
          ? rangeTotal >= RANGE_MIN_TOTAL && (rawLen === 0 || rawLen >= RANGE_MIN_TOTAL)
          : len === 0 || len >= RANGE_MIN_TOTAL;
        if (direct && !hasRange) {
          const ts = tabState(details.tabId, false);
          const hasStream = !!ts && ts.order.some((id) => {
            const it = ts.items[id];
            return it && (it.kind === 'hls' || it.kind === 'dash');
          });
          if (hasStream) direct = false;
        }
      }
    } else if (kind === 'direct' && !hasRange) {
      if (!ct) direct = rtype === 'other';
      else direct = /^(application\/octet-stream|binary\/octet-stream|application\/mp4|application\/ogg)/i.test(baseCt);
    } else if (kind === 'direct' && hasRange && rangeTotal >= RANGE_MIN_TOTAL && !segName) {
      direct = /^(application\/octet-stream|binary\/octet-stream|application\/mp4|application\/ogg)/i.test(baseCt);
    }
    if (!direct) return;
    if (kind !== 'direct' && !isMediaCt && rtype !== 'media') return;
    // Reject obvious non-media payloads served under a media-looking URL
    if (!isMediaCt && ct && /html|json|xml|javascript|css|text\//i.test(ct)) return;

    ready.then(() => {
      if (settings.minSizeKB > 0 && len > 0 && len < settings.minSizeKB * 1024) return;
      const type = /^audio\//i.test(baseCt) || typeFromUrl(url) === 'audio' ? 'audio' : 'video';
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

// Attach the page Referer to the extension's own media fetches (see the
// referer session helpers above). Only requests initiated by this extension
// are touched; page requests pass through untouched.
if (api.webRequest.onBeforeSendHeaders && api.webRequest.onBeforeSendHeaders.addListener) {
  api.webRequest.onBeforeSendHeaders.addListener(
    handleBeforeSendHeaders,
    { urls: ['<all_urls>'], types: ['xmlhttprequest', 'media', 'other', 'object'] },
    ['blocking', 'requestHeaders']
  );
}

/* ------------------------------------------------------------------ */
/* Content-script messages                                             */
/* ------------------------------------------------------------------ */

async function handlePageMedia(msg, sender) {
  await ready;
  const tabId = sender.tab && sender.tab.id;
  if (typeof tabId !== 'number' || tabId < 0) return;
  const t = tabState(tabId, true);
  // Content scripts run in every frame (all_frames). Only the top frame owns
  // the tab's page URL/title and navigation state; subframe URLs are kept on
  // their own items so downloads use the right Referer.
  const frameId = sender && typeof sender.frameId === 'number' ? sender.frameId : 0;
  const isTop = frameId === 0;
  const pageUrl = typeof msg.pageUrl === 'string' && /^https?:\/\//i.test(msg.pageUrl) ? msg.pageUrl : '';
  const title = typeof msg.title === 'string' ? msg.title : '';

  if (isTop && pageUrl) {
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
  if (isTop && title && title !== t.title) {
    t.title = title;
    persist();
  }

  const candidates = Array.isArray(msg.items) ? msg.items : [];
  for (const cand of candidates) {
    if (!cand || typeof cand.url !== 'string') continue;
    if (MHYT.isYouTubeChunkUrl && MHYT.isYouTubeChunkUrl(cand.url)) continue;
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
      pageUrl: pageUrl || t.pageUrl || '',
      title: '',
    });
  }
  // A YouTube video page (including an embedded player in an iframe) is
  // resolved through the player API instead of the raw chunk requests above.
  if (pageUrl && parseYouTubePageUrl(pageUrl)) {
    kickYouTubeDetection(tabId, pageUrl, isTop ? title || t.title : '');
  }
  updateBadge(tabId);
}

function handlePageUnload(msg, tabId, frameId) {
  // Only the top frame leaving resets the tab; iframe unloads must not wipe it.
  if (typeof frameId === 'number' && frameId !== 0) return;
  if (msg && msg.persisted) return; // page kept in the back/forward cache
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

let keepAliveTimer = null;

// Firefox MV3 background pages are event pages: they can be suspended after
// ~30s without extension API activity. A large merge/save could exceed that
// and drop the blob URL mid-download, truncating the saved file.
function updateKeepAlive() {
  let active = false;
  for (const job of jobs.values()) {
    if (
      (job.state === 'preparing' ||
        job.state === 'downloading' ||
        job.state === 'merging' ||
        job.state === 'saving') &&
      !job.finishedAt
    ) {
      active = true;
      break;
    }
  }
  if (active && !keepAliveTimer) {
    keepAliveTimer = setInterval(() => {
      try {
        const p = api.runtime.getPlatformInfo();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } catch (e) {
        /* ignore */
      }
    }, 15000);
    if (typeof keepAliveTimer.unref === 'function') keepAliveTimer.unref();
  } else if (!active && keepAliveTimer) {
    clearInterval(keepAliveTimer);
    keepAliveTimer = null;
  }
}

function broadcastJob(job) {
  broadcast({ type: 'jobUpdate', job: publicJob(job) });
  updateKeepAlive();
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
      if (job.controller) job.controller.abort();
    } catch (e) {
      /* ignore */
    }
    broadcastJob(job);
    if (job.downloadId) {
      try {
        await api.downloads.cancel(job.downloadId);
      } catch (e) {
        /* ignore */
      }
    }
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

async function handleStartYoutube(tabId, itemId, formatId, hintTitle) {
  await ready;
  const t = tabState(tabId, false);
  const item = t && t.items[itemId];
  if (!item) return { ok: false, error: 'missing' };
  if (item.kind !== 'youtube') return { ok: false, error: 'unsupported' };
  const info = item.ytInfo || {};
  if (info.loading) return { ok: false, error: 'notReady' };
  if (info.error) return { ok: false, error: info.error };
  if (info.live) return { ok: false, error: 'live' };
  const formats = Array.isArray(info.formats) ? info.formats : [];
  if (!formats.length) return { ok: false, error: 'unsupported' };
  let fmt = null;
  if (typeof formatId === 'string' && formatId) fmt = formats.find((f) => f && f.id === formatId) || null;
  if (!fmt) fmt = formats[0];
  if (!fmt) return { ok: false, error: 'unsupported' };

  const title = info.title || item.title || t.title || hintTitle || 'YouTube video';
  const resolution = Number(fmt.height) || item.resolution || 0;
  const isWebm = fmt.container === 'webm';
  const container = isWebm ? 'webm' : 'mp4';
  const mimeType = isWebm ? 'video/webm' : 'video/mp4';
  const filename = buildMediaFilename(
    { title, url: item.url, resolution, type: 'video', contentType: mimeType },
    '.' + container
  );

  pruneJobs();

  if (fmt.kind === 'direct') {
    if (typeof fmt.url !== 'string' || !/^https?:\/\//i.test(fmt.url)) return { ok: false, error: 'unsupported' };
    const job = {
      id: newJobId(),
      type: 'youtube',
      tabId,
      state: 'downloading',
      done: 0,
      total: Number(fmt.size) || 0,
      bytes: 0,
      title,
      filename,
      resolution,
      createdAt: Date.now(),
      controller: null,
    };
    let downloadId;
    try {
      downloadId = await api.downloads.download({
        url: fmt.url,
        filename,
        conflictAction: 'uniquify',
        ...(settings.saveAs ? { saveAs: true } : {}),
      });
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

  if (fmt.kind !== 'mux') return { ok: false, error: 'unsupported' };
  if (typeof fmt.videoUrl !== 'string' || typeof fmt.audioUrl !== 'string') return { ok: false, error: 'unsupported' };
  if (isWebm) {
    if (!MHWebM || typeof MHWebM.muxWebmBlobs !== 'function') return { ok: false, error: 'unsupported' };
  } else if (!MHMP4 || typeof MHMP4.muxFragmentedMp4Parts !== 'function') {
    return { ok: false, error: 'unsupported' };
  }

  const job = {
    id: newJobId(),
    type: 'youtube',
    tabId,
    state: 'preparing',
    done: 0,
    total: (Number(fmt.videoSize) || 0) + (Number(fmt.audioSize) || 0),
    bytes: 0,
    title,
    filename,
    resolution,
    createdAt: Date.now(),
    controller: new AbortController(),
  };
  jobs.set(job.id, job);
  broadcastJob(job);

  runYouTubeMuxJob(job, fmt, filename).catch((err) => {
    job.state = 'error';
    job.error = codeOfError(err);
    job.errorDetail = String((err && err.message) || err || '');
    job.finishedAt = Date.now();
    broadcastJob(job);
  });

  return { ok: true, jobId: job.id, job: publicJob(job) };
}

async function fetchStreamBytes(url, opts = {}) {
  const { signal, expectedSize = 0, onProgress } = opts;
  const retries = 2;
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (signal && signal.aborted) throw abortError();
    try {
      let res;
      try {
        res = await fetch(url, { credentials: 'omit', cache: 'no-store', signal });
      } catch (e) {
        if (signal && signal.aborted) throw abortError();
        throw new JobError('network');
      }
      if (!res.ok) {
        const retryable = res.status >= 500 || res.status === 429 || res.status === 408;
        throw new JobError(retryable ? 'network' : 'http');
      }
      const headerLen =
        res.headers && typeof res.headers.get === 'function'
          ? parseInt(res.headers.get('content-length') || '0', 10) || 0
          : 0;
      const expected = headerLen > 0 ? headerLen : expectedSize > 0 ? expectedSize : 0;
      let out = null;
      if (expected > 0 && expected <= 1024 * 1024 * 1024) {
        try {
          out = new Uint8Array(expected);
        } catch (e) {
          out = null;
        }
      }
      const chunks = out ? null : [];
      let loaded = 0;
      if (onProgress) onProgress(0);
      const append = (value) => {
        if (!value || !value.byteLength) return;
        if (out) {
          if (loaded + value.byteLength > out.byteLength) {
            const grown = new Uint8Array(Math.max(out.byteLength * 2, loaded + value.byteLength));
            grown.set(out.subarray(0, loaded), 0);
            out = grown;
          }
          out.set(value, loaded);
        } else {
          chunks.push(value);
        }
        loaded += value.byteLength;
        if (onProgress) onProgress(loaded);
      };
      if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        for (;;) {
          if (signal && signal.aborted) {
            try {
              await reader.cancel();
            } catch (e) {
              /* ignore */
            }
            throw abortError();
          }
          let step;
          try {
            step = await reader.read();
          } catch (e) {
            if (signal && signal.aborted) throw abortError();
            if (e && e.name === 'AbortError') throw e;
            throw new JobError('network');
          }
          if (!step || step.done) break;
          append(step.value);
        }
      } else {
        const buf = new Uint8Array(await res.arrayBuffer());
        append(buf);
      }
      if (!loaded) throw new JobError('empty');
      // A connection that closes early must never be treated as a complete
      // stream: a truncated video or audio track produces a broken file.
      if (headerLen > 0 ? loaded !== headerLen : expectedSize > 0 && loaded !== expectedSize) {
        throw new JobError('network');
      }
      if (!out) {
        out = new Uint8Array(loaded);
        let off = 0;
        for (const c of chunks) {
          out.set(c, off);
          off += c.byteLength;
        }
      } else if (loaded !== out.byteLength) {
        out = out.subarray(0, loaded);
      }
      return out;
    } catch (e) {
      if (signal && signal.aborted) throw abortError();
      if (e && e.name === 'AbortError') throw abortError();
      lastErr = e instanceof JobError ? e : new JobError('network');
      if (lastErr.code !== 'network' || attempt === retries) break;
      if (onProgress) onProgress(0);
      await sleep(300 * (attempt + 1));
    }
  }
  throw lastErr || new JobError('network');
}

async function fetchStreamBlob(url, opts = {}) {
  // High-resolution adaptive streams can be several hundred megabytes or
  // larger. Instead of keeping one huge contiguous Uint8Array in JS memory,
  // small network chunks are compacted into browser-managed Blobs (which
  // Firefox can spill to disk) in batches.
  const { signal, expectedSize = 0, onProgress } = opts;
  const retries = 2;
  const BATCH_BYTES = 8 * 1024 * 1024;
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (signal && signal.aborted) throw abortError();
    try {
      let res;
      try {
        res = await fetch(url, { credentials: 'omit', cache: 'no-store', signal });
      } catch (e) {
        if (signal && signal.aborted) throw abortError();
        throw new JobError('network');
      }
      if (!res.ok) {
        const retryable = res.status >= 500 || res.status === 429 || res.status === 408;
        throw new JobError(retryable ? 'network' : 'http');
      }
      const headerLen =
        res.headers && typeof res.headers.get === 'function'
          ? parseInt(res.headers.get('content-length') || '0', 10) || 0
          : 0;
      const blobs = [];
      let batch = [];
      let batchBytes = 0;
      let loaded = 0;
      if (onProgress) onProgress(0);
      const flush = () => {
        if (!batch.length) return;
        blobs.push(new Blob(batch));
        batch = [];
        batchBytes = 0;
      };
      const append = (value) => {
        if (!value || !value.byteLength) return;
        batch.push(value);
        batchBytes += value.byteLength;
        loaded += value.byteLength;
        if (batchBytes >= BATCH_BYTES) flush();
        if (onProgress) onProgress(loaded);
      };
      if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        for (;;) {
          if (signal && signal.aborted) {
            try {
              await reader.cancel();
            } catch (e) {
              /* ignore */
            }
            throw abortError();
          }
          let step;
          try {
            step = await reader.read();
          } catch (e) {
            if (signal && signal.aborted) throw abortError();
            if (e && e.name === 'AbortError') throw e;
            throw new JobError('network');
          }
          if (!step || step.done) break;
          append(step.value);
        }
      } else {
        const buf = new Uint8Array(await res.arrayBuffer());
        append(buf);
      }
      if (!loaded) throw new JobError('empty');
      if (headerLen > 0 ? loaded !== headerLen : expectedSize > 0 && loaded !== expectedSize) {
        throw new JobError('network');
      }
      flush();
      return { blob: new Blob(blobs, { type: 'video/webm' }), size: loaded };
    } catch (e) {
      if (signal && signal.aborted) throw abortError();
      if (e && e.name === 'AbortError') throw abortError();
      lastErr = e instanceof JobError ? e : new JobError('network');
      if (lastErr.code !== 'network' || attempt === retries) break;
      if (onProgress) onProgress(0);
      await sleep(300 * (attempt + 1));
    }
  }
  throw lastErr || new JobError('network');
}

async function runYouTubeMuxJob(job, fmt, filename) {
  const signal = job.controller.signal;
  try {
    job.state = 'downloading';
    job.bytes = 0;
    job.total = (Number(fmt.videoSize) || 0) + (Number(fmt.audioSize) || 0);
    broadcastJob(job);

    const progress = { video: 0, audio: 0 };
    let lastBroadcast = 0;
    const reporter = (name) => (loaded) => {
      progress[name] = Number(loaded) || 0;
      job.bytes = progress.video + progress.audio;
      const now = Date.now();
      if (now - lastBroadcast > 200) {
        lastBroadcast = now;
        broadcastJob(job);
      }
    };

    const isWebm = fmt.container === 'webm';
    let blob;

    if (isWebm) {
      const [videoRes, audioRes] = await Promise.all([
        fetchStreamBlob(fmt.videoUrl, {
          signal,
          expectedSize: Number(fmt.videoSize) || 0,
          onProgress: reporter('video'),
        }),
        fetchStreamBlob(fmt.audioUrl, {
          signal,
          expectedSize: Number(fmt.audioSize) || 0,
          onProgress: reporter('audio'),
        }),
      ]);
      if (signal.aborted) throw abortError();

      job.total = videoRes.size + audioRes.size;
      job.bytes = job.total;
      job.state = 'merging';
      broadcastJob(job);

      try {
        blob = await MHWebM.muxWebmBlobs(videoRes.blob, audioRes.blob);
      } catch (e) {
        // Fall back to the in-memory muxer for unusual WebM layouts, or to
        // report a clear error for streams that are not valid WebM.
        try {
          const videoBytes = new Uint8Array(await videoRes.blob.arrayBuffer());
          const audioBytes = new Uint8Array(await audioRes.blob.arrayBuffer());
          blob = new Blob(MHWebM.muxWebmParts(videoBytes, audioBytes), { type: 'video/webm' });
        } catch (e2) {
          throw new JobError('unsupported');
        }
      }
    } else {
      const [videoBytes, audioBytes] = await Promise.all([
        fetchStreamBytes(fmt.videoUrl, {
          signal,
          expectedSize: Number(fmt.videoSize) || 0,
          onProgress: reporter('video'),
        }),
        fetchStreamBytes(fmt.audioUrl, {
          signal,
          expectedSize: Number(fmt.audioSize) || 0,
          onProgress: reporter('audio'),
        }),
      ]);
      if (signal.aborted) throw abortError();

      job.total = videoBytes.byteLength + audioBytes.byteLength;
      job.bytes = job.total;
      job.state = 'merging';
      broadcastJob(job);

      let parts;
      try {
        parts = MHMP4.muxFragmentedMp4Parts(videoBytes, audioBytes);
      } catch (e) {
        throw new JobError('unsupported');
      }
      blob = new Blob(parts, { type: 'video/mp4' });
      parts.length = 0;
    }

    const blobUrl = URL.createObjectURL(blob);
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

function concatBytes(parts) {
  let total = 0;
  for (const p of parts) total += p && p.byteLength ? p.byteLength : 0;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    if (!p || !p.byteLength) continue;
    out.set(p, off);
    off += p.byteLength;
  }
  return out;
}

async function runHlsJob(job, item, variantUrl) {
  const signal = job.controller.signal;
  try {
    const t = tabState(job.tabId, false);
    const referer = safeReferer(item.pageUrl) || safeReferer(t && t.pageUrl);
    let playlistUrl = variantUrl || item.url;
    let text = await fetchText(playlistUrl, { signal, referer });
    let pl = parsePlaylist(text, playlistUrl);
    let resolution = job.resolution;
    let audioRendition = null;

    if (pl.master) {
      if (pl.drm) throw new JobError('drm');
      const variants = sortVariants(pl.variants);
      if (!variants.length) throw new JobError('empty');
      const chosen = variants.find((v) => v.url === variantUrl) || variants[0];
      playlistUrl = chosen.url;
      if (chosen.height) resolution = chosen.height;
      job.resolution = resolution;
      if (Array.isArray(pl.audio) && pl.audio.length) {
        // Separate audio rendition (EXT-X-MEDIA:TYPE=AUDIO): pick the default
        // rendition of the variant's AUDIO group. Renditions without a URI
        // mean the audio is muxed into the variant itself.
        audioRendition = pickAudioRendition(pl.audio, chosen.audioGroup || '');
        if (audioRendition && audioRendition.uri === playlistUrl) audioRendition = null;
      }
      text = await fetchText(playlistUrl, { signal, referer });
      pl = parsePlaylist(text, playlistUrl);
      if (pl.master) throw new JobError('unsupported');
    }

    if (pl.drm) throw new JobError('drm');
    if (pl.live) throw new JobError('live');
    const segments = pl.segments || [];
    const n = segments.length;
    if (!n) throw new JobError('empty');

    let audioSegments = [];
    if (audioRendition && audioRendition.uri) {
      const audioText = await fetchText(audioRendition.uri, { signal, referer });
      const audioPl = parsePlaylist(audioText, audioRendition.uri);
      if (audioPl.master) throw new JobError('unsupported');
      if (audioPl.drm) throw new JobError('drm');
      if (audioPl.live) throw new JobError('live');
      audioSegments = audioPl.segments || [];
      if (!audioSegments.length) throw new JobError('empty');
      // Combining separate fMP4 tracks would need a full MP4 muxer.
      if (pl.fmp4 || audioPl.fmp4) throw new JobError('unsupported');
    }

    const tasks = [];
    for (let i = 0; i < n; i++) tasks.push({ list: 0, i, seg: segments[i] });
    for (let i = 0; i < audioSegments.length; i++) tasks.push({ list: 1, i, seg: audioSegments[i] });

    job.total = tasks.length;
    job.done = 0;
    job.state = 'downloading';
    broadcastJob(job);

    const resultsV = new Array(n);
    const resultsA = new Array(audioSegments.length);
    const keyCache = new Map();
    let next = 0;
    let lastBroadcast = 0;

    const worker = async () => {
      for (;;) {
        if (signal.aborted) throw abortError();
        const k = next;
        next += 1;
        if (k >= tasks.length) return;
        const task = tasks[k];
        const seg = task.seg;
        let data = await fetchBytes(seg.url, { signal, range: seg.byteRange, retries: 2, referer });
        if (seg.key && seg.key.method === 'AES-128') {
          data = await decryptSegment(data, seg.key, seg.seq, keyCache, signal, referer);
        }
        if (task.list === 0) resultsV[task.i] = data;
        else resultsA[task.i] = data;
        job.done += 1;
        job.bytes += data.byteLength;
        const now = Date.now();
        if (job.done === tasks.length || now - lastBroadcast > 200) {
          lastBroadcast = now;
          broadcastJob(job);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(HLS_WORKERS, tasks.length) }, worker));

    if (signal.aborted) throw abortError();
    job.state = 'merging';
    broadcastJob(job);

    let parts;
    if (audioSegments.length) {
      // Video and audio arrive as separate MPEG-TS renditions: mux them into
      // one single-program TS so the saved file has both picture and sound.
      const videoBytes = concatBytes(resultsV);
      const audioBytes = concatBytes(resultsA);
      resultsV.fill(null);
      resultsA.fill(null);
      let merged;
      try {
        if (MHTS.hasAudioStream && MHTS.hasAudioStream(videoBytes)) {
          merged = videoBytes; // variant already contains its audio track
        } else {
          merged = MHTS.combineTransportStreams(videoBytes, audioBytes);
        }
      } catch (e) {
        throw new JobError('unsupported');
      }
      parts = [merged];
    } else {
      // Assemble: init segments (EXT-X-MAP) followed by media segments
      parts = [];
      const mapBytes = new Map();
      let lastMapUri = null;
      for (let i = 0; i < n; i++) {
        const seg = segments[i];
        if (seg.map && seg.map.uri && seg.map.uri !== lastMapUri) {
          let init = mapBytes.get(seg.map.uri);
          if (!init) {
            init = await fetchBytes(seg.map.uri, { signal, retries: 2, referer });
            mapBytes.set(seg.map.uri, init);
          }
          parts.push(init);
          lastMapUri = seg.map.uri;
        }
        parts.push(resultsV[i]);
        resultsV[i] = null;
      }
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

async function handleGetMedia(tabId, hintPageUrl) {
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
  let ytPageUrl = (t && t.pageUrl) || '';
  if (!ytPageUrl && typeof hintPageUrl === 'string' && /^https?:\/\//i.test(hintPageUrl)) {
    ytPageUrl = hintPageUrl;
  }
  if (ytPageUrl && parseYouTubePageUrl(ytPageUrl)) {
    try {
      await ensureYouTubeItem(tabId, ytPageUrl, (t && t.title) || '');
    } catch (e) {
      /* the item still carries the error state */
    }
  }

  t = tabState(tabId, false);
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
    if (MHYT.isYouTubeChunkUrl && MHYT.isYouTubeChunkUrl(i.url)) continue;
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
      const frameId = typeof sender.frameId === 'number' ? sender.frameId : 0;
      ready.then(() => handlePageUnload(msg, tabId, frameId));
    }
    return;
  }
  if (!fromExtensionPage) return;

  let work;
  switch (msg.type) {
    case 'getMedia':
      work = handleGetMedia(msg.tabId, msg.pageUrl);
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
    case 'startYoutube':
      work = handleStartYoutube(msg.tabId, msg.id, msg.formatId, msg.title);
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
    if (changeInfo.status === 'loading') {
      const u = changeInfo.url || (tab && tab.url) || '';
      if (/^https?:\/\//i.test(u)) {
        resetTab(tabId, stripHash(u));
        const fresh = tabState(tabId, true);
        if (fresh) {
          fresh.pageUrl = u;
          persist();
        }
        kickYouTubeDetection(tabId, u, (tab && tab.title) || '');
      }
      return;
    }
    if (typeof changeInfo.url === 'string' && /^https?:\/\//i.test(changeInfo.url)) {
      const u = changeInfo.url;
      let cur = tabState(tabId, false);
      const changed = !cur || !cur.pageUrl || stripHash(cur.pageUrl) !== stripHash(u);
      if (changed) {
        if (parseYouTubePageUrl(u)) {
          // YouTube navigates between videos without a full page load.
          resetTab(tabId, null);
          cur = tabState(tabId, true);
          if (cur) {
            cur.pageUrl = u;
            persist();
          }
          kickYouTubeDetection(tabId, u, (tab && tab.title) || '');
        } else if (cur) {
          cur.pageUrl = u;
          persist();
        }
      }
    }
    const t = tabState(tabId, false);
    if (changeInfo.title && changeInfo.title !== (t ? t.title : '')) {
      if (t) {
        t.title = changeInfo.title;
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
