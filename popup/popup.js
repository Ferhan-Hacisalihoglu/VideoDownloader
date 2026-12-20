/*
 * MediaHarbor popup UI.
 * All DOM is built with createElement/textContent - no innerHTML with page data.
 */
'use strict';

const api = globalThis.browser || globalThis.chrome;
const {
  formatBytes,
  formatDuration,
  hostOf,
  lastPathSegment,
  extFromUrl,
  extFromContentType,
} = MHUtil;

const ERROR_KEYS = {
  live: 'jobErrorLive',
  drm: 'jobErrorDrm',
  http: 'jobErrorHttp',
  empty: 'jobErrorEmpty',
  decrypt: 'jobErrorDecrypt',
  network: 'jobErrorNetwork',
  timeout: 'jobErrorTimeout',
  unsupported: 'jobErrorUnsupported',
  unavailable: 'jobErrorUnavailable',
  notReady: 'jobErrorNotReady',
  start: 'jobErrorStart',
  missing: 'jobErrorMissing',
  internal: 'jobErrorUnknown',
  unknown: 'jobErrorUnknown',
};

const els = {};
let tabId = null;
let tabUrl = '';
let pageTitle = '';
let items = [];
let jobs = [];
let loading = false;
let loadingToken = 0;
let reloadTimer = null;

function t(key, subs) {
  try {
    const msg = api.i18n.getMessage(key, subs);
    return msg || key;
  } catch (e) {
    return key;
  }
}

function localize() {
  try {
    document.documentElement.lang = api.i18n.getUILanguage() || 'en';
  } catch (e) {
    /* ignore */
  }
  document.title = 'MediaHarbor';
  for (const node of document.querySelectorAll('[data-i18n]')) {
    const key = node.getAttribute('data-i18n');
    const msg = t(key);
    if (msg && msg !== key) node.textContent = msg;
  }
  for (const node of document.querySelectorAll('[data-i18n-title]')) {
    const key = node.getAttribute('data-i18n-title');
    const msg = t(key);
    if (msg && msg !== key) {
      node.title = msg;
      node.setAttribute('aria-label', msg);
    }
  }
}

function el(tag, props, children) {
  const node = document.createElement(tag);
  const p = props || {};
  if (p.class) node.className = p.class;
  if (p.text != null) node.textContent = p.text;
  if (p.attrs) {
    for (const key of Object.keys(p.attrs)) {
      const val = p.attrs[key];
      if (val === true) node.setAttribute(key, '');
      else if (val !== false && val != null) node.setAttribute(key, String(val));
    }
  }
  if (Array.isArray(children)) {
    for (const c of children) if (c) node.append(c);
  } else if (children) {
    node.append(children);
  }
  return node;
}

function cacheEls() {
  els.refreshBtn = document.getElementById('refreshBtn');
  els.optionsBtn = document.getElementById('optionsBtn');
  els.jobsSection = document.getElementById('jobsSection');
  els.jobsList = document.getElementById('jobsList');
  els.count = document.getElementById('count');
  els.clearBtn = document.getElementById('clearBtn');
  els.loading = document.getElementById('loading');
  els.empty = document.getElementById('empty');
  els.errorBox = document.getElementById('errorBox');
  els.list = document.getElementById('list');
}

function showError(msg) {
  els.errorBox.textContent = msg;
  els.errorBox.hidden = false;
}

function hideError() {
  els.errorBox.hidden = true;
  els.errorBox.textContent = '';
}

function setLoading(value) {
  loading = !!value;
  els.loading.hidden = !loading;
  if (loading) els.empty.hidden = true;
}

function renderEmpty() {
  els.empty.hidden = loading || items.length > 0;
  if (!loading && items.length === 0) {
    const hint = els.empty.querySelector('.hint');
    if (hint && els.empty.dataset.customHint) hint.textContent = els.empty.dataset.customHint;
  }
}

/* ------------------------------------------------------------------ */
/* Data loading                                                        */
/* ------------------------------------------------------------------ */

async function loadMedia() {
  if (tabId == null) return;
  const token = ++loadingToken;
  if (items.length === 0) setLoading(true);
  let res;
  try {
    res = await api.runtime.sendMessage({ type: 'getMedia', tabId, pageUrl: tabUrl });
  } catch (e) {
    res = { ok: false, error: 'internal' };
  }
  if (token !== loadingToken) return;
  setLoading(false);
  if (!res || !res.ok) {
    showError(t('loadFailed'));
    renderList();
    return;
  }
  hideError();
  items = Array.isArray(res.items) ? res.items : [];
  if (res.title) pageTitle = res.title;
  renderList();
}

