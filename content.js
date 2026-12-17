/*
 * MediaHarbor content script.
 * Reports <video>/<audio> sources found in the page DOM to the background
 * script. Network-based detection (HLS/DASH/direct files) lives in background.js.
 */
(() => {
  'use strict';

  const api = globalThis.browser || globalThis.chrome;
  if (!api || !api.runtime || !api.runtime.sendMessage) return;

  let lastSignature = '';
  let timer = null;

  function isHttp(url) {
    return typeof url === 'string' && /^https?:\/\//i.test(url);
  }

  function collectMediaElements() {
    const nodes = new Set();
    try {
      for (const el of document.querySelectorAll('video, audio')) nodes.add(el);
    } catch (e) {
      /* ignore */
    }
    // Always walk open shadow roots too (custom players often keep their
    // <video> inside a shadow root while unrelated light-DOM media exists).
    try {
      const walk = (root, depth) => {
        if (!root || depth > 8) return;
        let all;
        try {
          all = root.querySelectorAll('*');
        } catch (e) {
          return;
        }
        for (const el of all) {
          if (el.tagName === 'VIDEO' || el.tagName === 'AUDIO') nodes.add(el);
          if (el.shadowRoot) walk(el.shadowRoot, depth + 1);
        }
      };
      walk(document, 0);
    } catch (e) {
      /* ignore */
    }
    return Array.from(nodes);
  }

  function collect() {
    const out = [];
    const seen = new Set();
    const nodes = collectMediaElements();

    for (const el of nodes) {
      // Skip EME / DRM protected players entirely.
      try {
        if (el.mediaKeys || el.webkitKeys) continue;
      } catch (e) {
        /* ignore */
      }

      const tag = el.tagName === 'AUDIO' ? 'AUDIO' : 'VIDEO';
      const urls = [];
      let src = '';
      try {
        src = el.currentSrc || el.src || '';
      } catch (e) {
        src = '';
      }
      if (isHttp(src)) {
        urls.push(src);
      } else {
        // No HTTP currentSrc (blob/MSE or empty): fall back to <source> URLs.
        try {
          for (const s of el.querySelectorAll('source')) {
            if (isHttp(s.src)) urls.push(s.src);
          }
        } catch (e) {
          /* ignore */
        }
      }

      let width = 0;
      let height = 0;
      let duration = 0;
      try {
        width = Number(el.videoWidth) || 0;
        height = Number(el.videoHeight) || 0;
        if (Number.isFinite(el.duration) && el.duration > 0) duration = el.duration;
      } catch (e) {
        /* ignore */
      }

      for (const url of urls) {
        if (seen.has(url)) continue;
        seen.add(url);
        out.push({
          url,
          tag,
          width,
          height,
          resolution: height || 0,
          duration: duration ? Math.round(duration) : 0,
        });
      }
    }
    return out;
  }

  function buildPayload() {
    return {
      pageUrl: location.href,
      title: document.title || '',
      items: collect(),
    };
  }

  function send(payload) {
    try {
      const p = api.runtime.sendMessage({ type: 'pageMedia', ...payload });
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch (e) {
      /* extension context invalidated (e.g. reload during development) */
    }
  }

  function report(force) {
    const payload = buildPayload();
    const sig = JSON.stringify(payload.items.map((i) => [i.url, i.tag, i.resolution]));
    if (!force && sig === lastSignature) return payload;
    lastSignature = sig;
    send(payload);
    return payload;
  }

  function schedule() {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      report(false);
    }, 250);
  }

  function signatureOf(payload) {
    return JSON.stringify(payload.items.map((i) => [i.url, i.tag, i.resolution]));
  }

  api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg) return;
    if (msg.type === 'reset') {
      // User cleared the list: remember the current state so we do not re-report it.
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      lastSignature = signatureOf(buildPayload());
      sendResponse({ ok: true });
      return;
    }
    if (msg.type !== 'scan') return;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    const payload = report(true);
    sendResponse(payload);
  });

  try {
    const target = document.documentElement || document;
    const observer = new MutationObserver(schedule);
    observer.observe(target, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['src'],
    });
  } catch (e) {
    /* ignore */
  }

  for (const evt of ['loadedmetadata', 'durationchange', 'play', 'playing', 'emptied', 'loadeddata']) {
    document.addEventListener(evt, schedule, true);
  }

  window.addEventListener('pagehide', (event) => {
    try {
      const p = api.runtime.sendMessage({
        type: 'pageUnload',
        pageUrl: location.href,
        top: window === window.top,
        persisted: !!(event && event.persisted),
      });
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch (e) {
      /* ignore */
    }
  });

  // initial scans (some players attach media shortly after load)
  schedule();
  setTimeout(schedule, 1500);
  setTimeout(schedule, 4000);
})();
