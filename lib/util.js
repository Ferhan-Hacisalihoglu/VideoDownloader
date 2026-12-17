/*
 * MediaHarbor - shared helpers (background, popup, options, tests).
 * Classic script on purpose: loaded before background.js / popup.js,
 * and via require() in Node for unit tests.
 */
(function (root) {
  'use strict';

  const DEFAULT_SETTINGS = {
    showAudio: true,
    minSizeKB: 0,
    saveAs: false,
  };

  const EXT_BY_TYPE = {
    'video/mp4': '.mp4',
    'video/webm': '.webm',
    'video/quicktime': '.mov',
    'video/x-matroska': '.mkv',
    'video/ogg': '.ogv',
    'video/3gpp': '.3gp',
    'video/x-flv': '.flv',
    'video/mp2t': '.ts',
    'audio/mpeg': '.mp3',
    'audio/mp3': '.mp3',
    'audio/mp4': '.m4a',
    'audio/x-m4a': '.m4a',
    'audio/aac': '.aac',
    'audio/ogg': '.ogg',
    'audio/opus': '.opus',
    'audio/wav': '.wav',
    'audio/x-wav': '.wav',
    'audio/webm': '.webm',
    'audio/flac': '.flac',
    'audio/x-flac': '.flac',
    'application/ogg': '.ogg',
  };

  const MEDIA_EXTS = new Set([
    'mp4', 'm4v', 'webm', 'mov', 'mkv', 'ogv', '3gp', 'flv',
    'mp3', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'wav', 'flac',
  ]);

  const AUDIO_EXT_TYPES = {
    mp3: 'audio', m4a: 'audio', aac: 'audio', ogg: 'audio', oga: 'audio',
    opus: 'audio', wav: 'audio', flac: 'audio',
  };

  function stripHash(url) {
    try {
      const u = new URL(url);
      u.hash = '';
      return u.href;
    } catch (e) {
      return String(url || '').split('#')[0];
    }
  }

  function hostOf(url) {
    try {
      return new URL(url).hostname.replace(/^www\./, '');
    } catch (e) {
      return '';
    }
  }

  function pathOf(url) {
    try {
      return new URL(url).pathname || '';
    } catch (e) {
      return '';
    }
  }

  function lastPathSegment(url) {
    const path = pathOf(url);
    const seg = path.split('/').filter(Boolean).pop() || '';
    try {
      return decodeURIComponent(seg);
    } catch (e) {
      return seg;
    }
  }

  function extFromUrl(url) {
    const seg = lastPathSegment(url).toLowerCase();
    const m = /\.([a-z0-9]{2,5})$/.exec(seg);
    if (m && MEDIA_EXTS.has(m[1])) return '.' + m[1];
    return '';
  }

  function baseContentType(ct) {
    return String(ct || '').split(';')[0].trim().toLowerCase();
  }

  function extFromContentType(ct) {
    return EXT_BY_TYPE[baseContentType(ct)] || '';
  }

  const PLAYLIST_PROBE_CONTENT_TYPES = new Set([
    '',
    'text/plain',
    'application/octet-stream',
    'binary/octet-stream',
  ]);

  /** True for response content types that could hide a text playlist (m3u8/MPD). */
  function isPlaylistProbeContentType(ct) {
    return PLAYLIST_PROBE_CONTENT_TYPES.has(baseContentType(ct));
  }

  /** URL shape hints that a response may be an HLS/DASH playlist regardless of content type. */
  function looksLikePlaylistUrl(url) {
    let u;
    try {
      u = new URL(url);
    } catch (e) {
      return false;
    }
    const path = (u.pathname || '').toLowerCase();
    const query = (u.search || '').toLowerCase();
    if (path.endsWith('.m3u8') || path.endsWith('.m3u') || path.endsWith('.txt')) return true;
    if (/(?:^|[/_.-])(?:hls|m3u8|playlist|playlists|manifest|chunklist|sublist|master)(?:[/_.-]|$)/.test(path)) return true;
    if (/(?:^|[?&])(?:format|type|output)=m3u8(?:&|$)/.test(query)) return true;
    return false;
  }

  /** Sniff a fetched text response: returns 'hls', 'dash' or null. */
  function sniffPlaylistText(input) {
    const raw = String(input || '').replace(/^\uFEFF/, '').replace(/^\s+/, '');
    if (!raw) return null;
    if (raw.startsWith('#EXTM3U')) return 'hls';
    const head = raw.slice(0, 8192);
    if (/^(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<MPD[\s>]/i.test(head)) return 'dash';
    return null;
  }

  function typeFromUrl(url) {
    const seg = lastPathSegment(url).toLowerCase();
    const m = /\.([a-z0-9]{2,5})$/.exec(seg);
    if (m && AUDIO_EXT_TYPES[m[1]]) return 'audio';
    return '';
  }

  function sanitizeFilename(name) {
    let out = String(name || '')
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .replace(/[\\/:*?"<>|]+/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/^[.\s]+|[.\s]+$/g, '')
      .trim();
    if (!out) out = 'media';
    if (out.length > 110) out = out.slice(0, 110).trim();
    return out;
  }

  function nameFromUrl(url) {
    const seg = lastPathSegment(url).replace(/\.[a-z0-9]{2,5}$/i, '');
    if (seg) return seg;
    return hostOf(url) || 'media';
  }

  /**
   * Build a safe download filename from media metadata.
   * meta: { title, url, resolution, type, contentType }
   */
  function buildMediaFilename(meta, extOverride) {
    const m = meta || {};
    const base = sanitizeFilename(m.title || nameFromUrl(m.url) || 'media');
    const res = m.resolution ? ' - ' + m.resolution + 'p' : '';
    const ext = extOverride || extFromUrl(m.url) || extFromContentType(m.contentType) ||
      (m.type === 'audio' ? '.mp3' : '.mp4');
    let out = base + res + ext;
    if (out.length > 180) out = base.slice(0, Math.max(20, 180 - res.length - ext.length)) + res + ext;
    return out;
  }

  /**
   * Returns 'hls' | 'dash' | 'segment' | 'direct' | null for a URL.
   */
  function classifyUrl(url) {
    let u;
    try {
      u = new URL(url);
    } catch (e) {
      return null;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const path = u.pathname || '';
    const lower = path.toLowerCase();
    if (lower.endsWith('.m3u8') || /(?:^|[?&])(?:format|type)=m3u8(?:&|$)/i.test(u.search)) return 'hls';
    if (lower.endsWith('.mpd')) return 'dash';
    if (isSegmentUrl(url)) return 'segment';
    if (extFromUrl(url)) return 'direct';
    return null;
  }

  function isSegmentUrl(url) {
    const seg = lastPathSegment(url).toLowerCase();
    if (/\.(ts|m4s|m4f|m4v|cmfv|cmfa|aac|vtt)$/.test(seg)) {
      // ".m4v" files are ordinary media unless they look like init/segment chunks
      if (!/\.m4v$/.test(seg)) return true;
    }
    if (/^(init|header|metadata|segment|seg|chunk|frag)[-_]?\d*\.(mp4|m4a|m4v|m4s)$/i.test(seg)) return true;
    return false;
  }

  function hashString(str) {
    // FNV-1a 32-bit, returned as 8 hex chars (plus length suffix for safety)
    let h = 0x811c9dc5;
    const s = String(str);
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, '0') + '-' + s.length.toString(36);
  }

  function formatBytes(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return '';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let v = n;
    let i = 0;
    while (v >= 1024 && i < units.length - 1) {
      v /= 1024;
      i++;
    }
    const digits = i === 0 ? 0 : v >= 100 ? 0 : v >= 10 ? 1 : 2;
    return v.toFixed(digits).replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '') + ' ' + units[i];
  }

  function formatDuration(seconds) {
    const n = Number(seconds);
    if (!Number.isFinite(n) || n <= 0) return '';
    const total = Math.round(n);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const ss = String(s).padStart(2, '0');
    if (h > 0) return h + ':' + String(m).padStart(2, '0') + ':' + ss;
    return m + ':' + ss;
  }

  function clampSettings(input) {
    const src = input || {};
    const out = { ...DEFAULT_SETTINGS };
    if (typeof src.showAudio === 'boolean') out.showAudio = src.showAudio;
    if (typeof src.saveAs === 'boolean') out.saveAs = src.saveAs;
    const n = Number(src.minSizeKB);
    if (Number.isFinite(n) && n >= 0) out.minSizeKB = Math.min(10 * 1024 * 1024, Math.round(n));
    return out;
  }

  const api = {
    DEFAULT_SETTINGS,
    EXT_BY_TYPE,
    stripHash,
    hostOf,
    pathOf,
    lastPathSegment,
    extFromUrl,
    baseContentType,
    extFromContentType,
    isPlaylistProbeContentType,
    looksLikePlaylistUrl,
    sniffPlaylistText,
    typeFromUrl,
    sanitizeFilename,
    nameFromUrl,
    buildMediaFilename,
    classifyUrl,
    isSegmentUrl,
    hashString,
    formatBytes,
    formatDuration,
    clampSettings,
  };

  root.MHUtil = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