function scheduleReload() {
  if (reloadTimer) clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => {
    reloadTimer = null;
    loadMedia();
  }, 250);
}

async function loadJobs() {
  if (tabId == null) return;
  try {
    const res = await api.runtime.sendMessage({ type: 'getJobs', tabId });
    if (res && res.ok) jobs = Array.isArray(res.jobs) ? res.jobs : [];
  } catch (e) {
    /* ignore */
  }
  renderJobs();
}

function onRuntimeMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'jobUpdate' && msg.job) {
    upsertJob(msg.job);
    renderJobs();
  } else if (msg.type === 'mediaUpdate' && msg.tabId === tabId) {
    scheduleReload();
  }
}

function upsertJob(job) {
  const idx = jobs.findIndex((j) => j.id === job.id);
  if (idx >= 0) jobs[idx] = job;
  else jobs.unshift(job);
}

/* ------------------------------------------------------------------ */
/* Media list rendering                                                */
/* ------------------------------------------------------------------ */

function shortPath(url) {
  let tail = '';
  try {
    tail = lastPathSegment(url);
  } catch (e) {
    tail = '';
  }
  if (tail.length > 42) tail = '…' + tail.slice(-41);
  return tail;
}

function addChips(container, chips) {
  for (const chip of chips) {
    if (!chip || !chip.text) continue;
    container.append(el('span', { class: 'chip' + (chip.tone ? ' ' + chip.tone : ''), text: chip.text }));
  }
}

function youtubeErrorNote(code) {
  if (code === 'live') return { text: t('liveNotDownloadable'), cls: '' };
  if (code === 'drm') return { text: t('drmNotDownloadable'), cls: ' bad' };
  if (code === 'network' || code === 'timeout' || code === 'http') {
    return { text: t('youtubeLoadError'), cls: '' };
  }
  return { text: t('youtubeUnavailableInfo'), cls: '' };
}

