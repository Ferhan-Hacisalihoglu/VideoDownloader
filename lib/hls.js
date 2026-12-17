/*
 * MediaHarbor - HLS (M3U8) playlist parsing helpers.
 * Pure functions, no browser APIs, unit-testable in Node.
 */
(function (root) {
  'use strict';

  function resolveUri(baseUrl, uri) {
    return new URL(uri, baseUrl).href;
  }

  /** Parse an HLS attribute list like `BANDWIDTH=1280000,CODECS="avc1.4d401f,mp4a.40.2"` */
  function parseAttributes(input) {
    const attrs = {};
    const re = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/g;
    let m;
    while ((m = re.exec(String(input || ''))) !== null) {
      let value = m[2].trim();
      if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
        value = value.slice(1, -1);
      }
      attrs[m[1]] = value;
    }
    return attrs;
  }

  function isDrmKey(attrs) {
    const method = String(attrs.METHOD || 'NONE').toUpperCase();
    if (method === 'NONE') return false;
    if (method !== 'AES-128') return true; // SAMPLE-AES, SAMPLE-AES-CTR, ISO-23001-7 ...
    const format = attrs.KEYFORMAT;
    if (format && format.toLowerCase() !== 'identity') return true;
    return false;
  }

  function normalizeIv(hex) {
    if (!hex) return null;
    let h = String(hex).trim().replace(/^0x/i, '').toLowerCase();
    if (!/^[0-9a-f]+$/.test(h) || h.length > 32) return null;
    h = h.padStart(32, '0');
    return h;
  }

  function parseByteRange(value, prev) {
    const parts = String(value || '').trim().split('@');
    const length = parseInt(parts[0], 10);
    if (!Number.isFinite(length) || length <= 0) return null;
    let offset = parts.length > 1 ? parseInt(parts[1], 10) : NaN;
    if (!Number.isFinite(offset)) offset = prev ? prev.end : 0;
    return { offset, length, end: offset + length };
  }

  function segmentKeyFromAttrs(attrs, baseUrl) {
    const method = String(attrs.METHOD || 'NONE').toUpperCase();
    if (method === 'NONE') return null;
    return {
      method,
      uri: attrs.URI ? resolveUri(baseUrl, attrs.URI) : '',
      iv: normalizeIv(attrs.IV),
      keyFormat: attrs.KEYFORMAT || 'identity',
    };
  }

  function newVariant(attrs, url) {
    const res = /^(\d+)x(\d+)$/i.exec(attrs.RESOLUTION || '');
    const width = res ? parseInt(res[1], 10) : 0;
    const height = res ? parseInt(res[2], 10) : 0;
    return {
      url,
      bandwidth: parseInt(attrs.BANDWIDTH, 10) || 0,
      averageBandwidth: parseInt(attrs['AVERAGE-BANDWIDTH'], 10) || 0,
      width,
      height,
      resolution: res ? res[1] + 'x' + res[2] : '',
      codecs: attrs.CODECS || '',
      frameRate: parseFloat(attrs['FRAME-RATE']) || 0,
      name: attrs.NAME || '',
      audioGroup: attrs.AUDIO || '',
    };
  }

  /**
   * Parse an M3U8 playlist (master or media).
   * Returns:
   *   master: { master: true, variants, audio, drm, siteDrm }
   *     - variants: [{ url, bandwidth, width, height, codecs, name, audioGroup }]
   *     - audio:    [{ groupId, name, language, isDefault, autoselect, channels, uri }]
   *   media:  { master: false, segments, totalDuration, live, encrypted, drm, fmp4, targetDuration }
   */
  function parsePlaylist(text, baseUrl) {
    const raw = String(text || '').replace(/^\uFEFF/, '');
    const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);
    if (!lines.length || !lines[0].startsWith('#EXTM3U')) {
      throw new Error('Not an HLS playlist');
    }

    const isMaster = lines.some((l) => l.startsWith('#EXT-X-STREAM-INF:'));
    if (isMaster) {
      const variants = [];
      const audio = [];
      let drm = false;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (line.startsWith('#EXT-X-SESSION-KEY:')) {
          if (isDrmKey(parseAttributes(line.slice('#EXT-X-SESSION-KEY:'.length)))) drm = true;
        } else if (line.startsWith('#EXT-X-KEY:')) {
          if (isDrmKey(parseAttributes(line.slice('#EXT-X-KEY:'.length)))) drm = true;
        } else if (line.startsWith('#EXT-X-MEDIA:')) {
          const attrs = parseAttributes(line.slice('#EXT-X-MEDIA:'.length));
          if (String(attrs.TYPE || '').toUpperCase() === 'AUDIO') {
            let uri = '';
            if (attrs.URI) {
              try {
                uri = resolveUri(baseUrl, attrs.URI);
              } catch (e) {
                uri = '';
              }
            }
            audio.push({
              groupId: attrs['GROUP-ID'] || '',
              name: attrs.NAME || '',
              language: attrs.LANGUAGE || '',
              isDefault: String(attrs.DEFAULT || '').toUpperCase() === 'YES',
              autoselect: String(attrs.AUTOSELECT || '').toUpperCase() === 'YES',
              channels: attrs.CHANNELS || '',
              uri,
            });
          }
        } else if (line.startsWith('#EXT-X-STREAM-INF:')) {
          const attrs = parseAttributes(line.slice('#EXT-X-STREAM-INF:'.length));
          let j = i + 1;
          while (j < lines.length && lines[j].startsWith('#')) j++;
          if (j < lines.length) {
            try {
              variants.push(newVariant(attrs, resolveUri(baseUrl, lines[j])));
            } catch (e) {
              /* ignore malformed URI */
            }
            i = j;
          }
        }
      }
      return { master: true, variants, audio, drm };
    }

    let mediaSequence = 0;
    let targetDuration = 0;
    let live = true;
    let pendingDuration = 0;
    let pendingRange = null;
    let pendingKey = null;
    let pendingMap = null;
    let drm = false;
    let encrypted = false;
    let fmp4 = false;
    let discontinuity = false;
    const segments = [];
    let totalDuration = 0;
    const prevRangeByUrl = new Map();

    for (const line of lines) {
      if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
        mediaSequence = parseInt(line.slice('#EXT-X-MEDIA-SEQUENCE:'.length), 10) || 0;
      } else if (line.startsWith('#EXT-X-TARGETDURATION:')) {
        targetDuration = parseFloat(line.slice('#EXT-X-TARGETDURATION:'.length)) || 0;
      } else if (line.startsWith('#EXTINF:')) {
        pendingDuration = parseFloat(line.slice('#EXTINF:'.length)) || 0;
      } else if (line.startsWith('#EXT-X-BYTERANGE:')) {
        pendingRange = line.slice('#EXT-X-BYTERANGE:'.length).trim();
      } else if (line.startsWith('#EXT-X-KEY:')) {
        const attrs = parseAttributes(line.slice('#EXT-X-KEY:'.length));
        if (isDrmKey(attrs)) {
          drm = true;
        }
        pendingKey = segmentKeyFromAttrs(attrs, baseUrl);
        if (pendingKey && pendingKey.method === 'AES-128') encrypted = true;
      } else if (line.startsWith('#EXT-X-MAP:')) {
        const attrs = parseAttributes(line.slice('#EXT-X-MAP:'.length));
        if (attrs.URI) {
          try {
            pendingMap = { uri: resolveUri(baseUrl, attrs.URI) };
            fmp4 = true;
          } catch (e) {
            /* ignore */
          }
        }
      } else if (line === '#EXT-X-DISCONTINUITY') {
        discontinuity = true;
      } else if (line === '#EXT-X-ENDLIST') {
        live = false;
      } else if (!line.startsWith('#')) {
        let url;
        try {
          url = resolveUri(baseUrl, line);
        } catch (e) {
          pendingDuration = 0;
          pendingRange = null;
          discontinuity = false;
          continue;
        }
        let byteRange = null;
        if (pendingRange) {
          const prev = prevRangeByUrl.get(url) || null;
          const parsed = parseByteRange(pendingRange, prev);
          if (parsed) {
            byteRange = { offset: parsed.offset, length: parsed.length };
            prevRangeByUrl.set(url, { end: parsed.end });
          }
        }
        const key = pendingKey ? { ...pendingKey } : null;
        const map = pendingMap ? { ...pendingMap } : null;
        const seq = mediaSequence + segments.length;
        segments.push({
          url,
          duration: pendingDuration,
          seq,
          key,
          map,
          byteRange,
          discontinuity,
        });
        if (!map && !/\.ts(?:$|\?)/i.test(url)) {
          if (/\.(m4s|mp4|m4a|m4v|cmfv|cmfa)(?:$|\?)/i.test(url)) fmp4 = true;
        }
        totalDuration += pendingDuration;
        pendingDuration = 0;
        pendingRange = null;
        discontinuity = false;
      }
    }

    return {
      master: false,
      segments,
      totalDuration,
      live,
      encrypted,
      drm,
      fmp4,
      targetDuration,
      mediaSequence,
    };
  }

  /** Sort variants best-first: resolution height, then bandwidth. */
  function sortVariants(variants) {
    return (variants || []).slice().sort((a, b) => {
      if ((b.height || 0) !== (a.height || 0)) return (b.height || 0) - (a.height || 0);
      if ((b.bandwidth || 0) !== (a.bandwidth || 0)) return (b.bandwidth || 0) - (a.bandwidth || 0);
      return 0;
    });
  }

  /**
   * Pick the audio rendition for a variant's AUDIO group.
   * Prefers DEFAULT=YES, then AUTOSELECT=YES, otherwise the first rendition with a URI.
   */
  function pickAudioRendition(renditions, groupId) {
    const all = (Array.isArray(renditions) ? renditions : []).filter((r) => r && r.uri);
    const group = groupId ? all.filter((r) => r.groupId === groupId) : all;
    if (!group.length) return null;
    return group.find((r) => r.isDefault) || group.find((r) => r.autoselect) || group[0];
  }

  function variantLabel(v) {
    const parts = [];
    if (v && v.height) parts.push((v.width ? v.width + '×' : '') + v.height + 'p');
    else if (v && v.resolution) parts.push(v.resolution);
    else parts.push('Auto');
    if (v && v.bandwidth) {
      const mbps = v.bandwidth / 1000000;
      parts.push((mbps >= 10 ? mbps.toFixed(0) : mbps.toFixed(1)) + ' Mbps');
    }
    if (v && v.codecs) {
      const first = String(v.codecs).split(',')[0].trim();
      if (/^(avc1|hvc1|hev1|vp0?9|av01)/i.test(first)) parts.push(first.split('.')[0].toLowerCase());
    }
    return parts.join(' · ');
  }

  function hexToBytes(hex) {
    const out = new Uint8Array(hex.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
    return out;
  }

  /** IV for a segment: explicit IV from the key tag, otherwise the media sequence number (big-endian). */
  function ivForSegment(key, seq) {
    if (key && key.iv) return hexToBytes(key.iv);
    const iv = new Uint8Array(16);
    let n = Number(seq) || 0;
    for (let i = 15; i >= 0 && n > 0; i--) {
      iv[i] = n & 0xff;
      n = Math.floor(n / 256);
    }
    return iv;
  }

  /** Format an MPEG-TS .ts blob or fMP4 segments estimate: total duration is enough for UI. */
  const api = {
    parseAttributes,
    parsePlaylist,
    sortVariants,
    pickAudioRendition,
    variantLabel,
    normalizeIv,
    parseByteRange,
    ivForSegment,
    isDrmKey,
  };

  root.MHHls = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
