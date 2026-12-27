/*
 * MediaHarbor - YouTube helpers.
 *
 * Pure functions for recognising YouTube video pages, recognising the raw
 * googlevideo playback chunk URLs that must not be listed as standalone
 * downloads, building the InnerTube player request and turning the player
 * response into the format list shown in the popup.
 */
(function (root) {
  'use strict';

  const ID_RE = /^[A-Za-z0-9_-]{11}$/;

  // Public InnerTube clients. IOS_PRODUCER returns direct H.264/AAC MP4 URLs
  // that remain downloadable when YouTube enforces sign-in/bot checks or
  // PO tokens on the regular IOS/ANDROID clients. ANDROID_VR is tried after it
  // only to add optional WebM (VP9/AV1) qualities when that client still
  // works; IOS remains a last-resort fallback.
  const CLIENTS = [
    {
      clientName: 'IOS_PRODUCER',
      clientVersion: '0.147.945',
      deviceMake: 'Apple',
      deviceModel: 'iPhone16,2',
      osName: 'iPhone',
      osVersion: '18.3.2.22D82',
      hl: 'en',
      gl: 'US',
      utcOffsetMinutes: 0,
    },
    {
      clientName: 'ANDROID_VR',
      clientVersion: '1.60.19',
      deviceMake: 'Oculus',
      deviceModel: 'Quest 3',
      androidSdkVersion: 32,
      osName: 'Android',
      osVersion: '12L',
      hl: 'en',
      gl: 'US',
      utcOffsetMinutes: 0,
    },
    {
      clientName: 'IOS',
      clientVersion: '20.10.4',
      deviceMake: 'Apple',
      deviceModel: 'iPhone16,2',
      osName: 'iOS',
      osVersion: '18.3.1.22D72',
      hl: 'en',
      gl: 'US',
      utcOffsetMinutes: 0,
    },
  ];
  const CLIENT = CLIENTS[0];

  function normalizedHost(hostname) {
    return String(hostname || '').toLowerCase().replace(/^www\./, '');
  }

  function isYouTubeHostname(hostname) {
    const h = normalizedHost(hostname);
    return (
      h === 'youtube.com' ||
      h === 'm.youtube.com' ||
      h === 'music.youtube.com' ||
      h === 'youtube-nocookie.com' ||
      h === 'youtu.be'
    );
  }

  function isYouTubeUrl(url) {
    try {
      const u = new URL(String(url || ''));
      return (u.protocol === 'http:' || u.protocol === 'https:') && isYouTubeHostname(u.hostname);
    } catch (e) {
      return false;
    }
  }

  /** Extract the 11-character video id from a YouTube watch/short/embed URL. */
  function parseYouTubeUrl(input) {
    let u;
    try {
      u = new URL(String(input || ''));
    } catch (e) {
      return null;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const host = normalizedHost(u.hostname);
    const parts = (u.pathname || '').split('/').filter(Boolean);
    let id = '';
    if (host === 'youtu.be') {
      id = parts[0] || '';
    } else if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com' || host === 'youtube-nocookie.com') {
      const first = (parts[0] || '').toLowerCase();
      if (first === 'watch') id = u.searchParams.get('v') || '';
      else if (first === 'shorts' || first === 'embed' || first === 'live' || first === 'v' || first === 'e') id = parts[1] || '';
    }
    id = String(id || '').trim();
    if (!ID_RE.test(id)) return null;
    return { videoId: id, url: 'https://www.youtube.com/watch?v=' + id };
  }

  /**
   * Raw playback URLs used by YouTube's player for adaptive chunks. They are
   * partial range requests and must never be listed/saved as full files.
   */
  function isYouTubeChunkUrl(url) {
    let u;
    try {
      u = new URL(String(url || ''));
    } catch (e) {
      return false;
    }
    const host = u.hostname.toLowerCase();
    if (host === 'googlevideo.com' || host.endsWith('.googlevideo.com')) return true;
    if (isYouTubeHostname(host)) {
      const path = (u.pathname || '').toLowerCase();
      if (path === '/videoplayback' || path.startsWith('/api/manifest') || path.startsWith('/youtubei/v1/')) return true;
    }
    return false;
  }

  function buildPlayerRequest(videoId, client) {
    const body = {
      context: { client: { ...(client || CLIENT) } },
      videoId: String(videoId || ''),
      contentCheckOk: true,
      racyCheckOk: true,
    };
    return {
      url: 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    };
  }

  function codecsOf(mime) {
    const m = /codecs="([^"]+)"/i.exec(String(mime || ''));
    return m ? m[1].toLowerCase() : '';
  }

  function isAacLc(mime) {
    return /mp4a\.40\.2/i.test(String(mime || ''));
  }

  function qualityHeight(f) {
    const h = Number(f && f.height);
    if (Number.isFinite(h) && h > 0) return Math.round(h);
    const m = /(\d{3,4})\s*p/i.exec(String((f && (f.qualityLabel || f.quality)) || ''));
    return m ? parseInt(m[1], 10) : 0;
  }

  function qualityFps(f) {
    const n = Number(f && f.fps);
    return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
  }

  function formatLabel(height, fps, container) {
    const base = height ? height + 'p' + (fps > 30 ? String(fps) : '') : 'Video';
    return base + ' · ' + (container || 'MP4');
  }

  function pickAudioFormat(adaptive) {
    const candidates = (Array.isArray(adaptive) ? adaptive : []).filter(
      (f) => f && typeof f.url === 'string' && /^audio\/mp4/i.test(String(f.mimeType || ''))
    );
    if (!candidates.length) return null;
    candidates.sort((a, b) => {
      const alc = isAacLc(a.mimeType) ? 1 : 0;
      const blc = isAacLc(b.mimeType) ? 1 : 0;
      if (alc !== blc) return blc - alc;
      return (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0);
    });
    return candidates[0];
  }

  function pickOpusFormat(adaptive) {
    const candidates = (Array.isArray(adaptive) ? adaptive : []).filter(
      (f) =>
        f &&
        typeof f.url === 'string' &&
        /^audio\/webm/i.test(String(f.mimeType || '')) &&
        /opus/i.test(codecsOf(f.mimeType))
    );
    if (!candidates.length) return null;
    candidates.sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0));
    return candidates[0];
  }

  function isWebmVideo(f) {
    return !!f && /^video\/webm/i.test(String(f.mimeType || '')) && /^(vp0?9|vp8|av01)/i.test(codecsOf(f.mimeType));
  }

  function isBetterWebmVideo(candidate, current) {
    const cf = qualityFps(candidate);
    const pf = qualityFps(current);
    if (cf !== pf) return cf > pf;
    // VP9 is preferred over AV1 for broad hardware/player compatibility.
    const cRank = /^vp0?9/i.test(codecsOf(candidate.mimeType)) ? 2 : 1;
    const pRank = /^vp0?9/i.test(codecsOf(current.mimeType)) ? 2 : 1;
    if (cRank !== pRank) return cRank > pRank;
    const cb = Number(candidate.bitrate) || 0;
    const pb = Number(current.bitrate) || 0;
    return cb > pb;
  }

  function baseVideoMeta(data, fallbackVideoId) {
    const details = (data && data.videoDetails) || {};
    const micro = (data && data.microformat && data.microformat.playerMicroformatRenderer) || {};
    let title = '';
    if (typeof details.title === 'string') title = details.title;
    else if (micro.title && typeof micro.title.simpleText === 'string') title = micro.title.simpleText;
    else if (micro.title && Array.isArray(micro.title.runs)) title = micro.title.runs.map((r) => r.text || '').join('');
    title = String(title || '').trim();
    const author = String(details.author || micro.ownerChannelName || '').trim();
    const duration = Number(details.lengthSeconds) || Math.round(Number(micro.lengthSeconds) || 0) || 0;
    const videoId = String(details.videoId || fallbackVideoId || '');
    return { title, author, duration, videoId };
  }

  function parseYouTubePlayerResponse(data, fallbackVideoId) {
    if (!data || typeof data !== 'object') return { ok: false, error: 'unavailable' };
    const status = data.playabilityStatus || {};
    const statusName = String(status.status || '');
    const reason = String(status.reason || '');
    const details = data.videoDetails || {};
    const micro = (data.microformat && data.microformat.playerMicroformatRenderer) || {};
    const streaming = data.streamingData && typeof data.streamingData === 'object' ? data.streamingData : null;
    // `isLiveContent` is also true for finished livestreams, which are
    // downloadable; only an actively running broadcast is treated as live.
    const isLive =
      details.isLive === true ||
      statusName === 'LIVE_STREAM' ||
      !!(micro.liveBroadcastDetails && micro.liveBroadcastDetails.isLiveNow);

    if (isLive) {
      const meta = baseVideoMeta(data, fallbackVideoId);
      const hlsUrl =
        streaming && typeof streaming.hlsManifestUrl === 'string' && /^https?:\/\//i.test(streaming.hlsManifestUrl)
          ? streaming.hlsManifestUrl
          : '';
      if (hlsUrl) {
        return {
          ok: true,
          video: {
            videoId: meta.videoId,
            title: meta.title,
            author: meta.author,
            duration: 0,
            live: true,
            hlsUrl,
            formats: [],
          },
        };
      }
      return { ok: false, error: 'live', reason };
    }
    if (/drm|widevine|playready|fairplay|protected/i.test(reason)) return { ok: false, error: 'drm', reason };
    if (statusName && statusName !== 'OK') return { ok: false, error: 'unavailable', reason };

    if (!streaming) {
      if (/live/i.test(reason)) return { ok: false, error: 'live', reason };
      return { ok: false, error: 'unsupported', reason };
    }

    const meta = baseVideoMeta(data, fallbackVideoId);
    const progressive = Array.isArray(streaming.formats) ? streaming.formats : [];
    const adaptive = Array.isArray(streaming.adaptiveFormats) ? streaming.adaptiveFormats : [];
    const audio = pickAudioFormat(adaptive);
    const opusAudio = pickOpusFormat(adaptive);

    const bestMp4ByHeight = new Map();
    const bestWebmByHeight = new Map();
    for (const f of adaptive) {
      if (!f || typeof f.url !== 'string') continue;
      const mime = String(f.mimeType || '');
      const height = qualityHeight(f) || 0;
      if (!height) continue;
      if (/^video\/mp4/i.test(mime) && /avc1/i.test(codecsOf(mime))) {
        const prev = bestMp4ByHeight.get(height);
        if (!prev || (Number(f.bitrate) || 0) > (Number(prev.bitrate) || 0)) bestMp4ByHeight.set(height, f);
      } else if (isWebmVideo(f)) {
        const prev = bestWebmByHeight.get(height);
        if (!prev || isBetterWebmVideo(f, prev)) bestWebmByHeight.set(height, f);
      }
    }

    /** @type {Map<string|number, any>} */
    const byHeight = new Map();
    if (audio) {
      for (const [height, v] of bestMp4ByHeight) {
        const videoSize = Number(v.contentLength) || 0;
        const audioSize = Number(audio.contentLength) || 0;
        byHeight.set(height, {
          id: 'mux-' + (v.itag || height) + '-' + (audio.itag || 'a'),
          kind: 'mux',
          itag: Number(v.itag) || 0,
          audioItag: Number(audio.itag) || 0,
          height,
          fps: qualityFps(v),
          label: formatLabel(height, qualityFps(v), 'MP4'),
          videoUrl: v.url,
          audioUrl: audio.url,
          videoSize,
          audioSize,
          size: videoSize + audioSize,
          container: 'mp4',
        });
      }
    }
    if (opusAudio) {
      for (const [height, v] of bestWebmByHeight) {
        // Keep the MP4/H.264 option when both containers exist at the same
        // resolution (broader player support); WebM adds 1440p/4K/8K.
        if (byHeight.has(height)) continue;
        const videoSize = Number(v.contentLength) || 0;
        const audioSize = Number(opusAudio.contentLength) || 0;
        byHeight.set(height, {
          id: 'webm-' + (v.itag || height) + '-' + (opusAudio.itag || 'a'),
          kind: 'mux',
          itag: Number(v.itag) || 0,
          audioItag: Number(opusAudio.itag) || 0,
          height,
          fps: qualityFps(v),
          label: formatLabel(height, qualityFps(v), 'WebM'),
          videoUrl: v.url,
          audioUrl: opusAudio.url,
          videoSize,
          audioSize,
          size: videoSize + audioSize,
          container: 'webm',
        });
      }
    }

    for (const f of progressive) {
      if (!f || typeof f.url !== 'string') continue;
      const mime = String(f.mimeType || '');
      if (!/^video\/mp4/i.test(mime)) continue;
      const codecs = codecsOf(mime);
      if (!/mp4a/i.test(codecs)) continue; // progressive format must carry audio
      const height = qualityHeight(f) || 0;
      const fps = qualityFps(f);
      const key = height || 'p' + (f.itag || 'x');
      // A progressive (non-fragmented) stream with the same resolution is
      // simpler and downloads directly, so prefer it over muxing there.
      const approx =
        Number(f.contentLength) ||
        (Number(f.bitrate) > 0 && Number(f.approxDurationMs) > 0
          ? Math.round((Number(f.bitrate) * Number(f.approxDurationMs)) / 8000)
          : 0);
      byHeight.set(key, {
        id: 'direct-' + (f.itag || key),
        kind: 'direct',
        itag: Number(f.itag) || 0,
        height,
        fps,
        label: formatLabel(height, fps, 'MP4'),
        url: f.url,
        size: approx,
        container: 'mp4',
      });
    }

    const formats = Array.from(byHeight.values()).sort(
      (a, b) => (b.height || 0) - (a.height || 0) || (b.fps || 0) - (a.fps || 0) || (b.size || 0) - (a.size || 0)
    );
    if (!formats.length) return { ok: false, error: 'unsupported', reason };

    return {
      ok: true,
      video: {
        videoId: meta.videoId,
        title: meta.title,
        author: meta.author,
        duration: meta.duration,
        live: false,
        formats,
      },
    };
  }

  /**
   * Add WebM qualities from a secondary player response to the reliable
   * MP4 formats returned by the primary client. MP4 keeps priority at
   * resolutions it already covers, and duplicate heights are not repeated.
   */
  function mergeYouTubeWebmFormats(baseVideo, extraVideo) {
    if (!baseVideo || !Array.isArray(baseVideo.formats)) return baseVideo;
    if (!extraVideo || !Array.isArray(extraVideo.formats)) return baseVideo;
    const formats = baseVideo.formats.slice();
    const seenIds = new Set(formats.map((f) => f && f.id));
    const coveredHeights = new Set();
    for (const f of formats) {
      const h = Number(f && f.height) || 0;
      if (h > 0) coveredHeights.add(h);
    }
    let changed = false;
    for (const f of extraVideo.formats) {
      if (!f || f.kind !== 'mux' || f.container !== 'webm') continue;
      if (seenIds.has(f.id)) continue;
      const height = Number(f.height) || 0;
      if (height > 0 && coveredHeights.has(height)) continue;
      formats.push(f);
      seenIds.add(f.id);
      if (height > 0) coveredHeights.add(height);
      changed = true;
    }
    if (!changed) return baseVideo;
    formats.sort(
      (a, b) => (b.height || 0) - (a.height || 0) || (b.fps || 0) - (a.fps || 0) || (b.size || 0) - (a.size || 0)
    );
    return { ...baseVideo, formats };
  }

  const api = {
    CLIENTS,
    isYouTubeHostname,
    isYouTubeUrl,
    parseYouTubeUrl,
    isYouTubeChunkUrl,
    buildPlayerRequest,
    parseYouTubePlayerResponse,
    mergeYouTubeWebmFormats,
  };

  root.MHYT = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