function buildCard(item) {
  const info = item.hlsInfo || null;
  const isHls = item.kind === 'hls';
  const isDash = item.kind === 'dash';
  const isYoutube = item.kind === 'youtube';
  const yt = isYoutube && item.ytInfo ? item.ytInfo : null;
  const ytFormats = yt && Array.isArray(yt.formats) ? yt.formats : [];
  const master = isHls && !!info && info.master === true;
  const variants = master && Array.isArray(info.variants) ? info.variants : [];
  const drm = isHls && !!info && info.drm === true;
  const live = (isHls && !!info && info.live === true) || (isYoutube && !!yt && yt.live === true);

  const card = el('article', { class: 'card', attrs: { 'data-id': item.id } });

  // Header row
  let badgeText;
  let badgeClass;
  if (isHls) {
    badgeText = 'HLS';
    badgeClass = 'hls';
  } else if (isDash) {
    badgeText = 'DASH';
    badgeClass = 'dash';
  } else if (isYoutube) {
    badgeText = 'YouTube';
    badgeClass = 'youtube';
  } else if (item.type === 'audio') {
    badgeText = t('badgeAudio');
    badgeClass = 'audio';
  } else {
    badgeText = t('badgeVideo');
    badgeClass = 'video';
  }
  const badge = el('span', { class: 'badge ' + badgeClass, text: badgeText });

  const titleText = (yt && yt.title) || item.title || pageTitle || hostOf(item.url) || t('untitled');
  const subParts = [];
  const host = hostOf(item.url);
  if (isYoutube) {
    if (yt && yt.author) subParts.push(yt.author);
    if (host) subParts.push(host);
  } else {
    if (host) subParts.push(host);
    const tail = shortPath(item.url);
    if (tail && tail !== host) subParts.push(tail);
  }
  const titles = el('div', { class: 'card-titles' }, [
    el('p', { class: 'card-title', text: titleText }),
    el('p', { class: 'card-sub', text: subParts.join(' · '), attrs: { title: item.url } }),
  ]);
  card.append(el('div', { class: 'card-top' }, [badge, titles]));

  // Meta chips
  const chips = [];
  if (item.resolution) chips.push({ text: item.resolution + 'p' });
  if (item.duration) chips.push({ text: formatDuration(item.duration) });
  if (isHls) {
    if (info && info.master) {
      if (variants.length) chips.push({ text: t('qualityCount', [String(variants.length)]), tone: 'good' });
      if (drm) chips.push({ text: t('drmBadge'), tone: 'bad' });
    } else if (info) {
      if (info.live) chips.push({ text: t('liveBadge'), tone: 'warn' });
      else chips.push({ text: t('hlsPlaylistInfo') });
      if (typeof info.segments === 'number' && info.segments > 0) {
        chips.push({ text: t('segmentsCount', [String(info.segments)]) });
      }
      if (info.encrypted) chips.push({ text: t('encryptedBadge'), tone: 'good' });
      if (info.fmp4) chips.push({ text: 'fMP4' });
      if (info.drm) chips.push({ text: t('drmBadge'), tone: 'bad' });
    }
  } else if (isDash) {
    chips.push({ text: 'MPD' });
  } else if (isYoutube) {
    if (live) chips.push({ text: t('liveBadge'), tone: 'warn' });
    if (ytFormats.length) chips.push({ text: t('qualityCount', [String(ytFormats.length)]), tone: 'good' });
    const containers = [];
    for (const f of ytFormats) {
      const c = String((f && f.container) || 'mp4').toUpperCase();
      if (!containers.includes(c)) containers.push(c);
    }
    containers.sort((a, b) => (a === 'MP4' ? -1 : b === 'MP4' ? 1 : a.localeCompare(b)));
    if (containers.length) chips.push({ text: containers.join(' / ') });
  } else {
    if (item.size) chips.push({ text: formatBytes(item.size) });
    const ext = (extFromUrl(item.url) || extFromContentType(item.contentType)).replace('.', '').toUpperCase();
    if (ext) chips.push({ text: ext });
  }
  if (chips.length) {
    const chipRow = el('div', { class: 'chips' });
    addChips(chipRow, chips);
    card.append(chipRow);
  }

  // Notes
  if (drm) {
    card.append(el('p', { class: 'card-note bad', text: t('drmNotDownloadable') }));
  } else if (live) {
    card.append(el('p', { class: 'card-note', text: t('liveNotDownloadable') }));
  } else if (isYoutube) {
    if (yt && yt.loading && !ytFormats.length) {
      card.append(el('p', { class: 'card-note plain', text: t('youtubeLoadingInfo') }));
    } else if (yt && yt.error) {
      const note = youtubeErrorNote(yt.error);
      card.append(el('p', { class: 'card-note' + note.cls, text: note.text }));
    } else if (!ytFormats.length) {
      card.append(el('p', { class: 'card-note', text: t('youtubeUnavailableInfo') }));
    }
  } else if (isHls && !info && item.hlsError) {
    card.append(el('p', { class: 'card-note', text: t('hlsErrorInfo') }));
  } else if (isDash) {
    card.append(el('p', { class: 'card-note plain', text: t('dashInfo') }));
  }

  // Quality selector for HLS master playlists and YouTube formats
  let select = null;
  if (isYoutube && ytFormats.length > 1 && !yt.loading && !yt.error) {
    select = el('select', { attrs: { 'aria-label': t('qualityLabel') } });
    ytFormats.forEach((f) => {
      const parts = [f.label || (f.height ? f.height + 'p' : t('qualityAuto'))];
      if (f.size) parts.push(formatBytes(f.size));
      select.append(el('option', { text: parts.join(' · '), attrs: { value: f.id } }));
    });
    const row = el('div', { class: 'quality-row' }, [
      el('label', { text: t('qualityLabel') }),
      select,
    ]);
    card.append(row);
  } else if (master && variants.length > 1 && !drm && !live) {
    select = el('select', { attrs: { 'aria-label': t('qualityLabel') } });
    variants.forEach((v) => {
      const label = v.label || v.resolution || t('qualityAuto');
      select.append(el('option', { text: label, attrs: { value: v.url } }));
    });
    const row = el('div', { class: 'quality-row' }, [
      el('label', { text: t('qualityLabel') }),
      select,
    ]);
    card.append(row);
  }

  // Actions
  const actions = el('div', { class: 'card-actions' });
  const msg = el('p', { class: 'card-msg' });
  msg.hidden = true;

  const ytReady = isYoutube && !!yt && !yt.loading && !yt.error && ytFormats.length > 0;
  const canDownload = isYoutube ? ytReady : !isDash && !drm && !live;
  if (canDownload) {
    const dlBtn = el('button', { class: 'btn primary', text: t('download'), attrs: { type: 'button' } });
    dlBtn.addEventListener('click', async () => {
      if (dlBtn.disabled) return;
      dlBtn.disabled = true;
      msg.hidden = true;
      try {
        const type = isYoutube ? 'startYoutube' : isHls ? 'startHls' : 'downloadDirect';
        const res = await api.runtime.sendMessage({
          type,
          tabId,
          id: item.id,
          variantUrl: !isYoutube && select ? select.value : '',
          formatId: isYoutube && select ? select.value : '',
          title: pageTitle,
        });
        if (!res || !res.ok) {
          msg.textContent = startErrorText(res);
          msg.hidden = false;
        } else if (res.job) {
          upsertJob(res.job);
          renderJobs();
        }
      } catch (e) {
        msg.textContent = t('startFailed');
        msg.hidden = false;
      }
      dlBtn.disabled = false;
    });
    actions.append(dlBtn);
  }

  const copyBtn = el('button', { class: 'btn ghost', text: t('copyUrl'), attrs: { type: 'button' } });
  copyBtn.addEventListener('click', () => copyText(item.url, copyBtn));
  actions.append(copyBtn);
  card.append(actions, msg);

  return card;
}

function startErrorText(res) {
  const code = res && res.error;
  const key = ERROR_KEYS[code];
  if (key) return t(key);
  return t('startFailed');
}

function renderList() {
  els.list.textContent = '';
  els.count.hidden = items.length === 0;
  els.count.textContent = String(items.length);
  els.clearBtn.hidden = items.length === 0;

  for (const item of items) {
    els.list.append(buildCard(item));
  }

  els.empty.hidden = loading || items.length > 0;
  if (els.empty.hidden) return;
  const hint = els.empty.querySelector('.hint');
  const titleEl = els.empty.querySelector('.empty-title');
  if (els.empty.dataset.customHint) {
    if (titleEl) titleEl.textContent = t('emptyTitle');
    if (hint) hint.textContent = els.empty.dataset.customHint;
  }
}

/* ------------------------------------------------------------------ */
/* Jobs rendering                                                      */
/* ------------------------------------------------------------------ */

function errorText(job) {
  const key = ERROR_KEYS[job.error];
  let out = key ? t(key) : t('jobErrorUnknown');
  if (job.error === 'start' && job.errorDetail) {
    out += ' — ' + String(job.errorDetail).slice(0, 100);
  }
  return out;
}

function statusTextFor(job) {
  switch (job.state) {
    case 'preparing':
      return t('jobPreparing');
    case 'downloading':
      if (job.type === 'hls' && job.total > 0) {
        return t('jobDownloadingProgress', [String(job.done), String(job.total)]);
      }
      if (job.type === 'youtube' && job.total > 0 && job.bytes > 0) {
        const pct = Math.min(100, Math.round((job.bytes / job.total) * 100));
        return t('jobDownloadingPercent', [String(pct)]);
      }
      return t('jobDownloading');
    case 'merging':
      return t('jobMerging');
    case 'saving':
      return t('jobSaving');
    case 'done':
      return t('jobDone');
    case 'canceled':
      return t('jobCanceled');
    case 'error':
      return errorText(job);
    default:
      return String(job.state || '');
  }
}

function buildJobRow(job) {
  const row = el('div', { class: 'job', attrs: { 'data-id': job.id } });
  const top = el('div', { class: 'job-top' });

  const name = job.filename || job.title || t('untitled');
  const stateTone =
    job.state === 'done' ? ' done' : job.state === 'error' ? ' error' : job.state === 'canceled' ? ' canceled' : '';
  const info = el('div', { class: 'job-info' }, [
    el('div', { class: 'job-name', text: name, attrs: { title: name } }),
    el('div', { class: 'job-status' + stateTone, text: statusTextFor(job) }),
  ]);
  top.append(info);

  const active = job.state === 'preparing' || job.state === 'downloading' || job.state === 'merging';
  if (active) {
    const cancelBtn = el('button', { class: 'job-cancel', text: t('cancel'), attrs: { type: 'button' } });
    cancelBtn.addEventListener('click', async () => {
      cancelBtn.disabled = true;
      try {
        await api.runtime.sendMessage({ type: 'cancelJob', jobId: job.id });
      } catch (e) {
        /* ignore */
      }
    });
    top.append(cancelBtn);
  } else {
    const x = el('button', {
      class: 'job-x',
      text: '×',
      attrs: { type: 'button', 'aria-label': t('dismiss'), title: t('dismiss') },
    });
    x.addEventListener('click', async () => {
      try {
        await api.runtime.sendMessage({ type: 'dismissJob', jobId: job.id });
      } catch (e) {
        /* ignore */
      }
      jobs = jobs.filter((j) => j.id !== job.id);
      renderJobs();
    });
    top.append(x);
  }
  row.append(top);

  const showBar =
    job.state === 'preparing' ||
    job.state === 'downloading' ||
    job.state === 'merging' ||
    job.state === 'saving';
  if (showBar) {
    const bar = el('div', { class: 'progress' });
    const fill = el('span');
    if (job.type === 'hls' && job.state === 'downloading' && job.total > 0) {
      fill.style.width = Math.max(2, Math.round((job.done / job.total) * 100)) + '%';
    } else if (job.type === 'youtube' && job.state === 'downloading' && job.total > 0 && job.bytes > 0) {
      fill.style.width = Math.max(2, Math.min(100, Math.round((job.bytes / job.total) * 100))) + '%';
    } else if ((job.type === 'hls' || job.type === 'youtube') && job.state === 'saving') {
      fill.style.width = '100%';
    } else {
      bar.classList.add('indeterminate');
      fill.style.width = '40%';
    }
    bar.append(fill);
    row.append(bar);
  }
  return row;
}

function renderJobs() {
  els.jobsList.textContent = '';
  els.jobsSection.hidden = jobs.length === 0;
  for (const job of jobs) els.jobsList.append(buildJobRow(job));
}

/* ------------------------------------------------------------------ */
/* Clipboard                                                           */
/* ------------------------------------------------------------------ */

async function copyText(text, btn) {
  const original = btn.textContent;
  let ok = false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      ok = true;
    }
  } catch (e) {
    ok = false;
  }
  if (!ok) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      ta.style.opacity = '0';
      document.body.append(ta);
      ta.select();
      ok = document.execCommand('copy');
      ta.remove();
    } catch (e) {
      ok = false;
    }
  }
  btn.textContent = ok ? t('copied') : t('copyFailed');
  setTimeout(() => {
    btn.textContent = original;
  }, 1400);
}

/* ------------------------------------------------------------------ */
/* Wiring                                                              */
/* ------------------------------------------------------------------ */

function bindUi() {
  els.refreshBtn.addEventListener('click', async () => {
    els.refreshBtn.classList.add('spinning');
    try {
      await Promise.all([loadMedia(), loadJobs()]);
    } finally {
      els.refreshBtn.classList.remove('spinning');
    }
  });

  els.optionsBtn.addEventListener('click', () => {
    try {
      api.runtime.openOptionsPage();
    } catch (e) {
      /* ignore */
    }
    window.close();
  });

  els.clearBtn.addEventListener('click', async () => {
    try {
      await api.runtime.sendMessage({ type: 'clearTab', tabId });
    } catch (e) {
      /* ignore */
    }
    items = [];
    renderList();
  });
}

async function init() {
  localize();
  cacheEls();
  bindUi();

  let tabs = [];
  try {
    tabs = await api.tabs.query({ active: true, currentWindow: true });
  } catch (e) {
    tabs = [];
  }
  const tab = tabs && tabs[0];
  if (!tab) {
    setLoading(false);
    renderList();
    return;
  }
  tabId = tab.id;
  tabUrl = tab.url || '';
  pageTitle = tab.title || '';

  if (!/^https?:\/\//i.test(tab.url || '')) {
    els.empty.dataset.customHint = t('restrictedPage');
    setLoading(false);
    renderList();
    return;
  }

  api.runtime.onMessage.addListener(onRuntimeMessage);
  await Promise.all([loadJobs(), loadMedia()]);
}

document.addEventListener('DOMContentLoaded', () => {
  init().catch((e) => {
    console.error('[MediaHarbor] popup init failed', e);
    if (els.errorBox) showError(t('loadFailed'));
  });
});
